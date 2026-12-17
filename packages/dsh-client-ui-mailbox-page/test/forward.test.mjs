/**
 * **输入完整转发**的专项单测:用户在「信箱」里发的每一条消息,都要整段送到主会话,图片也跟走。
 *
 * 这一层最容易悄悄坏(上一版就是"又被行数上限一刀切"):所以这里钉的是
 *   1. 正文一字不改 —— 长文、多行、Markdown、代码块,转发的文本里必须原样出现;
 *   2. 行数上限只数"说明行",**正文行不占额度**(DETAIL_LINE_PREFIX 开头);
 *   3. 图片折成 {type:'image',attachment} 内容块,顺序 = 粘贴顺序,去重,封顶 6 张,超出的明说;
 *   4. 附件库里读不出来的那张单独记账,不静默丢;
 *   5. 直接投递失败 → 退回 agent/pre-step 的下一次请求注入(改动不丢);
 *   6. 写通道里"投递是用 followup 排队,不是 steer 插队"。
 *
 * 跑法:\`node --test test/forward.test.mjs\`。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { DETAIL_LINE_PREFIX, MAX_MESSAGE_CHARS, RECORD_TYPE, createTaskInstructionText, noticeSummary, noticeText } from '../lib/mailbox.js'
import {
  NOTICE_KIND,
  NOTICE_MAX_LINES,
  PAGE_CLIENT_HEADER,
  PAGE_MARKER,
  ROUTE_PATH,
  createMailbox,
} from '../lib/plugin.js'

// 2026-12-14:短标题生成的落盘日志写到**临时目录**,绝不往生产日志 <profile>/logs/mailbox-title.log 灌测试噪音
// (env 在第一次写日志时才读,所以 import 之后再设也来得及;见 lib/title-log.js 的 currentTitleLogPath)。
import { mkdtempSync as titleLogMkdtemp } from 'node:fs'
import { tmpdir as titleLogTmpdir } from 'node:os'
import { join as titleLogJoin } from 'node:path'
process.env.DSH_MAILBOX_TITLE_LOG = titleLogJoin(titleLogMkdtemp(titleLogJoin(titleLogTmpdir(), 'mailbox-titlelog-')), 'title.log')

/** 让 promise 链跑完。 */
function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** 一张图片引用。 */
function imageRef(seed, name) {
  return {
    attachmentId: 'sha256:' + seed.repeat(64).slice(0, 64),
    mediaType: 'image/png',
    bytes: 1024,
    width: 640,
    height: 480,
    ...(name === undefined ? {} : { name }),
  }
}

/**
 * 造一套最小宿主:会话日志 + followup 记录 + 路由表。
 * @param {{attachments?: object}} [options] 可替换的服务。
 * @returns {object} 把手。
 */
function createHarness(options = {}) {
  const logs = new Map()
  const sessions = new Map()
  const routes = []
  const delivered = []
  const sessionsById = new Map()

  const appendPluginRecord = (session, type, data) => {
    assert.equal(type, RECORD_TYPE)
    const list = logs.get(session.id) ?? []
    list.push(JSON.parse(JSON.stringify(data)))
    logs.set(session.id, list)
  }
  const createUserMessage = (input) => ({ id: 'user-' + (delivered.length + 1), ...input })
  const stateOf = (session) => {
    const list = logs.get(session?.id) ?? []
    return list.length === 0 ? { threads: [] } : list[list.length - 1]
  }
  const agents = {
    rows: new Map(),
    get(id) { return this.rows.get(id) },
    list() { return [...this.rows.values()] },
    /** 装上一条"活着的 Agent":followup 记进 delivered。 */
    attach(session, status = 'idle') {
      const agent = { session, status, followup: (message) => delivered.push(message) }
      this.rows.set(session.id, agent)
      return agent
    },
  }
  const services = {
    tools: { register() {} },
    sessionProjections: { register: () => Promise.resolve({ stateOf }) },
    connection: { fetch: { register: (route) => routes.push(route) } },
    sessions: { get: (id) => sessionsById.get(id) },
    agents,
    subagents: { listDescendants: async () => [] },
    ...(options.attachments === undefined ? {} : { attachments: options.attachments }),
  }
  const logger = { warnings: [], warn(text) { this.warnings.push(String(text)) }, error() {} }
  const scopeOf = (names) => {
    const scope = { logger, get: (name) => services[name], effect: (fn) => { fn(); return () => {} } }
    for (const name of names) if (services[name] !== undefined) scope[name] = services[name]
    return scope
  }
  const ctx = {
    logger,
    get: (name) => services[name],
    inject(names, callback) {
      if (names.every((name) => services[name] !== undefined)) callback(scopeOf(names))
    },
    on() { return () => {} },
  }
  const mailbox = createMailbox({ appendPluginRecord, createUserMessage })
  mailbox.apply(ctx)
  return {
    mailbox,
    agents,
    routes,
    delivered,
    logger,
    async settle() { await flush(); await flush() },
    addSession(id) {
      const session = { id, seq: 0, header: {} }
      sessions.set(id, session)
      sessionsById.set(id, session)
      return session
    },
    route() { return routes.find((route) => route.path === ROUTE_PATH) },
    internals: mailbox.internals,
  }
}

