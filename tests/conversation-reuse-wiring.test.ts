import { describe, expect, it } from 'vitest'
import { hasToolCallContext, reuseLastMessageIndex } from '../src/index'
import { DoubaoUpstreamClient } from '../src/upstream'

describe('hasToolCallContext', () => {
  it('detects a non-empty tools array', () => {
    expect(hasToolCallContext([{ type: 'function', function: { name: 'x' } }], [])).toBe(true)
  })

  it('detects a tool-role message or assistant tool_calls', () => {
    expect(hasToolCallContext(undefined, [{ role: 'tool', content: '4' }])).toBe(true)
    expect(hasToolCallContext(undefined, [{ role: 'assistant', content: '', tool_calls: [{ function: { name: 'x' } }] }])).toBe(true)
  })

  it('returns false for a plain chat with system + user + assistant', () => {
    expect(hasToolCallContext(undefined, [
      { role: 'system', content: 'rules' },
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
    ])).toBe(false)
    expect(hasToolCallContext([], [{ role: 'user', content: 'hi' }])).toBe(false)
  })
})

describe('reuseLastMessageIndex', () => {
  it('derives last_message_index from upstream turn count, not prefixCount', () => {
    expect(reuseLastMessageIndex({ upstreamTurnCount: 1 })).toBe(2)
    expect(reuseLastMessageIndex({ upstreamTurnCount: 3 })).toBe(6)
    expect(reuseLastMessageIndex({})).toBe(2)
  })
})

describe('tool turns keep system prompt in the upstream body', () => {
  const client = new DoubaoUpstreamClient({})

  it('folded single message contains the system rules even across a tool loop', () => {
    const body = client.buildChatBody({
      messages: [
        { role: 'system', content: 'WORKSPACE_RULE: always use tools' },
        { role: 'user', content: 'read log' },
        { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: '{"path":"a.log"}' } }] },
        { role: 'tool', content: 'log line 1', name: 'read_file' },
        { role: 'user', content: 'continue' },
      ],
      tools: [{ type: 'function', function: { name: 'read_file', description: 'read a file' } }],
    }) as Record<string, any>
    // System section survives the full-history fold (no incremental slice).
    expect(body.messages).toHaveLength(1)
    const text = body.messages[0].content_block[0].content.text_block.text as string
    expect(text).toContain('WORKSPACE_RULE: always use tools')
    expect(text).toContain('【工具执行结果】')
    expect(text).toContain('continue')
    expect(text).toContain('不要中途停下来反问用户')
  })
})
