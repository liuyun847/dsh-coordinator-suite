/**
 * 出站会话标识网关兜底回归（2026-12-17）。
 *
 * 钉住：① 标题式调用漏传 sessionId 时，经 auto / auto-fast 到 opencode-go 的下游能看到非空、UUID 形状、
 * 由原始请求内容确定性派生的标识；② 调用方已带非空 sessionId 原样透传（所有 provider）；③ 不修改调用方
 * options、不给其它 provider 添 sessionId 键；④ 同一请求的原地重试/回退到 opencode-go 是同一 id，不同内容
 * 不同 id；⑤ rc.3 真品 LlmRuntime 的 prepareCall→call.stream({...call.config,...}) 路径同样生效。
 * 全部是假下游，零真实网络、零真实模型调用。
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { AutoAdapter, apply } from '../lib/index.js'
import { OUTBOUND_SESSION_NAMESPACE, SESSION_ID_PROVIDERS, deriveFallbackSessionId, requiresOutboundSessionId, resolveOutboundSessionId } from '../lib/session-id.js'
import { chunk, drain, makeFakeCtx, successScript } from './helpers.mjs'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u
/** 固定测试向量：下面 titleOptions() 默认内容经 v1 派生规则得到的值（钉住算法/版本）。 */
const FIXED_FALLBACK = '1e505766-4bbb-436d-8af1-9c6cef9b6491'
const TITLE_SYSTEM = 'You are a title generator.'

/** 模拟自建标题器实际交给 call.stream 的形状：有 purpose/system/messages，有随机 message.id，无 sessionId。 */
function titleOptions(options = {}) {
  const {
    text = '帮我看看 auto-fast 入口',
    purpose = 'session-title',
    system = TITLE_SYSTEM,
    sourceKind = 'dsh-mailbox-title',
    messageId = randomUUID(),
    entry = 'auto',
  } = options
  return {
    provider: entry, model: entry,
    messages: [{ id: messageId, role: 'user', content: [{ type: 'text', text }], source: { kind: sourceKind } }],
    system, purpose, signal: new AbortController().signal, maxTokens: 64,
  }
}

/** 假下游只记需要的出站事实（不保留凭据/正文）。 */
function snapshot(options) {
  return {
    provider: options.provider, model: options.model,
    hasSessionId: Object.hasOwn(options, 'sessionId'), sessionId: options.sessionId,
    purpose: options.purpose, system: options.system,
  }
}

const noopLogger = { info: () => {}, warn: () => {}, error: () => {} }

