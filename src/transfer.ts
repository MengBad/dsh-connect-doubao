/**
 * Credential import/export bundle, mirroring WorkBuddy's `transfer` module.
 * Parsing and preview are pure; only `mergeTransferRecords` touches a store.
 */
import { doubaoAccountId, DoubaoCredentialStore } from './auth'
import { formatCookieHeader, parseCookieHeader } from './auth'
import type { DoubaoBrowserFingerprint, DoubaoCredential, DoubaoCredentialSource } from './types'

/** Maximum accepted transfer request body (64 MiB). */
export const TRANSFER_BODY_LIMIT = 64 * 1024 * 1024

export const TRANSFER_FORMAT = 'dsh-connect-doubao-transfer'
export const TRANSFER_VERSION = 1

export interface TransferRecord {
  accountId: string
  uid: string
  nickname?: string
  source: DoubaoCredentialSource
  cookies: Record<string, string>
  fingerprint?: DoubaoBrowserFingerprint
  issuedAtMs: number
  expiresAtMs?: number
  lastRefreshAtMs?: number
  provenance?: string
}

export interface TransferBundle {
  format: typeof TRANSFER_FORMAT
  version: typeof TRANSFER_VERSION
  exportedAtMs: number
  accounts: TransferRecord[]
}

export interface TransferPreview {
  accountId: string
  uid: string
  nickname?: string
  source: DoubaoCredentialSource
  cookieCount: number
  hasFingerprint: boolean
  expiresAtMs?: number
}

export interface TransferMergeResult {
  imported: number
  updated: number
  skipped: number
  errors: string[]
}

const VALID_SOURCES: ReadonlySet<string> = new Set(['web', 'desktop', 'import'])

function displayString(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' || typeof value === 'boolean' ? String(value) : ''
}

/** Project credentials into an exportable, cookie-carrying bundle. */
export function exportTransferBundle(credentials: DoubaoCredential[], exportedAtMs: number = Date.now()): TransferBundle {
  return {
    format: TRANSFER_FORMAT,
    version: TRANSFER_VERSION,
    exportedAtMs,
    accounts: credentials.map((c): TransferRecord => ({
      accountId: c.accountId,
      uid: c.uid,
      ...c.nickname === undefined ? {} : { nickname: c.nickname },
      source: c.source,
      cookies: { ...c.cookies },
      ...c.fingerprint === undefined ? {} : { fingerprint: { ...c.fingerprint } },
      issuedAtMs: c.issuedAtMs,
      ...c.expiresAtMs === undefined ? {} : { expiresAtMs: c.expiresAtMs },
      ...c.lastRefreshAtMs === undefined ? {} : { lastRefreshAtMs: c.lastRefreshAtMs },
      provenance: c.provenance,
    })),
  }
}

