import { useMemo, useState } from 'react'
import { ChevronRight, Cloud, Database, KeyRound, Network, Snowflake } from 'lucide-react'

import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { CodeEditor } from '@/components/ui/code-editor'
import { Separator } from '@/components/ui/separator'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Textarea } from '@/components/ui/textarea'
import { Field } from '@/components/Field'
import { cn } from '@/lib/utils'

import { api } from '../../api/client'
import type { ConnectionTestResult, DataConnection, Role } from '../../api/types'
import { RoleMultiSelect } from './RoleMultiSelect'

type ConnType = DataConnection['type']

interface Props {
  /** null = creating a new connection. */
  initial: DataConnection | null
  roles: Role[]
  onClose: () => void
  onSaved: () => void
}

const TYPE_OPTIONS: { value: ConnType; label: string }[] = [
  { value: 'sql', label: 'SQL database' },
  { value: 'snowflake', label: 'Snowflake' },
  { value: 's3', label: 'S3 bucket' },
  { value: 'http', label: 'HTTP' },
]

export const CONNECTION_TYPE_ICONS: Record<ConnType, typeof Database> = {
  sql: Database,
  snowflake: Snowflake,
  s3: Cloud,
  http: KeyRound,
}

/** Falls back to a generic icon for a `type` outside the current choices --
 * e.g. legacy data from before a type was renamed/removed (see
 * connections/migrations/0010_fix_legacy_sample_connection_types.py). Without
 * this, indexing CONNECTION_TYPE_ICONS directly with such a value returns
 * undefined, and rendering `<undefined />` crashes the whole page (React
 * error #130) rather than just that one row. */
export function connectionTypeIcon(type: string): typeof Database {
  return CONNECTION_TYPE_ICONS[type as ConnType] ?? Database
}

const AUTH_TYPE_OPTIONS: { value: string; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'basic', label: 'Basic (username, password)' },
  { value: 'api_key', label: 'API Key' },
  { value: 'bearer', label: 'Bearer Token' },
  { value: 'oauth', label: 'OAuth 2.0 (Client Credentials)' },
  { value: 'digest', label: 'Digest Auth' },
]

const SQL_DRIVER_PRESETS = [
  { value: 'postgresql+psycopg2', label: 'PostgreSQL (psycopg2)' },
  { value: 'mysql+pymysql', label: 'MySQL (pymysql)' },
  { value: 'mssql+pyodbc', label: 'MS SQL Server (pyodbc)' },
  { value: 'sqlite', label: 'SQLite' },
]
const CUSTOM_DRIVER = '__custom__'

/** "key=value" lines <-> object, used for the SQL "extra parameters" box. */
function parseKeyValueLines(text: string): Record<string, string> {
  const result: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const idx = trimmed.indexOf('=')
    if (idx === -1) continue
    const key = trimmed.slice(0, idx).trim()
    if (key) result[key] = trimmed.slice(idx + 1).trim()
  }
  return result
}

function toKeyValueLines(obj: Record<string, unknown> | undefined): string {
  return Object.entries(obj ?? {})
    .map(([k, v]) => `${k}=${String(v)}`)
    .join('\n')
}

// Mirrors backend connections.serializers._TEMPLATE_VAR_RE: a ${name}/
// ${env.name}/${s3.bucket} reference isn't itself a secret (the real value
// lives in Settings or the OS environment, never in this field), so a
// secret-shaped input below renders it as plain text instead of masking it
// -- same reasoning the serializer already uses to not redact it on read.
const TEMPLATE_VAR_RE = /\$\{[\w.]+\}/
const isTemplateValue = (value: string) => TEMPLATE_VAR_RE.test(value)
/** type="password" unless the current value is a ${...} reference, which is safe (and more useful) to show in cleartext. */
const secretInputType = (value: string) => (isTemplateValue(value) ? 'text' : 'password')

const inputCls = 'h-8 text-[0.85em]'
const selectTriggerCls = 'h-8 w-full text-[0.85em]'

/**
 * Bespoke connection editor -- one visual layout per connections.models.
 * DataConnection type (specs/ui_connections/*.png: a driver combo + Host/Port
 * vs SQLAlchemy URL toggle for SQL, a plain field stack for S3), replacing
 * the old generic CrudTable+RecordDialog form. specs/datastore-streamline.md
 * removed REST endpoint and File system as connection types. See
 * backend/connections/backends.py for what each remaining type actually does
 * with these fields.
 */
