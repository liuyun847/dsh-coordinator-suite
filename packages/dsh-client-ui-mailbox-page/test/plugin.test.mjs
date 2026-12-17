/**
 * 信箱宿主半身(lib/plugin.js)的单测 —— **不启动 DSH**,用 mock ctx + mock 宿主依赖。
 *
 * 钉住的是宿主契约:
 *   1. 装配坐标:投影 key `mailbox`、四个工具名、两条路由、四个订阅(pre-step 必须 prepend);
 *   2. 工具行为:list 只给一行摘要且按从新到旧、read 正文完整不截断、reply 追加 model 消息并立刻落盘;
 *   3. 写通道:没有页面标记头一律 403;写完立刻 followup 投递;没有活着的 Agent 时退回 pending。
 *
 * 依赖注入的三个宿主函数全部是假的,所以这个文件在纯 node 下能跑:
 *   appendPluginRecord(写会话日志)/ createUserMessage(造用户消息)/ now(固定时钟)。
 *
 * 跑法:`node --test test/plugin.test.mjs`。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { RECORD_TYPE, isUnreplied, normalizeBoard } from '../lib/mailbox.js'
import {
  ATTACHMENT_PATH,
  NOTICE_KIND,
  PAGE_CLIENT_HEADER,
  PAGE_MARKER,
  PROJECTION_KEY,
  PUSH_KIND,
  ROUTE_PATH,
  TOOL_ASSIGN,
  TOOL_CREATE,
  TOOL_LIST,
  TOOL_NAMES,
  TOOL_READ,
  TOOL_REPLY,
  buildTitleRuntime,
  createMailbox,
} from '../lib/plugin.js'

// 2026-12-14:短标题生成的落盘日志写到**临时目录**,绝不往生产日志 <profile>/logs/mailbox-title.log 灌测试噪音
// (env 在第一次写日志时才读,所以 import 之后再设也来得及;见 lib/title-log.js 的 currentTitleLogPath)。
import { mkdtempSync as titleLogMkdtemp } from 'node:fs'
import { tmpdir as titleLogTmpdir } from 'node:os'
import { join as titleLogJoin } from 'node:path'
process.env.DSH_MAILBOX_TITLE_LOG = titleLogJoin(titleLogMkdtemp(titleLogJoin(titleLogTmpdir(), 'mailbox-titlelog-')), 'title.log')

/** 让 microtask / promise 链跑完(投影注册与派发都是异步的)。 */
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/**
 * 造一套 mock 宿主:会话日志 + agents 注册表 + 工具表 + 路由表 + 事件表。
 *
 * 日志语义与真宿主一致:**每条记录都是整块快照,折叠 = 最后一条赢**(stateOf 就按这个折)。
 * @param {{attachments?: object, agents?: object, subagents?: object}} [options] 可替换的服务。
 * @returns {object} 测试用的宿主把手。
 */
function createHarness(options = {}) {
  const logs = new Map()
  const tools = []
  const routes = []
  const projections = []
  const effects = []
  const handlers = new Map()
  const messages = []
  const sessions = new Map()
  let clock = 1733760000000

  const appendPluginRecord = (session, type, data) => {
    assert.equal(type, RECORD_TYPE, 'plugin record 类型必须固定')
    const list = logs.get(session.id) ?? []
    list.push(JSON.parse(JSON.stringify(data)))
    logs.set(session.id, list)
    return data
  }

  const createUserMessage = (input) => {
    const message = Object.freeze({ id: 'user-' + (messages.length + 1), ...input })
    messages.push(message)
    return message
  }

  const logger = {
    warnings: [],
    errors: [],
    warn(text) { this.warnings.push(String(text)) },
    error(text) { this.errors.push(String(text)) },
  }

  /** 会话日志 → 投影状态(最后一条赢)。 */
  const stateOf = (session) => {
    const list = logs.get(session?.id) ?? []
    return list.length === 0 ? { threads: [] } : list[list.length - 1]
  }

  const agents = options.agents ?? {
    rows: new Map(),
    get(id) { return this.rows.get(id) },
    list() { return [...this.rows.values()] },
  }
  const subagents = options.subagents ?? { listDescendants: async () => [] }
  const services = {
    tools: { register: (tool) => tools.push(tool) },
    sessionProjections: {
      register(definition) {
        projections.push(definition)
        return Promise.resolve({ stateOf })
      },
    },
    connection: {
      fetch: {
        register(route) {
          routes.push(route)
          return () => {}
        },
      },
    },
    sessions: {
      get(id) { return sessions.get(id) },
    },
    agents,
    subagents,
    ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
    // 2026-12-14:标题生成的 llm 服务(引擎从 options.titleDeps 进;llm 由 apply 里请求时取)
    ...(options.llm === undefined ? {} : { llm: options.llm }),
    ...(options.agentDefaultModel === undefined ? {} : { agentDefaultModel: options.agentDefaultModel }),
  }

  /** 造一个作用域上下文(只暴露 inject 要求的那些服务)。 */
  function scopeOf(names) {
    const scope = {
      logger,
      get: (name) => services[name],
      effect(fn, label) {
        const dispose = fn()
        effects.push({ label, dispose })
        return () => {}
      },
    }
    for (const name of names) if (services[name] !== undefined) scope[name] = services[name]
    return scope
  }

  const ctx = {
    logger,
    get: (name) => services[name],
    inject(names, callback) {
      // 与真 cordis 一致:服务不齐就**不调**回调(插件因此不会在每次状态切换时报未知服务)
      if (names.every((name) => services[name] !== undefined)) callback(scopeOf(names))
    },
    on(name, handler, opts) {
      const list = handlers.get(name) ?? []
      list.push({ handler, opts })
      handlers.set(name, list)
      return () => {}
    },
  }

  // 2026-12-14:挂载期的一次性修复要"插件挂载那一刻就已经活着"的会话,所以允许先把会话与板喂进去
  // (options.seed: [{id, board, header?, agent?}]),在 apply 之前登记。
  for (const entry of Array.isArray(options.seed) ? options.seed : []) {
    const seeded = addSession(entry.id, entry.header ?? {})
    if (entry.board !== undefined) logs.set(seeded.id, [JSON.parse(JSON.stringify(entry.board))])
    if (entry.agent !== false && agents.rows !== undefined) {
      agents.rows.set(seeded.id, { session: seeded, status: 'idle', followup: () => {} })
    }
  }
  // (标题相关用例从 options 传引擎进来;不传 = 纯 node 单测里没有引擎,标题走首行兜底)
  const mailbox = createMailbox({
    appendPluginRecord,
    createUserMessage,
    now: () => clock,
    ...(options.titleDeps === undefined ? {} : { titleDeps: options.titleDeps }),
  })
  mailbox.apply(ctx)

  /**
   * 登记一条会话(投影 stateOf 按 id 找日志,所以会话对象只要 id / seq / header 就够)。
   * @param {string} id 会话 id。
   * @param {object} [header] 会话头(子代理带 origin:'subagent' + parentSession)。
   * @returns {object} 会话。
   */
  function addSession(id, header = {}) {
    const session = { id, seq: 0, header }
    sessions.set(id, session)
    return session
  }

  return {
    mailbox, ctx, logger, tools, routes, projections, effects, handlers, messages, sessions, agents,
    addSession,
    setClock(value) { clock = value },
    nowClock: () => clock,
    stateOf,
    findTool(name) { return tools.find((tool) => tool.name === name) },
    routeOf(path) { return routes.find((route) => route.path === path) },
    handlersOf(name) { return (handlers.get(name) ?? []).map((entry) => entry.handler) },
    async settle() { await flush(); await flush() },
    /** 直接往会话日志里塞一块板(模拟"用户已经在页面上写过")。 */
    seed(session, board) { appendPluginRecord(session, RECORD_TYPE, board) },
    boardOf(session) { return normalizeBoard(stateOf(session)) },
  }
}

/** 造一条 POST 到写通道的页面请求(带标记头 + 同源 Origin)。 */
function pageRequest(body, headers = {}) {
  return new Request('http://127.0.0.1:20487' + ROUTE_PATH, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://127.0.0.1:20487',
      [PAGE_CLIENT_HEADER]: PAGE_MARKER,
      ...headers,
    },
    body: JSON.stringify(body),
  })
}

// ── 装配坐标 ──────────────────────────────────────────────────────────────

test('装配:投影 key 是 mailbox,五个工具名与 TOOL_NAMES 一致', async () => {
  const harness = createHarness()
  await harness.settle()
  assert.equal(PROJECTION_KEY, 'mailbox')
  assert.equal(harness.projections.length, 1)
  assert.equal(harness.projections[0].key, 'mailbox')
  const expected = [TOOL_LIST, TOOL_READ, TOOL_REPLY, TOOL_CREATE, TOOL_ASSIGN]
  assert.deepEqual(TOOL_NAMES, expected)
  assert.deepEqual(listNames(harness).slice().sort(), expected.slice().sort())
  assert.deepEqual(harness.tools.map((tool) => tool.name).sort(), expected.slice().sort())
})