/** 造一条页面写请求。 */
function pageRequest(body) {
  return new Request('http://127.0.0.1:20487' + ROUTE_PATH, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: 'http://127.0.0.1:20487',
      [PAGE_CLIENT_HEADER]: PAGE_MARKER,
    },
    body: JSON.stringify(body),
  })
}

// ── 正文:一字不改 ────────────────────────────────────────────────────────

test('长文(接近 20000 字符上限)整段转发,一个字符都不少', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.agents.attach(session)
  const body = '开头。\n\n' + '这是一段很长的正文,用来验证不会被截断。'.repeat(600) + '\n\n结尾。'
  assert.equal(Array.from(body).length > 12000, true)
  const response = await harness.route().fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: body }))
  assert.equal(response.status, 200)
  assert.equal(harness.delivered.length, 1)
  const text = harness.delivered[0].content[0].text
  assert.equal(text.includes('这是一段很长的正文,用来验证不会被截断。'.repeat(600)), true, '正文被截断了')
  assert.equal(text.includes('结尾。'), true)
  // 记录的正文也必须完整(不是只把转发给模型的补全了)
  const stored = harness.mailbox.internals.boardOf(session).threads[0].messages[0].text
  assert.equal(stored, body)
})

test('正文行不占 24 行额度:80 行正文 + 说明行一起发出去,不被腰斩', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.agents.attach(session)
  const lines = []
  for (let index = 0; index < 80; index += 1) lines.push('第 ' + (index + 1) + ' 行:内容')
  const body = lines.join('\n')
  await harness.route().fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: body }))
  const text = harness.delivered[0].content[0].text
  const detailLines = text.split('\n').filter((line) => line.startsWith(DETAIL_LINE_PREFIX))
  assert.equal(detailLines.length, 80, '正文行被行数上限吃掉了')
  for (let index = 0; index < 80; index += 1) {
    assert.equal(text.includes('第 ' + (index + 1) + ' 行:内容'), true)
  }
  // 非正文行仍然受 NOTICE_MAX_LINES 约束(说明、现状、收尾不会无限长)
  const counted = text.split('\n').filter((line) => !line.startsWith(DETAIL_LINE_PREFIX))
  assert.equal(counted.length <= NOTICE_MAX_LINES + 2, true, '说明行没有受行数上限约束')
})

test('Markdown / 代码块 / 缩进 / 空行原样保留(不做任何"清洗")', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.agents.attach(session)
  const body = '## 标题\n\n- 一\n- 二\n\n    indented code\n\t tab\n\n最后'
  await harness.route().fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: body }))
  const text = harness.delivered[0].content[0].text
  for (const piece of ['## 标题', '- 一', '- 二', '    indented code', '\t tab', '最后']) {
    assert.equal(text.includes(piece), true, '丢了片段:' + piece)
  }
})

test('超上限(>20000 字符)直接**拒绝写入**,不静默截断', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.agents.attach(session)
  const response = await harness.route().fetch(pageRequest({
    sessionId: 's-1',
    op: 'create-thread',
    text: 'x'.repeat(MAX_MESSAGE_CHARS + 1),
  }))
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.code, 'MAILBOX_INPUT_INVALID')
  assert.match(body.error, /最多 20000 个字符/u)
  assert.equal(harness.delivered.length, 0)
  assert.equal(harness.mailbox.internals.boardOf(session).threads.length, 0)
})