describe('session-id 纯函数：优先级、确定性与边界', () => {
  it('需要的 provider 只有 opencode-go / opencode；调用方非空 sessionId 原样优先，其它 provider 缺省不补', () => {
    assert.deepEqual(SESSION_ID_PROVIDERS, ['opencode-go', 'opencode'])
    assert.equal(requiresOutboundSessionId('opencode-go'), true)
    assert.equal(requiresOutboundSessionId('opencode'), true)
    for (const other of ['commandcode', 'payg', 'deepseek-official', 'backup', 'auto', 'auto-fast', '', undefined]) assert.equal(requiresOutboundSessionId(other), false, String(other))
    const request = titleOptions({ messageId: 'm-fixed' })
    assert.equal(resolveOutboundSessionId({ ...request, sessionId: 'real-session-123' }, { provider: 'opencode-go', model: 'm' }), 'real-session-123')
    assert.equal(resolveOutboundSessionId({ ...request, sessionId: '  keep-surrounding-space  ' }, { provider: 'opencode-go' }), '  keep-surrounding-space  ', '非空字符串逐字保留，不 trim 改写')
    assert.equal(resolveOutboundSessionId({ ...request, sessionId: 'caller-id' }, { provider: 'commandcode' }), 'caller-id', '其它 provider 有调用方 id 也原样透传')
    assert.equal(resolveOutboundSessionId(request, { provider: 'commandcode' }), undefined, '其它 provider 缺省不新增')
    assert.equal(resolveOutboundSessionId(request, { provider: 'deepseek-official' }), undefined)
    for (const provider of ['opencode-go', 'opencode']) {
      const missing = resolveOutboundSessionId(request, { provider })
      assert.match(missing, UUID_RE)
      assert.equal(resolveOutboundSessionId({ ...request, sessionId: '' }, { provider }), FIXED_FALLBACK, '空串视为漏传')
      assert.equal(resolveOutboundSessionId({ ...request, sessionId: '   ' }, { provider }), FIXED_FALLBACK, '纯空白视为漏传')
    }
  })

  it('确定性向量：随机 message.id、对象键顺序、外层 auto/auto-fast 标签、AbortSignal 都不影响结果', () => {
    const first = titleOptions({ messageId: 'mailbox-random-uuid-A' })
    const second = titleOptions({ messageId: 'mailbox-random-uuid-B' })
    // 同一语义但键插入顺序不同（规范化排序应消除差异）
    second.messages[0] = { source: { kind: 'dsh-mailbox-title' }, content: [{ text: '帮我看看 auto-fast 入口', type: 'text' }], role: 'user', id: 'another-random-id' }
    assert.equal(deriveFallbackSessionId(first), FIXED_FALLBACK)
    assert.equal(deriveFallbackSessionId(second), FIXED_FALLBACK)
    assert.equal(OUTBOUND_SESSION_NAMESPACE, 'dsh-llm-auto/outbound-session/v1')
    const throughAuto = resolveOutboundSessionId({ ...first, provider: 'auto', model: 'auto' }, { provider: 'opencode-go', model: 'm' })
    const throughFast = resolveOutboundSessionId({ ...second, provider: 'auto-fast', model: 'auto-fast' }, { provider: 'opencode-go', model: 'm2' })
    assert.equal(throughAuto, FIXED_FALLBACK)
    assert.equal(throughFast, FIXED_FALLBACK, '同一请求经 auto 或 auto-fast 都是同一个匿名标识')
    assert.match(throughFast, UUID_RE)
    assert.equal(throughFast.length, 36)
  })

  it('正文 / 系统提示 / purpose / source 来源 / role 任一变化 ⇒ id 改变；只剔消息顶层随机 id，不剔嵌套内容', () => {
    const ids = [
      deriveFallbackSessionId(titleOptions({ messageId: 'same-id', text: 'alpha' })),
      deriveFallbackSessionId(titleOptions({ messageId: 'same-id', text: 'beta' })),
      deriveFallbackSessionId(titleOptions({ messageId: 'same-id', text: 'alpha', system: '另一份系统提示' })),
      deriveFallbackSessionId(titleOptions({ messageId: 'same-id', text: 'alpha', purpose: 'chat' })),
      deriveFallbackSessionId(titleOptions({ messageId: 'same-id', text: 'alpha', sourceKind: 'dsh-taskboard-title' })),
    ]
    assert.equal(new Set(ids).size, ids.length, '五种不同语义请求应得到五个不同标识')
    const withRole = titleOptions({ messageId: 'same-id', text: 'alpha' })
    withRole.messages[0].role = 'assistant'
    assert.notEqual(deriveFallbackSessionId(withRole), ids[0])
    const nested = (nestedId) => ({ ...titleOptions({ messageId: 'fixed' }), messages: [{ id: 'fixed', role: 'user', content: [{ type: 'text', text: 'x', id: nestedId }], source: { kind: 'dsh-mailbox-title' } }] })
    assert.notEqual(deriveFallbackSessionId(nested('nested-1')), deriveFallbackSessionId(nested('nested-2')), '嵌套块 id 是语义内容的一部分')
    const missing = deriveFallbackSessionId({ purpose: 'session-title' })
    assert.match(missing, UUID_RE, '缺 messages/system 也稳定非空')
    assert.equal(missing, deriveFallbackSessionId({ purpose: 'session-title' }))
  })
})

