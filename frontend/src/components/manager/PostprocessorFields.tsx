import { ChevronDown, ChevronUp, Plus, Trash2 } from 'lucide-react'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Field } from '@/components/Field'
import { cn } from '@/lib/utils'

import type { PostprocessorOp } from '../../api/types'

const h = 'h-8 text-[0.85em]'

const OP_LABELS: Record<PostprocessorOp['type'], string> = {
  assign: 'Update/create column',
  rename: 'Rename columns',
  drop: 'Drop columns',
  filter: 'Filter rows',
  groupby: 'Group by',
  sort: 'Sort',
}

const AGG_FUNCTIONS = ['sum', 'mean', 'min', 'max', 'count', 'median', 'std', 'var', 'first', 'last', 'nunique']

function defaultOp(type: PostprocessorOp['type']): PostprocessorOp {
  switch (type) {
    case 'assign':
      return { type, column: '', expr: '' }
    case 'rename':
      return { type, mapping: {} }
    case 'drop':
      return { type, columns: [] }
    case 'filter':
      return { type, expr: '' }
    case 'groupby':
      return { type, by: [], agg: {} }
    case 'sort':
      return { type, by: [], ascending: true }
  }
}

/** "a, b, c" <-> ["a", "b", "c"] -- the free-text convention this dialog already
 * uses throughout (no live-schema column pickers -- see plan's "open UI choice").
 * A column name that itself contains a comma can be wrapped in double quotes
 * (CSV-style, "" to escape a literal quote), e.g. `"City, State", revenue`. */
function parseList(input: string): string[] {
  const out: string[] = []
  let current = ''
  let inQuotes = false
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          current += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        current += ch
      }
    } else if (ch === '"' && current.trim() === '') {
      inQuotes = true
    } else if (ch === ',') {
      out.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  out.push(current.trim())
  return out.map((s) => s.trim()).filter(Boolean)
}

function formatList(values: string[]): string {
  return values.map((v) => (v.includes(',') ? `"${v.replace(/"/g, '""')}"` : v)).join(', ')
}

function listField(value: string[], onChange: (next: string[]) => void, placeholder: string, disabled: boolean) {
  return (
    <Input
      placeholder={placeholder}
      value={formatList(value)}
      disabled={disabled}
      onChange={(e) => onChange(parseList(e.target.value))}
      className={cn(h, 'font-mono')}
    />
  )
}

