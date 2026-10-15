"""Renderer interface (specs/datasource_enhancements.md): turns the raw
content a REST/S3/File datasource retrieves into rows/columns (a list of
plain dicts -- the same shape datastore.engine.execute_query already
returns for SQL, and what the frontend data grid controls already consume).

Each renderer_type maps to a function below taking (raw, config) and
returning list[dict] -- except 'none' ("No Processing"), which returns the
raw text itself, unparsed (see render_none). To add a new renderer: add a
function and register it in RENDERERS.
"""
from __future__ import annotations

import csv
import io
import json


def _as_text(raw) -> str:
    return raw.decode('utf-8') if isinstance(raw, (bytes, bytearray)) else raw


def render_json(raw, config: dict) -> list[dict]:
    """JsonPath-based extraction: config = {"json_format"?, "root_path"?, "columns"?: [{"name", "path"}]}.

    ``json_format`` (default "records") picks which of pandas' own
    ``read_json(orient=...)`` list-shaped conventions the selected JSON node
    uses -- "index"/"columns"/"table" aren't offered here, they don't fit
    this renderer's row/column model the way these three do:

    - "records": ``[{"col1": v, ...}, ...]`` -- the original/default
      behaviour. ``root_path`` (default "$") selects the row nodes; when it
      resolves to a single JSON array, that array's elements are the rows.
      Each column's ``path`` is a JsonPath evaluated relative to its own row
      node (not the whole document) -- omit ``columns`` entirely to pass
      matched row objects through as-is.
    - "split": ``{"columns": [...], "data": [[...], ...]}`` (pandas'
      ``to_json(orient="split")`` shape) -- ``root_path`` selects this
      object (default "$", i.e. the whole document already has this shape).
      ``data``'s rows pair up with the document's own ``columns`` list
      positionally; this renderer's own ``columns``, if given, renames them
      the same way render_delimited's ``columns`` renames a header row (by
      position -- each entry's ``path`` is unused, only ``name``).
    - "values": ``[[v1, v2, ...], ...]`` -- ``root_path`` selects this bare
      array; there are no column names anywhere in the document, so this
      renderer's own ``columns`` supplies them positionally (``name`` only,
      ``path`` unused) -- a position past the end of ``columns`` falls back
      to "col{N}" (1-indexed).
    """
    from jsonpath_ng.ext import parse

    if isinstance(raw, (str, bytes, bytearray)) and not _as_text(raw).strip():
        # A ${param}-substituted body that resolves to nothing (e.g. no
        # selection made yet) is the normal "no data" case, not malformed
        # JSON -- same empty-list convention render_delimited already uses
        # for a blank input, rather than a raw JSON-parse 500.
        return []
    doc = json.loads(_as_text(raw)) if isinstance(raw, (str, bytes, bytearray)) else raw
    root_path = config.get('root_path') or '$'
    json_format = config.get('json_format') or 'records'
    columns = config.get('columns') or []

    if json_format == 'split':
        matches = parse(root_path).find(doc)
        selected = matches[0].value if matches and isinstance(matches[0].value, dict) else {}
        doc_names = list(selected.get('columns') or [])
        names = [
            (columns[i]['name'] if i < len(columns) and columns[i].get('name') else doc_names[i])
            for i in range(len(doc_names))
        ]
        return [dict(zip(names, row)) for row in (selected.get('data') or [])]

    if json_format == 'values':
        matches = parse(root_path).find(doc)
        selected = matches[0].value if matches and isinstance(matches[0].value, list) else []

        def name_for(i: int) -> str:
            if i < len(columns) and columns[i].get('name'):
                return columns[i]['name']
            return f'col{i + 1}'

        return [{name_for(i): v for i, v in enumerate(row)} for row in selected]

    # "records" (default) -- unchanged from the original implementation.
    row_nodes = [match.value for match in parse(root_path).find(doc)]
    if len(row_nodes) == 1 and isinstance(row_nodes[0], list):
        row_nodes = row_nodes[0]

    if not columns:
        return [node for node in row_nodes if isinstance(node, dict)]

    rows = []
    for node in row_nodes:
        row = {}
        for col in columns:
            name = col['name']
            matches = parse(col.get('path') or name).find(node)
            row[name] = matches[0].value if matches else None
        rows.append(row)
    return rows


