/**
 * 信箱工具的输出 schema 与真实返回值的一致性(dsh-client-ui-mailbox-page)。
 *
 * 为什么单独一个文件:宿主(@deepseek-ai/dsh-tools 的 validateJsonSchemaValue)对
 * tool.execute() 的返回值做 `output.schema` 校验,而本插件的串视图带 `createdAt`,
 * schema 里漏声明 + `additionalProperties:false` ⇒ 每次调用都回
 *   tool "mailbox_read" returned invalid output: "value.thread.createdAt" is not a declared property
 * 数据其实已经写进去了(commit 在 return 之前),模型看到的却是一个错 —— 2026-12-09 的事故。
 *
 * 这个文件钉住:三个工具**真实返回值**跑一遍 schema 校验必须零违规;
 * 校验器按宿主语义实现(properties / required / additionalProperties:false / items / type / enum),
 * 并自带一条"未声明字段必须被拒"的反向用例,防止校验器松到永远通过。
 *
 * 跑法:`node --test test/output-schema.test.mjs`。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { RECORD_TYPE } from '../lib/mailbox.js'
import { TOOL_ASSIGN, TOOL_CREATE, TOOL_LIST, TOOL_READ, TOOL_REPLY, createMailbox } from '../lib/plugin.js'

// 2026-12-14:短标题生成的落盘日志写到**临时目录**,绝不往生产日志 <profile>/logs/mailbox-title.log 灌测试噪音
// (env 在第一次写日志时才读,所以 import 之后再设也来得及;见 lib/title-log.js 的 currentTitleLogPath)。
import { mkdtempSync as titleLogMkdtemp } from 'node:fs'
import { tmpdir as titleLogTmpdir } from 'node:os'
import { join as titleLogJoin } from 'node:path'
process.env.DSH_MAILBOX_TITLE_LOG = titleLogJoin(titleLogMkdtemp(titleLogJoin(titleLogTmpdir(), 'mailbox-titlelog-')), 'title.log')

/**
 * 按宿主语义校验一个 JSON 值:错误信息格式与 @deepseek-ai/dsh-tools 的
 * validateJsonSchemaValue 一致(路径 + 原因),空数组表示通过。
 *
 * 只实现本插件 schema 用到的子集:type / properties / required / additionalProperties:false / items / enum。
 * @param {object} schema JSON Schema 片段。
 * @param {unknown} value 候选值。
 * @param {string} [path] 根标签。
 * @returns {Array<string>} 违规列表。
 */
function validate(schema, value, path = 'value') {
  const errors = []
  walk(schema, value, path, errors)
  return errors
}

function walk(node, value, path, errors) {
  if (node === null || typeof node !== 'object') return
  const type = node.type
  if (type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      errors.push('"' + path + '" must be an object')
      return
    }
    const properties = node.properties ?? {}
    for (const key of node.required ?? []) {
      if (!Object.hasOwn(value, key) || value[key] === undefined) errors.push('missing required property "' + path + '.' + key + '"')
    }
    if (node.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(properties, key)) errors.push('"' + path + '.' + key + '" is not a declared property (additionalProperties: false)')
      }
    }
    for (const [key, child] of Object.entries(properties)) {
      if (Object.hasOwn(value, key) && value[key] !== undefined) walk(child, value[key], path + '.' + key, errors)
    }
    return
  }
  if (type === 'array') {
    if (!Array.isArray(value)) {
      errors.push('"' + path + '" must be an array')
      return
    }
    if (node.items !== undefined) value.forEach((entry, index) => walk(node.items, entry, path + '[' + index + ']', errors))
    return
  }
  if (type === 'integer') {
    if (!Number.isInteger(value)) errors.push('"' + path + '" must be an integer')
  } else if (type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) errors.push('"' + path + '" must be a finite JSON number')
  } else if (type === 'string') {
    if (typeof value !== 'string') errors.push('"' + path + '" must be a string')
  } else if (type === 'boolean') {
    if (typeof value !== 'boolean') errors.push('"' + path + '" must be a boolean')
  } else if (type === 'null') {
    if (value !== null) errors.push('"' + path + '" must be null')
  }
  if (Array.isArray(node.enum) && !node.enum.includes(value)) errors.push('"' + path + '" must be one of ' + JSON.stringify(node.enum))
}

/** 让投影注册的微任务跑完。 */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * 造一套最小 mock 宿主(投影 stateOf 按"最后一条赢"折叠,与真宿主一致)。
 * @returns {object} 测试把手。
 */
