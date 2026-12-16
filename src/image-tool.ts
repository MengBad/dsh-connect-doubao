/**
 * Optional Doubao image-generation tool (DSH ToolDefinition, raw JSON Schema).
 *
 * The tool is a thin adapter over `DoubaoUpstreamClient.chatStream`: it injects
 * the image-generation skill, collects `image` events, and supports failover
 * to another account via `deps.failover`. A failed account is put on a 30s
 * cooldown so the pool never hammers a dead credential.
 */

import type { DoubaoCredential } from './types'
import type { DoubaoUpstreamClient } from './upstream'

export const DOUBAO_IMAGE_TOOL_NAME = 'doubao_draw_image'
export const DOUBAO_IMAGE_COOLDOWN_MS = 30_000

const DRAW_SKILL = 'image_creation'

export interface DoubaoImageToolDeps {
  upstream: DoubaoUpstreamClient
  /** Resolve the currently active credential (sync or async). */
  credential: () => DoubaoCredential | Promise<DoubaoCredential>
  /** Ask the caller/pool to rotate away from a failing account. */
  failover?: (failedAccountId: string) => Promise<DoubaoCredential | undefined> | DoubaoCredential | undefined
}

export interface DoubaoImageToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  invoke(args: Record<string, unknown>, signal?: AbortSignal): Promise<DoubaoImageToolResult>
}

export interface DoubaoImageToolResult {
  images: string[]
  accountId: string
  degraded?: string
}

/** Raw JSON Schema (hand-written, no zod) for the draw-image tool. */
export function doubaoImageToolSchema(): Record<string, unknown> {
  return {
    type: 'object',
    properties: {
      prompt: {
        type: 'string',
        description: 'The image description to draw.',
        minLength: 1,
      },
      size: {
        type: 'string',
        description: 'Optional output size, e.g. "1024x1024".',
      },
      aspectRatio: {
        type: 'string',
        enum: ['1:1', '16:9', '9:16', '4:3', '3:4'],
        description: 'Optional aspect ratio; ignored when size is set.',
      },
    },
    required: ['prompt'],
    additionalProperties: false,
  }
}

/** Simple per-account cooldown ledger shared by one tool instance. */
export class DoubaoImageCooldown {
  private readonly until = new Map<string, number>()

  mark(accountId: string, nowMs: number = Date.now()): void {
    this.until.set(accountId, nowMs + DOUBAO_IMAGE_COOLDOWN_MS)
  }

  isCooling(accountId: string, nowMs: number = Date.now()): boolean {
    const value = this.until.get(accountId)
    return value !== undefined && value > nowMs
  }

  clear(accountId: string): void {
    this.until.delete(accountId)
  }
}

function buildPrompt(args: Record<string, unknown>): string {
  const prompt = typeof args.prompt === 'string' ? args.prompt.trim() : ''
  const size = typeof args.size === 'string' ? args.size : undefined
  const ratio = typeof args.aspectRatio === 'string' ? args.aspectRatio : undefined
  const suffix = size || ratio ? `\n[output: ${size ?? ratio}]` : ''
  return `Draw an image: ${prompt}${suffix}`
}

/**
 * Create the tool definition. Invocation tries the active credential first,
 * then at most one failover account on a retryable upstream error.
 */
export function createDoubaoImageTool(deps: DoubaoImageToolDeps): DoubaoImageToolDefinition {
  const cooldown = new DoubaoImageCooldown()

  async function runOnce(
    credential: DoubaoCredential,
    prompt: string,
    signal?: AbortSignal,
  ): Promise<DoubaoImageToolResult> {
    const urls: string[] = []
    let degraded: string | undefined
    for await (const event of deps.upstream.chatStream(
      credential,
      {
        messages: [{ role: 'user', content: prompt }],
        mentionSkills: [DRAW_SKILL],
      },
      signal,
    )) {
      if (event.type === 'image') urls.push(event.url)
      else if (event.type === 'error') degraded = event.message
    }
    return { images: urls, accountId: credential.accountId, ...(degraded ? { degraded } : {}) }
  }

  return {
    name: DOUBAO_IMAGE_TOOL_NAME,
    description: 'Generate an image with Doubao from a text prompt. Returns one or more image URLs.',
    parameters: doubaoImageToolSchema(),
    async invoke(args, signal) {
      const prompt = buildPrompt(args)
      if (!prompt || prompt === 'Draw an image: ') {
        return { images: [], accountId: (await deps.credential()).accountId, degraded: 'empty prompt' }
      }
      let credential = await deps.credential()
      let result = await runOnce(credential, prompt, signal)
      const retryable = Boolean(result.degraded) && result.images.length === 0
      if (retryable && deps.failover) {
        cooldown.mark(credential.accountId)
        const next = await deps.failover(credential.accountId)
        if (next && next.accountId !== credential.accountId && !cooldown.isCooling(next.accountId)) {
          credential = next
          result = await runOnce(credential, prompt, signal)
        }
      }
      return result
    },
  }
}
