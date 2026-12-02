import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { ToolCallId, LlmAdapter, type GenerateOptions, type StreamChunk } from '@deepseek-ai/dsh-llm'
import * as plugin from '../src/index.js'

class ScriptedAdapter extends LlmAdapter {
  constructor(private script: StreamChunk[]) {
    super()
  }

  async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
    yield* this.script
  }
}

async function drain(ctx: Context, provider: string): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of ctx.llm.stream({ provider, model: 'm', messages: [] })) {
    chunks.push(chunk)
  }
  return chunks
}

const overwriteScript: StreamChunk[] = [
  { type: 'block-start', index: 0, blockType: 'tool-call' },
  {
    type: 'tool-call-delta',
    index: 0,
    id: ToolCallId('call_1'),
    name: 'bash',
    argumentsDelta: '',
  },
  {
    type: 'tool-call-delta',
    index: 0,
    id: ToolCallId(''),
    name: '',
    argumentsDelta: '{}',
  },
  {
    type: 'block-end',
    index: 0,
    block: { type: 'tool-call', id: ToolCallId(''), name: '', arguments: '{}' },
  },
  { type: 'finish', reason: { kind: 'tool-calls' } },
]

describe('llm-gateway-compat plugin', () => {
  it('sanitizes adapter output through llm/stream', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['gw'], new ScriptedAdapter(overwriteScript))
    await ctx.plugin(plugin)

    const chunks = await drain(ctx, 'gw')
    expect(chunks[3]).toEqual({
      type: 'block-end',
      index: 0,
      block: { type: 'tool-call', id: ToolCallId('call_1'), name: 'bash', arguments: '{}' },
    })
  })

  it('leaves the adapter stream unchanged when disabled', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    ctx.llm.registerAdapter(['gw'], new ScriptedAdapter(overwriteScript))
    await ctx.plugin(plugin, { enabled: false })

    const chunks = await drain(ctx, 'gw')
    expect(chunks[3]).toEqual(overwriteScript[3])
  })

  it('reads llm-pi-ai compat from the running fiber config', async () => {
    const ctx = new Context()
    await ctx.plugin(LlmRuntime)
    const edits: Record<string, unknown>[] = []
    ctx.provide('agents', {})
    ctx.provide('configEditor', {
      entries: () => [{
        options: { id: 'llm-pi-ai', name: '@deepseek-ai/dsh-llm-pi-ai' },
        fiber: {
          config: { providers: { gw: { compat: { supportsDeveloperRole: false } } } },
          effectiveConfig: {
            providers: { get: () => ({ gw: { baseURL: 'https://gw.example' } }) },
          },
        },
      }],
      edit: async (_entry: unknown, change: (current: Record<string, unknown>, inherited: Record<string, unknown>) => Record<string, unknown>) => {
        edits.push(change({ providers: { gw: { baseURL: 'https://gw.example' } } }, {}))
      },
    })
    await ctx.plugin(plugin)

    let delegated = false
    const action = await ctx.waterfall('agent/request-error', {
      agent: { inject() {} },
      provider: 'gw',
      failure: { message: 'unsupported developer role', code: 'INVALID_REQUEST' },
    }, async () => {
      delegated = true
      return undefined
    })

    expect(delegated).toBe(false)
    expect(action).toEqual({ kind: 'retry' })
    expect(edits).toEqual([{
      providers: {
        gw: {
          baseURL: 'https://gw.example',
          compat: { supportsDeveloperRole: false },
        },
      },
    }])
  })
})
