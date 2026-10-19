import { useEffect } from 'react'
import Plotly from 'plotly.js/lib/core'
import bar from 'plotly.js/lib/bar'
import box from 'plotly.js/lib/box'
import candlestick from 'plotly.js/lib/candlestick'
import heatmap from 'plotly.js/lib/heatmap'
import histogram from 'plotly.js/lib/histogram'
import pie from 'plotly.js/lib/pie'
import scatter from 'plotly.js/lib/scatter'
import sunburst from 'plotly.js/lib/sunburst'
import surface from 'plotly.js/lib/surface'
import treemap from 'plotly.js/lib/treemap'
import createPlotlyComponent from 'react-plotly.js/factory'

import type { PanelDatastoreRef } from '../../api/types'
import { useDatastore } from '../../hooks/useDatastore'
import { getFieldValue } from '../../utils/panelFormat'
import { substituteParams } from '../../utils/panelTemplating'

// A custom bundle (plotly.js core + just these trace families) rather than
// plotly.js-basic-dist, which has neither heatmap nor the finance types.
// Registered once at module load.
;(Plotly as unknown as { register: (modules: unknown[]) => void }).register([bar, box, candlestick, heatmap, histogram, pie, scatter, sunburst, surface, treemap])

export const Plot = createPlotlyComponent(Plotly)

// Only these trace families are registered above -- an unrecognized or misspelled
// `type` on a trace degrades to 'scatter' rather than crashing Plotly at render.
export const ALLOWED_TRACE_TYPES = new Set(['bar', 'box', 'candlestick', 'heatmap', 'histogram', 'pie', 'scatter', 'sunburst', 'surface', 'treemap'])
/** heatmap/surface: their `z` must be a genuine 2D grid (rows of `y`, columns of `x`), not one flat value per row -- see gridifyTrace. */
export const GRID_TRACE_TYPES = new Set(['heatmap', 'surface'])

/** Heatmap default: low = green -> high = red (override via traceConfig.colorscale). */
export const HEATMAP_COLORSCALE = [
  [0, '#1a9850'],
  [0.5, '#ffffbf'],
  [1, '#d73027'],
]

/** Datastore column a trace's `series` value is matched against, when the trace sets no seriesField. */
export const DEFAULT_SERIES_FIELD = 'series'

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/** Plain-object recursive merge -- `override` wins on conflicting keys; arrays are replaced wholesale, not concatenated. Both arguments are always either literal object trees built by a control or JSON.parse() output (see the safety note on buildTraceFromConfig below), so this can never merge in a function. */
export function deepMerge(base: Record<string, unknown>, override: Record<string, unknown>): Record<string, unknown> {
  const result: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(override)) {
    const baseValue = result[key]
    if (value && typeof value === 'object' && !Array.isArray(value) && baseValue && typeof baseValue === 'object' && !Array.isArray(baseValue)) {
      result[key] = deepMerge(baseValue as Record<string, unknown>, value as Record<string, unknown>)
    } else {
      result[key] = value
    }
  }
  return result
}

// Matches a string value that is *only* a single #columnName# token (nothing
// else) -- resolves to a per-row array of the column's raw value (numbers
// stay numbers). A dotted path is allowed, same as every other field-path
// lookup in this app (getFieldValue). Hyphens are allowed too -- a global
// datastore's own id/name is a Django SlugField (`[-a-zA-Z0-9_]+`,
// backend/datastore/models.py), so "#my-datastore.column#" is a completely
// ordinary qualified token, not an edge case. A local datastore's name, or a
// raw SQL/JSON/CSV column name, can still contain characters outside this
// set (spaces, unicode, punctuation) -- those can't be referenced by a bare
// token at all, qualified or not; this is a pre-existing limitation of the
// "#...#" token syntax itself, not something either regex can special-case.
const WHOLE_COLUMN_RE = /^#([\w.-]+)#$/
// Matches every #columnName# occurrence within a larger string -- used for
// the "template" case (a string with other text around the token(s)).
const COLUMN_TOKEN_RE = /#([\w.-]+)#/g

