/**
 * 信箱数据模型 / 排序 / 搜索 / 未回复判定的单测(纯逻辑层 lib/mailbox.js,**不碰宿主**)。
 *
 * 覆盖的是这一层的**契约**,不是实现细节:
 *   1. 规范化对脏数据不抛错、对超量数据按上限收;
 *   2. 串按「最后消息时间」从新到旧,老串再来一句就浮顶;
 *   3. 搜索 = 主题或任一条消息里出现**全部**词元,结果仍从新到旧,被 limit 挡下的条数要报出来;
 *   4. 「未回复」是派生态:open + 最后一条是用户;模型回一条就消失;结掉永远是 false;
 *   5. 用户输入**完整进记录**、完整进 notice,不静默截断。
 *
 * 跑法:`node --test test/mailbox.test.mjs`(Node 24 在 Windows 上要给**文件路径**,不能只给目录)。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DETAIL_LINE_PREFIX,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_ARCHIVE_ITEMS,
  MAX_MESSAGE_CHARS,
  MAX_SUBJECT_CHARS,
  MAX_THREADS,
  MAX_TITLE_BYTES,
  MAX_TITLE_ERROR_BYTES,
  FALLBACK_TITLE_BYTES,
  MAIN_ARCHIVE_SOURCE,
  byteLength,
  displayTitleOf,
  fallbackTitleOf,
  MESSAGE_ROLES,
  RECORD_TYPE,
  STATUS_LABELS,
  appendMessage,
  createArchivedThread,
  createThread,
  describeBoard,
  emptyBoard,
  findArchivedByHash,
  findThread,
  formatTime,
  isMainArchivedThread,
  isUnreplied,
  matchTerms,
  normalizeArchiveMetadata,
  normalizeBoard,
  normalizeImages,
  normalizeImageRef,
  orderThreads,
  reminderText,
  requireImages,
  reviewNow,
  searchThreads,
  setThreadStatus,
  setThreadTitle,
  settleStaleTitles,
  signature,
  sniffImageMediaType,
  summarize,
  threadView,
  unrepliedThreads,
  // 第三十轮:指派代理名单
  AGENT_ASSIGN_MODES,
  MAX_ASSIGNED_AGENTS,
  MAX_ASSIGNED_AGENT_NAME_CHARS,
  assignThreadAgents,
  assignedThreadIdsOf,
  normalizeAssignedAgentName,
  normalizeAssignedAgents,
  requireAssignedAgents,
  runningAgentNamesOf,
} from '../lib/mailbox.js'

/** 一张合法的图片引用(sha256 形状 + 四种格式之一)。 */
function imageRef(seed = 'a') {
  return {
    attachmentId: 'sha256:' + seed.repeat(64).slice(0, 64),
    mediaType: 'image/png',
    bytes: 1024,
    width: 32,
    height: 24,
    name: 'shot-' + seed + '.png',
  }
}

/** 造一条串(测试用;不经 createThread,免得受校验影响)。 */
function thread(id, subject, status, messages) {
  const list = messages.map((item, index) => ({
    id: 'msg-' + id + '-' + (index + 1),
    role: item.role,
    text: item.text,
    at: item.at,
    ...(item.images === undefined ? {} : { images: item.images }),
  }))
  const last = list.length === 0 ? 0 : list[list.length - 1].at
  return { id, subject, status, createdAt: list.length === 0 ? 0 : list[0].at, updatedAt: last, messages: list }
}

test('记录类型与常量口径固定(投影与插件按它们寻址)', () => {
  assert.equal(RECORD_TYPE, 'plugin:mailbox/threads')
  assert.deepEqual(MESSAGE_ROLES, ['user', 'model'])
  assert.deepEqual(STATUS_LABELS, { open: '未结', closed: '已结' })
  assert.equal(MAX_THREADS, 40)
  assert.equal(MAX_MESSAGE_CHARS, 20000)
  assert.equal(MAX_IMAGES, 6)
  assert.equal(MAX_SUBJECT_CHARS, 120)
  assert.equal(DETAIL_LINE_PREFIX, '    | ')
})

test('normalizeBoard 对垃圾输入不抛错:null / 字符串 / 数组套数组都折成空板', () => {
  for (const raw of [null, undefined, 0, 'x', [], { threads: 'nope' }, { threads: [null, 1, 'a'] }]) {
    const board = normalizeBoard(raw)
    assert.equal(Array.isArray(board.threads), true)
    assert.equal(board.threads.length, 0)
  }
  assert.deepEqual(emptyBoard(), { threads: [] })
})

test('normalizeThread 给旧记录补 id / 时间 / 主题,并把 updatedAt 对齐到最后一条消息', () => {
  const dirty = {
    messages: [
      { role: 'user', text: '第一句', at: 1000 },
      { role: 'model', text: '第二句', at: 2000 },
    ],
    // 故意写错:updatedAt 落后于最后一条消息
    updatedAt: 500,
  }
  const board = normalizeBoard({ threads: [dirty] })
  assert.equal(board.threads.length, 1)
  const first = board.threads[0]
  assert.equal(typeof first.id, 'string')
  assert.equal(first.id.length > 0, true)
  assert.equal(first.status, 'open')
  assert.equal(first.createdAt, 1000)
  assert.equal(first.updatedAt, 2000)
  assert.equal(first.subject, '第一句')
  assert.equal(first.messages.length, 2)
  assert.equal(first.messages[0].id, 'msg-' + first.id + '-1')
})

test('normalizeBoard 丢掉重复 id,并按 MAX_THREADS 截断(不抛错)', () => {
  const list = []
  for (let index = 0; index < MAX_THREADS + 5; index += 1) {
    list.push(thread('m-' + (index + 1) + '-1', '主题' + index, 'open', [{ role: 'user', text: 'x', at: index + 1 }]))
  }
  list.push(list[0])
  const board = normalizeBoard({ threads: list })
  assert.equal(board.threads.length, MAX_THREADS)
  const ids = new Set(board.threads.map((item) => item.id))
  assert.equal(ids.size, board.threads.length)
})

test('创建串:主题留空时由正文首行派生,首条消息就是用户输入,状态 open', () => {
  const result = createThread(emptyBoard(), { text: '部署脚本报 502\n第二行细节', at: 1733760000000 })
  assert.equal(result.board.threads.length, 1)
  assert.equal(result.thread.subject, '部署脚本报 502')
  assert.equal(result.thread.status, 'open')
  assert.equal(result.thread.createdAt, 1733760000000)
  assert.equal(result.thread.updatedAt, 1733760000000)
  assert.equal(result.thread.messages.length, 1)
  assert.equal(result.message.role, 'user')
  assert.equal(result.message.text, '部署脚本报 502\n第二行细节')
  assert.match(result.thread.id, /^m-\d+-\d{4}$/u)
})