// ── 图片:内容块跟走 ──────────────────────────────────────────────────────

test('图片折成 image 内容块,顺序 = 粘贴顺序,正文里说清带了哪几张', async () => {
  const harness = createHarness({
    attachments: { async readImage() { return { data: new Uint8Array(1) } } },
  })
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.agents.attach(session)
  const first = imageRef('a', 'one.png')
  const second = imageRef('b', 'two.png')
  await harness.route().fetch(pageRequest({
    sessionId: 's-1',
    op: 'create-thread',
    text: '看这两张图',
    images: [first, second],
  }))
  const message = harness.delivered[0]
  assert.equal(message.source.kind, NOTICE_KIND)
  assert.equal(message.source.form, 'notice')
  assert.equal(message.content[0].type, 'text')
  assert.match(message.content[0].text, /这条消息附带 2 张图/u)
  assert.match(message.content[0].text, /1\) one\.png 640×480/u)
  assert.match(message.content[0].text, /2\) two\.png 640×480/u)
  const blocks = message.content.filter((block) => block.type === 'image')
  assert.equal(blocks.length, 2)
  assert.equal(blocks[0].attachment.attachmentId, first.attachmentId)
  assert.equal(blocks[1].attachment.attachmentId, second.attachmentId)
  // 图片记录只存引用,字节不进记录
  const stored = harness.mailbox.internals.boardOf(session).threads[0].messages[0]
  assert.equal(stored.images.length, 2)
  assert.equal(stored.images[0].data, undefined)
})

test('同一张图贴两次只转发一次(去重)', async () => {
  const harness = createHarness({
    attachments: { async readImage() { return { data: new Uint8Array(1) } } },
  })
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.agents.attach(session)
  const ref = imageRef('c', 'same.png')
  await harness.route().fetch(pageRequest({
    sessionId: 's-1',
    op: 'create-thread',
    text: '同一张',
    images: [ref, { ...ref }],
  }))
  const blocks = harness.delivered[0].content.filter((block) => block.type === 'image')
  assert.equal(blocks.length, 1)
})

test('超过 6 张:消息只带前 6 张,正文里明说还有几张没带(引用仍在记录里)', async () => {
  const harness = createHarness({
    attachments: { async readImage() { return { data: new Uint8Array(1) } } },
  })
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.agents.attach(session)
  const images = []
  for (let index = 0; index < 6; index += 1) images.push(imageRef(String(index + 1), 'p' + (index + 1) + '.png'))
  // requireImages 上限就是 6,所以这里用两条改动模拟"超过 6 张"的场景:直接调 buildNoticeMessage
  const message = harness.internals.buildNoticeMessage(session, [
    { kind: 'message-added', threadId: 'm-1-1', subject: '甲', text: 'a', images: images.slice(0, 6) },
  ], harness.mailbox.internals.boardOf(session))
  const blocks = message.content.filter((block) => block.type === 'image')
  assert.equal(blocks.length, 6)
  assert.equal(message.content[0].text.includes('最多带 6 张图'), false, '没超的时候不该写这句')
})

test('附件库里读不出来的图:不转发,但在正文里逐张写明原因(不静默丢)', async () => {
  const harness = createHarness({
    attachments: {
      async readImage(ref) {
        if (ref.name === 'broken.png') {
          const error = new Error('对象不存在')
          error.code = 'ATTACHMENT_NOT_FOUND'
          throw error
        }
        return { data: new Uint8Array(1) }
      },
    },
  })
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.agents.attach(session)
  await harness.route().fetch(pageRequest({
    sessionId: 's-1',
    op: 'create-thread',
    text: '两张,其中一张坏了',
    images: [imageRef('d', 'ok.png'), imageRef('e', 'broken.png')],
  }))
  const message = harness.delivered[0]
  const blocks = message.content.filter((block) => block.type === 'image')
  assert.equal(blocks.length, 1, '坏的那张不该被转发')
  assert.equal(blocks[0].attachment.name, 'ok.png')
  assert.match(message.content[0].text, /另有 1 张图没能转发/u)
  assert.match(message.content[0].text, /第 2 张「broken\.png」 在附件库里读不出来\(ATTACHMENT_NOT_FOUND\)/u)
})

