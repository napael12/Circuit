import { useCallback, useState, type ReactNode } from 'react'
import type { Data, Layout } from 'plotly.js'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Spinner } from '@/components/ui/spinner'

import type { PanelNode } from '../../api/types'
import { useDatastore } from '../../hooks/useDatastore'
import { useTitleText } from '../../hooks/useTitleText'
import { downloadCsv, rowsToCsv, sanitizeFilename } from '../../utils/csv'
import { usePanelId } from '../layout/ParameterContext'
import { useReactiveDatastoreParams } from '../layout/useComponentParams'
import { ControlContextMenu } from './ControlContextMenu'
import { DatastoreStatusBadge } from './DatastoreStatusBadge'
import {
  type AuxDatastoreResult,
  buildTraceFromConfig,
  collectCrossDatastoreNames,
  DatastoreColumnSource,
  deepMerge,
  EMPTY_ROWS,
  HEATMAP_COLORSCALE,
  isPlainObject,
  Plot,
  substituteParamsDeep,
} from './plotlyTraceResolution'
import type { ControlProps } from './types'

// Same rationale/value as ChartControl's own MAX_CHART_ROWS -- Plotly's SVG
// (non-WebGL) traces aren't virtualized either, so an unfiltered result of
// thousands of rows can hang the browser. CSV export still uses the full,
// uncapped row set. Kept as a separate local constant rather than importing
// from ChartControl.tsx, which this control shares no code with by design.
const MAX_CHART_ROWS = 1000

/**
 * Synthesizes an equivalent traceConfig from the pre-JSON-config form fields
 * a plotly-trace node used to have (xField, yField, traceType, ...) --
 * used only when a node has no traceConfig of its own, so a dashboard saved
 * before trace config JSON existed keeps rendering without anyone having to
 * open and resave it. Computed fresh at render time (see buildTrace), never
 * written back to the saved panel. The old wide/pivoted heatmap mode and
 * non-heatmap xColumns pivot have no #column# equivalent and aren't carried
 * over -- a trace that relied on either renders best-effort (whatever x/y it
 * still resolves to) until its Trace config JSON is rewritten by hand.
 */
function legacyTraceConfig(node: PanelNode): Record<string, unknown> | undefined {
  const hasLegacy =
    node.traceType || node.xField || node.yField || node.colorField || node.sizeField ||
    node.textField || node.series || node.seriesField || node.lineColor || node.lineWidth != null || node.traceMode
  if (!hasLegacy) return undefined

  const cfg: Record<string, unknown> = { type: node.traceType || 'scatter' }
  if (node.traceMode) cfg.mode = node.traceMode
  if (node.series) cfg.series = node.series
  if (node.seriesField) cfg.seriesField = node.seriesField

  if (node.traceType === 'heatmap') {
    if (node.xField) cfg.x = `#${node.xField}#`
    if (node.yField) cfg.y = `#${node.yField}#`
    const zField = node.xColumns?.trim() && node.xColumns.trim() !== '*' ? node.xColumns.trim() : undefined
    if (zField) cfg.z = `#${zField}#`
    cfg.colorscale = HEATMAP_COLORSCALE
  } else if (node.traceType === 'pie') {
    if (node.xField) cfg.labels = `#${node.xField}#`
    if (node.yField) cfg.values = `#${node.yField}#`
  } else {
    if (node.xField) cfg.x = `#${node.xField}#`
    if (node.yField) cfg.y = `#${node.yField}#`
  }
  if (node.textField) cfg.text = `#${node.textField}#`
  if (node.colorField || node.sizeField) {
    cfg.marker = {
      ...(node.colorField ? { color: `#${node.colorField}#` } : {}),
      ...(node.sizeField ? { size: `#${node.sizeField}#` } : {}),
    }
  }
  if (node.lineColor || node.lineWidth != null) {
    cfg.line = {
      ...(node.lineColor ? { color: node.lineColor } : {}),
      ...(node.lineWidth != null ? { width: node.lineWidth } : {}),
    }
  }
  return cfg
}