test('创建串:超过 MAX_THREADS 直接拒绝(不静默丢),正文超长也拒绝(不截断)', () => {
  let board = emptyBoard()
  for (let index = 0; index < MAX_THREADS; index += 1) {
    board = createThread(board, { text: '第 ' + index + ' 条', at: 1000 + index }).board
  }
  assert.throws(() => createThread(board, { text: '再来一条', at: 9999 }), /上限/u)
  assert.throws(
    () => createThread(emptyBoard(), { text: 'x'.repeat(MAX_MESSAGE_CHARS + 1), at: 1 }),
    new RegExp('最多 ' + MAX_MESSAGE_CHARS + ' 个字符', 'u'),
  )
  assert.throws(() => createThread(emptyBoard(), { text: '   ', at: 1 }), /空/u)
  assert.throws(() => createThread(emptyBoard(), { text: 'x', subject: 'y'.repeat(MAX_SUBJECT_CHARS + 1), at: 1 }), /最多/u)
})

test('追加消息:role 决定作者,updatedAt 跟着新消息走;模型不能往已结的串里回', () => {
  const created = createThread(emptyBoard(), { text: '为什么报 502', at: 1000 })
  const replied = appendMessage(created.board, { threadId: created.thread.id, role: 'model', text: '因为网关超时', at: 2000 })
  assert.equal(replied.thread.messages.length, 2)
  assert.equal(replied.thread.messages[1].role, 'model')
  assert.equal(replied.thread.updatedAt, 2000)

  const closed = setThreadStatus(replied.board, { threadId: created.thread.id, status: 'closed' })
  assert.equal(closed.changed, true)
  assert.throws(
    () => appendMessage(closed.board, { threadId: created.thread.id, role: 'model', text: '再补一句', at: 3000 }),
    /已结/u,
  )
  // 用户往已结的串里再说一句 = 自动重开(邮件客户端同一直觉)
  const reopened = appendMessage(closed.board, { threadId: created.thread.id, role: 'user', text: '还有一问', at: 4000 })
  assert.equal(reopened.reopened, true)
  assert.equal(reopened.thread.status, 'open')
})

test('追加消息:threadId 不存在时报错并列出可选串(不用二次调用去查)', () => {
  const created = createThread(emptyBoard(), { text: 'A', at: 1000 })
  assert.throws(() => appendMessage(created.board, { threadId: 'm-404-0', role: 'user', text: 'x', at: 1 }), /没有这个串/u)
  assert.throws(() => appendMessage(created.board, { role: 'user', text: 'x', at: 1 }), /threadId/u)
})

test('排序:按最后消息时间从新到旧;给老串追一条消息就浮顶;并列时后出现的在前', () => {
  const old = thread('m-1-1', '老串', 'open', [{ role: 'user', text: 'a', at: 100 }])
  const mid = thread('m-2-2', '中间', 'open', [{ role: 'user', text: 'b', at: 200 }])
  const fresh = thread('m-3-3', '新串', 'open', [{ role: 'user', text: 'c', at: 300 }])
  const ordered = orderThreads([old, mid, fresh])
  assert.deepEqual(ordered.map((item) => item.id), ['m-3-3', 'm-2-2', 'm-1-1'])

  // 给最老的那条追加一条消息 → 它浮到最上面(排序只看 updatedAt)
  const bumped = appendMessage({ threads: [old, mid, fresh] }, { threadId: 'm-1-1', role: 'user', text: '我又来一句', at: 400 })
  assert.deepEqual(orderThreads(bumped.board.threads).map((item) => item.id), ['m-1-1', 'm-3-3', 'm-2-2'])

  // 时间戳完全相同 → 数组下标大的(更晚写进记录的)在前
  const tieA = thread('m-9-9', '同刻 A', 'open', [{ role: 'user', text: 'a', at: 500 }])
  const tieB = thread('m-8-8', '同刻 B', 'open', [{ role: 'user', text: 'b', at: 500 }])
  assert.deepEqual(orderThreads([tieA, tieB]).map((item) => item.id), ['m-8-8', 'm-9-9'])
  // 不改入参
  const input = [old, fresh]
  orderThreads(input)
  assert.deepEqual(input.map((item) => item.id), ['m-1-1', 'm-3-3'])
})

test('未回复 = 串还开着 且 最后一条是用户;模型回一条就消失;结掉永远不算', () => {
  const created = createThread(emptyBoard(), { text: '问题', at: 1000 })
  assert.equal(isUnreplied(created.thread), true)
  const replied = appendMessage(created.board, { threadId: created.thread.id, role: 'model', text: '答', at: 2000 })
  assert.equal(isUnreplied(replied.thread), false)
  const added = appendMessage(replied.board, { threadId: created.thread.id, role: 'user', text: '追问', at: 3000 })
  assert.equal(isUnreplied(added.thread), true)
  const closed = setThreadStatus(added.board, { threadId: created.thread.id, status: 'closed' })
  assert.equal(isUnreplied(closed.thread), false)
  // 空串 / 非对象都不算未回复
  assert.equal(isUnreplied({ status: 'open', messages: [] }), false)
  assert.equal(isUnreplied(null), false)
})

test('unrepliedThreads / reviewNow / summarize 三处口径一致,且都按从新到旧', () => {
  const a = thread('m-1-1', '甲', 'open', [{ role: 'user', text: '问甲', at: 100 }])
  const b = thread('m-2-2', '乙', 'open', [
    { role: 'user', text: '问乙', at: 200 },
    { role: 'model', text: '答乙', at: 300 },
  ])
  const c = thread('m-3-3', '丙', 'closed', [{ role: 'user', text: '问丙', at: 400 }])
  const d = thread('m-4-4', '丁', 'open', [{ role: 'user', text: '问丁', at: 500 }])
  const board = { threads: [a, b, c, d] }

  assert.deepEqual(unrepliedThreads(board).map((item) => item.id), ['m-4-4', 'm-1-1'])
  assert.deepEqual(reviewNow(board).due.map((item) => item.threadId), ['m-4-4', 'm-1-1'])
  assert.equal(reviewNow(board).due[0].excerpt, '问丁')
  const counts = summarize(board)
  assert.deepEqual(counts, { threads: 4, open: 3, closed: 1, unreplied: 2, messages: 5, images: 0 })
  assert.match(describeBoard(board), /信箱:4 个串/u)
  assert.match(describeBoard(emptyBoard()), /信箱:空/u)
})