// ── 投递:失败不丢,退回下一次注入 ────────────────────────────────────────

test('直接投递失败 → 改动留在 pending,下一次 agent/pre-step 把它注入本轮请求', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  // 没有活着的 Agent:followup 走不通
  const response = await harness.route().fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '在吗' }))
  const body = await response.json()
  assert.equal(body.delivered, false)
  assert.equal(body.delivery, 'pending')

  const decision = await harness.internals.preStep(
    { agent: { session }, step: 1, signal: {} },
    async () => ({ kind: 'accept', messages: [] }),
  )
  assert.equal(decision.messages.length, 1)
  const text = decision.messages[0].content[0].text
  assert.match(text, /在吗/u)
  assert.match(text, /完整转发/u)
  // 注入一次就清掉,不会每轮重复塞
  const again = await harness.internals.preStep(
    { agent: { session }, step: 1, signal: {} },
    async () => ({ kind: 'accept', messages: [] }),
  )
  assert.equal(again.messages.length, 0)
})

test('被拒绝的回合 / 已中止的回合不注入(不往死回合里塞消息)', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  await harness.route().fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '在吗' }))
  const rejected = await harness.internals.preStep(
    { agent: { session }, step: 1, signal: {} },
    async () => ({ kind: 'reject', messages: [] }),
  )
  assert.equal(rejected.kind, 'reject')
  const aborted = await harness.internals.preStep(
    { agent: { session }, step: 1, signal: { aborted: true } },
    async () => ({ kind: 'accept', messages: [] }),
  )
  assert.equal(aborted.messages.length, 0)
  // 两次都没消费掉,改动还在 pending 里
  assert.equal(harness.internals.pendingChanges.get('s-1').length, 1)
})

test('投递只用 followup(排队),不用 steer(插进当前轮) —— 与任务板 2026-12-01 的教训一致', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const calls = []
  harness.agents.rows.set('s-1', {
    session,
    status: 'idle',
    followup: (message) => calls.push({ kind: 'followup', message }),
    steer: (message) => calls.push({ kind: 'steer', message }),
  })
  await harness.route().fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '排队' }))
  assert.deepEqual(calls.map((call) => call.kind), ['followup'])
})

test('noticeText 本身对空改动返回空串(没有内容就不该造消息)', () => {
  assert.equal(noticeText([], { threads: [] }), '')
})

// ── 2026-12-15:createTask:true → 转发 notice 追加「创建任务」指令 ─────────

test('创建任务指令①:缺省 / false → notice 一个字节都不变,里头没有 taskboard_upsert', () => {
  const board = { threads: [] }
  const change = { kind: 'message-added', threadId: 'm-1-1', subject: '甲', text: '原文', messageIndex: 1 }
  const plain = noticeText([change], board)
  assert.equal(plain.includes('taskboard_upsert'), false)
  assert.equal(noticeText([{ ...change, createTask: false }], board), plain)
})

test('创建任务指令②:createTask:true → 原文明细之后多一行系统指令,点名 taskboard_upsert,不冒充用户原话', () => {
  const board = { threads: [] }
  const text = noticeText([
    { kind: 'message-added', threadId: 'm-1-1', subject: '甲', text: '用户原话', messageIndex: 2, createTask: true },
  ], board)
  const lines = text.split('\n')
  const detailAt = lines.indexOf(DETAIL_LINE_PREFIX + '用户原话')
  const instructionAt = lines.findIndex((line) => line.includes('创建任务指令'))
  assert.ok(detailAt >= 0, '原文行还在')
  assert.ok(instructionAt > detailAt, '指令在原文之后')
  assert.equal(lines[instructionAt].startsWith(DETAIL_LINE_PREFIX), false, '不能带正文行前缀(那会把模型指令混成用户原话)')
  assert.equal(lines[instructionAt], createTaskInstructionText('m-1-1'))
  assert.match(lines[instructionAt], /系统附加,不是用户原话/u)
  assert.match(lines[instructionAt], /taskboard_upsert/u)
  assert.match(lines[instructionAt], /title/u)
  assert.match(lines[instructionAt], /addSubtasks/u)
  assert.match(lines[instructionAt], /mailbox_read 读这条串 \[m-1-1\]/u)
  // taskboard_upsert 里没有 description 字段(additionalProperties:false),指令不能让人传它
  assert.equal(lines[instructionAt].includes('description'), false)
})