/** 取工具名数组(给上面的断言用,避免重复写三遍)。 */
function listNames(harness) {
  return harness.tools.map((tool) => tool.name)
}

test('装配:两条路由的 path / methods / 请求体模式固定(GET 路由不能声明 streaming)', async () => {
  const harness = createHarness()
  await harness.settle()
  const write = harness.routeOf(ROUTE_PATH)
  assert.ok(write !== undefined, '缺 ' + ROUTE_PATH)
  assert.deepEqual(write.methods, ['GET', 'POST'])
  assert.equal(write.requestBody, 'buffered')
  const attachment = harness.routeOf(ATTACHMENT_PATH)
  assert.ok(attachment !== undefined, '缺 ' + ATTACHMENT_PATH)
  assert.deepEqual(attachment.methods, ['GET', 'HEAD', 'POST'])
  assert.equal(attachment.requestBody, 'buffered')
})

test('装配:四个订阅齐全,agent/pre-step 带 prepend:true(兜底注入要排在别的中间件前面)', async () => {
  const harness = createHarness()
  await harness.settle()
  for (const name of ['agent/pre-step', 'agent/status', 'subagent/end', 'agent/disposed']) {
    assert.equal(harness.handlersOf(name).length, 1, '缺订阅 ' + name)
  }
  const preStep = harness.handlers.get('agent/pre-step')[0]
  assert.equal(preStep.opts?.prepend, true)
})

test('工具 schema:reply 需要 threadId + text,list 三个可选参数、read 只要 threadId,create 是 items/messages 二选一 + 可选 title/at', async () => {
  const harness = createHarness()
  await harness.settle()
  const list = harness.findTool(TOOL_LIST)
  const read = harness.findTool(TOOL_READ)
  const reply = harness.findTool(TOOL_REPLY)
  const create = harness.findTool(TOOL_CREATE)
  assert.deepEqual(list.parameters.required, [])
  assert.deepEqual(Object.keys(list.parameters.properties), ['query', 'status', 'limit'])
  assert.deepEqual(read.parameters.required, ['threadId'])
  assert.deepEqual(reply.parameters.required, ['threadId', 'text'])
  assert.deepEqual(create.parameters.required, [])
  assert.deepEqual(Object.keys(create.parameters.properties), ['items', 'messages', 'title', 'at'])
  assert.deepEqual(create.parameters.properties.items.items.required, ['user_text', 'reply_text'])
  assert.deepEqual(create.parameters.properties.messages.items.properties.role.enum, ['user', 'assistant'])
  assert.deepEqual(create.parameters.properties.messages.items.required, ['role', 'text'])
  assert.equal(create.parameters.properties.title.maxLength, 120)
  assert.equal(create.parameters.properties.items.maxItems, 30)
  assert.equal(create.parameters.properties.messages.maxItems, 60)
  assert.equal(list.parameters.additionalProperties, false)
  for (const tool of [list, read, reply, create]) {
    assert.equal(typeof tool.description, 'string')
    assert.equal(tool.description.length > 20, true)
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
    assert.equal(tool.output.schema.type, 'object')
  }
})

test('工具文案精简后仍保留调用契约:二选一 / 上限 / 归档不算待回复 / 指派后果与只读核对', async () => {
  const harness = createHarness()
  await harness.settle()
  const list = harness.findTool(TOOL_LIST)
  const read = harness.findTool(TOOL_READ)
  const reply = harness.findTool(TOOL_REPLY)
  const create = harness.findTool(TOOL_CREATE)
  const assign = harness.findTool(TOOL_ASSIGN)
  // 主描述讲用途与后果;检索 / 上限等规则落在各自参数 description 里
  assert.match(list.description, /每串一行摘要/u)
  assert.match(list.description, /threadId/u)
  assert.match(list.description, /待回复/u)
  assert.match(list.description, /指派代理/u)
  assert.match(list.parameters.properties.query.description, /全部/u)
  assert.match(list.parameters.properties.query.description, /首行/u)
  assert.match(list.parameters.properties.limit.description, /默认 20,上限 40/u)
  assert.match(read.description, /不截断/u)
  assert.match(read.parameters.properties.threadId.description, /mailbox_list/u)
  assert.match(read.parameters.properties.threadId.description, /不要自己造/u)
  assert.match(reply.description, /已结/u)
  assert.match(reply.description, /解绑/u)
  assert.match(reply.parameters.properties.threadId.description, /mailbox_list \/ mailbox_read/u)
  assert.match(reply.parameters.properties.text.description, /20000/u)
  assert.match(create.description, /仅主会话/u)
  assert.match(create.description, /不要用它提问/u)
  assert.match(create.description, /初始已读/u)
  assert.match(create.description, /不算待回复/u)
  assert.match(create.description, /不触发未回复提醒/u)
  assert.match(create.description, /同内容重复调用返回已有串/u)
  for (const key of ['threadId', 'title', 'messageCount', 'link', 'thread']) assert.equal(create.description.includes(key), true, '归档返回字段 ' + key)
  const p = create.parameters.properties
  assert.match(p.items.description, /二选一/u)
  assert.match(p.items.description, /1–30 对/u)
  assert.match(p.items.description, /保留换行 \/ Markdown/u)
  assert.match(p.items.items.properties.user_text.description, /勿加前缀或改写/u)
  assert.match(p.items.items.properties.reply_text.description, /不要编造/u)
  assert.match(p.messages.description, /二选一/u)
  assert.match(p.messages.description, /user→assistant/u)
  assert.match(p.messages.description, /2–60 条/u)
  assert.match(p.title.description, /≤120 字符/u)
  assert.match(p.at.description, /毫秒时间戳/u)
  assert.match(p.at.description, /省略 = 当前时间/u)
  assert.match(assign.description, /仅主会话/u)
  assert.match(assign.description, /不回复/u)
  assert.match(assign.description, /running/u)
  assert.match(assign.description, /恢复提醒/u)
  assert.match(assign.description, /取并集/u)
  assert.match(assign.description, /同一代理同一时刻/u)
  assert.match(assign.description, /及时解绑/u)
  assert.match(assign.description, /局限/u)
  assert.match(assign.description, /\[\] 清空/u)
  assert.match(assign.parameters.properties.agents.description, /list_agents/u)
  assert.match(assign.parameters.properties.agents.description, /最多 16 个/u)
  assert.match(assign.parameters.properties.mode.description, /set\(默认/u)
  // 反膨胀护栏:五工具主描述 + 参数 description 的总字符数(精简前 3184)不得回升到预算外
  let total = 0
  for (const tool of [list, read, reply, create, assign]) {
    total += tool.description.length
    const walk = (schema) => {
      if (schema === null || typeof schema !== 'object') return
      if (typeof schema.description === 'string') total += schema.description.length
      for (const sub of Object.values(schema.properties ?? {})) walk(sub)
      if (schema.items) walk(schema.items)
    }
    walk(tool.parameters)
  }
  assert.equal(total <= 2300, true, '工具文案总字符数 ' + total + ' 应在精简后的预算内(原 3184)')
})
// ── 工具行为 ──────────────────────────────────────────────────────────────

test('mailbox_list:空信箱给一句人话,不报错', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const result = await harness.findTool(TOOL_LIST).execute({}, { agent: { session } })
  assert.match(result.summary, /信箱是空的/u)
  assert.deepEqual(result.threads, [])
})

test('mailbox_list:按从新到旧列出串,行尾带 threadId(回复时要用的那个)', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [
    { id: 'm-1-1111', subject: '老串', status: 'open', messages: [{ role: 'user', text: 'old', at: 1000 }] },
    { id: 'm-2-2222', subject: '新串', status: 'open', messages: [{ role: 'user', text: 'new', at: 2000 }] },
  ] })
  const result = await harness.findTool(TOOL_LIST).execute({}, { agent: { session } })
  assert.match(result.summary, /信箱:2 个串/u)
  const first = result.summary.indexOf('「新串」')
  const second = result.summary.indexOf('「老串」')
  assert.equal(first > 0, true)
  assert.equal(first < second, true, '新串要排在老串前面')
  assert.match(result.summary, /\[m-2-2222\]/u)
  assert.deepEqual(result.threads.map((thread) => thread.id), ['m-2-2222', 'm-1-1111'])
})

