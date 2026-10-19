import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

import type { DatatableColorScaleRule, DatatableHighlightRule, PanelNode } from '../../api/types'
import { COLOR_SCALE_SCHEMES, DEFAULT_HIGHLIGHT_COLOR, HIGHLIGHT_COLORS, isColorScaleEligibleDataType } from '../controls/datatableUtils'

let nextRuleId = 0
function newRuleId(): string {
  nextRuleId += 1
  return `rule-${Date.now()}-${nextRuleId}`
}

/** This table's own datatable-column children, restricted to the same dataType gate colorScaleRuleStyle/computeHighlightMatches apply (date/datetime/badge excluded -- see isColorScaleEligibleDataType). */
function columnOptions(node: PanelNode): { field: string; label: string }[] {
  return (node.columns ?? [])
    .filter((c) => c.field && isColorScaleEligibleDataType(c.dataType))
    .map((c) => ({ field: c.field!, label: c.fieldDisplay || c.field! }))
}

/** Mode='column' -- one Select (at most one column); mode='row' -- a checkbox list (columns evaluated together per row). Always stored as PanelNode['highlightRules'][number]['columns'] / colorScaleRules' equivalent, a string[] either way. */
function ColumnsField({
  mode,
  options,
  columns,
  onChange,
}: {
  mode: 'row' | 'column'
  options: { field: string; label: string }[]
  columns: string[]
  onChange: (next: string[]) => void
}) {
  if (mode === 'column') {
    return (
      <Select value={columns[0] ?? ''} onValueChange={(v) => onChange(v ? [v] : [])}>
        <SelectTrigger className="h-8 w-full text-[0.85em]">
          <SelectValue placeholder="Select a column..." />
        </SelectTrigger>
        <SelectContent>
          {options.map((opt) => (
            <SelectItem key={opt.field} value={opt.field}>
              {opt.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }

  const toggle = (field: string) => onChange(columns.includes(field) ? columns.filter((f) => f !== field) : [...columns, field])
  return (
    <div className="flex max-h-28 flex-col gap-0.5 overflow-y-auto rounded-md border border-input p-1.5">
      {options.length === 0 && <span className="px-1 text-[0.85em] text-muted-foreground">No eligible columns.</span>}
      {options.map((opt) => (
        <label key={opt.field} className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-[0.85em] hover:bg-muted">
          <Checkbox checked={columns.includes(opt.field)} onCheckedChange={() => toggle(opt.field)} />
          <span className="truncate">{opt.label}</span>
        </label>
      ))}
    </div>
  )
}

function ModeField({ mode, onChange }: { mode: 'row' | 'column'; onChange: (next: 'row' | 'column') => void }) {
  return (
    <Select value={mode} onValueChange={(v) => onChange(v as 'row' | 'column')}>
      <SelectTrigger className="h-8 w-full text-[0.85em]">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="column">Column -- rank this column's values across every row</SelectItem>
        <SelectItem value="row">Row -- rank the listed columns against each other, within each row</SelectItem>
      </SelectContent>
    </Select>
  )
}

function summarizeColumns(columns: string[], options: { field: string; label: string }[]): string {
  const labels = columns.map((f) => options.find((o) => o.field === f)?.label ?? f)
  return labels.length ? labels.join(', ') : '(no column selected)'
}

function HighlightRuleCard({
  rule,
  options,
  onChange,
  onRemove,
}: {
  rule: DatatableHighlightRule
  options: { field: string; label: string }[]
  onChange: (next: DatatableHighlightRule) => void
  onRemove: () => void
}) {
  return (
    <div className="flex flex-col gap-2 rounded-md border p-2.5 text-[0.85em]">
      <div className="flex items-center gap-2">
        <span className="flex-1 truncate text-muted-foreground">
          {rule.mode === 'column' ? 'Column' : 'Row'}: {summarizeColumns(rule.columns, options)} -- {rule.direction} {rule.n}
        </span>
        <Button variant="ghost" size="icon-sm" onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
      <ModeField mode={rule.mode} onChange={(mode) => onChange({ ...rule, mode, columns: mode === 'column' ? rule.columns.slice(0, 1) : rule.columns })} />
      <ColumnsField mode={rule.mode} options={options} columns={rule.columns} onChange={(columns) => onChange({ ...rule, columns })} />
      <div className="flex items-center gap-2">
        <Select value={rule.direction} onValueChange={(v) => onChange({ ...rule, direction: v as 'top' | 'bottom' })}>
          <SelectTrigger className="h-8 w-28 text-[0.85em]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="top">Top</SelectItem>
            <SelectItem value="bottom">Bottom</SelectItem>
          </SelectContent>
        </Select>
        <Input
          type="number"
          min={1}
          value={rule.n}
          onChange={(e) => onChange({ ...rule, n: Math.max(1, Number(e.target.value) || 1) })}
          className="h-8 w-20 text-[0.85em]"
        />
        <span className="text-muted-foreground">values</span>
        <Select value={rule.color} onValueChange={(v) => onChange({ ...rule, color: v })}>
          <SelectTrigger className="h-8 flex-1 text-[0.85em]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.keys(HIGHLIGHT_COLORS).map((name) => (
              <SelectItem key={name} value={name}>
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block size-3 rounded-full" style={{ backgroundColor: HIGHLIGHT_COLORS[name] }} />
                  {name}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}

/** specs/datastore-decorator.md: top/bottom-N solid-color cell highlighting -- draft-then-apply over PanelNode.highlightRules, same Cancel/Apply shape as ParameterTypeConfigDialog. */
export function HighlightRulesDialog({ node, onApply, onClose }: { node: PanelNode; onApply: (rules: DatatableHighlightRule[]) => void; onClose: () => void }) {
  const [rules, setRules] = useState<DatatableHighlightRule[]>(node.highlightRules ?? [])
  const options = columnOptions(node)
  const update = (i: number, next: DatatableHighlightRule) => setRules((rs) => rs.map((r, idx) => (idx === i ? next : r)))
  const remove = (i: number) => setRules((rs) => rs.filter((_, idx) => idx !== i))
  const add = () =>
    setRules((rs) => [...rs, { id: newRuleId(), mode: 'column', columns: [], direction: 'top', n: 5, color: DEFAULT_HIGHLIGHT_COLOR }])

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Highlight Rules</DialogTitle>
        </DialogHeader>
        <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
          {rules.map((rule, i) => (
            <HighlightRuleCard key={rule.id} rule={rule} options={options} onChange={(next) => update(i, next)} onRemove={() => remove(i)} />
          ))}
          <Button variant="outline" size="sm" className="w-fit" onClick={add}>
            <Plus />
            Add Rule
          </Button>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              onApply(rules)
              onClose()
            }}
          >
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ColorScaleRuleCard({
  rule,
  options,
  onChange,
  onRemove,
}: {
  rule: DatatableColorScaleRule
  options: { field: string; label: string }[]
  onChange: (next: DatatableColorScaleRule) => void
  onRemove: () => void
}) {
  return (
    <div className="flex flex-col gap-2 rounded-md border p-2.5 text-[0.85em]">
      <div className="flex items-center gap-2">
        <span className="flex-1 truncate text-muted-foreground">
          {rule.mode === 'column' ? 'Column' : 'Row'}: {summarizeColumns(rule.columns, options)} -- {rule.scale}
        </span>
        <Button variant="ghost" size="icon-sm" onClick={onRemove}>
          <Trash2 />
        </Button>
      </div>
      <ModeField mode={rule.mode} onChange={(mode) => onChange({ ...rule, mode, columns: mode === 'column' ? rule.columns.slice(0, 1) : rule.columns })} />
      <ColumnsField mode={rule.mode} options={options} columns={rule.columns} onChange={(columns) => onChange({ ...rule, columns })} />
      <div className="flex items-center gap-2">
        <Select value={rule.scale} onValueChange={(v) => onChange({ ...rule, scale: v as 'sequential' | 'diverging' })}>
          <SelectTrigger className="h-8 w-32 text-[0.85em]">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="sequential">Sequential</SelectItem>
            <SelectItem value="diverging">Diverging</SelectItem>
          </SelectContent>
        </Select>
        <Select value={rule.scheme ?? ''} onValueChange={(v) => onChange({ ...rule, scheme: v || undefined })}>
          <SelectTrigger className="h-8 flex-1 text-[0.85em]">
            <SelectValue placeholder="Scheme (default: red-green)" />
          </SelectTrigger>
          <SelectContent>
            {Object.keys(COLOR_SCALE_SCHEMES).map((name) => (
              <SelectItem key={name} value={name}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}

/** specs/datastore-decorator.md: gradient cell shading -- draft-then-apply over PanelNode.colorScaleRules, same Cancel/Apply shape as ParameterTypeConfigDialog. Replaces the old single-column colorScale feature entirely (see PanelNode.colorScaleRules' own doc comment). */
export function ColorScaleRulesDialog({ node, onApply, onClose }: { node: PanelNode; onApply: (rules: DatatableColorScaleRule[]) => void; onClose: () => void }) {
  const [rules, setRules] = useState<DatatableColorScaleRule[]>(node.colorScaleRules ?? [])
  const options = columnOptions(node)
  const update = (i: number, next: DatatableColorScaleRule) => setRules((rs) => rs.map((r, idx) => (idx === i ? next : r)))
  const remove = (i: number) => setRules((rs) => rs.filter((_, idx) => idx !== i))
  const add = () => setRules((rs) => [...rs, { id: newRuleId(), mode: 'column', columns: [], scale: 'sequential' }])

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Color Scale Rules</DialogTitle>
        </DialogHeader>
        <div className="flex max-h-[60vh] flex-col gap-2 overflow-y-auto">
          {rules.map((rule, i) => (
            <ColorScaleRuleCard key={rule.id} rule={rule} options={options} onChange={(next) => update(i, next)} onRemove={() => remove(i)} />
          ))}
          <Button variant="outline" size="sm" className="w-fit" onClick={add}>
            <Plus />
            Add Rule
          </Button>
        </div>
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            size="sm"
            onClick={() => {
              onApply(rules)
              onClose()
            }}
          >
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * specs/datastore-decorator.md: the "Highlight Rules..." / "Color Scale Rules..." buttons below a
 * datatable's own PropertyPanel (EditorPage.tsx's SelectionProperties, datatable only) -- same
 * placement/draft-then-apply pattern as ParameterTypeConfig/ParameterTypeConfigDialog.
 */
export function DatatableDecoratorButtons({ node, onChange }: { node: PanelNode; onChange: (patch: Record<string, unknown>) => void }) {
  const [open, setOpen] = useState<'highlight' | 'colorScale' | null>(null)
  const highlightCount = node.highlightRules?.length ?? 0
  const colorScaleCount = node.colorScaleRules?.length ?? 0

  return (
    <div className="flex flex-col gap-1.5 px-3 pb-3">
      <Button variant="outline" size="sm" className="w-full" onClick={() => setOpen('highlight')}>
        Highlight Rules{highlightCount ? ` (${highlightCount})` : ''}...
      </Button>
      <Button variant="outline" size="sm" className="w-full" onClick={() => setOpen('colorScale')}>
        Color Scale Rules{colorScaleCount ? ` (${colorScaleCount})` : ''}...
      </Button>
      {open === 'highlight' && (
        <HighlightRulesDialog node={node} onApply={(rules) => onChange({ highlightRules: rules })} onClose={() => setOpen(null)} />
      )}
      {open === 'colorScale' && (
        <ColorScaleRulesDialog node={node} onApply={(rules) => onChange({ colorScaleRules: rules })} onClose={() => setOpen(null)} />
      )}
    </div>
  )
}
