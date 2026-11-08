import { useMemo } from 'react'
import CodeMirror, { EditorView } from '@uiw/react-codemirror'
import { json } from '@codemirror/lang-json'
import { sql } from '@codemirror/lang-sql'
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'

import { cn } from '@/lib/utils'

/** Tag -> color mapping, pointed at index.css's --syntax-* tokens (next to
 * --syntax-keyword's own comment) so highlighting follows the app's .dark
 * class toggle the same way every other color in the app does, with no
 * separate light/dark theme pair to maintain here. */
const highlightStyle = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.operatorKeyword, t.bool, t.null], color: 'var(--syntax-keyword)' },
  { tag: [t.propertyName], color: 'var(--syntax-property)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syntax-string)' },
  { tag: [t.number], color: 'var(--syntax-number)' },
  { tag: [t.comment, t.lineComment, t.blockComment], color: 'var(--syntax-comment)', fontStyle: 'italic' },
  { tag: [t.punctuation, t.bracket, t.separator], color: 'var(--muted-foreground)' },
])

/** Base chrome -- deliberately minimal so the editor reads as a drop-in
 * Textarea replacement rather than a full IDE (no custom focus ring here;
 * the outer wrapper's own focus-within classes handle that, matching
 * Textarea's focus-visible treatment). */
const baseTheme = EditorView.theme({
  '&': {
    color: 'var(--foreground)',
    backgroundColor: 'transparent',
    fontSize: 'inherit',
  },
  '.cm-content': {
    fontFamily: 'var(--font-mono)',
    padding: '8px 10px',
    caretColor: 'var(--foreground)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-mono)',
  },
  // CodeMirror draws its own cursor bar (`.cm-cursor`, inside
  // `.cm-cursorLayer`) instead of relying on the native caret -- the
  // `caretColor` above never actually shows. It defaults to a hardcoded
  // `border-left: 1.2px solid black`, with CodeMirror's own override for
  // that only wired to ITS `&dark` theme variant, which this app doesn't
  // use (`theme="none"` above, our own .dark class drives everything
  // instead) -- so against this app's near-black dark background, the
  // cursor was a black line on black, invisible. Pointed at the same
  // --foreground token as caretColor, which already flips with .dark.
  '.cm-cursor, .cm-dropCursor': {
    borderLeftColor: 'var(--foreground)',
  },
  '.cm-gutters': {
    backgroundColor: 'transparent',
    color: 'var(--muted-foreground)',
    border: 'none',
  },
  '&.cm-focused': {
    outline: 'none',
  },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'color-mix(in srgb, var(--accent) 25%, transparent)',
  },
  '.cm-placeholder': {
    color: 'var(--muted-foreground)',
  },
})

export type CodeEditorLanguage = 'json' | 'sql'

export interface CodeEditorProps {
  value: string
  onChange?: (value: string) => void
  /** Bubbles from any focusable node inside the editor, same as a plain <div onBlur> -- React's onBlur is focusout-based, not the native non-bubbling blur, so this fires correctly for callers that commit/parse on blur (e.g. PropertyPanel's JsonControl). */
  onBlur?: () => void
  language: CodeEditorLanguage
  readOnly?: boolean
  minHeight?: string
  /** For a dialog that should fill/scroll within a flex layout rather than grow to content -- pass "100%" alongside a `flex-1` className, mirroring a Textarea's flex-1 + resize-none. Left unset, the editor sizes to its content down to `minHeight` (the common case). */
  height?: string
  /** Caps content-driven growth and switches to an internal scrollbar past that point -- mirrors a `<pre>`'s own `max-h-[...] overflow-auto`, for a bounded preview block that isn't inside a sized flex parent. */
  maxHeight?: string
  placeholder?: string
  className?: string
}

/**
 * Drop-in replacement for a plain `<Textarea>` wherever JSON or SQL text is
 * edited or displayed (specs/syntax-highlighting, evaluated and approved
 * 2026-10-24). `value`/`onChange` mirror a Textarea's string-in/string-out
 * contract, so callers keep their existing JSON.parse/stringify or
 * param-scanning logic unchanged -- only the rendering primitive changes.
 * Pass `readOnly` for display-only surfaces (e.g. a result preview) --
 * selection/copy still work, editing doesn't, same component either way.
 */
export function CodeEditor({ value, onChange, onBlur, language, readOnly, minHeight = '4rem', height, maxHeight, placeholder, className }: CodeEditorProps) {
  const extensions = useMemo(() => [language === 'json' ? json() : sql(), syntaxHighlighting(highlightStyle), baseTheme], [language])

  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      onBlur={onBlur}
      extensions={extensions}
      theme="none"
      readOnly={readOnly}
      placeholder={placeholder}
      minHeight={minHeight}
      height={height}
      maxHeight={maxHeight}
      basicSetup={{
        lineNumbers: false,
        foldGutter: false,
        highlightActiveLine: false,
        highlightActiveLineGutter: false,
        bracketMatching: true,
        closeBrackets: true,
        history: true,
        autocompletion: false,
      }}
      className={cn(
        'w-full rounded-lg border border-input bg-transparent text-base transition-colors outline-none focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 md:text-sm dark:bg-input/30',
        readOnly && 'bg-muted/40',
        className,
      )}
    />
  )
}