test('搜索:主题或任一条消息命中**全部**词元;多词要同时命中;结果仍从新到旧', () => {
  const board = {
    threads: [
      thread('m-1-1', '部署脚本报 502', 'open', [{ role: 'user', text: 'nginx 配置在哪', at: 100 }]),
      thread('m-2-2', '配色讨论', 'open', [{ role: 'user', text: '部署那天改了 nginx', at: 200 }]),
      thread('m-3-3', '无关', 'open', [{ role: 'model', text: '别的', at: 300 }]),
    ],
  }
  assert.deepEqual(matchTerms('  Nginx  部署 '), ['nginx', '部署'])
  const one = searchThreads(board, { query: 'nginx', status: 'all' })
  assert.deepEqual(one.entries.map((entry) => entry.thread.id), ['m-2-2', 'm-1-1'])
  assert.equal(one.matched, 2)

  // 两个词元必须同时在主题或消息里出现
  const two = searchThreads(board, { query: 'nginx 部署', status: 'all' })
  assert.deepEqual(two.entries.map((entry) => entry.thread.id), ['m-2-2'])

  // 大小写无关
  assert.deepEqual(searchThreads(board, { query: 'NGINX', status: 'all' }).entries.length, 2)

  // 命中的是消息时,摘要用那条消息的首行(不是最后一条)
  const hit = searchThreads(board, { query: 'nginx 配置', status: 'all' }).entries[0]
  assert.equal(hit.snippet, 'nginx 配置在哪')
  assert.deepEqual(hit.hits.messageIds, ['msg-m-1-1-1'])
})

test('搜索:status 默认只看未结;limit 挡下的条数要报 hidden(不静默丢)', () => {
  const board = {
    threads: [
      thread('m-1-1', '甲', 'open', [{ role: 'user', text: '共同词', at: 100 }]),
      thread('m-2-2', '乙', 'closed', [{ role: 'user', text: '共同词', at: 200 }]),
      thread('m-3-3', '丙', 'open', [{ role: 'user', text: '共同词', at: 300 }]),
    ],
  }
  assert.deepEqual(searchThreads(board, { query: '共同词' }).entries.map((entry) => entry.thread.id), ['m-3-3', 'm-1-1'])
  assert.deepEqual(searchThreads(board, { query: '共同词', status: 'closed' }).entries.map((entry) => entry.thread.id), ['m-2-2'])
  const capped = searchThreads(board, { query: '共同词', status: 'all', limit: 1 })
  assert.equal(capped.entries.length, 1)
  assert.equal(capped.matched, 3)
  assert.equal(capped.hidden, 2)
})

