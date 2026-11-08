"""specs/datastore-postprocessor.md: lets an admin transform a Datastore's
rendered output before it's cached/returned/pushed.

The spec originally asked for a free-text Python script box ("only pandas,
numpy, scipy and json would be supported"). That was deliberately not built:
a library whitelist alone doesn't stop ``pd.read_csv(url)``,
``df.query(...)``/``df.eval(...)`` (each its own un-auditable
mini-interpreter over a string), or ordinary dunder-attribute sandbox
escapes -- closing those gaps properly needs real process isolation, which
is a lot of new infrastructure for what the actual need turned out to be:
updating/creating columns, grouping, and sorting.

Instead, ``postprocessor_ops`` is a fixed, ordered list of typed steps
(see ``_OPS`` below), each dispatched straight to one specific pandas call
-- never a generic ``getattr(df, op['type'])(...)``, which would reopen the
exact attribute-driven surface this design exists to avoid. Value
expressions (e.g. ``"revenue - budget"``) are evaluated with ``simpleeval``,
not ``eval``/``pandas.eval`` -- by default it has no import, no attribute
access, no subscripting and no function calls unless explicitly registered,
so there is no "allowed library" to escape out of in the first place: the
user is never handed a ``pandas``/``numpy`` module reference at all.
"""
from __future__ import annotations

import ast
import math
import operator

import pandas as pd
from simpleeval import DEFAULT_OPERATORS, safe_mult, safe_power, simple_eval

MAX_STEPS = 25
MAX_EXPR_LENGTH = 500

_AGG_FUNCTIONS = {'sum', 'mean', 'min', 'max', 'count', 'median', 'std', 'var', 'first', 'last', 'nunique'}


def _series_safe(wrapped, plain):
    """simpleeval's safe_mult/safe_power wrap the plain operator with a
    length/magnitude check meant to block string-repetition/huge-exponent
    DoS (e.g. "a" * 10**9) -- but that check does e.g. `b * len(a) >
    MAX_STRING_LENGTH`, which against a pandas Series produces another
    Series, and the `if` around it then raises "truth value of a Series is
    ambiguous". A Series operand can only come from one of this datastore's
    own (already row/column-capped) columns, never from a string literal in
    the expression, so the DoS this guards against doesn't apply -- use the
    plain operator for that case and keep the original guard otherwise.
    """
    def op(a, b):
        if isinstance(a, pd.Series) or isinstance(b, pd.Series):
            return plain(a, b)
        return wrapped(a, b)
    return op


# simpleeval's own instance, not the plain stdlib operators -- only Mult/Pow
# (and, for completeness, the two shifts) have this failure mode; every
# other entry (comparisons, Add/Sub/Div, bitwise and/or used for combining
# filter conditions) already works elementwise against a Series unchanged.
_OPERATORS = {
    **DEFAULT_OPERATORS,
    ast.Mult: _series_safe(safe_mult, operator.mul),
    ast.Pow: _series_safe(safe_power, operator.pow),
}


class PostprocessorError(ValueError):
    """Raised for any bad step (unknown type, bad args, missing column) or
    runtime failure -- caught and surfaced wherever a Datastore's own
    fetch/render errors already are (datastore.views._run_preview,
    services.refresh_scheduled), never a separate code path.
    """


def _require(condition: bool, step_index: int, message: str) -> None:
    if not condition:
        raise PostprocessorError(f'Post-processor step {step_index + 1}: {message}')


def _eval_expr(expr, df: pd.DataFrame, step_index: int):
    if not isinstance(expr, str) or not expr.strip():
        raise PostprocessorError(f'Post-processor step {step_index + 1}: expression is required.')
    if len(expr) > MAX_EXPR_LENGTH:
        raise PostprocessorError(f'Post-processor step {step_index + 1}: expression is too long.')
    try:
        # Passing whole Series as the expression's names makes ordinary
        # operators (+, -, *, /, comparisons) vectorize for free, via
        # Series.__add__/__gt__/etc -- simpleeval just applies Python's
        # normal operators to whatever the names resolve to, with no
        # function-call/attribute/import surface unless we register one
        # (we don't). `_OPERATORS` is simpleeval's own defaults with only
        # Mult/Pow swapped for a Series-safe version -- see _series_safe.
        return simple_eval(expr, operators=_OPERATORS, names={col: df[col] for col in df.columns})
    except PostprocessorError:
        raise
    except Exception as exc:  # noqa: BLE001 - any simpleeval/operator failure becomes a clear, sanitized step error
        raise PostprocessorError(f'Post-processor step {step_index + 1}: invalid expression ({exc}).') from exc


def _columns_exist(df: pd.DataFrame, names: list, step_index: int) -> None:
    missing = [n for n in names if n not in df.columns]
    _require(not missing, step_index, f'unknown column(s): {", ".join(missing)}')


def _op_assign(df: pd.DataFrame, op: dict, step_index: int) -> pd.DataFrame:
    column = op.get('column')
    _require(isinstance(column, str) and column.strip(), step_index, 'a column name is required.')
    value = _eval_expr(op.get('expr'), df, step_index)
    df = df.copy()
    df[column] = value
    return df


