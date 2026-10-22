import type { CSSProperties } from 'react'
import type { Column, ColumnDef } from '@tanstack/react-table'

import { Badge } from '@/components/ui/badge'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'

import type { DataGridFeatures } from '../reui/data-grid/data-grid'
import { DataGridColumnHeader } from '../reui/data-grid/data-grid-column-header'
import { DataGridTableRowExpand } from '../reui/data-grid/data-grid-table'
import type { DatatableColorScaleRule, DatatableHighlightRule, PanelNode } from '../../api/types'
import { formatValue, getFieldValue, parseCssText } from '../../utils/panelFormat'
import { aggregate } from '../../utils/pivot'

export type DatatableRow = Record<string, unknown> & { id: string | number }
export interface TreeRow extends DatatableRow {
  subRows?: TreeRow[]
}

/**
 * Row-identity key groupRows stamps a grouped row with (its distinct value
 * of the groupFunction='value' column) -- deliberately NOT the data's own
 * "id" field, which stays free for a real datatable-column literally named
 * "id" to display normally. DatatableControl's getRowId prefers this over
 * the configured idField whenever it's present.
 */
export const GROUP_ROW_KEY = '__groupKey'

export function toRows(data: unknown): DatatableRow[] {
  if (!Array.isArray(data)) return []
  return data.map((row, index) => {
    const record = row as Record<string, unknown>
    return (record.id === undefined ? { id: index, ...record } : record) as DatatableRow
  })
}

/** Writes into a possibly dot-path'd row key, creating intermediate objects as needed -- the write-side counterpart to getFieldValue's dot-path read. */
function setFieldValue(row: Record<string, unknown>, fieldPath: string, value: unknown): void {
  const keys = fieldPath.split('.')
  let target = row
  for (let i = 0; i < keys.length - 1; i++) {
    const key = keys[i]
    if (typeof target[key] !== 'object' || target[key] === null) target[key] = {}
    target = target[key] as Record<string, unknown>
  }
  target[keys[keys.length - 1]] = value
}

/**
 * Buckets `rows` by distinct value of the single datatable-column marked
 * groupFunction='value' (a real GROUP BY -- by value regardless of row
 * order, not just merging adjacent duplicates) and, for each bucket, builds
 * a collapsible synthetic header row (marked with GROUP_ROW_KEY) whose
 * `subRows` are the bucket's real, untouched original rows -- rendered via
 * the same TanStack expand/collapse machinery as treeRows. The header row
 * shows the group's value in the groupFunction='value' column, each other
 * groupFunction column's aggregate across the bucket, and leaves every
 * unconfigured column blank (no groupFunction -> nothing set -> blank cell)
 * rather than guessing at a representative value.
 * A no-op when no column has groupFunction='value' set. If more than one
 * does (only one is meant to), the first one found wins.
 */
export function groupRows(rows: DatatableRow[], columns: PanelNode[]): TreeRow[] {
  const groupCol = columns.find((c) => c.groupFunction === 'value')
  if (!groupCol || rows.length === 0) return rows
  const path = groupCol.field || ''

  const buckets = new Map<string, DatatableRow[]>()
  const order: string[] = []
  for (const row of rows) {
    const key = String(getFieldValue(row, path) ?? '')
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = []
      buckets.set(key, bucket)
      order.push(key)
    }
    bucket.push(row)
  }

  return order.map((key) => {
    const bucketRows = buckets.get(key)!
    const grouped: TreeRow = { id: key, [GROUP_ROW_KEY]: key, subRows: bucketRows }
    setFieldValue(grouped, path, getFieldValue(bucketRows[0], path))
    for (const col of columns) {
      const colPath = col.field || ''
      if (!colPath || !col.groupFunction || col.groupFunction === 'value') continue
      const nums = bucketRows.map((r) => Number(getFieldValue(r, colPath))).filter((n) => !Number.isNaN(n))
      setFieldValue(grouped, colPath, aggregate(nums, col.groupFunction))
    }
    return grouped
  })
}

/** Nests a flat id/parent-id table into `subRows` arrays for TanStack's row-expanding feature. */
export function buildTreeRows(rows: DatatableRow[], idField: string, parentField: string): TreeRow[] {
  const byId = new Map<string, TreeRow>(rows.map((r) => [String(r[idField]), { ...r }]))
  const roots: TreeRow[] = []
  byId.forEach((row) => {
    const parentId = row[parentField] != null ? String(row[parentField]) : null
    const parent = parentId && parentId !== String(row[idField]) ? byId.get(parentId) : undefined
    if (parent) {
      parent.subRows = parent.subRows ?? []
      parent.subRows.push(row)
    } else {
      roots.push(row)
    }
  })
  return roots
}

/** PanelNode.signalOnUpdate's non-legacy values (see its own doc comment for the `true` shorthand). */
export type SignalMode = 'neutral' | 'green-up-red-down' | 'red-up-green-down'
/** Per-cell result of diffChangedCells: 'up'/'down' only when both the old and new value parsed as numbers, 'neutral' for any other changed value (a string/date/badge column, or a number that couldn't be compared). */
export type SignalDirection = 'up' | 'down' | 'neutral'

