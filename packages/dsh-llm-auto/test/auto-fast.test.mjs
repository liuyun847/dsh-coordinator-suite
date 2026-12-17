/**
 * auto-fast 入口回归（2026-12-17）。
 *
 * 钉住四件事：① 订阅 fast 映射只动 commandcode / opencode-go；② 目录、解析、注册与 auto 并列且
 * auto 原值不变；③ 路由时两个订阅用 fast 模型、按量/官方与 auto 完全相同，重试与推理档位同规则；
 * ④ 冷却表/额度状态共享、日志缓冲各自独立、父入口注册为同一适配器对象。全部用假上游，零真实网络。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import LlmRuntime, { LlmAdapter } from '@deepseek-ai/dsh-llm'
import {
  AUTO_FAST_GROUP_NAME, AUTO_FAST_MODEL, AUTO_FAST_PROVIDER, AUTO_MODEL, AUTO_PROVIDER,
  AutoAdapter, AutoEntryAdapter, DEFAULT_FAST_MODEL_NAME, ROUTES_PATH, SUBSCRIPTION_FAST_MODELS,
  apply, normalizeRoutes, toFastRoutes,
} from '../lib/index.js'
import { chunk, drain, makeFakeCtx, successScript } from './helpers.mjs'

/** 当前 profile 的 llm-auto.config.routes（auto 的生效链；commandcode 这一条本来就是 fast 版）。 */
const PROFILE_ROUTES = [
  { provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast' },
  { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
  { provider: 'payg', model: 'DeepSeek-V4.1-flash' },
  { provider: 'deepseek-official', model: 'deepseek-flash', keepThinking: true, breakToolLoop: true },
]

const autoRecord = () => ({ provider: AUTO_PROVIDER, model: AUTO_MODEL, messages: [] })
const autoFastRecord = () => ({ provider: AUTO_FAST_PROVIDER, model: AUTO_FAST_MODEL, messages: [] })
const noopLogger = { info: () => {}, warn: () => {}, error: () => {} }

/** 按路径取端点处理器。 */
function findRoute(routes, path) {
  const route = routes.find((item) => item.path === path)
  assert.ok(route !== undefined, `端点 ${path} 没登记`)
  return route
}

/** 最小 req/res：只取 /routes 这类同步 handler 的 JSON 响应。 */
function invoke(handler, url) {
  const captured = { status: undefined, headers: undefined, body: '' }
  const res = {
    writeHead(status, headers) { captured.status = status; captured.headers = headers },
    end(text) { captured.body = text ?? '' },
  }
  handler({ url }, res)
  return { ...captured, json: captured.body.length > 0 ? JSON.parse(captured.body) : undefined }
}

describe('auto-fast: 派生规则（纯函数）', () => {
  it('只把两家订阅的普通版换成核实过的 fast 版；按量、官方与无关 provider 原样，不改入参', () => {
    const base = [
      { provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash' },
      { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
      { provider: 'payg', model: 'DeepSeek-V4.1-flash' },
      { provider: 'deepseek-official', model: 'deepseek-flash', keepThinking: true, breakToolLoop: true },
      { provider: 'backup', model: 'backup-model' },
    ]
    const snapshot = JSON.parse(JSON.stringify(base))
    const fast = toFastRoutes(base)
    assert.deepEqual(fast, [
      { provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast' },
      { provider: 'opencode-go', model: 'deepseek-v4.1-flash-fast' },
      { provider: 'payg', model: 'DeepSeek-V4.1-flash' },
      { provider: 'deepseek-official', model: 'deepseek-flash', keepThinking: true, breakToolLoop: true },
      { provider: 'backup', model: 'backup-model' },
    ])
    assert.deepEqual(base, snapshot, '入参一个字段都不该被改')
    assert.notEqual(fast, base, '返回新数组，volatile 链快照与派生链互不牵连')
    assert.deepEqual(Object.keys(SUBSCRIPTION_FAST_MODELS).sort(), ['commandcode', 'opencode-go'], '映射表只认这两家订阅')
    assert.deepEqual(SUBSCRIPTION_FAST_MODELS.commandcode, { 'deepseek/deepseek-v4.1-flash': 'deepseek/deepseek-v4.1-flash-fast' })
    assert.deepEqual(SUBSCRIPTION_FAST_MODELS['opencode-go'], { 'deepseek-v4.1-flash': 'deepseek-v4.1-flash-fast' })
  })

  it('已经是 fast 版或不在核实表里的模型保持原 id（不拼后缀猜 ID）；profile 现状只改 opencode-go 这一条', () => {
    const fast = toFastRoutes(PROFILE_ROUTES)
    assert.deepEqual(fast.map((route) => `${route.provider}/${route.model}`), [
      'commandcode/deepseek/deepseek-v4.1-flash-fast',
      'opencode-go/deepseek-v4.1-flash-fast',
      'payg/DeepSeek-V4.1-flash',
      'deepseek-official/deepseek-flash',
    ])
    assert.equal(fast[0], PROFILE_ROUTES[0], '已 fast 的条目保持原引用')
    assert.equal(fast[3].keepThinking, true, '逐条开关随条目保留')
    assert.equal(fast[3].breakToolLoop, true)
    assert.equal(fast[2], PROFILE_ROUTES[2])
    const odd = [
      { provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-ultrafast' },
      { provider: 'commandcode', model: 'kimi-k3' },
      { provider: 'opencode-go', model: 'deepseek/deepseek-v4.1-flash' },
      { provider: 'opencode-go', model: 'backup-model' },
      { provider: 'payg', model: 'deepseek-v4.1-flash-fast' },
      { provider: 'constructor', model: 'prototype' },
    ]
    assert.deepEqual(toFastRoutes(odd), odd, '表外模型/非订阅 provider 一个都不发明')
  })

  it('routes 里写 auto-fast 自己按自递归跳过并点名，其余条目照常', () => {
    const { routes, skipped } = normalizeRoutes([
      { provider: AUTO_FAST_PROVIDER, model: AUTO_FAST_MODEL },
      { provider: 'backup', model: 'backup-model' },
    ])
    assert.deepEqual(routes, [{ provider: 'backup', model: 'backup-model' }])
    assert.equal(skipped.length, 1)
    assert.match(skipped[0].reason, /auto-fast/u)
    assert.match(skipped[0].reason, /自递归/u)
  })
})

describe('auto-fast: apply 注册、目录与解析结果', () => {
  it('一次注册两个 provider；auto-fast 目录/解析字段完整，auto 原显示名与原链不变', async () => {
    const { ctx, registered, logs } = makeFakeCtx()
    apply(ctx, { routes: PROFILE_ROUTES, compactWindow: 500000 })
    assert.equal(registered.length, 1, '同一个适配器对象一次登记两个入口')
    assert.deepEqual(registered[0].providers, [AUTO_PROVIDER, AUTO_FAST_PROVIDER])
    const adapter = registered[0].adapter
    assert.ok(adapter instanceof AutoEntryAdapter)
    assert.deepEqual(adapter.providerInfo('auto'), { id: 'auto', name: 'Auto' })
    assert.deepEqual(adapter.providerInfo('auto-fast'), { id: 'auto-fast', name: 'Auto Fast' })
    assert.equal(AUTO_FAST_GROUP_NAME, 'Auto Fast')
    assert.equal(DEFAULT_FAST_MODEL_NAME, 'Auto Fast')

    const [autoModel] = await adapter.listModels('auto')
    assert.deepEqual(autoModel, {
      provider: 'auto', id: 'auto', name: 'Auto', inputModalities: ['text', 'image'],
      description: '自动路由：commandcode/deepseek/deepseek-v4.1-flash-fast → opencode-go/deepseek-v4.1-flash …(+2)',
    })
    const fastModels = await adapter.listModels('auto-fast')
    assert.equal(fastModels.length, 1, '目录里只多这一条 auto-fast，不多也不少')
    assert.deepEqual(fastModels[0], {
      provider: 'auto-fast', id: 'auto-fast', name: 'Auto Fast', inputModalities: ['text', 'image'],
      description: '自动路由：commandcode/deepseek/deepseek-v4.1-flash-fast → opencode-go/deepseek-v4.1-flash-fast …(+2)',
    })

    const autoInfo = await adapter.resolveModel('auto', 'auto')
    const fastInfo = await adapter.resolveModel('auto-fast', 'auto-fast')
    assert.equal(autoInfo.provider, 'auto')
    assert.equal(fastInfo.provider, 'auto-fast')
    assert.equal(fastInfo.id, 'auto-fast')
    assert.equal(fastInfo.name, 'Auto Fast')
    assert.deepEqual(fastInfo.inputModalities, ['text', 'image'])
    assert.deepEqual(fastInfo.reasoning, { efforts: [{ id: 'max', name: 'max' }] }, '两档：选择器补 Default，声明只有 max')
    assert.equal('defaultEffort' in fastInfo.reasoning, false)
    assert.deepEqual(fastInfo.reasoning, autoInfo.reasoning)
    assert.deepEqual(fastInfo.inputModalities, autoInfo.inputModalities)
    assert.deepEqual(fastInfo.context, { contextWindow: 625000 }, 'compactWindow 反算口径与 auto 相同')
    assert.deepEqual(fastInfo.context, autoInfo.context)
    assert.match(fastInfo.description, /opencode-go\/deepseek-v4\.1-flash-fast/u)

    assert.deepEqual(logs.warn, [])
    assert.equal(logs.info.length, 3)
    assert.match(logs.info[2], /^auto-fast: 已注册路由 auto-fast\/auto-fast（Auto Fast）→ commandcode\/deepseek\/deepseek-v4\.1-flash-fast → opencode-go\/deepseek-v4\.1-flash-fast → payg\/DeepSeek-V4\.1-flash …\(\+1\)；重试: 每路由最多 5 次/u)
  })

  it('config.name 只改 auto 的显示名；auto-fast 默认名不跟着串（固定 Auto Fast）', async () => {
    const { ctx, registered } = makeFakeCtx()
    apply(ctx, { routes: PROFILE_ROUTES, name: '我的聚合模型', compactWindow: 500000 })
    const adapter = registered[0].adapter
    assert.equal((await adapter.listModels('auto'))[0].name, '我的聚合模型')
    assert.equal((await adapter.resolveModel('auto', 'auto')).name, '我的聚合模型')
    assert.equal((await adapter.listModels('auto-fast'))[0].name, 'Auto Fast')
    assert.equal((await adapter.resolveModel('auto-fast', 'auto-fast')).name, 'Auto Fast')
  })
})

describe('auto-fast: 路由、重试与档位继承', () => {
  it('订阅两跳用 fast 模型，payg 与官方两跳与 auto 逐项相同；auto 仍走原链，日志前缀各自可辨', async () => {
    const calls = []
    const llmStream = async function* stream(options) {
      calls.push({ provider: options.provider, model: options.model })
      if (options.provider === 'commandcode' || options.provider === 'opencode-go' || options.provider === 'payg') {
        yield chunk.finishError('SERVER', 'boom', 500)
        return
      }
      yield* successScript('from official')
    }
    const { ctx, registered, routes: webRoutes, logs } = makeFakeCtx({ llmStream })
    apply(ctx, { routes: PROFILE_ROUTES, retry: { maxRetries: 0 }, quota: { enabled: false } })
    const adapter = registered[0].adapter

    const fastResult = await drain(adapter.stream(autoFastRecord()))
    assert.equal(fastResult.thrown, undefined)
    assert.deepEqual(fastResult.chunks, successScript('from official'))
    const fastCalls = calls.splice(0)
    assert.deepEqual(fastCalls, [
      { provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast' },
      { provider: 'opencode-go', model: 'deepseek-v4.1-flash-fast' },
      { provider: 'payg', model: 'DeepSeek-V4.1-flash' },
      { provider: 'deepseek-official', model: 'deepseek-flash' },
    ])
    assert.equal(logs.warn.length, 3, '三条失败各一条切换 warn')
    assert.ok(logs.warn.every((line) => line.startsWith('auto-fast: ')), logs.warn.join('\n'))
    assert.ok(logs.warn.some((line) => line.startsWith('auto-fast: 第 2 条路由 opencode-go/deepseek-v4.1-flash-fast 失败')))

    const autoResult = await drain(adapter.stream(autoRecord()))
    assert.equal(autoResult.thrown, undefined)
    assert.deepEqual(autoResult.chunks, successScript('from official'))
    assert.deepEqual(calls, [
      { provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast' },
      { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
      { provider: 'payg', model: 'DeepSeek-V4.1-flash' },
      { provider: 'deepseek-official', model: 'deepseek-flash' },
    ], 'auto 的链与模型 id 保持改前原样（opencode-go 仍是普通版）')
    assert.deepEqual(fastCalls.slice(2), calls.slice(2), '非订阅两跳完全相同')
    assert.ok(logs.warn.slice(3).every((line) => line.startsWith('auto: ')), 'auto 的日志前缀与原行为一致')
    assert.ok(!logs.warn.slice(3).some((line) => line.startsWith('auto-fast: ')))

    const endpoint = findRoute(webRoutes, ROUTES_PATH).handler
    const autoView = invoke(endpoint, ROUTES_PATH).json
    assert.equal(autoView.provider, 'auto')
    assert.equal(autoView.model, 'auto')
    assert.equal(autoView.name, 'Auto')
    assert.deepEqual(autoView.chain.map((item) => item.label), PROFILE_ROUTES.map((route) => `${route.provider}/${route.model}`))
    assert.equal(autoView.total, 4, 'auto 的 ring 只记 auto 自己那一次请求的 4 次尝试')
    assert.ok(autoView.routes.every((record) => record.provider !== 'opencode-go' || record.model === 'deepseek-v4.1-flash'))

    const fastView = invoke(endpoint, `${ROUTES_PATH}?entry=auto-fast`).json
    assert.equal(fastView.provider, 'auto-fast')
    assert.equal(fastView.model, 'auto-fast')
    assert.equal(fastView.name, 'Auto Fast')
    assert.deepEqual(fastView.chain.map((item) => item.label), [
      'commandcode/deepseek/deepseek-v4.1-flash-fast',
      'opencode-go/deepseek-v4.1-flash-fast',
      'payg/DeepSeek-V4.1-flash',
      'deepseek-official/deepseek-flash',
    ])
    assert.equal(fastView.total, 4, 'fast 自己的 ring 独立记账，不与 auto 的 4 条混在一起')
    assert.deepEqual(fastView.routes.map((record) => `${record.provider}/${record.model}`), [
      'commandcode/deepseek/deepseek-v4.1-flash-fast',
      'opencode-go/deepseek-v4.1-flash-fast',
      'payg/DeepSeek-V4.1-flash',
      'deepseek-official/deepseek-flash',
    ])
    assert.equal(fastView.calls.length, 1, '一次请求分组为一条回退路径')
    assert.equal(invoke(endpoint, `${ROUTES_PATH}?entry=nope`).status, 400, '未知入口不静默拿 auto 的数据冒充')
  })

  it('沿用同一套路由内重试：瞬时错误先在 fast 路由原地重试，日志带 auto-fast 前缀', async () => {
    const attempts = []
    const llmStream = async function* stream(options) {
      attempts.push(`${options.provider}/${options.model}`)
      if (attempts.length === 1) {
        yield chunk.finishError('SERVER', 'boom', 500)
        return
      }
      yield* successScript('retried')
    }
    const { ctx, registered, logs } = makeFakeCtx({ llmStream })
    apply(ctx, { routes: PROFILE_ROUTES, retry: { maxRetries: 1, backoff: { initialDelayMs: 1, maxDelayMs: 2, jitterRatio: 0 } }, quota: { enabled: false } })
    const result = await drain(registered[0].adapter.stream(autoFastRecord()))
    assert.equal(result.thrown, undefined)
    assert.deepEqual(result.chunks, successScript('retried'))
    assert.deepEqual(attempts, ['commandcode/deepseek/deepseek-v4.1-flash-fast', 'commandcode/deepseek/deepseek-v4.1-flash-fast'], '重试仍用同一条 fast 路由')
    assert.ok(logs.warn.some((line) => line.startsWith('auto-fast: 第 1 条路由 commandcode/deepseek/deepseek-v4.1-flash-fast 第 1 次尝试失败')))
    assert.ok(logs.warn.some((line) => line.includes('后重试')))
  })

  it('推理档位同规则：默认档不留 reasoningEffort，max 档逐条取该 fast 路由最高档', async () => {
    const seen = []
    const llmStream = async function* stream(options) {
      seen.push({ provider: options.provider, model: options.model, hasEffort: Object.hasOwn(options, 'reasoningEffort'), value: options.reasoningEffort })
      yield* successScript('ok')
    }
    const { ctx, registered } = makeFakeCtx({ llmStream })
    ctx.llm.resolveModelInfo = async (provider, model) => ({
      provider, id: model, name: model, context: { contextWindow: 1000000 },
      reasoning: { efforts: ['off', 'low', 'high', 'max'].map((id) => ({ id, name: id })) },
    })
    apply(ctx, { routes: PROFILE_ROUTES, compactWindow: 500000, quota: { enabled: false } })
    const adapter = registered[0].adapter
    await drain(adapter.stream(autoFastRecord()))
    await drain(adapter.stream({ ...autoFastRecord(), reasoningEffort: 'max' }))
    await drain(adapter.stream({ ...autoFastRecord(), reasoningEffort: 'high' }))
    assert.deepEqual(seen[0], { provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast', hasEffort: false, value: undefined }, '默认档一个档位都不写')
    assert.deepEqual(seen[1], { provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast', hasEffort: true, value: 'max' }, 'max 档取该路由声明的最高档')
    assert.equal(seen[2].hasEffort, false, '会话残留的旧档位名(high)不当 max 透传')
  })
})

describe('auto-fast: 与 auto 共享冷却与额度状态、日志缓冲各自独立', () => {
  it('auto-fast 的订阅额度失败触发冷却后，auto 的下一次请求也跳过该 provider；两个入口的 ring 互不污染', async () => {
    const originalFetch = globalThis.fetch
    let fetchCalls = 0
    globalThis.fetch = async () => { fetchCalls += 1; throw new Error('测试禁止真实网络') }
    try {
      const calls = []
      const llmStream = async function* stream(options) {
        calls.push(`${options.provider}/${options.model}`)
        if (options.provider === 'commandcode') {
          yield chunk.finishError('PI_AI_ERROR', `{"error":{"message":"insufficient_user_quota"}}`, 402)
          return
        }
        yield* successScript(`ok-${options.provider}`)
      }
      const { ctx, registered, routes: webRoutes, logs } = makeFakeCtx({ llmStream })
      apply(ctx, { routes: PROFILE_ROUTES })
      const adapter = registered[0].adapter
      const endpoint = findRoute(webRoutes, ROUTES_PATH).handler
      assert.equal(invoke(endpoint, ROUTES_PATH).json.total, 0, '发请求前 auto 日志为空')
      assert.equal(invoke(endpoint, `${ROUTES_PATH}?entry=auto-fast`).json.total, 0, '发请求前 auto-fast 日志为空')

      const first = await drain(adapter.stream(autoFastRecord()))
      assert.equal(first.thrown, undefined)
      assert.deepEqual(first.chunks, successScript('ok-opencode-go'))
      assert.deepEqual(calls, ['commandcode/deepseek/deepseek-v4.1-flash-fast', 'opencode-go/deepseek-v4.1-flash-fast'], '402 不重试，直接切到 opencode-go 的 fast 版')
      await new Promise((resolve) => setTimeout(resolve, 5))

      const fastView = invoke(endpoint, `${ROUTES_PATH}?entry=auto-fast`).json
      assert.equal(fastView.ordering.cooldown.length, 1, '共享的冷却表里有一条')
      assert.equal(fastView.ordering.cooldown[0].provider, 'commandcode')
      assert.equal(fastView.ordering.cooldown[0].source, 'gate')
      assert.deepEqual(fastView.routes.map((record) => [record.provider, record.model]), [
        ['commandcode', 'deepseek/deepseek-v4.1-flash-fast'],
        ['opencode-go', 'deepseek-v4.1-flash-fast'],
      ])
      assert.ok(logs.warn.some((line) => line.startsWith('auto-fast: 第 1 条路由 commandcode/deepseek/deepseek-v4.1-flash-fast 失败')), '适配器日志带 auto-fast 前缀')
      assert.ok(logs.warn.some((line) => line.startsWith('auto: commandcode 报了额度错误')), '冷却由共享的宿主逻辑记录')
      assert.equal(fetchCalls, 0, '全程没有真实网络请求')

      const second = await drain(adapter.stream(autoRecord()))
      assert.equal(second.thrown, undefined)
      assert.deepEqual(second.chunks, successScript('ok-opencode-go'))
      assert.deepEqual(calls.slice(2), ['opencode-go/deepseek-v4.1-flash'], '冷却在 auto-fast 上记下，auto 也跳过 commandcode；auto 自身仍用普通版')

      const autoView = invoke(endpoint, ROUTES_PATH).json
      assert.equal(autoView.ordering.cooldown.length, 1, '默认视图看到同一张共享冷却表')
      assert.equal(autoView.ordering.cooldown[0].provider, 'commandcode')
      assert.equal(autoView.total, 1, 'auto 的 ring 只有 auto 自己那一次成功记录')
      assert.deepEqual(autoView.routes.map((record) => [record.provider, record.model]), [['opencode-go', 'deepseek-v4.1-flash']])
      assert.equal(invoke(endpoint, `${ROUTES_PATH}?entry=auto-fast`).json.total, 2, 'fast 的 ring 仍是自己那两条尝试')
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('auto-fast: 真品 LlmRuntime 契约', () => {
  it('门面同一对象持有两个入口：目录/解析通过真品校验，跨入口历史 replayState 不被外层剥掉，实际调用命中 fast 链', async () => {
    const ctx = new Context()
    const llm = new LlmRuntime(ctx)
    const seen = []
    class Recorder extends LlmAdapter {
      async *stream(options) {
        seen.push({ provider: options.provider, model: options.model })
        yield* successScript('ok')
      }
    }
    llm.registerAdapter(['commandcode', 'opencode-go', 'payg', 'deepseek-official'], new Recorder())
    const shared = { llm, modelName: 'unused', logger: noopLogger, resolveContextWindow: async () => 4096, sleep: async () => true }
    const autoDelegate = new AutoAdapter({ ...shared, routes: PROFILE_ROUTES, modelName: 'Auto' })
    const fastDelegate = new AutoAdapter({
      ...shared, routes: toFastRoutes(PROFILE_ROUTES), modelName: DEFAULT_FAST_MODEL_NAME,
      modelId: AUTO_FAST_MODEL, groupName: AUTO_FAST_GROUP_NAME, logPrefix: AUTO_FAST_PROVIDER,
    })
    const entryAdapter = new AutoEntryAdapter([[AUTO_PROVIDER, autoDelegate], [AUTO_FAST_PROVIDER, fastDelegate]])
    const handle = llm.registerAdapter([AUTO_PROVIDER, AUTO_FAST_PROVIDER], entryAdapter)

    const providers = llm.listProviders()
    assert.deepEqual(providers.slice(-2), [{ id: 'auto', name: 'Auto' }, { id: 'auto-fast', name: 'Auto Fast' }])
    const models = await llm.listModels('auto-fast')
    assert.equal(models.length, 1)
    assert.equal(models[0].provider, 'auto-fast')
    assert.equal(models[0].id, 'auto-fast')
    assert.equal(models[0].name, 'Auto Fast')
    assert.deepEqual(models[0].inputModalities, ['text', 'image'])
    const info = await llm.resolveModelInfo('auto-fast', 'auto-fast')
    assert.equal(info.provider, 'auto-fast')
    assert.equal(info.id, 'auto-fast')
    assert.equal(info.name, 'Auto Fast')
    assert.deepEqual(info.reasoning, { efforts: [{ id: 'max', name: 'max' }] })
    assert.deepEqual(info.context, { contextWindow: 4096 })
    const autoInfo = await llm.resolveModelInfo('auto', 'auto')
    assert.equal(autoInfo.provider, 'auto')
    assert.equal(autoInfo.name, 'Auto')

    const chunks = []
    for await (const item of llm.stream({ ...autoFastRecord() })) chunks.push(item)
    assert.deepEqual(chunks, successScript('ok'))
    assert.deepEqual(seen, [{ provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast' }])

    const history = {
      role: 'assistant', content: [{ type: 'text', text: 'earlier' }],
      source: {
        kind: 'model', provider: AUTO_PROVIDER, model: AUTO_MODEL,
        replayState: { version: 2, response: { provider: 'commandcode', model: 'deepseek/deepseek-v4.1-flash-fast' }, blocks: [{ type: 'text', text: 'earlier' }] },
      },
    }
    const request = { provider: AUTO_FAST_PROVIDER, model: AUTO_FAST_MODEL, messages: [history] }
    assert.equal(llm.forAdapter(request, entryAdapter), request, 'auto 产出的历史接到 auto-fast 时仍是同一适配器 ⇒ replayState 原样保留')
    const reverse = { provider: AUTO_PROVIDER, model: AUTO_MODEL, messages: [{ ...history, source: { ...history.source, provider: AUTO_FAST_PROVIDER, model: AUTO_FAST_MODEL } }] }
    assert.equal(llm.forAdapter(reverse, entryAdapter), reverse, '反方向同理')

    handle()
    assert.deepEqual(llm.listProviders().map((provider) => provider.id), ['commandcode', 'opencode-go', 'payg', 'deepseek-official'], '一次注销同时收回 auto 与 auto-fast，不留死路由')
  })
})