test('mailbox_list:query 走同一套搜索口径,status 默认只看未结', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [
    { id: 'm-1-1111', subject: '部署报错', status: 'open', messages: [{ role: 'user', text: 'nginx 502', at: 1000 }] },
    { id: 'm-2-2222', subject: '旧事', status: 'closed', messages: [{ role: 'user', text: '部署完了', at: 2000 }] },
  ] })
  const tool = harness.findTool(TOOL_LIST)
  const open = await tool.execute({ query: '部署' }, { agent: { session } })
  assert.deepEqual(open.threads.map((thread) => thread.id), ['m-1-1111'])
  const all = await tool.execute({ query: '部署', status: 'all' }, { agent: { session } })
  assert.deepEqual(all.threads.map((thread) => thread.id), ['m-2-2222', 'm-1-1111'])
})

test('mailbox_list:参数错了要一次列全(不让模型改一个试一次)', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const tool = harness.findTool(TOOL_LIST)
  await assert.rejects(() => tool.execute({ status: 'nope', limit: 0, oops: 1 }, { agent: { session } }), (error) => {
    assert.match(error.message, /未知参数 oops/u)
    assert.match(error.message, /status 只能是/u)
    assert.match(error.message, /limit 必须是正整数/u)
    return true
  })
})

test('mailbox_read:正文完整给,多长都不截断;带图列出张数与尺寸', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const long = '第 1 行\n' + '很长的正文'.repeat(500) + '\n最后一行'
  harness.seed(session, { threads: [{
    id: 'm-1-1111',
    subject: '长文',
    status: 'open',
    messages: [{
      role: 'user',
      text: long,
      at: 1000,
      images: [{
        attachmentId: 'sha256:' + 'a'.repeat(64),
        mediaType: 'image/png',
        bytes: 2048,
        width: 800,
        height: 600,
        name: 'shot.png',
      }],
    }],
  }] })
  const result = await harness.findTool(TOOL_READ).execute({ threadId: 'm-1-1111' }, { agent: { session } })
  assert.equal(result.summary.includes('很长的正文'.repeat(500)), true, '正文被截断了')
  assert.equal(result.summary.includes('最后一行'), true)
  assert.match(result.summary, /图片 1 张/u)
  assert.match(result.summary, /800×600/u)
  assert.equal(result.thread.messages[0].text, long)
})

test('mailbox_read:串不存在时报错并列出可选 id;参数校验单独报', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [{ id: 'm-1-1111', subject: '甲', status: 'open', messages: [{ role: 'user', text: 'x', at: 1 }] }] })
  const tool = harness.findTool(TOOL_READ)
  await assert.rejects(() => tool.execute({ threadId: 'm-404-0' }, { agent: { session } }), /没有这个串.*m-1-1111/u)
  await assert.rejects(() => tool.execute({}, { agent: { session } }), /需要 threadId/u)
  await assert.rejects(() => tool.execute({ threadId: 'm-1-1111', extra: 1 }, { agent: { session } }), /未知参数 extra/u)
})

test('mailbox_reply:往指定串追加一条 model 消息,立刻落盘,未回复状态随之消失', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [{ id: 'm-1-1111', subject: '为什么 502', status: 'open', messages: [{ role: 'user', text: '为什么 502', at: 1000 }] }] })
  const before = harness.boardOf(session)
  assert.equal(isUnreplied(before.threads[0]), true)

  const result = await harness.findTool(TOOL_REPLY).execute(
    { threadId: 'm-1-1111', text: '因为网关超时。\n分两步修:' },
    { agent: { session } },
  )
  assert.match(result.summary, /已回复到串「为什么 502」/u)
  const after = harness.boardOf(session)
  assert.equal(after.threads[0].messages.length, 2)
  assert.equal(after.threads[0].messages[1].role, 'model')
  assert.equal(after.threads[0].messages[1].text, '因为网关超时。\n分两步修:')
  assert.equal(isUnreplied(after.threads[0]), false)
  // 落盘:日志里必须多了一条整块快照
  assert.equal(harness.stateOf(session).threads.length, 1)
})

test('mailbox_reply:已结的串拒绝回复(结掉是用户的出口)', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [{ id: 'm-1-1111', subject: '甲', status: 'closed', messages: [{ role: 'user', text: 'x', at: 1 }] }] })
  await assert.rejects(
    () => harness.findTool(TOOL_REPLY).execute({ threadId: 'm-1-1111', text: '答' }, { agent: { session } }),
    /已结/u,
  )
})

test('mailbox_reply:正文为空 / 超长 / 缺 threadId 都被拒(不静默截断)', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [{ id: 'm-1-1111', subject: '甲', status: 'open', messages: [{ role: 'user', text: 'x', at: 1 }] }] })
  const tool = harness.findTool(TOOL_REPLY)
  await assert.rejects(() => tool.execute({ threadId: 'm-1-1111', text: '   ' }, { agent: { session } }), /需要 text/u)
  await assert.rejects(() => tool.execute({ text: '答' }, { agent: { session } }), /需要 threadId/u)
  await assert.rejects(
    () => tool.execute({ threadId: 'm-1-1111', text: 'x'.repeat(20001) }, { agent: { session } }),
    /最多 20000 个字符/u,
  )
})

test('四个工具都要求被一条 agent 会话调用(聊天页外的裸执行会明确报错)', async () => {
  const harness = createHarness()
  await harness.settle()
  const cases = [
    [TOOL_LIST, {}],
    [TOOL_READ, { threadId: 'm-1-1111' }],
    [TOOL_REPLY, { threadId: 'm-1-1111', text: 'x' }],
    [TOOL_CREATE, { items: [{ user_text: '问', reply_text: '答' }] }],
  ]
  for (const [name, args] of cases) {
    await assert.rejects(() => harness.findTool(name).execute(args, {}), /需要属于一条 agent 会话/u, name)
  }
})

// ── 写通道(页面 → 宿主) ──────────────────────────────────────────────────

test('写通道:没有页面标记头 → 403(别的页面不能往信箱里写)', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const route = harness.routeOf(ROUTE_PATH)
  const response = await route.fetch(pageRequest({ sessionId: session.id, op: 'create-thread', text: 'x' }, { [PAGE_CLIENT_HEADER]: '' }))
  assert.equal(response.status, 403)
  const body = await response.json()
  assert.equal(body.code, 'MAILBOX_PAGE_ONLY')
})

test('写通道:GET 读整块信箱(detailed 视图),不需要页面标记头', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.seed(session, { threads: [{ id: 'm-1-1111', subject: '甲', status: 'open', messages: [{ role: 'user', text: 'x', at: 1 }] }] })
  const route = harness.routeOf(ROUTE_PATH)
  const response = await route.fetch(new Request('http://127.0.0.1:20487' + ROUTE_PATH + '?sessionId=s-1'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.view.threads.length, 1)
  assert.equal(body.view.threads[0].messages.length, 1)
})

test('写通道:create-thread 落盘 + 立刻 followup 投递,回复链路随之可用', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const delivered = []
  harness.agents.rows.set('s-1', { session, status: 'idle', followup: (message) => delivered.push(message) })

  const route = harness.routeOf(ROUTE_PATH)
  const response = await route.fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '部署报 502,怎么办' }))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.delivered, true)
  assert.equal(delivered.length, 1)
  assert.equal(delivered[0].source.kind, NOTICE_KIND)
  assert.equal(delivered[0].content[0].type, 'text')
  assert.match(delivered[0].content[0].text, /部署报 502,怎么办/u)
  assert.equal(harness.boardOf(session).threads.length, 1)
})

test('写通道:没有活着的 Agent 时不报错,delivered=false,改动退回 pending 等下一次注入', async () => {
  const harness = createHarness()
  await harness.settle()
  harness.addSession('s-1')
  const route = harness.routeOf(ROUTE_PATH)
  const response = await route.fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '在吗' }))
  const body = await response.json()
  assert.equal(body.ok, true)
  assert.equal(body.delivered, false)
  assert.equal(body.delivery, 'pending')
  assert.equal(harness.mailbox.internals.pendingChanges.get('s-1').length, 1)
})

test('写通道:未知 op / 缺 sessionId / 会话不在线 分别给 400-400-404', async () => {
  const harness = createHarness()
  await harness.settle()
  harness.addSession('s-1')
  const route = harness.routeOf(ROUTE_PATH)
  assert.equal((await route.fetch(pageRequest({ sessionId: 's-1', op: 'nuke' }))).status, 400)
  assert.equal((await route.fetch(pageRequest({ op: 'create-thread', text: 'x' }))).status, 400)
  assert.equal((await route.fetch(pageRequest({ sessionId: 's-404', op: 'create-thread', text: 'x' }))).status, 404)
})

test('贴图通道:宿主没挂 attachments 时回 503 并说清原因(不是莫名其妙的 404)', async () => {
  const harness = createHarness()
  await harness.settle()
  const route = harness.routeOf(ATTACHMENT_PATH)
  const response = await route.fetch(new Request('http://127.0.0.1:20487' + ATTACHMENT_PATH
    + '?mediaType=image/png&name=a.png', {
    method: 'POST',
    headers: { origin: 'http://127.0.0.1:20487', [PAGE_CLIENT_HEADER]: PAGE_MARKER },
    body: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]),
  }))
  assert.equal(response.status, 503)
  const body = await response.json()
  assert.equal(body.code, 'MAILBOX_ATTACHMENT_UNAVAILABLE')
})

