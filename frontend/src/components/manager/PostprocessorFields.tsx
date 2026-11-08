import { useEffect, useState } from 'react'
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
  hierarchy: 'Hierarchy (tree rows)',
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
    case 'hierarchy':
      return { type, by: [], agg: {}, mergeSingleLeaf: false }
    case 'sort':
      return { type, by: [], ascending: true }
  }
}

/** "a, b, c" <-> ["a", "b", "c"] -- the free-text convention this dialog already
 * uses throughout (no live-schema column pickers -- see plan's "open UI choice").
 * A column name that itself contains a comma can be wrapped in double quotes
 * (CSV-style, "" to escape a literal quote), e.g. `"City, State", revenue`.
 * Exposes `unterminatedQuote` so ListField can flag a quote the user hasn't
 * closed yet instead of silently parsing past it -- the only shape of
 * invalid input this free-text format can actually detect. */
function parseListChecked(input: string): { values: string[]; unterminatedQuote: boolean } {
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
  return { values: out.map((s) => s.trim()).filter(Boolean), unterminatedQuote: inQuotes }
}

function parseList(input: string): string[] {
  return parseListChecked(input).values
}

function formatList(values: string[]): string {
  return values.map((v) => (v.includes(',') ? `"${v.replace(/"/g, '""')}"` : v)).join(', ')
}

/**
 * CSV-style list editor for drop.columns/sort.by/groupby.by. Used to
 * control the Input's value straight off `formatList(parseList(raw))` on
 * every keystroke -- reformatting mid-edit (e.g. the instant a comma is
 * typed, or while a quote is still open) silently ate whatever the user had
 * just typed, before they were done. Keeps its own draft text while
 * focused instead, and only commits (parses + calls onChange) on blur; an
 * unterminated quote at that point is flagged inline rather than parsed
 * past/dropped, and the user's raw text is left untouched so they can fix it.
 */
function ListField({
  value,
  onChange,
  placeholder,
  disabled,
}: {
  value: string[]
  onChange: (next: string[]) => void
  placeholder: string
  disabled: boolean
}) {
  const [draft, setDraft] = useState(() => formatList(value))
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState(false)

  // Picks up external changes (e.g. the op's type was reset) -- but only
  // while the user isn't actively typing, so an in-progress edit is never
  // clobbered out from under them. Also skipped while `error` is set: an
  // invalid blur leaves `editing` on specifically so this effect can't
  // overwrite the user's own (unfixed) text with the last-committed value
  // the moment the field loses focus.
  useEffect(() => {
    if (!editing && !error) setDraft(formatList(value))
  }, [value, editing, error])

  const commit = () => {
    const { values, unterminatedQuote } = parseListChecked(draft)
    if (unterminatedQuote) {
      setError(true)
      return // stays "editing" -- see the effect above
    }
    setError(false)
    setEditing(false)
    onChange(values)
    setDraft(formatList(values))
  }

  return (
    <div className="flex flex-col gap-1">
      <Input
        placeholder={placeholder}
        value={draft}
        disabled={disabled}
        onFocus={() => setEditing(true)}
        onChange={(e) => {
          setDraft(e.target.value)
          if (error) setError(false)
        }}
        onBlur={commit}
        className={cn(h, 'font-mono', error && 'border-destructive focus-visible:ring-destructive')}
      />
      {error && <span className="text-[0.78em] text-destructive">Unclosed quote -- wrap a name containing a comma in "double quotes"</span>}
    </div>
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
        <ListField value={op.columns} onChange={(columns) => onChange({ ...op, columns })} placeholder="e.g. tagline, homepage" disabled={disabled} />
      </Field>
    )
  }

  if (op.type === 'sort') {
    return (
      <div className="flex items-end gap-2">
        <Field label="Sort by" className="flex-1" helperText="Comma-separated; quote a name containing a comma">
          <ListField value={op.by} onChange={(by) => onChange({ ...op, by })} placeholder="e.g. revenue" disabled={disabled} />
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

  // groupby / hierarchy -- same {by, agg} shape; hierarchy additionally
  // keeps the original rows nested under the deepest level instead of
  // collapsing to one row per group (see postprocessor.py's _op_hierarchy).
  const isHierarchy = op.type === 'hierarchy'
  const rows = Object.entries(op.agg)
  const setRows = (next: [string, string][]) => onChange({ ...op, agg: Object.fromEntries(next) })
  return (
    <div className="flex flex-col gap-2">
      <Field
        label="Group by"
        helperText={
          isHierarchy
            ? 'Comma-separated, outermost first (e.g. Global Region, Region). Produces one collapsible group per level, with the original rows nested under the deepest one -- then enable this table\'s "Tree Rows" option to render it (its default id/parentId field names already match this step\'s output). Each row also gets a nodeLabel column (its own deepest Group by value, e.g. a Region row\'s nodeLabel is its Region) -- set this table\'s "Node label field" to nodeLabel to display that instead of a blank/mixed column.'
            : 'Comma-separated; quote a name containing a comma'
        }
      >
        <ListField value={op.by} onChange={(by) => onChange({ ...op, by })} placeholder={isHierarchy ? 'e.g. Global Region, Region' : 'e.g. original_language'} disabled={disabled} />
      </Field>
      {isHierarchy && (
        <Field
          label="Merge single-leaf groups"
          helperText="When the deepest group level has exactly one row under it, show that row's own columns on the group's row instead of a parent row followed by one redundant child."
        >
          <div className="flex h-8 items-center">
            <Switch checked={!!op.mergeSingleLeaf} onCheckedChange={(v) => onChange({ ...op, mergeSingleLeaf: v })} disabled={disabled} />
          </div>
        </Field>
      )}
      <Field label="Aggregate" helperText={isHierarchy ? 'Column -> function, computed per group level. Optional -- leave empty to just nest rows with no subtotal.' : 'Column -> function'}>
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