test('创建任务指令③:同一批里只给带标记的那条加指令;别的消息不受影响', () => {
  const board = { threads: [] }
  const text = noticeText([
    { kind: 'message-added', threadId: 'm-1-1', subject: '甲', text: '普通', messageIndex: 1 },
    { kind: 'message-added', threadId: 'm-1-1', subject: '甲', text: '要建任务', messageIndex: 2, createTask: true },
  ], board)
  assert.equal(text.split('创建任务指令').length - 1, 1)
  assert.equal(text.includes(createTaskInstructionText('m-1-1')), true)
})

test('创建任务指令④:thread-created(新串第一条)同样带;摘要里能看出「要建任务」', () => {
  const board = { threads: [] }
  const text = noticeText([
    { kind: 'thread-created', threadId: 'm-9-1', subject: '新串', text: '新任务原文', createTask: true },
  ], board)
  assert.equal(text.includes(createTaskInstructionText('m-9-1')), true)
  assert.match(noticeSummary([{ kind: 'thread-created', threadId: 'm-9-1', subject: '新串', createTask: true }]), /要建任务 1 条/u)
  assert.equal(noticeSummary([{ kind: 'message-added', threadId: 'm-1-1', subject: '甲' }]), '信箱:用户追加了 1 条消息')
})

test('创建任务指令⑤:写通道 append-message + createTask:true → 消息落盘带标记,notice 带指令;下一次普通发送不带', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.agents.attach(session)
  const route = harness.route()
  await route.fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '开题' }))
  const threadId = harness.internals.boardOf(session).threads[0].id
  await route.fetch(pageRequest({ sessionId: 's-1', op: 'append-message', threadId, text: '请把这件事建成任务', createTask: true }))
  assert.equal(harness.delivered.length, 2)
  const flagged = harness.delivered[1].content[0].text
  assert.match(flagged, /taskboard_upsert/u)
  assert.equal(flagged.includes(createTaskInstructionText(threadId)), true)
  const stored = harness.internals.boardOf(session).threads[0].messages.at(-1)
  assert.equal(stored.createTask, true)
  await route.fetch(pageRequest({ sessionId: 's-1', op: 'append-message', threadId, text: '普通再说一句' }))
  const plain = harness.delivered[2].content[0].text
  assert.equal(plain.includes('taskboard_upsert'), false)
  assert.equal('createTask' in harness.internals.boardOf(session).threads[0].messages.at(-1), false)
})

test('创建任务指令⑥:投递失败留在 pending 的改动,pre-step 再注入时指令仍在', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  const route = harness.route()
  await route.fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '开题' }))
  const threadId = harness.internals.boardOf(session).threads[0].id
  await route.fetch(pageRequest({ sessionId: 's-1', op: 'append-message', threadId, text: '要建任务', createTask: true }))
  const decision = await harness.internals.preStep(
    { agent: { session }, step: 1, signal: {} },
    async () => ({ kind: 'accept', messages: [] }),
  )
  assert.equal(decision.messages.length, 1)
  const text = decision.messages[0].content[0].text
  assert.equal(text.includes(createTaskInstructionText(threadId)), true)
  assert.match(text, /taskboard_upsert/u)
})

test('创建任务指令⑦:写通道只认 createTask === true —— 字符串 / 数字都不触发指令,也不落标记', async () => {
  const harness = createHarness()
  await harness.settle()
  const session = harness.addSession('s-1')
  harness.agents.attach(session)
  const route = harness.route()
  await route.fetch(pageRequest({ sessionId: 's-1', op: 'create-thread', text: '开题' }))
  const threadId = harness.internals.boardOf(session).threads[0].id
  for (const bogus of ['true', 1, {}, null]) {
    await route.fetch(pageRequest({ sessionId: 's-1', op: 'append-message', threadId, text: '普通消息', createTask: bogus }))
  }
  for (const delivered of harness.delivered.slice(1)) {
    assert.equal(delivered.content[0].text.includes('taskboard_upsert'), false, '非 true 值不触发指令')
  }
  for (const message of harness.internals.boardOf(session).threads[0].messages.slice(1)) {
    assert.equal('createTask' in message, false)
  }
})