/** Extract the record array from a parsed value or JSON string. */
export function parseTransferFile(raw: string | unknown): TransferBundle {
  let parsed: unknown = raw
  if (typeof raw === 'string') {
    const text = raw.trim()
    if (text === '') throw new Error('transfer file is empty')
    try {
      parsed = JSON.parse(text) as unknown
    } catch (error) {
      throw new Error(`transfer file is not valid JSON: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('transfer file must be a transfer bundle object')
  }
  const doc = parsed as Partial<TransferBundle>
  if (doc.format !== TRANSFER_FORMAT) throw new Error(`unsupported transfer format: ${displayString(doc.format)}`)
  if (doc.version !== TRANSFER_VERSION) throw new Error(`unsupported transfer version: ${displayString(doc.version)}`)
  if (!Array.isArray(doc.accounts)) throw new Error('transfer bundle accounts must be an array')
  const accounts = doc.accounts.map((item, index) => normalizeRecord(item, index))
  return { format: TRANSFER_FORMAT, version: TRANSFER_VERSION, exportedAtMs: typeof doc.exportedAtMs === 'number' ? doc.exportedAtMs : 0, accounts }
}

function normalizeRecord(item: unknown, index: number): TransferRecord {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) {
    throw new Error(`transfer account ${index + 1} is not an object`)
  }
  const record = item as Partial<TransferRecord>
  if (typeof record.cookies !== 'object' || record.cookies === null || Array.isArray(record.cookies)) {
    throw new Error(`transfer account ${index + 1} has invalid cookies`)
  }
  const cookies: Record<string, string> = {}
  for (const [name, value] of Object.entries(record.cookies)) {
    if (typeof value === 'string' && name !== '') cookies[name] = value
  }
  if (typeof record.source !== 'string' || !VALID_SOURCES.has(record.source)) {
    throw new Error(`transfer account ${index + 1} has invalid source: ${displayString(record.source)}`)
  }
  const uid = displayString(record.uid)
  const accountId = typeof record.accountId === 'string' && record.accountId !== ''
    ? record.accountId
    : doubaoAccountId(uid)
  const issuedAtMs = typeof record.issuedAtMs === 'number' && Number.isFinite(record.issuedAtMs)
    ? record.issuedAtMs
    : Date.now()
  const fingerprint = isFingerprint(record.fingerprint) ? record.fingerprint : undefined
  return {
    accountId,
    uid,
    ...typeof record.nickname === 'string' ? { nickname: record.nickname } : {},
    source: record.source as DoubaoCredentialSource,
    cookies,
    ...fingerprint === undefined ? {} : { fingerprint },
    issuedAtMs,
    ...typeof record.expiresAtMs === 'number' ? { expiresAtMs: record.expiresAtMs } : {},
    ...typeof record.lastRefreshAtMs === 'number' ? { lastRefreshAtMs: record.lastRefreshAtMs } : {},
    ...typeof record.provenance === 'string' ? { provenance: record.provenance } : {},
  }
}

/** Strictly desensitized preview — never returns any cookie value. */
export function previewTransferFile(raw: string | unknown): TransferPreview[] {
  return parseTransferFile(raw).accounts.map((record) => ({
    accountId: record.accountId,
    uid: record.uid,
    ...record.nickname === undefined ? {} : { nickname: record.nickname },
    source: record.source,
    cookieCount: Object.keys(record.cookies).length,
    hasFingerprint: record.fingerprint !== undefined,
    ...record.expiresAtMs === undefined ? {} : { expiresAtMs: record.expiresAtMs },
  }))
}

/** Deduplicate records by accountId; later records overwrite earlier ones. */
export function dedupeTransferRecords(records: TransferRecord[]): TransferRecord[] {
  const byId = new Map<string, TransferRecord>()
  for (const record of records) byId.set(record.accountId, record)
  return [...byId.values()]
}

/** Merge a transfer bundle into the vault, counting new vs overwritten accounts. */
export async function mergeTransferRecords(
  store: DoubaoCredentialStore,
  raw: string | unknown,
): Promise<TransferMergeResult> {
  const bundle = parseTransferFile(raw)
  const result: TransferMergeResult = { imported: 0, updated: 0, skipped: 0, errors: [] }
  const seen = new Set<string>()
  for (const record of bundle.accounts) {
    if (Object.keys(record.cookies).length === 0) {
      result.skipped += 1
      continue
    }
    try {
      const existing = await store.credentialFor(record.accountId)
      const credential: DoubaoCredential = {
        accountId: record.accountId,
        uid: record.uid,
        ...record.nickname === undefined ? {} : { nickname: record.nickname },
        source: record.source,
        cookies: record.cookies,
        cookieHeader: formatCookieHeader(record.cookies),
        ...record.fingerprint === undefined ? {} : { fingerprint: record.fingerprint },
        issuedAtMs: record.issuedAtMs,
        ...record.expiresAtMs === undefined ? {} : { expiresAtMs: record.expiresAtMs },
        ...record.lastRefreshAtMs === undefined ? {} : { lastRefreshAtMs: record.lastRefreshAtMs },
        provenance: record.provenance ?? 'transfer-import',
      }
      await store.saveCredential(credential)
      if (seen.has(record.accountId) || existing !== undefined) result.updated += 1
      else result.imported += 1
      seen.add(record.accountId)
    } catch (error) {
      result.errors.push(`${record.accountId}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return result
}

function isFingerprint(value: unknown): value is DoubaoBrowserFingerprint {
  if (typeof value !== 'object' || value === null) return false
  const fp = value as Partial<DoubaoBrowserFingerprint>
  return typeof fp.userAgent === 'string' && typeof fp.referer === 'string'
    && typeof fp.query === 'object' && fp.query !== null
}

/** Re-export helper: parse a cookie header from an imported flat record. */
export function cookiesFromHeader(header: string): Record<string, string> {
  return parseCookieHeader(header)
}