/**
 * `Signal on Update` (PanelNode.signalOnUpdate): compares `nextRows` against
 * the previous fetch's flat rows by `id` and returns the `${id}::${path}`
 * key of every visible column whose value actually changed on a row present
 * in both, mapped to the direction of that change -- new rows (no matching
 * prior id) and removed rows aren't "changes" to a value, so they're never
 * flagged. Relies on `id` being a real, unique field on the dataset: `toRows`
 * stamps a positional index as `id` when the data has none, which would
 * misread "row order shifted" as "every value in this slot changed" -- the
 * PanelNode.signalOnUpdate doc comment and its editor field both call this
 * out.
 *
 * Direction is computed unconditionally, independent of which signalMode the
 * table is actually in -- resolving 'neutral' mode's flat amber vs. a
 * directional mode's green/red is the cell renderer's job (buildColumns),
 * not this diff.
 */
export function diffChangedCells(prevRows: DatatableRow[], nextRows: DatatableRow[], columns: PanelNode[]): Map<string, SignalDirection> {
  const changed = new Map<string, SignalDirection>()
  if (prevRows.length === 0 || nextRows.length === 0) return changed
  const prevById = new Map<string, DatatableRow>(prevRows.map((r) => [String(r.id), r]))
  const paths = columns.filter((c) => !c.hidden).map((c) => c.field || '')
  for (const row of nextRows) {
    const prev = prevById.get(String(row.id))
    if (!prev) continue
    for (const path of paths) {
      if (!path) continue
      const prevValue = getFieldValue(prev, path)
      const nextValue = getFieldValue(row, path)
      if (prevValue === nextValue) continue
      const prevNum = typeof prevValue === 'number' ? prevValue : parseFloat(String(prevValue))
      const nextNum = typeof nextValue === 'number' ? nextValue : parseFloat(String(nextValue))
      const direction: SignalDirection =
        Number.isFinite(prevNum) && Number.isFinite(nextNum) && prevNum !== nextNum ? (nextNum > prevNum ? 'up' : 'down') : 'neutral'
      changed.set(`${row.id}::${path}`, direction)
    }
  }
  return changed
}

export function alignStyle(align: PanelNode['align']): CSSProperties | undefined {
  if (align === 'right') return { display: 'block', width: '100%', textAlign: 'right' }
  if (align === 'middle') return { display: 'block', width: '100%', textAlign: 'center' }
  return undefined
}

function renderCellContent(value: unknown, col: PanelNode) {
  if (col.dataType === 'badge') {
    return value === null || value === undefined || value === '' ? null : <Badge variant="secondary">{String(value)}</Badge>
  }
  if (col.dataType === 'number') {
    if (value === null || value === undefined || value === '') return '-'
    const num = typeof value === 'number' ? value : parseFloat(String(value))
    const formatted = formatValue(value, col.dataType, col.dataFormat, col.humanReadable)
    return num < 0 ? <span className="text-destructive">{formatted}</span> : formatted
  }
  return formatValue(value, col.dataType, col.dataFormat, col.humanReadable)
}

interface BuildColumnsOptions {
  /** First column additionally renders the tree expand/collapse chevron. */
  treeToggle?: boolean
  /**
   * Tree rows only -- PanelNode.treeLabelField. When set, the tree-toggle
   * cell (the first column, see treeToggle above) shows this field's own
   * value instead of the first column's own cell value, so a column chosen
   * for its position (or hidden entirely) doesn't have to double as the
   * node's own id just to be first. Unset -- the original behavior, the
   * first column's own value.
   */
  treeLabelField?: string
  /** Called when a cell in a `parameter`-linked column is clicked. */
  onLinkedCellClick?: (col: PanelNode, value: unknown, row: DatatableRow) => void
  /** The datatable's own "Filter" toggle -- a column only gets a header filter when this AND its own filterType are both set. */
  filterEnabled?: boolean
  /** `${id}::${path}` -> direction, currently flashing, from diffChangedCells -- see PanelNode.signalOnUpdate. */
  changedCells?: Map<string, SignalDirection>
  /** Resolved from PanelNode.signalOnUpdate (its legacy `true` already normalized to 'neutral' by the caller) -- which color a flashing cell's direction maps to. Only meaningful when changedCells is set. */
  signalMode?: SignalMode
  /** `` `${rowId}::${field}` -> solid highlight color ``, from DatatableControl's own useMemo -- see computeHighlightMatches. Checked before colorScaleRules below; a matched cell's highlight color always wins. */
  highlightMatches?: Map<string, string>
  /** PanelNode.colorScaleRules -- the first rule whose `columns` includes a given cell's field applies to it; see colorScaleRuleStyle. */
  colorScaleRules?: DatatableColorScaleRule[]
  /** mode='column' colorScaleRules' domains, by rule id, from DatatableControl's own useMemo -- see columnScaleDomain. mode='row' rules compute their domain per cell instead (rowScaleDomain), not stored here. */
  colorScaleColumnDomains?: ColorScaleDomains
  /** PanelNode.headerStyle -- CSS text applied to every column header cell. */
  headerStyle?: string
}

