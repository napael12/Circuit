# Breadboard MCP server

Lets Claude Code create and update Breadboard dashboards from a prompt, by
calling Breadboard's own REST API on your behalf. See
`specs/mcp_interface.md` for the design. This is a standalone script -- it
is not part of the Django backend and does not need the `backend/.venv`.

## Setup

```
pip install -r mcp_server/requirements.txt
```

1. In Breadboard, go to **Portal Management > API Keys** and create a
   personal key. Creating/updating dashboards requires an admin account;
   read-only tools work for any user.
2. From a Claude Code session, in a checkout of this repo:

   ```
   claude mcp add breadboard \
     --env BREADBOARD_URL=https://your-breadboard-host \
     --env BREADBOARD_API_KEY=bb_... \
     -- python mcp_server/server.py
   ```

   (`BREADBOARD_URL` can be `http://localhost:8000` for a local dev server.)

3. Prompt normally, e.g.: "create a dashboard called `weekly-sales` using
   the `sales` datastore: a bar chart of revenue by region, and a datatable
   below it." Claude will look at `list_datastores`/`preview_datastore` to
   find real columns, read the `schema://`/`spec://` resources for the
   dashboard JSON schema, and call `create_dashboard`.

## Resources

| Resource | What it is |
|---|---|
| `schema://dashboard_content.schema.json` | Machine-checkable JSON Schema for `create_dashboard`/`update_dashboard`'s `content` argument |
| `schema://datastore.schema.json` | Machine-checkable JSON Schema for a Datastore record (`get_datastore`/`list_datastores`, and `PanelDatastoreRef.scope=local` entries) |
| `spec://*.md` | The same shapes in prose, with the rationale behind each field (`panel_design.md`, `control_attributes.md`, `kpi.md`, `pivot.md`, `drilldown.md`, `totals-function.md`, `link.md`, `datastore-postprocessor.md`) |

The two schema files live in `mcp_server/schemas/` and are generated from
`frontend/src/api/types.ts` + `backend/datastore/models.py` -- regenerate
them by hand if those drift.

## Tools

| Tool | What it does |
|---|---|
| `list_dashboards(search?)` | List dashboards you can see |
| `get_dashboard(id_or_slug)` | Fetch one dashboard's full JSON |
| `create_dashboard(id, name, content, ...)` | Create a dashboard |
| `update_dashboard(id_or_slug, ...)` | Partially update a dashboard |
| `duplicate_dashboard(id_or_slug, new_name?)` | Clone a dashboard |
| `list_datastores(search?)` | List datastores you can see |
| `preview_datastore(id, params?, limit?)` | Run a datastore now, see real rows |

## Debugging

`mcp dev mcp_server/server.py` opens the MCP Inspector against this server
without needing Claude Code at all -- useful for trying tools/resources by
hand against a real `BREADBOARD_URL`/`BREADBOARD_API_KEY`.