/** ${param}-only substitution, recursively through an object/array tree -- used for `plotlyConfig.layout`, which isn't row-scoped so `#column#` doesn't apply there. */
export function substituteParamsDeep(value: unknown, params: Record<string, string>): unknown {
  if (typeof value === 'string') return substituteParams(value, params)
  if (Array.isArray(value)) return value.map((v) => substituteParamsDeep(v, params))
  if (isPlainObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, substituteParamsDeep(v, params)]))
  return value
}

/**
 * Recursively resolves a parsed traceConfig (or plotlyConfig.traces[i]/data[i])
 * tree against a trace's own rows and the panel's current parameter values:
 *
 * - A string that is *exactly* "#column#" (see WHOLE_COLUMN_RE) becomes a
 *   per-row array of that column's raw value -- what every axis/array-valued
 *   Plotly property uses (x, y, z, open/high/low/close, labels, values,
 *   marker.size, marker.color, ...).
 * - A string containing "#column#" tokens *plus other text* first gets
 *   ${param} substitution, then becomes a per-row array of strings, each
 *   row's copy of the template with its own token(s) filled in -- for
 *   text/hovertext-style properties wanting a formatted per-point label.
 * - Any other string gets ${param} substitution only and stays a scalar
 *   (type, mode, name, a literal color, ...). Unknown ${name} is left as-is.
 * - Numbers/booleans/null pass through unchanged; objects/arrays recurse.
 *
 * A whole-match token (e.g. "#orders.total#") whose segment before the
 * *first* dot matches a key in `crossDatastoreRows` resolves against *that*
 * datastore's full, unfiltered rows instead of `rows` -- see
 * `collectCrossDatastoreNames` for the exact (identical) disambiguation
 * condition. Otherwise a dotted path is a nested-field lookup within `rows`,
 * same as always.
 */
export function resolveTraceValue(
  value: unknown,
  rows: Record<string, unknown>[],
  params: Record<string, string>,
  crossDatastoreRows: Record<string, Record<string, unknown>[]>,
): unknown {
  if (typeof value === 'string') {
    const whole = value.match(WHOLE_COLUMN_RE)
    if (whole) {
      const dot = whole[1].indexOf('.')
      if (dot !== -1) {
        const dsName = whole[1].slice(0, dot)
        const path = whole[1].slice(dot + 1)
        const dsRows = crossDatastoreRows[dsName]
        if (dsRows) return dsRows.map((r) => getFieldValue(r, path))
      }
      return rows.map((r) => getFieldValue(r, whole[1]))
    }
    const withParams = substituteParams(value, params)
    COLUMN_TOKEN_RE.lastIndex = 0
    if (COLUMN_TOKEN_RE.test(withParams)) {
      return rows.map((r) => {
        COLUMN_TOKEN_RE.lastIndex = 0
        return withParams.replace(COLUMN_TOKEN_RE, (_match, name: string) => {
          const v = getFieldValue(r, name)
          return v == null ? '' : String(v)
        })
      })
    }
    return withParams
  }
  if (Array.isArray(value)) return value.map((v) => resolveTraceValue(v, rows, params, crossDatastoreRows))
  if (isPlainObject(value)) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveTraceValue(v, rows, params, crossDatastoreRows)]))
  }
  return value
}

/**
 * Read-only walk over a trace-config tree (same shape as `resolveTraceValue`'s
 * own recursion) collecting the datastore names referenced by whole-match
 * qualified tokens -- used to decide which extra datastores a control needs
 * to fetch. Mirrors `resolveTraceValue`'s disambiguation EXACTLY: a dot must
 * be present, and the segment before the first dot must be a *registered*
 * datastore name, or the token is left alone as an ordinary nested-field path
 * (e.g. a datastore named `meta` would otherwise collide with `#meta.symbol#`
 * meaning "this row's own meta.symbol" -- see propertySchemas.ts for the
 * documented, accepted edge case this leaves).
 */