function createHarness() {
  const logs = new Map()
  const tools = []
  const sessions = new Map()
  const services = {
    tools: { register: (tool) => tools.push(tool) },
    sessionProjections: {
      register() {
        return Promise.resolve({
          stateOf: (session) => {
            const list = logs.get(session?.id) ?? []
            return list.length === 0 ? { threads: [] } : list[list.length - 1]
          },
        })
      },
    },
    connection: { fetch: { register: () => () => {} } },
    sessions: { get: (id) => sessions.get(id) },
    agents: { get: () => undefined, list: () => [] },
    subagents: { listDescendants: async () => [] },
  }
  const ctx = {
    logger: { warn() {}, error() {} },
    get: (name) => services[name],
    inject(names, callback) {
      if (names.every((name) => services[name] !== undefined)) callback({ ...services, logger: ctx.logger, effect: (fn) => { fn(); return () => {} } })
    },
    on() { return () => {} },
  }
  const mailbox = createMailbox({
    appendPluginRecord(session, type, data) {
      assert.equal(type, RECORD_TYPE, 'plugin record 类型必须固定')
      const list = logs.get(session.id) ?? []
      list.push(JSON.parse(JSON.stringify(data)))
      logs.set(session.id, list)
      return data
    },
    createUserMessage: (input) => ({ id: 'user-1', ...input }),
    now: () => 1796802473130,
  })
  mailbox.apply(ctx)
  return {
    mailbox,
    tools,
    addSession(id) {
      const session = { id, seq: 0, header: {} }
      sessions.set(id, session)
      return session
    },
    seed(session, board) { logs.set(session.id, [board]) },
    lastBoard(session) { const list = logs.get(session.id) ?? []; return list.length === 0 ? { threads: [] } : list[list.length - 1] },
    toolOf(name) { return tools.find((tool) => tool.name === name) },
  }
}

/** 一条带图、带回复的串(字段与真会话日志里的记录一致)。 */
function seededBoard() {
  return {
    threads: [{
      id: 'm-1-1',
      subject: '测试,图文都到了?',
      status: 'open',
      createdAt: 1796801400000,
      updatedAt: 1796801460000,
      messages: [
        {
          id: 'msg-1-1',
          role: 'user',
          text: '测试,图文都到了?',
          at: 1796801400000,
          images: [{
            attachmentId: 'sha256:675a28b029a54af3225aa61763543f15bacdfa4f2de30d225c35169974b466e9',
            mediaType: 'image/png',
            bytes: 246319,
            width: 1920,
            height: 1080,
            name: 'image.png',
          }],
        },
        { id: 'msg-1-2', role: 'model', text: '到了。', at: 1796801460000, images: [] },
      ],
    }],
    updatedAt: 1796801460000,
  }
}

test('校验器本身:未声明字段必须被拒(否则下面的用例等于没测)', () => {
  const schema = { type: 'object', additionalProperties: false, properties: { a: { type: 'integer' } } }
  assert.deepEqual(validate(schema, { a: 1 }), [])
  assert.deepEqual(validate(schema, { a: 1, ghost: true }), ['"value.ghost" is not a declared property (additionalProperties: false)'])
})

test('mailbox_list:真实返回值通过 output.schema(串视图含 createdAt)', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  harness.seed(session, seededBoard())
  const tool = harness.toolOf(TOOL_LIST)
  assert.ok(tool !== undefined, '缺工具 ' + TOOL_LIST)
  const value = await tool.execute({}, { agent: { session } })
  assert.deepEqual(validate(tool.output.schema, value), [])
  assert.equal(value.threads.length, 1)
  assert.equal(value.threads[0].createdAt, 1796801400000)
})

test('mailbox_read:真实返回值通过 output.schema(detailed 的 messages 也在内)', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  harness.seed(session, seededBoard())
  const tool = harness.toolOf(TOOL_READ)
  const value = await tool.execute({ threadId: 'm-1-1' }, { agent: { session } })
  assert.deepEqual(validate(tool.output.schema, value), [])
  assert.equal(value.thread.messages.length, 2)
  assert.equal(value.thread.messages[0].images.length, 1)
})