def render_xml(raw, config: dict) -> list[dict]:
    """XPath-based extraction: config = {"root_path", "columns": [{"name", "path"}]}.

    ``root_path`` selects the row elements; each column's ``path`` is an
    XPath expression evaluated relative to the row element (element text
    content, or an attribute/text() result).
    """
    from lxml import etree

    text = _as_text(raw)
    tree = etree.fromstring(text.encode('utf-8') if isinstance(text, str) else text)
    row_nodes = tree.xpath(config.get('root_path') or '//*')
    columns = config.get('columns') or []

    def extract(node, path):
        result = node.xpath(path)
        if isinstance(result, list):
            if not result:
                return None
            result = result[0]
        return result.text if hasattr(result, 'text') else str(result)

    return [
        {col['name']: extract(node, col.get('path') or col['name']) for col in columns}
        for node in row_nodes
    ]


def render_delimited(raw, config: dict) -> list[dict]:
    """config = {"delimiter": ",", "has_header": true, "quote_char"?: '"', "columns"?: [name, ...]}.

    ``columns`` supplies explicit column names -- required when
    has_header=false, optional (renames the header row) when true.
    ``quote_char`` (the "text qualifier") defaults to '"'; pass '' to disable
    quoting entirely (csv.QUOTE_NONE).
    """
    text = _as_text(raw)
    delimiter = config.get('delimiter') or ','
    has_header = config.get('has_header', True)
    explicit_columns = config.get('columns')
    quote_char = config.get('quote_char', '"')

    if quote_char:
        reader_kwargs = {'quotechar': quote_char}
    else:
        reader_kwargs = {'quoting': csv.QUOTE_NONE}
    data_rows = list(csv.reader(io.StringIO(text), delimiter=delimiter, **reader_kwargs))
    if not data_rows:
        return []
    if has_header:
        names = explicit_columns or data_rows[0]
        data_rows = data_rows[1:]
    else:
        names = explicit_columns or [f'col{i + 1}' for i in range(len(data_rows[0]))]

    return [dict(zip(names, row)) for row in data_rows]


def render_none(raw, config: dict):
    """'No Processing' (Datastore.RENDERER_NONE): passes the raw fetched
    content straight through as text, with no row parsing at all -- used
    when this datastore exists purely to supply raw content to another
    datastore (access_type=datastore, see services.get_datastore_raw_output),
    or when the raw document itself, not a parsed table, is genuinely what's
    wanted. Unlike every other renderer here, this does NOT return list[dict]
    -- callers that always expect tabular rows (row_limit slicing, a table
    control) degrade gracefully (see services._run_uncached's isinstance
    check; a control just renders it as an empty table).
    """
    return _as_text(raw)


def render_fixed_width(raw, config: dict) -> list[dict]:
    """config = {"fields": [{"name": "col1", "width": 10}, ...]} -- fields read left to right."""
    text = _as_text(raw)
    fields = config.get('fields') or []
    rows = []
    for line in text.splitlines():
        if not line.strip():
            continue
        row = {}
        pos = 0
        for field in fields:
            width = int(field['width'])
            row[field['name']] = line[pos:pos + width].strip()
            pos += width
        rows.append(row)
    return rows


RENDERERS = {
    'none': render_none,
    'json': render_json,
    'xml': render_xml,
    'delimited': render_delimited,
    'fixed_width': render_fixed_width,
}


def render(renderer_type: str, raw, config: dict | None) -> list[dict]:
    fn = RENDERERS.get(renderer_type)
    if fn is None:
        raise ValueError(f'Unknown renderer type: {renderer_type}')
    return fn(raw, config or {})
