"""MCP server for AI-driven Breadboard dashboard design (specs/mcp_interface.md).

Run locally by each user's own Claude Code (stdio transport) -- it never
talks to the database directly, only to the already-deployed Breadboard
REST API, using that user's personal API key (same `bb_...` keys issued
under Portal Management > API Keys, see backend/apikeys). Every tool here
is a thin wrapper over an existing endpoint, so permissions/role checks/
validation are all enforced by the backend exactly as they are for the
browser Manager app.

Configure via environment variables before registering with Claude Code:
  BREADBOARD_URL      e.g. https://breadboard.example.com
  BREADBOARD_API_KEY  a personal key from Portal Management > API Keys

    claude mcp add breadboard \\
        --env BREADBOARD_URL=https://breadboard.example.com \\
        --env BREADBOARD_API_KEY=bb_... \\
        -- python mcp_server/server.py
"""
from __future__ import annotations

from pathlib import Path

from mcp.server.mcpserver import MCPServer

from client import BreadboardClient, BreadboardError

REPO_ROOT = Path(__file__).resolve().parent.parent
SPECS_DIR = REPO_ROOT / 'specs'
SCHEMAS_DIR = Path(__file__).resolve().parent / 'schemas'

# specs/*.md files that describe the dashboard (Panel.content) JSON schema
# and its control types -- read fresh from the checkout at call time, so
# these resources never drift out of sync with the actual code the way an
# embedded copy would.
SCHEMA_SPECS = [
    'panel_design.md',
    'control_attributes.md',
    'kpi.md',
    'pivot.md',
    'drilldown.md',
    'totals-function.md',
    'link.md',
    'datastore-postprocessor.md',
]

# mcp_server/schemas/*.json -- machine-checkable JSON Schemas for the same
# shapes the specs above describe in prose, generated from
# frontend/src/api/types.ts and backend/datastore/models.py. Prefer these
# for validating a `content`/datastore document; use the spec:// markdown
# for the rationale/behavior behind each field.
JSON_SCHEMAS = [
    'dashboard_content.schema.json',
    'datastore.schema.json',
]

mcp = MCPServer(
    name='breadboard',
    instructions=(
        'Tools for designing and managing Breadboard dashboards ("panels"). '
        'A dashboard is a JSON document with a \'layout\' tree of controls '
        '(datatable, chart, kpi, pivot, ...) that each read data from an '
        'existing Datastore by id. Read schema://dashboard_content.schema.json '
        'for the exact, machine-checkable shape of the `content` argument to '
        'create_dashboard/update_dashboard, and schema://datastore.schema.json '
        'for the Datastore shape referenced by PanelDatastoreRef.scope=local '
        'entries and returned by list_datastores/preview_datastore. The '
        'spec:// resources cover the same ground in prose, with the '
        'rationale behind each field. Before writing a dashboard: '
        'list_datastores to find the right one, preview_datastore to see its '
        'real columns/rows, and optionally get_dashboard on an existing panel '
        'to see a real, working example. Creating or updating a dashboard '
        'requires the registered API key to belong to a Breadboard admin.'
    ),
)


def _client() -> BreadboardClient:
    return BreadboardClient()


def _make_reader(path: Path):
    def _read() -> str:
        return path.read_text(encoding='utf-8')

    return _read


def _register_spec_resources() -> None:
    for filename in SCHEMA_SPECS:
        path = SPECS_DIR / filename
        if not path.exists():
            continue
        mcp.resource(
            f'spec://{filename}',
            name=filename,
            description=f'Breadboard dashboard-schema reference: specs/{filename}',
            mime_type='text/markdown',
        )(_make_reader(path))


def _register_json_schema_resources() -> None:
    for filename in JSON_SCHEMAS:
        path = SCHEMAS_DIR / filename
        if not path.exists():
            continue
        mcp.resource(
            f'schema://{filename}',
            name=filename,
            description=f'Machine-checkable JSON Schema: mcp_server/schemas/{filename}',
            mime_type='application/schema+json',
        )(_make_reader(path))