test('mailbox_reply:真实返回值通过 output.schema(先写日志再返回,顺序不能反过来)', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  harness.seed(session, seededBoard())
  const tool = harness.toolOf(TOOL_REPLY)
  const value = await tool.execute({ threadId: 'm-1-1', text: '补一条' }, { agent: { session } })
  assert.deepEqual(validate(tool.output.schema, value), [])
  // 回执的串视图不带 messages(detailed 才有),所以从会话日志里核对写入结果
  const committed = harness.lastBoard(session).threads[0]
  assert.equal(committed.messages.at(-1).role, 'model')
  assert.equal(committed.messages.at(-1).text, '补一条')
  assert.equal(value.thread.messageCount, committed.messages.length)
  assert.equal(value.thread.unreplied, false)
})

// ── 2026-12-14:短标题字段(漏声明就是 2026-12-09 那个事故的形状) ────────────────

/** 一条**带生成标题**的串(旧记录没有这三个键,所以两种形状都要过一遍 schema)。 */
function titledBoard() {
  const board = seededBoard()
  return {
    ...board,
    threads: [{ ...board.threads[0], title: '网关超时排查', titleSource: 'generated' }],
  }
}

test('短标题:带 title / titleSource 的串也通过 output.schema(THREAD_VIEW_SCHEMA 必须声明它们)', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  harness.seed(session, titledBoard())
  const list = harness.toolOf(TOOL_LIST)
  const listValue = await list.execute({}, { agent: { session } })
  assert.deepEqual(validate(list.output.schema, listValue), [])
  assert.equal(listValue.threads[0].title, '网关超时排查')
  assert.equal(listValue.threads[0].titleSource, 'generated')
  assert.equal(listValue.threads[0].titleError, '')
  // 行摘要用显示标题:模型读到的名字与用户在页面上看到的一致
  assert.match(listValue.summary, /「网关超时排查」/u)
  const read = harness.toolOf(TOOL_READ)
  const readValue = await read.execute({ threadId: 'm-1-1' }, { agent: { session } })
  assert.deepEqual(validate(read.output.schema, readValue), [])
})

test('短标题:失败原因(titleError)与 pending 来源也都在 schema 的允许集合里', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  const board = seededBoard()
  harness.seed(session, {
    ...board,
    threads: [{ ...board.threads[0], title: '正文首行', titleSource: 'fallback', titleError: 'max-tokens' }],
  })
  const list = harness.toolOf(TOOL_LIST)
  const value = await list.execute({}, { agent: { session } })
  assert.deepEqual(validate(list.output.schema, value), [])
  assert.equal(value.threads[0].titleError, 'max-tokens')
  // 老串(没有标题字段)也必须过:线程视图对缺省给空串
  const old = createHarness()
  await flush()
  const oldSession = old.addSession('s-2')
  old.seed(oldSession, seededBoard())
  const oldValue = await old.toolOf(TOOL_LIST).execute({}, { agent: { session: oldSession } })
  assert.deepEqual(validate(old.toolOf(TOOL_LIST).output.schema, oldValue), [])
  assert.equal(oldValue.threads[0].title, '')
  assert.equal(oldValue.threads[0].titleSource, '')
})

// ── 2026-12-15:createTask 字段也必须先声明(schema additionalProperties:false)──

test('创建任务:mailbox_read 带 createTask:true 的消息通过 output.schema;老消息照样过', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  const board = seededBoard()
  board.threads[0].messages[0].createTask = true
  harness.seed(session, board)
  const read = harness.toolOf(TOOL_READ)
  const value = await read.execute({ threadId: 'm-1-1' }, { agent: { session } })
  assert.deepEqual(validate(read.output.schema, value), [])
  assert.equal(value.thread.messages[0].createTask, true)
  assert.equal('createTask' in value.thread.messages[1], false)
  // 没有这个键的老数据仍然通过(可选字段)
  const old = createHarness()
  await flush()
  const oldSession = old.addSession('s-2')
  old.seed(oldSession, seededBoard())
  const oldValue = await old.toolOf(TOOL_READ).execute({ threadId: 'm-1-1' }, { agent: { session: oldSession } })
  assert.deepEqual(validate(old.toolOf(TOOL_READ).output.schema, oldValue), [])
  assert.equal('createTask' in oldValue.thread.messages[0], false)
})

// ── 2026-12-17:主会话归档工具与 metadata 字段(漏声明就是 INVALID_TOOL_OUTPUT) ──

