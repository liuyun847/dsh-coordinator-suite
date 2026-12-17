/**
 * mailbox_reply 的**幂等**与重复回复清理(dsh-client-ui-mailbox-page)。
 *
 * 事故(2026-12-09):mailbox_reply 先落盘再返回,宿主校验返回值 schema 失败 →
 * 调用方看到 INVALID_TOOL_OUTPUT 重试 → 同一条回复写两次(主会话 m-1-3130 真实发生)。
 * 两道防线,各有用例:
 *   · 新账:相邻、同为 model、正文逐字相同、间隔 ≤ DUPLICATE_REPLY_WINDOW_MS ⇒ 不落盘,返回既有那条;
 *   · 旧账:插件挂载时对活着的会话跑一次 pruneDuplicateReplies(幂等)。
 *
 * 跑法:`node --test test/duplicate-reply.test.mjs`。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { DUPLICATE_REPLY_WINDOW_MS, RECORD_TYPE, pruneDuplicateReplies } from '../lib/mailbox.js'
import { TOOL_REPLY, createMailbox } from '../lib/plugin.js'

// 2026-12-14:短标题生成的落盘日志写到**临时目录**,绝不往生产日志 <profile>/logs/mailbox-title.log 灌测试噪音
// (env 在第一次写日志时才读,所以 import 之后再设也来得及;见 lib/title-log.js 的 currentTitleLogPath)。
import { mkdtempSync as titleLogMkdtemp } from 'node:fs'
import { tmpdir as titleLogTmpdir } from 'node:os'
import { join as titleLogJoin } from 'node:path'
process.env.DSH_MAILBOX_TITLE_LOG = titleLogJoin(titleLogMkdtemp(titleLogJoin(titleLogTmpdir(), 'mailbox-titlelog-')), 'title.log')

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * 最小 mock 宿主。agents.list() 返回调用方登记的活动会话(挂载修复要遍历它们)。
 * @returns {object} 测试把手。
 */
function createHarness() {
  const logs = new Map()
  const tools = []
  const sessions = new Map()
  const liveAgents = []
  let clock = 1796802473130
  const services = {
    tools: { register: (tool) => tools.push(tool) },
    sessionProjections: {
      register: () => Promise.resolve({
        stateOf: (session) => {
          const list = logs.get(session?.id) ?? []
          return list.length === 0 ? { threads: [] } : list[list.length - 1]
        },
      }),
    },
    connection: { fetch: { register: () => () => {} } },
    sessions: { get: (id) => sessions.get(id) },
    agents: { get: (id) => liveAgents.find((agent) => agent.session.id === id), list: () => [...liveAgents] },
    subagents: { listDescendants: async () => [] },
  }
  const warnings = []
  const logger = { warn: (t) => warnings.push(String(t)), error: (t) => warnings.push(String(t)) }
  const ctx = {
    logger,
    get: (name) => services[name],
    inject(names, callback) {
      if (names.every((name) => services[name] !== undefined)) callback({ ...services, logger, effect: (fn) => { fn(); return () => {} } })
    },
    on() { return () => {} },
  }
  const mailbox = createMailbox({
    appendPluginRecord(session, type, data) {
      assert.equal(type, RECORD_TYPE)
      const list = logs.get(session.id) ?? []
      list.push(JSON.parse(JSON.stringify(data)))
      logs.set(session.id, list)
      return data
    },
    createUserMessage: (input) => ({ id: 'user-1', ...input }),
    now: () => clock,
  })
  return {
    mailbox,
    tools,
    warnings,
    apply() { mailbox.apply(ctx) },
    addSession(id, { live = true } = {}) {
      const session = { id, seq: 0, header: {} }
      sessions.set(id, session)
      if (live) liveAgents.push({ session, status: 'idle' })
      return session
    },
    seed(session, board) { logs.set(session.id, [board]) },
    lastBoard(session) { const list = logs.get(session.id) ?? []; return list.length === 0 ? { threads: [] } : list[list.length - 1] },
    commitCount(session) { return (logs.get(session.id) ?? []).length },
    setClock(value) { clock = value },
    nowClock: () => clock,
    toolOf(name) { return tools.find((tool) => tool.name === name) },
  }
}

/** 一条串:一条用户消息 + 可选的一条模型回复。 */
function boardWith(messages) {
  return {
    threads: [{
      id: 'm-1-1',
      subject: '测试',
      status: 'open',
      createdAt: 1796801400000,
      updatedAt: 1796801460000,
      messages,
    }],
    updatedAt: 1796801460000,
  }
}

const userMsg = { id: 'msg-1', role: 'user', text: '在吗', at: 1796801400000, images: [] }
const modelMsg = (id, text, at) => ({ id, role: 'model', text, at, images: [] })