describe('auto / auto-fast 网关：假下游观测出站 sessionId', () => {
  const onlyOpencodeGo = [{ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }]
  const quiet = { retry: { maxRetries: 0 }, quota: { enabled: false } }

  it('模拟标题调用漏传：auto→opencode-go 下游收到非空稳定派生 id，调用方原 options 不被改写', async () => {
    const recorded = []
    const llmStream = async function* stream(options) { recorded.push(snapshot(options)); yield* successScript('title-ok') }
    const { ctx, registered } = makeFakeCtx({ llmStream })
    apply(ctx, { ...quiet, routes: onlyOpencodeGo })
    const adapter = registered[0].adapter
    const request = titleOptions({ messageId: 'mailbox-random-uuid-A' })
    assert.equal(Object.hasOwn(request, 'sessionId'), false, '标题器原样漏传')
    const result = await drain(adapter.stream(request))
    assert.equal(result.thrown, undefined)
    assert.deepEqual(result.chunks, successScript('title-ok'))
    assert.equal(recorded.length, 1)
    assert.equal(recorded[0].provider, 'opencode-go')
    assert.equal(recorded[0].hasSessionId, true, '下游嵌套 options 必须真的带 sessionId 键')
    assert.equal(recorded[0].sessionId, FIXED_FALLBACK)
    assert.match(recorded[0].sessionId, UUID_RE)
    assert.equal(recorded[0].purpose, 'session-title', '其余请求字段原样')
    assert.equal(recorded[0].system, TITLE_SYSTEM)
    assert.equal(Object.hasOwn(request, 'sessionId'), false, '只改出站副本，绝不往调用方 options 上写')
  })

  it('调用方已带非空 sessionId：经 auto 与 auto-fast 到 opencode-go 都逐字原样透传', async () => {
    const recorded = []
    const llmStream = async function* stream(options) { recorded.push(snapshot(options)); yield* successScript('ok') }
    const { ctx, registered } = makeFakeCtx({ llmStream })
    apply(ctx, { ...quiet, routes: onlyOpencodeGo })
    const adapter = registered[0].adapter
    const callerId = 'real-session-0d6e4c0a'
    for (const entry of ['auto', 'auto-fast']) {
      const request = { ...titleOptions({ entry }), sessionId: callerId }
      const result = await drain(adapter.stream(request))
      assert.equal(result.thrown, undefined)
    }
    assert.deepEqual(recorded.map((item) => [item.provider, item.hasSessionId, item.sessionId]), [
      ['opencode-go', true, callerId], ['opencode-go', true, callerId],
    ])
  })

  it('auto-fast 同样生效：漏传时与 auto 同内容请求得到同一个派生 id；换正文得到不同 id', async () => {
    const recorded = []
    const llmStream = async function* stream(options) { recorded.push(snapshot(options)); yield* successScript('ok') }
    const { ctx, registered } = makeFakeCtx({ llmStream })
    apply(ctx, { ...quiet, routes: onlyOpencodeGo })
    const adapter = registered[0].adapter
    const viaAuto = await drain(adapter.stream(titleOptions({ messageId: 'random-auto-1' })))
    const viaFast = await drain(adapter.stream(titleOptions({ entry: 'auto-fast', messageId: 'random-fast-2' })))
    const different = await drain(adapter.stream(titleOptions({ entry: 'auto-fast', messageId: 'random-fast-3', text: '完全不同的标题正文' })))
    assert.equal(viaAuto.thrown, undefined)
    assert.equal(viaFast.thrown, undefined)
    assert.equal(different.thrown, undefined)
    assert.deepEqual(recorded.map((item) => item.provider), ['opencode-go', 'opencode-go', 'opencode-go'])
    assert.ok(recorded.every((item) => item.hasSessionId === true))
    assert.equal(recorded[0].sessionId, FIXED_FALLBACK)
    assert.equal(recorded[1].sessionId, FIXED_FALLBACK, 'auto-fast 与 auto 对同一内容请求同一 id（随机 message.id 不影响）')
    assert.match(recorded[2].sessionId, UUID_RE)
    assert.notEqual(recorded[2].sessionId, recorded[0].sessionId, '不同内容请求不同 id')
    assert.notEqual(recorded[2].sessionId, recorded[1].sessionId)
  })

  it('其它 provider 行为不变：commandcode / payg / deepseek-official / backup 出站不新增 sessionId 键', async () => {
    const targets = [
      ['commandcode', 'deepseek/deepseek-v4.1-flash-fast'],
      ['payg', 'DeepSeek-V4.1-flash'],
      ['deepseek-official', 'deepseek-flash'],
      ['backup', 'backup-model'],
    ]
    for (const [provider, model] of targets) {
      const recorded = []
      const llmStream = async function* stream(options) { recorded.push(snapshot(options)); yield* successScript('ok') }
      const { ctx, registered } = makeFakeCtx({ llmStream })
      apply(ctx, { ...quiet, routes: [{ provider, model }] })
      const adapter = registered[0].adapter
      for (const entry of ['auto', 'auto-fast']) {
        const result = await drain(adapter.stream(titleOptions({ entry })))
        assert.equal(result.thrown, undefined)
      }
      assert.equal(recorded.length, 2, provider)
      for (const call of recorded) {
        assert.equal(call.provider, provider)
        assert.equal(call.hasSessionId, false, `${provider} 不该被添 sessionId 键`)
        assert.equal(call.sessionId, undefined)
      }
    }
  })

  it('调用方自带 sessionId 发给非 OpenCode provider 时也照旧透传（原有行为不变）', async () => {
    const recorded = []
    const llmStream = async function* stream(options) { recorded.push(snapshot(options)); yield* successScript('ok') }
    const { ctx, registered } = makeFakeCtx({ llmStream })
    apply(ctx, { ...quiet, routes: [{ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast' }] })
    const result = await drain(registered[0].adapter.stream({ ...titleOptions(), sessionId: 'caller-id-for-commandcode' }))
    assert.equal(result.thrown, undefined)
    assert.deepEqual(recorded, [{ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast', hasSessionId: true, sessionId: 'caller-id-for-commandcode', purpose: 'session-title', system: TITLE_SYSTEM }])
  })

  it('同一请求路由内重试：两次尝试都是同一条 fast/普通路由的同一个派生 id', async () => {
    const recorded = []
    let attempts = 0
    const llmStream = async function* stream(options) {
      recorded.push(snapshot(options))
      attempts += 1
      if (attempts === 1) { yield chunk.finishError('SERVER', 'boom', 500); return }
      yield* successScript('retried')
    }
    const { ctx, registered } = makeFakeCtx({ llmStream })
    apply(ctx, { routes: onlyOpencodeGo, retry: { maxRetries: 1, backoff: { initialDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 } }, quota: { enabled: false } })
    const result = await drain(registered[0].adapter.stream(titleOptions()))
    assert.equal(result.thrown, undefined)
    assert.deepEqual(result.chunks, successScript('retried'))
    assert.equal(recorded.length, 2)
    assert.deepEqual(recorded.map((item) => [item.provider, item.model, item.hasSessionId, item.sessionId]), [
      ['opencode-go', 'deepseek-v4.1-flash', true, FIXED_FALLBACK],
      ['opencode-go', 'deepseek-v4.1-flash', true, FIXED_FALLBACK],
    ])
  })

  it('回退路径：commandcode 一跳不添 sessionId；切到 opencode-go 时补的 id 与直接走该 provider 的派生值相同', async () => {
    const recorded = []
    const llmStream = async function* stream(options) {
      recorded.push(snapshot(options))
      if (options.provider === 'commandcode') { yield chunk.finishError('SERVER', 'boom', 500); return }
      yield* successScript('from opencode-go')
    }
    const { ctx, registered } = makeFakeCtx({ llmStream })
    apply(ctx, { routes: [{ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast' }, ...onlyOpencodeGo], ...quiet })
    const result = await drain(registered[0].adapter.stream(titleOptions()))
    assert.equal(result.thrown, undefined)
    assert.equal(recorded.length, 2)
    assert.deepEqual([recorded[0].provider, recorded[0].hasSessionId, recorded[0].sessionId], ['commandcode', false, undefined])
    assert.deepEqual([recorded[1].provider, recorded[1].hasSessionId, recorded[1].sessionId], ['opencode-go', true, FIXED_FALLBACK])
  })
})

describe('rc.3 真品 LlmRuntime：标题器 prepareCall → call.stream 路径', () => {
  it('call.config 不含 sessionId；标题式 options 经 auto 到 opencode-go 时下游拿到派生 id；主循环显式 sessionId 原样透传', async () => {
    const ctx = new Context()
    const llm = new LlmRuntime(ctx)
    const recorded = []
    class Recorder extends LlmAdapter {
      async *stream(options) { recorded.push(snapshot(options)); yield* successScript('ok') }
    }
    llm.registerAdapter(['opencode-go'], new Recorder())
    const adapter = new AutoAdapter({
      llm, routes: [{ provider: 'opencode-go', model: 'deepseek-v4.1-flash' }], modelName: 'Auto', logger: noopLogger,
      resolveContextWindow: async () => 4096, sleep: async () => true,
    })
    const handle = llm.registerAdapter(['auto'], adapter)
    const controller = new AbortController()
    const call = await llm.prepareCall({ provider: 'auto', model: 'auto', maxTokens: 64 }, controller.signal, (controls) => controls)
    assert.equal(Object.hasOwn(call.config, 'sessionId'), false, 'prepareCall 的控件本来就没有 sessionId，标题器无从透传')
    const messages = [{ id: randomUUID(), role: 'user', content: [{ type: 'text', text: '帮我看看 auto-fast 入口' }], source: { kind: 'dsh-mailbox-title' } }]
    // 与 dsh-client-ui-mailbox-page/lib/title.js 的调用形状一致：...call.config + messages/system/signal/purpose，无 sessionId。
    const outgoing = { ...call.config, messages, system: TITLE_SYSTEM, signal: controller.signal, purpose: 'session-title' }
    const chunks = []
    for await (const item of call.stream(outgoing)) chunks.push(item)
    assert.deepEqual(chunks, successScript('ok'))
    assert.equal(recorded.length, 1)
    assert.deepEqual(recorded[0], { provider: 'opencode-go', model: 'deepseek-v4.1-flash', hasSessionId: true, sessionId: FIXED_FALLBACK, purpose: 'session-title', system: TITLE_SYSTEM })
    assert.equal(Object.hasOwn(outgoing, 'sessionId'), false)

    // 主循环的形状：llm.stream({... sessionId: 真实会话 id})。
    const direct = []
    for await (const item of llm.stream({ provider: 'auto', model: 'auto', messages: [], sessionId: 'real-main-session-id' })) direct.push(item)
    assert.deepEqual(direct, successScript('ok'))
    assert.equal(recorded[1].provider, 'opencode-go')
    assert.equal(recorded[1].hasSessionId, true)
    assert.equal(recorded[1].sessionId, 'real-main-session-id', '真实调用方 id 一个字符都不改')
    handle()
  })
})
