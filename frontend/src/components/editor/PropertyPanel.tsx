import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { CodeEditor } from '@/components/ui/code-editor'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { InfoPopover } from '@/components/InfoPopover'
import { SearchableSelect } from '@/components/SearchableSelect'
import { cn } from '@/lib/utils'
import { TAB_ICONS } from '../../utils/tabIcons'

import type { FieldSchema } from './propertySchemas'

/** Radix Select's own value can't be the empty string, so the "clear this field" option needs a distinct sentinel. */
const NONE_VALUE = '__none__'

interface Props {
  title: string
  record: Record<string, unknown>
  schema: FieldSchema[]
  datastoreOptions: string[]
  /** specs/drilldown.md: the panel's own drilldowns, for a type=multiselect field's checkbox-list options. */
  drilldownOptions?: { id: string; name: string }[]
  /** specs/link.md: the panel's own links, for a type=multiselect field's checkbox-list options. */
  linkOptions?: { id: string; name: string }[]
  /** specs/parameters2.md: the panel's own parameters (id = PanelParameter.name), for a type=multiselect field's checkbox-list/reorderable-list options. */
  parameterOptions?: { id: string; name: string }[]
  onChange: (patch: Record<string, unknown>) => void
}

/** A vertical name/value property table (specs/ui_editor/control_properties.png) driven by a FieldSchema. */
export function PropertyPanel({
  title,
  record,
  schema,
  datastoreOptions,
  drilldownOptions = [],
  linkOptions = [],
  parameterOptions = [],
  onChange,
}: Props) {
  return (
    <div className="flex flex-col">
      <div className="px-3 pt-3 pb-2 text-[0.7em] font-semibold tracking-wide text-muted-foreground uppercase">{title}</div>
      {schema.length === 0 ? (
        <p className="px-3 pb-3 text-[0.78em] text-muted-foreground">No properties.</p>
      ) : (
        <div className="mx-3 mb-3 divide-y divide-border overflow-hidden rounded-lg border border-border">
          {schema.map((field) => (
            <Row
              key={field.key}
              field={field}
              record={record}
              datastoreOptions={datastoreOptions}
              drilldownOptions={drilldownOptions}
              linkOptions={linkOptions}
              parameterOptions={parameterOptions}
              onChange={onChange}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function Row({
  field,
  record,
  datastoreOptions,
  drilldownOptions,
  linkOptions,
  parameterOptions,
  onChange,
}: {
  field: FieldSchema
  record: Record<string, unknown>
  datastoreOptions: string[]
  drilldownOptions: { id: string; name: string }[]
  linkOptions: { id: string; name: string }[]
  parameterOptions: { id: string; name: string }[]
  onChange: (patch: Record<string, unknown>) => void
}) {
  const value = record[field.key]
  const set = (v: unknown) => onChange({ [field.key]: v })

  return (
    <div className="grid grid-cols-[100px_1fr] items-stretch bg-card text-[0.82em]">
      <div className="flex items-center border-r border-border bg-muted/40 px-2.5 py-2 text-muted-foreground">{field.label}</div>
      <div className="flex items-center gap-1.5 px-2.5 py-1.5">
        <div className="min-w-0 flex-1">
          <FieldControl
            field={field}
            value={value}
            datastoreOptions={datastoreOptions}
            drilldownOptions={drilldownOptions}
            linkOptions={linkOptions}
            parameterOptions={parameterOptions}
            onChange={set}
          />
        </div>
        {/* Help used to render as its own wrapped line under the control --
            replaced with an icon that opens a Popover (see InfoPopover) so
            every row stays a single line and the help text is reachable in
            every browser, not just ones that show a native title tooltip. */}
        {field.help && <InfoPopover>{field.help}</InfoPopover>}
      </div>
    </div>
  )
}

function FieldControl({
  field,
  value,
  datastoreOptions,
  drilldownOptions,
  linkOptions,
  parameterOptions,
  onChange,
}: {
  field: FieldSchema
  value: unknown
  datastoreOptions: string[]
  drilldownOptions: { id: string; name: string }[]
  linkOptions: { id: string; name: string }[]
  parameterOptions: { id: string; name: string }[]
  onChange: (v: unknown) => void
}) {
  if (field.type === 'checkbox') {
    const checked = value === undefined ? !!field.defaultChecked : !!value
    return <Checkbox checked={checked} onCheckedChange={(checked) => onChange(!!checked)} />
  }

  if (field.type === 'select') {
    // A panel's datastore list can get long enough that scanning a flat
    // dropdown stops being comfortable -- searchable here specifically,
    // rather than for every 'select' field, since a handful of fixed
    // enum options (field.options) never needs it.
    if (field.dynamicOptions === 'datastores') {
      return (
        <SearchableSelect
          value={(value as string) || ''}
          onValueChange={(v) => onChange(v || undefined)}
          options={datastoreOptions.map((opt) => ({ value: opt, label: opt }))}
          noneLabel={field.noneLabel ?? 'None'}
          placeholder="Select datastore..."
          emptyText="No datastores."
          className="h-7 text-[0.82em]"
        />
      )
    }
    const options = field.options ?? []
    // Radix Select reserves the empty string for "no selection" internally,
    // so the clear option needs its own sentinel value -- translated back to
    // undefined on the way out. Without this, a select field could be set
    // but never cleared back to unset once a real option was chosen.
    return (
      <Select value={(value as string) || NONE_VALUE} onValueChange={(v) => onChange(v === NONE_VALUE ? undefined : v)}>
        <SelectTrigger className="h-7 w-full text-[0.82em]">
          <SelectValue placeholder="none" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NONE_VALUE}>{field.noneLabel ?? 'None'}</SelectItem>
          {options.map((opt) => (
            <SelectItem key={opt} value={opt}>
              {opt}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }

  if (field.type === 'icon') {
    return <IconPickerField value={(value as string) ?? ''} onChange={onChange} />
  }

  if (field.type === 'multiselect') {
    const options = field.dynamicOptions === 'links' ? linkOptions : field.dynamicOptions === 'parameters' ? parameterOptions : drilldownOptions
    const selected = Array.isArray(value) ? (value as string[]) : []

    if (field.orderable) {
      return <OrderedMultiselectField options={options} selected={selected} onChange={onChange} />
    }

    const toggle = (id: string) => onChange(selected.includes(id) ? selected.filter((v) => v !== id) : [...selected, id])
    return (
      <div className="flex max-h-28 flex-col gap-0.5 overflow-y-auto rounded-md border border-input p-1.5">
        {options.length === 0 && <span className="px-1 text-[0.85em] text-muted-foreground">None defined.</span>}
        {options.map((opt) => (
          <label key={opt.id} className="flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-[0.85em] hover:bg-muted">
            <Checkbox checked={selected.includes(opt.id)} onCheckedChange={() => toggle(opt.id)} />
            <span className="truncate">{opt.name}</span>
          </label>
        ))}
      </div>
    )
  }

  if (field.type === 'pagination') {
    // Tolerates the pre-dropdown boolean shape (true/false) still present in already-saved panels.
    const current = value === true ? '10' : value ? String(value) : 'none'
    return (
      <Select value={current} onValueChange={(v) => onChange(v === 'none' ? undefined : Number(v))}>
        <SelectTrigger className="h-7 w-full text-[0.82em]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="none">No Pagination</SelectItem>
          {(field.options ?? []).map((opt) => (
            <SelectItem key={opt} value={opt}>
              {opt}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    )
  }

  if (field.type === 'number') {
    return (
      <Input
        type="number"
        value={(value as number) ?? ''}
        onChange={(e) => onChange(e.target.value === '' ? undefined : Number(e.target.value))}
        className="h-7 text-[0.82em]"
      />
    )
  }

  if (field.type === 'multiline') {
    return <Textarea rows={3} value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} className="text-[0.82em]" />
  }

  if (field.type === 'csv') {
    return <CsvField value={(value as string[]) ?? []} onChange={onChange} />
  }

  if (field.type === 'json') {
    return <JsonControl value={value} onChange={onChange} />
  }

  return <Input value={(value as string) ?? ''} onChange={(e) => onChange(e.target.value)} className="h-7 text-[0.82em]" />
}

/**
 * type=icon (currently just tab.icon) -- a searchable grid over the curated
 * TAB_ICONS map (utils/tabIcons.ts), rather than a plain select: picking an
 * icon by name alone is slow, so each option renders the icon itself,
 * filterable by name via the search box.
 */
function IconPickerField({ value, onChange }: { value: string; onChange: (v: string | undefined) => void }) {
  const [open, setOpen] = useState(false)
  const Selected = value ? TAB_ICONS[value] : undefined

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="h-7 w-full justify-start gap-1.5 font-normal">
          {Selected ? <Selected className="size-3.5 shrink-0" /> : <span className="size-3.5 shrink-0" />}
          <span className={cn('truncate', !Selected && 'text-muted-foreground')}>{value || 'None'}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-0" align="start">
        <Command>
          <CommandInput placeholder="Search icons..." />
          <CommandList className="max-h-56">
            <CommandEmpty>No matches.</CommandEmpty>
            <CommandItem
              value="__none__ None"
              data-checked={!value}
              onSelect={() => {
                onChange(undefined)
                setOpen(false)
              }}
            >
              <span className="text-muted-foreground">None</span>
            </CommandItem>
            {/* cmdk renders a group's items in its own inner `[cmdk-group-items]`
                wrapper, one level below the `[cmdk-group]` div this
                className lands on -- grid-ing the group itself has no
                effect on how the items inside actually lay out, so the grid
                has to target that inner wrapper instead. */}
            <CommandGroup className="**:[[cmdk-group-items]]:grid **:[[cmdk-group-items]]:grid-cols-6 **:[[cmdk-group-items]]:gap-1">
              {Object.entries(TAB_ICONS).map(([name, Icon]) => (
                <CommandItem
                  key={name}
                  value={name}
                  data-checked={name === value}
                  onSelect={() => {
                    onChange(name)
                    setOpen(false)
                  }}
                  title={name}
                  className="flex h-8 w-8 items-center justify-center rounded-md p-0"
                >
                  <Icon className="size-4" />
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}

/**
 * type=multiselect + orderable=true (currently just PARAMETERS.parameterNames,
 * specs/parameters2.md #2) -- unlike the plain checkbox-list multiselect
 * rendering above, here the array's own order *is* the value a consumer
 * reads (ParametersControl.tsx renders them in this order), so selection
 * is a reorderable list (same up/down convention ComponentTree.tsx already
 * uses for panel-wide parameter reordering) instead of a checkbox grid.
 */
function OrderedMultiselectField({
  options,
  selected,
  onChange,
}: {
  options: { id: string; name: string }[]
  selected: string[]
  onChange: (next: string[]) => void
}) {
  const remaining = options.filter((o) => !selected.includes(o.id))
  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir
    if (target < 0 || target >= selected.length) return
    const next = [...selected]
    ;[next[index], next[target]] = [next[target], next[index]]
    onChange(next)
  }

  return (
    <div className="flex flex-col gap-1.5">
      {selected.length === 0 ? (
        <span className="text-[0.85em] text-muted-foreground">All parameters, in panel order</span>
      ) : (
        <div className="flex flex-col gap-0.5">
          {selected.map((id, i) => (
            <div key={id} className="flex items-center gap-1 rounded-md border border-input px-1.5 py-1 text-[0.82em]">
              <span className="min-w-0 flex-1 truncate">{options.find((o) => o.id === id)?.name ?? id}</span>
              <button
                type="button"
                disabled={i === 0}
                onClick={() => move(i, -1)}
                className="text-muted-foreground hover:text-foreground disabled:opacity-30"
                aria-label="Move up"
              >
                <ArrowUp className="size-3.5" />
              </button>
              <button
                type="button"
                disabled={i === selected.length - 1}
                onClick={() => move(i, 1)}
                className="text-muted-foreground hover:text-foreground disabled:opacity-30"
                aria-label="Move down"
              >
                <ArrowDown className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={() => onChange(selected.filter((n) => n !== id))}
                className="text-muted-foreground hover:text-destructive"
                aria-label="Remove"
              >
                <X className="size-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
      {remaining.length > 0 && (
        <Select value={undefined} onValueChange={(id) => onChange([...selected, id])}>
          <SelectTrigger className="h-7 w-full text-[0.82em]">
            <SelectValue placeholder="Add parameter..." />
          </SelectTrigger>
          <SelectContent>
            {remaining.map((opt) => (
              <SelectItem key={opt.id} value={opt.id}>
                {opt.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}

/**
 * type=csv's control -- a comma-separated text field backed by a string[]
 * value. Same local-text-until-blur shape as JsonControl just below, and for
 * the same reason: committing the parsed array on every keystroke would feed
 * the *displayed* text straight back from that array (via the `value` prop),
 * which immediately drops a just-typed trailing "," (and any space after it)
 * the instant it parses out an empty trailing segment -- snapping the field
 * back mid-type and making it practically impossible to type past the first
 * entry. Committing only on blur means typing never round-trips through the
 * parsed value at all.
 */
function CsvField({ value, onChange }: { value: string[]; onChange: (v: string[]) => void }) {
  const [text, setText] = useState(() => value.join(', '))

  useEffect(() => setText(value.join(', ')), [value])

  const commit = () =>
    onChange(
      text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    )

  return <Input value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} className="h-7 text-[0.82em]" />
}

function JsonControl({ value, onChange }: { value: unknown; onChange: (v: unknown) => void }) {
  const [text, setText] = useState(() => JSON.stringify(value ?? {}, null, 2))
  const [error, setError] = useState(false)

  useEffect(() => setText(JSON.stringify(value ?? {}, null, 2)), [value])

  return (
    <>
      <CodeEditor
        language="json"
        value={text}
        onChange={setText}
        onBlur={() => {
          try {
            onChange(JSON.parse(text))
            setError(false)
          } catch {
            setError(true)
          }
        }}
        minHeight="3.5rem"
        className="text-[0.82em]"
      />
      {error && <span className="text-[0.85em] text-destructive">Invalid JSON -- not saved</span>}
    </>
  )
}
