from rest_framework.authentication import SessionAuthentication
from rest_framework.decorators import action
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response
from rest_framework.viewsets import ModelViewSet

from apikeys.authentication import ApiKeyAuthentication
from breadboard.access import visible_queryset
from breadboard.permissions import DatastoreRoleAccess, IsAdminOrReadOnly
from breadboard.slugs import unique_slug_id

from .models import Datastore
from .serializers import DatastoreSerializer
from . import cache as result_cache
from .services import datastore_from_dict, run_datastore

DEFAULT_PREVIEW_LIMIT = 10


def _preview_limit(data) -> int:
    try:
        return int(data.get('limit') or DEFAULT_PREVIEW_LIMIT)
    except (TypeError, ValueError):
        return DEFAULT_PREVIEW_LIMIT


def _run_preview(ds: Datastore, data, local_datastores: dict[str, Datastore] | None = None) -> Response:
    try:
        result = run_datastore(ds, data.get('params'), row_limit=_preview_limit(data), local_datastores=local_datastores)
        return Response({'ok': True, 'data': result})
    except Exception as exc:  # noqa: BLE001 - surface any driver/query/HTTP error to the UI
        return Response({'ok': False, 'message': str(exc)})


class DatastoreViewSet(ModelViewSet):
    queryset = Datastore.objects.all()
    serializer_class = DatastoreSerializer
    permission_classes = [IsAdminOrReadOnly, DatastoreRoleAccess]
    # See panels.views.PanelViewSet: also reachable with a personal API key
    # (specs/mcp_interface.md), same permission classes either way.
    authentication_classes = [SessionAuthentication, ApiKeyAuthentication]

    def get_queryset(self):
        qs = super().get_queryset()
        # See PanelViewSet.get_queryset: list is filtered (specs/permissions.md
        # #5), detail lookups stay unfiltered so a restricted-but-existing
        # datastore 403s via DatastoreRoleAccess rather than 404ing (#6).
        return visible_queryset(qs, self.request.user) if self.action == 'list' else qs

    @action(detail=True, methods=['post'], permission_classes=[IsAuthenticated, DatastoreRoleAccess])
    def data(self, request, pk=None):
        """Fetch data for a panel control.

        For refresh_mode=on_demand this runs the query/fetch synchronously
        with the caller's params. For refresh_mode=scheduled it just returns
        the cached last_result -- the client should also open a
        /ws/datastore/{id}/ websocket to receive live pushes when the
        scheduler refreshes it (see datastore.consumers).
        """
        ds = self.get_object()
        if ds.refresh_mode == Datastore.REFRESH_SCHEDULED:
            return Response({'data': ds.last_result, 'last_run_at': ds.last_run_at})
        result = run_datastore(ds, request.data)
        return Response({'data': result})

    @action(detail=True, methods=['post'], url_path='clear-cache')
    def clear_cache(self, request, pk=None):
        """Drops every cached result of this datastore (see datastore.cache). Admin-only, like any non-safe method here."""
        ds = self.get_object()
        result_cache.clear(ds.id)
        return Response({'ok': True})

    def perform_update(self, serializer):
        # A changed definition (query, params, cache term...) makes any cached result stale.
        super().perform_update(serializer)
        result_cache.clear(serializer.instance.id)

    @action(detail=True, methods=['post'])
    def preview(self, request, pk=None):
        """Manager UI "Preview": an ad-hoc, always-fresh test run of a saved
        datastore -- ignores refresh_mode/cache, takes caller-supplied
        params (layered over default_params) and a row limit (default 10).
        Admin-only via the viewset's default permission (POST isn't a safe
        method under IsAdminOrReadOnly).
        """
        return _run_preview(self.get_object(), request.data)

    @action(detail=False, methods=['post'], url_path='preview-config')
    def preview_config(self, request):
        """Same as preview/, but for an in-progress, possibly-unsaved
        datastore definition -- used by the manager's "New Datastore"
        dialog and the editor's local-datastore panel before either has
        been saved.

        Optional `local_datastores`: {name: <same per-field shape as this
        request's own top-level definition>} -- when previewing a panel-
        local datastore whose own access_type=datastore names a *local*
        sibling (source_datastore_scope='local'), that sibling has no saved
        row to resolve against yet either, so the editor sends its
        in-progress definition along too (see
        services._resolve_source_datastore). Every caller that isn't
        previewing a panel-local definition simply omits this.
        """
        data = request.data
        ds = datastore_from_dict(data)
        local_datastores = {
            name: datastore_from_dict(d) for name, d in (data.get('local_datastores') or {}).items()
        }
        return _run_preview(ds, data, local_datastores=local_datastores or None)

    @action(detail=True, methods=['post'])
    def duplicate(self, request, pk=None):
        """Clones this datastore under a new id (derived from the given name,
        or "{id}-copy" if none given -- there's no separate "name" field
        here, same convention as connections.views.DataConnectionViewSet).
        Does not carry over last_result/last_run_at/last_error -- a fresh
        clone hasn't run yet.
        """
        original = self.get_object()
        name = (request.data.get('name') or f'{original.id}-copy').strip()
        clone = Datastore.objects.create(
            id=unique_slug_id(Datastore, name),
            source_type=original.source_type,
            access_type=original.access_type,
            connection=original.connection,
            sql_def=original.sql_def,
            inline_sql=original.inline_sql,
            row_limit=original.row_limit,
            cache_seconds=original.cache_seconds,
            object_key=original.object_key,
            object_url=original.object_url,
            body=original.body,
            data_url=original.data_url,
            request_method=original.request_method,
            request_params=original.request_params,
            request_headers=original.request_headers,
            request_body=original.request_body,
            file_path=original.file_path,
            file_expression=original.file_expression,
            source_datastore=original.source_datastore,
            renderer_type=original.renderer_type,
            renderer_config=original.renderer_config,
            default_params=original.default_params,
            refresh_mode=original.refresh_mode,
            cron_schedule=original.cron_schedule,
        )
        return Response(DatastoreSerializer(clone).data, status=201)

    @action(detail=True)
    def params(self, request, pk=None):
        """${param} names discovered across this datastore's own metadata."""
        return Response(self.get_object().discover_param_names())

    @action(detail=False, methods=['post'], url_path='import')
    def import_json(self, request):
        """Imports one (or more) datastores from JSON previously produced by
        a datastore row's own Export action in the manager UI. Upserts by
        id. The manager only ever posts a single-item list here (per-item
        import, not a bulk restore -- see specs/datasource_enhancements.md),
        but the endpoint itself doesn't care how many rows are in the payload.
        """
        payload = request.data if isinstance(request.data, list) else request.data.get('datastores', [])
        created, updated, errors = [], [], []
        for row in payload:
            ds_id = row.get('id')
            if not ds_id:
                errors.append({'error': 'missing id', 'row': row})
                continue
            instance = Datastore.objects.filter(pk=ds_id).first()
            serializer = DatastoreSerializer(instance, data=row, partial=True)
            if serializer.is_valid():
                serializer.save()
                (updated if instance else created).append(ds_id)
            else:
                errors.append({'id': ds_id, 'errors': serializer.errors})
        return Response({'created': created, 'updated': updated, 'errors': errors})