export function ConnectionDialog({ initial, roles, onClose, onSaved }: Props) {
  const isEdit = initial !== null

  const [id, setId] = useState(initial?.id ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [type, setType] = useState<ConnType>(initial?.type ?? 'sql')
  const TypeIcon = connectionTypeIcon(type)

  // --- SQL ---
  const [dialect, setDialect] = useState(initial?.dialect ?? 'postgresql+psycopg2')
  const [sqlMode, setSqlMode] = useState<'host' | 'url'>(initial?.url ? 'url' : 'host')
  const [host, setHost] = useState(initial?.host ?? '')
  const [port, setPort] = useState(initial?.port != null ? String(initial.port) : '')
  const [database, setDatabase] = useState(initial?.database ?? '')
  const [sqlUrl, setSqlUrl] = useState(initial?.type === 'sql' ? (initial?.url ?? '') : '')
  const [optionsText, setOptionsText] = useState(toKeyValueLines(initial?.options))
  const [testQuery, setTestQuery] = useState((initial?.config?.test_query as string | undefined) ?? '')

  // --- shared SQL credentials ---
  const [username, setUsername] = useState(initial?.username ?? '')
  // password (and every other secret-shaped field below) is normally absent/
  // blanked by the API (write-only / redacted -- see DataConnectionSerializer),
  // *except* when the saved value is a ${...} reference (a Setting or
  // ${env.NAME}) rather than a literal secret -- that isn't sensitive on its
  // own (the real value never left Settings/the OS environment), so the
  // backend echoes it back and this pre-fills it instead of showing blank.
  const [password, setPassword] = useState(initial?.password ?? '')

  // --- S3 ---
  // access_key isn't secret-shaped (see SECRET_CONFIG_KEYS in the serializer), so
  // unlike secret_key it comes back from the API and can be pre-filled directly.
  const [accessKey, setAccessKey] = useState((initial?.config?.access_key as string | undefined) ?? '')
  const [secretKey, setSecretKey] = useState((initial?.config?.secret_key as string | undefined) ?? '')
  const [region, setRegion] = useState((initial?.config?.region as string | undefined) ?? '')
  const [bucket, setBucket] = useState((initial?.config?.bucket as string | undefined) ?? '')

  // --- HTTP (specs/http-connection.md) ---
  const [authUrl, setAuthUrl] = useState(initial?.type === 'http' ? (initial?.url ?? '') : '')
  const [authType, setAuthType] = useState((initial?.config?.auth_type as string | undefined) ?? 'none')
  const [apiKeyName, setApiKeyName] = useState((initial?.config?.api_key_name as string | undefined) ?? 'X-API-Key')
  const [apiKeyValue, setApiKeyValue] = useState((initial?.config?.api_key_value as string | undefined) ?? '')
  const [apiKeyLocation, setApiKeyLocation] = useState((initial?.config?.api_key_location as string | undefined) ?? 'header')
  const [token, setToken] = useState((initial?.config?.token as string | undefined) ?? '')
  const [oauthClientId, setOauthClientId] = useState((initial?.config?.oauth_client_id as string | undefined) ?? '')
  const [oauthClientSecret, setOauthClientSecret] = useState((initial?.config?.oauth_client_secret as string | undefined) ?? '')
  const [oauthScope, setOauthScope] = useState((initial?.config?.oauth_scope as string | undefined) ?? '')
  const [oauthClientAuth, setOauthClientAuth] = useState((initial?.config?.oauth_client_auth as string | undefined) ?? 'body')
  const [oauthBodyMode, setOauthBodyMode] = useState((initial?.config?.oauth_body_mode as 'form' | 'json' | undefined) ?? 'form')
  const [oauthRawBody, setOauthRawBody] = useState((initial?.config?.oauth_raw_body as string | undefined) ?? '')
  const [oauthExtraParamsText, setOauthExtraParamsText] = useState(
    initial?.type === 'http' ? toKeyValueLines(initial?.config?.oauth_extra_params as Record<string, unknown> | undefined) : '',
  )
  const [digestAlgorithm, setDigestAlgorithm] = useState((initial?.config?.digest_algorithm as string | undefined) ?? 'MD5')
  const [httpHeadersText, setHttpHeadersText] = useState(
    initial?.type === 'http' ? toKeyValueLines(initial?.config?.headers as Record<string, unknown> | undefined) : '',
  )

  // --- Snowflake (specs/connection.md) ---
  // One tab of named fields and one tab of raw JSON, both editing this exact
  // same object -- unlike every other type's `config`, nothing here is
  // Breadboard-only structure (auth_type, headers, ...), it's (almost)
  // literally snowflake-connector-python's own connect() kwargs, so letting
  // the user drop into JSON and add a key the named fields don't cover (e.g.
  // authenticator, client_session_keep_alive) is as legitimate as using the
  // named fields themselves -- there's no "which one wins" to resolve.
  const initialSnowflakeConfig = initial?.type === 'snowflake' ? (initial?.config ?? {}) : {}
  const [snowflakeTab, setSnowflakeTab] = useState<'fields' | 'json'>('fields')
  const [snowflakeConfig, setSnowflakeConfig] = useState<Record<string, unknown>>(initialSnowflakeConfig)
  const [snowflakeConfigText, setSnowflakeConfigText] = useState(() => JSON.stringify(initialSnowflakeConfig, null, 2))
  const [snowflakeConfigError, setSnowflakeConfigError] = useState<string | null>(null)

  /** A Configuration-tab field changed -- updates the canonical object and regenerates the JSON tab's text so the two stay in sync when switching tabs. */
  const setSnowflakeField = (key: string, value: string) => {
    setSnowflakeConfig((c) => {
      const next = { ...c, [key]: value }
      setSnowflakeConfigText(JSON.stringify(next, null, 2))
      return next
    })
  }

  /** The JSON tab's text changed -- parsed eagerly so the Configuration tab reflects it immediately too; an invalid/non-object edit is flagged but the last-valid config is kept (never silently dropped) until it's fixed. */
  const setSnowflakeConfigFromText = (text: string) => {
    setSnowflakeConfigText(text)
    try {
      const parsed: unknown = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        setSnowflakeConfigError('Must be a JSON object.')
        return
      }
      setSnowflakeConfig(parsed as Record<string, unknown>)
      setSnowflakeConfigError(null)
    } catch (err) {
      setSnowflakeConfigError(`Invalid JSON: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // --- common advanced ---
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [maxRows, setMaxRows] = useState(initial?.max_rows != null ? String(initial.max_rows) : '')
  const [timeoutSeconds, setTimeoutSeconds] = useState(String(initial?.timeout_seconds ?? 30))
  const [allowedRoles, setAllowedRoles] = useState<number[]>(initial?.allowed_roles ?? [])

  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null)

  const needsCreds = type === 'sql' || (type === 'http' && (authType === 'basic' || authType === 'digest'))

  const driverSelectValue = useMemo(
    () => (SQL_DRIVER_PRESETS.some((p) => p.value === dialect) ? dialect : CUSTOM_DRIVER),
    [dialect],
  )

  function buildPayload(): Record<string, unknown> {
    const config: Record<string, unknown> = {}
    if (type === 'sql') {
      if (testQuery.trim()) config.test_query = testQuery.trim()
    } else if (type === 'snowflake') {
      Object.assign(config, snowflakeConfig)
      if (testQuery.trim()) config.test_query = testQuery.trim()
    } else if (type === 's3') {
      config.access_key = accessKey
      config.secret_key = secretKey
      config.region = region
      config.bucket = bucket
    } else if (type === 'http') {
      config.auth_type = authType
      if (authType === 'api_key') {
        config.api_key_name = apiKeyName
        config.api_key_value = apiKeyValue
        config.api_key_location = apiKeyLocation
      } else if (authType === 'bearer') {
        config.token = token
      } else if (authType === 'oauth') {
        config.oauth_client_id = oauthClientId
        config.oauth_client_secret = oauthClientSecret
        config.oauth_client_auth = oauthClientAuth
        config.oauth_body_mode = oauthBodyMode
        if (oauthBodyMode === 'json') {
          config.oauth_raw_body = oauthRawBody
        } else {
          if (oauthScope.trim()) config.oauth_scope = oauthScope.trim()
          config.oauth_extra_params = parseKeyValueLines(oauthExtraParamsText)
        }
      } else if (authType === 'digest') {
        config.digest_algorithm = digestAlgorithm
      }
      config.headers = parseKeyValueLines(httpHeadersText)
    }

    return {
      id,
      description,
      type,
      dialect: type === 'sql' ? dialect : '',
      host: type === 'sql' && sqlMode === 'host' ? host : '',
      port: type === 'sql' && sqlMode === 'host' && port !== '' ? Number(port) : null,
      database: type === 'sql' && sqlMode === 'host' ? database : '',
      options: type === 'sql' ? parseKeyValueLines(optionsText) : {},
      url: type === 'sql' && sqlMode === 'url' ? sqlUrl : type === 'http' ? authUrl : '',
      username: needsCreds ? username : '',
      password: needsCreds ? password : '',
      config,
      max_rows: maxRows === '' ? null : Number(maxRows),
      timeout_seconds: timeoutSeconds === '' ? 30 : Number(timeoutSeconds),
      allowed_roles: allowedRoles,
    }
  }

  const handleTest = async () => {
    setTesting(true)
    setTestResult(null)
    try {
      setTestResult(await api.post<ConnectionTestResult>('/connections/test-config/', buildPayload()))
    } catch (err) {
      setTestResult({ ok: false, message: String(err) })
    } finally {
      setTesting(false)
    }
  }

  const handleSave = async () => {
    setSaving(true)
    setError(null)
    try {
      if (isEdit) {
        await api.patch(`/connections/${id}/`, buildPayload())
      } else {
        await api.post('/connections/', buildPayload())
      }
      onSaved()
    } catch (err) {
      setError(String(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className={cn(
          'flex h-[760px] max-h-[calc(100vh-4rem)] w-[760px] max-w-[calc(100vw-2rem)]',
          'min-h-[480px] flex-col overflow-hidden sm:max-w-[calc(100vw-2rem)]',
        )}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 pr-6">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <TypeIcon className="size-4" />
            </span>
            <span className="flex-1 truncate">{isEdit ? id : 'New Connection'}</span>
            {isEdit ? (
              <Badge variant="secondary" className="shrink-0 font-normal">
                {TYPE_OPTIONS.find((opt) => opt.value === type)?.label}
              </Badge>
            ) : (
              <Select value={type} onValueChange={(v) => setType(v as ConnType)}>
                <SelectTrigger className="h-7 w-[170px] shrink-0 text-[0.8em]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TYPE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </DialogTitle>
        </DialogHeader>

        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto py-1 pr-1">
          {error && (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          {testResult && (
            <Alert variant={testResult.ok ? 'default' : 'destructive'}>
              <AlertDescription>{testResult.message}</AlertDescription>
            </Alert>
          )}

          <div className="grid grid-cols-2 gap-3">
            <Field label="Name" helperText="Letters, numbers, hyphens/underscores">
              <Input value={id} disabled={isEdit} onChange={(e) => setId(e.target.value)} className={inputCls} />
            </Field>
            <Field label="Description">
              <Input value={description} onChange={(e) => setDescription(e.target.value)} className={inputCls} />
            </Field>
          </div>

          <RoleMultiSelect roles={roles} value={allowedRoles} onChange={setAllowedRoles} collapsible />

          <Separator />

          {type === 'sql' && (
            <>
              <Field label="Driver">
                <Select
                  value={driverSelectValue}
                  onValueChange={(v) => setDialect(v === CUSTOM_DRIVER ? '' : v)}
                >
                  <SelectTrigger className={selectTriggerCls}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SQL_DRIVER_PRESETS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                    <SelectItem value={CUSTOM_DRIVER}>Custom / other...</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              {driverSelectValue === CUSTOM_DRIVER && (
                <Field label="SQLAlchemy dialect" helperText="e.g. oracle+cx_oracle">
                  <Input value={dialect} onChange={(e) => setDialect(e.target.value)} className={cn(inputCls, 'font-mono')} />
                </Field>
              )}

              <Tabs value={sqlMode} onValueChange={(v) => setSqlMode(v as 'host' | 'url')}>
                <TabsList className="w-full">
                  <TabsTrigger value="host" className="flex-1">
                    Host / Port
                  </TabsTrigger>
                  <TabsTrigger value="url" className="flex-1">
                    SQLAlchemy URL
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              {sqlMode === 'host' ? (
                <>
                  <div className="grid grid-cols-[1fr_120px] gap-3">
                    <Field label="Host">
                      <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="localhost" className={inputCls} />
                    </Field>
                    <Field label="Port">
                      <Input
                        type="number"
                        value={port}
                        onChange={(e) => setPort(e.target.value)}
                        placeholder="5432"
                        className={inputCls}
                      />
                    </Field>
                  </div>
                  <Field label="Database name">
                    <Input value={database} onChange={(e) => setDatabase(e.target.value)} placeholder="my_database" className={inputCls} />
                  </Field>
                </>
              ) : (
                <Field label="Connection URL" helperText="e.g. postgresql+psycopg2://user:pass@host:5432/mydb">
                  <Input
                    value={sqlUrl}
                    onChange={(e) => setSqlUrl(e.target.value)}
                    placeholder="postgresql://user:pass@localhost:5432/mydb"
                    className={cn(inputCls, 'font-mono')}
                  />
                </Field>
              )}

              <Field label="Extra parameters" helperText="key=value, one per line -- SQLAlchemy URL query params">
                <Textarea
                  rows={2}
                  value={optionsText}
                  onChange={(e) => setOptionsText(e.target.value)}
                  placeholder={'pool_size=5\necho=true'}
                  className="font-mono text-[0.85em]"
                />
              </Field>

              <Separator />
              <div className="grid grid-cols-2 gap-3">
                <Field label="Username">
                  <Input value={username} onChange={(e) => setUsername(e.target.value)} placeholder="admin" className={inputCls} />
                </Field>
                <Field label="Password" helperText={isEdit ? 'Leave blank to keep the saved password' : undefined}>
                  <Input
                    type={secretInputType(password)}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className={inputCls}
                  />
                </Field>
              </div>
            </>
          )}

          {type === 'snowflake' && (
            <>
              <Tabs value={snowflakeTab} onValueChange={(v) => setSnowflakeTab(v as 'fields' | 'json')}>
                <TabsList className="w-full">
                  <TabsTrigger value="fields" className="flex-1">
                    Configuration
                  </TabsTrigger>
                  <TabsTrigger value="json" className="flex-1">
                    Connection settings
                  </TabsTrigger>
                </TabsList>
              </Tabs>

              {snowflakeTab === 'fields' ? (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Account" helperText="e.g. myorg-xy12345">
                      <Input
                        value={String(snowflakeConfig.account ?? '')}
                        onChange={(e) => setSnowflakeField('account', e.target.value)}
                        className={cn(inputCls, 'font-mono')}
                      />
                    </Field>
                    <Field label="Role" helperText="Optional">
                      <Input
                        value={String(snowflakeConfig.role ?? '')}
                        onChange={(e) => setSnowflakeField('role', e.target.value)}
                        className={inputCls}
                      />
                    </Field>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="User">
                      <Input
                        value={String(snowflakeConfig.user ?? '')}
                        onChange={(e) => setSnowflakeField('user', e.target.value)}
                        className={inputCls}
                      />
                    </Field>
                    <Field label="Password" helperText={isEdit ? 'Leave blank to keep the saved password' : undefined}>
                      <Input
                        type={secretInputType(String(snowflakeConfig.password ?? ''))}
                        value={String(snowflakeConfig.password ?? '')}
                        onChange={(e) => setSnowflakeField('password', e.target.value)}
                        className={inputCls}
                      />
                    </Field>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <Field label="Warehouse">
                      <Input
                        value={String(snowflakeConfig.warehouse ?? '')}
                        onChange={(e) => setSnowflakeField('warehouse', e.target.value)}
                        className={inputCls}
                      />
                    </Field>
                    <Field label="Database">
                      <Input
                        value={String(snowflakeConfig.database ?? '')}
                        onChange={(e) => setSnowflakeField('database', e.target.value)}
                        className={inputCls}
                      />
                    </Field>
                    <Field label="Schema">
                      <Input
                        value={String(snowflakeConfig.schema ?? '')}
                        onChange={(e) => setSnowflakeField('schema', e.target.value)}
                        className={inputCls}
                      />
                    </Field>
                  </div>
                </>
              ) : (
                <Field
                  label="Connection settings (JSON)"
                  helperText={
                    (isEdit ? 'Leave "password" blank to keep the saved value. ' : '') +
                    "Passed to snowflake-connector-python's connect() -- account/user/password/warehouse/database/schema/role, plus any other supported parameter (e.g. authenticator, client_session_keep_alive)."
                  }
                >
                  <CodeEditor
                    language="json"
                    value={snowflakeConfigText}
                    onChange={setSnowflakeConfigFromText}
                    minHeight="12rem"
                    className="text-[0.85em]"
                  />
                </Field>
              )}
              {snowflakeConfigError && <p className="text-xs text-destructive">{snowflakeConfigError}</p>}
            </>
          )}

          {type === 's3' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Access key">
                  <Input value={accessKey} onChange={(e) => setAccessKey(e.target.value)} className={cn(inputCls, 'font-mono')} />
                </Field>
                <Field label="Secret key" helperText={isEdit ? 'Leave blank to keep the saved value' : undefined}>
                  <Input type={secretInputType(secretKey)} value={secretKey} onChange={(e) => setSecretKey(e.target.value)} className={inputCls} />
                </Field>
              </div>
              <p className="text-[0.78em] text-muted-foreground">
                Leave Access key and Secret key blank for anonymous access to a public bucket.
              </p>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Region">
                  <Input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="us-east-1" className={inputCls} />
                </Field>
                <Field label="Bucket" helperText="Optional -- used by Test connection">
                  <Input value={bucket} onChange={(e) => setBucket(e.target.value)} className={inputCls} />
                </Field>
              </div>
            </>
          )}

          {type === 'http' && (
            <>
              <Field
                label={authType === 'oauth' ? 'Token URL' : 'Authorization URL'}
                helperText={
                  authType === 'oauth'
                    ? 'Required -- the OAuth token endpoint (Client Credentials grant)'
                    : 'Optional -- required for Digest Auth, otherwise only used by Test connection'
                }
              >
                <Input
                  value={authUrl}
                  onChange={(e) => setAuthUrl(e.target.value)}
                  placeholder="https://httpbin.org/basic-auth/user/passwd"
                  className={cn(inputCls, 'font-mono')}
                />
              </Field>

              <Field label="Authorization type">
                <Select value={authType} onValueChange={setAuthType}>
                  <SelectTrigger className={selectTriggerCls}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {AUTH_TYPE_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              {(authType === 'basic' || authType === 'digest') && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Username">
                    <Input value={username} onChange={(e) => setUsername(e.target.value)} className={inputCls} />
                  </Field>
                  <Field label="Password" helperText={isEdit ? 'Leave blank to keep the saved password' : undefined}>
                    <Input type={secretInputType(password)} value={password} onChange={(e) => setPassword(e.target.value)} className={inputCls} />
                  </Field>
                </div>
              )}

              {authType === 'digest' && (
                <Field label="Algorithm" helperText="Informational -- the actual algorithm is negotiated with the server's own challenge">
                  <Select value={digestAlgorithm} onValueChange={setDigestAlgorithm}>
                    <SelectTrigger className={selectTriggerCls}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="MD5">MD5</SelectItem>
                      <SelectItem value="SHA-256">SHA-256</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              )}

              {authType === 'api_key' && (
                <div className="grid grid-cols-[1fr_1fr_130px] gap-3">
                  <Field label="Header/param name">
                    <Input value={apiKeyName} onChange={(e) => setApiKeyName(e.target.value)} className={cn(inputCls, 'font-mono')} />
                  </Field>
                  <Field label="Value" helperText={isEdit ? 'Leave blank to keep the saved value' : undefined}>
                    <Input type={secretInputType(apiKeyValue)} value={apiKeyValue} onChange={(e) => setApiKeyValue(e.target.value)} className={inputCls} />
                  </Field>
                  <Field label="Send in">
                    <Select value={apiKeyLocation} onValueChange={setApiKeyLocation}>
                      <SelectTrigger className={selectTriggerCls}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="header">Header</SelectItem>
                        <SelectItem value="query">Query param</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
              )}

              {authType === 'bearer' && (
                <Field label="Token" helperText={isEdit ? 'Leave blank to keep the saved value' : undefined}>
                  <Input type={secretInputType(token)} value={token} onChange={(e) => setToken(e.target.value)} className={cn(inputCls, 'font-mono')} />
                </Field>
              )}

              {authType === 'oauth' && (
                <>
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Client ID">
                      <Input value={oauthClientId} onChange={(e) => setOauthClientId(e.target.value)} className={cn(inputCls, 'font-mono')} />
                    </Field>
                    <Field label="Client secret" helperText={isEdit ? 'Leave blank to keep the saved value' : undefined}>
                      <Input
                        type={secretInputType(oauthClientSecret)}
                        value={oauthClientSecret}
                        onChange={(e) => setOauthClientSecret(e.target.value)}
                        className={inputCls}
                      />
                    </Field>
                  </div>

                  <Field label="Send client credentials as">
                    <Select value={oauthClientAuth} onValueChange={setOauthClientAuth}>
                      <SelectTrigger className={selectTriggerCls}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="body">Request body (client_id / client_secret)</SelectItem>
                        <SelectItem value="basic">HTTP Basic Auth header</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>

                  <Tabs value={oauthBodyMode} onValueChange={(v) => setOauthBodyMode(v as 'form' | 'json')}>
                    <TabsList className="w-full">
                      <TabsTrigger value="form" className="flex-1">
                        Structured request
                      </TabsTrigger>
                      <TabsTrigger value="json" className="flex-1">
                        Raw JSON
                      </TabsTrigger>
                    </TabsList>
                  </Tabs>

                  {oauthBodyMode === 'form' ? (
                    <>
                      <Field label="Scope" helperText="Optional">
                        <Input value={oauthScope} onChange={(e) => setOauthScope(e.target.value)} className={inputCls} />
                      </Field>
                      <Field label="Extra request params" helperText="key=value, one per line -- merged into the token request body">
                        <Textarea
                          rows={2}
                          value={oauthExtraParamsText}
                          onChange={(e) => setOauthExtraParamsText(e.target.value)}
                          placeholder={'audience=https://api.example.com'}
                          className="font-mono text-[0.85em]"
                        />
                      </Field>
                    </>
                  ) : (
                    <Field
                      label="Raw request body (JSON)"
                      helperText={
                        (isEdit ? 'Leave blank to keep the saved value. ' : '') +
                        'Posted verbatim as the token request body. May reference ${VARIABLE} (Settings). Client ID/Secret above are only used if "Send client credentials as" is HTTP Basic'
                      }
                    >
                      <CodeEditor
                        language="json"
                        value={oauthRawBody}
                        onChange={setOauthRawBody}
                        placeholder={'{\n  "grant_type": "client_credentials",\n  "client_id": "...",\n  "client_secret": "...",\n  "audience": "https://api.example.com"\n}'}
                        minHeight="6rem"
                        className="text-[0.85em]"
                      />
                    </Field>
                  )}
                </>
              )}

              <Field label="Additional headers" helperText="key=value, one per line">
                <Textarea
                  rows={2}
                  value={httpHeadersText}
                  onChange={(e) => setHttpHeadersText(e.target.value)}
                  placeholder={'X-Custom-Header=value'}
                  className="font-mono text-[0.85em]"
                />
              </Field>
            </>
          )}

          <Separator />

          <button
            type="button"
            onClick={() => setAdvancedOpen((v) => !v)}
            className="flex items-center gap-1 self-start text-[0.8em] text-muted-foreground hover:text-foreground"
          >
            <ChevronRight className={cn('size-3.5 transition-transform', advancedOpen && 'rotate-90')} />
            Advanced connection options
          </button>
          {advancedOpen && (
            <div className="grid grid-cols-2 gap-3 rounded-lg border border-border bg-muted/30 p-3">
              <Field label="Max rows" helperText="Blank = unlimited">
                <Input type="number" value={maxRows} onChange={(e) => setMaxRows(e.target.value)} className={inputCls} />
              </Field>
              <Field label="Timeout (seconds)">
                <Input
                  type="number"
                  value={timeoutSeconds}
                  onChange={(e) => setTimeoutSeconds(e.target.value)}
                  className={inputCls}
                />
              </Field>
              {(type === 'sql' || type === 'snowflake') && (
                <Field label="Test query" helperText="Optional -- defaults to SELECT 1" className="col-span-2">
                  <Input value={testQuery} onChange={(e) => setTestQuery(e.target.value)} className={cn(inputCls, 'font-mono')} />
                </Field>
              )}
            </div>
          )}
        </div>

        <DialogFooter className="items-center sm:justify-between">
          <Button variant="ghost" size="sm" onClick={handleTest} disabled={testing}>
            <Network />
            Test connection
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" onClick={handleSave} disabled={saving}>
              {isEdit ? 'Save' : 'Connect'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