test('主会话归档:mailbox_create_thread 的返回值与带 metadata 的串视图通过 output.schema;四个工具都兼容归档串', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  const tool = harness.toolOf(TOOL_CREATE)
  assert.ok(tool !== undefined, '缺工具 ' + TOOL_CREATE)
  const value = await tool.execute({
    items: [{ user_text: '部署报 502 怎么办', reply_text: '是网关超时。\n\n```bash\ncurl -v http://127.0.0.1/health\n```' }],
    title: '归档标题',
    at: 1796802473000,
  }, { agent: { session } })
  assert.deepEqual(validate(tool.output.schema, value), [])
  assert.equal(value.created, true)
  assert.equal(value.duplicate, false)
  assert.equal(value.title, '归档标题')
  assert.equal(value.messageCount, 2)
  assert.equal(value.createdAt, 1796802473000)
  assert.equal(value.updatedAt, 1796802473000)
  assert.equal(value.threadId, value.thread.id)
  assert.equal(value.thread.metadata.source, 'main-session-archive')
  assert.equal(value.thread.metadata.sessionId, 's-1')
  assert.equal(value.thread.metadata.timeSource, 'provided')
  for (const name of [TOOL_LIST, TOOL_READ, TOOL_REPLY]) {
    const current = harness.toolOf(name)
    const args = name === TOOL_LIST ? {} : { threadId: value.threadId, ...(name === TOOL_REPLY ? { text: '再补一句' } : {}) }
    const output = await current.execute(args, { agent: { session } })
    assert.deepEqual(validate(current.output.schema, output), [], name + ' 读归档串必须过 output.schema')
    if (name === TOOL_LIST) assert.equal(output.threads[0].metadata.source, 'main-session-archive')
    if (name === TOOL_READ) assert.equal(output.thread.metadata.contentHash, value.thread.metadata.contentHash)
  }
  const duplicate = await tool.execute({ items: [{ user_text: '部署报 502 怎么办', reply_text: '是网关超时。\n\n```bash\ncurl -v http://127.0.0.1/health\n```' }] }, { agent: { session } })
  assert.deepEqual(validate(tool.output.schema, duplicate), [])
  assert.equal(duplicate.created, false)
  assert.equal(duplicate.duplicate, true)
  assert.equal(duplicate.threadId, value.threadId)
})
// ── 2026-12-17(方案3):指派代理名单的返回值与串视图(漏声明 assignedAgents 同样是 INVALID_TOOL_OUTPUT) ──

test('第三十轮:mailbox_assign_agents 的回执与带 assignedAgents 的 list / read / reply 视图都通过 output.schema', async () => {
  const harness = createHarness()
  await flush()
  const session = harness.addSession('s-1')
  harness.seed(session, seededBoard())
  const tool = harness.toolOf(TOOL_ASSIGN)
  assert.ok(tool !== undefined, '缺工具 ' + TOOL_ASSIGN)
  const assigned = await tool.execute({ threadId: 'm-1-1', agents: ['helper-1', 'a/b'] }, { agent: { session } })
  assert.deepEqual(validate(tool.output.schema, assigned), [])
  assert.equal(assigned.action, 'updated')
  assert.deepEqual(assigned.assignedAgents, ['helper-1', 'a/b'])
  const unchanged = await tool.execute({ threadId: 'm-1-1', agents: ['helper-1', 'a/b'] }, { agent: { session } })
  assert.deepEqual(validate(tool.output.schema, unchanged), [])
  assert.equal(unchanged.action, 'unchanged')
  const cleared = await tool.execute({ threadId: 'm-1-1', agents: [], mode: 'set' }, { agent: { session } })
  assert.deepEqual(validate(tool.output.schema, cleared), [])
  assert.deepEqual(cleared.assignedAgents, [])
  // 重新指派后,带可选 assignedAgents 的串视图(list / read / reply)都必须过 schema
  await tool.execute({ threadId: 'm-1-1', agents: ['helper-1'] }, { agent: { session } })
  const list = harness.toolOf(TOOL_LIST)
  const listValue = await list.execute({}, { agent: { session } })
  assert.deepEqual(validate(list.output.schema, listValue), [])
  assert.deepEqual(listValue.threads[0].assignedAgents, ['helper-1'])
  const read = harness.toolOf(TOOL_READ)
  const readValue = await read.execute({ threadId: 'm-1-1' }, { agent: { session } })
  assert.deepEqual(validate(read.output.schema, readValue), [])
  assert.deepEqual(readValue.thread.assignedAgents, ['helper-1'])
  const reply = harness.toolOf(TOOL_REPLY)
  const replyValue = await reply.execute({ threadId: 'm-1-1', text: '回复后名单仍在' }, { agent: { session } })
  assert.deepEqual(validate(reply.output.schema, replyValue), [])
  assert.deepEqual(replyValue.thread.assignedAgents, ['helper-1'])
})
