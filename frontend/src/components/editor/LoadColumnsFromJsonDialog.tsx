import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { CodeEditor } from '@/components/ui/code-editor'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'

interface Props {
  onSubmit: (rows: unknown[]) => void
  onClose: () => void
  /** "columns" (default) or "cards" (specs/kpi.md's "Generate Cards") -- wording only, same buildColumnsFromSample mechanism either way. */
  itemLabel?: string
}

/**
 * "Load Columns from JSON" -- infers columns the same way as Load Columns
 * from Datastore (buildColumnsFromSample), but from a pasted example record
 * instead of a live datastore's sample rows. Useful for a datastore that
 * isn't wired up yet, or columns that don't exactly match what the
 * datastore currently returns.
 */
export function LoadColumnsFromJsonDialog({ onSubmit, onClose, itemLabel = 'columns' }: Props) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = () => {
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch (err) {
      setError(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    const rows = Array.isArray(parsed) ? parsed : [parsed]
    if (rows.length === 0 || !rows.every((r) => r && typeof r === 'object' && !Array.isArray(r))) {
      setError('Expected a single JSON object, or an array of objects.')
      return
    }
    onSubmit(rows)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[80vh] flex-col sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Load {itemLabel} from JSON</DialogTitle>
        </DialogHeader>
        <p className="text-[0.85em] text-muted-foreground">
          Paste one example record (or an array of a few) -- {itemLabel} are inferred the same way as loading from a
          datastore's sample rows.
        </p>
        <CodeEditor
          language="json"
          value={text}
          onChange={(v) => {
            setText(v)
            setError(null)
          }}
          placeholder={'{\n  "field": "value"\n}'}
          height="100%"
          className="min-h-[40vh] flex-1 overflow-auto text-xs"
        />
        {error && <p className="text-xs text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button size="sm" onClick={handleSubmit}>
            Load
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
