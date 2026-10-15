import { Plus, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Field } from '@/components/Field'

import type { RendererColumn, RendererField, RendererType } from '../../api/types'

const RENDERER_OPTIONS: { value: RendererType; label: string }[] = [
  { value: 'none', label: 'No Processing' },
  { value: 'json', label: 'JSON (JsonPath columns)' },
  { value: 'xml', label: 'XML (XPath columns)' },
  { value: 'delimited', label: 'Delimited text' },
  { value: 'fixed_width', label: 'Fixed width' },
]

type JsonFormat = 'records' | 'split' | 'values'

const JSON_FORMAT_OPTIONS: { value: JsonFormat; label: string; helperText: string }[] = [
  { value: 'records', label: 'Records', helperText: '[{"col1": v, "col2": v}, ...] -- a row object per element' },
  {
    value: 'split',
    label: 'Split',
    helperText: '{"columns": [...], "data": [[...], ...]} -- pandas\' own to_json(orient="split") shape',
  },
  { value: 'values', label: 'Values', helperText: '[[v1, v2, ...], ...] -- no column names in the document itself' },
]

interface Props {
  rendererType: RendererType
  config: Record<string, unknown>
  onChange: (rendererType: RendererType, config: Record<string, unknown>) => void
  /** Smaller control heights for the panel-embedded local-datastore card. */
  compact?: boolean
  /** Restricts the Renderer picker to a subset (e.g. source_type=serialized only offers json/xml/delimited). Defaults to all. */
  allowedTypes?: RendererType[]
}

/**
 * The Renderer interface's config UI (specs/datasource_enhancements.md):
 * turns REST/S3/File raw content into rows/columns. Shared between the
 * manager's global DatastoreDialog and the editor's LocalDatastoresPanel so
 * the JsonPath/XPath/delimiter/fixed-width editors aren't duplicated.
 */
