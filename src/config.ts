import z from '@deepseek-ai/schemastery'
import { DOUBAO_SETTINGS_NS } from './constants'

export { DOUBAO_SETTINGS_NS }

/**
 * Mirrors dsh-connect-workbuddy's volatile pattern exactly. A volatile field is
 * a live `{ get(): T }` reference on schemastery >= the 0.1.7 line and an
 * identity no-op on older lines; `asVolatile` degrades gracefully.
 */
export function asVolatile<T>(schema: T): T {
  const volatileSchema = schema as T & { volatile?: () => T }
  if (typeof volatileSchema?.volatile === 'function') return volatileSchema.volatile()
  return schema
}

/** Peel the single volatile layer a caller reads. */
export function unwrapVolatile<T>(value: T | { get: () => T }): T {
  if (
    value !== null &&
    typeof value === 'object' &&
    'get' in value &&
    typeof (value as { get: unknown }).get === 'function'
  ) {
    return (value as { get: () => T }).get()
  }
  return value as T
}

export interface SettingsHostContext {
  fiber?: { entry?: { options?: { id?: string } } }
}

/** The namespace the HOST actually serves this plugin under. */
export function settingsNamespaceOf(ctx?: SettingsHostContext): string {
  const id = ctx?.fiber?.entry?.options?.id
  return typeof id === 'string' && id !== '' ? id : DOUBAO_SETTINGS_NS
}

const doubaoModelConfig = z.object({
  id: z.string().required(),
  name: z.string().required(),
  modelItemKey: z.string().default(''),
  contextWindow: z.number().step(1).min(1).default(128000),
  maxTokens: z.number().step(1).min(1).default(32000),
  creditMultiplier: z.number().min(0),
})

const doubaoPoolConfig = z.object({
  enabled: z.boolean().default(false),
  memberAccountIds: z.array(z.string()).default([]),
  orderAccountIds: z.array(z.string()).default([]),
  targetModelId: z.string().default(''),
  creditFloor: z.number().min(0).default(0),
  probeInputTokens: z.number().step(1).min(0).default(0),
  autoRefreshMultipliers: z.boolean().default(true),
  multiplierRefreshHours: z.number().step(1).min(1).default(6),
})

export const Config = z.object({
  enabled: asVolatile(z.boolean().default(true)),
  accountId: asVolatile(z.string().default('')),
  lastCatalog: asVolatile(z.array(doubaoModelConfig).default([])),
  enabledModelIds: asVolatile(z.array(z.string()).default([])),
  imageModelIds: asVolatile(z.array(z.string()).default([])),
  imageSelectionExplicit: asVolatile(z.boolean().default(false)),
  offModelIds: asVolatile(z.array(z.string()).default([])),
  contextBudgets: asVolatile(z.dict(z.number().step(1).min(1)).default({})),
  defaultThinkingEfforts: asVolatile(z.dict(z.string()).default({})),
  pool: asVolatile(doubaoPoolConfig.default({})),
  imageToolEnabled: asVolatile(z.boolean().default(false)),
  webSearch: asVolatile(z.object({
    enabled: z.boolean().default(false),
    agentic: z.boolean().default(false),
    maxContentChars: z.number().step(1).min(0).default(30000),
  }).default({})),
  sidebarPanel: asVolatile(z.boolean().default(false)),
  creditPosition: asVolatile(z.union([z.const('composer'), z.const('stats')]).default('composer')),
  showCreditsInMainUi: asVolatile(z.boolean().default(true)),
  pollIntervalMs: asVolatile(z.number().step(1).min(1000).default(300000)),
  autoRefreshMultipliers: asVolatile(z.boolean().default(true)),
  multiplierRefreshHours: asVolatile(z.number().step(1).min(1).default(6)),
  dropForeignThinking: asVolatile(z.boolean().default(false)),
  dropAllThinking: asVolatile(z.boolean().default(false)),
  sessionConversationId: asVolatile(z.boolean().default(false)),
  localProxy: asVolatile(z.object({
    enabled: z.boolean().default(false),
    host: z.string().default('127.0.0.1'),
    port: z.number().step(1).min(1).max(65535).default(18765),
    allowLan: z.boolean().default(false),
  }).default({})),
  trustedHosts: asVolatile(z.array(z.string()).default([])),
})