test('幂等:同一个串连着两次相同回复 ⇒ 只写一条,第二次明说"已经在"', async () => {
  const harness = createHarness()
  harness.apply()
  await flush()
  const session = harness.addSession('s-1')
  harness.seed(session, boardWith([userMsg]))
  const tool = harness.toolOf(TOOL_REPLY)
  const first = await tool.execute({ threadId: 'm-1-1', text: '到了。' }, { agent: { session } })
  const second = await tool.execute({ threadId: 'm-1-1', text: '到了。' }, { agent: { session } })
  assert.equal(harness.lastBoard(session).threads[0].messages.length, 2, '用户 1 条 + 模型 1 条')
  assert.match(second.summary, /已经在串/)
  assert.equal(second.thread.messageCount, 2)
  assert.equal(harness.lastBoard(session).threads[0].messages.at(-1).text, '到了。')
  assert.equal(first.thread.messageCount, 2)
})

test('幂等只吞"逐字相同":换个措辞照常写入', async () => {
  const harness = createHarness()
  harness.apply()
  await flush()
  const session = harness.addSession('s-1')
  harness.seed(session, boardWith([userMsg]))
  const tool = harness.toolOf(TOOL_REPLY)
  await tool.execute({ threadId: 'm-1-1', text: '到了。' }, { agent: { session } })
  await tool.execute({ threadId: 'm-1-1', text: '到了。!' }, { agent: { session } })
  assert.equal(harness.lastBoard(session).threads[0].messages.length, 3)
})

test('幂等不跨越用户消息:用户说完又要求同样的话,照样能再回', async () => {
  const harness = createHarness()
  harness.apply()
  await flush()
  const session = harness.addSession('s-1')
  harness.seed(session, boardWith([userMsg]))
  const tool = harness.toolOf(TOOL_REPLY)
  await tool.execute({ threadId: 'm-1-1', text: '到了。' }, { agent: { session } })
  // 用户又追加一条(模拟页面写通道)
  const board = harness.lastBoard(session)
  board.threads[0].messages.push({ id: 'msg-3', role: 'user', text: '再说一遍', at: harness.nowClock() + 1000, images: [] })
  harness.seed(session, board)
  harness.setClock(harness.nowClock() + 2000)
  await tool.execute({ threadId: 'm-1-1', text: '到了。' }, { agent: { session } })
  const messages = harness.lastBoard(session).threads[0].messages
  assert.equal(messages.filter((m) => m.role === 'model').length, 2)
})

test('幂等在窗口外不生效(隔了超过窗口的两条相同回复是两条)', async () => {
  const harness = createHarness()
  harness.apply()
  await flush()
  const session = harness.addSession('s-1')
  harness.seed(session, boardWith([userMsg]))
  const tool = harness.toolOf(TOOL_REPLY)
  await tool.execute({ threadId: 'm-1-1', text: '到了。' }, { agent: { session } })
  harness.setClock(harness.nowClock() + DUPLICATE_REPLY_WINDOW_MS + 1000)
  await tool.execute({ threadId: 'm-1-1', text: '到了。' }, { agent: { session } })
  assert.equal(harness.lastBoard(session).threads[0].messages.filter((m) => m.role === 'model').length, 2)
})

test('pruneDuplicateReplies:只折相邻的重复模型回复,不动用户消息', () => {
  const board = boardWith([
    userMsg,
    modelMsg('m1', '到了。', 1796801400000),
    modelMsg('m2', '到了。', 1796801400000 + 480000),
    modelMsg('m3', '换一句', 1796801400000 + 490000),
    modelMsg('m4', '换一句', 1796801400000 + 500000),
  ])
  const pruned = pruneDuplicateReplies(board)
  assert.equal(pruned.removed, 2)
  assert.deepEqual(pruned.board.threads[0].messages.map((m) => m.id), ['msg-1', 'm1', 'm3'])
  // 幂等:再跑一次什么都不删
  assert.equal(pruneDuplicateReplies(pruned.board).removed, 0)
})

test('挂载修复:插件装上时把已有会话里的重复回复折掉,并落盘(只写一次)', async () => {
  const harness = createHarness()
  const session = harness.addSession('s-1')
  harness.seed(session, boardWith([
    userMsg,
    modelMsg('m1', '图文都到了。', 1796801400000),
    modelMsg('m2', '图文都到了。', 1796801400000 + 480000),
  ]))
  harness.apply()
  await flush()
  await flush()
  const messages = harness.lastBoard(session).threads[0].messages
  assert.equal(messages.length, 2, '用户 1 条 + 模型 1 条')
  assert.deepEqual(messages.map((m) => m.id), ['msg-1', 'm1'])
  // 修复只写一次:再 settle 不会继续追加记录
  const writes = harness.commitCount(session)
  await flush()
  assert.equal(harness.commitCount(session), writes)
})