function StepEditor({
  op,
  disabled,
  onChange,
}: {
  op: PostprocessorOp
  disabled: boolean
  onChange: (next: PostprocessorOp) => void
}) {
  if (op.type === 'assign') {
    return (
      <div className="grid grid-cols-2 gap-2">
        <Field label="Column">
          <Input
            placeholder="e.g. profit"
            value={op.column}
            disabled={disabled}
            onChange={(e) => onChange({ ...op, column: e.target.value })}
            className={cn(h, 'font-mono')}
          />
        </Field>
        <Field label="Expression">
          <Input
            placeholder="e.g. revenue - budget"
            value={op.expr}
            disabled={disabled}
            onChange={(e) => onChange({ ...op, expr: e.target.value })}
            className={cn(h, 'font-mono')}
          />
        </Field>
      </div>
    )
  }

  if (op.type === 'filter') {
    return (
      <Field label="Keep rows where">
        <Input
          placeholder="e.g. budget > 0"
          value={op.expr}
          disabled={disabled}
          onChange={(e) => onChange({ ...op, expr: e.target.value })}
          className={cn(h, 'font-mono')}
        />
      </Field>
    )
  }

  if (op.type === 'drop') {
    return (
      <Field label="Columns to drop" helperText="Comma-separated; quote a name containing a comma">
        {listField(op.columns, (columns) => onChange({ ...op, columns }), 'e.g. tagline, homepage', disabled)}
      </Field>
    )
  }

  if (op.type === 'sort') {
    return (
      <div className="flex items-end gap-2">
        <Field label="Sort by" className="flex-1" helperText="Comma-separated; quote a name containing a comma">
          {listField(op.by, (by) => onChange({ ...op, by }), 'e.g. revenue', disabled)}
        </Field>
        <Field label="Order">
          <Select
            value={op.ascending ? 'asc' : 'desc'}
            onValueChange={(v) => onChange({ ...op, ascending: v === 'asc' })}
            disabled={disabled}
          >
            <SelectTrigger className={cn(h, 'w-28')}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="asc">Ascending</SelectItem>
              <SelectItem value="desc">Descending</SelectItem>
            </SelectContent>
          </Select>
        </Field>
      </div>
    )
  }

  if (op.type === 'rename') {
    const rows = Object.entries(op.mapping)
    const setRows = (next: [string, string][]) => onChange({ ...op, mapping: Object.fromEntries(next) })
    return (
      <Field label="Rename" helperText="Existing column -> new name">
        <div className="flex flex-col gap-1.5">
          {rows.map(([from, to], i) => (
            <div key={i} className="flex items-center gap-2">
              <Input
                placeholder="Existing column"
                value={from}
                disabled={disabled}
                onChange={(e) => {
                  const next = [...rows]
                  next[i] = [e.target.value, next[i][1]]
                  setRows(next)
                }}
                className={cn(h, 'flex-1 font-mono')}
              />
              <Input
                placeholder="New name"
                value={to}
                disabled={disabled}
                onChange={(e) => {
                  const next = [...rows]
                  next[i] = [next[i][0], e.target.value]
                  setRows(next)
                }}
                className={cn(h, 'flex-1 font-mono')}
              />
              <Button variant="ghost" size="icon-sm" disabled={disabled} onClick={() => setRows(rows.filter((_, idx) => idx !== i))}>
                <Trash2 />
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            className="w-fit"
            disabled={disabled}
            onClick={() => setRows([...rows, ['', '']])}
          >
            <Plus />
            Add rename
          </Button>
        </div>
      </Field>
    )
  }

  // groupby
  const rows = Object.entries(op.agg)
  const setRows = (next: [string, string][]) => onChange({ ...op, agg: Object.fromEntries(next) })
  return (
    <div className="flex flex-col gap-2">
      <Field label="Group by" helperText="Comma-separated; quote a name containing a comma">
        {listField(op.by, (by) => onChange({ ...op, by }), 'e.g. original_language', disabled)}
      </Field>
      <Field label="Aggregate" helperText="Column -> function">
        <div className="flex flex-col gap-1.5">
          {rows.map(([col, fn], i) => (
            <div key={i} className="flex items-center gap-2">
              <Input
                placeholder="Column"
                value={col}
                disabled={disabled}
                onChange={(e) => {
                  const next = [...rows]
                  next[i] = [e.target.value, next[i][1]]
                  setRows(next)
                }}
                className={cn(h, 'flex-1 font-mono')}
              />
              <Select value={fn || undefined} onValueChange={(v) => {
                const next = [...rows]
                next[i] = [next[i][0], v]
                setRows(next)
              }} disabled={disabled}>
                <SelectTrigger className={cn(h, 'w-32')}>
                  <SelectValue placeholder="function" />
                </SelectTrigger>
                <SelectContent>
                  {AGG_FUNCTIONS.map((f) => (
                    <SelectItem key={f} value={f}>
                      {f}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button variant="ghost" size="icon-sm" disabled={disabled} onClick={() => setRows(rows.filter((_, idx) => idx !== i))}>
                <Trash2 />
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            size="sm"
            className="w-fit"
            disabled={disabled}
            onClick={() => setRows([...rows, ['', 'sum']])}
          >
            <Plus />
            Add aggregation
          </Button>
        </div>
      </Field>
    </div>
  )
}

/**
 * specs/datastore-postprocessor.md: a structured transform pipeline, not a
 * free-text script -- see backend/datastore/postprocessor.py's module
 * docstring for why. Each step is dispatched to one fixed pandas operation;
 * expressions use simpleeval (+, -, *, /, comparisons), never Python.
 */
export function PostprocessorFields({
  enabled,
  onEnabledChange,
  ops,
  onOpsChange,
}: {
  enabled: boolean
  onEnabledChange: (v: boolean) => void
  ops: PostprocessorOp[]
  onOpsChange: (ops: PostprocessorOp[]) => void
}) {
  const disabled = !enabled

  const updateStep = (i: number, next: PostprocessorOp) => onOpsChange(ops.map((op, idx) => (idx === i ? next : op)))
  const removeStep = (i: number) => onOpsChange(ops.filter((_, idx) => idx !== i))
  const moveStep = (i: number, dir: -1 | 1) => {
    const j = i + dir
    if (j < 0 || j >= ops.length) return
    const next = [...ops]
    ;[next[i], next[j]] = [next[j], next[i]]
    onOpsChange(next)
  }
  const addStep = () => onOpsChange([...ops, defaultOp('assign')])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Switch checked={enabled} onCheckedChange={onEnabledChange} />
        <span className="text-[0.85em]">Enable post-processor</span>
      </div>
      <Alert>
        <AlertDescription>
          Steps run in order, each acting on the previous step's result, right before this datastore's
          data is cached/returned/pushed. Expressions can reference column names with +, -, *, /, and
          comparisons -- there's no code execution and no access to other data sources.
        </AlertDescription>
      </Alert>
      <div className="flex flex-col gap-2">
        {ops.map((op, i) => (
          <div key={i} className="flex flex-col gap-2 rounded-md border p-2.5">
            <div className="flex items-center gap-2">
              <Select
                value={op.type}
                onValueChange={(v) => updateStep(i, defaultOp(v as PostprocessorOp['type']))}
                disabled={disabled}
              >
                <SelectTrigger className={cn(h, 'w-48')}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(OP_LABELS).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="flex-1" />
              <Button variant="ghost" size="icon-sm" disabled={disabled || i === 0} onClick={() => moveStep(i, -1)}>
                <ChevronUp />
              </Button>
              <Button variant="ghost" size="icon-sm" disabled={disabled || i === ops.length - 1} onClick={() => moveStep(i, 1)}>
                <ChevronDown />
              </Button>
              <Button variant="ghost" size="icon-sm" disabled={disabled} onClick={() => removeStep(i)}>
                <Trash2 />
              </Button>
            </div>
            <StepEditor op={op} disabled={disabled} onChange={(next) => updateStep(i, next)} />
          </div>
        ))}
        <Button variant="outline" size="sm" className="w-fit" disabled={disabled} onClick={addStep}>
          <Plus />
          Add step
        </Button>
      </div>
    </div>
  )
}