export function RendererFields({ rendererType, config, onChange, compact, allowedTypes }: Props) {
  const h = compact ? 'h-7' : 'h-8'
  const textSize = 'text-[0.85em]'

  const options = allowedTypes ? RENDERER_OPTIONS.filter((opt) => allowedTypes.includes(opt.value)) : RENDERER_OPTIONS

  const columns = (config.columns as RendererColumn[] | undefined) ?? []
  const setColumns = (next: RendererColumn[]) => onChange(rendererType, { ...config, columns: next })

  const fields = (config.fields as RendererField[] | undefined) ?? []
  const setFields = (next: RendererField[]) => onChange(rendererType, { ...config, fields: next })

  // rendererType='json' only -- which of pandas' own read_json(orient=...)
  // shapes the document uses (see datastore/renderers.py's render_json).
  // 'records' (default) is the original JsonPath-per-column behavior;
  // 'split'/'values' are positional (by index, not JsonPath), so they get
  // a plain names list instead of the name+path editor below.
  const jsonFormat = ((config.json_format as JsonFormat | undefined) ?? 'records') as JsonFormat
  const isPositionalColumns = rendererType === 'json' && jsonFormat !== 'records'

  return (
    <div className="flex flex-col gap-2">
      <Field label="Renderer">
        <Select value={rendererType} onValueChange={(v) => onChange(v as RendererType, config)}>
          <SelectTrigger className={`${h} w-full ${textSize}`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {options.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>

      {rendererType === 'json' && (
        <Field label="Format">
          <Select
            value={jsonFormat}
            onValueChange={(v) => onChange(rendererType, { ...config, json_format: v as JsonFormat })}
          >
            <SelectTrigger className={`${h} w-full ${textSize}`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {JSON_FORMAT_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="mt-1 text-[0.78em] text-muted-foreground">
            {JSON_FORMAT_OPTIONS.find((opt) => opt.value === jsonFormat)?.helperText}
          </p>
        </Field>
      )}

      {(rendererType === 'json' || rendererType === 'xml') && (
        <>
          <Field
            label="Root path"
            helperText={
              rendererType === 'xml'
                ? 'XPath selecting the row elements, e.g. //row'
                : jsonFormat === 'records'
                  ? 'JsonPath selecting the row nodes, e.g. $.items[*]'
                  : jsonFormat === 'split'
                    ? 'JsonPath selecting the {"columns", "data"} object -- "$" when the document itself is already that shape'
                    : 'JsonPath selecting the array of rows -- "$" when the document itself is already that shape'
            }
          >
            <Input
              value={(config.root_path as string) ?? ''}
              onChange={(e) => onChange(rendererType, { ...config, root_path: e.target.value })}
              className={`${h} font-mono ${textSize}`}
            />
          </Field>
          {isPositionalColumns ? (
            <Field
              label="Column names"
              helperText="Comma-separated, by position -- optional (the document's own names are used where this list runs out or is blank)."
            >
              <Input
                value={columns.map((c) => c.name).join(', ')}
                onChange={(e) =>
                  setColumns(
                    e.target.value
                      .split(',')
                      .map((s) => s.trim())
                      .map((name) => ({ name, path: '' })),
                  )
                }
                className={`${h} ${textSize}`}
              />
            </Field>
          ) : (
            <div>
              <div className="mb-1 text-[0.78em] text-muted-foreground">
                Columns {rendererType === 'json' ? '(JsonPath per column, relative to each row)' : '(XPath per column, relative to each row)'}
              </div>
              <div className="flex flex-col gap-1">
                {columns.map((col, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input
                      placeholder="Column name"
                      value={col.name}
                      onChange={(e) => setColumns(columns.map((c, idx) => (idx === i ? { ...c, name: e.target.value } : c)))}
                      className={`${h} w-[160px] ${textSize}`}
                    />
                    <Input
                      placeholder={rendererType === 'json' ? 'JsonPath, e.g. info.name' : 'XPath, e.g. name/text()'}
                      value={col.path}
                      onChange={(e) => setColumns(columns.map((c, idx) => (idx === i ? { ...c, path: e.target.value } : c)))}
                      className={`${h} flex-1 font-mono ${textSize}`}
                    />
                    <Button variant="ghost" size="icon-sm" onClick={() => setColumns(columns.filter((_, idx) => idx !== i))}>
                      <Trash2 />
                    </Button>
                  </div>
                ))}
                <Button variant="outline" size="sm" className="w-fit" onClick={() => setColumns([...columns, { name: '', path: '' }])}>
                  <Plus />
                  Add column
                </Button>
              </div>
            </div>
          )}
        </>
      )}

      {rendererType === 'delimited' && (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Delimiter">
              <Input
                value={(config.delimiter as string) ?? ','}
                onChange={(e) => onChange(rendererType, { ...config, delimiter: e.target.value })}
                className={`${h} w-[80px] font-mono ${textSize}`}
              />
            </Field>
            <Field label="Text qualifier" helperText='e.g. " -- blank disables quoting'>
              <Input
                value={(config.quote_char as string) ?? '"'}
                onChange={(e) => onChange(rendererType, { ...config, quote_char: e.target.value })}
                className={`${h} w-[80px] font-mono ${textSize}`}
              />
            </Field>
          </div>
          <label className="flex items-center gap-2 text-[0.85em]">
            <Checkbox
              checked={(config.has_header as boolean) ?? true}
              onCheckedChange={(checked) => onChange(rendererType, { ...config, has_header: !!checked })}
            />
            First row is a header
          </label>
          <Field label="Column names" helperText="Comma-separated. Optional if the first row is a header.">
            <Input
              value={((config.columns as string[] | undefined) ?? []).join(', ')}
              onChange={(e) =>
                onChange(rendererType, {
                  ...config,
                  columns: e.target.value.split(',').map((s) => s.trim()).filter(Boolean),
                })
              }
              className={`${h} ${textSize}`}
            />
          </Field>
        </>
      )}

      {rendererType === 'fixed_width' && (
        <div>
          <div className="mb-1 text-[0.78em] text-muted-foreground">Fields (left to right)</div>
          <div className="flex flex-col gap-1">
            {fields.map((f, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  placeholder="Field name"
                  value={f.name}
                  onChange={(e) => setFields(fields.map((x, idx) => (idx === i ? { ...x, name: e.target.value } : x)))}
                  className={`${h} flex-1 ${textSize}`}
                />
                <Input
                  type="number"
                  placeholder="Width"
                  value={f.width ?? ''}
                  onChange={(e) => setFields(fields.map((x, idx) => (idx === i ? { ...x, width: Number(e.target.value) } : x)))}
                  className={`${h} w-[90px] ${textSize}`}
                />
                <Button variant="ghost" size="icon-sm" onClick={() => setFields(fields.filter((_, idx) => idx !== i))}>
                  <Trash2 />
                </Button>
              </div>
            ))}
            <Button variant="outline" size="sm" className="w-fit" onClick={() => setFields([...fields, { name: '', width: 10 }])}>
              <Plus />
              Add field
            </Button>
          </div>
        </div>
      )}
    </div>
  )
}