test('贴图通道:改了后缀的字节被拒绝(按文件头认格式),正常 PNG 存进 attachments 并回引用', async () => {
  const saved = []
  const harness = createHarness({
    attachments: {
      imageLimits: { mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'], maxImageBytes: 8 * 1024 * 1024 },
      async saveImages(items) {
        saved.push(items[0])
        return [{ attachmentId: 'sha256:' + 'b'.repeat(64), mediaType: items[0].mediaType, bytes: items[0].data.byteLength, width: 1, height: 1 }]
      },
      async readImage() { return { data: new Uint8Array(1) } },
    },
  })
  await harness.settle()
  harness.addSession('s-1')
  const route = harness.routeOf(ATTACHMENT_PATH)
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  const ok = await route.fetch(new Request('http://127.0.0.1:20487' + ATTACHMENT_PATH + '?mediaType=image/png&name=a.png&sessionId=s-1', {
    method: 'POST',
    headers: { origin: 'http://127.0.0.1:20487', [PAGE_CLIENT_HEADER]: PAGE_MARKER },
    body: png,
  }))
  assert.equal(ok.status, 200)
  const okBody = await ok.json()
  assert.equal(okBody.ok, true)
  assert.equal(okBody.attachment.attachmentId, 'sha256:' + 'b'.repeat(64))
  assert.equal(saved.length, 1)

  const mismatch = await route.fetch(new Request('http://127.0.0.1:20487' + ATTACHMENT_PATH + '?mediaType=image/jpeg&name=a.jpg&sessionId=s-1', {
    method: 'POST',
    headers: { origin: 'http://127.0.0.1:20487', [PAGE_CLIENT_HEADER]: PAGE_MARKER },
    body: png,
  }))
  assert.equal(mismatch.status, 415)
  assert.equal((await mismatch.json()).code, 'MAILBOX_IMAGE_TYPE_MISMATCH')
})

test('推给主会话的两条用户消息用两个不同的 source.kind(排障与前端折叠都靠它区分)', async () => {
  const harness = createHarness()
  await harness.settle()
  assert.equal(NOTICE_KIND, 'mailbox')
  assert.equal(PUSH_KIND, 'mailbox-unreplied')
  assert.notEqual(NOTICE_KIND, PUSH_KIND)
})

// ── 短标题生成(2026-12-14) ───────────────────────────────────────────────

/**
 * 造一个假引擎(plugin.js 只认 {BlockAssembler, generate, llm, defaultRoute} 这几个键)。
 * @param {{ok: boolean, title?: string, reason?: string}} result generate 的返回值。
 * @param {{gate?: Promise<void>}} [options] gate = 卡住 generate 直到放行(测"不阻塞回执")。
 * @returns {object} 引擎(带 calls 数组)。
 */
function fakeEngine(result, options = {}) {
  const calls = []
  return {
    calls,
    BlockAssembler: function BlockAssembler() {
      return { push() {}, blocks: () => [], finish: { kind: 'stop' } }
    },
    async generate(deps, request) {
      calls.push({ deps, request })
      if (options.gate !== undefined) await options.gate
      return result
    },
  }
}

/** 一个够用的假 llm 服务(requestTitle 只负责把它递给引擎)。 */
function fakeLlmService() {
  return { prepareCall: async () => ({ config: {}, async *stream() {} }) }
}

/** 造一条 request/header 事件(会话"实际用过"的路由就从这里读)。 */
function headerEvent(provider, model) {
  return { type: 'request/header', data: { header: { config: { provider, model } } } }
}

test('短标题①:引擎没装配(纯 node,没有 llm)→ 新串立刻标 fallback + titleError=engine-missing,建串照样成功', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const response = await harness.routeOf(ROUTE_PATH).fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '部署脚本报 502' }))
  const body = await response.json()
  assert.equal(body.ok, true, '标题起不来绝不能影响建串')
  const thread = harness.boardOf(session).threads[0]
  assert.equal(thread.title, '部署脚本报 502', '兜底 = 正文首行')
  assert.equal(thread.titleSource, 'fallback')
  assert.equal(thread.titleError, 'engine-missing', '失败原因跟着串走,不静默')
})

test('短标题②:引擎在但取不到路由(没有 request/header、也没有默认模型)→ fallback + no-route', async () => {
  const engine = fakeEngine({ ok: true, title: '不该用到' })
  const harness = createHarness({ titleDeps: engine, llm: fakeLlmService() })
  await harness.settle()
  const session = harness.addSession('s-1')
  await harness.routeOf(ROUTE_PATH).fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '为什么报 502' }))
  const thread = harness.boardOf(session).threads[0]
  assert.equal(engine.calls.length, 0, '没有路由就不该发网络请求')
  assert.equal(thread.titleSource, 'fallback')
  assert.equal(thread.titleError, 'no-route')
})

test('短标题③:生成成功 → titleSource=generated、title 是模型给的、失败原因被清掉;路由与全文都对', async () => {
  const engine = fakeEngine({ ok: true, title: '部署 502 排查' })
  const harness = createHarness({ titleDeps: engine, llm: fakeLlmService() })
  await harness.settle()
  const session = harness.addSession('s-1')
  session.events = [headerEvent('payg', 'DeepSeek-V4.1-flash')]
  await harness.routeOf(ROUTE_PATH).fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '部署脚本报 502\n日志里是网关超时' }))
  await harness.settle()
  const thread = harness.boardOf(session).threads[0]
  assert.equal(thread.title, '部署 502 排查')
  assert.equal(thread.titleSource, 'generated')
  assert.equal(Object.hasOwn(thread, 'titleError'), false, '成功之后不该留着失败原因')
  assert.equal(engine.calls.length, 1)
  assert.equal(engine.calls[0].request.detail, '部署脚本报 502\n日志里是网关超时', '送给模型的是全文,不是摘要')
  assert.equal(engine.calls[0].request.provider, 'payg', '路由取自会话最近一次请求头')
  assert.equal(engine.calls[0].request.model, 'DeepSeek-V4.1-flash')
  assert.equal(engine.calls[0].deps.createUserMessage !== undefined, true, '引擎要能造独立的用户消息')
  assert.equal(thread.subject, '部署脚本报 502', '**主题不被覆盖**:标题是另一个字段')
})

test('短标题④:用户手填了主题 → 一次引擎都不调(手填是最高优先级)', async () => {
  const engine = fakeEngine({ ok: true, title: '不该用到' })
  const harness = createHarness({ titleDeps: engine, llm: fakeLlmService() })
  await harness.settle()
  const session = harness.addSession('s-1')
  session.events = [headerEvent('p', 'm')]
  await harness.routeOf(ROUTE_PATH).fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', subject: '我自己起的名字', text: '正文' }))
  await harness.settle()
  assert.equal(engine.calls.length, 0)
  const thread = harness.boardOf(session).threads[0]
  assert.equal(thread.subject, '我自己起的名字')
  for (const key of ['title', 'titleSource', 'titleError']) assert.equal(Object.hasOwn(thread, key), false, '不该有 ' + key)
})

test('短标题⑤:生成失败 → 标题退回正文首行、titleSource=fallback、titleError 记真实原因', async () => {
  const engine = fakeEngine({ ok: false, reason: 'max-tokens' })
  const harness = createHarness({ titleDeps: engine, llm: fakeLlmService() })
  await harness.settle()
  const session = harness.addSession('s-1')
  session.events = [headerEvent('p', 'm')]
  await harness.routeOf(ROUTE_PATH).fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '一个字都回不出来的那种\n第二行' }))
  await harness.settle()
  const thread = harness.boardOf(session).threads[0]
  assert.equal(thread.title, '一个字都回不出来的那种')
  assert.equal(thread.titleSource, 'fallback')
  assert.equal(thread.titleError, 'max-tokens')
})

test('短标题⑥:不阻塞回执 —— 引擎还没吐字,HTTP 响应已经回来了(页面显示"生成中")', async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const engine = fakeEngine({ ok: true, title: '迟到的短标题' }, { gate })
  const harness = createHarness({ titleDeps: engine, llm: fakeLlmService() })
  await harness.settle()
  const session = harness.addSession('s-1')
  session.events = [headerEvent('p', 'm')]
  const response = await harness.routeOf(ROUTE_PATH).fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '正文' }))
  assert.equal(response.status, 200, '回执不等标题')
  assert.equal(harness.boardOf(session).threads[0].titleSource, 'pending')
  release()
  await harness.settle()
  const thread = harness.boardOf(session).threads[0]
  assert.equal(thread.title, '迟到的短标题')
  assert.equal(thread.titleSource, 'generated')
})