def _op_rename(df: pd.DataFrame, op: dict, step_index: int) -> pd.DataFrame:
    mapping = op.get('mapping')
    _require(isinstance(mapping, dict) and mapping, step_index, 'a rename mapping is required.')
    _columns_exist(df, list(mapping.keys()), step_index)
    return df.rename(columns=mapping)


def _op_drop(df: pd.DataFrame, op: dict, step_index: int) -> pd.DataFrame:
    columns = op.get('columns')
    _require(isinstance(columns, list) and columns, step_index, 'at least one column is required.')
    _columns_exist(df, columns, step_index)
    return df.drop(columns=columns)


def _op_filter(df: pd.DataFrame, op: dict, step_index: int) -> pd.DataFrame:
    mask = _eval_expr(op.get('expr'), df, step_index)
    _require(isinstance(mask, pd.Series) and mask.dtype == bool, step_index, 'filter expression must be a comparison (e.g. "qty > 0").')
    return df[mask]


def _op_groupby(df: pd.DataFrame, op: dict, step_index: int) -> pd.DataFrame:
    by = op.get('by')
    agg = op.get('agg')
    _require(isinstance(by, list) and by, step_index, 'at least one "group by" column is required.')
    _require(isinstance(agg, dict) and agg, step_index, 'at least one aggregation is required.')
    _columns_exist(df, by, step_index)
    _columns_exist(df, list(agg.keys()), step_index)
    bad_funcs = [f for f in agg.values() if f not in _AGG_FUNCTIONS]
    _require(not bad_funcs, step_index, f'unknown aggregation(s): {", ".join(map(str, bad_funcs))}')
    return df.groupby(by, as_index=False).agg(agg)


def _op_hierarchy(df: pd.DataFrame, op: dict, step_index: int) -> pd.DataFrame:
    """Multi-level rollup for DatatableControl's "Tree Rows" feature
    (frontend buildTreeRows, which nests any flat id/parentId table): unlike
    `groupby` above, which collapses to one row per group, this keeps the
    original rows too, as the deepest level's children -- e.g. `by`=
    ["Global Region", "Region"] produces one synthetic row per distinct
    Global Region (parentId=None), one per distinct (Global Region, Region)
    pair (parented to its Global Region row), and then every original row
    (parented to its own Region row). `agg` (same column->function shape as
    groupby, optional/may be empty) is computed per level the same way, so a
    Global Region row's aggregate spans every row under it, and a Region
    row's spans just its own. Every output row gets synthetic "id"/"parentId"
    columns (overwriting same-named input columns, same convention
    DatatableControl's own default treeIdField/treeParentField already
    expect) -- a group row otherwise only has its `by`-columns-so-far plus
    `agg`'s outputs, every other column blank, matching groupby's own
    "unconfigured column -> blank" convention; a leaf row keeps every
    original column untouched.

    Every row also gets a "nodeLabel" column: a group row's own distinguishing
    value -- the last (deepest) `by` column reached at its level, e.g. a
    Global Region row's nodeLabel is its Global Region, a Region row's is its
    Region -- never the full ancestor path, since DatatableControl.treeLabelField
    already renders at the node's own indent, with ancestors visible as their
    own rows above it. A leaf row's nodeLabel is the same: `by`'s last
    (deepest) column, so e.g. leaves nested under a Region row display their
    own Region, matching their parent group's own label convention.

    `mergeSingleLeaf` (optional, default off): a deepest-level group node
    with exactly one leaf under it carries no information that leaf doesn't
    already have (same `by`-column values) plus the leaf's own other
    columns -- so instead of a parent row immediately followed by its single,
    largely-redundant child, fold the leaf's columns into the group row and
    drop the leaf (see _merge_single_leaf_groups). A group with more than one
    leaf is left exactly as-is, since there both rows carry distinct
    information.
    """
    by = op.get('by')
    agg = op.get('agg') or {}
    _require(isinstance(by, list) and by, step_index, 'at least one "group by" column is required.')
    _columns_exist(df, by, step_index)
    if agg:
        _columns_exist(df, list(agg.keys()), step_index)
        bad_funcs = [f for f in agg.values() if f not in _AGG_FUNCTIONS]
        _require(not bad_funcs, step_index, f'unknown aggregation(s): {", ".join(map(str, bad_funcs))}')

    df = df.reset_index(drop=True)
    id_by_key: dict[tuple, str] = {}
    group_rows: list[dict] = []
    for level in range(len(by)):
        cols = by[: level + 1]
        # groupby(...).agg(...) already drops a NaN-containing key by default
        # (pandas' own dropna=True) -- drop_duplicates doesn't, so without
        # this a row missing one of `cols` would otherwise mint a node whose
        # id literally ends "::nan" (str(float('nan')) == 'nan'). Matching
        # groupby's default here keeps the two branches' row-omission policy
        # consistent regardless of whether `agg` happens to be set.
        grouped = df.groupby(cols, as_index=False).agg(agg) if agg else df[cols].dropna(subset=cols).drop_duplicates()
        for _, row in grouped.iterrows():
            key = tuple(row[c] for c in cols)
            node_id = f'h{level}::' + '::'.join(str(v) for v in key)
            id_by_key[key] = node_id
            record = row.to_dict()
            record['id'] = node_id
            record['parentId'] = id_by_key.get(key[:-1]) if level > 0 else None
            record['nodeLabel'] = key[-1]
            group_rows.append(record)

    leaves = df.copy()
    leaves['id'] = [f'leaf::{i}' for i in leaves.index]
    leaves['parentId'] = [id_by_key.get(key) for key in df[by].itertuples(index=False, name=None)]
    leaves['nodeLabel'] = df[by[-1]]

    if op.get('mergeSingleLeaf'):
        group_rows, leaves = _merge_single_leaf_groups(group_rows, leaves)

    return pd.concat([pd.DataFrame(group_rows), leaves], ignore_index=True, sort=False)