export function collectCrossDatastoreNames(value: unknown, datastoreNames: Set<string>, found: Set<string>): void {
  if (typeof value === 'string') {
    const whole = value.match(WHOLE_COLUMN_RE)
    if (whole) {
      const dot = whole[1].indexOf('.')
      if (dot !== -1) {
        const dsName = whole[1].slice(0, dot)
        if (datastoreNames.has(dsName)) found.add(dsName)
      }
    }
    return
  }
  if (Array.isArray(value)) {
    for (const v of value) collectCrossDatastoreNames(v, datastoreNames, found)
    return
  }
  if (isPlainObject(value)) {
    for (const v of Object.values(value)) collectCrossDatastoreNames(v, datastoreNames, found)
  }
}

/**
 * heatmap/surface need `z` as a genuine 2D grid (z[row][col], with `x`/`y`
 * as the *distinct* column/row coordinate labels, `x.length === z[0].length`
 * and `y.length === z.length`) -- not one x/y/z triple per row the way every
 * other trace type's #column# resolution naturally produces (tidy/long
 * data: one row per (x, y) cell). Reshapes exactly that tidy shape -- flat,
 * equal-length x/y/z arrays -- into the grid Plotly actually wants;
 * otherwise (no z, or z already a 2D array -- a hand-authored literal
 * matrix) leaves the trace alone. Distinct (x, y) pairs keep first-seen
 * order, so a grid built from an already-sorted query reads left-to-right/
 * top-to-bottom as authored.
 */
export function gridifyTrace(trace: Record<string, unknown>): Record<string, unknown> {
  const { x, y, z } = trace
  if (!Array.isArray(x) || !Array.isArray(y) || !Array.isArray(z) || Array.isArray(z[0])) return trace
  if (x.length !== z.length || y.length !== z.length) return trace

  const xOrder: unknown[] = []
  const xIndex = new Map<string, number>()
  const yOrder: unknown[] = []
  const yIndex = new Map<string, number>()
  for (const v of x) {
    const k = String(v)
    if (!xIndex.has(k)) {
      xIndex.set(k, xOrder.length)
      xOrder.push(v)
    }
  }
  for (const v of y) {
    const k = String(v)
    if (!yIndex.has(k)) {
      yIndex.set(k, yOrder.length)
      yOrder.push(v)
    }
  }
  const grid: unknown[][] = yOrder.map(() => xOrder.map(() => null))
  for (let i = 0; i < z.length; i++) {
    grid[yIndex.get(String(y[i]))!][xIndex.get(String(x[i]))!] = z[i]
  }
  return { ...trace, x: xOrder, y: yOrder, z: grid }
}

/**
 * Builds one Plotly trace object from a raw trace-config tree -- either a
 * plotly-trace node's traceConfig/legacyTraceConfig (via PlotlyChartControl's
 * buildTrace, legacy only), or one entry of plotlyConfig.data authored
 * directly on the plotly-chart node, which has no node/form fields of its
 * own and so passes `fallbackName`/`formSeries`/`formSeriesField` as
 * undefined.
 *
 * `series`/`seriesField`, if present, first filter `allRows` down to the
 * rows this trace actually plots (compared as strings, so a numeric series
 * column still matches a typed-in "1"; blank `series`/no key plots the
 * entire dataset) and are then stripped -- they're never passed through to
 * Plotly itself. Everything else in the object is resolved via
 * resolveTraceValue and handed to Plotly close to verbatim.
 *
 * `series`/`seriesField` can come from either `formSeries`/`formSeriesField`
 * (a plotly-trace node's own legacy `series`/`seriesField` fields -- no
 * longer editable via the property panel, see PanelNode's doc comment) or
 * from the raw config itself setting the same two keys -- the raw config
 * wins when it sets one (same "JSON overrides the legacy-field default"
 * precedence `name`/`fallbackName` already use just below), so a trace
 * authored entirely in JSON keeps working unchanged.
 *
 * traceConfig/plotlyConfig are declarative only: the only things that ever
 * flow into Plotly's layout/trace objects are values a control computes
 * itself, plus the result of JSON.parse() on these fields (parsed once,
 * upstream, by PropertyPanel.tsx's JsonControl on blur). JSON.parse can only
 * ever produce plain objects/arrays/strings/numbers/booleans/null -- never a
 * function or anything executable -- so resolving/deep-merging that output
 * into layout/trace props can never inject code. No eval, no `new Function`,
 * no dangerouslySetInnerHTML anywhere in this file or its callers.
 */