test('短标题⑦:往串里追加消息**不**再触发一次生成(主题不该每聊一句就换名字)', async () => {
  const engine = fakeEngine({ ok: true, title: '生成的标题' })
  const harness = createHarness({ titleDeps: engine, llm: fakeLlmService() })
  await harness.settle()
  const session = harness.addSession('s-1')
  session.events = [headerEvent('p', 'm')]
  await harness.routeOf(ROUTE_PATH).fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '第一句' }))
  await harness.settle()
  const threadId = harness.boardOf(session).threads[0].id
  await harness.routeOf(ROUTE_PATH).fetch(pageRequest({ sessionId: 's-1', op: 'append-message', threadId, text: '再问一句' }))
  await harness.settle()
  assert.equal(engine.calls.length, 1, '只有建串那一次')
  assert.equal(harness.boardOf(session).threads[0].title, '生成的标题')
})

test('短标题⑧:迟到的结果不覆盖已经生成的标题(titleStillPending 把它挡掉)', () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  const internals = harness.mailbox.internals
  harness.seed(session, { threads: [{ id: 'm-1-1111', subject: '甲', status: 'open', title: '已有标题', titleSource: 'generated', messages: [{ role: 'user', text: 'x', at: 1 }] }] })
  assert.equal(internals.titleStillPending(session, 'm-1-1111'), false)
  const written = internals.writeTitle(session, 'm-1-1111', '迟到的旧标题', 'generated', '')
  assert.equal(written, false, '内容没变也不写')
  // 串不存在:不写、不复活
  assert.equal(internals.writeTitle(session, 'm-404-0000', 'x', 'generated', ''), false)
})

test('短标题⑨:buildTitleRuntime 的键名契约(generate 才是对的,generateTitle 不算)', () => {
  const BlockAssembler = function BlockAssembler() {}
  const generate = async () => ({ ok: true, title: 'x' })
  const engine = buildTitleRuntime({ BlockAssembler, generate }, { createUserMessage: () => ({}), llm: () => undefined })
  assert.equal(typeof engine?.generate, 'function', '⚠ 键名必须是 generate(requestTitle 只认它)')
  assert.equal(engine.BlockAssembler, BlockAssembler)
  assert.equal(typeof engine.llm, 'function')
  assert.equal(engine.llm(), undefined)
  assert.equal(engine.defaultRoute(), undefined)
  // 键名写错(generateTitle)或者缺件 → 整体不可用(而不是悄悄退化)
  assert.equal(buildTitleRuntime({ BlockAssembler, generateTitle: generate }, { createUserMessage: () => ({}) }), undefined)
  assert.equal(buildTitleRuntime({ generate }, { createUserMessage: () => ({}) }), undefined)
  assert.equal(buildTitleRuntime({ BlockAssembler, generate }, {}), undefined, '缺 createUserMessage 也不成')
})

test('短标题⑩:生成结果回写是**一次独立 commit**(投影帧因此能推给页面),来源是 fallback→generated', async () => {
  const engine = fakeEngine({ ok: true, title: '生成标题' })
  const harness = createHarness({ titleDeps: engine, llm: fakeLlmService() })
  await harness.settle()
  const session = harness.addSession('s-1')
  session.events = [headerEvent('p', 'm')]
  const logsBefore = harness.stateOf(session)
  await harness.routeOf(ROUTE_PATH).fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '正文' }))
  await harness.settle()
  const after = harness.stateOf(session)
  assert.notEqual(after, logsBefore, '写回必须落一条新记录(投影才看得到)')
  assert.equal(after.threads[0].titleSource, 'generated')
  assert.equal(after.threads[0].title, '生成标题')
})

test('短标题⑪:挂载时收尾**上一次进程**留下的 pending(否则页面上「生成中」角标永不消失)', async () => {
  const harness = createHarness({
    seed: [{
      id: 's-old',
      board: {
        threads: [{
          id: 'm-1-0000',
          subject: '老串首行',
          title: '老串首行',
          titleSource: 'pending',
          status: 'open',
          createdAt: 1000,
          updatedAt: 1000,
          messages: [{ id: 'msg-1', role: 'user', text: '老串首行\n细节', at: 1000 }],
        }],
      },
    }],
  })
  await harness.settle()
  const session = harness.addSession('s-old')
  const thread = harness.boardOf(session).threads[0]
  assert.equal(thread.titleSource, 'fallback', 'pending 收成 fallback')
  assert.equal(thread.titleError, 'stale-pending', '原因写清楚:上次进程没等到标题')
  assert.equal(thread.title, '老串首行', '标题仍是首行兜底')
  // 已经 generated 的串不动
  const clean = createHarness({
    seed: [{
      id: 's-ok',
      board: { threads: [{ id: 'm-1-0000', subject: '甲', title: '生成好的', titleSource: 'generated', status: 'open', createdAt: 1, updatedAt: 1, messages: [{ id: 'msg-1', role: 'user', text: '甲', at: 1 }] }] },
    }],
  })
  await clean.settle()
  const okSession = clean.addSession('s-ok')
  assert.equal(clean.boardOf(okSession).threads[0].titleSource, 'generated')
  assert.equal(Object.hasOwn(clean.boardOf(okSession).threads[0], 'titleError'), false)
})

// ── 2026-12-15:写通道 createTask:true(「创建任务」按钮)────────────────────

test('写通道:createTask:true 进消息记录 + 进 notice 指令;普通写不带,模型 mailbox_reply 也没有这个参数', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const delivered = []
  harness.agents.rows.set('s-1', { session, status: 'idle', followup: (message) => delivered.push(message) })
  const route = harness.routeOf(ROUTE_PATH)
  await route.fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '第一条新串', createTask: true }))
  assert.equal(harness.boardOf(session).threads[0].messages[0].createTask, true)
  assert.match(delivered[0].content[0].text, /taskboard_upsert/u)
  const threadId = harness.boardOf(session).threads[0].id
  await route.fetch(pageRequest({ sessionId: 's-1', op: 'append-message', threadId, text: '追加一句', createTask: true }))
  assert.equal(harness.boardOf(session).threads[0].messages[1].createTask, true)
  assert.match(delivered[1].content[0].text, /taskboard_upsert/u)
  await route.fetch(pageRequest({ sessionId: 's-1', op: 'append-message', threadId, text: '普通一句' }))
  assert.equal('createTask' in harness.boardOf(session).threads[0].messages[2], false)
  assert.equal(delivered[2].content[0].text.includes('taskboard_upsert'), false)
  // 回复工具的参数表仍然固定:模型不能用 mailbox_reply 带 createTask 改消息语义
  assert.equal(Object.hasOwn(harness.findTool(TOOL_REPLY).parameters.properties, 'createTask'), false)
})

// ── 2026-12-17:主会话归档写新串 mailbox_create_thread ─────────────────────────

test('mailbox_create_thread:单条 items → 落盘成新串(user→model)、带归档来源、自动短标题生成后回写、不通知不唤醒', async () => {
  const engine = fakeEngine({ ok: true, title: '网关超时排查' })
  const harness = createHarness({ titleDeps: engine, llm: fakeLlmService() })
  await harness.settle()
  const session = harness.addSession('s-1')
  session.events = [headerEvent('auto', 'auto')]
  const delivered = []
  harness.agents.rows.set('s-1', { session, status: 'idle', followup: (message) => delivered.push(message) })
  const tool = harness.findTool(TOOL_CREATE)
  const userText = '部署脚本报 502,怎么办?\n日志:上游超时'
  const replyText = '是网关超时。\n\n```bash\ncurl -v http://127.0.0.1/health\n```\n\n> 先确认上游存活'
  const result = await tool.execute({ items: [{ user_text: userText, reply_text: replyText }] }, { agent: { session } })
  assert.equal(result.created, true)
  assert.equal(result.duplicate, false)
  assert.equal(result.threadId, result.thread.id)
  assert.match(result.threadId, /^m-1-\d{4}$/u)
  assert.equal(result.messageCount, 2)
  assert.equal(result.createdAt, harness.nowClock())
  assert.equal(result.updatedAt, harness.nowClock())
  assert.equal(result.thread.unreplied, false)
  assert.equal(result.thread.lastRole, 'model')
  assert.equal(result.title, '部署脚本报 502,怎么办?', '自动标题生成中先显示首条用户输入首行兜底')
  assert.equal(result.thread.titleSource, 'pending')
  assert.match(result.link, /信箱页签/u)
  assert.equal(result.link.includes(result.threadId), true)
  const committed = harness.stateOf(session).threads[0]
  assert.deepEqual(committed.messages.map((m) => [m.role, m.text]), [['user', userText], ['model', replyText]], '多行 / 代码块 / 引用原样保留')
  assert.equal(committed.messages[0].id === committed.messages[1].id, false)
  assert.deepEqual(committed.messages.map((m) => m.at), [harness.nowClock(), harness.nowClock()])
  assert.equal(committed.createdAt, harness.nowClock())
  assert.equal(committed.updatedAt, harness.nowClock())
  assert.equal(committed.status, 'open')
  assert.equal(committed.metadata.source, 'main-session-archive')
  assert.equal(committed.metadata.sessionId, 's-1')
  assert.equal(committed.metadata.timeSource, 'clock')
  assert.match(committed.metadata.contentHash, /^[0-9a-f]{64}$/u)
  assert.equal(committed.metadata.contentHash.length, 64)
  assert.equal(Object.hasOwn(committed, 'titleError'), false)
  assert.equal(delivered.length, 0, '归档不是用户来信:不 followup、不唤醒主会话')
  assert.equal(harness.mailbox.internals.pendingChanges.get('s-1'), undefined)
  // 标题是异步旁路:先把串落盘并返回,随后回写同一串(metadata 原样保留)
  await harness.settle()
  const titled = harness.boardOf(session).threads[0]
  assert.equal(titled.title, '网关超时排查')
  assert.equal(titled.titleSource, 'generated')
  assert.equal(titled.titleError, undefined)
  assert.equal(titled.metadata.contentHash, committed.metadata.contentHash)
  assert.equal(engine.calls.length, 1)
  assert.equal(engine.calls[0].request.detail, userText, '自动短标题从首条用户输入生成')
})