/** Resolves a changed cell's flash class for the datatable's configured signalMode -- 'neutral' (or a non-numeric change under any mode) is the original flat amber; the two directional modes swap which direction is green/red. 30% opacity per spec, vs. neutral's own 40%. */
function signalFlashClass(direction: SignalDirection, signalMode: SignalMode): string {
  if (direction === 'neutral' || signalMode === 'neutral') return 'bg-warning/40'
  const isUp = direction === 'up'
  const green = signalMode === 'green-up-red-down' ? isUp : !isUp
  return green ? 'bg-success/30' : 'bg-destructive/30'
}

/** A DatatableColorScaleRule's min/max, computed once per render -- see columnScaleDomain/rowScaleDomain below. */
export interface ColorScaleDomain {
  min: number
  max: number
}

/** Shared by every function below that needs a cell's raw value as a number -- non-numeric/unparseable values become NaN, filtered out by the Number.isFinite checks at each call site. */
function toNumber(raw: unknown): number {
  return typeof raw === 'number' ? raw : parseFloat(String(raw))
}

type RGB = [number, number, number]

/**
 * PanelNode.colorScaleScheme's named palettes -- 'red-green' is the
 * original (pre-parameters3/datastore3) fixed one, kept as the default so
 * an already-saved panel with colorScaleScheme unset reproduces its exact
 * colors. low/high in 'red-green' match the red/green signalFlashClass's
 * directional modes already use (--color-destructive/--color-success), so
 * a table mixing both features reads consistently.
 */
export const COLOR_SCALE_SCHEMES: Record<string, { low: RGB; mid: RGB; high: RGB }> = {
  'red-green': { low: [220, 38, 38], mid: [234, 179, 8], high: [16, 185, 129] }, // destructive -> amber-500 -> emerald-500 (--color-success)
  'green-red': { low: [16, 185, 129], mid: [234, 179, 8], high: [220, 38, 38] }, // same triple, inverted -- for a column where "high" is the bad end
  'blue-red': { low: [37, 99, 235], mid: [228, 228, 231], high: [220, 38, 38] }, // blue-600 -> zinc-200 -> red-600, classic diverging
  'purple-orange': { low: [124, 58, 237], mid: [228, 228, 231], high: [234, 88, 12] }, // violet-600 -> zinc-200 -> orange-600
  grayscale: { low: [212, 212, 216], mid: [113, 113, 122], high: [39, 39, 42] }, // zinc-300 -> zinc-500 -> zinc-800
}
export const DEFAULT_COLOR_SCALE_SCHEME = 'red-green'

function lerpRgb(a: RGB, b: RGB, t: number): string {
  const r = Math.round(a[0] + (b[0] - a[0]) * t)
  const g = Math.round(a[1] + (b[1] - a[1]) * t)
  const bl = Math.round(a[2] + (b[2] - a[2]) * t)
  return `rgb(${r} ${g} ${bl} / 0.35)`
}

/**
 * Both decorator features (Highlight, Color Scale) parse a cell's raw value
 * with parseFloat regardless of the column's own `dataType` label (that
 * field only drives *display* formatting elsewhere -- a column left at the
 * default 'str' with genuinely numeric values, e.g. from a loosely-typed
 * datastore, is exactly as usable as one explicitly marked 'number'). The
 * one thing this guards against: 'date'/'datetime' values like
 * "2024-01-15" parseFloat to 2024 -- a real number, just a meaningless one
 * to rank/scale against -- and 'badge' is categorical, not a range. Those
 * three are excluded from both features' column pickers; everything else
 * (unset, 'str', 'number') is eligible, gated for real by whether a given
 * value parses as finite.
 */
export function isColorScaleEligibleDataType(dataType: PanelNode['dataType']): boolean {
  return dataType !== 'date' && dataType !== 'datetime' && dataType !== 'badge'
}

/**
 * Persistent cell background for one DatatableColorScaleRule -- undefined
 * (no color) when the value doesn't parse as a finite number, or `domain`
 * is degenerate/absent (min===max: nothing to scale against, e.g. every
 * loaded row has the same value, or there's only one row). 'sequential'
 * interpolates low->high across the whole domain; 'diverging' interpolates
 * low->mid over the bottom half and mid->high over the top half.
 * `rule.scheme` unset or not a known COLOR_SCALE_SCHEMES key both resolve
 * to DEFAULT_COLOR_SCALE_SCHEME.
 */
export function colorScaleRuleStyle(value: unknown, rule: DatatableColorScaleRule, domain: ColorScaleDomain | undefined): CSSProperties | undefined {
  if (!domain) return undefined
  const num = toNumber(value)
  if (!Number.isFinite(num) || domain.min === domain.max) return undefined
  const t = Math.min(1, Math.max(0, (num - domain.min) / (domain.max - domain.min)))
  const scheme = (rule.scheme && COLOR_SCALE_SCHEMES[rule.scheme]) || COLOR_SCALE_SCHEMES[DEFAULT_COLOR_SCALE_SCHEME]
  if (rule.scale === 'sequential') return { backgroundColor: lerpRgb(scheme.low, scheme.high, t) }
  return { backgroundColor: t < 0.5 ? lerpRgb(scheme.low, scheme.mid, t * 2) : lerpRgb(scheme.mid, scheme.high, (t - 0.5) * 2) }
}