def _merge_single_leaf_groups(group_rows: list[dict], leaves: pd.DataFrame) -> tuple[list[dict], pd.DataFrame]:
    """A leaf's "parentId" always names a deepest-level group (by construction
    above, every leaf's key is the full `by` tuple) -- so a group with
    exactly one leaf is foldable: that leaf already carries the group's own
    `by`-column values plus everything else, so keep the leaf's data but the
    group's own id/parentId/nodeLabel, and drop the now-redundant leaf row.
    A group with zero (orphaned by a NaN `by` value -- see the dropna note
    above) or multiple leaves is returned untouched.
    """
    counts = leaves['parentId'].value_counts()
    singleton_parent_ids = set(counts[counts == 1].index)
    if not singleton_parent_ids:
        return group_rows, leaves

    leaf_by_parent = {row['parentId']: row for row in leaves.to_dict(orient='records') if row['parentId'] in singleton_parent_ids}
    merged_rows = [
        {**leaf_by_parent[record['id']], 'id': record['id'], 'parentId': record['parentId'], 'nodeLabel': record['nodeLabel']}
        if record['id'] in leaf_by_parent
        else record
        for record in group_rows
    ]
    remaining_leaves = leaves[~leaves['parentId'].isin(singleton_parent_ids)]
    return merged_rows, remaining_leaves


def _op_sort(df: pd.DataFrame, op: dict, step_index: int) -> pd.DataFrame:
    by = op.get('by')
    _require(isinstance(by, list) and by, step_index, 'at least one "sort by" column is required.')
    _columns_exist(df, by, step_index)
    return df.sort_values(by=by, ascending=bool(op.get('ascending', True)))


_OPS = {
    'assign': _op_assign,
    'rename': _op_rename,
    'drop': _op_drop,
    'filter': _op_filter,
    'groupby': _op_groupby,
    'hierarchy': _op_hierarchy,
    'sort': _op_sort,
}


def validate_ops(ops) -> None:
    """Static shape/policy checks only (no data to run against yet) -- used
    by DatastoreSerializer.validate() so a broken pipeline is rejected at
    Save, not first discovered on preview/run. Shares `_OPS`'s type/arg
    shape with apply_ops below so there's exactly one policy, not two.
    """
    if not isinstance(ops, list):
        raise PostprocessorError('Post-processor steps must be a list.')
    if len(ops) > MAX_STEPS:
        raise PostprocessorError(f'A post-processor pipeline can have at most {MAX_STEPS} steps.')
    for i, op in enumerate(ops):
        if not isinstance(op, dict) or 'type' not in op:
            raise PostprocessorError(f'Post-processor step {i + 1}: missing "type".')
        if op['type'] not in _OPS:
            raise PostprocessorError(f'Post-processor step {i + 1}: unknown step type "{op["type"]}".')


def apply_ops(df: pd.DataFrame, ops: list) -> pd.DataFrame:
    validate_ops(ops)
    for i, op in enumerate(ops):
        df = _OPS[op['type']](df, op, i)
    return df


def _json_safe(value):
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    return value


def apply(ds, result: list[dict]) -> list[dict]:
    """Entry point called from datastore.services._run_uncached -- a no-op
    passthrough when the feature is off, so every existing datastore's
    behavior is byte-for-byte unchanged.
    """
    if not getattr(ds, 'postprocessor_enabled', False):
        return result
    ops = getattr(ds, 'postprocessor_ops', None) or []
    if not ops:
        return result

    df = pd.DataFrame(result)
    df = apply_ops(df, ops)
    # NaN/NaT (missing numeric cells, e.g. after an outer merge-like groupby)
    # have no JSON representation -- normalize to None like every other
    # null this app already round-trips, rather than leaking a bare `NaN`
    # token into a response shape every other code path expects as plain
    # list[dict]/JSON.
    df = df.astype(object).where(pd.notnull(df), None)
    records = df.to_dict(orient='records')
    return [{k: _json_safe(v) for k, v in row.items()} for row in records]