test('mailbox_create_thread:没有标题引擎时立刻收成 fallback(titleError=engine-missing),不把串留在生成中', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const result = await harness.findTool(TOOL_CREATE).execute({
    items: [{ user_text: '第一行标题\n第二行细节', reply_text: '答' }],
  }, { agent: { session } })
  assert.equal(result.created, true)
  const thread = harness.boardOf(session).threads[0]
  assert.equal(thread.title, '第一行标题')
  assert.equal(thread.titleSource, 'fallback')
  assert.equal(thread.titleError, 'engine-missing')
  assert.equal(result.thread.titleSource, 'fallback')
  assert.match(result.summary, /engine-missing/u)
})

test('mailbox_create_thread:多条 items + 手填 title + 传入 at → 按时间顺序展开 4 条消息,不调标题引擎', async () => {
  const engine = fakeEngine({ ok: true, title: '不应该生成' })
  const harness = createHarness({ titleDeps: engine, llm: fakeLlmService() })
  await harness.settle()
  const session = harness.addSession('s-1')
  session.events = [headerEvent('auto', 'auto')]
  const items = [
    { user_text: '第一问\n第二行', reply_text: '第一答\n\n> 引用一句\n\n```js\nconst x = 1\n```' },
    { user_text: '第二问:谢谢', reply_text: '第二答:不客气' },
  ]
  const at = 1700000000123
  const result = await harness.findTool(TOOL_CREATE).execute({ items, title: '  手填标题  ', at }, { agent: { session } })
  assert.equal(result.created, true)
  assert.equal(result.title, '手填标题')
  assert.equal(result.messageCount, 4)
  assert.equal(result.createdAt, at)
  assert.equal(result.updatedAt, at)
  assert.equal(result.thread.title, '')
  assert.equal(result.thread.titleSource, '')
  assert.equal(result.thread.subject, '手填标题')
  const thread = harness.boardOf(session).threads[0]
  assert.deepEqual(thread.messages.map((m) => m.role), ['user', 'model', 'user', 'model'])
  assert.deepEqual(thread.messages.map((m) => m.text), [items[0].user_text, items[0].reply_text, items[1].user_text, items[1].reply_text])
  assert.deepEqual(thread.messages.map((m) => m.at), [at, at, at, at])
  assert.equal(new Set(thread.messages.map((m) => m.id)).size, 4)
  assert.equal(thread.createdAt, at)
  assert.equal(thread.updatedAt, at)
  assert.equal(thread.metadata.timeSource, 'provided')
  assert.equal(Object.hasOwn(thread, 'title'), false, '手填标题不写 title 字段(与页面手填主题同一口径)')
  assert.equal(engine.calls.length, 0, '给了 title 就不再自动生成短标题')
  await harness.settle()
  assert.equal(harness.boardOf(session).threads[0].title, undefined)
})

test('mailbox_create_thread:messages 多轮 U1,A1,U2,A2 → 可用 mailbox_list / mailbox_read 读全,用户后续回复与模型回信按现有规则并入同串', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const messages = [
    { role: 'user', text: 'U1 第一问' },
    { role: 'assistant', text: 'A1 第一答' },
    { role: 'user', text: 'U2 追问' },
    { role: 'assistant', text: 'A2 第二答' },
  ]
  const created = await harness.findTool(TOOL_CREATE).execute({ messages, title: '多轮留档' }, { agent: { session } })
  assert.equal(created.created, true)
  assert.equal(created.messageCount, 4)
  const listed = await harness.findTool(TOOL_LIST).execute({ query: 'A2' }, { agent: { session } })
  assert.equal(listed.threads.length, 1)
  assert.equal(listed.threads[0].id, created.threadId)
  assert.equal(listed.threads[0].unreplied, false)
  assert.equal(listed.threads[0].metadata.source, 'main-session-archive')
  assert.match(listed.summary, /「多轮留档」/u)
  assert.match(listed.summary, /主会话归档/u)
  const read = await harness.findTool(TOOL_READ).execute({ threadId: created.threadId }, { agent: { session } })
  assert.match(read.summary, /来源:主会话归档/u)
  assert.deepEqual(read.thread.messages.map((m) => [m.role, m.text]), [
    ['user', 'U1 第一问'], ['model', 'A1 第一答'], ['user', 'U2 追问'], ['model', 'A2 第二答'],
  ])
  // 用户之后在信箱页接着回复:走页面写通道 append-message,串变成待回复(现有规则)
  const route = harness.routeOf(ROUTE_PATH)
  const response = await route.fetch(pageRequest({ sessionId: 's-1', op: 'append-message', threadId: created.threadId, text: '用户在信箱里的追问' }))
  assert.equal((await response.json()).ok, true)
  let thread = harness.boardOf(session).threads.find((item) => item.id === created.threadId)
  assert.equal(thread.messages.length, 5)
  assert.equal(thread.messages[4].role, 'user')
  assert.equal(isUnreplied(thread), true)
  // 模型用 mailbox_reply 回一条 → 追加 model 消息,待回复消失
  const replied = await harness.findTool(TOOL_REPLY).execute({ threadId: created.threadId, text: '模型在信箱里的回复' }, { agent: { session } })
  assert.equal(replied.thread.messageCount, 6)
  assert.equal(replied.thread.unreplied, false)
  thread = harness.boardOf(session).threads.find((item) => item.id === created.threadId)
  assert.deepEqual(thread.messages.slice(-2).map((m) => [m.role, m.text]), [['user', '用户在信箱里的追问'], ['model', '模型在信箱里的回复']])
  assert.equal(thread.metadata.source, 'main-session-archive', '后续回复不改归档来源')
})