test('图片:只存引用不存字节;去重;非法引用被丢(读)或报错(写)', () => {
  const good = imageRef('a')
  assert.deepEqual(normalizeImageRef(good), good)
  assert.equal(normalizeImageRef({ ...good, attachmentId: 'nope' }), undefined)
  assert.equal(normalizeImageRef({ ...good, mediaType: 'image/x-icon' }), undefined)
  assert.equal(normalizeImageRef({ ...good, bytes: 0 }), undefined)

  assert.equal(normalizeImages([good, good, { bad: true }]).length, 1)
  assert.deepEqual(requireImages([good]), [good])
  assert.deepEqual(requireImages(undefined), [])
  assert.throws(() => requireImages('x'), /数组/u)
  assert.throws(() => requireImages([{ bad: true }]), /不合法/u)
  assert.throws(() => requireImages([{ ...good, bytes: MAX_IMAGE_BYTES + 1 }]), /MB/u)
  assert.throws(() => requireImages(new Array(MAX_IMAGES + 1).fill(good)), /最多/u)

  // 改过后缀的字节要认得出真实格式
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
  assert.equal(sniffImageMediaType(png), 'image/png')
  assert.equal(sniffImageMediaType(new Uint8Array([0xff, 0xd8, 0xff, 0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg')
  assert.equal(sniffImageMediaType(new Uint8Array(4)), '')
})

test('threadView:列表行需要的字段齐(含 unreplied 徽标与最后一句),detailed 才带 messages', () => {
  const created = createThread(emptyBoard(), { text: '第一行\n第二行', images: [imageRef('b')], at: 1000 })
  const row = threadView(created.thread)
  assert.equal(row.id, created.thread.id)
  assert.equal(row.subject, '第一行')
  assert.equal(row.status, 'open')
  assert.equal(row.statusLabel, '未结')
  assert.equal(row.unreplied, true)
  assert.equal(row.messageCount, 1)
  assert.equal(row.lastRole, 'user')
  assert.equal(row.lastSnippet, '第一行')
  assert.equal(row.imageCount, 1)
  assert.equal(row.messages, undefined)
  const detail = threadView(created.thread, { detailed: true })
  assert.equal(detail.messages.length, 1)
  assert.equal(detail.messages[0].text, '第一行\n第二行')
  assert.equal(detail.messages[0].roleLabel, '用户')
  assert.equal(detail.messages[0].images.length, 1)
})

test('findThread 容忍空 id / 空板', () => {
  const created = createThread(emptyBoard(), { text: 'A', at: 1 })
  assert.equal(findThread(created.board, created.thread.id)?.id, created.thread.id)
  assert.equal(findThread(created.board, ''), undefined)
  assert.equal(findThread(emptyBoard(), created.thread.id), undefined)
})

test('signature 稳定:同一块板两次签名一致,加一条消息就变', () => {
  const created = createThread(emptyBoard(), { text: 'A', at: 1000 })
  const again = normalizeBoard(created.board)
  assert.equal(signature(created.board), signature(again))
  const replied = appendMessage(created.board, { threadId: created.thread.id, role: 'model', text: 'B', at: 2000 })
  assert.notEqual(signature(created.board), signature(replied.board))
})

test('提醒正文:列串、说清出口、没有 due 时是空串(调用方据此不推)', () => {
  const a = thread('m-1-1', '甲', 'open', [{ role: 'user', text: '问甲', at: 1733760000000 }])
  const due = reviewNow({ threads: [a] }).due
  assert.equal(reminderText([]), '')
  const text = reminderText(due)
  assert.match(text, /未回复提醒/u)
  assert.match(text, /mailbox_reply/u)
  assert.match(text, /mailbox_read/u)
  assert.match(text, /「甲」\[m-1-1\]/u)
  assert.match(text, /问甲/u)
  assert.match(text, /串只能由用户在页面上标为已结/u)
  assert.equal(text.includes('这不是定时催办'), false, '提醒只给状态与出口,不再重讲催办机制')
})

test('formatTime 对非法时间戳给空串(页面/工具都不用自己判)', () => {
  assert.equal(formatTime(0), '')
  assert.equal(formatTime(1.5), '')
  assert.equal(formatTime(undefined), '')
  assert.match(formatTime(1733760000000), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/u)
})

// ── 短标题(2026-12-14) ───────────────────────────────────────────────────

test('短标题①:老记录没有 title / titleSource / titleError 时,规范化后**一个键都不新增**', () => {
  const old = {
    threads: [{
      id: 'm-1-1111',
      subject: '老串',
      status: 'open',
      createdAt: 1000,
      updatedAt: 2000,
      messages: [{ id: 'msg-1', role: 'user', text: '老正文', at: 2000 }],
    }],
  }
  const one = normalizeBoard(old).threads[0]
  assert.equal(Object.hasOwn(one, 'title'), false)
  assert.equal(Object.hasOwn(one, 'titleSource'), false)
  assert.equal(Object.hasOwn(one, 'titleError'), false)
  assert.equal(displayTitleOf(one), '老串', '没有标题就退回主题')
  // 读老记录 → 写回 → 读回,标题字段依然不出现(不会凭空造出 pending)
  assert.equal(Object.hasOwn(normalizeBoard({ threads: [one] }).threads[0], 'title'), false)
})

test('短标题②:规范化按字节限长(标题 300 / 失败原因 400),非法来源被丢掉', () => {
  const board = normalizeBoard({
    threads: [{
      id: 'm-1-1111',
      subject: '主题',
      title: '标'.repeat(200), // 600 字节
      titleSource: 'generated',
      titleError: '错'.repeat(200), // 600 字节
      messages: [{ id: 'msg-1', role: 'user', text: 'x', at: 1 }],
    }],
  })
  const one = board.threads[0]
  assert.ok(byteLength(one.title) <= MAX_TITLE_BYTES, '标题 ≤ 300 字节')
  assert.ok(byteLength(one.titleError) <= MAX_TITLE_ERROR_BYTES, '失败原因 ≤ 400 字节')
  const dropped = normalizeBoard({
    threads: [{ id: 'm-2-2222', subject: '主题', titleSource: 'generated', messages: [{ id: 'msg-2', role: 'user', text: 'x', at: 1 }] }],
  }).threads[0]
  assert.equal(Object.hasOwn(dropped, 'titleSource'), false, '没有标题时来源无意义,丢掉')
  const bogus = normalizeBoard({
    threads: [{ id: 'm-3-3333', subject: '主题', title: '有标题', titleSource: '瞎写的', messages: [{ id: 'msg-3', role: 'user', text: 'x', at: 1 }] }],
  }).threads[0]
  assert.equal(bogus.title, '有标题')
  assert.equal(Object.hasOwn(bogus, 'titleSource'), false, '非法来源不写键')
})

test('短标题③:新建串留空主题 → 首行/180 字节当占位标题、来源 pending,并报 subjectProvided:false', () => {
  const created = createThread(emptyBoard(), { text: '部署脚本报 502\n第二行细节', at: 1000 })
  assert.equal(created.subjectProvided, false)
  assert.equal(created.thread.subject, '部署脚本报 502', '主题仍是首行(与以前一致)')
  assert.equal(created.thread.title, '部署脚本报 502')
  assert.equal(created.thread.titleSource, 'pending')
  assert.equal(Object.hasOwn(created.thread, 'titleError'), false)
  // 首行本身是一大段时按 180 字节截(与任务板 fallbackTitleOf 同一口径)
  const long = createThread(emptyBoard(), { text: '长'.repeat(200), at: 2000 })
  assert.ok(byteLength(long.thread.title) <= FALLBACK_TITLE_BYTES)
})

test('短标题④:用户手填主题 → 不生成标题(一个 title 键都不写),subjectProvided:true', () => {
  const created = createThread(emptyBoard(), { text: '正文随便写', subject: '我自己起的名字', at: 1000 })
  assert.equal(created.subjectProvided, true)
  assert.equal(created.thread.subject, '我自己起的名字')
  for (const key of ['title', 'titleSource', 'titleError']) {
    assert.equal(Object.hasOwn(created.thread, key), false, '手填主题的串不该有 ' + key)
  }
  assert.equal(displayTitleOf(created.thread), '我自己起的名字')
})

test('短标题⑤:setThreadTitle 纯函数 —— 写成功 / 幂等 / 串不存在不复活 / generated 清掉旧失败原因', () => {
  const created = createThread(emptyBoard(), { text: '正文', at: 1000 })
  const id = created.thread.id
  const fallback = setThreadTitle(created.board, { threadId: id, title: '兜底标题', titleSource: 'fallback', titleError: 'max-tokens' })
  assert.equal(fallback.changed, true)
  assert.equal(fallback.thread.title, '兜底标题')
  assert.equal(fallback.thread.titleSource, 'fallback')
  assert.equal(fallback.thread.titleError, 'max-tokens')
  const again = setThreadTitle(fallback.board, { threadId: id, title: '兜底标题', titleSource: 'fallback', titleError: 'max-tokens' })
  assert.equal(again.changed, false, '内容没变不写')
  const generated = setThreadTitle(fallback.board, { threadId: id, title: '生成标题', titleSource: 'generated', titleError: '' })
  assert.equal(generated.changed, true)
  assert.equal(generated.thread.title, '生成标题')
  assert.equal(generated.thread.titleSource, 'generated')
  assert.equal(Object.hasOwn(generated.thread, 'titleError'), false, '成功之后旧失败原因必须删掉')
  const missing = setThreadTitle(created.board, { threadId: 'm-404-0000', title: 'x', titleSource: 'generated' })
  assert.equal(missing.changed, false)
  assert.equal(missing.thread, undefined)
  assert.throws(() => setThreadTitle(created.board, { threadId: id, title: '   ', titleSource: 'generated' }), /不能为空/u)
  assert.throws(() => setThreadTitle(created.board, { threadId: '', title: 'x' }), /threadId/u)
})

test('短标题⑥:displayTitleOf 三级口径(标题 > 主题 > 占位)', () => {
  assert.equal(displayTitleOf({ title: '短标题', subject: '长主题' }), '短标题')
  assert.equal(displayTitleOf({ subject: '长主题' }), '长主题')
  assert.equal(displayTitleOf({ title: '   ', subject: '长主题' }), '长主题', '空白标题不算')
  assert.equal(displayTitleOf({}), '(无主题)')
  assert.equal(displayTitleOf(null), '(无主题)')
})

test('短标题⑦:threadView 带 title/titleSource/titleError(缺省空串),搜索能命中生成的标题', () => {
  const created = createThread(emptyBoard(), { text: '正文', at: 1000 })
  const titled = setThreadTitle(created.board, { threadId: created.thread.id, title: '网关超时排查', titleSource: 'generated' })
  const row = threadView(titled.thread)
  assert.equal(row.title, '网关超时排查')
  assert.equal(row.titleSource, 'generated')
  assert.equal(row.titleError, '', '空串 = 没有失败原因')
  assert.equal(row.subject, '正文', '主题不被标题覆盖')
  const hit = searchThreads(titled.board, { query: '网关' })
  assert.equal(hit.matched, 1, '搜生成标题里的词也要命中')
  const hitSubject = searchThreads(titled.board, { query: '正文' })
  assert.equal(hitSubject.matched, 1, '原来的主题仍然能搜到')
})

test('短标题⑧:signature 把标题算进内容(标题变了签名就变,否则页面看不到新标题)', () => {
  const created = createThread(emptyBoard(), { text: '正文', at: 1000 })
  const before = signature(created.board)
  const titled = setThreadTitle(created.board, { threadId: created.thread.id, title: '生成标题', titleSource: 'generated' })
  assert.notEqual(signature(titled.board), before)
  assert.equal(signature(titled.board), signature(normalizeBoard(titled.board)), '稳定')
})

test('短标题⑨:fallbackTitleOf 取首个非空行并按 180 字节截(不劈汉字)', () => {
  assert.equal(fallbackTitleOf('\n\n  第一行  \n第二行'), '第一行')
  assert.equal(fallbackTitleOf('   '), '')
  assert.equal(fallbackTitleOf(undefined), '')
  const clipped = fallbackTitleOf('字'.repeat(100))
  assert.ok(byteLength(clipped) <= FALLBACK_TITLE_BYTES)
})

test('短标题⑩:未回复提醒用**显示标题**(生成标题优先),不显示正文首行', () => {
  const created = createThread(emptyBoard(), { text: '正文第一句话很长很长', at: 1000 })
  const titled = setThreadTitle(created.board, { threadId: created.thread.id, title: '短标题甲', titleSource: 'generated' })
  const due = reviewNow(titled.board).due
  const text = reminderText(due)
  assert.match(text, /「短标题甲」/u)
})

test('短标题⑪:settleStaleTitles 只收 pending(幂等;没有 pending 时返回同一个引用)', () => {
  const base = thread('m-1-1', '首行', 'open', [{ role: 'user', text: '首行\n细节', at: 1000 }])
  const pending = { ...base, title: '首行', titleSource: 'pending' }
  const settled = settleStaleTitles({ threads: [pending] })
  assert.equal(settled.repaired, 1)
  assert.equal(settled.board.threads[0].titleSource, 'fallback')
  assert.equal(settled.board.threads[0].titleError, 'stale-pending')
  assert.equal(settled.board.threads[0].title, '首行', '标题仍是首行兜底')
  // 幂等:再跑一遍什么都不改
  assert.equal(settleStaleTitles(settled.board).repaired, 0)
  // 没有 pending 时内容一个字节不变(签名相同,调用方据此不 commit)
  const clean = normalizeBoard({ threads: [base] })
  assert.equal(settleStaleTitles(clean).repaired, 0)
  assert.equal(signature(settleStaleTitles(clean).board), signature(clean))
})

// ── 2026-12-15:「创建任务」标记 createTask:true(消息级可选字段)──────────

test('创建任务①:createThread / appendMessage 收到 createTask:true 才写这个键;普通消息一个键都不多', () => {
  const plain = createThread(emptyBoard(), { text: '普通新串', at: 1000 })
  assert.equal('createTask' in plain.message, false)
  const flagged = createThread(emptyBoard(), { text: '建个任务', at: 1000, createTask: true })
  assert.equal(flagged.message.createTask, true)

  const added = appendMessage(plain.board, { threadId: plain.thread.id, role: 'user', text: '建个任务', at: 2000, createTask: true })
  assert.equal(added.message.createTask, true)
  const again = appendMessage(plain.board, { threadId: plain.thread.id, role: 'user', text: '普通', at: 2000 })
  assert.equal('createTask' in again.message, false)
  const loose = appendMessage(plain.board, { threadId: plain.thread.id, role: 'user', text: 'x', at: 2000, createTask: 'yes' })
  assert.equal('createTask' in loose.message, false, '只认严格 true')
  const model = appendMessage(plain.board, { threadId: plain.thread.id, role: 'model', text: '回', at: 2000, createTask: true })
  assert.equal('createTask' in model.message, false, '模型回复不能带创建任务标记')
})

test('创建任务②:normalizeBoard 读老记录不添键;createTask===true 写回来', () => {
  const raw = (extra) => ({ threads: [{ id: 'm-1-1', subject: 's', status: 'open', createdAt: 1, updatedAt: 2, messages: [{ id: 'msg-1', role: 'user', text: 't', at: 1, ...extra }] }] })
  assert.equal(normalizeBoard(raw({ createTask: true })).threads[0].messages[0].createTask, true)
  assert.equal('createTask' in normalizeBoard(raw({})).threads[0].messages[0], false)
  for (const bogus of [1, 'true', {}, null, false]) {
    assert.equal('createTask' in normalizeBoard(raw({ createTask: bogus })).threads[0].messages[0], false, '非 true 一律不认:' + JSON.stringify(bogus))
  }
})

test('创建任务③:messageView / threadView 只在 true 时带 createTask(老数据视图零变化)', () => {
  const flagged = createThread(emptyBoard(), { text: '建任务', at: 1000, createTask: true })
  const view = threadView(flagged.thread, { detailed: true })
  assert.equal(view.messages[0].createTask, true)
  const plain = createThread(emptyBoard(), { text: '普通', at: 1000 })
  assert.equal('createTask' in threadView(plain.thread, { detailed: true }).messages[0], false)
})

test('创建任务④:createTask:true 不改排序 / 未回复判定;提醒正文也不带指令(它只是用户输入)', () => {
  const a = createThread(emptyBoard(), { text: '普通串', at: 1000 })
  const b = createThread(a.board, { text: '建任务串', at: 2000, createTask: true })
  assert.deepEqual(orderThreads(b.board.threads).map((item) => item.id), [b.thread.id, a.thread.id])
  assert.equal(isUnreplied(b.thread), true)
  assert.equal(reminderText(reviewNow(b.board).due).includes('taskboard_upsert'), false)
})

// ── 2026-12-17:主会话归档串(createArchivedThread / metadata / 防重) ─────────────

test('归档串①:createArchivedThread 成对写入 user→model、自动标题占位 pending、手填 title 即主题;不欠回复、不算未读提醒', () => {
  assert.equal(MAX_ARCHIVE_ITEMS, 30)
  assert.equal(MAIN_ARCHIVE_SOURCE, 'main-session-archive')
  const hash = 'a'.repeat(64)
  const made = createArchivedThread(emptyBoard(), {
    messages: [
      { role: 'user', text: 'U1 第一问\n第二行' },
      { role: 'model', text: 'A1 第一答\n\n```js\nconst x = 1\n```' },
      { role: 'user', text: 'U2 追问' },
      { role: 'model', text: 'A2 第二答' },
    ],
    sessionId: 's-1',
    contentHash: hash,
    timeSource: 'clock',
  })
  assert.equal(made.subjectProvided, false)
  const thread = made.thread
  assert.match(thread.id, /^m-1-\d{4}$/u)
  assert.equal(thread.status, 'open')
  assert.equal(thread.subject, 'U1 第一问')
  assert.equal(thread.title, 'U1 第一问')
  assert.equal(thread.titleSource, 'pending')
  assert.deepEqual(thread.messages.map((m) => m.role), ['user', 'model', 'user', 'model'])
  assert.deepEqual(thread.messages.map((m) => m.text), ['U1 第一问\n第二行', 'A1 第一答\n\n```js\nconst x = 1\n```', 'U2 追问', 'A2 第二答'])
  assert.equal(new Set(thread.messages.map((m) => m.id)).size, 4)
  assert.equal(thread.messages.every((m) => m.at === thread.createdAt && m.at === thread.updatedAt), true)
  assert.equal(Object.hasOwn(thread, 'titleError'), false)
  assert.equal(Object.hasOwn(thread.messages[0], 'createTask'), false)
  assert.equal(Object.hasOwn(thread.messages[0], 'images'), false)
  assert.deepEqual(thread.metadata, { source: MAIN_ARCHIVE_SOURCE, sessionId: 's-1', contentHash: hash, timeSource: 'clock' })
  assert.equal(isMainArchivedThread(thread), true)
  assert.equal(isUnreplied(thread), false, '最后一条是模型回复:不欠回复')
  assert.equal(reviewNow(made.board).due.length, 0, '新归档不进未回复提醒')
  assert.deepEqual(summarize(made.board).unreplied, 0)
  assert.equal(unrepliedThreads(made.board).length, 0)
  // 投影每帧都会再 normalizeBoard:metadata 必须原样保留
  assert.deepEqual(normalizeBoard(JSON.parse(JSON.stringify(made.board))).threads[0], thread)
  // 用户之后在信箱里接着回复 → 按现有规则才变成待回复
  const followed = appendMessage(made.board, { threadId: thread.id, role: 'user', text: '用户在信箱里接着问', at: thread.createdAt + 1 })
  assert.equal(isUnreplied(followed.thread), true)
  assert.equal(reviewNow(followed.board).due.length, 1)
  assert.equal(followed.thread.metadata.source, MAIN_ARCHIVE_SOURCE)
  // 手填 title:当作手填主题(不写 title/titleSource),at 原样落到创建 / 每条消息 / 更新
  const manual = createArchivedThread(emptyBoard(), {
    messages: [{ role: 'user', text: '问' }, { role: 'model', text: '答' }],
    title: '  手填标题  ',
    at: 1700000000123,
    sessionId: 's-1',
    contentHash: 'b'.repeat(64),
    timeSource: 'provided',
  })
  assert.equal(manual.subjectProvided, true)
  assert.equal(manual.thread.subject, '手填标题')
  assert.equal(manual.thread.createdAt, 1700000000123)
  assert.equal(manual.thread.updatedAt, 1700000000123)
  assert.deepEqual(manual.thread.messages.map((m) => m.at), [1700000000123, 1700000000123])
  assert.equal(Object.hasOwn(manual.thread, 'title'), false)
  assert.equal(Object.hasOwn(manual.thread, 'titleSource'), false)
  assert.equal(manual.thread.metadata.timeSource, 'provided')
  // 老串(没有 metadata)规范化后一个键都不多;不是归档串
  const legacy = createThread(emptyBoard(), { text: '老串', at: 1000 })
  const normalized = normalizeBoard(legacy.board).threads[0]
  assert.equal(Object.hasOwn(normalized, 'metadata'), false)
  assert.equal(isMainArchivedThread(normalized), false)
  assert.equal(Object.hasOwn(threadView(normalized), 'metadata'), false)
  assert.deepEqual(threadView(thread).metadata, thread.metadata)
  assert.deepEqual(threadView(thread, { detailed: true }).metadata, thread.metadata)
})

test('归档串②:createArchivedThread 拒绝不成对 / 空正文 / 超长 / 超条数 / 超串数;findArchivedByHash 只认归档指纹', () => {
  const base = [{ role: 'user', text: '问' }, { role: 'model', text: '答' }]
  const make = (messages, board = emptyBoard()) => createArchivedThread(board, { messages, sessionId: 's-1', contentHash: 'c'.repeat(64), timeSource: 'clock' })
  assert.throws(() => make([]), /至少需要一对/u)
  assert.throws(() => make([{ role: 'user', text: '只有用户' }]), /成对交替/u)
  assert.throws(() => make([{ role: 'model', text: '只有回复' }, { role: 'user', text: '问' }]), /角色应为 user/u)
  assert.throws(() => make([{ role: 'user', text: 'U1' }, { role: 'user', text: 'U2' }]), /角色应为 model/u)
  assert.throws(() => make([{ role: 'user', text: '问' }, { role: 'model', text: '   ' }]), /回复第 1 轮正文是空的/u)
  assert.throws(() => make([{ role: 'user', text: 'x'.repeat(MAX_MESSAGE_CHARS + 1) }, { role: 'model', text: '答' }]), /最多 20000 个字符/u)
  const tooMany = Array.from({ length: 62 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'model', text: '第' + i + '条' }))
  assert.throws(() => make(tooMany), /最多 60 条消息/u)
  let full = emptyBoard()
  for (let i = 0; i < MAX_THREADS; i += 1) full = createThread(full, { text: '占位 ' + i, at: 1000 + i }).board
  assert.throws(() => make(base, full), /已经有 40 个串/u)
  const hash = 'd'.repeat(64)
  const archived = createArchivedThread(emptyBoard(), { messages: base, sessionId: 's-1', contentHash: hash, timeSource: 'clock' })
  assert.deepEqual(findArchivedByHash(archived.board, hash), archived.thread)
  assert.equal(findArchivedByHash(archived.board, 'e'.repeat(64)), undefined)
  // 手工造的假 metadata(来源不对 / 没有 hash)不参与防重,也不被当成归档串
  const fake = normalizeBoard({ threads: [{ id: 'm-1-1', subject: '假', status: 'open', createdAt: 1, updatedAt: 2, messages: [{ id: 'msg-1', role: 'user', text: '问', at: 1 }, { id: 'msg-2', role: 'model', text: '答', at: 2 }], metadata: { source: 'main-session-archive' } }] })
  assert.equal(findArchivedByHash(fake, hash), undefined)
  assert.equal(findArchivedByHash(fake, undefined), undefined)
})

test('归档串③:metadata 只折白名单键;来源 / 指纹 / 时间来源非法都丢掉,不把任意字段带进投影或工具回执', () => {
  assert.equal(normalizeArchiveMetadata(null), undefined)
  assert.equal(normalizeArchiveMetadata({ source: 'user' }), undefined)
  const stripped = normalizeArchiveMetadata({ source: MAIN_ARCHIVE_SOURCE, secret: 'token', cwd: 'C:/secret', title: 'x' })
  assert.equal(stripped.secret, undefined)
  assert.equal(stripped.cwd, undefined)
  assert.deepEqual(normalizeArchiveMetadata({ source: MAIN_ARCHIVE_SOURCE, sessionId: 'bad/id', contentHash: 'XYZ', timeSource: 'guess' }), { source: MAIN_ARCHIVE_SOURCE })
  assert.deepEqual(
    normalizeArchiveMetadata({ source: MAIN_ARCHIVE_SOURCE, sessionId: 's_1-a', contentHash: 'f'.repeat(64), timeSource: 'provided', extra: 1 }),
    { source: MAIN_ARCHIVE_SOURCE, sessionId: 's_1-a', contentHash: 'f'.repeat(64), timeSource: 'provided' },
  )
  const raw = { id: 'm-1-1', subject: '脏数据', status: 'open', createdAt: 1, updatedAt: 2, messages: [{ role: 'user', text: '问', at: 1 }], metadata: { source: MAIN_ARCHIVE_SOURCE, sessionId: 's-1', cwd: '/home/secret', contentHash: 'nothex' } }
  const folded = normalizeBoard({ threads: [raw] }).threads[0]
  assert.deepEqual(folded.metadata, { source: MAIN_ARCHIVE_SOURCE, sessionId: 's-1' })
  assert.equal(JSON.stringify(folded).includes('secret'), false)
})

// ── 第三十轮(2026-12-17,方案3):信箱串持久保存指派代理名单 ───────────────────────────────────

test('第三十轮·纯逻辑:代理名规则与任务板同口径(小写名 / a/b 嵌套 / Session id 兜底),拒绝 lead / 大写 / 空白 / 下划线别名 / 超长', () => {
  for (const good of ['helper-1', 'team-resume-autopilot-1216', 'agent-12', 'a/b', 'a/b/c', 'session-00000000-0000-4000-8000-000000000001']) {
    assert.equal(normalizeAssignedAgentName(good), good, '合法代理名:' + good)
  }
  assert.equal(normalizeAssignedAgentName('  helper-2  '), 'helper-2')
  for (const bad of ['', '   ', 'lead', 'a/lead', 'lead/x', 'HELPER-1', 'helper_1', 'a//b', 'a/', '/a', 'a b', '中文代理', '1abc', '-abc', 'a'.repeat(65), 'a/' + 'b'.repeat(33), 42, null, undefined]) {
    assert.equal(normalizeAssignedAgentName(bad), undefined, '非法代理名必须拒: ' + JSON.stringify(bad))
  }
  assert.deepEqual(normalizeAssignedAgents([' helper-2 ', 'helper-1', 'helper-2', 'BAD', 'lead', 9]), ['helper-2', 'helper-1'])
  assert.deepEqual(normalizeAssignedAgents(undefined), [])
  assert.deepEqual(normalizeAssignedAgents('helper-1'), [])
  const many = Array.from({ length: 20 }, (_, index) => 'agent-' + (index + 1))
  assert.equal(normalizeAssignedAgents(many).length, MAX_ASSIGNED_AGENTS)
  assert.equal(MAX_ASSIGNED_AGENTS, 16)
  assert.equal(MAX_ASSIGNED_AGENT_NAME_CHARS, 64)
  assert.deepEqual(AGENT_ASSIGN_MODES, ['set', 'add', 'remove'])
  assert.deepEqual(requireAssignedAgents([], 'agents'), [])
  assert.deepEqual(requireAssignedAgents(['helper-1', 'helper-1', ' helper-2 '], 'agents'), ['helper-1', 'helper-2'])
  for (const bad of [undefined, null, 'helper-1', {}, [42], ['helper-1', null], ['lead'], ['HELPER-1s'], ['a b'], ['a'.repeat(65)], many.slice(0, 17)]) {
    assert.throws(() => requireAssignedAgents(bad, 'agents'), /agents/, '非法名单必须抛错: ' + JSON.stringify(bad))
  }
})

test('第三十轮·纯逻辑:assignedAgents 随 normalizeBoard 持久保留、去重去非法项;老串缺键不写键 ≡ []', () => {
  const raw = thread('m-1-1111', '老串', 'open', [{ role: 'user', text: '问', at: 1000 }])
  const old = normalizeBoard({ threads: [raw] }).threads[0]
  assert.equal(Object.hasOwn(old, 'assignedAgents'), false, '老串不凭空多键')
  assert.deepEqual(normalizeAssignedAgents(old.assignedAgents), [])
  const stored = { threads: [{ ...old, assignedAgents: ['helper-1', 'team/verify-2', 'helper-1', 'BAD', 'lead'] }] }
  const once = normalizeBoard(JSON.parse(JSON.stringify(stored)))
  assert.deepEqual(once.threads[0].assignedAgents, ['helper-1', 'team/verify-2'])
  const twice = normalizeBoard(JSON.parse(JSON.stringify(once)))
  assert.deepEqual(twice.threads[0].assignedAgents, ['helper-1', 'team/verify-2'], '再次 normalize 幂等')
  assert.equal(Object.hasOwn(normalizeBoard({ threads: [{ ...old, assignedAgents: [] }] }).threads[0], 'assignedAgents'), false)
  // 视图:未指派没有这个键;指派后出现;detailed 也带
  assert.equal(Object.hasOwn(threadView(once.threads[0]), 'assignedAgents'), true)
  assert.deepEqual(threadView(once.threads[0]).assignedAgents, ['helper-1', 'team/verify-2'])
  assert.equal(Object.hasOwn(threadView(old), 'assignedAgents'), false)
  assert.equal(Object.hasOwn(threadView(raw), 'assignedAgents'), false)
  // 签名:改名单算内容变化
  assert.notEqual(signature({ threads: [old] }), signature(once))
  // 其他写路径(追加消息 / 改状态 / 改标题)保留名单
  const replied = appendMessage(once, { threadId: 'm-1-1111', role: 'model', text: '回', at: 2000 })
  assert.deepEqual(replied.thread.assignedAgents, ['helper-1', 'team/verify-2'])
  const closed = setThreadStatus(once, { threadId: 'm-1-1111', status: 'closed' })
  assert.deepEqual(closed.thread.assignedAgents, ['helper-1', 'team/verify-2'])
  const titled = setThreadTitle(once, { threadId: 'm-1-1111', title: '短标题', titleSource: 'generated' })
  assert.deepEqual(titled.thread.assignedAgents, ['helper-1', 'team/verify-2'])
})

test('第三十轮·纯逻辑:assignThreadAgents set / add / remove / 清空;不动 updatedAt(排序键);未知串 / 非法名单 / 超限不返回新板', () => {
  const first = thread('m-1-1111', '甲', 'open', [{ role: 'user', text: '问甲', at: 1000 }])
  const second = thread('m-2-2222', '乙', 'open', [{ role: 'user', text: '问乙', at: 2000 }])
  const board = { threads: [first, second] }
  const set = assignThreadAgents(board, { threadId: ' m-1-1111 ', agents: [' helper-1 ', 'helper-2', 'helper-1'] })
  assert.equal(set.action, 'updated')
  assert.equal(set.changed, true)
  assert.deepEqual(set.assignedAgents, ['helper-1', 'helper-2'])
  assert.deepEqual(set.thread.assignedAgents, ['helper-1', 'helper-2'])
  assert.equal(set.thread.updatedAt, 1000, '改指派名单不是新消息:updatedAt / 排序键不动')
  assert.deepEqual(set.board.threads[1], normalizeBoard(board).threads[1], '别的串一个字节不动')
  assert.equal(board.threads[0].assignedAgents, undefined, '纯函数不改入参')
  const added = assignThreadAgents(set.board, { threadId: 'm-1-1111', agents: ['team/verify-2'], mode: 'add' })
  assert.deepEqual(added.assignedAgents, ['helper-1', 'helper-2', 'team/verify-2'])
  const replay = assignThreadAgents(added.board, { threadId: 'm-1-1111', agents: ['helper-2', 'helper-1'], mode: 'add' })
  assert.equal(replay.action, 'unchanged')
  assert.equal(replay.changed, false)
  assert.deepEqual(normalizeBoard(replay.board).threads, normalizeBoard(added.board).threads, 'unchanged 名单原样')
  const removed = assignThreadAgents(added.board, { threadId: 'm-1-1111', agents: ['helper-2'], mode: 'remove' })
  assert.deepEqual(removed.assignedAgents, ['helper-1', 'team/verify-2'])
  assert.equal(assignThreadAgents(removed.board, { threadId: 'm-1-1111', agents: ['never-there'], mode: 'remove' }).action, 'unchanged')
  const cleared = assignThreadAgents(removed.board, { threadId: 'm-1-1111', agents: [] })
  assert.equal(cleared.action, 'updated')
  assert.deepEqual(cleared.assignedAgents, [])
  assert.equal(Object.hasOwn(cleared.thread, 'assignedAgents'), false)
  assert.equal(cleared.thread.updatedAt, 1000)
  const full = Array.from({ length: 16 }, (_, index) => 'agent-' + (index + 1))
  const filled = assignThreadAgents(board, { threadId: 'm-1-1111', agents: full })
  assert.throws(() => assignThreadAgents(filled.board, { threadId: 'm-1-1111', agents: ['extra-one'], mode: 'add' }), /超过上限 16/)
  assert.deepEqual(assignThreadAgents(filled.board, { threadId: 'm-1-1111', agents: ['only-one'] }).assignedAgents, ['only-one'])
  for (const bad of [undefined, null, 'm-1-1111', [], {}]) {
    assert.throws(() => assignThreadAgents(board, bad), /threadId/)
  }
  assert.throws(() => assignThreadAgents(board, { threadId: 'm-999-9999', agents: ['helper-1'] }), /没有这个串:m-999-9999/)
  assert.throws(() => assignThreadAgents(emptyBoard(), { threadId: 'm-1-1', agents: ['helper-1'] }), /信箱是空的/)
  for (const bad of [undefined, null, 'helper-1', [42], ['lead'], ['HELPER-1'], ['a b']]) {
    assert.throws(() => assignThreadAgents(board, { threadId: 'm-1-1111', agents: bad }), /agents/)
  }
  assert.throws(() => assignThreadAgents(board, { threadId: 'm-1-1111', agents: ['helper-1'], mode: 'push' }), /mode/)
  const tooMany = Array.from({ length: 17 }, (_, index) => 'agent-' + (index + 1))
  assert.throws(() => assignThreadAgents(board, { threadId: 'm-1-1111', agents: tooMany }), /最多列 16 个/)
  assert.equal(Object.hasOwn(normalizeBoard(board).threads[0], 'assignedAgents'), false, '被拒调用不改原板')
})

test('第三十轮·纯逻辑:runningAgentNamesOf / assignedThreadIdsOf —— 只认完全同名,不认子串 / 前缀 / 大小写 / 别的种类行', () => {
  const rows = [
    { kind: 'child', id: 'child-a', path: 'helper-1', activity: 'running', label: '[mailbox=m-9-9999] 旧标签' },
    { kind: 'child', id: 'child-b', path: 'team/verify-2', activity: 'running', label: '嵌套名' },
    { kind: 'child', id: 'session-child-9', activity: 'running', label: '历史无名代理' },
    { kind: 'child', id: 'child-c', path: 'helper-1-2', activity: 'running', label: '近似名' },
    { kind: 'child', id: 'child-d', path: 'old-agent', activity: 'inactive', label: '已停' },
    { kind: 'diagnostic', id: 'diag', path: 'diag-agent', activity: 'running', reason: 'unavailable' },
  ]
  const running = runningAgentNamesOf(rows)
  assert.deepEqual([...running].sort(), ['helper-1', 'helper-1-2', 'team/verify-2', 'session-child-9'].sort())
  const threads = [
    { id: 'm-1-1', assignedAgents: ['helper-1'] },
    { id: 'm-2-2', assignedAgents: ['helper'] },
    { id: 'm-3-3', assignedAgents: ['team/verify-2'] },
    { id: 'm-4-4', assignedAgents: ['verify-2'] },
    { id: 'm-5-5', assignedAgents: ['HELPER-1'] },
    { id: 'm-6-6', assignedAgents: ['old-agent'] },
    { id: 'm-7-7', assignedAgents: ['session-child-9'] },
    { id: 'm-8-8' },
  ]
  assert.deepEqual([...assignedThreadIdsOf(threads, running)].sort(), ['m-1-1', 'm-3-3', 'm-7-7'])
  assert.equal(assignedThreadIdsOf(threads, new Set()).size, 0)
  assert.equal(assignedThreadIdsOf(threads, new Set(['helper-1'])).has('m-5-5'), false, '大小写不同不算同一代理')
})