/** The traceConfig this node actually builds from -- its own JSON, or the legacyTraceConfig synthesized fallback. Pulled into its own function so discovery (collectCrossDatastoreNames) and building (buildTrace) provably walk the exact same tree. */
function traceConfigOf(node: PanelNode): Record<string, unknown> {
  return isPlainObject(node.traceConfig) && Object.keys(node.traceConfig).length > 0 ? node.traceConfig : (legacyTraceConfig(node) ?? {})
}

/** Builds one Plotly trace object from a plotly-trace child node -- see buildTraceFromConfig (plotlyTraceResolution.ts) for the shared resolution pipeline. */
function buildTrace(
  node: PanelNode,
  allRows: Record<string, unknown>[],
  params: Record<string, string>,
  override: Record<string, unknown>,
  crossDatastoreRows: Record<string, Record<string, unknown>[]>,
): Record<string, unknown> {
  return buildTraceFromConfig(traceConfigOf(node), allRows, params, override, node.fieldDisplay, crossDatastoreRows, node.series, node.seriesField)
}

/**
 * Plotly-based chart control (a separate control from the Recharts-based
 * `chart`/ChartControl.tsx -- see the plan this was built from). The
 * resolution engine (token/cross-datastore resolution, trace building,
 * DatastoreColumnSource) lives in plotlyTraceResolution.ts.
 *
 * Two, equally-current ways to author a chart's traces, sharing one
 * resolution engine (buildTraceFromConfig/resolveTraceValue,
 * plotlyTraceResolution.ts) -- pick whichever fits:
 * - `plotlyConfig.data` -- a hand-authored array of complete Plotly trace
 *   objects (any property, for any registered trace type), all in one JSON
 *   blob on the chart node itself.
 * - `plotly-trace` child nodes (addable via "+") -- one node per trace, each
 *   node's own `traceConfig` JSON *is* that trace object, with Name
 *   (fieldDisplay) and Hidden as the only form fields.
 * When `plotlyConfig.data` is a non-empty array it *replaces* the
 * trace-node-built array entirely for this chart -- the two are mutually
 * exclusive per chart (JSON-wins); `plotlyConfig.traces[i]` (a deep-merge
 * override) only applies to the trace-node path -- see propertySchemas.ts.
 *
 * There's no datastore bound to the chart itself -- a whole-match token
 * should be qualified with a datastore name, `#datastoreName.columnName#`,
 * to pull that column from any datastore registered on the panel (see
 * collectCrossDatastoreNames for the exact disambiguation rule); an
 * unqualified `#column#` token has no primary dataset to resolve against and
 * becomes an empty array. `${param}` substitution, `series`/`seriesField`
 * (inert in `data` -- nothing to filter there; still meaningful in a
 * plotly-trace child, see its own doc comment), type validation, and
 * heatmap/surface gridify all still apply per trace either way.
 *
 * Legacy only: a chart saved before `data` existed may still have a bound
 * `component.datastore` -- no longer settable via the property panel, but
 * still honored: an unqualified `#column#` token in a `plotly-trace`
 * child's `traceConfig` still resolves against it.
 *
 * `plotlyConfig.layout` is JSON merged into Plotly's layout, e.g.
 * {"layout": {"title": {...}}} -- gets ${param} substitution (not #column#
 * -- layout isn't row-scoped).
 */