test('mailbox_create_thread:参数校验一次列清(空 / 只有一边 / 不配对 / 角色不交替 / 超长 / 超条数 / title / at / id / metadata)', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const tool = harness.findTool(TOOL_CREATE)
  const bad = async (args, pattern) => {
    await assert.rejects(() => tool.execute(args, { agent: { session } }), pattern, JSON.stringify(args).slice(0, 120))
  }
  const okItem = { user_text: '问', reply_text: '答' }
  const okPair = [{ role: 'user', text: '问' }, { role: 'assistant', text: '答' }]
  await bad({}, /需要 items.*messages/u)
  await bad({ title: '只有标题' }, /需要 items.*messages/u)
  await bad({ items: [okItem], messages: okPair }, /只能传一种/u)
  await bad({ items: [] }, /items 不能为空/u)
  await bad({ items: '问' }, /items 必须是数组/u)
  await bad({ items: [{ user_text: '只有用户' }] }, /items\[0\]\.reply_text 必须是字符串/u)
  await bad({ items: [{ reply_text: '只有回复' }] }, /items\[0\]\.user_text 必须是字符串/u)
  await bad({ items: [{ user_text: '问', reply_text: '   \n\t ' }] }, /items\[0\]\.reply_text 不能为空/u)
  await bad({ items: [{ user_text: '  ', reply_text: '答' }] }, /items\[0\]\.user_text 不能为空/u)
  await bad({ items: [{ user_text: '问', reply_text: '答', extra: 1 }] }, /items\[0\] 未知字段 extra/u)
  await bad({ items: [null] }, /items\[0\] 必须是对象/u)
  await bad({ items: [{ user_text: 'x'.repeat(20001), reply_text: '答' }] }, /items\[0\]\.user_text 最多 20000 个字符/u)
  await bad({ items: [{ user_text: '问', reply_text: 'y'.repeat(20001) }] }, /items\[0\]\.reply_text 最多 20000 个字符/u)
  await bad({ items: Array.from({ length: 31 }, (_, i) => ({ user_text: '问' + i, reply_text: '答' + i })) }, /items 最多 30 对/u)
  await bad({ messages: [] }, /messages 不能为空/u)
  await bad({ messages: '问' }, /messages 必须是数组/u)
  await bad({ messages: [{ role: 'user', text: 'U1' }] }, /messages 必须成对/u)
  await bad({ messages: [{ role: 'user', text: 'U1' }, { role: 'assistant', text: 'A1' }, { role: 'user', text: 'U2' }] }, /messages 必须成对/u)
  await bad({ messages: [{ role: 'assistant', text: '答' }, { role: 'user', text: '问' }] }, /messages\[0\]\.role 应为 user/u)
  await bad({ messages: [{ role: 'user', text: 'U1' }, { role: 'user', text: 'U2' }] }, /messages\[1\]\.role 应为 assistant/u)
  await bad({ messages: [{ role: 'system', text: 'x' }, { role: 'assistant', text: 'a' }] }, /messages\[0\]\.role 只能是 user 或 assistant/u)
  await bad({ messages: [{ role: 'user', text: 'U1' }, { role: 'assistant', text: '   ' }] }, /messages\[1\]\.text 不能为空/u)
  await bad({ messages: [{ role: 'user', text: 'U1', name: 'x' }, { role: 'assistant', text: 'A1' }] }, /messages\[0\] 未知字段 name/u)
  await bad({ messages: Array.from({ length: 31 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', text: '第' + i + '条' })) }, /messages 必须成对/u)
  await bad({ messages: Array.from({ length: 62 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', text: '第' + i + '条' })) }, /messages 最多 60 条/u)
  await bad({ items: [okItem], title: '题'.repeat(121) }, /主题最多 120 个字符/u)
  await bad({ items: [okItem], title: 123 }, /主题必须是字符串/u)
  await bad({ items: [okItem], title: 'a\u0007b' }, /控制字符/u)
  await bad({ items: [okItem], at: 0 }, /at 必须是正整数的毫秒时间戳/u)
  await bad({ items: [okItem], at: 1.5 }, /at 必须是正整数的毫秒时间戳/u)
  await bad({ items: [okItem], at: '1700000000000' }, /at 必须是正整数的毫秒时间戳/u)
  await bad({ items: [okItem], id: 'm-1-0000' }, /不要传 id/u)
  await bad({ items: [okItem], metadata: { source: 'user' } }, /未知参数 metadata/u)
  await bad('not-an-object', /参数必须是对象/u)
  assert.equal(harness.stateOf(session).threads.length, 0, '被拒的调用一条记录都不写')
  // 边界:20000 个字符恰好接受;前后空白被规范化(保留内部换行 / Markdown)
  const edge = 'a'.repeat(20000)
  const accepted = await tool.execute({ items: [{ user_text: '  ' + edge + '\n', reply_text: '答' }], title: '边界' }, { agent: { session } })
  assert.equal(accepted.created, true)
  const thread = harness.boardOf(session).threads[0]
  assert.equal(Array.from(thread.messages[0].text).length, 20000)
  assert.equal(thread.messages[0].text, edge)
})

test('mailbox_create_thread:同内容幂等(标题/时间/外层空白不同也判重),改内容或换会话才新建', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const tool = harness.findTool(TOOL_CREATE)
  const items = [{ user_text: '问一\n细节', reply_text: '答一' }]
  const first = await tool.execute({ items, title: '手动标题甲', at: 1000 }, { agent: { session } })
  assert.equal(first.created, true)
  assert.equal(first.duplicate, false)
  const second = await tool.execute({
    items: [{ user_text: '  问一\n细节\n', reply_text: '答一   ' }],
    title: '另一个标题',
    at: 2000,
  }, { agent: { session } })
  assert.equal(second.created, false)
  assert.equal(second.duplicate, true)
  assert.equal(second.threadId, first.threadId)
  assert.equal(second.title, '手动标题甲', '返回既有串,不被这次不同的标题改写')
  assert.equal(second.createdAt, 1000)
  assert.equal(second.updatedAt, 1000)
  assert.match(second.summary, /没有重复创建/u)
  assert.equal(harness.boardOf(session).threads.length, 1)
  assert.equal(Object.hasOwn(harness.boardOf(session).threads[0], 'title'), false)
  const third = await tool.execute({ items: [{ user_text: '问一\n细节', reply_text: '答一(补充)' }], title: '手动标题乙', at: 3000 }, { agent: { session } })
  assert.equal(third.created, true)
  assert.notEqual(third.threadId, first.threadId)
  assert.equal(harness.boardOf(session).threads.length, 2)
  const other = harness.addSession('s-2')
  const otherResult = await tool.execute({ items, title: '另一个会话' }, { agent: { session: other } })
  assert.equal(otherResult.created, true, '内容指纹只在各自的会话信箱里查重')
  assert.match(otherResult.threadId, /^m-\d+-\d{4}$/u, '不同会话可以各自有相同内容的归档')
  assert.equal(harness.boardOf(other).threads.length, 1)
})

test('mailbox_create_thread:只有主会话可调用 —— 子代理会话(origin=subagent)被拒且不落盘', async () => {
  const harness = createHarness()
  await harness.settle()
  const parent = harness.addSession('s-main')
  const child = harness.addSession('s-sub', { origin: 'subagent', parentSession: 's-main' })
  const tool = harness.findTool(TOOL_CREATE)
  const args = { items: [{ user_text: '问', reply_text: '答' }], title: '禁止子代理归档' }
  await assert.rejects(() => tool.execute(args, { agent: { session: child } }), /只能由主会话调用/u)
  assert.equal(harness.boardOf(child).threads.length, 0)
  const ok = await tool.execute(args, { agent: { session: parent } })
  assert.equal(ok.created, true)
  assert.equal(harness.boardOf(parent).threads.length, 1)
  assert.equal(harness.boardOf(child).threads.length, 0)
})

// ── 第三十轮(2026-12-17,方案3):mailbox_assign_agents 工具 ───────────────────────────────────

/** 种一条用户刚问过、还开着、待回复的串。 */
function seedAssignableThread(harness, session) {
  harness.seed(session, {
    threads: [{
      id: 'm-1-1111',
      subject: '部署报 502',
      status: 'open',
      createdAt: 1000,
      updatedAt: 2000,
      messages: [{ id: 'msg-1-1111-1', role: 'user', text: '为什么报 502', at: 2000 }],
    }],
  })
}

test('第三十轮·工具:mailbox_assign_agents 默认 set / add / remove / 清空,立即落盘且重新规范化仍在;列表 / 读取带名单', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  seedAssignableThread(harness, session)
  const assign = harness.findTool(TOOL_ASSIGN)
  assert.ok(assign !== undefined, '缺工具 ' + TOOL_ASSIGN)
  assert.deepEqual(assign.parameters.required, ['threadId', 'agents'])
  assert.deepEqual(assign.parameters.properties.mode.enum, ['set', 'add', 'remove'])
  assert.equal(assign.parameters.additionalProperties, false)
  assert.equal(typeof assign.output.schema, 'object')
  for (const pattern of [/仅主会话/u, /只登记归属/u, /不回复/u, /不唤醒或中断/u, /不改串状态/u, /running/u, /恢复提醒/u, /取并集/u, /send_message/u, /续跑/u, /同一代理同一时刻/u, /及时解绑/u, /忘了绑定/u, /忘了解绑/u, /多条串/u, /set\(默认/u, /\[\] 清空/u, /add\(追加\)/u, /remove\(移除\)/u, /回执给更新后的完整名单/u, /只读核对/u]) {
    assert.match(assign.description, pattern)
  }
  for (const pattern of [/list_agents/u, /原样小写名/u, /Session id/u, /不含 lead/u, /最多 16 个/u, /≤64 字符/u, /\[\] = 清空/u]) {
    assert.match(assign.parameters.properties.agents.description, pattern)
  }
  assert.match(assign.parameters.properties.mode.description, /set\(默认,整体替换\)/u)
  const beforeState = harness.stateOf(session)
  // ① 默认 set:整体替换;去重保序、trim;只改名单,不动 updatedAt / 消息 / 待回复态
  const first = await assign.execute({ threadId: ' m-1-1111 ', agents: [' helper-1 ', 'helper-2', 'helper-1'] }, { agent: { session } })
  assert.equal(first.action, 'updated')
  assert.equal(first.threadId, 'm-1-1111')
  assert.deepEqual(first.assignedAgents, ['helper-1', 'helper-2'])
  assert.match(first.summary, /已更新信箱串「部署报 502」\[m-1-1111\] 的指派代理名单:helper-1, helper-2/)
  for (const key of Object.keys(first)) assert.equal(Object.hasOwn(assign.output.schema.properties, key), true, '输出含未声明键 ' + key)
  for (const key of assign.output.schema.required) assert.equal(Object.hasOwn(first, key), true, '输出缺 required 键 ' + key)
  const state1 = harness.stateOf(session)
  assert.notEqual(state1, beforeState, '有变化必须立即 commit 写入会话日志')
  assert.deepEqual(state1.threads[0].assignedAgents, ['helper-1', 'helper-2'])
  assert.equal(state1.threads[0].updatedAt, 2000, '改名单不是新消息:updatedAt / 排序键不动')
  assert.equal(state1.threads[0].messages.length, 1)
  assert.equal(isUnreplied(harness.boardOf(session).threads[0]), true)
  // 模拟重启 / 投影重建:落盘记录重新折板
  assert.deepEqual(normalizeBoard(JSON.parse(JSON.stringify(state1))).threads[0].assignedAgents, ['helper-1', 'helper-2'])
  // ② add:保留原名单追加嵌套名;重复 add unchanged 不写记录(最后一条记录对象引用不变)
  const added = await assign.execute({ threadId: 'm-1-1111', agents: ['team/verify-2'], mode: 'add' }, { agent: { session } })
  assert.equal(added.action, 'updated')
  assert.deepEqual(added.assignedAgents, ['helper-1', 'helper-2', 'team/verify-2'])
  const state2 = harness.stateOf(session)
  const replay = await assign.execute({ threadId: 'm-1-1111', agents: ['helper-2', 'helper-1'], mode: 'add' }, { agent: { session } })
  assert.equal(replay.action, 'unchanged')
  assert.match(replay.summary, /没有变化/)
  assert.equal(harness.stateOf(session), state2, 'unchanged 不写新记录')
  // ③ remove:只摘掉指定代理;移除不存在的也是 unchanged
  const removed = await assign.execute({ threadId: 'm-1-1111', agents: ['helper-2'], mode: 'remove' }, { agent: { session } })
  assert.equal(removed.action, 'updated')
  assert.deepEqual(removed.assignedAgents, ['helper-1', 'team/verify-2'])
  const state3 = harness.stateOf(session)
  const noop = await assign.execute({ threadId: 'm-1-1111', agents: ['never-there'], mode: 'remove' }, { agent: { session } })
  assert.equal(noop.action, 'unchanged')
  assert.equal(harness.stateOf(session), state3)
  // ④ mailbox_list 的线程视图与行摘要都带名单;mailbox_read 也带
  const list = harness.findTool(TOOL_LIST)
  const listed = await list.execute({}, { agent: { session } })
  assert.deepEqual(listed.threads[0].assignedAgents, ['helper-1', 'team/verify-2'])
  assert.match(listed.summary, /指派代理:helper-1、team\/verify-2/)
  assert.match(listed.summary, /待回复.*指派代理|指派代理.*待回复/)
  const read = harness.findTool(TOOL_READ)
  const readBack = await read.execute({ threadId: 'm-1-1111' }, { agent: { session } })
  assert.deepEqual(readBack.thread.assignedAgents, ['helper-1', 'team/verify-2'])
  assert.match(readBack.summary, /指派代理:helper-1, team\/verify-2/)
  assert.deepEqual(readBack.thread.messages.map((message) => message.text), ['为什么报 502'], '读回的消息原样')
  // ⑤ set [] 清空 → 记录里删键,视图 / 摘要里消失
  const cleared = await assign.execute({ threadId: 'm-1-1111', agents: [] }, { agent: { session } })
  assert.equal(cleared.action, 'updated')
  assert.deepEqual(cleared.assignedAgents, [])
  assert.match(cleared.summary, /已清空信箱串/)
  assert.equal(Object.hasOwn(harness.stateOf(session).threads[0], 'assignedAgents'), false, '清空后删键')
  const listedAfter = await list.execute({}, { agent: { session } })
  assert.equal(Object.hasOwn(listedAfter.threads[0], 'assignedAgents'), false)
  assert.equal(listedAfter.summary.includes('指派代理'), false)
  // ⑥ set 是整体替换不是追加
  await assign.execute({ threadId: 'm-1-1111', agents: ['helper-2'], mode: 'add' }, { agent: { session } })
  const replaced = await assign.execute({ threadId: 'm-1-1111', agents: ['helper-1'] }, { agent: { session } })
  assert.deepEqual(replaced.assignedAgents, ['helper-1'])
})

test('第三十轮·校验:未知 threadId / 非法 agents / 非法 mode / 子代理调用都在写日志之前被拒,原名单与记录不动', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  seedAssignableThread(harness, session)
  const assign = harness.findTool(TOOL_ASSIGN)
  const ok = await assign.execute({ threadId: 'm-1-1111', agents: ['helper-1'] }, { agent: { session } })
  assert.deepEqual(ok.assignedAgents, ['helper-1'])
  const stateBefore = harness.stateOf(session)
  const snapshot = JSON.stringify(harness.boardOf(session))
  await assert.rejects(() => assign.execute({ threadId: 'm-999-9999', agents: ['helper-2'] }, { agent: { session } }), /没有这个串:m-999-9999/)
  await assert.rejects(() => assign.execute({ threadId: 'msg-1-1111-1', agents: ['helper-2'] }, { agent: { session } }), /没有这个串/)
  await assert.rejects(() => assign.execute({ threadId: '', agents: ['helper-2'] }, { agent: { session } }), /threadId/)
  await assert.rejects(() => assign.execute({ threadId: '   ', agents: ['helper-2'] }, { agent: { session } }), /threadId/)
  for (const bad of [undefined, null, 'helper-1', 42, {}, [42], ['helper-1', 7], [''], ['   '], ['lead'], ['a/lead'], ['HELPER-1'], ['helper-1 flight'], ['helper_1'], ['中文'], ['a'.repeat(65)]]) {
    await assert.rejects(() => assign.execute({ threadId: 'm-1-1111', agents: bad }, { agent: { session } }), /agents/, '非法 agents 必须拒: ' + JSON.stringify(bad))
  }
  const many = Array.from({ length: 17 }, (_, index) => 'agent-' + (index + 1))
  await assert.rejects(() => assign.execute({ threadId: 'm-1-1111', agents: many }, { agent: { session } }), /最多列 16 个/)
  // add 超限也拒且不写
  const full = Array.from({ length: 16 }, (_, index) => 'agent-' + (index + 1))
  await assign.execute({ threadId: 'm-1-1111', agents: full }, { agent: { session } })
  const fullState = harness.stateOf(session)
  await assert.rejects(() => assign.execute({ threadId: 'm-1-1111', agents: ['extra-one'], mode: 'add' }, { agent: { session } }), /超过上限 16/)
  assert.equal(harness.stateOf(session), fullState, 'add 超限不写记录')
  assert.deepEqual(harness.boardOf(session).threads[0].assignedAgents, full, '原名单不动')
  await assign.execute({ threadId: 'm-1-1111', agents: ['helper-1'] }, { agent: { session } })
  const baseState = harness.stateOf(session)
  const baseBoard = JSON.stringify(harness.boardOf(session))
  for (const badArgs of [null, [], 'x', {}, { threadId: 'm-1-1111', agents: ['helper-1'], extra: 1 }, { threadId: 'm-1-1111', agents: ['helper-1'], mode: 'replace' }, { agents: ['helper-1'] }]) {
    await assert.rejects(() => assign.execute(badArgs, { agent: { session } }), /mailbox_assign_agents|threadId|mode|不认识字段/)
  }
  // 子代理会话:即使绕过工具白名单也不能改名单
  const subSession = { ...session, header: { origin: 'subagent', parentSession: session.id } }
  await assert.rejects(() => assign.execute({ threadId: 'm-1-1111', agents: ['helper-2'] }, { agent: { session: subSession } }), /只能由主会话调用/)
  await assert.rejects(() => assign.execute({ threadId: 'm-1-1111', agents: ['helper-2'] }, {}), /需要属于一条 agent 会话/)
  assert.equal(harness.stateOf(session), baseState, '所有被拒调用一个字节都没有写')
  assert.equal(JSON.stringify(harness.boardOf(session)), baseBoard, '原名单完整保留')
  assert.equal(snapshot.includes('helper-2'), false)
  // 校验函数直接调用
  const validateAssignArgs = harness.mailbox.internals.validateAssignArgs
  assert.deepEqual(validateAssignArgs({ threadId: ' m-1-1111 ', agents: ['helper-1'], mode: 'add' }), { threadId: 'm-1-1111', agents: ['helper-1'], mode: 'add' })
  assert.deepEqual(validateAssignArgs({ threadId: 'm-1-1111', agents: [] }), { threadId: 'm-1-1111', agents: [], mode: 'set' })
  assert.throws(() => validateAssignArgs({ threadId: 'm-1-1111', agents: ['helper-1'], mode: 'push' }), /mode/)
})
