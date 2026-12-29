"""Thin HTTP client for the subset of Breadboard's REST API the MCP server
uses (specs/mcp_interface.md): Panels and Datastores, authenticated the same
way the pull/push API already is (backend/apikeys) -- an `X-API-Key` header
resolving to a Django user, subject to that user's own permissions.

No business logic lives here -- every method is a direct call to an existing
endpoint (see backend/breadboard/api_urls.py). Validation, role checks and
permissions are all enforced server-side, exactly as they are for the
browser Manager app.
"""
from __future__ import annotations

import os

import httpx


class BreadboardError(RuntimeError):
    """Raised for any non-2xx response, with the server's own detail message
    (if any) surfaced so the calling agent sees a useful reason rather than
    a raw HTTP status."""


class BreadboardClient:
    def __init__(self, base_url: str | None = None, api_key: str | None = None):
        base_url = base_url or os.environ.get('BREADBOARD_URL')
        api_key = api_key or os.environ.get('BREADBOARD_API_KEY')
        if not base_url:
            raise RuntimeError('BREADBOARD_URL is not set (e.g. https://breadboard.example.com).')
        if not api_key:
            raise RuntimeError('BREADBOARD_API_KEY is not set (create one under Portal Management > API Keys).')
        self._http = httpx.Client(
            base_url=base_url.rstrip('/') + '/api/',
            headers={'X-API-Key': api_key},
            timeout=30.0,
        )

    def close(self) -> None:
        self._http.close()

    def _request(self, method: str, path: str, **kwargs) -> dict | list:
        response = self._http.request(method, path, **kwargs)
        if response.status_code >= 400:
            message = response.text or f'HTTP {response.status_code}'
            try:
                body = response.json()
            except ValueError:
                body = None
            if isinstance(body, dict):
                if 'detail' in body:
                    message = body['detail']
                else:
                    # DRF serializer validation errors: {"field": ["msg", ...], ...}
                    message = '; '.join(
                        f"{field}: {' '.join(msgs) if isinstance(msgs, list) else msgs}" for field, msgs in body.items()
                    )
            raise BreadboardError(f'{method} {path} -> {response.status_code}: {message}')
        if response.status_code == 204 or not response.content:
            return {}
        return response.json()

    # -- Panels (dashboards) -------------------------------------------

    def list_panels(self) -> list[dict]:
        # PanelViewSet has no server-side search/filter backend -- callers
        # that want to narrow this down (see server.py's list_dashboards
        # tool) filter the returned list themselves.
        return self._request('GET', 'panels/')

    def get_panel(self, id_or_slug: str) -> dict:
        return self._request('GET', f'panels/{id_or_slug}/')

    def create_panel(self, id: str, name: str, content: dict, **fields) -> dict:
        body = {'id': id, 'name': name, 'content': content, **fields}
        return self._request('POST', 'panels/', json=body)

    def update_panel(self, id_or_slug: str, **fields) -> dict:
        return self._request('PATCH', f'panels/{id_or_slug}/', json=fields)

    def duplicate_panel(self, id_or_slug: str, name: str | None = None) -> dict:
        body = {'name': name} if name else {}
        return self._request('POST', f'panels/{id_or_slug}/duplicate/', json=body)

    # -- Datastores -------------------------------------------------------

    def list_datastores(self) -> list[dict]:
        # Same story as list_panels: no server-side search, filter client-side.
        return self._request('GET', 'datastores/')

    def get_datastore(self, id: str) -> dict:
        return self._request('GET', f'datastores/{id}/')

    def run_datastore(self, id: str, params: dict | None = None, limit: int | None = None) -> dict:
        body: dict = {}
        if params:
            body['params'] = params
        if limit:
            body['limit'] = limit
        return self._request('POST', f'datastores/{id}/data/', json=body)