export function PlotlyChartControl({ component, datastores, previewMode }: ControlProps) {
  const params = useReactiveDatastoreParams(component.id)
  const panelId = usePanelId()
  const { data, loading, error, refreshMode, lastRunAt, refresh } = useDatastore(
    component.datastore,
    datastores,
    params,
    panelId,
    previewMode,
  )
  const title = useTitleText(component.title)
  const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : []
  const handleExport = () => downloadCsv(sanitizeFilename(title || component.id), rowsToCsv(rows))

  const traceNodes = (component.columns ?? []).filter((c) => c.type === 'plotly-trace' && !c.hidden)
  const config = (component.plotlyConfig && typeof component.plotlyConfig === 'object' ? component.plotlyConfig : {}) as {
    layout?: Record<string, unknown>
    traces?: Record<string, unknown>[]
    data?: unknown[]
  }
  const hasDataConfig = Array.isArray(config.data) && config.data.length > 0

  const datastoreNames = new Set(datastores.map((d) => d.name))
  const referencedNames = new Set<string>()
  if (hasDataConfig) {
    for (const entry of config.data!) collectCrossDatastoreNames(entry, datastoreNames, referencedNames)
  } else {
    for (const node of traceNodes) collectCrossDatastoreNames(traceConfigOf(node), datastoreNames, referencedNames)
    for (const override of config.traces ?? []) collectCrossDatastoreNames(override, datastoreNames, referencedNames)
  }
  const crossOnlyNames = Array.from(referencedNames).filter((n) => n !== component.datastore)

  const [auxData, setAuxData] = useState<Record<string, AuxDatastoreResult>>({})
  const handleAuxResult = useCallback((name: string, result: AuxDatastoreResult) => {
    setAuxData((prev) => {
      const existing = prev[name]
      if (existing && existing.rows === result.rows && existing.loading === result.loading && existing.error === result.error) return prev
      return { ...prev, [name]: result }
    })
  }, [])

  const combinedLoading = loading || crossOnlyNames.some((n) => auxData[n]?.loading ?? true)
  const auxError = crossOnlyNames.map((n) => (auxData[n]?.error ? `${n}: ${auxData[n]!.error}` : null)).find((e) => e != null)
  const combinedError = error ?? auxError ?? null

  let content: ReactNode
  if (combinedError) {
    content = (
      <div className="h-full w-full">
        <Alert variant="destructive" className="m-2">
          <AlertDescription>{combinedError}</AlertDescription>
        </Alert>
      </div>
    )
  } else if (combinedLoading) {
    content = (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-6" />
      </div>
    )
  } else {
    const plottedRows = rows.length > MAX_CHART_ROWS ? rows.slice(0, MAX_CHART_ROWS) : rows
    const crossDatastoreRows: Record<string, Record<string, unknown>[]> = { ...Object.fromEntries(crossOnlyNames.map((n) => [n, auxData[n]?.rows ?? EMPTY_ROWS])) }
    if (component.datastore) crossDatastoreRows[component.datastore] = plottedRows

    const builtTraces = hasDataConfig
      ? config.data!.filter(isPlainObject).map((entry) => buildTraceFromConfig(entry, plottedRows, params, {}, undefined, crossDatastoreRows))
      : traceNodes.map((node, i) => buildTrace(node, plottedRows, params, config.traces?.[i] ?? {}, crossDatastoreRows))
    const layout = deepMerge(
      // component.hideTitle also hides this in-canvas Plotly title (fed from the same `title`),
      // so the two never show the same text redundantly -- see LeafNode's own header in PanelLayout.tsx.
      { title: { text: component.hideTitle ? '' : title }, autosize: true, margin: { t: 32, r: 16, b: 40, l: 48 }, font: { size: 11 } },
      substituteParamsDeep(config.layout ?? {}, params) as Record<string, unknown>,
    )

    content =
      !hasDataConfig && traceNodes.length === 0 ? (
        <div className="flex h-full items-center justify-center text-center text-[0.85em] text-muted-foreground">
          Add a "data" array to Style config JSON, with each entry's values as "#datastoreName.column#" tokens
        </div>
      ) : (
        <Plot
          data={builtTraces as unknown as Data[]}
          layout={layout as unknown as Partial<Layout>}
          config={{ displayModeBar: false, responsive: true }}
          style={{ width: '100%', height: '100%' }}
          useResizeHandler
        />
      )
  }

  return (
    <ControlContextMenu
      onRefresh={refresh}
      canRefresh={refreshMode === 'on_demand'}
      onExport={handleExport}
      canExport={rows.length > 0}
      drilldownIds={component.drilldownIds}
      linkIds={component.linkIds}
    >
      <div className="relative h-full w-full p-2">
        {component.showStatusBadge && <DatastoreStatusBadge refreshMode={refreshMode} lastRunAt={lastRunAt} />}
        {content}
        {crossOnlyNames.map((name) => (
          <DatastoreColumnSource
            key={name}
            name={name}
            datastores={datastores}
            params={params}
            panelId={panelId}
            previewMode={previewMode}
            onResult={handleAuxResult}
          />
        ))}
      </div>
    </ControlContextMenu>
  )
}
