import { describe, expect, it } from 'vitest'
import {
  DOUBAO_PROVIDER,
  DOUBAO_SETTINGS_NS,
  DOUBAO_USAGE_PATH,
  DOUBAO_STREAM_IDLE_TIMEOUT_MS,
  PLUGIN_ID,
} from '../constants'
import * as client from '../client/contract'

describe('shared contract', () => {
  it('uses one plugin identity', () => {
    expect(PLUGIN_ID).toBe('dsh-connect-doubao')
    expect(DOUBAO_SETTINGS_NS).toBe(PLUGIN_ID)
    expect(DOUBAO_PROVIDER).toBe('doubao')
  })

  it('mirrors path constants into the client contract', () => {
    expect(client.PLUGIN_ID).toBe(PLUGIN_ID)
    expect(client.DOUBAO_SETTINGS_NS).toBe(DOUBAO_SETTINGS_NS)
    expect(client.DOUBAO_PROVIDER).toBe(DOUBAO_PROVIDER)
    expect(client.DOUBAO_USAGE_PATH).toBe(DOUBAO_USAGE_PATH)
  })

  it('keeps the stream idle timeout at five minutes', () => {
    expect(DOUBAO_STREAM_IDLE_TIMEOUT_MS).toBe(300_000)
  })
})