_register_spec_resources()
_register_json_schema_resources()


@mcp.tool()
def list_dashboards(search: str = '') -> list[dict]:
    """List dashboards (Panels) visible to this API key's user. `search`
    (optional) matches case-insensitively against id/name/category/
    subcategory. Returns id, name, slug, category, description and
    timestamps -- not the full `content` tree (use get_dashboard for that)."""
    panels = _client().list_panels()
    if search:
        needle = search.lower()
        panels = [
            p
            for p in panels
            if needle in ' '.join(str(p.get(k, '')) for k in ('id', 'name', 'category', 'subcategory')).lower()
        ]
    return [{k: p.get(k) for k in ('id', 'name', 'slug', 'category', 'subcategory', 'description', 'updated_at')} for p in panels]


@mcp.tool()
def get_dashboard(id_or_slug: str) -> dict:
    """Fetch one dashboard's full record, including its `content` JSON tree
    (parameters/datastores/layout) -- use this to see a real, working
    example before writing a new one."""
    return _client().get_panel(id_or_slug)


@mcp.tool()
def create_dashboard(
    id: str,
    name: str,
    content: dict,
    category: str = '',
    subcategory: str = '',
    description: str = '',
) -> dict:
    """Create a new dashboard. `content` must match
    schema://dashboard_content.schema.json: {"parameters": [...],
    "datastores": [...], "content": [{"type": "layout", ...}]} -- exactly
    one layout root. `id` must be URL-safe (slug) and not already in use.
    Requires the registered API key's user to be a Breadboard admin."""
    try:
        return _client().create_panel(id, name, content, category=category, subcategory=subcategory, description=description)
    except BreadboardError as exc:
        raise ValueError(str(exc)) from None


@mcp.tool()
def update_dashboard(
    id_or_slug: str,
    content: dict | None = None,
    name: str | None = None,
    category: str | None = None,
    subcategory: str | None = None,
    description: str | None = None,
) -> dict:
    """Partially update an existing dashboard -- only the fields passed are
    changed. Requires the registered API key's user to be a Breadboard
    admin."""
    fields = {
        k: v
        for k, v in {
            'content': content,
            'name': name,
            'category': category,
            'subcategory': subcategory,
            'description': description,
        }.items()
        if v is not None
    }
    if not fields:
        raise ValueError('Nothing to update -- pass at least one field.')
    try:
        return _client().update_panel(id_or_slug, **fields)
    except BreadboardError as exc:
        raise ValueError(str(exc)) from None


@mcp.tool()
def duplicate_dashboard(id_or_slug: str, new_name: str = '') -> dict:
    """Clone an existing dashboard under a new id (derived from `new_name`,
    or "{original}-copy" if omitted), keeping the same content."""
    try:
        return _client().duplicate_panel(id_or_slug, new_name or None)
    except BreadboardError as exc:
        raise ValueError(str(exc)) from None


@mcp.tool()
def list_datastores(search: str = '') -> list[dict]:
    """List datastores visible to this API key's user -- these are what a
    dashboard's chart/datatable/kpi controls reference by id. `search`
    (optional) matches case-insensitively against id/description."""
    datastores = _client().list_datastores()
    if search:
        needle = search.lower()
        datastores = [d for d in datastores if needle in f"{d.get('id', '')} {d.get('description', '')}".lower()]
    return [{k: d.get(k) for k in ('id', 'description', 'source_type', 'refresh_mode')} for d in datastores]


@mcp.tool()
def preview_datastore(id: str, params: dict | None = None, limit: int = 10) -> dict:
    """Run a datastore now and return real rows -- use this to see actual
    column names/types before referencing the datastore in a chart,
    datatable or kpi. `params` are the datastore's own parameters, if any."""
    try:
        return _client().run_datastore(id, params=params, limit=limit)
    except BreadboardError as exc:
        raise ValueError(str(exc)) from None


if __name__ == '__main__':
    mcp.run()
