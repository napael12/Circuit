// (?<!:) excludes a Postgres-style `::cast` (the second colon would
// otherwise read as a bind var named after the cast type, e.g. "boolean" in
// `::boolean`). Capturing [A-Za-z_]\w* rather than \w+ excludes a
// leading-digit run like the "8080" in a URL's "host:8080" -- not a valid
// bind-var identifier anyway. Neither guards a colon inside a quoted SQL
// string, so `'{"active":false}'` (JSON embedded in a SQL literal) still
// matches syntactically -- filtered below instead, since "true"/"false"/
// "null" are JSON/SQL scalar literals, never bind-var names a query would
// actually reference.
const BIND_RE = /(?<!:):([A-Za-z_]\w*)\b/g
const RESERVED_LITERALS = new Set(['true', 'false', 'null'])
const TEMPLATE_RE = /\$\{(\w+)\}/g

/** Discovers :paramname bind-variable names referenced in SQL text. */
export function discoverSqlParams(sql: string | undefined): string[] {
  if (!sql) return []
  return Array.from(
    new Set(
      Array.from(sql.matchAll(BIND_RE), (m) => m[1]).filter((name) => !RESERVED_LITERALS.has(name.toLowerCase())),
    ),
  )
}

/** Discovers ${paramname} template-variable names referenced in SQL or REST url/path/body text. */
export function discoverTemplateVars(text: string | undefined): string[] {
  if (!text) return []
  return Array.from(new Set(Array.from(text.matchAll(TEMPLATE_RE), (m) => m[1])))
}

/** Union of :paramname and ${paramname} variable names found across any number of text sources. */
export function discoverAllParams(...texts: (string | undefined)[]): string[] {
  const names = new Set<string>()
  for (const text of texts) {
    discoverSqlParams(text).forEach((n) => names.add(n))
    discoverTemplateVars(text).forEach((n) => names.add(n))
  }
  return Array.from(names)
}