export function buildTraceFromConfig(
  raw: Record<string, unknown>,
  allRows: Record<string, unknown>[],
  params: Record<string, string>,
  override: Record<string, unknown>,
  fallbackName: string | undefined,
  crossDatastoreRows: Record<string, Record<string, unknown>[]>,
  formSeries?: string,
  formSeriesField?: string,
): Record<string, unknown> {
  const rawSeries = typeof raw.series === 'string' ? raw.series : undefined
  const rawSeriesField = typeof raw.seriesField === 'string' ? raw.seriesField : undefined
  const seriesValue = rawSeries ?? formSeries
  const seriesField = rawSeriesField ?? formSeriesField ?? DEFAULT_SERIES_FIELD
  const series = seriesValue ? substituteParams(seriesValue, params) : undefined
  const rows = series ? allRows.filter((r) => String(getFieldValue(r, seriesField)) === series) : allRows
  const { series: _series, seriesField: _seriesField, ...rest } = raw

  const resolved = resolveTraceValue(rest, rows, params, crossDatastoreRows) as Record<string, unknown>
  const type = ALLOWED_TRACE_TYPES.has(String(resolved.type ?? '')) ? String(resolved.type) : 'scatter'
  let trace: Record<string, unknown> = { ...resolved, type }
  if (!trace.name) trace.name = fallbackName || undefined
  if (GRID_TRACE_TYPES.has(type)) trace = gridifyTrace(trace)
  if (type === 'heatmap' && trace.colorscale === undefined) trace.colorscale = HEATMAP_COLORSCALE

  return deepMerge(trace, override)
}

export const EMPTY_ROWS: Record<string, unknown>[] = []

export interface AuxDatastoreResult {
  rows: Record<string, unknown>[]
  loading: boolean
  error: string | null
}

/**
 * Fetches one cross-referenced datastore (a `#datastoreName.column#` token's
 * target) and reports its rows/loading/error up to the parent -- modeled
 * directly on `ParamField` (components/layout/ParametersDialog.tsx), the
 * existing idiom in this codebase for "a dynamic-length list of datastore
 * refs, each needing its own fetch" without breaking the Rules of Hooks (one
 * instance per name, rendered via `.map()`, each making its own single
 * `useDatastore` call). Renders nothing -- purely a data source.
 */
export function DatastoreColumnSource({
  name,
  datastores,
  params,
  panelId,
  previewMode,
  onResult,
}: {
  name: string
  datastores: PanelDatastoreRef[]
  params: Record<string, string>
  panelId?: string
  previewMode?: boolean
  onResult: (name: string, result: AuxDatastoreResult) => void
}) {
  const { data, loading, error } = useDatastore(name, datastores, params, panelId, previewMode)
  useEffect(() => {
    // `data` itself (not a freshly-derived array) must be the dependency --
    // an inline `Array.isArray(data) ? data : []` fallback computed INSIDE
    // the deps array is a new identity every render while data is falsy,
    // which would re-fire this effect (and re-render the parent) forever.
    const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : EMPTY_ROWS
    onResult(name, { rows, loading, error })
  }, [name, data, loading, error, onResult])
  return null
}