/** Rule id -> its mode='column' domain, from DatatableControl's own useMemo -- absent/no entry means that rule has no domain to scale against yet (e.g. no numeric rows loaded). mode='row' rules aren't stored here -- see rowScaleDomain, computed per cell instead. */
export type ColorScaleDomains = Map<string, ColorScaleDomain>

/** DatatableColorScaleRule mode='column' -- min/max across every loaded row for `rule.columns[0]`, computed once (DatatableControl's own useMemo), not per cell. */
export function columnScaleDomain(rule: DatatableColorScaleRule, rows: DatatableRow[]): ColorScaleDomain | undefined {
  const field = rule.columns[0]
  if (!field) return undefined
  let min = Infinity
  let max = -Infinity
  for (const row of rows) {
    const num = toNumber(getFieldValue(row, field))
    if (!Number.isFinite(num)) continue
    if (num < min) min = num
    if (num > max) max = num
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : undefined
}

/** DatatableColorScaleRule mode='row' -- min/max across just `rule.columns`, within one row (recomputed per row -- there's no single shared domain to cache across rows). */
export function rowScaleDomain(rule: DatatableColorScaleRule, rowData: DatatableRow): ColorScaleDomain | undefined {
  let min = Infinity
  let max = -Infinity
  for (const field of rule.columns) {
    const num = toNumber(getFieldValue(rowData, field))
    if (!Number.isFinite(num)) continue
    if (num < min) min = num
    if (num > max) max = num
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : undefined
}

/**
 * Named solid highlight colors (DatatableHighlightRule.color), same 0.35-alpha
 * convention as lerpRgb's gradient output so a highlighted cell and a
 * color-scaled one read consistently against each other.
 */
export const HIGHLIGHT_COLORS: Record<string, string> = {
  green: 'rgb(16 185 129 / 0.35)',
  yellow: 'rgb(234 179 8 / 0.35)',
  red: 'rgb(220 38 38 / 0.35)',
  blue: 'rgb(37 99 235 / 0.35)',
  orange: 'rgb(234 88 12 / 0.35)',
}
export const DEFAULT_HIGHLIGHT_COLOR = 'yellow'

/**
 * `` `${rowId}::${field}` -> solid highlight color `` for every matched cell,
 * across every DatatableHighlightRule -- computed once (DatatableControl's
 * own useMemo), looked up per cell in buildColumns. mode='column' ranks every
 * loaded row's value in `rule.columns[0]` and keeps the top/bottom `n`.
 * mode='row' ranks just `rule.columns` against each other within each row,
 * and keeps that row's own top/bottom `n` among them. A cell matched by more
 * than one rule takes the last matching rule's color (rules later in the
 * array are checked last and overwrite the map entry).
 */
export function computeHighlightMatches(rules: DatatableHighlightRule[], rows: DatatableRow[]): Map<string, string> {
  const matches = new Map<string, string>()
  for (const rule of rules) {
    const color = HIGHLIGHT_COLORS[rule.color] ?? HIGHLIGHT_COLORS[DEFAULT_HIGHLIGHT_COLOR]
    const n = Math.max(0, rule.n)
    if (rule.mode === 'column') {
      const field = rule.columns[0]
      if (!field) continue
      const ranked = rows
        .map((row) => ({ row, num: toNumber(getFieldValue(row, field)) }))
        .filter((v) => Number.isFinite(v.num))
      ranked.sort((a, b) => (rule.direction === 'top' ? b.num - a.num : a.num - b.num))
      for (const { row } of ranked.slice(0, n)) matches.set(`${row.id}::${field}`, color)
    } else {
      for (const row of rows) {
        const ranked = rule.columns.map((field) => ({ field, num: toNumber(getFieldValue(row, field)) })).filter((v) => Number.isFinite(v.num))
        ranked.sort((a, b) => (rule.direction === 'top' ? b.num - a.num : a.num - b.num))
        for (const { field } of ranked.slice(0, n)) matches.set(`${row.id}::${field}`, color)
      }
    }
  }
  return matches
}

/**
 * A column's filter control, rendered inside its own header (REUI's
 * per-column header filter pattern -- see DataGridColumnHeader's `filter`
 * prop) rather than in a separate bar above the grid. 'text' is a free-text
 * substring match; 'selector' is an inline checkbox list -- selecting
 * multiple values ORs them together (row kept if its value equals any
 * checked option), matching the `selectorMatch` filterFn buildColumns wires
 * up for that type. (TanStack's built-in "some of these array values"
 * filter, `arrIncludesSome`, requires the *row's* value to itself be an
 * array -- a datatable column value is a scalar, so that filterFn always
 * returned no rows here.)
 */
function HeaderFilterContent({
  col,
  rows,
  column,
}: {
  col: PanelNode
  rows: DatatableRow[]
  column: Column<DataGridFeatures, DatatableRow>
}) {
  const label = col.fieldDisplay || col.field || col.id

  if (col.filterType === 'text') {
    return (
      <Input
        placeholder={`Filter ${label}`}
        value={(column.getFilterValue() as string) ?? ''}
        onChange={(e) => column.setFilterValue(e.target.value || undefined)}
        onKeyDown={(e) => e.stopPropagation()}
        className="h-7 w-full text-[0.8em]"
      />
    )
  }

  const options = uniqueValues(rows, col.field || '')
  const filterValue = column.getFilterValue()
  const selected = new Set(Array.isArray(filterValue) ? (filterValue as string[]) : [])
  const toggle = (opt: string) => {
    const next = new Set(selected)
    if (next.has(opt)) next.delete(opt)
    else next.add(opt)
    column.setFilterValue(next.size ? Array.from(next) : undefined)
  }

  return (
    <div className="flex w-full flex-col gap-0.5">
      <div className="flex max-h-52 flex-col gap-0.5 overflow-y-auto">
        {options.map((opt) => (
          <label
            key={opt}
            className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-1 text-[0.8em] font-normal hover:bg-muted"
            onClick={(e) => e.stopPropagation()}
          >
            <Checkbox checked={selected.has(opt)} onCheckedChange={() => toggle(opt)} />
            <span className="truncate">{opt}</span>
          </label>
        ))}
        {options.length === 0 && <div className="px-1 py-1 text-[0.78em] text-muted-foreground">No values.</div>}
      </div>
      {selected.size > 0 && (
        <button
          type="button"
          className="mt-0.5 px-1 text-left text-[0.78em] text-muted-foreground hover:text-foreground"
          onClick={(e) => {
            e.stopPropagation()
            column.setFilterValue(undefined)
          }}
        >
          Clear filter
        </button>
      )}
    </div>
  )
}

/** Builds TanStack column defs from datatable-column/chart-column children, or infers them from the first row when none are configured. */
export function buildColumns<TData extends DatatableRow = DatatableRow>(
  columns: PanelNode[] | undefined,
  rows: DatatableRow[],
  options?: BuildColumnsOptions,
): ColumnDef<DataGridFeatures, TData>[] {
  const configuredOrInferred: PanelNode[] = columns?.length
    ? columns
    : Object.keys(rows[0] ?? {})
        .filter((key) => key !== 'id' && key !== 'subRows')
        .map((field) => ({ id: field, type: 'datatable-column', field }))
  const cols = configuredOrInferred.filter((col) => !col.hidden)

  return cols.map((col, index) => {
    const path = col.field || ''
    const label = col.fieldDisplay || col.field || path
    const clickable = !!col.parameter && !!options?.onLinkedCellClick
    // 'text' -> HeaderFilterContent's free-text Input (substring match);
    // 'selector' -> its inline checkbox list, whose filter value is always
    // an array of the checked options ORed together. Every column needs an
    // explicit filterFn: dataGridFeatures registers no "auto" detection, so
    // a column left without one silently keeps every row (see data-grid.tsx's
    // filterFns registry comment).
    const filterFn = col.filterType === 'text' ? 'includesString' : col.filterType ? 'selectorMatch' : undefined
    const hasHeaderFilter = !!options?.filterEnabled && !!col.filterType

    return {
      id: col.id,
      accessorFn: (row) => getFieldValue(row as Record<string, unknown>, path),
      header: ({ column }) => (
        <DataGridColumnHeader
          column={column}
          title={label}
          filter={hasHeaderFilter ? <HeaderFilterContent col={col} rows={rows} column={column as unknown as Column<DataGridFeatures, DatatableRow>} /> : undefined}
        />
      ),
      enableColumnFilter: !!col.filterType,
      filterFn,
      enablePinning: !!col.pinnable,
      minSize: col.widthMin,
      maxSize: col.widthMax,
      // The last visible column grows to soak up any space left over once
      // the table's own column widths are totaled -- otherwise that space
      // sits as dead blank filler (DataGridTableFillCol) instead of being
      // put to use, most noticeably right after a column is hidden (see
      // PanelNode.hidden) and its width is freed up.
      meta: {
        ...(index === cols.length - 1 ? { autoSize: true } : undefined),
        // Header labels always wrap instead of overflowing into the next
        // column (the bug this fixes: long labels like "Original Language"
        // visibly spilling over "Popularity"). DataGridColumnHeader renders
        // the label inside a shadcn Button (sortable/has-controls columns)
        // or a plain div (neither) -- both are nested *inside* the <th>, in
        // a separate className than the one set here, so a plain cn()
        // override on this string can't reach them; headerClassName lands
        // on the <th> itself, so descendant selectors are used instead to
        // override Button's own hardcoded shrink-0/whitespace-nowrap/h-6
        // without touching the shared Button/DataGridColumnHeader files
        // (which every other grid in the app also renders through).
        //
        // text-[1em] on both: DataGridTableBase's own <table> already sets
        // text-[0.85em] (so body <td>s, which set no font-size of their
        // own, already render at that size via inheritance); Button/div's
        // own text-[0.85em] is a SECOND 0.85em nested inside the first,
        // compounding to ~0.72em -- visibly smaller than the body despite
        // "looking like" the same 0.85em value. Resetting to 1em here
        // makes the header inherit the table's 0.85em directly, undoing
        // the accidental double-scaling so header and body text match.
        headerClassName:
          'h-auto py-2 align-top ' +
          '[&_*]:whitespace-normal [&_*]:break-words ' +
          '[&_button]:h-auto [&_button]:min-h-6 [&_button]:w-full [&_button]:shrink ' +
          '[&_button]:justify-start [&_button]:text-left [&_button]:items-start [&_button]:text-[1em] ' +
          '[&>div]:h-auto [&>div]:items-start [&>div]:text-[1em]',
        headerStyle: parseCssText(options?.headerStyle ?? ''),
      },
      cell: ({ row, getValue }) => {
        const value = getValue()
        const content = renderCellContent(value, col)
        const inner =
          options?.treeToggle && index === 0 ? (
            <span className="inline-flex items-center gap-1">
              <DataGridTableRowExpand row={row} />
              {options?.treeLabelField
                ? formatValue(getFieldValue(row.original as DatatableRow, options.treeLabelField), undefined, undefined)
                : content}
            </span>
          ) : (
            content
          )
        // Only touches layout (block/w-full, so the flash/color-scale has a
        // full-width box to color rather than just hugging the text) when
        // either feature is actually in play for this cell -- a table with
        // both off keeps its exact pre-existing inline/alignStyle-only cell
        // markup. transition-colors alone (no separate "flash" class/
        // keyframes) does the fade: the flash color class is only present
        // while this cell's key is in changedCells, so its removal a beat
        // later animates back to transparent instead of snapping (and, on a
        // color-scaled column, back to the persistent scale color below
        // rather than fully transparent).
        const signalEnabled = options?.changedCells !== undefined
        const direction = options?.changedCells?.get(`${(row.original as DatatableRow).id}::${path}`)
        // A highlight/color-scale cell is a persistent inline background,
        // which would otherwise always sit on top of (and hide) the flash's
        // own background class -- skip it for the instant a cell is actually
        // flashing so the flash still shows, reverting to the highlight/
        // scale color once diffChangedCells' timeout clears.
        const highlightColor = options?.highlightMatches?.get(`${(row.original as DatatableRow).id}::${path}`)
        const matchedScaleRule = highlightColor ? undefined : options?.colorScaleRules?.find((r) => r.columns.includes(path))
        const scaleStyle = direction
          ? undefined
          : highlightColor
            ? { backgroundColor: highlightColor }
            : matchedScaleRule
              ? colorScaleRuleStyle(
                  value,
                  matchedScaleRule,
                  matchedScaleRule.mode === 'row' ? rowScaleDomain(matchedScaleRule, row.original as DatatableRow) : options?.colorScaleColumnDomains?.get(matchedScaleRule.id),
                )
              : undefined
        const needsColorBox = signalEnabled || !!scaleStyle
        const colorBoxClass = needsColorBox
          ? `block w-full transition-colors duration-1000 ${direction ? signalFlashClass(direction, options?.signalMode ?? 'neutral') : ''}`
          : undefined
        // Precedence: a hand-typed Style can override Align (e.g. its own
        // text-align), but Color scale's computed background always wins
        // over a stray background/background-color in Style -- so the two
        // computed features (this and the signal flash above) can't be
        // silently defeated by an unrelated Style string.
        const cellStyle = { ...alignStyle(col.align), ...parseCssText(col.style ?? ''), ...scaleStyle }
        if (!clickable)
          return (
            <span className={colorBoxClass} style={cellStyle}>
              {inner}
            </span>
          )
        return (
          <button
            type="button"
            className={['text-primary hover:underline', colorBoxClass].filter(Boolean).join(' ')}
            style={cellStyle}
            onClick={() => options!.onLinkedCellClick!(col, value, row.original)}
          >
            {inner}
          </button>
        )
      },
    }
  })
}

/** Transpose mode shows at most this many source rows (as columns) -- the grid isn't virtualized. */
export const TRANSPOSE_MAX_ROWS = 10

const TRANSPOSE_COL_KEY = '__col'
const TRANSPOSE_LABEL_KEY = '__label'
const TRANSPOSE_SOURCE_KEY = '__sourceRows'

/**
 * Display-only transpose: one output row per visible source column, one
 * value column (`r0..rN`) per source row, capped at TRANSPOSE_MAX_ROWS.
 * Each output row remembers its source column def so the cell renderer keeps
 * that column's own dataType/format/humanReadable/align.
 */
export function transposeRows(rows: DatatableRow[], columns: PanelNode[] | undefined): DatatableRow[] {
  const source = rows.slice(0, TRANSPOSE_MAX_ROWS)
  const defs: PanelNode[] = columns?.length
    ? columns.filter((c) => !c.hidden)
    : Object.keys(rows[0] ?? {})
        .filter((key) => key !== 'id' && key !== 'subRows')
        .map((field) => ({ id: field, type: 'datatable-column', field }))
  return defs.map((col) => {
    const path = col.field || ''
    const out: DatatableRow = {
      id: col.id,
      [TRANSPOSE_LABEL_KEY]: col.fieldDisplay || col.field || path,
      [TRANSPOSE_COL_KEY]: col,
      [TRANSPOSE_SOURCE_KEY]: source,
    }
    source.forEach((row, i) => {
      out[`r${i}`] = getFieldValue(row, path)
    })
    return out
  })
}

/** DATATABLE-level Transpose display options (PanelNode.transposeCellMinWidth) -- see buildTransposedColumns. */
export interface TransposeDisplayOptions {
  cellMinWidth?: number
}

/**
 * Column defs for transposeRows' output: a field-name column, then one per
 * source row, headed "#1", "#2", .... `options.cellMinWidth` sizes the value
 * cells uniformly (there's no per-column equivalent for *those*, since a
 * value column here is a source row, not something the panel author
 * configured); each value cell also gets its own source column's `style`
 * (the same per-column CSS field datatable-column's own cells use in
 * non-transposed mode). The field-name/label column is different -- each
 * row's label cell *is* one specific datatable-column, so its own
 * transposeHeaderStyle/transposeHeaderMinWidth apply per row there, and its
 * text always wraps rather than clipping (there's no shared "header row"
 * concept to speak of for a label column; the actual #1/#2/... header cells
 * above the value columns are plain, unstyled -- they correspond to source
 * rows, not to any one configured column, so nothing here targets them).
 */
export function buildTransposedColumns<TData extends DatatableRow = DatatableRow>(
  sourceRows: DatatableRow[],
  onLinkedCellClick?: (col: PanelNode, value: unknown, row: DatatableRow) => void,
  options: TransposeDisplayOptions = {},
): ColumnDef<DataGridFeatures, TData>[] {
  const source = sourceRows.slice(0, TRANSPOSE_MAX_ROWS)
  const dataCellStyle = (col: PanelNode): CSSProperties => ({
    ...(options.cellMinWidth ? { minWidth: options.cellMinWidth } : {}),
    ...alignStyle(col.align),
    ...parseCssText(col.style ?? ''),
  })
  // The label cell gets the column's general `style` (same as every other
  // cell in its row -- see dataCellStyle) first, then transposeHeaderStyle/
  // transposeHeaderMinWidth layered on top, since those are specifically
  // about this one cell and should win on any overlapping property.
  const labelCellStyle = (col: PanelNode): CSSProperties => ({
    ...parseCssText(col.style ?? ''),
    ...(col.transposeHeaderMinWidth ? { minWidth: col.transposeHeaderMinWidth } : {}),
    ...parseCssText(col.transposeHeaderStyle ?? ''),
  })

  const labelCol: ColumnDef<DataGridFeatures, TData> = {
    id: TRANSPOSE_LABEL_KEY,
    accessorFn: (row) => (row as Record<string, unknown>)[TRANSPOSE_LABEL_KEY],
    header: ({ column }) => <DataGridColumnHeader column={column} title="" />,
    enableColumnFilter: false,
    cell: ({ row, getValue }) => {
      const col = (row.original as Record<string, unknown>)[TRANSPOSE_COL_KEY] as PanelNode
      return (
        // block w-full: a plain inline span sizes to fit its own content
        // regardless of white-space, so without this the wrap below has
        // nothing to actually wrap against.
        <span className="block w-full font-medium whitespace-normal break-words" style={labelCellStyle(col)}>
          {String(getValue() ?? '')}
        </span>
      )
    },
  }
  const valueCols = source.map((_row, i): ColumnDef<DataGridFeatures, TData> => {
    const title = `#${i + 1}`
    return {
      id: `r${i}`,
      accessorFn: (r) => (r as Record<string, unknown>)[`r${i}`],
      header: ({ column }) => <DataGridColumnHeader column={column} title={title} />,
      enableColumnFilter: false,
      meta: i === source.length - 1 ? { autoSize: true } : undefined,
      cell: ({ row, getValue }) => {
        const col = (row.original as Record<string, unknown>)[TRANSPOSE_COL_KEY] as PanelNode
        const value = getValue()
        const content = renderCellContent(value, col)
        const style = dataCellStyle(col)
        if (!col.parameter || !onLinkedCellClick) return <span style={style}>{content}</span>
        return (
          <button type="button" className="text-primary hover:underline" style={style} onClick={() => onLinkedCellClick(col, value, source[i])}>
            {content}
          </button>
        )
      },
    }
  })
  return [labelCol, ...valueCols]
}

export type TotalExpression = NonNullable<PanelNode['totalExpession']>

/**
 * specs/totals-function.md -- a totals-row expression is a single call,
 * `name` or `name(arg)`, where `arg` is either a number literal (a record
 * count) or another call of the same shape, e.g. `sum(max(abs(10)))`.
 */
interface TotalExprNode {
  name: string
  arg?: number | TotalExprNode
}

/** Whole-column (or whole-selection) reducers -- valid with no argument, and as the outermost wrapper of a chain. */
const TOTAL_AGGREGATES = new Set(['sum', 'avg', 'min', 'max', 'stdev', 'median', 'count', 'count_distinct', 'variance', 'mode'])

function parseTotalExpr(input: string): TotalExprNode {
  const s = input.trim()
  let i = 0
  const fail = (message: string) => {
    throw new Error(`${message} (position ${i})`)
  }
  const skipSpace = () => {
    while (i < s.length && /\s/.test(s[i])) i++
  }
  const parseCall = (): TotalExprNode => {
    skipSpace()
    const nameStart = i
    while (i < s.length && /[A-Za-z_]/.test(s[i])) i++
    const name = s.slice(nameStart, i).toLowerCase()
    if (!name) fail('expected a function name')
    skipSpace()
    if (s[i] !== '(') return { name }
    i++ // consume '('
    skipSpace()
    let arg: number | TotalExprNode
    if (/[0-9]/.test(s[i])) {
      const numStart = i
      while (i < s.length && /[0-9.]/.test(s[i])) i++
      arg = Number(s.slice(numStart, i))
      if (Number.isNaN(arg)) fail('invalid number')
    } else {
      arg = parseCall()
    }
    skipSpace()
    if (s[i] !== ')') fail('expected ")"')
    i++ // consume ')'
    return { name, arg }
  }
  const node = parseCall()
  skipSpace()
  if (i !== s.length) fail('unexpected trailing text')
  return node
}

function reduceTotalAggregate(name: string, values: number[]): number | null {
  if (name === 'count') return values.length
  if (values.length === 0) return null
  switch (name) {
    case 'sum':
      return values.reduce((a, b) => a + b, 0)
    case 'avg':
      return values.reduce((a, b) => a + b, 0) / values.length
    case 'min':
      return Math.min(...values)
    case 'max':
      return Math.max(...values)
    case 'count_distinct':
      return new Set(values).size
    case 'median': {
      const sorted = [...values].sort((a, b) => a - b)
      const mid = Math.floor(sorted.length / 2)
      return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
    }
    case 'variance': {
      // Population variance (divide by N, not N-1) -- avoids an undefined
      // result for a single-record selection, and nothing downstream needs
      // the sample/population distinction.
      const mean = values.reduce((a, b) => a + b, 0) / values.length
      return values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length
    }
    case 'stdev': {
      const variance = reduceTotalAggregate('variance', values)
      return variance === null ? null : Math.sqrt(variance)
    }
    case 'mode': {
      const counts = new Map<number, number>()
      for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1)
      let best: number | null = null
      let bestCount = 0
      for (const [v, c] of counts) {
        if (c > bestCount || (c === bestCount && (best === null || v < best))) {
          best = v
          bestCount = c
        }
      }
      return best
    }
    default:
      return null
  }
}

/**
 * Evaluates one node against `values` (the full column, or -- recursively
 * -- an already-selected sub-list), returning either a reduced scalar or a
 * still-unreduced list for an enclosing aggregate to finish off.
 *
 * `min(N)`/`max(N)` select the N lowest/highest raw values; `abs(N)`
 * selects the N values of largest magnitude and returns their absolute
 * values (so `sum(max(abs(10)))` reads as "sum the absolute value of the
 * top 10 items" per the spec). Wrapping a selection in `min`/`max` (e.g.
 * `max(abs(10))` above) is a no-op passthrough -- the selection was already
 * made by the inner call -- so only the outermost aggregate actually
 * reduces it.
 */
function evalTotalExpr(node: TotalExprNode, values: number[]): { list: number[] } | { scalar: number | null } {
  if (node.arg === undefined) {
    if (!TOTAL_AGGREGATES.has(node.name)) throw new Error(`"${node.name}" needs an argument`)
    return { scalar: reduceTotalAggregate(node.name, values) }
  }
  if (typeof node.arg === 'number') {
    const n = Math.max(0, Math.floor(node.arg))
    if (node.name === 'min') return { list: [...values].sort((a, b) => a - b).slice(0, n) }
    if (node.name === 'max') return { list: [...values].sort((a, b) => b - a).slice(0, n) }
    if (node.name === 'abs') return { list: [...values].sort((a, b) => Math.abs(b) - Math.abs(a)).slice(0, n).map(Math.abs) }
    throw new Error(`"${node.name}(N)" is not supported -- use min/max/abs to select records first`)
  }
  const inner = evalTotalExpr(node.arg, values)
  const list = 'list' in inner ? inner.list : inner.scalar === null ? [] : [inner.scalar]
  if (node.name === 'abs') return { list: list.map(Math.abs) }
  if (node.name === 'min' || node.name === 'max') return { list } // passthrough -- see doc comment above
  if (!TOTAL_AGGREGATES.has(node.name)) throw new Error(`unknown function "${node.name}"`)
  return { scalar: reduceTotalAggregate(node.name, list) }
}

export function computeTotal(rows: DatatableRow[], field: string, expr: TotalExpression): number | null {
  if (!expr || !expr.trim()) return null
  const values = rows.map((r) => Number(getFieldValue(r, field))).filter((n) => !Number.isNaN(n))
  if (values.length === 0) return null
  try {
    const result = evalTotalExpr(parseTotalExpr(expr), values)
    // A chain left bare at the top level (e.g. typing "min(5)" instead of
    // "sum(min(5))") resolves to a selection, not a reduction -- sum it,
    // the least-surprising default for a cell that must show one number.
    return 'scalar' in result ? result.scalar : result.list.reduce((a, b) => a + b, 0)
  } catch {
    return null
  }
}

/** Distinct string values of a field, for 'selector' column filters. */
export function uniqueValues(rows: DatatableRow[], field: string): string[] {
  const set = new Set<string>()
  rows.forEach((r) => {
    const v = getFieldValue(r, field)
    if (v !== null && v !== undefined && v !== '') set.add(String(v))
  })
  return Array.from(set).sort()
}
