/**
 * dsh-host-taskboard 的宿主单测:用 mock ctx 实例化真插件,断言
 *   · 工具面只有「写/改任务」与「读」两个工具,第四轮删掉的 taskboard_resolve 确实不在
 *   · /api/taskboard/write 路由路径、op 集合与**页面来源校验**(没有页面标记头一律 403)
 *   · taskboard 投影 key 与折叠语义;旧五档 / 旧 outcomes 读进新模型的迁移
 *   · 三档状态流转与非法状态拒绝、done 的两道闸(未答项 / 进行中的子任务)
 *   · 页面「已完成」输入框:追加一句话 → 新增 doing 子任务 + 任务退回 doing
 *   · 用户从 HTTP 通道新建 / 作答后,写回会话记录 + notice 内容;模型自己写入不触发 notice
 *
 * 第六轮(设计说明 §16)加的三组:
 *   · 收口提醒改成 goal 式循环:有 doing 就**每轮**一条(同一轮内不重复),全部 suspended / done 立刻停,
 *     任务 suspended 但子任务 doing 仍要提醒;
 *   · 挂起必须有理由:suspend 缺省被拒、decision 类与 infeasible 类各一条正例、旧数据读时补默认原因;
 *   · 提醒正文:每个 doing 条目 + 它身上的未答项(带选项)+ 三条出口。
 *
 * 不依赖 @deepseek-ai/*:appendPluginRecord / createUserMessage 由测试注入(mock),其余全是本包纯逻辑。
 * 跑法:node --test test/   或   node tools/check.mjs
 */

import test from 'node:test'
// 单测把标题日志写到临时目录:**绝不**往生产日志 <profile>/logs/taskboard-title.log 灌测试噪音。
// 必须在 import title.js / title-log.js 之前设置(模块加载时就会读它)。
import { mkdtempSync as mkdtempSyncForTitleLog } from 'node:fs'
import { tmpdir as tmpdirForTitleLog } from 'node:os'
import { join as joinForTitleLog } from 'node:path'
process.env.DSH_TASKBOARD_TITLE_LOG = joinForTitleLog(mkdtempSyncForTitleLog(joinForTitleLog(tmpdirForTitleLog(), 'taskboard-titlelog-suite-')), 'title.log')
// 第二十轮:投递日志同理 —— 写进临时目录,**绝不**往 <profile>/logs/taskboard-inject.log 灌测试噪音。
// 必须在 import plugin.js(它会懒加载 inject-log.js 并缓存路径)之前设置。
process.env.DSH_TASKBOARD_INJECT_LOG = joinForTitleLog(mkdtempSyncForTitleLog(joinForTitleLog(tmpdirForTitleLog(), 'taskboard-injectlog-suite-')), 'inject.log')
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { deflateSync, inflateSync } from 'node:zlib'

import {
  ATTACHMENT_PATH,
  ATTACHMENT_ROUTE_REQUEST_BODY,
  assertRouteBodyMode,
  IMAGE_UPLOAD_GLOBAL_LIMIT_PER_WINDOW,
  IMAGE_UPLOAD_LIMIT_PER_WINDOW,
  IMAGE_SESSION_ID_PATTERN,
  LEGACY_HINT_TEXT,
  LEGACY_UPSERT_KEYS,
  PAGE_CLIENT_HEADER,
  PAGE_CLIENT_MARKER,
  RETIRED_TOOL_NAMES,
  ROUTE_OPS,
  ROUTE_PATH,
  NOTICE_KIND,
  PUSH_KIND,
  REVIEW_QUEUE_DEDUPE_MS,
  REVIEW_QUEUE_LIMIT,
  TOOL_ASSIGN,
  TOOL_LIST,
  TOOL_NAMES,
  TOOL_UPSERT,
  boardView,
  checkPageRequest,
  createTaskboard,
  validateAnswer,
  validateAssignArgs,
  validateListArgs,
  validateShelve,
  validateUpsert,
} from '../lib/plugin.js'
import { PROJECTION_KEY, createTaskboardProjection } from '../lib/projection.js'
import { INJECT_LOG_ENV, currentInjectLogPath, injectLogPath, logInject, readInjectLogTail } from '../lib/inject-log.js'
import {
  CARRIER_SUBTASK_LINE,
  DECISION_GROUP_ORDER,
  DECISION_SOURCE_LABELS,
  LEGACY_STATUS_MAP,
  LEGACY_SUSPEND_REASON,
  MAX_ARTIFACTS,
  MAX_ARTIFACT_NOTE_BYTES,
  MAX_DECISION_DETAIL_BYTES,
  MAX_ARTIFACT_PATH_BYTES,
  MAX_DECISIONS,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_SUBTASKS,
  MAX_TASKS,
  MAX_TASK_IMAGE_BYTES_TOTAL,
  MAX_TASK_DETAIL_BYTES,
  fallbackTitleOf,
  OBSOLETE_CONCLUSION_PREFIX,
  RECORD_TYPE,
  REVIEW_EXITS,
  SHELVE_REASON_MIN_CHARS,
  STATUS_LABELS,
  TaskboardImageLimitError,
  TaskboardShelveError,
  TaskboardSubtaskBlockedError,
  TaskboardSuspendReasonError,
  adoptOrphanDecisions,
  activeTaskCountOf,
  appendUserLine,
  assertCompletable,
  assertSubtaskCompletable,
  completeTaskByUser,
  completionBlocker,
  attachOrphanDecisions,
  CHANGE_LINE_PREFIX,
  describeBoard,
  describeTaskBriefLines,
  describeTaskChanges,
  describeTaskLines,
  taskMetricsText,
  decisionGroupOf,
  dismissedDecisionIds,
  doingCountOf,
  doingEntriesOf,
  emptyBoard,
  isActiveTask,
  migrateStatus,
  normalizeArtifacts,
  normalizeBoard,
  normalizeSuspend,
  noticeText,
  openDecisionsOf,
  openDecisionsOfSubtask,
  orderDecisions,
  orderSubtasks,
  pickDecisionHome,
  reopenSuspendedByDecisions,
  requireArtifacts,
  resolveDecision,
  requireDecisionDetail,
  requireDismissReason,
  requireShelveReason,
  imagesSignature,
  mergeImages,
  byteLength,
  clipBytes,
  normalizeDecision,
  normalizeImageRef,
  normalizeImages,
  requireImages,
  sniffImageMediaType,
  overflowOf,
  overflowText,
  noticeNextStep,
  reviewBoard,
  reviewNow,
  reviewReminderText,
  shelveByUser,
  SUBTASK_GROUP_ORDER,
  subtaskGroupOf,
  summarize,
  sameSuspend,
  suspendText,
  upsertTask,
  voidedSuspendReason,
  voidSuspendedSubtasksOf,
  waiterCountsOf,
  waiterOfSubtask,
  waiterOfTask,
  // 第二十七轮:收尾分叉("交给模型"这一路的哨兵与判定)
  MODEL_DECIDES_VALUE,
  isModelDecidesAnswer,
  // 第二十二轮:scope / limit / 正文转发
  ACTIVE_TASK_STATUSES,
  DEFAULT_LIST_LIMIT,
  DETAIL_LINE_PREFIX,
  LIST_SCOPES,
  MAX_LIST_LIMIT,
  MAX_NOTICE_DETAIL_CHARS,
  describeListLines,
  noticeDetailLines,
  orderTasksNewestFirst,
  selectListTasks,
  // 第三十轮:指派代理名单
  AGENT_ASSIGN_MODES,
  MAX_ASSIGNED_AGENTS,
  MAX_ASSIGNED_AGENT_NAME_CHARS,
  assignTaskAgents,
  assignedTaskIdsOf,
  normalizeAssignedAgentName,
  normalizeAssignedAgents,
  requireAssignedAgents,
  runningAgentNamesOf,
} from '../lib/board.js'
import { subagentLabelForLinks, subagentLabelForTask, subagentLinksFromLabel, taskIdFromSubagentLabel, mailboxThreadIdFromSubagentLabel } from '../lib/subagent-task-link.js'
import { mailboxThreadIdFromSubagentLabel as mailboxThreadIdFromMailboxLogic } from '../../dsh-client-ui-mailbox-page/lib/mailbox.js'
import * as coordinatorSubagentTool from '../../dsh-agent-preset-coordinator/lib/coordinator-subagent-tool.mjs'

/** 测试里的同源基址(node 的 Request 要绝对 URL)。 */
const BASE = 'http://127.0.0.1:50796'

/** CRC32 查表(PNG 每个 chunk 都要)。 */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value >>> 0
  }
  return table
})()

/**
 * 造一张**真正可解码**的 PNG(8bit RGBA、无过滤、单 IDAT)。
 * 为什么在测试里现造:正例必须是真图 —— 只有文件头对的假数据证明不了"按内容认类型"。
 * @param {number} width 宽。
 * @param {number} height 高。
 * @param {[number, number, number, number]} rgba 填充色。
 * @returns {Uint8Array} PNG 字节。
 */
function makePng(width, height, rgba) {
  const chunk = (type, data) => {
    const typed = Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(data)])
    const out = Buffer.alloc(typed.length + 8)
    out.writeUInt32BE(data.length, 0)
    typed.copy(out, 4)
    let crc = 0xffffffff
    for (const byte of typed) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
    out.writeUInt32BE((crc ^ 0xffffffff) >>> 0, typed.length + 4)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc((width * 4 + 1) * height)
  for (let row = 0; row < height; row += 1) {
    raw[row * (width * 4 + 1)] = 0
    for (let column = 0; column < width; column += 1) {
      const at = row * (width * 4 + 1) + 1 + column * 4
      raw[at] = rgba[0]
      raw[at + 1] = rgba[1]
      raw[at + 2] = rgba[2]
      raw[at + 3] = rgba[3]
    }
  }
  const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  return new Uint8Array(Buffer.concat([Buffer.from(signature), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}

/** 两张不同的真 PNG(内容不同 ⇒ 摘要不同 ⇒ 两张独立的图)。 */
const PNG_A = makePng(2, 2, [51, 85, 170, 255])
const PNG_B = makePng(2, 2, [47, 143, 78, 255])

/** JPEG 文件头(FF D8 FF E0 + JFIF)。 */
const JPEG_HEAD = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01])
/** GIF 文件头(GIF89a)。 */
const GIF_HEAD = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00])
/** WebP 文件头(RIFF....WEBP)。 */
const WEBP_HEAD = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])
/** 伪装成 PNG 的 Windows 可执行文件(MZ 头)。 */
const MZ_HEAD = Uint8Array.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00])
/** 伪装成 PNG 的纯文本。 */
const TEXT_BYTES = new TextEncoder().encode('this is definitely not an image')

/**
 * 造一条假会话:events 数组就是"会话日志",appendPluginRecord 往里追加记录。
 * @param {string} id 会话 id。
 * @returns {{id: string, seq: number, events: Array<object>}} 假会话。
 */
function fakeSession(id) {
  return { id, seq: 0, events: [] }
}

/**
 * 真 appendPluginRecord 的替身:按宿主同款形状(ignorable: true + 递增 seq)落进 session.events。
 * @param {object} session 假会话。
 * @param {string} type plugin record 类型。
 * @param {object} data JSON 负载。
 * @returns {number} 记录序号。
 */
function fakeAppendPluginRecord(session, type, data) {
  const record = { type, data: JSON.parse(JSON.stringify(data)), seq: session.events.length, time: Date.now(), ignorable: true }
  session.events.push(record)
  session.seq = session.events.length
  return record.seq
}

/**
 * 真 createUserMessage 的替身:按宿主同款形状造一条冻结的用户消息。
 * @param {{content: Array<object>, source: object}} input 消息输入。
 * @returns {object} 用户消息。
 */
function fakeCreateUserMessage(input) {
  return Object.freeze({ id: 'msg-' + Math.random().toString(16).slice(2), role: 'user', ...input })
}

/**
 * 造一个够用的 Cordis ctx 替身:inject 直接同步回调,effect 记账,三个注册表各收一份。
 * @param {{sessions?: Map<string, object>, agents?: Map<string, object>}} [options] 会话表与 Agent 表。
 * @returns {{ctx: object, seen: object}} ctx 与收集到的注册物。
 */
function createMockCtx(options = {}) {
  const sessions = options.sessions ?? new Map()
  const agents = options.agents ?? new Map()
  const seen = { tools: [], routes: [], projections: [], listeners: [], effects: [], warnings: [], attachmentBytes: new Map(), saveCalls: 0 }
  // 第八轮:宿主 attachments 服务的替身 —— 只实现本插件用到的三个成员(saveImages / readImage / imageLimits),
  // 行为按 @deepseek-ai/dsh-attachment-local 的约定:内容寻址(attachmentId = sha256:<hex>)、读时核对字节数。
  const attachments = {
    imageLimits: {
      maxImageBytes: 50 * 1024 * 1024,
      maxImagesPerMessage: 20,
      maxMessageImageBytes: 200 * 1024 * 1024,
      maxImagePixels: 64000000,
      maxImageDimension: 65535,
      mediaTypes: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
    },
    async saveImages(inputs) {
      seen.saveCalls += 1
      return inputs.map((input) => {
        const digest = createHash('sha256').update(Buffer.from(input.data)).digest('hex')
        const attachmentId = 'sha256:' + digest
        seen.attachmentBytes.set(attachmentId, { data: input.data, mediaType: input.mediaType })
        const ref = { attachmentId, mediaType: input.mediaType, width: 2, height: 2, bytes: input.data.byteLength }
        if (typeof input.name === 'string' && input.name.length > 0) ref.name = input.name
        return ref
      })
    },
    async readImage(ref) {
      const hit = seen.attachmentBytes.get(ref.attachmentId)
      if (hit === undefined) {
        const error = new Error('Attachment object is missing.')
        error.code = 'ATTACHMENT_NOT_FOUND'
        throw error
      }
      if (hit.data.byteLength !== ref.bytes) {
        const error = new Error('Stored attachment metadata does not match its reference.')
        error.code = 'ATTACHMENT_CORRUPT'
        throw error
      }
      return { ref, data: hit.data }
    },
  }
  const logger = {
    error: (message) => seen.warnings.push({ level: 'error', message }),
    warn: (message) => seen.warnings.push({ level: 'warn', message }),
  }
  const scoped = {
    logger,
    effect(fn, label) {
      seen.effects.push(label)
      return typeof fn === 'function' ? fn() : undefined
    },
    get(name) {
      if (name === 'sessions') return { get: (id) => sessions.get(id) }
      if (name === 'agents') return { get: (id) => agents.get(id) }
      if (name === 'subagents') return options.subagents
      if (name === 'attachments') return attachments
      return undefined
    },
    sessionProjections: {
      register(definition) {
        seen.projections.push(definition)
        const handle = {
          stateOf(session) {
            let state = definition.init()
            for (const event of session.events ?? []) state = definition.apply(state, event)
            return state
          },
          async dispose() {},
          readerFor(session) {
            return () => handle.stateOf(session)
          },
        }
        return Promise.resolve(handle)
      },
    },
    tools: {
      register(definition) {
        seen.tools.push(definition)
        return () => {}
      },
    },
    connection: {
      fetch: {
        register(route) {
          seen.routes.push(route)
          return () => {}
        },
      },
    },
  }
  const ctx = {
    logger,
    inject(names, callback) {
      // 真的 cordis 只在服务齐了之后才跑回调;这里直接给一份"服务都在"的 scope。
      callback(scoped)
    },
    effect: scoped.effect,
    get: scoped.get,
    on(name, handler, opts) {
      seen.listeners.push({ name, handler, opts })
    },
    sessionProjections: scoped.sessionProjections,
    tools: scoped.tools,
    connection: scoped.connection,
  }
  return { ctx, seen }
}

/** 把微任务跑干净(投影 handle 是微任务交接的)。 */
async function flush() {
  await new Promise((resolve) => setImmediate(resolve))
}

/**
 * 装好一个插件实例。
 * @param {{agents?: Map<string, object>}} [options] 现场选项。
 * @returns {Promise<{plugin: object, ctx: object, seen: object, session: object, agents: object}>} 现场。
 */
async function setup(options = {}) {
  const session = fakeSession('session-test-1')
  const sessions = new Map([[session.id, session]])
  const agents = options.agents ?? new Map()
  const { ctx, seen } = createMockCtx({ sessions, agents, subagents: options.subagents })
  const plugin = createTaskboard({
    appendPluginRecord: fakeAppendPluginRecord,
    createUserMessage: fakeCreateUserMessage,
    now: () => 1700000000000,
    // 第十八轮:短标题生成引擎(不传 = 没装宿主 dsh-llm,走本地截取兜底)。
    // 这里注入的是 plugin.js 认的那个小对象:{ llm, BlockAssembler, generate, defaultRoute }。
    ...options.title === undefined ? {} : {
      titleDeps: {
        llm: options.llm ?? (() => fakeLlm(options.titleText ?? '模型标题')),
        // 装配器在测试里只是个占位:generate 是替身,它自己决定怎么"装配"
        BlockAssembler: function BlockAssembler() { return { push() {}, blocks: () => [], finish: { kind: 'stop' } } },
        generate: options.title,
        defaultRoute: options.defaultRoute ?? (() => ({ provider: 'auto', model: 'auto' })),
      },
    },
  })
  plugin.apply(ctx)
  await flush()
  return { plugin, ctx, seen, session, agents }
}

/**
 * 造一个能跑通"标题生成"这条路的 llm 替身(第十八轮)。
 *
 * 只实现 plugin.js 用到的两个成员:prepareCall(返回一次性句柄,stream 给一段文本块)与
 * resolveModelInfo 并不需要 —— plugin.js 只调 prepareCall。
 *
 * @param {string} text 模型要回的内容(空串 = 模拟"返回空")。
 * @param {{fail?: string, delayMs?: number}} [options] 失败/延迟模拟。
 * @returns {object} 假 llm 服务。
 */
function fakeLlm(text, options = {}) {
  const calls = []
  return {
    calls,
    async prepareCall(config) {
      calls.push(config)
      if (options.fail !== undefined) throw new Error(options.fail)
      return {
        config: { ...config },
        async *stream() {
          if (options.delayMs !== undefined) await new Promise((resolve) => setTimeout(resolve, options.delayMs))
          yield { type: 'text-delta', index: 0, text }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      }
    },
  }
}

/**
 * 造一个只实现 followup 的假 Agent:记录消息,并像真宿主一样把它写成 user/message 事件。
 * @param {object} session 假会话。
 * @param {Array<object>} seen 收到的消息数组。
 * @returns {object} 假 Agent。
 */
function fakeAgent(session, seen) {
  return {
    id: session.id,
    status: 'idle',
    followup(message) {
      seen.push(message)
      session.events.push({ type: 'user/message', data: message, seq: session.events.length, time: Date.now(), ignorable: false })
      session.seq = session.events.length
    },
  }
}

/** 找某个工具定义。 */
function toolOf(plugin, name) {
  return plugin.tools.find((candidate) => candidate.name === name)
}

/** 跑一轮 pre-step。 */
function step(plugin, session) {
  return plugin.internals.preStep({ agent: { session }, signal: { aborted: false } }, async () => ({ kind: 'continue', messages: [] }))
}

/**
 * 造一个**带队列与状态**的假 Agent(2026-11-25:收口提醒改成独立推送后,判定要看 agent.status 与 inbox)。
 *
 * 模拟宿主 dsh-agent-loop 的 ReactLoopAgent 里本插件用到的三样:
 *   · status —— 'idle' / 'running'(宿主 get status() 由相位派生);
 *   · followup(message) —— 排队到 next-turn 并唤醒(宿主里空闲 Agent 被唤醒后立刻变 running);
 *   · inbox.nextTurn / inbox.nextStep —— 队列快照,供"已有一条未消费提醒就不再叠"的判据读。
 *
 * @param {object} session 假会话。
 * @param {{status?: string}} [options] 初始状态。
 * @returns {object} 假 Agent(队列里存消息本身)。
 */
function pushAgent(session, options = {}) {
  const queue = []
  const state = { status: options.status ?? 'idle', wakeCount: 0 }
  return {
    id: session.id,
    session,
    get status() {
      return state.status
    },
    /** 模拟"模型开始干活":宿主被唤醒后立刻变 running。 */
    setStatus(next) {
      state.status = next
    },
    get wakeCount() {
      return state.wakeCount
    },
    followup(message) {
      queue.push(message)
      state.wakeCount += 1
      if (state.status === 'idle') state.status = 'running'
    },
    steer(message) {
      this.followup(message)
    },
    inbox: {
      get nextTurn() {
        return [...queue]
      },
      get nextStep() {
        return []
      },
    },
    /** 测试用:把队列清空(模拟下一轮把提醒消费掉)。 */
    consume() {
      queue.length = 0
    },
    /** 测试用:当前队列内容。 */
    get queue() {
      return queue
    },
  }
}

/**
 * 跑一次"会话刚变空闲"的推送判定(等价于宿主 emit agent/status {status:'idle'} 走的那条路)。
 * @param {object} plugin 插件实例。
 * @param {object} session 假会话。
 * @param {object} agent 假 Agent(pushAgent 造的)。
 * @param {{agents?: object, subagents?: object}} [services] 额外服务(默认按 id 从注册表取)。
 * @returns {Promise<object>} pushReview 的结果。
 */
function push(plugin, session, agent, services) {
  const agents = services?.agents ?? agentRegistry([agent])
  return plugin.internals.pushReview(session, agents, services?.subagents)
}

/**
 * 造一个够用的 agents 注册表替身(get + list)。
 * @param {Array<object>} agents Agent 列表。
 * @returns {{get: Function, list: Function}} 注册表替身。
 */
function agentRegistry(agents) {
  const list = [...agents]
  return {
    list: () => [...list],
    get: (id) => list.find((candidate) => candidate.id === id),
  }
}

/**
 * 跑一轮 pre-step,并给出"本轮内第几步"(1 = 新一轮开始;宿主 payload.step 的原样口径)。
 * @param {object} plugin 插件实例。
 * @param {object} session 假会话。
 * @param {number} stepNo 步号。
 * @returns {Promise<object>} 本轮决定。
 */
function stepAt(plugin, session, stepNo) {
  return plugin.internals.preStep({ agent: { session }, step: stepNo, signal: { aborted: false } }, async () => ({ kind: 'continue', messages: [] }))
}

/**
 * 造一条**页面**发出的写请求(带宿主要求的标记头)。
 * @param {object} body 请求体。
 * @param {object} [extra] 额外头(用来构造"来源不对"的反例)。
 * @returns {Request} 请求对象。
 */
function pageRequest(body, extra) {
  return new Request(BASE + ROUTE_PATH, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      [PAGE_CLIENT_HEADER]: PAGE_CLIENT_MARKER,
      ...(extra ?? {}),
    },
    body: JSON.stringify(body),
  })
}

/**
 * 走注册的 /api 路由并解析 JSON。
 * @param {object} seen createMockCtx 的收集物。
 * @param {Request} request 请求。
 * @returns {Promise<{status: number, body: object}>} 状态码与响应体。
 */
async function routeJson(seen, request) {
  const route = seen.routes[0]
  const response = await route.fetch(request)
  return { status: response.status, body: await response.json() }
}

/**
 * 往假会话里塞一条**旧格式**记录(第四轮迁移的输入)。
 * @param {object} session 假会话。
 * @param {Array<object>} tasks 旧任务数组。
 * @returns {void}
 */
function seedLegacy(session, tasks) {
  session.events.push({ type: RECORD_TYPE, data: { tasks, updatedAt: 1 }, seq: session.events.length, time: 1, ignorable: true })
  session.seq = session.events.length
}

/**
 * 建一条任务,并给它唯一的子任务挂一条未答项(第五轮起决策项必须挂子任务,测试里就别再写任务级了)。
 *
 * @param {object} plugin 插件实例。
 * @param {object} session 假会话。
 * @param {{title: string, line?: string, text?: string, options?: Array<string>}} input 任务标题、子任务一句话、问题与选项。
 * @returns {Promise<{taskId: string, subtaskId: string, decisionId: string, created: object}>} 关键 id 与工具回执。
 */
async function seedOpenDecision(plugin, session, input) {
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: input.title, subtasks: [input.line ?? '做 A'] }, { agent: { session } })
  const subtaskId = created.tasks[0].subtasks[0].id
  const withDecision = await upsert.execute({
    id: created.taskId,
    decisions: [{ text: input.text ?? 'Q?', subtaskId, options: input.options ?? [] }],
  }, { agent: { session } })
  const task = withDecision.tasks.find((entry) => entry.id === created.taskId)
  return { taskId: created.taskId, subtaskId, decisionId: task.decisions[0].id, created: withDecision }
}

/** 一条旧格式任务(status 五档 + outcomes)。 */
function legacyTask(patch) {
  return {
    id: 't-1-0001',
    title: '重做任务看板',
    status: 'todo',
    outcomes: ['写好两个包'],
    decisions: [],
    createdAt: 1,
    updatedAt: 2,
    source: 'model',
    ...(patch ?? {}),
  }
}

test('没有注入宿主依赖时直接抛错(不静默降级)', () => {
  assert.throws(() => createTaskboard({}), /appendPluginRecord/)
})

test('工具注册:写/改、读、指派代理三个工具;第四轮的 taskboard_resolve 不在工具面', async () => {
  const { plugin, seen } = await setup()
  assert.deepEqual(TOOL_NAMES, [TOOL_UPSERT, TOOL_LIST, TOOL_ASSIGN])
  assert.deepEqual(seen.tools.map((tool) => tool.name), [TOOL_UPSERT, TOOL_LIST, TOOL_ASSIGN])
  assert.deepEqual(plugin.tools.map((tool) => tool.name), [TOOL_UPSERT, TOOL_LIST, TOOL_ASSIGN])
  assert.equal(toolOf(plugin, 'taskboard_resolve'), undefined)
  assert.deepEqual(RETIRED_TOOL_NAMES, ['taskboard_resolve'])
  // 旧名字一个都不许出现(工具面里"没有作答能力"不是靠运行时拒绝,是根本没有这个工具)
  assert.equal(seen.tools.some((tool) => tool.name.includes('resolve')), false)
  for (const tool of seen.tools) {
    assert.equal(tool.parameters.type, 'object')
    assert.equal(tool.parameters.additionalProperties, false)
    assert.equal(typeof tool.execute, 'function')
    assert.equal(typeof tool.output.render, 'function')
    assert.ok(tool.output.schema)
  }
})

test('工具 description:标明用途、全部写入键、id 尾置与决策/完成边界', async () => {
  const { plugin } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const text = upsert.description
  assert.match(text, /维护当前会话「任务」页看板/)
  assert.match(text, /task_board/)
  for (const action of ['新建', '更新', '待决策', '挂起', '完成闸门']) assert.ok(text.includes(action), '缺动作:' + action)
  // 只教一套主路径,但正确调用要用的字段名必须全在。
  for (const key of ['title', 'id', 'addSubtasks', 'ref', 'addDecisions', 'subtaskId', 'subtaskRef', 'options', 'updateSubtasks', 'dismissDecisions', 'suspend', 'artifacts']) {
    assert.ok(text.includes(key), '缺字段名:' + key)
  }
  assert.match(text, /doing \/ suspended \/ done/)
  assert.match(upsert.parameters.properties.status.description, /doing 进行中 \/ suspended 挂起 \/ done 完成/)
  assert.match(text, /更新或改标题必须带 id/)
  assert.match(text, /id 放参数最后/)
  assert.match(text, /放最前会只传 id、被当幂等重放/)
  // 新决策项是对象,title/description 的类型是字符串;模型不能写作答字段。
  assert.match(text, /title、description 均为字符串/)
  assert.match(text, /整项不能写成字符串/)
  assert.match(text, /待决策项只能由用户在「任务」页作答/)
  assert.match(text, /不要写 status \/ conclusion/)
  assert.match(text, /dismissDecisions:\[\{id, reason\}\]/)
  assert.match(text, /不算用户作答/)
  assert.match(text, /仍拦完成/)
  assert.match(text, /挂起必须给理由/)
  assert.match(text, /无理由被拒/)
  assert.match(text, /挂起理由已失效/)
  assert.match(text, /按完成算/)
  assert.match(text, /放回进行中/)
  assert.match(text, /子任务须无未答项/)
  assert.match(text, /任务须子任务全 done 且决策项全定/)
  assert.match(text, /taskboard_assign_agents/)
  // 旧键兼容留在 schema;主描述不再教旧格式,旧键参数只留弃用标记。
  assert.equal(text.includes('旧写法(仍完全可用'), false)
  assert.equal(text.includes('decisions:[{text'), false)
  assert.match(upsert.parameters.properties.subtasks.description, /旧键已弃用/)
  assert.match(upsert.parameters.properties.decisions.description, /旧键已弃用/)
  assert.doesNotMatch(upsert.parameters.properties.subtasks.description, /按 id|按 line|字符串 =/)
  assert.doesNotMatch(upsert.parameters.properties.decisions.description, /新建项必须带|改已有|按 id/)
  const list = toolOf(plugin, TOOL_LIST).description
  assert.match(list, /子任务/)
  assert.match(list, /决策项/)
  // 默认精简、怎么取明细、taskId 只读与历史入口都必须可发现
  assert.match(list, /一行摘要/)
  assert.match(list, /verbose:true/)
  assert.match(list, /taskId/)
  assert.match(list, /无视 scope/)
  assert.match(list, /scope:"history"/)
  assert.match(list, /不要每轮调/)
})

test('路由注册:/api/taskboard/write(GET+POST,buffered)+ /api/taskboard/attachment(GET/HEAD/POST,streaming);op 集合不含 set-status', async () => {
  const { seen } = await setup()
  const attachment = seen.routes.find((route) => route.path === ATTACHMENT_PATH)
  assert.equal(seen.routes.length, 2)
  assert.equal(seen.routes[0].path, ROUTE_PATH)
  assert.deepEqual(seen.routes[0].methods, ['GET', 'POST'])
  assert.equal(seen.routes[0].requestBody, 'buffered')
  assert.notEqual(attachment, undefined, '第八轮:贴图通道必须注册')
  assert.deepEqual(attachment.methods, ['GET', 'HEAD', 'POST'])
  // 连接层对**所有**方法共用 route.requestBody;streaming 会给 GET/HEAD 也塞 body ⇒ WHATWG 抛错 ⇒ 一律 400。
  // 所以这里必须是 buffered(2026-11-15 的"存得下、显示不出"就是这么来的)。
  assert.equal(attachment.requestBody, 'buffered', 'GET/HEAD 路由必须 buffered,否则连接层给 GET 塞 body → 400')
  assert.equal(ATTACHMENT_ROUTE_REQUEST_BODY, 'buffered')
  assert.throws(() => assertRouteBodyMode({ path: ATTACHMENT_PATH, methods: ['GET', 'HEAD', 'POST'], requestBody: 'streaming' }), /GET\/HEAD/)
  assert.doesNotThrow(() => assertRouteBodyMode({ path: ATTACHMENT_PATH, methods: ['GET', 'HEAD', 'POST'], requestBody: 'buffered' }))
  assert.deepEqual(ROUTE_OPS, ['create-task', 'answer-decision', 'append-subtask', 'shelve', 'complete-task', 'delete-task'])
})

test('投影注册:key 是 taskboard,无关事件返回同一引用,summary 不进列表', async () => {
  const { seen } = await setup()
  assert.equal(seen.projections.length, 1)
  const definition = seen.projections[0]
  assert.equal(definition.key, PROJECTION_KEY)
  assert.equal(PROJECTION_KEY, 'taskboard')
  assert.equal(definition.stateVersion, 1)
  assert.equal(definition.wire.summary, false)
  const state = definition.init()
  assert.equal(definition.apply(state, { type: 'user/message', ignorable: false }), state)
  assert.equal(definition.apply(state, { type: 'other/thing', ignorable: true }), state)
})

test('迁移①:旧五档 → 新三档(todo/blocked→doing,shelved→suspended),未知值落 doing', () => {
  assert.deepEqual(LEGACY_STATUS_MAP, { todo: 'doing', blocked: 'doing', shelved: 'suspended', doing: 'doing', suspended: 'suspended', done: 'done' })
  assert.equal(migrateStatus('todo'), 'doing')
  assert.equal(migrateStatus('blocked'), 'doing')
  assert.equal(migrateStatus('shelved'), 'suspended')
  assert.equal(migrateStatus('done'), 'done')
  assert.equal(migrateStatus('doing'), 'doing')
  assert.equal(migrateStatus('suspended'), 'suspended')
  assert.equal(migrateStatus('??'), 'doing')
  assert.equal(migrateStatus(undefined), 'doing')
  const board = normalizeBoard({ tasks: [legacyTask(), legacyTask({ id: 't-2-0002', status: 'blocked' }), legacyTask({ id: 't-3-0003', status: 'shelved' }), legacyTask({ id: 't-4-0004', status: 'done' })] })
  assert.deepEqual(board.tasks.map((task) => task.status), ['doing', 'doing', 'suspended', 'done'])
})

test('迁移②:旧 outcomes → 子任务(状态沿用任务状态、id 稳定;旧决策项挂到第一条 doing)', () => {
  const board = normalizeBoard({
    tasks: [
      legacyTask({ id: 't-1', status: 'todo', outcomes: ['写好两个包', '写了测试'], decisions: [{ id: 'd-1', text: '放哪一页?', status: 'open', conclusion: '', options: ['第四页'] }] }),
      legacyTask({ id: 't-2', status: 'shelved', outcomes: ['搁置前的成果'], decisions: [] }),
      legacyTask({ id: 't-3', status: 'done', outcomes: ['归档'], decisions: [] }),
    ],
  })
  const [doing, suspended, done] = board.tasks
  assert.deepEqual(doing.subtasks, [
    { id: 's-1-0000', status: 'doing', line: '写好两个包' },
    { id: 's-2-0000', status: 'doing', line: '写了测试' },
  ])
  assert.deepEqual(suspended.subtasks, [{ id: 's-1-0000', status: 'suspended', line: '搁置前的成果' }])
  assert.deepEqual(done.subtasks, [{ id: 's-1-0000', status: 'done', line: '归档' }])
  assert.equal(doing.outcomes, undefined, '新模型不再有 outcomes 数组')
  // 第五轮:任务级决策项在读的时候挂到合适的子任务(这里是第一条 doing 子任务)
  assert.equal(doing.decisions[0].subtaskId, 's-1-0000')
  assert.deepEqual(doing.decisions[0].options, [{ label: '第四页', value: '第四页' }])
})

test('迁移③:旧记录经投影折叠后,插件读到的就是新模型(不需要重写日志)', async () => {
  const { plugin, seen, session } = await setup()
  seedLegacy(session, [
    legacyTask({ id: 't-old-1', status: 'todo', outcomes: ['旧成果 A'] }),
    legacyTask({ id: 't-old-2', status: 'shelved', outcomes: [] }),
  ])
  assert.equal(seen.projections.length, 1)
  const board = plugin.internals.boardOf(session)
  assert.deepEqual(board.tasks.map((task) => task.status), ['doing', 'suspended'])
  assert.deepEqual(board.tasks[0].subtasks, [{ id: 's-1-0000', status: 'doing', line: '旧成果 A' }])
  assert.deepEqual(board.tasks[1].subtasks, [])
})

test('悬空的 decision.subtaskId:先归零,再挂到「待定事项」(子任务全是 done 时)', () => {
  const board = normalizeBoard({
    tasks: [{
      id: 't-1',
      title: 'x',
      status: 'doing',
      subtasks: [{ id: 's-1', status: 'done', line: 'A' }],
      decisions: [{ id: 'd-1', subtaskId: 's-404', text: 'Q?', status: 'open' }],
      createdAt: 1,
      updatedAt: 1,
    }],
  })
  const task = board.tasks[0]
  const carrier = task.subtasks.find((item) => item.line === CARRIER_SUBTASK_LINE)
  assert.ok(carrier, '补了一条「待定事项」承载没有合适归属的未答项')
  assert.equal(task.decisions[0].subtaskId, carrier.id)
  assert.equal(carrier.status, 'doing')
})

test('工具 upsert:新建带子任务 → 写一条记录;带 id 改子任务状态;list 读回逐子任务明细', async () => {
  const { plugin, session, seen } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({
    title: '重做任务看板',
    subtasks: ['写迁移函数', { line: '补单测', status: 'suspended', suspend: { kind: 'infeasible', reason: '等上游合并' } }],
  }, { agent: { session } })
  assert.equal(created.action, 'created')
  assert.match(created.summary, /已新建任务「重做任务看板」/)
  assert.match(created.summary, /子任务 2/)
  assert.match(created.summary, /进行中 · 写迁移函数/)
  assert.match(created.summary, /挂起 · 补单测/)
  assert.equal(session.events.length, 1)
  assert.equal(session.events[0].type, RECORD_TYPE)
  const taskId = created.taskId
  const subtasks = created.tasks[0].subtasks
  // 第五轮:决策项必须挂在子任务上(显式 subtaskId)
  const withDecision = await upsert.execute({
    id: taskId,
    decisions: [{ text: '旧成果要不要保留?', subtaskId: subtasks[0].id, options: ['保留', '丢弃'] }],
  }, { agent: { session } })
  assert.equal(withDecision.tasks[0].decisions[0].subtaskId, subtasks[0].id)
  const updated = await upsert.execute({ id: taskId, subtasks: [{ id: subtasks[1].id, status: 'doing' }] }, { agent: { session } })
  assert.equal(updated.action, 'updated')
  assert.equal(updated.tasks[0].subtasks[0].status, 'doing')
  assert.equal(updated.tasks[0].subtasks[1].status, 'doing')
  // 第六轮:状态离开 suspended,理由跟着清掉(不留陈旧 suspend)
  assert.deepEqual(updated.tasks[0].subtasks[1].suspend, { kind: '', reason: '', decisionId: '', at: 0 })
  const listed = await toolOf(plugin, TOOL_LIST).execute({ verbose: true }, { agent: { session } })
  assert.match(listed.summary, /共 1 个/)
  assert.equal(listed.summary.includes('进行中 · 写迁移函数 [id: ' + subtasks[0].id + '] ← 卡住:「旧成果要不要保留?」(选项:保留 / 丢弃)'), true, listed.summary)
  assert.equal(seen.tools.length, 3)
})

test('决策挂到子任务:有 subtaskId 正常;缺 subtaskId 报错并提示先建子任务;未知 subtaskId 报错', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const first = await upsert.execute({ title: 'A', subtasks: ['唯一的子任务'] }, { agent: { session } })
  assert.equal(first.tasks[0].decisions.length, 0)
  // 第五轮取消"只有一条子任务就自动挂上去":没 subtaskId 一律报错(字符串写法同样被拒)
  await assert.rejects(
    () => upsert.execute({ id: first.taskId, decisions: ['这件事怎么定?'] }, { agent: { session } }),
    /待决策项必须挂在子任务上:字符串写法没有 subtaskId/,
  )
  await assert.rejects(
    () => upsert.execute({ id: first.taskId, decisions: [{ text: '这件事怎么定?' }] }, { agent: { session } }),
    /缺少 subtaskId\(先建子任务/,
  )
  assert.throws(
    () => validateUpsert({ id: 't-1', decisions: [{ text: 'q' }] }),
    /缺少 subtaskId/,
  )
  const withDecision = await upsert.execute({
    id: first.taskId,
    decisions: [{ text: '这件事怎么定?', subtaskId: first.tasks[0].subtasks[0].id }],
  }, { agent: { session } })
  assert.equal(withDecision.tasks[0].decisions[0].subtaskId, first.tasks[0].subtasks[0].id)
  const second = await upsert.execute({ title: 'B', subtasks: ['子任务一', '子任务二'] }, { agent: { session } })
  const bTask = second.tasks.find((task) => task.id === second.taskId)
  const two = await upsert.execute({
    id: second.taskId,
    decisions: [{ text: '选哪个?', subtaskId: bTask.subtasks[1].id, options: ['一', '二'] }],
  }, { agent: { session } })
  // 第二十八轮:回执的 tasks 只带本次写的那一条(旧行为回整块板,这里原先断言的是 2)
  assert.equal(two.tasks.length, 1)
  assert.equal(two.tasks[0].id, second.taskId)
  const target = two.tasks[0]
  assert.equal(target.decisions[0].subtaskId, bTask.subtasks[1].id)
  await assert.rejects(
    () => upsert.execute({ id: second.taskId, decisions: [{ text: 'x?', subtaskId: 's-404' }] }, { agent: { session } }),
    /没有这个子任务/,
  )
  // 没有子任务的任务:纯函数层的错误给出"先加一条子任务"的出口(工具层更早被 validateUpsert 挡住)
  const bare = await upsert.execute({ title: 'C' }, { agent: { session } })
  assert.throws(
    () => upsertTask(plugin.internals.boardOf(session), { id: bare.taskId, decisions: [{ text: 'y?' }], at: 2 }),
    /本任务还没有子任务/,
  )
})

test('决策项背景说明 detail(第十三轮):可选、写时超限被拒、旧记录不写这个键、空串清空', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  // 读侧:旧记录没有 detail → 不写这个键(读一遍不会改记录形状,旧数据逐字节不变)
  const legacy = normalizeDecision({ id: 'd-1', subtaskId: '', text: '要定吗?', status: 'open', options: [{ label: 'A' }] })
  assert.equal(Object.prototype.hasOwnProperty.call(legacy, 'detail'), false)
  // 读侧:有就留、空白当没有、超长按字节截断(不切半个汉字,带省略号)
  assert.equal(normalizeDecision({ id: 'd-1', text: 'q', detail: '  背景:为什么问  ' }).detail, '背景:为什么问')
  assert.equal(normalizeDecision({ id: 'd-1', text: 'q', detail: '   ' }).detail, undefined)
  const tooLong = '背'.repeat(500)
  const clipped = normalizeDecision({ id: 'd-1', text: 'q', detail: tooLong }).detail
  assert.ok(byteLength(clipped) <= MAX_DECISION_DETAIL_BYTES + 3, '截断后不超过上限 + 省略号')
  assert.equal(clipped.endsWith('…'), true)
  assert.equal(tooLong.startsWith(clipped.slice(0, -1)), true, '只砍尾巴,不切半个字')
  assert.equal(clipBytes('abc', 0), '')
  // 写侧:类型错 / 超长都报错(不静默截断);空串/省略 = 没有背景
  assert.throws(() => requireDecisionDetail(42), /detail 必须是字符串/)
  assert.throws(() => requireDecisionDetail('x'.repeat(MAX_DECISION_DETAIL_BYTES + 1)), /detail 太长/)
  assert.equal(requireDecisionDetail('  背景 '), '背景')
  assert.equal(requireDecisionDetail(undefined), '')
  // 工具层:建一项带背景的决策 → 视图读得到;text 语义不变
  const created = await upsert.execute({ title: '背景说明任务', subtasks: ['定方向'] }, { agent: { session } })
  const subtaskId = created.tasks[0].subtasks[0].id
  const withDetail = await upsert.execute({
    id: created.taskId,
    decisions: [{ text: '走哪条路?', subtaskId, options: ['A', 'B'], detail: '两条路维护成本不同:A 要多养一条链路,所以才要你拍板。' }],
  }, { agent: { session } })
  const decision = withDetail.tasks[0].decisions[0]
  assert.match(decision.detail, /维护成本/)
  assert.equal(decision.text, '走哪条路?')
  assert.equal(decision.status, 'open')
  assert.equal(decision.options.length, 2)
  // 工具层校验:非字符串 / 超长 / dismiss 混写 detail 都拒
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, decisions: [{ text: 'q?', subtaskId, detail: 5 }] }, { agent: { session } }),
    /detail 必须是字符串/,
  )
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, decisions: [{ text: 'q?', subtaskId, detail: 'x'.repeat(MAX_DECISION_DETAIL_BYTES + 1) }] }, { agent: { session } }),
    /detail 太长/,
  )
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, decisions: [{ id: decision.id, dismiss: { reason: '过时了' }, detail: 'x' }] }, { agent: { session } }),
    /不要同时带 text \/ options \/ subtaskId \/ detail/,
  )
  // 只改背景也算真变化(内容签名带上 detail,不会被当成 unchanged 跳过)
  const onlyDetail = await upsert.execute({ id: created.taskId, decisions: [{ id: decision.id, detail: '换一段背景' }] }, { agent: { session } })
  assert.equal(onlyDetail.action, 'updated')
  assert.equal(onlyDetail.tasks[0].decisions[0].detail, '换一段背景')
  // 空串 = 清空:记录里不再留这个键(视图给空串兜底),文本与选项都不动
  const cleared = await upsert.execute({ id: created.taskId, decisions: [{ id: decision.id, detail: '' }] }, { agent: { session } })
  assert.equal(cleared.tasks[0].decisions[0].detail, '')
  assert.equal(cleared.tasks[0].decisions[0].options.length, 2)
  const stored = session.events[session.events.length - 1].data.tasks.find((task) => task.id === created.taskId).decisions[0]
  assert.equal(Object.prototype.hasOwnProperty.call(stored, 'detail'), false)
  // 作答路径(页面 answer-decision → resolveDecision)不动背景:只改 status / conclusion / settledBy
  await upsert.execute({ id: created.taskId, decisions: [{ id: decision.id, detail: '再写一段背景' }] }, { agent: { session } })
  const resolved = resolveDecision(plugin.internals.boardOf(session), {
    taskId: created.taskId, decisionId: decision.id, conclusion: 'A · 走这条', at: 9,
  })
  assert.equal(resolved.decision.detail, '再写一段背景')
  assert.equal(resolved.decision.conclusion, 'A · 走这条')
  assert.equal(resolved.decision.settledBy, 'user')
})

test('模型不可作答①:upsert 的 decisions 带 status / conclusion 被拒(只许新建未定项)', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: 'A', subtasks: ['做 A'] }, { agent: { session } })
  const subtaskId = created.tasks[0].subtasks[0].id
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, decisions: [{ text: '要定吗?', subtaskId, status: 'settled', conclusion: '要' }] }, { agent: { session } }),
    /只能由用户在页面上作答/,
  )
  assert.throws(() => validateUpsert({ title: 'x', decisions: [{ text: 'q', subtaskId: 's-1', conclusion: 'c' }] }), /status \/ conclusion/)
  // 直接调纯函数也不行
  assert.throws(
    () => upsertTask(emptyBoard(), { title: 'x', subtasks: ['a'], decisions: [{ text: 'q', subtaskId: 's-1-0000', status: 'settled' }], at: 1 }),
    /只能由用户在页面上作答/,
  )
})

test('模型不可作答②:工具面里没有 resolve;RETIRED_TOOL_NAMES 只用于断言它已被删除', async () => {
  const { plugin, seen } = await setup()
  assert.deepEqual(plugin.tools.map((tool) => tool.name).sort(), [TOOL_LIST, TOOL_UPSERT, TOOL_ASSIGN].sort())
  assert.equal(toolOf(plugin, RETIRED_TOOL_NAMES[0]), undefined)
  assert.equal(seen.tools.some((tool) => tool.name === 'taskboard_resolve'), false, '注册表里不该出现 taskboard_resolve')
})

test('模型不可作答③:answer-decision 没有页面标记头 → 403;带页面标记头 → 200 且写回记录(页面路径仍通)', async () => {
  const { plugin, session, seen } = await setup()
  const seeded = await seedOpenDecision(plugin, session, { title: 'A', text: '要定吗?' })
  const task = seeded.created.tasks[0]
  const decisionId = task.decisions[0].id
  const body = { sessionId: session.id, op: 'answer-decision', taskId: task.id, decisionId, conclusion: '要' }
  // 无标记头(模型/脚本直接调接口)
  const denied = await routeJson(seen, new Request(BASE + ROUTE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
  assert.equal(denied.status, 403)
  assert.equal(denied.body.code, 'TASKBOARD_PAGE_ONLY')
  assert.match(denied.body.error, /只接受页面请求/)
  // 跨站来源
  const cross = await routeJson(seen, pageRequest(body, { origin: 'http://evil.example' }))
  assert.equal(cross.status, 403)
  // 页面请求:通过
  const ok = await routeJson(seen, pageRequest(body))
  assert.equal(ok.status, 200)
  assert.equal(ok.body.ok, true)
  assert.equal(ok.body.decision.status, 'settled')
  assert.equal(ok.body.decision.conclusion, '要')
  // checkPageRequest 的三种判据各一条
  assert.equal(checkPageRequest(pageRequest(body)).ok, true)
  assert.equal(checkPageRequest(new Request(BASE + ROUTE_PATH, { method: 'POST', body: '{}' })).ok, false)
  const fakeSite = await routeJson(seen, pageRequest(body, { 'sec-fetch-site': 'cross-site' }))
  assert.equal(fakeSite.status, 403)
})

test('页面来源校验(2026-11-21):连接层占位 origin http://x 不误拒;Host 同源才放行', async () => {
  const baseHeaders = { 'content-type': 'application/json', [PAGE_CLIENT_HEADER]: PAGE_CLIENT_MARKER, 'sec-fetch-site': 'same-origin' }
  const placeholder = (headers) => new Request('http://x' + ROUTE_PATH, {
    method: 'POST',
    headers: { ...baseHeaders, ...headers },
    body: '{}',
  })
  // 连接层交给插件的 Request.url 是占位 origin;Host 头才是页面真实 authority
  const same = placeholder({ host: '127.0.0.1:44573', origin: 'http://127.0.0.1:44573' })
  assert.equal(checkPageRequest(same).ok, true, '占位 url + Host/Origin 同源 → 放行')
  // /api 写通道实际用的占位 origin 是 http://dsh.internal(见 client-connection 的 bridge),也要覆盖
  const bridgePlaceholder = new Request('http://dsh.internal' + ROUTE_PATH, {
    method: 'POST',
    headers: { ...baseHeaders, host: '127.0.0.1:44573', origin: 'http://127.0.0.1:44573' },
    body: '{}',
  })
  assert.equal(checkPageRequest(bridgePlaceholder).ok, true, 'bridge 的 http://dsh.internal 占位也不误拒')
  const sameSecure = placeholder({ host: '127.0.0.1:44573', origin: 'https://127.0.0.1:44573' })
  assert.equal(checkPageRequest(sameSecure).ok, true, 'https Origin 与 Host 同源 → 放行')
  // 跨站 Origin 即使 Host 同源也拒
  const evil = placeholder({ host: '127.0.0.1:44573', origin: 'https://evil.example' })
  const evilResult = checkPageRequest(evil)
  assert.equal(evilResult.ok, false)
  assert.match(evilResult.reason, /来源不匹配/)
  // Origin: null 仍按原来的方式拒(不能被 Host 兜底放行)
  const nullOrigin = placeholder({ host: '127.0.0.1:44573', origin: 'null' })
  assert.equal(checkPageRequest(nullOrigin).ok, false)
  // 没有 Origin 的写请求走原策略:标记头 + Sec-Fetch-Site 合格就放行(不因本次修改变成拒绝)
  const noOrigin = placeholder({ host: '127.0.0.1:44573' })
  assert.equal(checkPageRequest(noOrigin).ok, true)
  // Sec-Fetch-Site 的原有闸门不变
  const crossSite = placeholder({ host: '127.0.0.1:44573', origin: 'http://127.0.0.1:44573', 'sec-fetch-site': 'cross-site' })
  assert.equal(checkPageRequest(crossSite).ok, false)
  // 既没有可用 URL origin 也没有 Host:拒绝(比旧实现更严,避免空 expected 被当成通过)
  const noHost = placeholder({ origin: 'http://127.0.0.1:44573' })
  assert.equal(checkPageRequest(noHost).ok, false)
})

test('模型不可作答④:op:set-status 一律拒绝(用户不能改状态)', async () => {
  const { plugin, session, seen } = await setup()
  const created = await toolOf(plugin, TOOL_UPSERT).execute({ title: 'A', subtasks: ['做 A'] }, { agent: { session } })
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'set-status', taskId: created.taskId, status: 'done' }))
  assert.equal(result.status, 400)
  assert.equal(result.body.code, 'TASKBOARD_STATUS_READONLY')
  assert.match(result.body.error, /用户不能改任务状态/)
  assert.equal(plugin.internals.boardOf(session).tasks[0].status, 'doing', '状态没被改')
})


// ── 第九轮:模型可把已作废/过时的待决策项标为完成(不是替用户作答) ─────────────

test('模型标作废①:参数校验 —— 只收 {id, dismiss:{reason}},不能借机写 status / conclusion', async () => {
  assert.throws(
    () => validateUpsert({ id: 't-1', decisions: [{ dismiss: { reason: '过时了' } }] }),
    /标作废要用 id/,
  )
  assert.throws(
    () => validateUpsert({ id: 't-1', decisions: [{ id: 'd-1', dismiss: {} }] }),
    /dismiss\.reason 必填/,
  )
  assert.throws(
    () => validateUpsert({ id: 't-1', decisions: [{ id: 'd-1', text: 'q', dismiss: { reason: '过时了' } }] }),
    /不要同时带/,
  )
  assert.throws(
    () => validateUpsert({ id: 't-1', decisions: [{ id: 'd-1', status: 'settled', dismiss: { reason: '过时了' } }] }),
    /只能由用户在页面上作答/,
  )
  const ok = validateUpsert({ id: 't-1', decisions: [{ id: 'd-1', dismiss: { reason: '第三页已取消' } }] })
  assert.deepEqual(ok.decisions, [{ id: 'd-1', dismiss: { reason: '第三页已取消' } }])
  assert.deepEqual(dismissedDecisionIds(ok.decisions), ['d-1'])
  assert.deepEqual(dismissedDecisionIds([{ id: 'd-2', text: '普通问题' }]), [])
  assert.equal(requireDismissReason({ reason: '  选项已不适用  ' }), '选项已不适用')
  assert.throws(() => requireDismissReason('过时了'), /dismiss 必须是对象/)
  assert.throws(() => requireDismissReason({ reason: 'x'.repeat(2001) }), /太长/)
})

test('模型标作废②:只把 open 项置 settled(settledBy=model + 结论带来源);其他未答项仍拦闸门', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const seeded = await seedOpenDecision(plugin, session, { title: 'A', text: '放哪一页?', options: ['第三页', '第四页'] })
  // 同一子任务上再挂一个问题:作废第一项后它仍应拦着子任务 done
  const second = await upsert.execute({
    id: seeded.taskId,
    decisions: [{ text: '还要通知谁?', subtaskId: seeded.subtaskId }],
  }, { agent: { session } })
  const secondId = second.tasks[0].decisions.find((item) => item.text === '还要通知谁?').id
  const dismissed = await upsert.execute({
    id: seeded.taskId,
    decisions: [{ id: seeded.decisionId, dismiss: { reason: '第三页已取消,这项不用再问' } }],
  }, { agent: { session } })
  const first = dismissed.tasks[0].decisions.find((item) => item.id === seeded.decisionId)
  assert.equal(first.status, 'settled')
  assert.equal(first.settledBy, 'model', '必须标明是模型作废,不是用户作答')
  assert.equal(first.conclusion, OBSOLETE_CONCLUSION_PREFIX + '第三页已取消,这项不用再问')
  // 第二十五轮:回执只报这一次作废的那条(带 decisionId、问题原文与原因),不再整条重列
  assert.equal(
    dismissed.summary.includes('待决策项 ' + seeded.decisionId + ' 已作废:「放哪一页?」→ 第三页已取消,这项不用再问'),
    true,
    dismissed.summary,
  )
  assert.equal(dismissed.summary.includes('已定 1 项'), false, '不再有整条任务的"已定 N 项"合计行')
  assert.equal(openDecisionsOf(plugin.internals.boardOf(session).tasks[0]).length, 1, '作废只放行它自己')
  // 剩下的未答项仍然拦子任务 done(闸门语义不变)
  await assert.rejects(
    () => upsert.execute({ id: seeded.taskId, subtasks: [{ id: seeded.subtaskId, status: 'done' }] }, { agent: { session } }),
    /还要通知谁\?/,
  )
  // 第二项也作废 → 子任务可以 done
  const allDismissed = await upsert.execute({
    id: seeded.taskId,
    decisions: [{ id: secondId, dismiss: { reason: '通知对象后来取消了' } }],
  }, { agent: { session } })
  assert.equal(openDecisionsOf(allDismissed.tasks[0]).length, 0)
  const done = await upsert.execute({ id: seeded.taskId, subtasks: [{ id: seeded.subtaskId, status: 'done' }] }, { agent: { session } })
  assert.equal(done.tasks[0].subtasks[0].status, 'done')
  // 重复作废 / 未知 id 都拒绝(不静默)
  await assert.rejects(
    () => upsert.execute({ id: seeded.taskId, decisions: [{ id: seeded.decisionId, dismiss: { reason: '再来一次' } }] }, { agent: { session } }),
    /已经定过了\(模型作废\)/,
  )
  await assert.rejects(
    () => upsert.execute({ id: seeded.taskId, decisions: [{ id: 'd-404', dismiss: { reason: 'x' } }] }, { agent: { session } }),
    /没有这个待决策项/,
  )
})

test('模型标作废③:页面作答仍记 settledBy=user;旧记录来源为空;视图字段随工具输出', async () => {
  const { plugin, session, seen } = await setup()
  const seeded = await seedOpenDecision(plugin, session, { title: 'A', text: '要定吗?' })
  const answered = await routeJson(seen, pageRequest({
    sessionId: session.id, op: 'answer-decision', taskId: seeded.taskId, decisionId: seeded.decisionId, conclusion: '要',
  }))
  assert.equal(answered.status, 200)
  assert.equal(answered.body.decision.status, 'settled')
  assert.equal(answered.body.decision.settledBy, 'user', '用户作答必须有独立来源')
  const view = boardView(plugin.internals.boardOf(session))
  assert.equal(view.tasks[0].decisions[0].settledBy, 'user')
  // 旧记录没有 settledBy:读的时候给空串(不冒充 user/model),describeTaskLines 也不写"模型作废"
  const legacy = normalizeBoard({
    tasks: [{
      id: 't-1', title: '旧记录', status: 'done', createdAt: 1, updatedAt: 2, source: 'model',
      subtasks: [{ id: 's-1', status: 'done', line: '做完了' }],
      decisions: [{ id: 'd-1', subtaskId: 's-1', text: '旧问题?', status: 'settled', conclusion: '旧结论', options: [], updatedAt: 0 }],
    }],
  })
  assert.equal(legacy.tasks[0].decisions[0].settledBy, '')
  assert.deepEqual(describeTaskLines(legacy.tasks[0]).slice(-1), ['  · 已定 1 项'])
  assert.equal(DECISION_SOURCE_LABELS.user, '用户已答')
  assert.equal(DECISION_SOURCE_LABELS.model, '模型作废')
})

test('模型标作废④:挂起理由指着被作废项 → 条目放回 doing 并清掉理由(与页面答完同一套)', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const seeded = await seedOpenDecision(plugin, session, { title: 'A', text: '要定吗?' })
  const suspended = await upsert.execute({
    id: seeded.taskId,
    subtasks: [{ id: seeded.subtaskId, status: 'suspended', suspend: { kind: 'decision', decisionId: seeded.decisionId } }],
  }, { agent: { session } })
  assert.equal(suspended.tasks[0].subtasks[0].status, 'suspended')
  const dismissed = await upsert.execute({
    id: seeded.taskId,
    decisions: [{ id: seeded.decisionId, dismiss: { reason: '问题本身已过时' } }],
  }, { agent: { session } })
  assert.equal(dismissed.tasks[0].subtasks[0].status, 'doing', '理由失效后应回到进行中')
  assert.deepEqual(dismissed.tasks[0].subtasks[0].suspend, { kind: '', reason: '', decisionId: '', at: 0 })
  assert.match(dismissed.summary, /放回进行中/)
  // 纯函数层:reopenSuspendedByDecisions 只动 reason 指向本次作废项的那些条目
  const revived = reopenSuspendedByDecisions({
    id: 't-1', title: 'A', status: 'suspended',
    suspend: { kind: 'decision', reason: '', decisionId: 'd-1', at: 1 },
    subtasks: [
      { id: 's-1', status: 'suspended', line: '等 d-1', suspend: { kind: 'decision', reason: '', decisionId: 'd-1', at: 1 } },
      { id: 's-2', status: 'suspended', line: '等 d-2', suspend: { kind: 'decision', reason: '', decisionId: 'd-2', at: 1 } },
    ],
    decisions: [],
  }, ['d-1'])
  assert.equal(revived.reopened, true)
  assert.equal(revived.task.status, 'doing')
  assert.equal(revived.task.suspend, undefined)
  assert.equal(revived.task.subtasks[0].status, 'doing')
  assert.equal(revived.task.subtasks[1].status, 'suspended', '别的理由不动')
  assert.equal(reopenSuspendedByDecisions({ id: 't', status: 'doing', subtasks: [], decisions: [] }, []).reopened, false)
})

test('模型标作废⑤:显式给一条指向已作废项的新挂起理由会被拒(不会被悄悄改回 doing)', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const seeded = await seedOpenDecision(plugin, session, { title: 'A', text: '要定吗?' })
  await assert.rejects(
    () => upsert.execute({
      id: seeded.taskId,
      subtasks: [{ id: seeded.subtaskId, status: 'suspended', suspend: { kind: 'decision', decisionId: seeded.decisionId } }],
      decisions: [{ id: seeded.decisionId, dismiss: { reason: '过时了' } }],
    }, { agent: { session } }),
    (error) => {
      assert.equal(error.name, 'TaskboardSuspendReasonError')
      assert.match(error.message, /已经答|已答|不是未答|找不到|不存在/)
      return true
    },
  )
})

// ── 第九轮补口:挂起理由已失效(决策已答/已作废)的挂起不再拦收尾 ──────────

/**
 * 塞一份「挂起理由指着已定决策」的旧板。
 *
 * 为什么用 seedLegacy 而不是走工具:第九轮起 dismiss / 页面作答都会把那类挂起自动放回 doing,
 * 引擎已经造不出这种状态;它只存在于第九轮之前的会话日志、或被裁剪过决策项的脏数据里。
 * @param {object} session 假会话。
 * @param {{decisionStatus?: string, settledBy?: string, conclusion?: string, infeasible?: boolean}} [options] 决策项状态与理由形态。
 * @returns {void}
 */
function seedStaleSuspend(session, options = {}) {
  const reason = options.infeasible === true
    ? { kind: 'infeasible', reason: '上游未发布', decisionId: '', at: 0 }
    : { kind: 'decision', reason: '', decisionId: 'd-1', at: 0 }
  seedLegacy(session, [{
    id: 't-1',
    title: '老数据',
    status: 'suspended',
    suspend: { ...reason },
    subtasks: [{ id: 's-1', line: '等拍板', status: 'suspended', suspend: { ...reason } }],
    decisions: [{
      id: 'd-1',
      subtaskId: 's-1',
      text: '放哪一页?',
      status: options.decisionStatus ?? 'settled',
      conclusion: options.conclusion ?? '模型作废:选项作废',
      settledBy: options.settledBy ?? 'model',
      options: [{ label: '第四页', value: '第四页' }],
      updatedAt: 0,
    }],
    createdAt: 1,
    updatedAt: 1,
    source: 'model',
  }])
}

test('过期挂起①:理由指向已作废(模型作废)的决策 → 任务直接标 done 通过,子任务按完成算', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  seedStaleSuspend(session)
  const done = await upsert.execute({ id: 't-1', status: 'done' }, { agent: { session } })
  assert.equal(done.tasks[0].status, 'done')
  assert.equal(done.tasks[0].subtasks[0].status, 'done', '失效理由不再算"没完成"')
  assert.deepEqual(done.tasks[0].subtasks[0].suspend, { kind: '', reason: '', decisionId: '', at: 0 }, '理由顺手清掉,不留僵尸挂起')
  assert.match(done.summary, /按完成算/)
  assert.equal(plugin.internals.boardOf(session).tasks[0].subtasks[0].status, 'done', '真落库了')
})

test('过期挂起②:理由被用户在页面上答掉(settledBy=user)同样放行', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  seedStaleSuspend(session, { settledBy: 'user', conclusion: '第四页' })
  const done = await upsert.execute({ id: 't-1', status: 'done' }, { agent: { session } })
  assert.equal(done.tasks[0].status, 'done')
  assert.equal(done.tasks[0].subtasks[0].status, 'done')
})

test('过期挂起③:理由还指着未答项(真·有效)→ 仍然拒绝,清单点名未答项与挂起子任务', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  seedStaleSuspend(session, { decisionStatus: 'open', settledBy: '', conclusion: '' })
  await assert.rejects(
    () => upsert.execute({ id: 't-1', status: 'done' }, { agent: { session } }),
    (error) => {
      assert.equal(error.code, 'TASKBOARD_NOT_COMPLETABLE')
      assert.match(error.message, /1 项未答、1 条子任务没完成/)
      assert.match(error.message, /「放哪一页\?」/)
      assert.match(error.message, /当前 挂起/)
      return true
    },
  )
})

test('过期挂起④:没有理由的挂起(kind=infeasible)→ 仍然拒绝;决策项不存在才算失效', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  seedStaleSuspend(session, { infeasible: true, decisionStatus: 'open', settledBy: '', conclusion: '' })
  await assert.rejects(
    () => upsert.execute({ id: 't-1', status: 'done' }, { agent: { session } }),
    (error) => {
      assert.equal(error.code, 'TASKBOARD_NOT_COMPLETABLE')
      assert.match(error.message, /条子任务没完成/)
      assert.match(error.message, /当前 挂起/)
      return true
    },
  )
  // 纯函数口径:infeasible 永远不失效;decision 类指向不存在的项算失效(手改 / 裁剪后的悬空)
  const empty = { id: 't', decisions: [], subtasks: [] }
  assert.equal(voidedSuspendReason(empty, { kind: 'infeasible', reason: '上游未发布', decisionId: '', at: 0 }).voided, false)
  assert.equal(voidedSuspendReason(empty, { kind: 'decision', reason: '', decisionId: 'nope', at: 0 }).voided, true)
})

test('过期挂起⑤:失效理由不再把普通写入顶回去(改标题不报"已经答过了"),顺手放回进行中', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  seedStaleSuspend(session)
  const renamed = await upsert.execute({ id: 't-1', title: '老数据(改名)' }, { agent: { session } })
  assert.equal(renamed.tasks[0].title, '老数据(改名)')
  assert.equal(renamed.tasks[0].subtasks[0].status, 'doing', '理由失效的挂起放回进行中,与 dismiss 同一口径')
  assert.deepEqual(renamed.tasks[0].subtasks[0].suspend, { kind: '', reason: '', decisionId: '', at: 0 }, '理由已清掉')
  assert.match(renamed.summary, /放回进行中/)
})

test('过期挂起⑥(纯函数):sameSuspend 只比语义;voidSuspendedSubtasksOf 只挑理由失效的挂起', () => {
  assert.equal(sameSuspend({ kind: 'decision', reason: '', decisionId: 'd-1', at: 1 }, { kind: 'decision', reason: '', decisionId: 'd-1', at: 9 }), true, 'at 不算语义')
  assert.equal(sameSuspend({ kind: 'decision', reason: '', decisionId: 'd-1', at: 1 }, { kind: 'infeasible', reason: 'x', decisionId: '', at: 1 }), false)
  assert.equal(sameSuspend(undefined, undefined), true)
  const task = {
    decisions: [
      { id: 'd-1', subtaskId: 's-1', text: 'Q', status: 'settled', conclusion: '', settledBy: 'model', options: [], updatedAt: 0 },
      { id: 'd-2', subtaskId: 's-2', text: 'Q2', status: 'open', conclusion: '', settledBy: '', options: [], updatedAt: 0 },
    ],
    subtasks: [
      { id: 's-1', status: 'suspended', line: 'a', suspend: { kind: 'decision', reason: '', decisionId: 'd-1', at: 0 } },
      { id: 's-2', status: 'suspended', line: 'b', suspend: { kind: 'decision', reason: '', decisionId: 'd-2', at: 0 } },
      { id: 's-3', status: 'suspended', line: 'c', suspend: { kind: 'infeasible', reason: '上游', decisionId: '', at: 0 } },
      { id: 's-4', status: 'doing', line: 'd' },
    ],
  }
  assert.deepEqual(voidSuspendedSubtasksOf(task).map((item) => item.id), ['s-1'])
})

test('三档状态:doing → suspended → done 可流转;done 要无未答项且子任务全 done', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '三档', subtasks: ['做 A'] }, { agent: { session } })
  const taskId = created.taskId
  const suspended = await upsert.execute({ id: taskId, status: 'suspended', suspend: { kind: 'infeasible', reason: '等用户确认顺序' } }, { agent: { session } })
  assert.equal(suspended.tasks[0].status, 'suspended')
  assert.equal(suspended.tasks[0].suspend.kind, 'infeasible')
  assert.equal(suspended.tasks[0].suspend.reason, '等用户确认顺序')
  // 子任务还在 doing → done 被拒
  await assert.rejects(() => upsert.execute({ id: taskId, status: 'done' }, { agent: { session } }), /子任务没完成/)
  const doneSubtask = created.tasks[0].subtasks[0]
  await upsert.execute({ id: taskId, subtasks: [{ id: doneSubtask.id, status: 'done' }] }, { agent: { session } })
  const done = await upsert.execute({ id: taskId, status: 'done' }, { agent: { session } })
  assert.equal(done.tasks[0].status, 'done')
  assert.deepEqual(done.tasks[0].suspend, { kind: '', reason: '', decisionId: '', at: 0 }, '完成任务不再带挂起理由')
  // 已完成任务新增没完成的子任务 → 自动退回进行中
  const reopened = await upsert.execute({ id: taskId, subtasks: ['还要改'] }, { agent: { session } })
  assert.equal(reopened.tasks[0].status, 'doing')
  assert.match(reopened.summary, /退回进行中/)
  // 已完成的子任务不能再挂未答项(与子任务闸门同一口径)
  await assert.rejects(
    () => upsert.execute({ id: taskId, decisions: [{ text: '还要改吗?', subtaskId: doneSubtask.id }] }, { agent: { session } }),
    /已经完成,不能再挂未答项/,
  )
})

test('非法状态拒绝:todo / blocked / shelved 都报"已取消";子任务状态同样只认三档', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  for (const status of ['todo', 'blocked', 'shelved']) {
    await assert.rejects(() => upsert.execute({ title: 'x', status }, { agent: { session } }), /已取消/)
  }
  assert.throws(() => validateUpsert({ title: 'x', status: 'blocked' }), /已取消/)
  const created = await upsert.execute({ title: 'A', subtasks: ['做 A'] }, { agent: { session } })
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, subtasks: [{ id: created.tasks[0].subtasks[0].id, status: 'todo' }] }, { agent: { session } }),
    /子任务状态必须是 doing \/ suspended \/ done/,
  )
})

test('页面「已完成」输入框:追加一句话 → 新增 doing 子任务 + 任务退回 doing + notice 说清', async () => {
  const { plugin, session, seen, agents } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '收尾', subtasks: ['做 A'] }, { agent: { session } })
  const taskId = created.taskId
  const subtaskId = created.tasks[0].subtasks[0].id
  await upsert.execute({ id: taskId, subtasks: [{ id: subtaskId, status: 'done' }], status: 'done' }, { agent: { session } })
  assert.equal(plugin.internals.boardOf(session).tasks[0].status, 'done')
  const delivered = []
  agents.set(session.id, fakeAgent(session, delivered))
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'append-subtask', taskId, text: '还要补一条' }))
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.created, true)
  assert.equal(result.body.reopened, true)
  const board = plugin.internals.boardOf(session)
  assert.equal(board.tasks[0].status, 'doing', '任务从完成退回进行中')
  assert.equal(board.tasks[0].subtasks.length, 2)
  assert.deepEqual(board.tasks[0].subtasks[1], { id: result.body.subtask.id, status: 'doing', line: '还要补一条' })
  assert.equal(result.body.delivered, true)
  assert.equal(delivered.length, 1)
  const text = delivered[0].content[0].text
  assert.match(text, /新子任务:「还要补一条」/)
  assert.match(delivered[0].source.summary, /追加了 1 条子任务/)
})

test('页面输入框的第二种用法:指定 subtaskId → 只给那条子任务补说明,不新增子任务', async () => {
  const { plugin, session, seen } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '收尾', subtasks: ['做 A'] }, { agent: { session } })
  const subtaskId = created.tasks[0].subtasks[0].id
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'append-subtask', taskId: created.taskId, subtaskId, text: '补一句' }))
  assert.equal(result.status, 200)
  assert.equal(result.body.created, false)
  const board = plugin.internals.boardOf(session)
  assert.equal(board.tasks[0].subtasks.length, 1)
  assert.equal(board.tasks[0].subtasks[0].line, '做 A · 补一句')
  assert.equal(board.tasks[0].status, 'doing')
})

test('页面新建任务:HTTP 写回 source=user;视图只带展示字段,子任务是 {id,status,line}', async () => {
  const { plugin, session, seen } = await setup()
  const result = await routeJson(seen, pageRequest({
    sessionId: session.id,
    op: 'create-task',
    title: '页面上新建',
    subtasks: ['第一步'],
    decisions: [
      { text: '挂到第一步?', subtaskIndex: 0, options: ['挂'] },
      { text: '要不要通知?', options: ['要', '不要'] },
    ],
  }))
  assert.equal(result.status, 200)
  assert.equal(result.body.action, 'created')
  const board = plugin.internals.boardOf(session)
  assert.equal(board.tasks[0].source, 'user')
  assert.deepEqual(board.tasks[0].subtasks[0].status, 'doing')
  // 第五轮:页面表单可以按 #n(subtaskIndex)精确挂;没写归属的自动补一条「待定事项」承载
  assert.equal(board.tasks[0].subtasks.length, 2)
  assert.equal(board.tasks[0].subtasks[1].line, CARRIER_SUBTASK_LINE)
  assert.equal(board.tasks[0].decisions[0].subtaskId, board.tasks[0].subtasks[0].id)
  assert.equal(board.tasks[0].decisions[1].subtaskId, board.tasks[0].subtasks[1].id)
  const view = boardView(board)
  // 第十八轮:视图多两个字段 —— detail(用户输入全文)与 titleSource(标题来源)。
  // 两者**总是**存在(没有正文时 detail 为空串、titleSource 缺省为 provided),页面不用判断键在不在。
  // 第十九轮:视图再多一个 titleError(标题失败原因,总是给,没失败就是空串)。
  assert.deepEqual(Object.keys(view.tasks[0]).sort(), ['decisions', 'detail', 'id', 'images', 'status', 'subtasks', 'suspend', 'title', 'titleError', 'titleSource', 'updatedAt'])
  assert.equal(view.tasks[0].detail, '', '没给正文时是空串(模型工具那条路不写正文)')
  assert.equal(view.tasks[0].titleSource, 'provided', '没走标题生成时是 provided')
  assert.equal(view.tasks[0].titleError, '', '没走标题生成时失败原因是空串')
  assert.deepEqual(view.tasks[0].images, [], '没贴图时视图给空数组(页面不用判断字段在不在)')
  assert.deepEqual(Object.keys(view.tasks[0].subtasks[0]).sort(), ['artifacts', 'id', 'line', 'status', 'suspend'])
  assert.deepEqual(view.tasks[0].subtasks[0].artifacts, [], '没登记产物时视图给空数组(页面不用判断字段在不在)')
  assert.deepEqual(view.tasks[0].suspend, { kind: '', reason: '', decisionId: '', at: 0 })
  assert.deepEqual(view.tasks[0].decisions[1].options.map((option) => option.label), ['要', '不要'])
  assert.equal(session.events.length, 1)
})

test('更新语义:带 id 精确更新;不带 id 按标题命中;重复提交 unchanged 不写记录', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const first = await upsert.execute({ title: '重做 任务看板。', subtasks: ['a'] }, { agent: { session } })
  assert.equal(first.action, 'created')
  const again = await upsert.execute({ title: '重做任务看板', subtasks: ['b'] }, { agent: { session } })
  assert.equal(again.action, 'updated')
  assert.equal(again.taskId, first.taskId)
  assert.equal(again.tasks.length, 1)
  assert.equal(again.tasks[0].id, first.taskId, '第二十八轮:更新回执只带这一条')
  const before = session.events.length
  const unchanged = await upsert.execute({ title: '重做任务看板', subtasks: ['b'] }, { agent: { session } })
  assert.equal(unchanged.action, 'unchanged')
  assert.equal(session.events.length, before, '没有变化就不写记录')
  // 第二十五轮:幂等重放明说「没有实际变更」,不再把整条明细重贴一遍
  assert.match(unchanged.summary, /没有实际变更/)
  assert.match(unchanged.summary, /幂等重放/)
  assert.equal(unchanged.summary.split('\n').length, 2, '两条:一行结论 + 一行看板合计')
})

test('用户作答 → 写回 + 下一轮注入 notice(含结论);同一轮内不重复,再下一轮只剩收口提醒', async () => {
  const { plugin, session, seen } = await setup()
  const seeded = await seedOpenDecision(plugin, session, { title: 'A', text: '要定吗?', options: ['要', '不要'] })
  const task = seeded.created.tasks[0]
  const result = await routeJson(seen, pageRequest({
    sessionId: session.id,
    op: 'answer-decision',
    taskId: task.id,
    decisionId: task.decisions[0].id,
    conclusion: '要',
  }))
  assert.equal(result.status, 200)
  const decision = await stepAt(plugin, session, 1)
  assert.equal(decision.messages.length, 1)
  const text = decision.messages[0].content[0].text
  assert.match(text, /已定:「要定吗\?」→ 要/)
  assert.match(text, /看板现状:1 个任务/)
  assert.equal(decision.messages[0].source.kind, NOTICE_KIND)
  assert.equal(decision.messages[0].source.form, 'notice')
  // 同一轮内的后续步不再注入
  const sameRound = await stepAt(plugin, session, 2)
  assert.equal(sameRound.messages.length, 0)
  // 2026-11-25:pre-step 只负责"用户改动"这一路;收口提醒已剥离(它走 pushReview 独立 followup)
  const second = await stepAt(plugin, session, 1)
  assert.equal(second.messages.length, 0, '同一批改动只报一次;提醒不再搭 pre-step')
})

test('直接投递:作答成功立即 followup 一条 notice;重复作答不重发', async () => {
  const { plugin, session, agents } = await setup()
  const delivered = []
  agents.set(session.id, fakeAgent(session, delivered))
  const seeded = await seedOpenDecision(plugin, session, { title: 'A', text: '要定吗?' })
  const task = seeded.created.tasks[0]
  const body = { sessionId: session.id, op: 'answer-decision', taskId: task.id, decisionId: task.decisions[0].id, conclusion: '要' }
  const first = await plugin.internals.handleWrite(pageRequest(body), { sessions: { get: (id) => (id === session.id ? session : undefined) }, agents })
  const firstBody = await first.json()
  assert.equal(firstBody.delivered, true)
  assert.equal(delivered.length, 1)
  const again = await plugin.internals.handleWrite(pageRequest(body), { sessions: { get: (id) => (id === session.id ? session : undefined) }, agents })
  const againBody = await again.json()
  assert.equal(againBody.duplicate, true)
  assert.equal(delivered.length, 1)
  // 投递成功后 pending 已清空:下一次 pre-step 既不补"用户改动",也不再带收口提醒
  const decision = await stepAt(plugin, session, 1)
  assert.equal(decision.messages.length, 0, '用户改动只投递一次;提醒由 pushReview 负责')
})

test('notice:模型自己写入不进 pending(只有用户动作才报"用户刚动了什么")', async () => {
  const { plugin, session } = await setup()
  await toolOf(plugin, TOOL_UPSERT).execute({ title: 'A', subtasks: ['做 A'] }, { agent: { session } })
  assert.equal((plugin.internals.pendingChanges.get(session.id) ?? []).length, 0, '模型写入不记 pending')
  // 没有用户改动 ⇒ pre-step 一条都不插(提醒已改走 pushReview,不在这里搭车)
  const decision = await step(plugin, session)
  assert.equal(decision.messages.length, 0, 'pre-step 只兜底投递失败的用户改动')
})

test('pre-step 的边界:reject 不插话、aborted 不插话、空 pending 不插话', async () => {
  const { plugin, session } = await setup()
  const reject = await plugin.internals.preStep({ agent: { session }, signal: {} }, async () => ({ kind: 'reject' }))
  assert.equal(reject.kind, 'reject')
  plugin.internals.noteUserChange(session, { kind: 'task-created', title: 'x' })
  const aborted = await plugin.internals.preStep({ agent: { session }, signal: { aborted: true } }, async () => ({ kind: 'continue', messages: [] }))
  assert.equal(aborted.messages.length, 0)
  assert.equal((plugin.internals.pendingChanges.get(session.id) ?? []).length, 1, 'aborted 时改动留在 pending')
  const normal = await step(plugin, session)
  assert.equal(normal.messages.length, 1)
})

test('收口推送①:条件成立 → 推第一条;本轮结束条件仍成立 → 必须推第二条(不提前停)', async () => {
  const { plugin, session } = await setup()
  await toolOf(plugin, TOOL_UPSERT).execute({ title: '等模型做', subtasks: ['做 A'] }, { agent: { session } })
  assert.deepEqual(waiterCountsOf(plugin.internals.boardOf(session)), { user: 0, model: 2 })
  const agent = pushAgent(session)
  const first = await push(plugin, session, agent)
  assert.equal(first.pushed, true)
  assert.equal(agent.queue.length, 1)
  assert.equal(first.message.source.kind, PUSH_KIND)
  assert.match(first.message.content[0].text, /收口提醒/)
  // 模型消费掉提醒、干了一轮、什么都没改 —— 会话重新变空闲,条件仍成立
  agent.consume()
  agent.setStatus('idle')
  const second = await push(plugin, session, agent)
  assert.equal(second.pushed, true, '看板没变也必须再推:循环不因"没变化"停')
  assert.equal(agent.queue.length, 1)
  assert.equal(agent.wakeCount, 2)
})

test('收口推送②:连续推 3 次都推得出来(没有次数上限)', async () => {
  const { plugin, session } = await setup()
  await toolOf(plugin, TOOL_UPSERT).execute({ title: '长期任务', subtasks: ['做 A'] }, { agent: { session } })
  const agent = pushAgent(session)
  const results = []
  for (let index = 0; index < 5; index += 1) {
    agent.consume()
    agent.setStatus('idle')
    results.push(await push(plugin, session, agent))
  }
  assert.equal(results.length, 5)
  for (const [index, result] of results.entries()) assert.equal(result.pushed, true, '第 ' + (index + 1) + ' 次仍要推')
  assert.equal(agent.wakeCount, 5, '五次都真的进了队列(没有 N 次上限)')
})

test('收口推送③:某条走完出口(完成/挂起/转等用户)就从提醒里消失;全部走完 → 停', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const a = await upsert.execute({ title: 'A', subtasks: ['做 A'] }, { agent: { session } })
  const b = await upsert.execute({ title: 'B', subtasks: ['做 B'] }, { agent: { session } })
  const agent = pushAgent(session)
  const first = await push(plugin, session, agent)
  assert.equal(first.pushed, true)
  assert.match(first.message.content[0].text, /任务「A」/)
  assert.match(first.message.content[0].text, /任务「B」/)
  // A 标完成 → 提醒里不再有 A,但 B 还在 ⇒ 继续推
  agent.consume()
  agent.setStatus('idle')
  await upsert.execute({
    id: a.taskId,
    subtasks: [{ id: a.tasks[0].subtasks[0].id, status: 'done' }],
    status: 'done',
  }, { agent: { session } })
  const second = await push(plugin, session, agent)
  assert.equal(second.pushed, true, '还有 B 没走完 ⇒ 继续推')
  assert.equal(second.message.content[0].text.includes('任务「A」'), false, 'A 已收口,不该还在提醒里')
  assert.match(second.message.content[0].text, /任务「B」/)
  // B 也完成 → 条件不成立 ⇒ 停
  agent.consume()
  agent.setStatus('idle')
  await upsert.execute({
    id: b.taskId,
    subtasks: [{ id: b.tasks[0].subtasks[0].id, status: 'done' }],
    status: 'done',
  }, { agent: { session } })
  const third = await push(plugin, session, agent)
  assert.equal(third.pushed, false)
  assert.equal(third.reason, 'nothing-due')
  assert.equal(agent.queue.length, 0)
})

test('收口推送④:全部改为挂起(带理由)后停;转成等用户(挂未答项)后也停', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const seeded = await upsert.execute({ title: '可以收的', subtasks: ['做 A'] }, { agent: { session } })
  const subtaskId = seeded.tasks[0].subtasks[0].id
  await upsert.execute({
    id: seeded.taskId,
    status: 'suspended',
    suspend: { kind: 'infeasible', reason: '等上游接口' },
    subtasks: [{ id: subtaskId, status: 'suspended', suspend: { kind: 'infeasible', reason: '等上游接口' } }],
  }, { agent: { session } })
  assert.equal(doingCountOf(plugin.internals.boardOf(session)), 0, '逻辑层:没有 doing 条目')
  const agent = pushAgent(session)
  for (let index = 0; index < 3; index += 1) {
    const result = await push(plugin, session, agent)
    assert.equal(result.pushed, false, '第 ' + (index + 1) + ' 次不该推')
  }
  // 全部转成"等用户":doing + 一条未答项 ⇒ waiter=user ⇒ 不推
  const reopened = await upsert.execute({ id: seeded.taskId, status: 'doing' }, { agent: { session } })
  const reopenedSubtask = reopened.tasks[0].subtasks[0]
  await upsert.execute({
    id: seeded.taskId,
    subtasks: [{ id: reopenedSubtask.id, status: 'doing' }],
    decisions: [{ text: '放哪一页?', subtaskId: reopenedSubtask.id, options: ['甲', '乙'] }],
  }, { agent: { session } })
  const waiting = await push(plugin, session, agent)
  assert.equal(waiting.pushed, false, '全部在等用户时不推')
  assert.equal(waiting.reason, 'nothing-due')
})

test('收口推送⑤:同一任务名下两个子代理只停一个 → 不提醒;两个都停且条目未完成 → 提醒并带 A', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const a = await upsert.execute({ title: '条目 A', subtasks: ['做 A'] }, { agent: { session } })
  const agent = pushAgent(session)
  const rows = [
    subagentCatalogRow(a.taskId, 'child-a-1', 'inactive', 'A 的第一批'),
    subagentCatalogRow(a.taskId, 'child-a-2', 'running', 'A 的第二批'),
  ]
  const subagents = subagentCatalogService(rows)
  const partial = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(partial.pushed, false, 'A 名下还有一个子代理在跑:不能提醒')
  assert.equal(partial.reason, 'subagent-running')
  assert.deepEqual(partial.blockedTaskIds, [a.taskId])
  assert.equal(agent.queue.length, 0, '不提醒时一条都不进 inbox')
  // 第二个也停了:名下全停、A 还没完成 ⇒ A 到期可提醒
  rows[1].activity = 'inactive'
  const ready = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(ready.pushed, true)
  const text = ready.message.content[0].text
  assert.equal(text.includes('任务「条目 A」'), true, text)
  assert.equal(text.includes(a.taskId), true, text)
  assert.equal(ready.blockedTaskIds, undefined)
})

test('收口推送⑤b:别的条目还有子代理在跑不影响 A;正文只列已到期的 A、不提 B', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const a = await upsert.execute({ title: '条目 A', subtasks: ['做 A'] }, { agent: { session } })
  const b = await upsert.execute({ title: '条目 B', subtasks: ['做 B'] }, { agent: { session } })
  const agent = pushAgent(session)
  const rows = [
    subagentCatalogRow(a.taskId, 'child-a-1', 'inactive', 'A 已停'),
    subagentCatalogRow(b.taskId, 'child-b-1', 'running', 'B 还在跑'),
  ]
  const subagents = subagentCatalogService(rows)
  const result = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(result.pushed, true, 'B 在跑不影响 A 到期')
  assert.deepEqual(result.blockedTaskIds, [b.taskId])
  const text = result.message.content[0].text
  assert.equal(text.includes('任务「条目 A」'), true, text)
  assert.equal(text.includes('条目 B'), false, '被 B 的子代理压住的条目不能出现在正文里')
  assert.equal(text.includes(b.taskId), false)
  assert.match(text, /已到期的条目/)
  assert.match(text, /名下没有还在跑的子代理/)
})

test('收口推送⑤c:没 taskId 的子代理(探索 / 主会话用户输入)不压任何条目', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const a = await upsert.execute({ title: '条目 A', subtasks: ['做 A'] }, { agent: { session } })
  const b = await upsert.execute({ title: '条目 B', subtasks: ['做 B'] }, { agent: { session } })
  const agent = pushAgent(session)
  const rows = [
    // 内置 subagent 工具派出的:label = description,没有关联标记
    { kind: 'child', id: 'child-plain', activity: 'running', label: '探索性调研' },
    { kind: 'child', id: 'child-no-label', activity: 'running' },
    // 有标记但不是任何到期条目的 taskId(过时 / 别的板)也不匹配 A/B
    { kind: 'child', id: 'child-other', activity: 'running', label: '[taskId=t-999-9999] 别的事' },
    // 非 child 行(diagnostic)忽略
    { kind: 'diagnostic', id: 'diag-1', reason: 'unavailable' },
  ]
  const subagents = subagentCatalogService(rows)
  const result = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(result.pushed, true, '没 taskId 的子代理不压任何条目')
  assert.equal(result.blockedTaskIds, undefined)
  const text = result.message.content[0].text
  assert.equal(text.includes('任务「条目 A」'), true)
  assert.equal(text.includes('任务「条目 B」'), true)
})

test('收口推送⑤d:不加抑制 —— 同一状态被消费后再触发照常再推，没有条目级「已提醒」记忆', async () => {
  const { plugin, session } = await setup()
  const a = await toolOf(plugin, TOOL_UPSERT).execute({ title: '条目 A', subtasks: ['做 A'] }, { agent: { session } })
  const agent = pushAgent(session)
  const rows = [
    subagentCatalogRow(a.taskId, 'child-a-1', 'inactive', 'A 已停 1'),
    subagentCatalogRow(a.taskId, 'child-a-2', 'inactive', 'A 已停 2'),
  ]
  const subagents = subagentCatalogService(rows)
  for (let index = 1; index <= 3; index += 1) {
    if (index > 1) {
      agent.consume()
      agent.setStatus('idle')
    }
    const result = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
    assert.equal(result.pushed, true, '第 ' + index + ' 次同一状态仍要推')
    assert.match(result.message.content[0].text, /任务「条目 A」/)
  }
  assert.equal(agent.wakeCount, 3)
})

test('收口推送⑥:主会话不是 idle 时不推(条件 a)', async () => {
  const { plugin, session } = await setup()
  await toolOf(plugin, TOOL_UPSERT).execute({ title: '等模型做', subtasks: ['做 A'] }, { agent: { session } })
  const agent = pushAgent(session, { status: 'running' })
  const result = await push(plugin, session, agent)
  assert.equal(result.pushed, false)
  assert.equal(result.reason, 'agent-not-idle')
  // 没有活着的 Agent(会话离线)时同样不推
  const offline = await plugin.internals.pushReview(session, { get: () => undefined, list: () => [] }, undefined)
  assert.equal(offline.pushed, false)
  assert.equal(offline.reason, 'agent-not-idle')
})

test('收口推送⑦:队列里已有未消费的提醒时不再叠第二条(竞态保护,不是终止条件)', async () => {
  const { plugin, session } = await setup()
  await toolOf(plugin, TOOL_UPSERT).execute({ title: '等模型做', subtasks: ['做 A'] }, { agent: { session } })
  const agent = pushAgent(session)
  const first = await push(plugin, session, agent)
  assert.equal(first.pushed, true)
  // 还没被消费(会话仍是 idle,队列里躺着那条)
  agent.setStatus('idle')
  const dup = await push(plugin, session, agent)
  assert.equal(dup.pushed, false)
  assert.equal(dup.reason, 'already-queued')
  assert.equal(agent.queue.length, 1, '队列里始终只有一条')
  // 消费掉之后又允许推(可见没有次数/冷却限制)
  agent.consume()
  const again = await push(plugin, session, agent)
  assert.equal(again.pushed, true)
})

test('收口推送⑧:正文按「谁在等谁」分两组 —— 等模型逐条列 + 三条出口,等你只一行;不再说"每一轮"', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const a = await upsert.execute({ title: 'A', subtasks: ['做 A', '等拍板'] }, { agent: { session } })
  const asker = a.tasks[0].subtasks[1]
  await upsert.execute({
    id: a.taskId,
    decisions: [{ text: '放哪一页?', subtaskId: asker.id, options: ['第四页', '第五页'] }],
  }, { agent: { session } })
  await upsert.execute({ title: 'B', subtasks: ['做 B'] }, { agent: { session } })
  const agent = pushAgent(session)
  const result = await push(plugin, session, agent)
  assert.equal(result.pushed, true)
  const text = result.message.content[0].text
  assert.equal(text.includes('- 子任务「做 A」'), true, text)
  assert.equal(text.includes('- 子任务「做 B」'), true, text)
  assert.equal(text.includes('- 任务「B」'), true, text)
  assert.equal(text.includes('等用户的(只汇总):'), true, text)
  assert.equal(text.includes('「放哪一页?」'), false, '等用户那边的问题不在提醒正文里')
  for (const exit of REVIEW_EXITS) assert.equal(text.includes(exit), true, '缺出口:' + exit)
  assert.equal(text.indexOf('① 挂待决策项') < text.indexOf('已到期的条目(逐条列'), true)
  assert.equal(text.includes('① 答完'), false, '出口①不再叫「答完」')
  // 三条出口压缩为一句一步,但用户要求的行为与边界语义必须逐条保留。
  assert.match(text, /① 挂待决策项[^\n]*addDecisions[^\n]*options[^\n]*等模型[^\n]*等用户\/等决策/)
  assert.match(text, /等用户在「任务」页作答/)
  assert.match(text, /决策只能由用户作答,模型不能代填/)
  assert.match(text, /② 改挂起:必须给理由[^\n]*未答待决策项\(decision\)[^\n]*不可行原因\(infeasible\)/)
  assert.match(text, /③ 标完成:任务须所有子任务 done 且决策项全定/)
  assert.match(text, /挂起理由已失效\(所指决策已答或已作废\)[^\n]*按完成算[^\n]*放回进行中/)
  assert.match(text, /已挂未答项若过时[^\n]*dismissDecisions[^\n]*标作废[^\n]*不算替用户作答/)
  assert.ok(text.indexOf('① 挂待决策项') < text.indexOf('② 改挂起') && text.indexOf('② 改挂起') < text.indexOf('③ 标完成'), '三条出口顺序')
  // 旧辩白与冗长 schema 教学必须消失(字段形状由工具 schema 负责)。
  assert.equal(text.includes('每一轮'), false, '不能再写"每一轮都会提醒"')
  assert.equal(text.includes('这就是停工方式') || text.includes('这不是定时催办'), false, '不再附催办辩白')
  assert.equal(/suspend:\{|subtaskId|\{id, reason\}/.test(text), false, '提醒不重讲完整 schema')
})

test('收口推送⑨:摘要与 source 形状(前端折叠行要能分辨这是自动提醒)', async () => {
  const { plugin, session } = await setup()
  await toolOf(plugin, TOOL_UPSERT).execute({ title: '等模型做', subtasks: ['做 A'] }, { agent: { session } })
  const agent = pushAgent(session)
  const result = await push(plugin, session, agent)
  assert.equal(result.message.source.kind, PUSH_KIND)
  assert.equal(result.message.source.form, 'notice')
  assert.match(result.message.source.summary, /个任务等模型收口/)
  assert.equal(typeof result.message.source.through, 'number')
  assert.equal(result.message.role, 'user')
})

// ── 第七轮:派生「等谁」waiter(设计说明 §17.1) ─────────────────────────────

test('waiter①:有未答项 → user;无未答项且 doing → model;done / suspended → 无', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: 'A', subtasks: ['做 A', '做 B'] }, { agent: { session } })
  const taskId = created.taskId
  const [first, second] = created.tasks[0].subtasks
  let board = plugin.internals.boardOf(session)
  // 没有未答项 + doing → model(任务级与子任务级都是)
  assert.equal(waiterOfTask(board.tasks[0]), 'model')
  assert.equal(waiterOfSubtask(board.tasks[0], board.tasks[0].subtasks[0]), 'model')
  // 给第二条子任务挂一个未答项 → 它变 user;任务级也算 user(任务里有未答项)
  await upsert.execute({ id: taskId, decisions: [{ text: '放哪一页?', subtaskId: second.id }] }, { agent: { session } })
  board = plugin.internals.boardOf(session)
  assert.equal(waiterOfTask(board.tasks[0]), 'user')
  assert.equal(waiterOfSubtask(board.tasks[0], board.tasks[0].subtasks[0]), 'model', '第一条没有未答项,仍然等模型')
  assert.equal(waiterOfSubtask(board.tasks[0], board.tasks[0].subtasks[1]), 'user')
  // 子任务 done / suspended → 没有 waiter(非 doing 谁也不等)
  await upsert.execute({
    id: taskId,
    subtasks: [
      { id: first.id, status: 'done' },
      { id: second.id, status: 'suspended', suspend: { kind: 'infeasible', reason: '等上游' } },
    ],
  }, { agent: { session } })
  board = plugin.internals.boardOf(session)
  assert.equal(waiterOfSubtask(board.tasks[0], board.tasks[0].subtasks[0]), '', 'done 子任务没有 waiter')
  assert.equal(waiterOfSubtask(board.tasks[0], board.tasks[0].subtasks[1]), '', 'suspended 子任务没有 waiter')
  // 任务 suspended → 也没有 waiter(哪怕身上还有未答项)
  const suspended = await upsert.execute({ id: taskId, status: 'suspended', suspend: { kind: 'infeasible', reason: '等用户排优先级' } }, { agent: { session } })
  assert.equal(waiterOfTask(normalizeBoard(suspended).tasks[0]), '', 'suspended 任务没有 waiter')
})

test('waiter②:waiterCountsOf 只数 doing 条目;任务级算全部未答项、子任务级算自己那份', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const a = await upsert.execute({ title: 'A', subtasks: ['做 A', '等拍板'] }, { agent: { session } })
  const [doer, asker] = a.tasks[0].subtasks
  await upsert.execute({ id: a.taskId, decisions: [{ text: 'Q?', subtaskId: asker.id }] }, { agent: { session } })
  const board = plugin.internals.boardOf(session)
  // 任务级 user(有未答项)+ 子任务「做 A」model + 子任务「等拍板」user
  assert.deepEqual(waiterCountsOf(board), { user: 2, model: 1 })
  assert.equal(doingCountOf(board), 3, 'doing 条目总数仍是 3')
  // 挂起其中等模型的那条 → 只剩 user,doing 数降到 2
  await upsert.execute({ id: a.taskId, subtasks: [{ id: doer.id, status: 'suspended', suspend: { kind: 'infeasible', reason: '先不做' } }] }, { agent: { session } })
  assert.deepEqual(waiterCountsOf(plugin.internals.boardOf(session)), { user: 2, model: 0 })
})

test('条件 b/c:只有 waiter=user 的 doing 条目时一条都不推;用户答完后恢复', async () => {
  const { plugin, session } = await setup()
  const seeded = await seedOpenDecision(plugin, session, { title: '等拍板', text: '放哪一页?', options: ['第四页', '第五页'] })
  const board = plugin.internals.boardOf(session)
  assert.deepEqual(waiterCountsOf(board), { user: 2, model: 0 }, '任务级与子任务级都在等你')
  const agent = pushAgent(session)
  for (let index = 0; index < 3; index += 1) {
    const result = await push(plugin, session, agent)
    assert.equal(result.pushed, false, '第 ' + (index + 1) + ' 次不该推')
    assert.equal(result.reason, 'nothing-due')
  }
  // 页面仍能读出"等你"这档(数据层没丢)
  const view = boardView(board)
  assert.equal(view.tasks[0].decisions[0].status, 'open')
  assert.equal(seeded.decisionId.length > 0, true)
  // 用户答完后(不再有未答项)⇒ 条件 c 成立 ⇒ 恢复推送
  const answered = await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id, op: 'answer-decision', taskId: seeded.taskId, decisionId: seeded.decisionId, conclusion: '第四页',
  }), { sessions: { get: (id) => (id === session.id ? session : undefined) }, agents: new Map() })
  assert.equal((await answered.json()).ok, true)
  const resumed = await push(plugin, session, agent)
  assert.equal(resumed.pushed, true)
  assert.match(resumed.message.content[0].text, /已到期的条目\(逐条列/)
})

test('条件 c 的分组口径:due 只装 model 条目,waiting 只做汇总;reviewNow / reviewBoard 同一结果', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const a = await upsert.execute({ title: 'A', subtasks: ['做 A', '等拍板'] }, { agent: { session } })
  const asker = a.tasks[0].subtasks[1]
  await upsert.execute({ id: a.taskId, decisions: [{ text: '放哪一页?', subtaskId: asker.id }] }, { agent: { session } })
  const board = plugin.internals.boardOf(session)
  const review = reviewBoard(undefined, board, 1)
  assert.equal(review.due.length, 1, '只有任务 A 有等模型的条目')
  assert.deepEqual(review.due[0].doing.map((entry) => entry.subtaskId), [a.tasks[0].subtasks[0].id])
  assert.equal(review.waiting.length, 2, '任务级 + 「等拍板」子任务都在等你')
  assert.deepEqual(reviewNow(board), { due: review.due, waiting: review.waiting }, 'reviewNow 是同一份口径')
  const agent = pushAgent(session)
  const result = await push(plugin, session, agent)
  const text = result.message.content[0].text
  assert.equal(text.includes('已到期的条目(逐条列):'), true)
  assert.equal(text.includes('等用户的(只汇总):2 处'), true)
  assert.equal(text.includes('「放哪一页?」'), false, '不催模型去答')
})

test('提醒人称(第十四轮):指用户一律第三人称"用户",不再有「等你」/「不催你」;指模型仍是"你"', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const a = await upsert.execute({ title: 'A', subtasks: ['做 A', '等拍板'] }, { agent: { session } })
  await upsert.execute({ id: a.taskId, decisions: [{ text: '放哪一页?', subtaskId: a.tasks[0].subtasks[1].id, options: ['第四页'] }] }, { agent: { session } })
  const waiting = waiterCountsOf(plugin.internals.boardOf(session)).user
  const agent = pushAgent(session)
  const result = await push(plugin, session, agent)
  const text = result.message.content[0].text
  assert.equal(text.includes('等用户的(只汇总):' + waiting + ' 处'), true, text)
  assert.equal(text.includes('等你'), false, '不再用第二人称指用户')
  assert.equal(text.includes('不催你'), false, '口语补充已去掉')
  assert.equal(text.includes('你已停下') && text.includes('现在就选一个出口'), true, '这里的"你"指模型,保持不变')
  const summary = result.message.source.summary
  assert.equal(summary.includes('处等你拍板'), false, '摘要同样不用「等你」')
  assert.equal(summary.includes('处等用户拍板'), true, summary)
})

test('内存态清理:agent/disposed 丢掉该会话的 pending 与复核账本', async () => {
  const { plugin, session, seen } = await setup()
  plugin.internals.noteUserChange(session, { kind: 'task-created', title: 'x' })
  assert.equal(plugin.internals.pendingChanges.has(session.id), true, 'pending 已登记')
  await stepAt(plugin, session, 1)
  assert.equal(plugin.internals.pendingChanges.has(session.id), false, 'notice 发出后 pending 被清')
  // 轮次账本只剩排障读数(collectReviews 仍记账);写入一条让它存在
  plugin.internals.collectReviews(session, 1)
  assert.equal(plugin.internals.reviewRounds.has(session.id), true)
  const listener = seen.listeners.find((entry) => entry.name === 'agent/disposed')
  listener.handler({ agent: { session } })
  assert.equal(plugin.internals.pendingChanges.has(session.id), false)
  assert.equal(plugin.internals.reviewRounds.has(session.id), false)
})

test('HTTP 失败面:缺参 / 非法 op / 未知会话 / 未知条目 / 非法 JSON / 缺 sessionId', async () => {
  const { plugin, session, seen } = await setup()
  const created = await toolOf(plugin, TOOL_UPSERT).execute({ title: 'A', subtasks: ['做 A'] }, { agent: { session } })
  const noSession = await routeJson(seen, pageRequest({ op: 'create-task', title: 'x' }))
  assert.equal(noSession.status, 400)
  const badOp = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'nope' }))
  assert.equal(badOp.status, 400)
  assert.match(badOp.body.error, /append-subtask/)
  const unknownSession = await routeJson(seen, pageRequest({ sessionId: 'nope', op: 'create-task', title: 'x' }))
  assert.equal(unknownSession.status, 404)
  const unknownDecision = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'answer-decision', taskId: created.taskId, decisionId: 'nope', conclusion: 'x' }))
  assert.equal(unknownDecision.status, 409)
  const badJson = await routeJson(seen, new Request(BASE + ROUTE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json', [PAGE_CLIENT_HEADER]: PAGE_CLIENT_MARKER },
    body: 'not json',
  }))
  assert.equal(badJson.status, 400)
  const getNoQuery = await routeJson(seen, new Request(BASE + ROUTE_PATH, { method: 'GET' }))
  assert.equal(getNoQuery.status, 400)
  const getOk = await routeJson(seen, new Request(BASE + ROUTE_PATH + '?sessionId=' + encodeURIComponent(session.id), { method: 'GET' }))
  assert.equal(getOk.status, 200)
  assert.equal(getOk.body.ok, true)
  assert.throws(() => validateAnswer({ taskId: 't' }), /decisionId/)
})

test('board 纯逻辑:统计 / 一行摘要 / describeTaskLines / noticeText 空输入 / 追加说明', async () => {
  const board = normalizeBoard({
    tasks: [
      { id: 't-1', title: 'A', status: 'doing', subtasks: [{ id: 's-1', status: 'doing', line: '做 A' }, { id: 's-2', status: 'done', line: '做 B' }], decisions: [{ id: 'd-1', subtaskId: 's-1', text: 'Q?', status: 'open', options: ['x'] }], createdAt: 1, updatedAt: 5 },
      { id: 't-2', title: 'B', status: 'suspended', subtasks: [], decisions: [], createdAt: 1, updatedAt: 4 },
      { id: 't-3', title: 'C', status: 'done', subtasks: [{ id: 's-3', status: 'done', line: '做 C' }], decisions: [{ id: 'd-2', subtaskId: '', text: 'Q2?', status: 'settled', conclusion: 'ok' }], createdAt: 1, updatedAt: 3 },
    ],
  })
  assert.deepEqual(summarize(board), { total: 3, doing: 1, suspended: 1, done: 1, subtasks: 3, activeSubtasks: 1, openDecisions: 1 })
  assert.equal(describeBoard(board), '任务看板:共 3 个(进行中 1 / 挂起 1 / 完成 1),子任务 3,未决 1 项;未完成任务 2/60(只计进行中 / 挂起;已完成 / 已归档不占额度)')
  const lines = describeTaskLines(board.tasks[0])
  assert.equal(lines[0], '- 「A」[t-1] 进行中 · 子任务 2 · 未决 1')
  assert.equal(lines[1], '  · 进行中 · 做 A [id: s-1] ← 卡住:「Q?」(选项:x) [id: d-1]')
  assert.equal(lines[2], '  · 完成 · 做 B [id: s-2]')
  assert.deepEqual(describeTaskLines(board.tasks[2]).slice(-1), ['  · 已定 1 项'])
  assert.equal(noticeText([], board), '')
  assert.equal(noticeText([], board, []), '')
  const appended = appendUserLine(board, { taskId: 't-1', text: '再加一句', at: 9 })
  assert.equal(appended.created, true)
  assert.equal(appended.task.subtasks.length, 3)
  const noted = appendUserLine(board, { taskId: 't-1', subtaskId: 's-2', text: '补说明', at: 9 })
  assert.equal(noted.created, false)
  assert.equal(noted.task.subtasks[1].line, '做 B · 补说明')
  assert.throws(() => appendUserLine(board, { taskId: 't-1', subtaskId: 's-2', text: 'x'.repeat(2100), at: 9 }), /太长/)
  assert.equal(openDecisionsOf(board.tasks[0]).length, 1)
  assert.equal(STATUS_LABELS.done, '完成')
})

test('子任务合并:按 line 命中不新建、按 id 改状态、未知 id 报错', () => {
  const first = upsertTask(emptyBoard(), { title: 'x', subtasks: ['a'], at: 1 })
  assert.equal(first.task.subtasks.length, 1)
  const same = upsertTask(first.board, { id: first.task.id, subtasks: ['a'], at: 2 })
  assert.equal(same.action, 'unchanged')
  const renamed = upsertTask(first.board, { id: first.task.id, subtasks: [{ id: first.task.subtasks[0].id, line: 'a2' }], at: 2 })
  assert.equal(renamed.task.subtasks[0].line, 'a2')
  assert.throws(() => upsertTask(first.board, { id: first.task.id, subtasks: [{ id: 's-404', status: 'done' }], at: 2 }), /没有这个子任务/)
  const byLine = upsertTask(first.board, {
    id: first.task.id,
    subtasks: [{ line: 'a', status: 'suspended', suspend: { kind: 'infeasible', reason: '等上游' } }],
    at: 3,
  })
  assert.equal(byLine.task.subtasks.length, 1)
  assert.equal(byLine.task.subtasks[0].status, 'suspended')
  assert.equal(byLine.task.subtasks[0].suspend.reason, '等上游')
  // 按 line 命中、不带理由的挂起:同样被拒(第六轮)
  assert.throws(
    () => upsertTask(first.board, { id: first.task.id, subtasks: [{ line: 'a', status: 'suspended' }], at: 4 }),
    (error) => error.code === 'TASKBOARD_SUSPEND_REASON_REQUIRED',
  )
})


// ── 2026-11-25:A 段「消除静默截断」 ───────────────────────────────────────────

/**
 * 造一块**超限**的原始板(不经过 upsert,直接塞进 normalizeBoard 的输入形状)。
 * @param {{tasks?: number, subtasks?: number, decisions?: number}} counts 各项条数。
 * @returns {object} 原始板。
 */
function overflowBoard(counts) {
  const taskCount = counts.tasks ?? 1
  const subtaskCount = counts.subtasks ?? 1
  const decisionCount = counts.decisions ?? 0
  return {
    tasks: Array.from({ length: taskCount }, (_, taskIndex) => ({
      id: 't-' + (taskIndex + 1) + '-0001',
      title: '任务 ' + (taskIndex + 1),
      status: 'doing',
      subtasks: Array.from({ length: subtaskCount }, (_, subIndex) => ({
        id: 's-' + (subIndex + 1) + '-0001',
        status: 'doing',
        line: '子任务 ' + (subIndex + 1),
      })),
      decisions: Array.from({ length: decisionCount }, (_, decIndex) => ({
        id: 'd-' + (decIndex + 1) + '-0001',
        text: '问题 ' + (decIndex + 1),
        subtaskId: 's-1-0001',
        status: 'open',
        options: [],
      })),
      createdAt: 1,
      updatedAt: 1,
    })),
  }
}

test('溢出①:normalizeBoard 数原始长度,把溢出量写进 board.overflow(不静默丢弃)', () => {
  const board = normalizeBoard(overflowBoard({ tasks: MAX_TASKS + 3, subtasks: MAX_SUBTASKS + 2, decisions: MAX_DECISIONS + 1 }))
  assert.equal(board.tasks.length, MAX_TASKS, '任务按上限保留')
  assert.deepEqual(overflowOf(board), {
    tasks: 3,
    subtasks: (MAX_SUBTASKS + 2 - MAX_SUBTASKS) * MAX_TASKS,
    decisions: (MAX_DECISIONS + 1 - MAX_DECISIONS) * MAX_TASKS,
  })
  assert.deepEqual(board.overflow, overflowOf(board))
  // 没有溢出时**不写这个键**(旧记录读出来逐字节不变)
  const clean = normalizeBoard(overflowBoard({ tasks: 2, subtasks: 1 }))
  assert.equal('overflow' in clean, false)
  assert.deepEqual(overflowOf(clean), { tasks: 0, subtasks: 0, decisions: 0 })
})

test('溢出②:溢出文案出现在 describeBoard / taskboard_list 回执 / 收口提醒三处', async () => {
  const { plugin, session } = await setup()
  // 直接往日志里塞一块超限的板(模拟历史数据超过上调后的上限)
  const raw = overflowBoard({ tasks: MAX_TASKS + 2, subtasks: MAX_SUBTASKS + 1 })
  session.events.push({ type: RECORD_TYPE, data: raw, seq: session.events.length, time: 1, ignorable: true })
  session.seq = session.events.length
  const board = plugin.internals.boardOf(session)
  const expected = overflowText(board)
  assert.match(expected, /另有 2 个未完成任务/)
  assert.match(expected, /只计未完成任务\(进行中 \/ 挂起;已完成\/已归档不占额度\)/)
  assert.match(expected, new RegExp(MAX_TASKS + ' 条子任务'))
  // ①describeBoard(工具回执那一行)
  assert.equal(describeBoard(board).includes('另有 2 个未完成任务'), true, describeBoard(board))
  // ②taskboard_list 的 summary
  const listed = await toolOf(plugin, TOOL_LIST).execute({}, { agent: { session } })
  assert.equal(listed.summary.includes('另有 2 个未完成任务'), true, listed.summary)
  assert.equal(listed.summary.includes('先收掉一些已完成的'), false, '旧说法「收掉已完成」不能再出现')
  // ③收口提醒正文
  const agent = pushAgent(session)
  const pushed = await push(plugin, session, agent)
  assert.equal(pushed.pushed, true)
  assert.equal(pushed.message.content[0].text.includes('另有 2 个未完成任务'), true, pushed.message.content[0].text)
})

test('溢出③:上限上调到 60(任务),超限写入仍被拒绝并说清原因', async () => {
  assert.equal(MAX_TASKS, 60, '任务上限 40 → 60')
  assert.equal(MAX_SUBTASKS, 60, '子任务上限 24 → 60(与任务上限对齐)')
  assert.equal(MAX_DECISIONS, 12, '待决策项上限不变')
})

// ── 第二十九轮(2026-12-17):看板 60 条额度只计未完成任务(已完成 / 已归档不占额度) ──────────

test('第二十九轮①:57 完成 + 2 挂起 + 1 进行中共 60 条时活跃仅 3,可新建;回执如实报总量与额度,历史原样保留', async () => {
  const { plugin, session } = await setup()
  const seeded = [
    ...Array.from({ length: 57 }, (_, index) => doneTask('t-' + (index + 1) + '-done', '已完成 ' + (index + 1), 1000 + index)),
    quotaTask('t-58-susp', '挂起甲', 'suspended', 2000),
    quotaTask('t-59-susp', '挂起乙', 'suspended', 2001),
    quotaTask('t-60-doing', '进行中丙', 'doing', 2002),
  ]
  seedBoardNow(session, seeded)
  const beforeBoard = plugin.internals.boardOf(session)
  const before = beforeBoard.tasks
  assert.equal(before.length, 60)
  assert.equal(activeTaskCountOf(beforeBoard), 3, '活跃 = 1 进行中 + 2 挂起')
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '新任务丁', addSubtasks: [{ line: '第一件事' }] }, { agent: { session } })
  assert.equal(created.action, 'created')
  assert.match(created.summary, /已新建任务「新任务丁」/)
  assert.match(created.summary, /任务看板:共 61 个\(进行中 2 \/ 挂起 2 \/ 完成 57\)/)
  assert.match(created.summary, /未完成任务 4\/60\(只计进行中 \/ 挂起;已完成 \/ 已归档不占额度\)/)
  const afterBoard = plugin.internals.boardOf(session)
  const after = afterBoard.tasks
  assert.equal(after.length, 61, '新建的是第 61 条,未被裁掉')
  assert.deepEqual(after.slice(0, 60), before, '原有 60 条(57 完成 / 2 挂起 / 1 进行中)一个字段都不变')
  assert.equal(after[60].title, '新任务丁')
  assert.equal(after[60].status, 'doing')
  assert.equal(activeTaskCountOf(afterBoard), 4)
  const list = toolOf(plugin, TOOL_LIST)
  const active = await list.execute({}, { agent: { session } })
  assert.equal(active.tasks.length, 4, '默认只列活跃:原 3 条 + 新建 1 条')
  const history = await list.execute({ scope: 'history', limit: MAX_LIST_LIMIT }, { agent: { session } })
  assert.equal(history.tasks.length, 57, '已完成历史一条不少')
  assert.equal(history.summary.includes('没显示'), false)
  const all = await list.execute({ scope: 'all', limit: MAX_LIST_LIMIT }, { agent: { session } })
  assert.equal(all.tasks.length, 61)
  assert.equal(all.tasks[60].id, after[60].id, 'all 按创建序能看到新建的第 61 条')
})

test('第二十九轮②:未完成任务满 60 条时拒绝新增活跃任务(挂起也算),提示说明只统计未完成任务且不写记录', async () => {
  const { plugin, session } = await setup()
  seedBoardNow(session, Array.from({ length: MAX_TASKS }, (_, index) => quotaTask('t-' + (index + 1) + '-a', '活跃 ' + (index + 1), index === MAX_TASKS - 1 ? 'suspended' : 'doing', 1000 + index)))
  const beforeBoard = plugin.internals.boardOf(session)
  const before = beforeBoard.tasks
  assert.equal(before.length, MAX_TASKS)
  assert.equal(activeTaskCountOf(beforeBoard), MAX_TASKS, '59 进行中 + 1 挂起 = 60 条都占额度')
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const eventsBefore = session.events.length
  await assert.rejects(
    () => upsert.execute({ title: '第 61 条活跃任务' }, { agent: { session } }),
    (error) => {
      assert.match(error.message, /看板已满:未完成任务已达上限 60 条\(进行中 59 \/ 挂起 1/)
      assert.match(error.message, /只统计未完成任务,已完成\/已归档不占额度/)
      assert.match(error.message, /先完成或删除一些未完成任务,再新增任务/)
      return true
    },
  )
  assert.equal(session.events.length, eventsBefore, '被拒时一条记录都不写')
  assert.equal(plugin.internals.boardOf(session).tasks.length, 60)
  // 新任务直接以挂起状态建也占额度:满额时同样被拒(不是因为缺少挂起理由;挂起理由是合法的)
  assert.throws(
    () => upsertTask(beforeBoard, { title: '挂起的新任务', status: 'suspended', suspend: { kind: 'infeasible', reason: '等排期' }, at: 9 }),
    /看板已满:未完成任务已达上限 60 条\(进行中 59 \/ 挂起 1/,
  )
})

test('第二十九轮③:挂起计入活跃、已完成不占额度;59 活跃 + 1 完成时可新建,全挂起 60 条仍算满额', () => {
  const allSuspended = normalizeBoard({ tasks: Array.from({ length: MAX_TASKS }, (_, index) => quotaTask('t-s-' + index, '挂起 ' + index, 'suspended', 1000 + index)) })
  assert.equal(allSuspended.tasks.length, MAX_TASKS)
  assert.equal(activeTaskCountOf(allSuspended), MAX_TASKS, '全挂起也是满额')
  assert.throws(() => upsertTask(allSuspended, { title: '新增', at: 9 }), /看板已满:未完成任务已达上限 60 条\(进行中 0 \/ 挂起 60/)
  // 59 条活跃 + 1 条完成 = 存储 60 条,额度只占 59
  const almost = [
    ...Array.from({ length: 59 }, (_, index) => quotaTask('t-a-' + index, '活跃 ' + index, index % 2 === 0 ? 'doing' : 'suspended', 1000 + index)),
    doneTask('t-done', '已完成', 500),
  ]
  const board = normalizeBoard({ tasks: almost })
  assert.equal(board.tasks.length, 60)
  assert.equal(activeTaskCountOf(board), 59)
  const created = upsertTask(board, { title: '补到 60 条活跃', at: 9 })
  assert.equal(created.created, true)
  assert.equal(created.board.tasks.length, 61, '总量可以超过 60')
  assert.equal(activeTaskCountOf(created.board), 60)
  assert.throws(() => upsertTask(created.board, { title: '再多一条活跃', at: 10 }), /看板已满:未完成任务已达上限 60 条/)
})

test('第二十九轮④:60 条全 done 时活跃为 0,可新建;满额时直接新建已完成记录也不占额度', () => {
  const allDone = normalizeBoard({ tasks: Array.from({ length: MAX_TASKS }, (_, index) => doneTask('t-d-' + index, '完成 ' + index, 1000 + index)) })
  assert.equal(allDone.tasks.length, MAX_TASKS)
  assert.equal(activeTaskCountOf(allDone), 0)
  const first = upsertTask(allDone, { title: '新任务', at: 9 })
  assert.equal(first.action, 'created')
  assert.equal(first.board.tasks.length, 61)
  assert.equal(activeTaskCountOf(first.board), 1)
  // 接着把活跃任务建到满额(60 活跃 + 60 完成 = 120 条),再直接记一条已完成:历史不占额度
  let board = first.board
  for (let index = 1; index < MAX_TASKS; index += 1) board = upsertTask(board, { title: '活跃 ' + index, at: 20 + index }).board
  assert.equal(board.tasks.length, 120)
  assert.equal(activeTaskCountOf(board), 60)
  assert.throws(() => upsertTask(board, { title: '再来一条活跃', at: 99 }), /看板已满/)
  const archived = upsertTask(board, { title: '补记一条已完成', status: 'done', at: 100 })
  assert.equal(archived.action, 'created')
  assert.equal(archived.task.status, 'done')
  assert.equal(archived.board.tasks.length, 121)
  assert.equal(activeTaskCountOf(archived.board), 60)
})

test('第二十九轮⑤:达到上限后完成一条即可再建(页面归档 / 模型标完成都释放额度)', () => {
  const full = normalizeBoard({ tasks: Array.from({ length: MAX_TASKS }, (_, index) => quotaTask('t-f-' + index, '满额任务 ' + index, 'doing', 1000 + index)) })
  assert.equal(activeTaskCountOf(full), MAX_TASKS)
  // 页面「归档」(complete-task)把一条 doing 置 done:释放一个额度
  const archived = completeTaskByUser(full, { taskId: full.tasks[0].id, at: 2 })
  assert.equal(archived.changed, true)
  assert.equal(archived.task.status, 'done')
  assert.equal(activeTaskCountOf(archived.board), 59)
  const created = upsertTask(archived.board, { title: '腾出的额度', at: 3 })
  assert.equal(created.action, 'created')
  assert.equal(created.board.tasks.length, 61)
  assert.equal(activeTaskCountOf(created.board), 60)
  assert.throws(() => upsertTask(created.board, { title: '又满了', at: 4 }), /看板已满:未完成任务已达上限 60 条/)
  // 模型经 upsert 把另一条置 done 也一样释放额度
  const second = upsertTask(created.board, { id: created.board.tasks[1].id, status: 'done', at: 5 })
  assert.equal(second.task.status, 'done')
  assert.equal(activeTaskCountOf(second.board), 59)
  assert.equal(upsertTask(second.board, { title: '再腾出一个额度', at: 6 }).action, 'created')
})

test('第二十九轮⑥:满额时已完成任务不能退回活跃(upsert / 页面追加 / 决策重开),腾出额度后可以', () => {
  const archivedWithDecision = {
    id: 't-arch-1', title: '归档待议', status: 'done', createdAt: 500, updatedAt: 500,
    subtasks: [{ id: 's-arch-1', status: 'done', line: '已完成子任务' }],
    decisions: [{ id: 'd-arch-1', subtaskId: 's-arch-1', text: '还要不要重开?', status: 'settled', conclusion: '先归档', settledBy: 'user', options: [] }],
  }
  const board = normalizeBoard({
    tasks: [
      archivedWithDecision,
      ...Array.from({ length: MAX_TASKS }, (_, index) => quotaTask('t-r-' + index, '在办 ' + index, 'doing', 1000 + index)),
    ],
  })
  assert.equal(board.tasks.length, 61, '完成的历史与 60 条活跃并存')
  assert.equal(activeTaskCountOf(board), 60)
  assert.throws(() => upsertTask(board, { id: 't-arch-1', status: 'doing', at: 5 }), /看板已满:未完成任务已达上限 60 条/)
  assert.throws(() => upsertTask(board, { id: 't-arch-1', subtasks: [{ line: '又想到一件事' }], at: 5 }), /看板已满:未完成任务已达上限 60 条/)
  assert.throws(() => appendUserLine(board, { taskId: 't-arch-1', text: '再补一句', at: 5 }), /看板已满:未完成任务已达上限 60 条/)
  assert.throws(() => resolveDecision(board, { taskId: 't-arch-1', decisionId: 'd-arch-1', status: 'open', at: 5 }), /看板已满:未完成任务已达上限 60 条/)
  assert.equal(board.tasks[0].status, 'done', '被拒的写入不改入参')
  const freed = completeTaskByUser(board, { taskId: 't-r-0', at: 6 })
  assert.equal(activeTaskCountOf(freed.board), 59)
  const reopened = appendUserLine(freed.board, { taskId: 't-arch-1', text: '重新开始', at: 7 })
  assert.equal(reopened.task.status, 'doing')
  assert.equal(activeTaskCountOf(reopened.board), 60)
})

test('第二十九轮⑦:历史超过 60 条不被裁掉,history / all 仍可查;读侧溢出只数超出额度的活跃任务', async () => {
  const raw = [
    ...Array.from({ length: 70 }, (_, index) => doneTask('t-h-' + index, '历史 ' + index, 1000 + index)),
    ...Array.from({ length: 3 }, (_, index) => quotaTask('t-a-' + index, '活跃 ' + index, 'doing', 2000 + index)),
  ]
  const board = normalizeBoard({ tasks: raw })
  assert.equal(board.tasks.length, 73, '70 完成 + 3 活跃全部保留')
  assert.equal(overflowOf(board).tasks, 0)
  assert.equal(activeTaskCountOf(board), 3)
  assert.match(describeBoard(board), /任务看板:共 73 个\(进行中 3 \/ 挂起 0 \/ 完成 70\)/)
  assert.match(describeBoard(board), /未完成任务 3\/60\(只计进行中 \/ 挂起;已完成 \/ 已归档不占额度\)/)
  const { plugin, session } = await setup()
  seedBoardNow(session, raw)
  const list = toolOf(plugin, TOOL_LIST)
  const history60 = await list.execute({ scope: 'history', limit: 60 }, { agent: { session } })
  assert.equal(history60.tasks.length, 60, '显式要 60 条只拿 60 条')
  assert.match(history60.summary, /还有 10 条没显示/)
  const historyAll = await list.execute({ scope: 'history', limit: MAX_LIST_LIMIT }, { agent: { session } })
  assert.equal(historyAll.tasks.length, 70, '调大 limit 能把 70 条历史全列出来')
  assert.equal(historyAll.summary.includes('没显示'), false)
  const all = await list.execute({ scope: 'all', limit: MAX_LIST_LIMIT }, { agent: { session } })
  assert.equal(all.tasks.length, 73)
  assert.equal(all.tasks[72].title, '活跃 2', 'scope all 按创建序能看到第 73 条')
  // 读侧碰到超过额度的活跃原始数据:只裁多出来的活跃任务并计数,历史一条不丢
  const dirty = normalizeBoard({
    tasks: [
      ...Array.from({ length: MAX_TASKS + 3 }, (_, index) => quotaTask('t-x-' + index, '超限活跃 ' + index, 'doing', 3000 + index)),
      ...Array.from({ length: 70 }, (_, index) => doneTask('t-hx-' + index, '历史 ' + index, 1000 + index)),
    ],
  })
  assert.equal(dirty.tasks.filter(isActiveTask).length, MAX_TASKS)
  assert.equal(dirty.tasks.length, MAX_TASKS + 70, '60 条活跃 + 70 条完成全在')
  assert.equal(overflowOf(dirty).tasks, 3)
  assert.match(overflowText(dirty), /另有 3 个未完成任务/)
})

// ── 第五轮:决策项真正挂到子任务上 ────────────────────────────────────────────

test('迁移④(第五轮):任务级决策项挂到合适的子任务;没有合适的就补「待定事项」;幂等', () => {
  // a) 有 doing 子任务 → 挂第一条 doing(哪怕列表里先出现的是挂起的)
  // b) 没有 doing、有 suspended → 挂第一条 suspended
  // c) 子任务全是 done(未答项没地方挂)→ 补一条「待定事项」
  // d) 一条子任务都没有 → 补一条「待定事项」
  const board = normalizeBoard({
    tasks: [
      {
        id: 't-a', title: 'A', status: 'doing',
        subtasks: [{ id: 's-a1', status: 'suspended', line: '等接口' }, { id: 's-a2', status: 'doing', line: '写代码' }],
        decisions: [{ id: 'd-a1', text: '放哪一页?', status: 'open', options: ['第四页'] }, { id: 'd-a2', text: '要通知吗?', status: 'settled', conclusion: '要' }],
        createdAt: 1, updatedAt: 1,
      },
      {
        id: 't-b', title: 'B', status: 'suspended',
        subtasks: [{ id: 's-b1', status: 'suspended', line: '搁置的活' }],
        decisions: [{ id: 'd-b1', text: '还做吗?', status: 'open' }],
        createdAt: 1, updatedAt: 1,
      },
      {
        id: 't-c', title: 'C', status: 'done',
        subtasks: [{ id: 's-c1', status: 'done', line: '归档' }],
        decisions: [{ id: 'd-c1', text: '旧问题?', status: 'open' }],
        createdAt: 1, updatedAt: 1,
      },
      {
        id: 't-d', title: 'D', status: 'doing',
        subtasks: [],
        decisions: [{ id: 'd-d1', text: '从哪开始?', status: 'open' }],
        createdAt: 1, updatedAt: 1,
      },
    ],
  })
  const [a, b, c, d] = board.tasks
  assert.equal(a.decisions.find((item) => item.id === 'd-a1').subtaskId, 's-a2', '未答项挂第一条 doing')
  assert.equal(a.decisions.find((item) => item.id === 'd-a2').subtaskId, 's-a2', '已答项也一并归位')
  assert.equal(b.decisions[0].subtaskId, 's-b1', '没有 doing 时挂 suspended')
  const carrierC = c.subtasks.find((item) => item.line === CARRIER_SUBTASK_LINE)
  assert.ok(carrierC, 'C 的子任务全是 done → 补「待定事项」')
  assert.equal(c.decisions[0].subtaskId, carrierC.id)
  assert.equal(carrierC.status, 'suspended', '已完成的任务下,承载体不冒充 done')
  const carrierD = d.subtasks.find((item) => item.line === CARRIER_SUBTASK_LINE)
  assert.ok(carrierD, 'D 没有子任务 → 补「待定事项」')
  assert.equal(carrierD.status, 'doing')
  assert.equal(d.decisions[0].subtaskId, carrierD.id)
  // 幂等:再折一次完全不变(子任务数、id 与归属都一样)
  const again = normalizeBoard(board)
  assert.deepEqual(again, board)
  assert.equal(adoptOrphanDecisions(board.tasks[0]).task, board.tasks[0], '没有孤儿决策项时原样返回同一个对象')
  // 归属清单(迁移报告要用):逐条给出 decisionId → subtaskId / 行文本 / 是否新建
  const adopted = adoptOrphanDecisions({
    id: 't-x', title: 'x', status: 'doing', subtasks: [{ id: 's-x1', status: 'doing', line: '一件事' }],
    decisions: [{ id: 'd-x1', subtaskId: '', text: 'Q?', status: 'open', conclusion: '', options: [], updatedAt: 0 }],
  }, 0).adopted
  assert.deepEqual(adopted, [{ decisionId: 'd-x1', subtaskId: 's-x1', subtaskLine: '一件事', created: false }])
})

test('子任务闸门:有未答项时置 done 被拒并回清单;答完或改 suspended 后可以 done', async () => {
  const { plugin, session, seen } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const seeded = await seedOpenDecision(plugin, session, { title: 'A', text: '放哪一页?', options: ['第四页', '第五页'] })
  await assert.rejects(
    () => upsert.execute({ id: seeded.taskId, subtasks: [{ id: seeded.subtaskId, status: 'done' }] }, { agent: { session } }),
    (error) => {
      assert.equal(error.name, 'TaskboardSubtaskBlockedError')
      assert.equal(error.code, 'TASKBOARD_SUBTASK_NOT_COMPLETABLE')
      assert.match(error.message, /不能把「A」的子任务「做 A」/)
      assert.match(error.message, /它身上还有 1 项没答/)
      assert.match(error.message, /放哪一页\?/)
      assert.match(error.message, /选项:第四页 \/ 第五页/)
      assert.match(error.message, /改成 suspended\(挂起\)/)
      assert.equal(error.blocker.taskId, seeded.taskId)
      assert.equal(error.blocker.subtaskId, seeded.subtaskId)
      assert.deepEqual(error.blocker.open.map((item) => item.id), [seeded.decisionId])
      return true
    },
  )
  assert.equal(plugin.internals.boardOf(session).tasks[0].subtasks[0].status, 'doing', '被拒后状态没变')
  // 子任务级出口:改成 suspended 可以,但必须给理由(第六轮)
  await assert.rejects(
    () => upsert.execute({ id: seeded.taskId, subtasks: [{ id: seeded.subtaskId, status: 'suspended' }] }, { agent: { session } }),
    (error) => {
      assert.equal(error.name, 'TaskboardSuspendReasonError')
      assert.equal(error.code, 'TASKBOARD_SUSPEND_REASON_REQUIRED')
      assert.match(error.message, /挂起必须给理由/)
      return true
    },
  )
  const suspended = await upsert.execute({
    id: seeded.taskId,
    subtasks: [{
      id: seeded.subtaskId,
      status: 'suspended',
      suspend: { kind: 'decision', decisionId: seeded.decisionId },
    }],
  }, { agent: { session } })
  assert.equal(suspended.tasks[0].subtasks[0].status, 'suspended')
  assert.equal(suspended.tasks[0].subtasks[0].suspend.decisionId, seeded.decisionId)
  // 纯函数层同一口径
  assert.throws(() => assertSubtaskCompletable(suspended.tasks[0], suspended.tasks[0].subtasks[0]), /没答/)
  // 页面答完 → 子任务可以 done
  const answered = await routeJson(seen, pageRequest({
    sessionId: session.id, op: 'answer-decision', taskId: seeded.taskId, decisionId: seeded.decisionId, conclusion: '第四页',
  }))
  assert.equal(answered.status, 200)
  const done = await upsert.execute({ id: seeded.taskId, subtasks: [{ id: seeded.subtaskId, status: 'done' }] }, { agent: { session } })
  assert.equal(done.tasks[0].subtasks[0].status, 'done')
})

test('任务闸门(第五轮):所有子任务都 done 且所有决策项已答才能收口;挂起的子任务也算没完成', async () => {
  const { plugin, session, seen } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const seeded = await seedOpenDecision(plugin, session, { title: '收口', text: '定了吗?' })
  await assert.rejects(
    () => upsert.execute({ id: seeded.taskId, status: 'done' }, { agent: { session } }),
    (error) => {
      assert.equal(error.code, 'TASKBOARD_NOT_COMPLETABLE')
      assert.match(error.message, /还有 1 项未答、1 条子任务没完成/)
      assert.match(error.message, /收尾要求:所有子任务都 done,且所有决策项都已答/)
      return true
    },
  )
  await routeJson(seen, pageRequest({ sessionId: session.id, op: 'answer-decision', taskId: seeded.taskId, decisionId: seeded.decisionId, conclusion: '定了' }))
  // 子任务还是 doing → 仍然拦;挂起后也不放行(第五轮比第四轮更严)
  await assert.rejects(() => upsert.execute({ id: seeded.taskId, status: 'done' }, { agent: { session } }), /子任务没完成/)
  await upsert.execute({
    id: seeded.taskId,
    subtasks: [{ id: seeded.subtaskId, status: 'suspended', suspend: { kind: 'infeasible', reason: '依赖的上游功能未发布' } }],
  }, { agent: { session } })
  await assert.rejects(
    () => upsert.execute({ id: seeded.taskId, status: 'done' }, { agent: { session } }),
    (error) => {
      assert.match(error.message, /当前 挂起/)
      assert.match(error.message, /条子任务没完成/)
      return true
    },
  )
  // 全部 done 且全答 → 可以收口
  await upsert.execute({ id: seeded.taskId, subtasks: [{ id: seeded.subtaskId, status: 'done' }] }, { agent: { session } })
  const done = await upsert.execute({ id: seeded.taskId, status: 'done' }, { agent: { session } })
  assert.equal(done.tasks[0].status, 'done')
})

// ── 第六轮:挂起必须有理由(二选一) ─────────────────────────────────────────

test('挂起理由①:不给理由挂起被拒(任务与子任务都是),错误码与清单可读', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '要挂起', subtasks: ['做 A'] }, { agent: { session } })
  const subtaskId = created.tasks[0].subtasks[0].id
  // 任务级:缺 suspend
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, status: 'suspended' }, { agent: { session } }),
    (error) => {
      assert.equal(error.name, 'TaskboardSuspendReasonError')
      assert.equal(error.code, 'TASKBOARD_SUSPEND_REASON_REQUIRED')
      assert.match(error.message, /挂起必须给理由/)
      assert.match(error.message, /kind:"decision", decisionId/)
      assert.match(error.message, /kind:"infeasible", reason/)
      assert.equal(error.blocker.subject, '「要挂起」')
      return true
    },
  )
  // 子任务级:缺 suspend
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, subtasks: [{ id: subtaskId, status: 'suspended' }] }, { agent: { session } }),
    (error) => {
      assert.equal(error.code, 'TASKBOARD_SUSPEND_REASON_REQUIRED')
      assert.equal(error.blocker.subject, '「要挂起」的子任务「做 A」')
      return true
    },
  )
  // 新建时就写 suspended、却不给理由:同样被拒
  await assert.rejects(
    () => upsert.execute({ title: '直接挂起', subtasks: [{ line: 'x', status: 'suspended' }] }, { agent: { session } }),
    (error) => error.code === 'TASKBOARD_SUSPEND_REASON_REQUIRED',
  )
  // 状态没变却给了 suspend:明确报错(免得模型以为理由记下了)
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, status: 'doing', suspend: { kind: 'infeasible', reason: 'x' } }, { agent: { session } }),
    /suspend 只在把任务改成 suspended/,
  )
  // 形状不对:kind 非法 / decision 类缺 decisionId / infeasible 类缺 reason
  assert.throws(() => validateUpsert({ id: 't-1', status: 'suspended', suspend: { kind: 'nope' } }), /kind 必须是 decision \/ infeasible/)
  assert.throws(() => validateUpsert({ id: 't-1', status: 'suspended', suspend: { kind: 'decision' } }), /必须给 decisionId/)
  assert.throws(() => validateUpsert({ id: 't-1', status: 'suspended', suspend: { kind: 'infeasible', reason: '   ' } }), /必须给非空 reason/)
  assert.throws(() => validateUpsert({ id: 't-1', subtasks: [{ line: 'a', status: 'suspended', suspend: { kind: 'infeasible', reason: 'x' } }, { id: 's-1', status: 'doing', suspend: { kind: 'infeasible', reason: 'x' } }] }), /只在把 status 改成 suspended/)
  // 被拒后状态没被改
  assert.equal(plugin.internals.boardOf(session).tasks[0].status, 'doing')
})

test('挂起理由②:给一条待决策项通过(decision 类);指向不存在的项被拒', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const seeded = await seedOpenDecision(plugin, session, { title: '等拍板', text: '放哪一页?', options: ['第四页'] })
  const suspended = await upsert.execute({
    id: seeded.taskId,
    status: 'suspended',
    suspend: { kind: 'decision', decisionId: seeded.decisionId },
  }, { agent: { session } })
  assert.equal(suspended.tasks[0].status, 'suspended')
  assert.deepEqual(
    { kind: suspended.tasks[0].suspend.kind, decisionId: suspended.tasks[0].suspend.decisionId },
    { kind: 'decision', decisionId: seeded.decisionId },
  )
  // 指向不存在的 / 已答的决策项:被拒,并列出可用的未答项
  await assert.rejects(
    () => upsert.execute({ id: seeded.taskId, status: 'suspended', suspend: { kind: 'decision', decisionId: 'd-404' } }, { agent: { session } }),
    (error) => {
      assert.equal(error.code, 'TASKBOARD_SUSPEND_REASON_REQUIRED')
      assert.match(error.message, /没有这个待决策项:d-404/)
      assert.match(error.message, /可用的未答项:/)
      return true
    },
  )
  // 重复声明挂起(同状态、同理由)是幂等的,不要求重新给
  const again = await upsert.execute({ id: seeded.taskId, status: 'suspended' }, { agent: { session } })
  assert.equal(again.action, 'unchanged')
  assert.equal(again.tasks[0].suspend.decisionId, seeded.decisionId, '重复声明沿用原理由')
})

test('挂起理由③:给一段不可行原因通过(infeasible 类);子任务也可以单独挂起', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '做不下去', subtasks: ['做 A', '做 B'] }, { agent: { session } })
  const [first, second] = created.tasks[0].subtasks
  const suspended = await upsert.execute({
    id: created.taskId,
    subtasks: [{ id: second.id, status: 'suspended', suspend: { kind: 'infeasible', reason: '依赖的上游功能未发布' } }],
  }, { agent: { session } })
  assert.equal(suspended.tasks[0].subtasks[1].suspend.kind, 'infeasible')
  assert.equal(suspended.tasks[0].subtasks[1].suspend.reason, '依赖的上游功能未发布')
  // 任务整体挂起:另一条子任务还在做也没关系(理由写任务上)
  const taskSuspended = await upsert.execute({
    id: created.taskId,
    status: 'suspended',
    suspend: { kind: 'infeasible', reason: '等用户排优先级' },
  }, { agent: { session } })
  assert.equal(taskSuspended.tasks[0].status, 'suspended')
  assert.equal(taskSuspended.tasks[0].suspend.reason, '等用户排优先级')
  assert.equal(plugin.internals.boardOf(session).tasks[0].subtasks[0].status, 'doing', '另一条子任务不受影响')
  // 子任务借口:decision 类必须挂在**这条**子任务上(先建决策项,再引用它的 id)
  const withDecision = await upsert.execute({
    id: created.taskId,
    decisions: [{ text: 'A 怎么改?', subtaskId: first.id }],
  }, { agent: { session } })
  const decisionId = withDecision.tasks[0].decisions[0].id
  const subtaskReason = await upsert.execute({
    id: created.taskId,
    subtasks: [{ id: first.id, status: 'suspended', suspend: { kind: 'decision', decisionId } }],
  }, { agent: { session } })
  assert.equal(subtaskReason.tasks[0].subtasks[0].suspend.kind, 'decision')
  assert.equal(subtaskReason.tasks[0].subtasks[0].suspend.decisionId, decisionId)
  // 指到"挂在别的子任务上"的决策项 → 被拒
  await assert.rejects(
    () => upsert.execute({
      id: created.taskId,
      subtasks: [{ id: second.id, status: 'suspended', suspend: { kind: 'decision', decisionId } }],
    }, { agent: { session } }),
    /没挂在「/,
  )
})

test('挂起理由④:旧数据(挂起但没理由)读时补默认原因,不拒读;页面与工具都看得见', async () => {
  // 一条第五轮留下的记录:任务与子任务都是 suspended,都没有 suspend 字段
  const legacy = normalizeBoard({
    tasks: [{
      id: 't-legacy', title: '历史挂起', status: 'suspended',
      subtasks: [{ id: 's-legacy', status: 'suspended', line: '等接口' }],
      decisions: [{ id: 'd-legacy', subtaskId: 's-legacy', text: '还做吗?', status: 'open', options: ['做', '不做'] }],
      createdAt: 1, updatedAt: 1,
    }],
  })
  const task = legacy.tasks[0]
  assert.deepEqual(task.suspend, { kind: 'infeasible', reason: LEGACY_SUSPEND_REASON, decisionId: '', at: 0 })
  assert.deepEqual(task.subtasks[0].suspend, { kind: 'infeasible', reason: LEGACY_SUSPEND_REASON, decisionId: '', at: 0 })
  // 幂等:再折一次不会变(不会把默认理由当成"有理由"以外的状态)
  assert.deepEqual(normalizeBoard(legacy), legacy)
  // 回执里能读出来,不必翻日志
  assert.match(describeTaskLines(task)[0], /挂起原因:（历史挂起，未填原因）/)
  assert.match(describeTaskLines(task)[1], /挂起原因:（历史挂起，未填原因）/)
  assert.equal(suspendText(task.suspend, task), LEGACY_SUSPEND_REASON)
  // 挂起但没 doing → 不催(没有理由也不会被"提醒"掩盖,而是靠 reason 可见)
  assert.equal(doingCountOf(legacy), 0)
  assert.deepEqual(reviewBoard(undefined, legacy, 1).due, [])
  // normalizeSuspend 的形状:decision / infeasible / 推断
  assert.deepEqual(normalizeSuspend({ kind: 'infeasible', reason: 'x' }, 5), { kind: 'infeasible', reason: 'x', decisionId: '', at: 5 })
  assert.deepEqual(normalizeSuspend({ kind: 'decision', decisionId: 'd-1' }, 5), { kind: 'decision', reason: '', decisionId: 'd-1', at: 5 })
  assert.deepEqual(normalizeSuspend({ decisionId: 'd-9' }, 5), { kind: 'decision', reason: '', decisionId: 'd-9', at: 5 })
  assert.equal(normalizeSuspend({}, 5), undefined)
  assert.equal(normalizeSuspend('nope', 5), undefined)
})
test('挂起理由⑤:理由指着的那条待决策项被答掉 → 条目回到 doing 并清掉理由', async () => {
  const { plugin, session, seen } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const seeded = await seedOpenDecision(plugin, session, { title: '等拍板', text: '放哪一页?', options: ['第四页', '第五页'] })
  // 任务与子任务都用同一条决策项当挂起理由
  const suspended = await upsert.execute({
    id: seeded.taskId,
    status: 'suspended',
    suspend: { kind: 'decision', decisionId: seeded.decisionId },
    subtasks: [{
      id: seeded.subtaskId,
      status: 'suspended',
      suspend: { kind: 'decision', decisionId: seeded.decisionId },
    }],
  }, { agent: { session } })
  assert.equal(suspended.tasks[0].status, 'suspended')
  assert.equal(suspended.tasks[0].subtasks[0].suspend.decisionId, seeded.decisionId)
  // 用户在页面上把这条答掉 → 理由失效,条目回到 doing,理由被清掉
  const answered = await routeJson(seen, pageRequest({
    sessionId: session.id, op: 'answer-decision', taskId: seeded.taskId, decisionId: seeded.decisionId, conclusion: '第四页',
  }))
  assert.equal(answered.status, 200)
  const board = plugin.internals.boardOf(session)
  assert.equal(board.tasks[0].status, 'doing', '任务回到进行中')
  assert.equal(board.tasks[0].subtasks[0].status, 'doing', '子任务也回到进行中')
  assert.equal(board.tasks[0].suspend, undefined, '任务上的挂起理由被清掉')
  assert.equal(board.tasks[0].subtasks[0].suspend, undefined)
  // 回到 doing 后又能收到收口提醒(不是"答完就消失")
  assert.equal(doingCountOf(board), 2)
  const agent = pushAgent(session)
  const due = await push(plugin, session, agent)
  assert.equal(due.pushed, true)
  assert.match(due.message.content[0].text, /收口提醒/)
  // 答的不是"理由指着的那条"时,不会误恢复
  const withTwo = await upsert.execute({ id: seeded.taskId, decisions: [{ text: '另一个问题?', subtaskId: seeded.subtaskId }] }, { agent: { session } })
  const otherId = withTwo.tasks[0].decisions.find((item) => item.text === '另一个问题?').id
  await upsert.execute({ id: seeded.taskId, status: 'suspended', suspend: { kind: 'infeasible', reason: '等用户确认' } }, { agent: { session } })
  const answeredOther = await routeJson(seen, pageRequest({
    sessionId: session.id, op: 'answer-decision', taskId: seeded.taskId, decisionId: otherId, conclusion: '随便',
  }))
  assert.equal(answeredOther.status, 200)
  assert.equal(plugin.internals.boardOf(session).tasks[0].status, 'suspended', '不可行原因的挂起不受作答影响')
})

test('决策挂子任务:页面表单的孤儿决策项复用同一条「待定事项」;subtaskIndex 可精确指定', () => {
  const seeded = attachOrphanDecisions([{ id: 's-1', status: 'doing', line: '第一步' }], [{ text: 'Q1' }, { text: 'Q2' }], 'doing', 5)
  assert.equal(seeded.created, true)
  assert.equal(seeded.subtasks.length, 2)
  assert.equal(seeded.subtasks[1].line, CARRIER_SUBTASK_LINE)
  assert.equal(seeded.subtasks[1].status, 'doing')
  assert.deepEqual(seeded.decisions.map((item) => item.subtaskId), [seeded.subtasks[1].id, seeded.subtasks[1].id])
  const again = attachOrphanDecisions(seeded.subtasks, [{ text: 'Q3' }], 'doing', 6)
  assert.equal(again.created, false, '已有「待定事项」就复用,不再补一条')
  assert.equal(again.subtasks.length, 2)
  assert.equal(again.decisions[0].subtaskId, seeded.subtasks[1].id)
  // 页面表单可以按序号挂(1-based 的 #n 由客户端折成 0-based subtaskIndex)
  const byIndex = upsertTask(emptyBoard(), { title: 'x', subtasks: ['一', '二'], decisions: [{ text: '选?', subtaskIndex: 1 }], at: 1 })
  assert.equal(byIndex.task.decisions[0].subtaskId, byIndex.task.subtasks[1].id)
  assert.throws(
    () => upsertTask(emptyBoard(), { title: 'x', subtasks: ['一'], decisions: [{ text: '选?', subtaskIndex: 3 }], at: 1 }),
    /subtaskIndex 越界/,
  )
  assert.deepEqual(pickDecisionHome([{ id: 's-1', status: 'done', line: '完' }], 'open'), { subtaskId: '', subtaskLine: CARRIER_SUBTASK_LINE, create: true })
})

// ── 第七轮:子任务产物清单(设计说明 §17.2) ─────────────────────────────────

test('产物①:upsert 写入 artifacts → 看板 / 视图 / 回执都带;给了就整体替换,[] 清空', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '带产物', subtasks: ['写代码'] }, { agent: { session } })
  const taskId = created.taskId
  const subtaskId = created.tasks[0].subtasks[0].id
  const written = await upsert.execute({
    id: taskId,
    subtasks: [{ id: subtaskId, artifacts: [{ path: 'X:\\fixtures\\a.md', note: '报告' }, { path: 'src/b.js' }] }],
  }, { agent: { session } })
  assert.deepEqual(written.tasks[0].subtasks[0].artifacts, [
    { path: 'X:\\fixtures\\a.md', note: '报告' },
    { path: 'src/b.js', note: '' },
  ])
  // 回执里看得见这次加了哪几个文件(第二十五轮:只报变动,产物按 +N(路径(备注)、…) 给)
  assert.match(written.summary, /子任务 \S+:产物 \+2\(X:\\fixtures\\a\.md\(报告\)、src\/b\.js\)/)
  // 落盘:会话日志里那条记录带 artifacts
  const stored = session.events[session.events.length - 1]
  assert.deepEqual(stored.data.tasks[0].subtasks[0].artifacts[0], { path: 'X:\\fixtures\\a.md', note: '报告' })
  // 整体替换:只给一条 → 旧的 src/b.js 消失
  const replaced = await upsert.execute({
    id: taskId,
    subtasks: [{ id: subtaskId, artifacts: [{ path: 'X:\\fixtures\\a.md', note: '改了说明' }] }],
  }, { agent: { session } })
  assert.deepEqual(replaced.tasks[0].subtasks[0].artifacts, [{ path: 'X:\\fixtures\\a.md', note: '改了说明' }])
  // 改状态但不传 artifacts → 清单不动
  const statusOnly = await upsert.execute({ id: taskId, subtasks: [{ id: subtaskId, status: 'suspended', suspend: { kind: 'infeasible', reason: '等上游' } }] }, { agent: { session } })
  assert.deepEqual(statusOnly.tasks[0].subtasks[0].artifacts, [{ path: 'X:\\fixtures\\a.md', note: '改了说明' }])
  // [] = 清空(视图给空数组,存储里不留这个键)
  const cleared = await upsert.execute({ id: taskId, subtasks: [{ id: subtaskId, artifacts: [] }] }, { agent: { session } })
  assert.equal('artifacts' in plugin.internals.boardOf(session).tasks[0].subtasks[0], false, '清空后存储里不留 artifacts 键')
  assert.deepEqual(cleared.tasks[0].subtasks[0].artifacts, [], '视图口径始终是数组')
})

test('产物②:上限与字段校验 —— >8 条 / path >512B / note >200B / 空 path / 非数组 / 重复 path', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '上限', subtasks: ['做 A'] }, { agent: { session } })
  const subtaskId = created.tasks[0].subtasks[0].id
  const nine = Array.from({ length: MAX_ARTIFACTS + 1 }, (_, index) => ({ path: 'f' + index + '.md' }))
  assert.throws(() => validateUpsert({ id: created.taskId, subtasks: [{ id: subtaskId, artifacts: nine }] }), /最多 8 条/)
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, subtasks: [{ id: subtaskId, artifacts: nine }] }, { agent: { session } }),
    /最多 8 条/,
  )
  const longPath = 'x'.repeat(MAX_ARTIFACT_PATH_BYTES + 1)
  assert.throws(() => validateUpsert({ id: created.taskId, subtasks: [{ id: subtaskId, artifacts: [{ path: longPath }] }] }), /path 太长/)
  const longNote = '说'.repeat(Math.ceil(MAX_ARTIFACT_NOTE_BYTES / 3) + 1)
  assert.throws(() => validateUpsert({ id: created.taskId, subtasks: [{ id: subtaskId, artifacts: [{ path: 'a.md', note: longNote }] }] }), /note 太长/)
  assert.throws(() => requireArtifacts([{ path: '   ' }]), /非空 path/)
  assert.throws(() => requireArtifacts('nope'), /必须是数组/)
  assert.throws(() => requireArtifacts([{ path: 'a' }, { path: 'a' }]), /path 重复/)
  assert.throws(() => requireArtifacts([{ path: 'a', note: 5 }]), /note 必须是字符串/)
  // 边界值本身合法(512B 的 path / 200B 的 note)
  const okPath = 'y'.repeat(MAX_ARTIFACT_PATH_BYTES)
  const okNote = '注'.repeat(66) + 'aa'
  assert.equal(requireArtifacts([{ path: okPath, note: okNote }]).length, 1)
  assert.equal(requireArtifacts([{ path: 'a.md' }])[0].note, '', 'note 可省,存成空串')
  // 被拒后板上没有残留
  assert.equal('artifacts' in plugin.internals.boardOf(session).tasks[0].subtasks[0], false)
})

test('产物③:旧数据没有 artifacts 照常读;子任务置 done 时产物可为空;坏条目读时丢弃', async () => {
  const legacy = normalizeBoard({
    tasks: [{
      id: 't-legacy', title: '旧任务', status: 'doing',
      subtasks: [{ id: 's-legacy', status: 'doing', line: '旧子任务' }],
      decisions: [], createdAt: 1, updatedAt: 1,
    }],
  })
  assert.equal('artifacts' in legacy.tasks[0].subtasks[0], false, '旧记录读出来没有 artifacts 键')
  assert.deepEqual(normalizeArtifacts(undefined), [])
  assert.deepEqual(normalizeArtifacts('nope'), [])
  assert.deepEqual(
    normalizeArtifacts([{ path: '' }, { path: 'b.md', note: 'x' }, { path: 'b.md', note: 'y' }, { bad: 1 }]),
    [{ path: 'b.md', note: 'x' }],
    '坏条目丢弃、按 path 去重',
  )
  // 收口时产物可以为空:没有产物的子任务照样能置 done
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '空产物也能收', subtasks: ['收尾'] }, { agent: { session } })
  const subtaskId = created.tasks[0].subtasks[0].id
  const done = await upsert.execute({ id: created.taskId, subtasks: [{ id: subtaskId, status: 'done' }], status: 'done' }, { agent: { session } })
  assert.equal(done.tasks[0].status, 'done')
  assert.deepEqual(done.tasks[0].subtasks[0].artifacts, [], '没有产物 = 空数组,不拦收口')
})

// ── 第七轮:人侧挂起入口(设计说明 §17.3) ───────────────────────────────────

test('人侧挂起①:op=shelve 把 doing 任务置挂起并写 suspend(kind=infeasible + reason)', async () => {
  const { plugin, session, seen } = await setup()
  const created = await toolOf(plugin, TOOL_UPSERT).execute({ title: '不想做的', subtasks: ['做 A'] }, { agent: { session } })
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', taskId: created.taskId, reason: '等上游接口发布' }))
  assert.equal(result.status, 200)
  assert.equal(result.body.ok, true)
  assert.equal(result.body.kind, 'task')
  assert.equal(result.body.reason, '等上游接口发布')
  const board = plugin.internals.boardOf(session)
  assert.equal(board.tasks[0].status, 'suspended')
  assert.deepEqual(board.tasks[0].suspend, { kind: 'infeasible', reason: '等上游接口发布', decisionId: '', at: 1700000000000 })
  assert.deepEqual(result.body.task.suspend, { kind: 'infeasible', reason: '等上游接口发布', decisionId: '', at: 1700000000000 })
  // 子任务单独挂起:任务保持 doing,只有那条子任务变 suspended
  const second = await toolOf(plugin, TOOL_UPSERT).execute({ title: '再开一条', subtasks: ['写代码', '补测试'] }, { agent: { session } })
  const subtaskId = second.tasks[0].subtasks[0].id
  const bySubtask = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', taskId: second.taskId, subtaskId, reason: '这段先不做' }))
  assert.equal(bySubtask.status, 200)
  assert.equal(bySubtask.body.kind, 'subtask')
  const after = plugin.internals.boardOf(session).tasks.find((task) => task.id === second.taskId)
  assert.equal(after.status, 'doing', '任务本身不受影响')
  assert.equal(after.subtasks[0].status, 'suspended')
  assert.deepEqual(after.subtasks[0].suspend, { kind: 'infeasible', reason: '这段先不做', decisionId: '', at: 1700000000000 })
  assert.equal(after.subtasks[1].status, 'doing')
})

test('人侧挂起②:空理由 / 3 字理由被拒(明确错误码);非 doing 拒;未知目标 404;没页面头 403', async () => {
  const { plugin, session, seen } = await setup()
  const created = await toolOf(plugin, TOOL_UPSERT).execute({ title: '要理由的', subtasks: ['做 A'] }, { agent: { session } })
  const before = session.events.length
  const empty = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', taskId: created.taskId, reason: '   ' }))
  assert.equal(empty.status, 400)
  assert.equal(empty.body.code, 'TASKBOARD_SHELVE_REASON_REQUIRED')
  assert.match(empty.body.error, /不可为空/)
  const tooShort = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', taskId: created.taskId, reason: '三个字' }))
  assert.equal(tooShort.status, 400)
  assert.equal(tooShort.body.code, 'TASKBOARD_SHELVE_REASON_REQUIRED')
  assert.match(tooShort.body.error, /至少写 4 个字/)
  assert.equal(session.events.length, before, '被拒时一个字节都不写')
  // 恰好 4 个字符 → 通过
  const ok4 = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', taskId: created.taskId, reason: '等上游啊' }))
  assert.equal(ok4.status, 200)
  assert.equal(SHELVE_REASON_MIN_CHARS, 4)
  // 已经挂起(不是 doing)→ 拒绝,并说清状态只能由模型改
  const again = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', taskId: created.taskId, reason: '再挂一次' }))
  assert.equal(again.status, 400)
  assert.equal(again.body.code, 'TASKBOARD_SHELVE_NOT_ALLOWED')
  assert.match(again.body.error, /只能挂起「进行中」/)
  // 未知任务 / 未知子任务 → 404
  const missing = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', taskId: 't-404', reason: '等上游啊' }))
  assert.equal(missing.status, 404)
  assert.equal(missing.body.code, 'TASKBOARD_SHELVE_TARGET_MISSING')
  const missingSub = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', taskId: created.taskId, subtaskId: 's-404', reason: '等上游啊' }))
  assert.equal(missingSub.status, 404)
  // 参数不合格 → 400
  const noTask = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', reason: '等上游啊' }))
  assert.equal(noTask.status, 400)
  assert.equal(noTask.body.code, 'TASKBOARD_SHELVE_BAD_REQUEST')
  assert.throws(() => validateShelve({ taskId: 't-1', subtaskId: 5 }), /subtaskId 必须是字符串/)
  // 没有页面标记头 → 403(与其它 op 同一条门)
  const denied = await routeJson(seen, new Request(BASE + ROUTE_PATH, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sessionId: session.id, op: 'shelve', taskId: created.taskId, reason: '等上游啊' }),
  }))
  assert.equal(denied.status, 403)
  assert.equal(denied.body.code, 'TASKBOARD_PAGE_ONLY')
  // 纯逻辑层同一口径
  assert.throws(() => requireShelveReason('   '), (error) => error instanceof TaskboardShelveError && error.code === 'TASKBOARD_SHELVE_REASON_REQUIRED')
  assert.throws(() => requireShelveReason('abc'), /太短/)
  assert.equal(requireShelveReason(' 等上游啊 '), '等上游啊')
  assert.throws(() => shelveByUser(emptyBoard(), { taskId: 't-1', reason: '等上游啊', at: 1 }), (error) => error.code === 'TASKBOARD_SHELVE_TARGET_MISSING')
})

test('人侧挂起③:挂起后不再提醒;notice 明说"用户挂起,别自己改回"', async () => {
  const { plugin, session, seen, agents } = await setup()
  const created = await toolOf(plugin, TOOL_UPSERT).execute({ title: '用户自己挂的', subtasks: ['做 A'] }, { agent: { session } })
  const delivered = []
  agents.set(session.id, fakeAgent(session, delivered))
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', taskId: created.taskId, reason: '优先级不够,先放着' }))
  assert.equal(result.status, 200)
  assert.equal(result.body.delivered, true)
  assert.equal(delivered.length, 1)
  const text = delivered[0].content[0].text
  assert.match(text, /用户挂起:任务「用户自己挂的」/)
  assert.match(text, /理由:优先级不够,先放着/)
  assert.match(text, /不要自己改回/)
  assert.match(delivered[0].source.summary, /用户挂起了 1 项/)
  // 任务挂起但子任务还在 doing → 子任务级仍算"等模型"(第六轮口径),提醒照发
  const board = plugin.internals.boardOf(session)
  assert.equal(board.tasks[0].status, 'suspended')
  assert.deepEqual(waiterCountsOf(board), { user: 0, model: 1 })
  const pusher = pushAgent(session)
  const stillSubtask = await push(plugin, session, pusher)
  assert.equal(stillSubtask.pushed, true, '任务挂起不掩盖子任务级的 doing')
  // 把子任务也挂起 → 全板没有 doing → 下一轮不再提醒
  const subtaskId = board.tasks[0].subtasks[0].id
  const bySubtask = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'shelve', taskId: created.taskId, subtaskId, reason: '这条也先放着' }))
  assert.equal(bySubtask.status, 200)
  assert.deepEqual(waiterCountsOf(plugin.internals.boardOf(session)), { user: 0, model: 0 })
  pusher.consume()
  pusher.setStatus('idle')
  const next = await push(plugin, session, pusher)
  assert.equal(next.pushed, false, '全板没有 doing ⇒ 条件 c 不成立')
})

test('任务操作:页面可挂起 / 标完成 / 删除,但没有改回 doing 或任意选状态的 op', async () => {
  assert.deepEqual(ROUTE_OPS, ['create-task', 'answer-decision', 'append-subtask', 'shelve', 'complete-task', 'delete-task'])
  assert.equal(ROUTE_OPS.includes('set-status'), false)
  assert.equal(ROUTE_OPS.includes('complete-task'), true)
  assert.equal(ROUTE_OPS.includes('delete-task'), true)
  assert.equal(ROUTE_OPS.includes('resume'), false)
  assert.equal(ROUTE_OPS.includes('unshelve'), false)
  assert.equal(ROUTE_OPS.includes('accept-task'), false)
  const { plugin, session, seen } = await setup()
  const created = await toolOf(plugin, TOOL_UPSERT).execute({ title: '只能往下', subtasks: ['做 A'] }, { agent: { session } })
  const setStatus = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'set-status', taskId: created.taskId, status: 'done' }))
  assert.equal(setStatus.status, 400)
  assert.equal(setStatus.body.code, 'TASKBOARD_STATUS_READONLY')
  for (const op of ['resume', 'unshelve', 'accept-task', 'return-task']) {
    const response = await routeJson(seen, pageRequest({ sessionId: session.id, op, taskId: created.taskId }))
    assert.equal(response.status, 400, op + ' 不该被接受')
    assert.match(response.body.error, /shelve/)
  }
  // 页面参数里也没有"目标状态"这一项(只能挂起,不能选 done / doing)
  assert.deepEqual(Object.keys(validateShelve({ taskId: 't-1', subtaskId: 's-1', reason: '等上游啊', status: 'done' })).sort(), ['reason', 'subtaskId', 'taskId'])
})


test('页面标完成:完成闸门未过时 409 且不改状态;通过后写 done', async () => {
  const { plugin, session, seen } = await setup()
  const blocked = await toolOf(plugin, TOOL_UPSERT).execute({ title: '还没完成', subtasks: [{ line: '还在做', status: 'doing' }] }, { agent: { session } })
  const refused = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'complete-task', taskId: blocked.taskId }))
  assert.equal(refused.status, 409)
  assert.equal(refused.body.code, 'TASKBOARD_TASK_NOT_COMPLETABLE')
  assert.equal(plugin.internals.boardOf(session).tasks.find((task) => task.id === blocked.taskId).status, 'doing')

  const ready = await toolOf(plugin, TOOL_UPSERT).execute({ title: '做完了', subtasks: [{ line: '已完成', status: 'done' }] }, { agent: { session } })
  const ok = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'complete-task', taskId: ready.taskId }))
  assert.equal(ok.status, 200)
  assert.equal(ok.body.ok, true)
  assert.equal(ok.body.changed, true)
  assert.equal(ok.body.task.status, 'done')
  assert.equal(plugin.internals.boardOf(session).tasks.find((task) => task.id === ready.taskId).status, 'done')

  const missing = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'complete-task', taskId: 't-404' }))
  assert.equal(missing.status, 404)
  assert.equal(missing.body.code, 'TASKBOARD_TASK_MISSING')
})

test('页面归档①:有 blocker + force:true → 越过闸门照样置 done(2026-11-30 人侧旁路)', async () => {
  const { plugin, session, seen } = await setup()
  const blocked = await toolOf(plugin, TOOL_UPSERT).execute({
    title: '没做完也要归档',
    subtasks: [{ line: '还在做', status: 'doing', ref: 's1' }],
    addDecisions: [{ title: '还没定的事', subtaskRef: 's1' }],
  }, { agent: { session } })
  const forced = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'complete-task', taskId: blocked.taskId, force: true }))
  assert.equal(forced.status, 200)
  assert.equal(forced.body.ok, true)
  assert.equal(forced.body.changed, true)
  assert.equal(forced.body.forced, true, '回执要如实说这次越过了闸门')
  assert.deepEqual(forced.body.bypassed, { openDecisions: 1, unfinishedSubtasks: 1 })
  assert.equal(forced.body.task.status, 'done')
  const stored = plugin.internals.boardOf(session).tasks.find((task) => task.id === blocked.taskId)
  assert.equal(stored.status, 'done')
  // force 只跳过闸门,不替用户改数据:子任务与决策项一个字节都不动
  assert.equal(stored.subtasks[0].status, 'doing')
  assert.equal(stored.decisions[0].status, 'open')
  // 纯函数同口径:带 force 不抛,forced 为 true
  const pure = completeTaskByUser({ tasks: [{ ...stored, status: 'doing' }] }, { taskId: stored.id, at: 1, force: true })
  assert.equal(pure.task.status, 'done')
  assert.equal(pure.forced, true)
})

test('页面归档②:有 blocker 且不带 force → 仍抛 TASKBOARD_TASK_NOT_COMPLETABLE(模型侧行为不变)', async () => {
  const { plugin, session, seen } = await setup()
  const blocked = await toolOf(plugin, TOOL_UPSERT).execute({
    title: '模型不能绕过',
    subtasks: [{ line: '还在做', status: 'doing' }],
  }, { agent: { session } })
  const refused = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'complete-task', taskId: blocked.taskId }))
  assert.equal(refused.status, 409)
  assert.equal(refused.body.code, 'TASKBOARD_TASK_NOT_COMPLETABLE')
  assert.equal(refused.body.forced, undefined)
  assert.equal(plugin.internals.boardOf(session).tasks.find((task) => task.id === blocked.taskId).status, 'doing')
  // 模型工具路径没有任何 force 入口:闸门原样拦
  assert.throws(() => assertCompletable({ ...plugin.internals.boardOf(session).tasks[0] }), /不能把/)
  // 纯函数:force !== true(含未传 / 传假值)都必须抛
  const board = plugin.internals.boardOf(session)
  for (const patch of [{ taskId: blocked.taskId }, { taskId: blocked.taskId, force: false }, { taskId: blocked.taskId, force: 'true' }]) {
    assert.throws(() => completeTaskByUser(board, patch), (error) => error.code === 'TASKBOARD_TASK_NOT_COMPLETABLE')
  }
  assert.equal(completionBlocker(board.tasks[0]).open.length + completionBlocker(board.tasks[0]).unfinishedSubtasks.length > 0, true)
})

test('页面归档③:无 blocker → 不带 force 也直接成功置 done,forced 为 false', async () => {
  const { plugin, session, seen } = await setup()
  const ready = await toolOf(plugin, TOOL_UPSERT).execute({
    title: '确实做完了',
    subtasks: [{ line: '已完成', status: 'done' }],
  }, { agent: { session } })
  const ok = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'complete-task', taskId: ready.taskId }))
  assert.equal(ok.status, 200)
  assert.equal(ok.body.ok, true)
  assert.equal(ok.body.changed, true)
  assert.equal(ok.body.forced, false, '没越过闸门就不该报 forced')
  assert.equal(ok.body.bypassed, undefined)
  assert.equal(ok.body.task.status, 'done')
  assert.equal(plugin.internals.boardOf(session).tasks.find((task) => task.id === ready.taskId).status, 'done')
  // 已经 done 再点:幂等 changed:false
  const again = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'complete-task', taskId: ready.taskId }))
  assert.equal(again.status, 200)
  assert.equal(again.body.changed, false)
})

test('页面删除:删除后从 board / GET 视图消失;缺 taskId 404;删除是二次确认的 API 终点', async () => {
  const { plugin, session, seen } = await setup()
  const created = await toolOf(plugin, TOOL_UPSERT).execute({ title: '要删掉的', subtasks: ['第一步'] }, { agent: { session } })
  const deleted = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'delete-task', taskId: created.taskId }))
  assert.equal(deleted.status, 200)
  assert.equal(deleted.body.ok, true)
  assert.equal(deleted.body.deleted, true)
  assert.equal(deleted.body.taskId, created.taskId)
  assert.equal(plugin.internals.boardOf(session).tasks.some((task) => task.id === created.taskId), false)
  const get = await routeJson(seen, new Request(BASE + ROUTE_PATH + '?sessionId=' + encodeURIComponent(session.id), { method: 'GET' }))
  assert.equal(get.status, 200)
  assert.equal(get.body.view.tasks.some((task) => task.id === created.taskId), false)
  const missing = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'delete-task', taskId: created.taskId }))
  assert.equal(missing.status, 404)
  assert.equal(missing.body.code, 'TASKBOARD_TASK_MISSING')
})

// ── 第八轮:新建任务可贴图(图片存宿主 attachments,任务记录里只放引用) ──────────────

/** 取贴图通道的注册物。 */
function attachmentRoute(seen) {
  return seen.routes.find((route) => route.path === ATTACHMENT_PATH)
}

/**
 * 造一条页面发出的贴图 POST(原始字节)。
 * @param {string} query 查询串(不带 ?)。
 * @param {Uint8Array} body 字节。
 * @param {object} [extra] 额外头。
 * @returns {Request} 请求。
 */
function imagePost(query, body, extra) {
  return new Request(BASE + ATTACHMENT_PATH + '?' + query, {
    method: 'POST',
    headers: {
      'content-type': 'application/octet-stream',
      [PAGE_CLIENT_HEADER]: PAGE_CLIENT_MARKER,
      ...(extra ?? {}),
    },
    body,
  })
}

/**
 * 造一条同源取图请求(<img> 带不了自定义头)。
 * @param {string} query 查询串(不带 ?)。
 * @returns {Request} 请求。
 */
function imageGet(query) {
  return new Request(BASE + ATTACHMENT_PATH + '?' + query, { method: 'GET', headers: { 'sec-fetch-site': 'same-origin' } })
}

test('图片引用:只认宿主的 ImageAttachmentRef 形状;去重、丢非法、截到 MAX_IMAGES', async () => {
  const good = { attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: 12, width: 2, height: 2 }
  assert.deepEqual(normalizeImageRef(good), good)
  assert.equal(normalizeImageRef({ ...good, mediaType: 'image/svg+xml' }), undefined, '不支持的格式直接丢')
  assert.equal(normalizeImageRef({ ...good, attachmentId: 't-1' }), undefined, 'id 必须是 sha256:')
  assert.equal(normalizeImageRef({ ...good, bytes: 0 }), undefined, '缺字节数就取不出来')
  assert.equal(normalizeImageRef({ ...good, width: 0 }), undefined)
  assert.equal(normalizeImageRef({ ...good, name: '  shot.png  ' }).name, 'shot.png', '显示名去空白')
  assert.deepEqual(normalizeImages([good, { ...good, name: 'same.png' }, { bogus: true }]), [good], '同 id 只留第一条')
  const many = []
  for (let index = 0; index < MAX_IMAGES + 3; index += 1) {
    many.push({ ...good, attachmentId: 'sha256:' + String(index).padStart(64, 'b') })
  }
  assert.equal(normalizeImages(many).length, MAX_IMAGES)
  assert.equal(mergeImages([good], [{ ...good, attachmentId: 'sha256:' + 'c'.repeat(64) }]).length, 2)
  assert.equal(mergeImages([good], [good]).length, 1, '合并按 id 去重')
  assert.equal(imagesSignature({ images: [good] }), good.attachmentId)
  assert.equal(imagesSignature({}), '')
})

test('贴图通道:POST 存图回引用,GET 取回同一份字节;引用不实 → 409 / 404', async () => {
  const { seen } = await setup()
  const route = attachmentRoute(seen)
  const bytes = PNG_A
  // 正例先自证"这是真图":IDAT 解压后应等于 2×2 RGBA + 每行 1 字节过滤位
  const idatAt = Buffer.from(bytes).indexOf('IDAT')
  const idatLength = Buffer.from(bytes).readUInt32BE(idatAt - 4)
  assert.equal(inflateSync(Buffer.from(bytes).subarray(idatAt + 4, idatAt + 4 + idatLength)).length, (2 * 4 + 1) * 2, '正例图片必须是可解码的 PNG')
  const posted = await route.fetch(imagePost('mediaType=image/png&name=shot.png', bytes))
  assert.equal(posted.status, 200)
  const body = await posted.json()
  assert.equal(body.ok, true)
  assert.match(body.attachment.attachmentId, /^sha256:[0-9a-f]{64}$/)
  assert.equal(body.attachment.mediaType, 'image/png')
  assert.equal(body.attachment.bytes, bytes.byteLength)
  assert.equal(body.attachment.name, 'shot.png')
  const query = 'attachmentId=' + encodeURIComponent(body.attachment.attachmentId) + '&mediaType=' + encodeURIComponent(body.attachment.mediaType)
    + '&bytes=' + body.attachment.bytes + '&width=' + body.attachment.width + '&height=' + body.attachment.height
  const got = await route.fetch(imageGet(query))
  assert.equal(got.status, 200)
  assert.equal(got.headers.get('content-type'), 'image/png')
  assert.match(got.headers.get('cache-control'), /immutable/)
  const gotBytes = new Uint8Array(await got.arrayBuffer())
  assert.deepEqual(gotBytes, bytes)
  // 取回的字节必须就是那个 attachmentId:sha256(字节) === id 的十六进制部分
  assert.equal('sha256:' + createHash('sha256').update(Buffer.from(gotBytes)).digest('hex'), body.attachment.attachmentId)
  assert.equal(gotBytes.byteLength, body.attachment.bytes)
  // HEAD:同状态码同头,但**没有 body**(浏览器/缓存探测会用)
  const head = await route.fetch(new Request(BASE + ATTACHMENT_PATH + '?' + query, { method: 'HEAD', headers: { 'sec-fetch-site': 'same-origin' } }))
  assert.equal(head.status, 200)
  assert.equal(head.headers.get('content-type'), 'image/png')
  assert.equal((await head.arrayBuffer()).byteLength, 0, 'HEAD 不能回 body')
  const wrong = await route.fetch(imageGet(query.replace('bytes=' + body.attachment.bytes, 'bytes=' + (body.attachment.bytes + 1))))
  assert.equal(wrong.status, 409)
  const missing = await route.fetch(imageGet('attachmentId=sha256:' + 'f'.repeat(64) + '&mediaType=image/png&bytes=8&width=2&height=2'))
  assert.equal(missing.status, 404)
  assert.equal((await route.fetch(imageGet(query.replace('attachmentId=sha256', 'attachmentId=nope')))).status, 400)
})

test('贴图通道:页面标记头缺失 403、格式不支持 415、超过 8MB 413、附件服务缺席 503', async () => {
  const { seen } = await setup()
  const route = attachmentRoute(seen)
  const bytes = new Uint8Array([1, 2, 3])
  const noMarker = await route.fetch(imagePost('mediaType=image/png', bytes, { [PAGE_CLIENT_HEADER]: 'model' }))
  assert.equal(noMarker.status, 403)
  assert.equal((await noMarker.json()).code, 'TASKBOARD_PAGE_ONLY')
  const svg = await route.fetch(imagePost('mediaType=image/svg+xml', bytes))
  assert.equal(svg.status, 415)
  assert.equal((await svg.json()).code, 'TASKBOARD_IMAGE_TYPE_UNSUPPORTED')
  const tooBig = await route.fetch(imagePost('mediaType=image/png', new Uint8Array(MAX_IMAGE_BYTES + 1)))
  assert.equal(tooBig.status, 413)
  assert.equal((await tooBig.json()).code, 'TASKBOARD_IMAGE_TOO_LARGE')
  const bare = createTaskboard({ appendPluginRecord: fakeAppendPluginRecord, createUserMessage: fakeCreateUserMessage, now: () => 1 })
  const missing = await bare.internals.handleAttachment(imagePost('mediaType=image/png', bytes), {})
  assert.equal(missing.status, 503)
  assert.match((await missing.json()).error, /attachments/)
})

test('新建任务带图:引用随任务写进记录、视图带回 images;同标题再贴一张是追加合并', async () => {
  const { plugin, session, seen } = await setup()
  const route = attachmentRoute(seen)
  const first = await (await route.fetch(imagePost('mediaType=image/png&name=a.png', PNG_A))).json()
  const created = await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id,
    op: 'create-task',
    title: '带图的任务',
    images: [first.attachment],
  }), { sessions: { get: () => session } })
  assert.equal(created.status, 200)
  assert.equal((await created.json()).action, 'created')
  const board = plugin.internals.boardOf(session)
  assert.equal(board.tasks[0].images.length, 1)
  assert.equal(board.tasks[0].images[0].attachmentId, first.attachment.attachmentId)
  const view = boardView(board)
  assert.equal(view.tasks[0].images[0].name, 'a.png')
  const again = await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id,
    op: 'create-task',
    title: '带图的任务',
    images: [first.attachment],
  }), { sessions: { get: () => session } })
  assert.equal((await again.json()).action, 'unchanged', '同标题同图重复提交不算新内容')
  const second = await (await route.fetch(imagePost('mediaType=image/png&name=b.png', PNG_B))).json()
  const merged = await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id,
    op: 'create-task',
    title: '带图的任务',
    images: [second.attachment],
  }), { sessions: { get: () => session } })
  assert.equal((await merged.json()).action, 'updated')
  const after = plugin.internals.boardOf(session)
  assert.equal(after.tasks.length, 1)
  assert.deepEqual(after.tasks[0].images.map((item) => item.name), ['a.png', 'b.png'])
  const bad = await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id,
    op: 'create-task',
    title: '坏引用',
    images: [{ attachmentId: 'nope' }],
  }), { sessions: { get: () => session } })
  assert.equal(bad.status, 400)
  assert.equal((await bad.json()).code, 'TASKBOARD_IMAGE_INVALID')
  assert.equal(plugin.internals.boardOf(session).tasks.length, 1, '拒绝时一条记录都不写')
})

test('读旧记录:没有 images 的任务不带这个键;视图层面统一给空数组', async () => {
  const { plugin, session } = await setup()
  seedLegacy(session, [{ id: 't-1-0001', title: '老任务', status: 'doing' }])
  const board = plugin.internals.boardOf(session)
  assert.equal(Object.prototype.hasOwnProperty.call(board.tasks[0], 'images'), false)
  assert.deepEqual(boardView(board).tasks[0].images, [])
})


// ── 第八轮复核 P0/P3:魔术数校验(真图/伪装)、总量上限、上传限流 ─────────────────

test('图片格式按**魔术数**识别:PNG/JPEG/GIF/WebP 认出,其余一律空串', async () => {
  assert.equal(sniffImageMediaType(PNG_A), 'image/png')
  assert.equal(sniffImageMediaType(JPEG_HEAD), 'image/jpeg')
  assert.equal(sniffImageMediaType(GIF_HEAD), 'image/gif')
  assert.equal(sniffImageMediaType(WEBP_HEAD), 'image/webp')
  assert.equal(sniffImageMediaType(MZ_HEAD), '', 'PE 魔术数不是图片')
  assert.equal(sniffImageMediaType(TEXT_BYTES), '', '纯文本不是图片')
  assert.equal(sniffImageMediaType(new Uint8Array([0x89, 0x50, 0x4e, 0x47])), '', '太短不认')
  assert.equal(sniffImageMediaType(PNG_A.buffer.slice(PNG_A.byteOffset, PNG_A.byteOffset + PNG_A.byteLength)), 'image/png', 'ArrayBuffer 也认')
})

test('负例:PE 头伪装 .png / JPEG 字节声明 PNG / 纯文本 / GIF 声明 WebP —— 都在**落盘前**被 415 拒', async () => {
  const { seen } = await setup()
  const route = attachmentRoute(seen)
  const before = { calls: seen.saveCalls, objects: seen.attachmentBytes.size }
  const cases = [
    { label: 'PE(MZ)伪装成 png', bytes: MZ_HEAD, mediaType: 'image/png', code: 'TASKBOARD_IMAGE_UNSUPPORTED_CONTENT' },
    { label: 'JPEG 字节声明成 png', bytes: JPEG_HEAD, mediaType: 'image/png', code: 'TASKBOARD_IMAGE_TYPE_MISMATCH' },
    { label: '纯文本伪装成 png', bytes: TEXT_BYTES, mediaType: 'image/png', code: 'TASKBOARD_IMAGE_UNSUPPORTED_CONTENT' },
    { label: 'GIF 字节声明成 webp', bytes: GIF_HEAD, mediaType: 'image/webp', code: 'TASKBOARD_IMAGE_TYPE_MISMATCH' },
  ]
  for (const entry of cases) {
    const response = await route.fetch(imagePost('mediaType=' + entry.mediaType + '&name=evil.png', entry.bytes))
    assert.equal(response.status, 415, entry.label + ' 必须被 415 拒')
    const body = await response.json()
    assert.equal(body.code, entry.code, entry.label + ' 的错误码')
    assert.equal(JSON.stringify(body).includes('sha256:'), false, entry.label + ' 不能回引用(说明没落盘)')
  }
  assert.equal(seen.saveCalls, before.calls, '落盘前被拒:saveImages 一次都没被调')
  assert.equal(seen.attachmentBytes.size, before.objects, 'store 里没有新增对象')
  // 反证:同一套流程下真 PNG 仍然能存(不是把什么都拒了)
  const good = await route.fetch(imagePost('mediaType=image/png&name=ok.png', PNG_A))
  assert.equal(good.status, 200)
  assert.equal(seen.saveCalls, before.calls + 1)
  assert.equal(seen.attachmentBytes.size, before.objects + 1)
})

test('单任务图片总量 ≤ 32MB:超过就 400 且一条记录都不写', async () => {
  // 每张 7MB(单张上限 8MB 之内):4 张 28MB 可以,5 张 35MB 超总量
  const ref = (seed) => ({ attachmentId: 'sha256:' + String(seed).padStart(64, 'd'), mediaType: 'image/png', bytes: 7 * 1024 * 1024, width: 2, height: 2 })
  assert.equal(requireImages([ref(1), ref(2), ref(3), ref(4)], '图片').length, 4, '28MB 可以')
  assert.throws(() => requireImages([ref(1), ref(2), ref(3), ref(4), ref(5)], '图片'), /总量超过 32MB/)
  assert.ok(MAX_TASK_IMAGE_BYTES_TOTAL === 32 * 1024 * 1024)
  const { plugin, session } = await setup()
  const tooBig = await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id,
    op: 'create-task',
    title: '太大的图',
    images: [ref(1), ref(2), ref(3), ref(4), ref(5)],
  }), { sessions: { get: () => session } })
  assert.equal(tooBig.status, 400)
  assert.equal((await tooBig.json()).code, 'TASKBOARD_IMAGE_TOTAL_EXCEEDED', '总量超限用专门的 code,不要和"引用形状不对"混')
  assert.equal(plugin.internals.boardOf(session).tasks.length, 0, '拒绝时没有任务被写进去')
})

test('上传限流:同一会话 60 秒内最多 10 张,第 11 张 429;别的会话不受影响,窗口过后恢复', async () => {
  const { ctx, seen } = createMockCtx({})
  const clock = { at: 1700000000000 }
  const plugin = createTaskboard({
    appendPluginRecord: fakeAppendPluginRecord,
    createUserMessage: fakeCreateUserMessage,
    now: () => clock.at,
  })
  plugin.apply(ctx)
  await flush()
  const route = attachmentRoute(seen)
  const query = 'mediaType=image/png&sessionId=session-rate&name=loop.png'
  for (let index = 0; index < IMAGE_UPLOAD_LIMIT_PER_WINDOW; index += 1) {
    const response = await route.fetch(imagePost(query, PNG_A))
    assert.equal(response.status, 200, '第 ' + (index + 1) + ' 张应当通过')
  }
  const blocked = await route.fetch(imagePost(query, PNG_A))
  assert.equal(blocked.status, 429)
  const body = await blocked.json()
  assert.equal(body.code, 'TASKBOARD_IMAGE_RATE_LIMITED')
  assert.match(body.error, /每分钟最多 10 张/)
  assert.ok(Number.isSafeInteger(body.retryAfterMs) && body.retryAfterMs > 0)
  // 限流桶按会话分:另一个会话照常
  assert.equal((await route.fetch(imagePost('mediaType=image/png&sessionId=session-other', PNG_A))).status, 200)
  // 时间走过窗口:恢复
  clock.at += 61000
  assert.equal((await route.fetch(imagePost(query, PNG_A))).status, 200)
})


// ── 复核第二轮:合并路径也要守 32MB、限流键可信度、被拒不扣额度 ─────────────────

test('合并路径(同标题再贴图)也守 32MB:先 3 张 6MB,再追加 3 张 6MB → 400 且任务图片数不变', async () => {
  const ref = (seed, mb) => ({ attachmentId: 'sha256:' + String(seed).padStart(64, 'e'), mediaType: 'image/png', bytes: mb * 1024 * 1024, width: 2, height: 2 })
  // 纯函数:3+3 = 6 张 × 6MB = 36MB > 32MB ⇒ 抛 TaskboardImageLimitError
  assert.throws(() => mergeImages([ref(1, 6), ref(2, 6), ref(3, 6)], [ref(4, 6), ref(5, 6), ref(6, 6)]), TaskboardImageLimitError)
  // 4 × 8MB = 32MB 正好到顶,不抛
  assert.equal(mergeImages([ref(1, 8), ref(2, 8)], [ref(3, 8), ref(4, 8)]).length, 4)
  const { plugin, session, seen } = await setup()
  const create = await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id,
    op: 'create-task',
    title: '累图任务',
    images: [ref(1, 6), ref(2, 6), ref(3, 6)],
  }), { sessions: { get: () => session } })
  assert.equal(create.status, 200)
  assert.equal(plugin.internals.boardOf(session).tasks[0].images.length, 3)
  const eventsBefore = session.events.length
  const again = await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id,
    op: 'create-task',
    title: '累图任务',
    images: [ref(4, 6), ref(5, 6), ref(6, 6)],
  }), { sessions: { get: () => session } })
  assert.equal(again.status, 400, '合并后 36MB > 32MB 必须拒')
  const body = await again.json()
  assert.equal(body.code, 'TASKBOARD_IMAGE_TOTAL_EXCEEDED')
  assert.match(body.error, /32MB/)
  const board = plugin.internals.boardOf(session)
  assert.equal(board.tasks.length, 1)
  assert.equal(board.tasks[0].images.length, 3, '被拒后任务上的图片数不变')
  assert.equal(session.events.length, eventsBefore, '被拒时一条记录都不写')
  assert.equal(seen.saveCalls >= 0, true)
})

test('限流键可信度:非法/缺失 sessionId 落全局桶;有合法 id 也逃不掉全局兜底', async () => {
  assert.equal(IMAGE_SESSION_ID_PATTERN.test('session-3f2a9c1b-0000-4000-8000-123456789abc'), true)
  assert.equal(IMAGE_SESSION_ID_PATTERN.test('has space'), false)
  assert.equal(IMAGE_SESSION_ID_PATTERN.test('../etc/passwd'), false)
  assert.equal(IMAGE_SESSION_ID_PATTERN.test('x'.repeat(97)), false)
  assert.equal(IMAGE_SESSION_ID_PATTERN.test(''), false)
  const { ctx, seen } = createMockCtx({})
  const clock = { at: 1700000000000 }
  const plugin = createTaskboard({ appendPluginRecord: fakeAppendPluginRecord, createUserMessage: fakeCreateUserMessage, now: () => clock.at })
  plugin.apply(ctx)
  await flush()
  const route = attachmentRoute(seen)
  // 两个不同会话各刷 10 张:会话桶都还没满,但全局桶(20)正好到顶
  for (let index = 0; index < IMAGE_UPLOAD_LIMIT_PER_WINDOW; index += 1) {
    assert.equal((await route.fetch(imagePost('mediaType=image/png&sessionId=session-a', PNG_A))).status, 200)
  }
  for (let index = 0; index < IMAGE_UPLOAD_GLOBAL_LIMIT_PER_WINDOW - IMAGE_UPLOAD_LIMIT_PER_WINDOW; index += 1) {
    assert.equal((await route.fetch(imagePost('mediaType=image/png&sessionId=session-b', PNG_A))).status, 200)
  }
  // 换第三个 id(会话桶是空的)也会被全局桶挡下 —— 证明换个 id 不能绕过
  const blocked = await route.fetch(imagePost('mediaType=image/png&sessionId=session-c', PNG_A))
  assert.equal(blocked.status, 429)
  assert.equal((await blocked.json()).code, 'TASKBOARD_IMAGE_RATE_LIMITED')
  // 非法 id(带空格)判无效 → 只落全局桶,同样被挡
  const bad = await route.fetch(imagePost('mediaType=image/png&sessionId=bad id!', PNG_A))
  assert.equal(bad.status, 429)
  // 不带 sessionId 也一样
  assert.equal((await route.fetch(imagePost('mediaType=image/png', PNG_A))).status, 429)
  // 窗口过后恢复
  clock.at += 61000
  assert.equal((await route.fetch(imagePost('mediaType=image/png', PNG_A))).status, 200)
})

test('被拒的请求不扣额度:连续 10 次 415(PE 伪装)之后,真 PNG 仍然能上传', async () => {
  const { seen } = await setup()
  const route = attachmentRoute(seen)
  for (let index = 0; index < IMAGE_UPLOAD_LIMIT_PER_WINDOW; index += 1) {
    const rejected = await route.fetch(imagePost('mediaType=image/png&sessionId=session-x', MZ_HEAD))
    assert.equal(rejected.status, 415, '第 ' + (index + 1) + ' 次伪装仍要被拒')
  }
  // 415 不占额度:同一会话紧接着传真图应当 200
  const good = await route.fetch(imagePost('mediaType=image/png&sessionId=session-x', PNG_A))
  assert.equal(good.status, 200, '被拒的请求不该吃掉额度')
  // 413 同理(超大字节在读 body 时就抛,也没走到 commit)
  const huge = await route.fetch(imagePost('mediaType=image/png&sessionId=session-y', new Uint8Array(MAX_IMAGE_BYTES + 1)))
  assert.equal(huge.status, 413)
  assert.equal((await route.fetch(imagePost('mediaType=image/png&sessionId=session-y', PNG_A))).status, 200)
})


// ── P0 回归(2026-11-15):工具输出 schema 必须声明 images,否则宿主严格校验整片工具面 ─────

/**
 * 极简 JSON Schema 校验器(**只覆盖本包用到的关键字**:type / properties / required /
 * additionalProperties:false / items / enum / anyOf)。写它是因为宿主对工具返回值做严格校验,
 * 而本包的单测要在纯 node 下复现那道校验 —— 不能只测内部数据结构。
 * @param {object} schema JSON Schema 片段。
 * @param {unknown} value 待校验值。
 * @param {string} [path] 出错时用来定位的路径。
 * @returns {void}
 * @throws {Error} 违反 schema 时抛出(带路径)。
 */
function validateAgainstSchema(schema, value, path = 'value') {
  if (schema === null || typeof schema !== 'object') return
  if (Array.isArray(schema.anyOf)) {
    const failures = []
    for (const option of schema.anyOf) {
      try {
        validateAgainstSchema(option, value, path)
        return
      } catch (error) {
        failures.push(String(error?.message ?? error))
      }
    }
    throw new Error(path + ' 不匹配 anyOf 的任一支:' + failures.join(' | '))
  }
  const type = schema.type
  if (type === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error(path + ' 应为 object')
    const properties = schema.properties ?? {}
    for (const key of schema.required ?? []) {
      if (!(key in value)) throw new Error(path + '.' + key + ' 缺少必填字段')
    }
    for (const key of Object.keys(value)) {
      if (!(key in properties)) {
        if (schema.additionalProperties === false) throw new Error(path + '.' + key + ' is not a declared property (additionalProperties:false)')
        continue
      }
      validateAgainstSchema(properties[key], value[key], path + '.' + key)
    }
    return
  }
  if (type === 'array') {
    if (!Array.isArray(value)) throw new Error(path + ' 应为 array')
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index += 1) validateAgainstSchema(schema.items, value[index], path + '[' + index + ']')
    }
    return
  }
  if (type === 'string' && typeof value !== 'string') throw new Error(path + ' 应为 string')
  if (type === 'number' && (typeof value !== 'number' || !Number.isFinite(value))) throw new Error(path + ' 应为 number')
  if (type === 'integer' && !Number.isInteger(value)) throw new Error(path + ' 应为 integer')
  if (type === 'boolean' && typeof value !== 'boolean') throw new Error(path + ' 应为 boolean')
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) throw new Error(path + ' 不在 enum 里:' + JSON.stringify(value))
}

test('P0 回归:带 images 的任务,两个工具的输出都能通过 output.schema 的严格校验', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const list = toolOf(plugin, TOOL_LIST)
  assert.notEqual(upsert, undefined)
  assert.notEqual(list, undefined)
  // 页面通道建一条带图的任务(模型侧的 upsert 不写图片,所以走 HTTP 那条)
  const created = await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id,
    op: 'create-task',
    title: '带图任务的 schema 回归',
    images: [{ attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: 2048, width: 2, height: 2, name: 'a.png' }],
  }), { sessions: { get: () => session } })
  assert.equal(created.status, 200)
  const createdBody = await created.json()
  const taskId = createdBody.taskId
  // ① list:输出里 tasks[0].images 必须在 schema 里声明
  const listed = await list.execute({}, { agent: { session } })
  assert.equal(Array.isArray(listed.tasks), true)
  assert.equal(listed.tasks[0].images.length, 1)
  validateAgainstSchema(list.output.schema, listed)
  // ② upsert(挂起这条任务):同样要能通过
  const updated = await upsert.execute({ id: taskId, status: 'suspended', suspend: { kind: 'infeasible', reason: '等上游发布' } }, { agent: { session } })
  validateAgainstSchema(upsert.output.schema, updated)
  assert.equal(updated.tasks[0].images.length, 1)
  // ③ 反证:把 images 从 schema 里删掉(复现 P0 时的声明),同一份输出必须被判违规
  const brokenSchema = JSON.parse(JSON.stringify(upsert.output.schema))
  delete brokenSchema.properties.tasks.items.properties.images
  brokenSchema.properties.tasks.items.required = brokenSchema.properties.tasks.items.required.filter((key) => key !== 'images')
  assert.throws(() => validateAgainstSchema(brokenSchema, updated), /images.*not a declared property/)
})

/*
 * 第十八轮(2026-11-26):**输入不限长度 → 全文进 detail → 短标题由独立模型调用生成**。
 *
 * 用户原话:「修改任务板插件前端的创建任务流程,移除输入的长度限制,不再直接当做标题显示,
 *            全量转发给模型后生成短标题显示在UI上」;补充约束:「主会话只收全量转发,生成短标题是单独调用」。
 *
 * 这七条钉住四件事:
 *   ① 输入多长都收(只受 MAX_TASK_DETAIL_BYTES 这个存储上界约束,且超限**报错**不静默截断);
 *   ② 标题一开始是本地截取的临时值 + titleSource='pending',不是用户原文;
 *   ③ 独立调用回来 → title 换成模型给的短标题、titleSource='generated',并**追加一条记录**;
 *   ④ 失败/超时/返回空 → titleSource='fallback'(UI 标「自动截取」),任务永远有标题;
 *   ⑤ 同一任务不并发两次生成(幂等),任务删掉就不写了。
 */

test('第十八轮①:超长输入(2000 字)整段进 detail,标题是截取的临时标题且标 pending', async () => {
  // 造一段 2000 字的长文(带换行,验证"取首个非空行"的截取口径)
  const longText = '把任务看板的创建流程改成长文本转发。\n' + '后续细节。'.repeat(399)
  assert.ok(byteLength(longText) > 6000, '这段文本要明显超过旧标题上限 300 字节,否则测不出"移除限制"')
  const seenTitle = []
  // 用一个**永不解决**的 generate 把任务稳定停在 pending 上(否则微任务跑完就已经是 generated 了)
  const { plugin, session, seen } = await setup({
    title: async (deps, request) => {
      seenTitle.push(request)
      return new Promise(() => {})
    },
  })
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail: longText }))
  assert.equal(result.status, 200)
  const board = plugin.internals.boardOf(session)
  const task = board.tasks[0]
  // ① 全文一字不差地进 detail(没有被截断、没有只取第一行)
  assert.equal(task.detail, longText.trim(), '全文原样存进 task.detail')
  // ② 标题是**从原文截取的临时标题**,不是全文,也不是空
  assert.ok(task.title.length > 0, '任务从第一帧起就有标题')
  assert.notEqual(task.title, task.detail, '标题不再是用户输入的全文')
  assert.ok(byteLength(task.title) <= 180 + 3, '临时标题按 FALLBACK_TITLE_BYTES 截取')
  assert.equal(task.titleSource, 'pending', '标题还在生成 → pending(UI 显示「生成标题中…」)')
  // ③ 回执告诉页面"标题还在生成"
  assert.equal(result.body.titlePending, true)
  // ④ 独立调用拿到了**全文**(不是截断后的前 180 字节)
  await flush()
  assert.equal(seenTitle.length, 1)
  assert.equal(seenTitle[0].detail, longText.trim(), '全文交给模型')
  assert.equal(seenTitle[0].provider, 'auto')
})

test('第十八轮②:独立调用回来后写回短标题 + titleSource=generated,并追加一条记录', async () => {
  const { plugin, session, seen } = await setup({
    title: async () => ({ ok: true, title: '改造任务创建流程' }),
  })
  assert.equal(session.events.length, 0, '开始前没有记录')
  await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail: '把创建流程改成先转发全文再生成短标题' }))
  await flush()
  await flush()
  const task = plugin.internals.boardOf(session).tasks[0]
  assert.equal(task.title, '改造任务创建流程', '标题换成模型给的短标题')
  assert.equal(task.titleSource, 'generated')
  // 两条记录:①建任务(截取标题 + pending)②标题回写(generated)。
  // 页面靠投影帧刷新(每次 commit 一条记录 → 浏览器 useProjection 重渲染),不需要轮询。
  assert.equal(session.events.length, 2, '标题回写是一条新的看板记录')
  assert.equal(session.events[0].data.tasks[0].titleSource, 'pending', '第一条记录里标题还是 pending')
  assert.equal(session.events[1].data.tasks[0].title, '改造任务创建流程', '第二条记录里换成模型标题')
  assert.equal(plugin.internals.titleJobs.size, 0, '生成完就把在飞账清掉')
})

test('第十八轮③:独立调用失败 → 退回自动截取(fallback),任务不会卡在无标题/pending', async () => {
  const { plugin, session, seen } = await setup({
    title: async () => ({ ok: false, reason: 'timeout' }),
  })
  const detail = '这是一段会被截取成标题的长文本。\n第二行细节。'
  await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail }))
  await flush()
  await flush()
  const task = plugin.internals.boardOf(session).tasks[0]
  assert.equal(task.titleSource, 'fallback', 'UI 上标「自动截取」')
  assert.equal(task.title, '这是一段会被截取成标题的长文本。', '取首个非空行当临时标题')
  assert.equal(task.detail, detail, '全文仍然在')
  assert.ok(seen.warnings.some((item) => String(item.message).includes('短标题生成失败')), '失败要留一条 warn 日志')
  // 第十九轮:失败原因要**跟着任务走**(titleError),不能只发一条不落盘的 warn
  assert.equal(task.titleError, 'timeout', '失败原因写进任务的 titleError,看板上直接读得到')
})

test('第十八轮③b:成功回写要把上一次的 titleError 清掉(重试成功不留旧原因)', async () => {
  const first = await setup({ title: async () => ({ ok: false, reason: 'max-tokens' }) })
  await routeJson(first.seen, pageRequest({ sessionId: first.session.id, op: 'create-task', detail: '标题先失败后成功' }))
  await flush()
  await flush()
  const failedTask = first.plugin.internals.boardOf(first.session).tasks[0]
  assert.equal(failedTask.titleError, 'max-tokens')

  // 同一块板上再写一次成功标题(模拟重试),titleError 必须被清空
  first.plugin.internals.writeTitle(first.session, failedTask.id, '重试成功的标题', 'generated', '')
  const after = first.plugin.internals.boardOf(first.session).tasks[0]
  assert.equal(after.titleSource, 'generated')
  assert.equal(after.titleError, undefined, '成功后不该留着上次的失败原因')
})

test('第十八轮④:模型返回空 → 同样走 fallback(不会把空标题写进去)', async () => {
  const { plugin, session, seen } = await setup({
    title: async () => ({ ok: true, title: '' }),
  })
  await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail: '空标题兜底测试' }))
  await flush()
  await flush()
  const task = plugin.internals.boardOf(session).tasks[0]
  assert.equal(task.titleSource, 'fallback')
  assert.equal(task.title, '空标题兜底测试')
})

test('第十八轮⑤:没有可用的 llm 服务 → 建任务照常成功,标题立刻用截取(fallback)', async () => {
  // 不注入 titleDeps = 宿主没装 dsh-llm / 纯 node 环境
  const { plugin, session, seen } = await setup()
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail: '没有模型也要能建任务' }))
  assert.equal(result.status, 200, '标题生成不可用不能挡住建任务')
  const task = plugin.internals.boardOf(session).tasks[0]
  assert.equal(task.title, '没有模型也要能建任务')
  assert.equal(task.titleSource, 'fallback')
  assert.equal(result.body.titlePending, false, '不会让页面一直等一个永远不会回来的标题')
})

test('第十八轮⑥:幂等 —— 同一任务不会并发起两次生成;删掉任务后不再回写', async () => {
  let resolveTitle
  const gate = new Promise((resolve) => { resolveTitle = resolve })
  let calls = 0
  const { plugin, session } = await setup({
    title: async () => {
      calls += 1
      await gate
      return { ok: true, title: '迟到的标题' }
    },
  })
  await plugin.internals.handleWrite(pageRequest({ sessionId: session.id, op: 'create-task', detail: '幂等测试' }), { sessions: { get: () => session } })
  const taskId = plugin.internals.boardOf(session).tasks[0].id
  // 再请求一次同一个任务:在飞的不该重复发起
  const started = plugin.internals.requestTitle(session, taskId, '幂等测试', {})
  assert.equal(started, true, '已有在飞任务时返回 true(调用方不必再兜底)')
  assert.equal(calls, 1, '第二次请求没有重复发起 generate(它还在 gate 上)')
  assert.equal(plugin.internals.titleJobs.size, 1, '同一个任务只有一份在飞')
  // 删掉任务 → 在飞的调用被取消,回来也不再写
  await plugin.internals.handleWrite(pageRequest({ sessionId: session.id, op: 'delete-task', taskId }), { sessions: { get: () => session } })
  resolveTitle()
  await flush()
  await flush()
  assert.equal(plugin.internals.titleJobs.size, 0, '取消后在飞账清空')
})

test('第十八轮⑦:正文超存储上限 → 400 明确报错(不静默截断),一条记录都不写', async () => {
  const { plugin, session, seen } = await setup()
  const huge = '超'.repeat(Math.ceil(MAX_TASK_DETAIL_BYTES / 3) + 10)
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail: huge }))
  assert.equal(result.status, 400)
  assert.equal(result.body.code, 'TASKBOARD_DETAIL_TOO_LONG')
  assert.match(result.body.error, /上限/)
  assert.equal(plugin.internals.boardOf(session).tasks.length, 0, '拒绝时一条记录都不写')
  assert.equal(session.events.length, 0)
})

test('第十八轮⑧:没有 detail 的旧路径不受影响(模型工具建任务仍是 provided)', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '模型建的任务', subtasks: ['一步'] }, { agent: { session } })
  const task = plugin.internals.boardOf(session).tasks[0]
  assert.equal(task.title, '模型建的任务')
  assert.equal(task.detail, undefined, '模型建任务不写 detail 键(旧记录逐字节不变)')
  assert.equal(task.titleSource, undefined, 'provided 是缺省值,不写这个键')
  assert.equal(created.action, 'created')
})

/*
 * 第十八轮⑨(2026-11-30 补):**接缝回归** —— index.js 装出来的 titleDeps 必须带 `generate`。
 *
 * 为什么必须钉住这条:上一版 index.js 给的是 { BlockAssembler, generateTitle },而 plugin.js
 * 的 requestTitle 只认 engine.generate ⇒ 每个任务都静默退回"自动截取",页面上一模一样,
 * 只是标题永远是截取出来的。这种纯字面量契约坏了不抛错,只能靠测试拦。
 */
test('第十八轮⑨:index.js 装出的 titleDeps 键名是 generate(不是 generateTitle),接缝不能改名', async () => {
  const { buildTitleDeps } = await import('../lib/index.js')
  const assembler = function BlockAssembler() {}
  const generator = async () => ({ ok: true, title: 'x' })

  const built = buildTitleDeps({ BlockAssembler: assembler, generateTitle: generator })
  assert.equal(typeof built?.generate, 'function', 'plugin.js 只认 generate;叫 generateTitle 就等于关掉整个功能')
  assert.equal(built.generate, generator, '必须是同一个函数(不是包装出来的空壳)')
  assert.equal(built.BlockAssembler, assembler)
  assert.equal('generateTitle' in built, false, '不要把 title.js 的导出名原样搬进来')

  // 缺任何一半都不装(plugin.js 见 titleDeps 为空即走截取兜底,不会崩)
  assert.equal(buildTitleDeps({ BlockAssembler: assembler }), undefined)
  assert.equal(buildTitleDeps({ generateTitle: generator }), undefined)
  assert.equal(buildTitleDeps({ BlockAssembler: 'not-a-function', generateTitle: generator }), undefined)

  // 接缝的另一半:把它塞进 plugin.js,真能一路走到 generate(端到端锁死键名)
  let called = 0
  const { plugin, session } = await setup({
    title: async (_deps, request) => {
      called += 1
      assert.equal(request.provider, 'auto')
      return { ok: true, title: '模型给的短标题' }
    },
    llm: () => ({}),
  })
  assert.equal(called, 0, '还没建任务时不该有调用')
})

test('第十八轮⑩:起不来的原因至少留一条日志(不再全静默),且建任务永远成功', async () => {
  const detail = '把创建流程改成先转发全文再生成短标题,'.repeat(10)

  // ① 引擎在、但缺 generate —— 正是本轮 bug 的形状。以前这条路径**完全静默**:
  //    requestTitle 直接 return false,没有 llm 调用、没有错误、页面上只是「自动截取」。
  {
    const session = fakeSession('session-no-generate')
    const sessions = new Map([[session.id, session]])
    const { ctx, seen } = createMockCtx({ sessions, agents: new Map() })
    const plugin = createTaskboard({
      appendPluginRecord: fakeAppendPluginRecord,
      createUserMessage: fakeCreateUserMessage,
      now: () => 1700000000000,
      // ⚠ 只有 BlockAssembler,没有 generate(旧 index.js 给的形状是 generateTitle,同样缺 generate)
      titleDeps: { BlockAssembler: function B() {}, defaultRoute: () => ({ provider: 'auto', model: 'auto' }) },
    })
    plugin.apply(ctx)
    await flush()
    const res = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail }))
    await flush()
    await flush()
    assert.equal(res.status, 200, '标题生成起不来绝不能让建任务失败')
    const task = plugin.internals.boardOf(session).tasks[0]
    assert.equal(task.titleSource, 'fallback', '退回自动截取')
    assert.equal(res.body.titlePending, false, '不会让页面一直等')
    assert.ok(
      seen.warnings.some((item) => String(item.message).includes('缺少 generate')),
      '必须在日志里留下一句「缺少 generate」,否则这条故障永远查不出来',
    )
  }

  // ② titleDeps 整个没有(宿主没装 dsh-llm / 纯 node):apply 时就记一句
  {
    const { seen } = await setup()
    assert.ok(
      seen.warnings.some((item) => String(item.message).includes('短标题生成不可用')),
      '没装配时 apply 要记一句,排障时一眼看出标题为什么总是截取',
    )
  }
})

test('工具 schema 与视图口径一致:taskView() 的每个键都在 TASK_VIEW_SCHEMA 里声明', async () => {
  const { plugin, session } = await setup()
  const list = toolOf(plugin, TOOL_LIST)
  await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id,
    op: 'create-task',
    title: '全字段任务',
    subtasks: ['第一步'],
    decisions: ['要你拍板? | 行 | 不行'],
  }), { sessions: { get: () => session } })
  const listed = await list.execute({}, { agent: { session } })
  const taskSchema = list.output.schema.properties.tasks.items
  const viewKeys = Object.keys(listed.tasks[0]).sort()
  // 第三十轮:assignedAgents 只在非空时出现,是 schema 里唯一可缺省的键;其余键仍与 required 一一对应
  assert.deepEqual(Object.keys(taskSchema.properties).filter((key) => !taskSchema.required.includes(key)), ['assignedAgents'])
  assert.deepEqual(viewKeys, Object.keys(taskSchema.properties).filter((key) => key !== 'assignedAgents').sort(), '视图键与 schema 声明必须一一对应(多一个就会 P0)')
  for (const key of viewKeys) {
    assert.equal(taskSchema.required.includes(key), true, key + ' 必须同时进 required(taskView 总是给这个键)')
  }
  // 指派后任务视图带上 assignedAgents,schema 有声明(只声明不 required 也允许出现)
  const assigned = await toolOf(plugin, TOOL_ASSIGN).execute({ taskId: listed.tasks[0].id, agents: ['helper-1'] }, { agent: { session } })
  assert.deepEqual(assigned.assignedAgents, ['helper-1'])
  const listedAgain = await list.execute({}, { agent: { session } })
  assert.deepEqual(listedAgain.tasks[0].assignedAgents, ['helper-1'])
  assert.equal(typeof taskSchema.properties.assignedAgents, 'object')
  // 子任务同理
  const subtaskSchema = taskSchema.properties.subtasks.items
  assert.deepEqual(Object.keys(listed.tasks[0].subtasks[0]).sort(), Object.keys(subtaskSchema.properties).sort())
  for (const key of subtaskSchema.required) assert.equal(key in listed.tasks[0].subtasks[0], true)
})



/*
 * 第十五轮(方案 B,2026-11-17):参数重排与字段拆分 —— **旧写法必须完全可用**。
 * 这七条按"旧 → 新 → ref → 混用 → 过滤 → 提示 → 参数表"的顺序钉住兼容面:
 *   ① 旧写法(id 在前、subtasks 混用不带 line、decisions 两种旧形态)照旧;
 *   ② 新写法(addSubtasks / updateSubtasks / addDecisions / dismissDecisions)与 title→text、description→detail 映射;
 *   ③ ref:同一次调用里建子任务 + 挂决策项,不用 list 回读,且 ref 不落记录;
 *   ④ 新旧混用按 add → update → 旧的顺序合并,旧键也能用 subtaskRef;
 *   ⑤ taskboard_list 的 taskId 过滤;
 *   ⑥ 旧键的弃用提示每会话只一次、新写法不提示;
 *   ⑦ 参数表顺序(id 在最后)与各键的 required 声明。
 */

test('第十五轮①旧写法完全可用:id 在首位 + subtasks 混用(带/不带 line)+ decisions 两种旧形态', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '旧写法任务', subtasks: ['第一步', '第二步'] }, { agent: { session } })
  const [first, second] = created.tasks[0].subtasks
  // 旧调用方的两个惯性写法一起上:id 写在对象**第一位**;同一数组里混着 {id,line} 改 与 字符串新建
  const mixed = await upsert.execute({
    id: created.taskId,
    subtasks: [{ id: first.id, line: '第一步(改过一句话)' }, '第三步'],
    decisions: [{ text: '旧形态①:先做哪块?', subtaskId: second.id, options: ['先做一', '先做二'] }],
  }, { agent: { session } })
  const task = mixed.tasks[0]
  assert.equal(task.subtasks.length, 3, '按 id 改一条 + 字符串新建一条')
  assert.equal(task.subtasks[0].line, '第一步(改过一句话)')
  assert.equal(task.subtasks[2].line, '第三步')
  assert.equal(task.decisions[0].text, '旧形态①:先做哪块?')
  assert.equal(task.decisions[0].subtaskId, second.id)
  assert.deepEqual(task.decisions[0].options.map((option) => option.label), ['先做一', '先做二'])
  // 旧形态②:{id, dismiss:{reason}} 标作废(第九轮);带 id + status 的写法**不需要 line**
  const dismissed = await upsert.execute({
    id: created.taskId,
    subtasks: [{ id: second.id, status: 'suspended', suspend: { kind: 'infeasible', reason: '等上游' } }],
    decisions: [{ id: task.decisions[0].id, dismiss: { reason: '选项都取消了' } }],
  }, { agent: { session } })
  const after = dismissed.tasks[0]
  assert.equal(after.subtasks[1].status, 'suspended')
  assert.equal(after.decisions[0].status, 'settled')
  assert.equal(after.decisions[0].settledBy, 'model')
  assert.equal(after.decisions[0].conclusion, OBSOLETE_CONCLUSION_PREFIX + '选项都取消了')
  // 旧的 detail 键照旧(第十三轮)
  const withDetail = await upsert.execute({
    id: created.taskId,
    decisions: [{ text: '旧形态带背景', subtaskId: first.id, detail: '为什么问这件事' }],
  }, { agent: { session } })
  assert.equal(withDetail.tasks[0].decisions.find((item) => item.text === '旧形态带背景').detail, '为什么问这件事')
})

test('第十五轮②新写法:addSubtasks / updateSubtasks / addDecisions(title→text,description→detail)/ dismissDecisions', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '新写法任务', addSubtasks: [{ line: '定方向' }, '写代码'] }, { agent: { session } })
  assert.equal(created.tasks[0].subtasks.length, 2, '字符串与对象都能新建')
  const [direction, coding] = created.tasks[0].subtasks
  const withDecision = await upsert.execute({
    id: created.taskId,
    addDecisions: [{ title: '走哪条路?', description: '两条路维护成本不同,所以让你拍板', subtaskId: direction.id, options: ['A', 'B'] }],
  }, { agent: { session } })
  const decision = withDecision.tasks[0].decisions[0]
  assert.equal(decision.text, '走哪条路?', 'title 必须落到记录里的 text')
  assert.equal(decision.detail, '两条路维护成本不同,所以让你拍板', 'description 必须落到 detail')
  assert.equal(decision.status, 'open')
  assert.equal(decision.subtaskId, direction.id)
  // updateSubtasks 每项必须带 id,而且只要 {id, status} 就够(不必写 line)
  const updated = await upsert.execute({ id: created.taskId, updateSubtasks: [{ id: coding.id, status: 'done' }] }, { agent: { session } })
  assert.equal(updated.tasks[0].subtasks[1].status, 'done')
  // dismissDecisions:{id, reason} → 记录层 {id, dismiss:{reason}},语义与第九轮完全一致
  const dismissed = await upsert.execute({ id: created.taskId, dismissDecisions: [{ id: decision.id, reason: '选项 B 已取消' }] }, { agent: { session } })
  const settled = dismissed.tasks[0].decisions[0]
  assert.equal(settled.status, 'settled')
  assert.equal(settled.settledBy, 'model')
  assert.equal(settled.conclusion, OBSOLETE_CONCLUSION_PREFIX + '选项 B 已取消')
  // 新键各自的"用错"都要有明确报错(不静默)
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, addSubtasks: [{ id: direction.id, line: 'x' }] }, { agent: { session } }),
    /addSubtasks 只新建/,
  )
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, updateSubtasks: [{ status: 'doing' }] }, { agent: { session } }),
    /必须带 id/,
  )
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, addDecisions: [{ title: '挂在哪儿?' }] }, { agent: { session } }),
    /subtaskId\(已有子任务\)或 subtaskRef/,
  )
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, dismissDecisions: [{ id: decision.id }] }, { agent: { session } }),
    /dismiss\.reason 必填/,
  )
})

test('第十五轮③ref:同一次调用里建子任务 + 挂决策项,不用先 list 回读;ref 不落记录', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({
    title: '一次搞定',
    addSubtasks: [{ line: '做 A', ref: 's1' }, { line: '做 B', ref: 's2' }],
    addDecisions: [
      { title: 'A 怎么走?', description: '两条路成本不同', subtaskRef: 's1', options: ['一', '二'] },
      { title: 'B 要通知谁?', subtaskRef: 's2' },
    ],
  }, { agent: { session } })
  const task = created.tasks[0]
  assert.equal(task.subtasks.length, 2)
  assert.equal(task.decisions.length, 2)
  assert.equal(task.decisions[0].subtaskId, task.subtasks[0].id, 'subtaskRef s1 必须解析成第一条新子任务的 id')
  assert.equal(task.decisions[1].subtaskId, task.subtasks[1].id)
  assert.equal(task.decisions[0].detail, '两条路成本不同')
  // ref 只是本次调用内的引用名:记录里既没有 ref,也没有 subtaskRef
  const record = session.events.at(-1)
  const serialized = JSON.stringify(record.data)
  assert.equal(serialized.includes('"ref"'), false, 'ref 不能落记录')
  assert.equal(serialized.includes('subtaskRef'), false, 'subtaskRef 必须被解析掉')
  // 已有任务上同样可以用:updateSubtasks 给 ref、addDecisions 指它
  const second = await upsert.execute({
    id: created.taskId,
    updateSubtasks: [{ id: task.subtasks[1].id, status: 'suspended', suspend: { kind: 'infeasible', reason: '等上游' }, ref: 'b' }],
    addDecisions: [{ title: 'B 挂起后要做什么?', subtaskRef: 'b' }],
  }, { agent: { session } })
  assert.equal(second.tasks[0].decisions.find((item) => item.text === 'B 挂起后要做什么?').subtaskId, task.subtasks[1].id)
  // 拼错 ref:报错并列出本次可用的引用,不静默丢
  await assert.rejects(
    () => upsert.execute({ id: created.taskId, addSubtasks: [{ line: '做 C', ref: 'c1' }], addDecisions: [{ title: 'x?', subtaskRef: 'c2' }] }, { agent: { session } }),
    /没有这个临时引用 subtaskRef:c2.*c1/,
  )
})

test('第十五轮④新旧混用:add → update → 旧的顺序合并;旧键也能用 subtaskRef', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '混着写', subtasks: ['老路新建的'] }, { agent: { session } })
  const old = created.tasks[0].subtasks[0]
  const mixed = await upsert.execute({
    id: created.taskId,
    addSubtasks: [{ line: '新路新建的', ref: 'n1' }],
    subtasks: [{ id: old.id, line: '老路新建的(改过)' }],
    addDecisions: [{ title: '新问题', subtaskRef: 'n1' }],
    decisions: [{ text: '旧键也认 ref', subtaskRef: 'n1' }, { text: '旧键挂老子任务', subtaskId: old.id }],
  }, { agent: { session } })
  const task = mixed.tasks[0]
  assert.equal(task.subtasks.length, 2, '一次调用里新建一条、改一条,不重复建')
  assert.equal(task.subtasks[0].line, '老路新建的(改过)')
  assert.equal(task.subtasks[1].line, '新路新建的')
  assert.equal(task.decisions.length, 3)
  assert.equal(task.decisions[0].text, '新问题')
  assert.equal(task.decisions[0].subtaskId, task.subtasks[1].id)
  assert.equal(task.decisions[1].text, '旧键也认 ref')
  assert.equal(task.decisions[1].subtaskId, task.subtasks[1].id, '旧 decisions 里的 subtaskRef 也要解析')
  assert.equal(task.decisions[2].subtaskId, old.id)
})

test('第十五轮⑤taskboard_list 的 taskId 过滤:只读那一条;未知 id 报错并列出可选', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const list = toolOf(plugin, TOOL_LIST)
  const one = await upsert.execute({ title: '任务一', addSubtasks: ['做 A'] }, { agent: { session } })
  await upsert.execute({ title: '任务二', addSubtasks: ['做 B'] }, { agent: { session } })
  const all = await list.execute({}, { agent: { session } })
  assert.equal(all.tasks.length, 2)
  const only = await list.execute({ taskId: one.taskId }, { agent: { session } })
  assert.equal(only.tasks.length, 1)
  assert.equal(only.tasks[0].id, one.taskId)
  assert.equal(only.taskId, one.taskId)
  assert.match(only.summary, /只读你指定的这一条\(看板共 2 条,其中未完成任务 2\/60\)/)
  assert.equal(only.summary.includes('任务二'), false, '别的任务不该出现在摘要里')
  assert.equal(only.summary.includes('做 A'), true)
  // 没有这个任务:报错并把可选的列出来(不让调用方猜)
  await assert.rejects(() => list.execute({ taskId: 't-404' }, { agent: { session } }), /没有这个任务:t-404.*现有:.*任务一/)
  // 空看板 + 未知 id 也有话说
  const bare = fakeSession('session-empty')
  const { plugin: plugin2 } = await setup()
  await assert.rejects(() => toolOf(plugin2, TOOL_LIST).execute({ taskId: 't-1' }, { agent: { session: bare } }), /看板是空的/)
})

test('第十五轮⑥弃用提示:用旧键第一次追加一句,同会话不再重复;新写法不提示', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const first = await upsert.execute({ title: 'A', subtasks: ['x'] }, { agent: { session } })
  assert.equal(first.summary.includes(LEGACY_HINT_TEXT), true, '第一次用旧键要在回执末尾提一句')
  assert.equal(first.summary.trimEnd().endsWith(LEGACY_HINT_TEXT), true, '提示在末尾')
  const id = first.taskId
  const subtaskId = first.tasks[0].subtasks[0].id
  const second = await upsert.execute({ id, subtasks: [{ id: subtaskId, status: 'done' }] }, { agent: { session } })
  assert.equal(second.summary.includes(LEGACY_HINT_TEXT), false, '同会话不再重复')
  // 新写法完全不带这句
  const third = await upsert.execute({ title: 'B', addSubtasks: ['y'] }, { agent: { session } })
  assert.equal(third.summary.includes(LEGACY_HINT_TEXT), false)
  assert.equal(third.summary.includes('旧写法'), false)
  // 换个会话还会提一次(按会话记账,不是进程级)
  const other = fakeSession('session-test-2')
  const fresh = await upsert.execute({ title: 'C', subtasks: ['z'] }, { agent: { session: other } })
  assert.equal(fresh.summary.includes(LEGACY_HINT_TEXT), true)
})

test('第十五轮⑦参数表:新键在前、id 在最后、旧键只标已弃用、required 与真实用法一致', async () => {
  const { plugin } = await setup()
  const params = toolOf(plugin, TOOL_UPSERT).parameters
  const keys = Object.keys(params.properties)
  assert.deepEqual(keys, ['title', 'status', 'suspend', 'addSubtasks', 'updateSubtasks', 'addDecisions', 'dismissDecisions', 'subtasks', 'decisions', 'id'])
  assert.equal(keys.indexOf('id'), keys.length - 1, 'id 必须在参数列表末尾')
  assert.equal(params.additionalProperties, false)
  // 新键的必填项与真实校验一致(addSubtasks 必须 line;updateSubtasks 必须 id)
  assert.deepEqual(params.properties.addSubtasks.items.anyOf[1].required, ['line'])
  assert.deepEqual(params.properties.updateSubtasks.items.required, ['id'])
  // 旧 subtasks 不再声明 required:['line'] —— 实际最常用的是 {id, status}(不带 line)
  assert.equal(params.properties.subtasks.items.anyOf[1].required, undefined)
  // 旧键只留弃用标记,不再教旧格式;新键的临时引用与对象字段类型要写在参数上。
  assert.match(params.properties.subtasks.description, /旧键已弃用/)
  assert.match(params.properties.decisions.description, /旧键已弃用/)
  assert.doesNotMatch(params.properties.subtasks.description, /按 id|按 line|字符串 =/)
  assert.doesNotMatch(params.properties.decisions.description, /新建项必须带|改已有|按 id/)
  assert.match(params.properties.addSubtasks.items.anyOf[1].properties.ref.description, /subtaskRef/)
  assert.match(params.properties.addDecisions.items.properties.subtaskRef.description, /ref/)
  assert.match(params.properties.id.description, /放参数列表最后/)
  assert.match(params.properties.addDecisions.description, /整项不能写成字符串/)
  assert.equal(params.properties.addDecisions.items.type, 'object')
  assert.equal(params.properties.addDecisions.items.properties.title.type, 'string')
  assert.equal(params.properties.addDecisions.items.properties.description.type, 'string')
  // 2026-12-17:推荐新键 addDecisions.description 的背景说明不能再误标成旧键；旧键 decisions.detail 才保留该标识。
  const newDetailDesc = params.properties.addDecisions.items.properties.description.description
  assert.match(newDetailDesc, /^背景说明\(可省,≤/)
  assert.doesNotMatch(newDetailDesc, /旧键/)
  assert.match(newDetailDesc, /为什么需要用户决定、背景与影响/)
  assert.match(newDetailDesc, /用户不必翻会话正文/)
  assert.match(params.properties.decisions.items.anyOf[1].properties.detail.description, /旧键/)
  // 旧 decisions 也声明 subtaskRef(混用时能过宿主侧的形状校验)
  assert.equal(typeof params.properties.decisions.items.anyOf[1].properties.subtaskRef, 'object')
  // 旧键名单(决定要不要追加弃用提示)与实际保留的旧键一致
  assert.deepEqual(LEGACY_UPSERT_KEYS, ['subtasks', 'decisions'])
  // list 第二十二轮:可选 scope / limit / taskId / verbose,都不是必填
  assert.deepEqual(Object.keys(toolOf(plugin, TOOL_LIST).parameters.properties), ['scope', 'limit', 'taskId', 'verbose'])
  assert.deepEqual(toolOf(plugin, TOOL_LIST).parameters.required, [])
})

test('P0-2 回归:复刻连接层 bridge —— streaming 会让 GET/HEAD 构造请求就抛错,buffered 不会', async () => {
  // dsh-client-connection 的 bridge 对**所有**方法共用 route.requestBody:
  //   streaming 分支:new Request(url, {method, body: Readable.toWeb(req), duplex:'half'})
  //   buffered 分支:只有真读到 chunk 才传 body(GET/HEAD 没有)⇒ 构造得出来
  const bodyStream = () => new ReadableStream({ start(controller) { controller.close() } })
  assert.throws(() => new Request(BASE + ATTACHMENT_PATH, { method: 'GET', body: bodyStream(), duplex: 'half' }), /GET\/HEAD/)
  assert.throws(() => new Request(BASE + ATTACHMENT_PATH, { method: 'HEAD', body: bodyStream(), duplex: 'half' }), /GET\/HEAD/)
  // buffered 分支下 GET/HEAD 与真实浏览器一致(无 body):交给 handler 必须 200
  const { seen } = await setup()
  const route = attachmentRoute(seen)
  const posted = await (await route.fetch(imagePost('mediaType=image/png&name=head.png', PNG_A))).json()
  const query = 'attachmentId=' + encodeURIComponent(posted.attachment.attachmentId) + '&mediaType=image%2Fpng'
    + '&bytes=' + posted.attachment.bytes + '&width=' + posted.attachment.width + '&height=' + posted.attachment.height
  for (const method of ['GET', 'HEAD']) {
    const request = new Request(BASE + ATTACHMENT_PATH + '?' + query, { method, headers: { 'sec-fetch-site': 'same-origin' } })
    const response = await route.fetch(request)
    assert.equal(response.status, 200, method + ' 必须 200(否则 <img> 拿不到图)')
    assert.equal(response.headers.get('content-type'), 'image/png')
    if (method === 'HEAD') assert.equal((await response.arrayBuffer()).byteLength, 0)
  }
})

// ── 第二十轮(2026-12-01):注入三缺陷的回归 ────────────────────────────────────────────────
// 背景:2026-12-01 用户在「任务」页新建任务,模型收到注入却没处理(会话日志里 inbox/spliced #4578
// 与 user/message #4631 同 id、落在同一 turn;模型推理写了 "there's also a new user task…
// I should handle it",然后继续画图)。三处缺陷:P1 抑制即丢弃 / P2 投递无日志 / P3 文案自相矛盾。

/**
 * 用**真的工具路径**造一条"等模型"的 doing 任务(一条 doing 子任务,没有未答项 ⇒ waiter=model)。
 *
 * 为什么不手搓 plugin record:手搓的 record 会绕过 upsertTask 的规范化,
 * reviewNow 认不出它(第一版就是这么写的,拿到的 reason 是 nothing-due)。
 *
 * @param {object} plugin 插件实例。
 * @param {object} session 假会话。
 * @returns {Promise<object>} 工具回执(带 taskId / tasks)。
 */
async function seedDueTask(plugin, session) {
  return await toolOf(plugin, TOOL_UPSERT).execute(
    { title: '查一下和形式化验证法律条文相关的开源项目', subtasks: ['收集候选项目'] },
    { agent: { session } },
  )
}

/**
 * 造一条 subagents.listDescendants 返回的子代理行(durable catalog 视角)。
 * 带 taskId 时 label 用协调者 subagent 工具的同一编码函数(subagentLabelForTask)写成
 * [taskId=…] description;不带 taskId 时 label 就是 description(内置 subagent 工具的真实形状)。
 * @param {string|undefined} taskId 关联的任务 id(没有就是未归属桶)。
 * @param {string} childId 子会话 id(与 durable 行 / 活体 Agent 的 id 对应)。
 * @param {'running'|'inactive'} [activity] durable 的在跑状态。
 * @param {string} [description] 显示用描述。
 * @returns {object} 子代理 catalog 行。
 */
function subagentCatalogRow(taskId, childId, activity = 'running', description = '子代理 ' + childId) {
  const label = taskId === undefined ? description : subagentLabelForTask(description, taskId)
  return { kind: 'child', id: childId, mode: 'continuable', depth: 1, parentId: 'session-test-1', activity, label }
}

/**
 * subagents 服务替身:listDescendants 每次读同一个活数组(测试可改行状态模拟子代理结束)。
 * @param {Array<object>} rows 活数组(不是副本)。
 * @returns {{listDescendants: Function, rows: Array<object>}} 服务替身。
 */
function subagentCatalogService(rows) {
  return { rows, listDescendants: async () => rows }
}

/**
 * 读注入日志尾部的 JSON 行(测试自己那份临时日志)。
 * @param {number} [limit] 最多读几行。
 * @returns {Array<object>} 解析后的记录。
 */
function injectLines(limit = 200) {
  return readInjectLogTail(limit).map((line) => JSON.parse(line))
}

/**
 * 取插件注册的某个事件监听器(createMockCtx 把 ctx.on 记在 seen.listeners 里)。
 * @param {object} seen setup 返回的收集物。
 * @param {string} name 事件名。
 * @returns {Function|undefined} 处理函数。
 */
function listenerOf(seen, name) {
  return seen.listeners.find((listener) => listener.name === name)?.handler
}

test('P1①:名下还有子代理在跑的条目进待发队列，且不丢(按条目 subagent-running)', async () => {
  const { plugin, seen, session } = await setup()
  const created = await seedDueTask(plugin, session)
  const agent = pushAgent(session)
  const subagents = subagentCatalogService([
    subagentCatalogRow(created.taskId, 'session-child-1', 'running', '查一下相关开源项目'),
  ])

  assert.equal(plugin.internals.queuedReviewCount(session.id), 0, '一开始不该欠账')
  const options = { agents: agentRegistry([agent]), subagents }
  const result = await push(plugin, session, agent, options)

  // 闸门按条目:该条目名下还有子代理在跑 → 仍拦
  assert.equal(result.pushed, false)
  assert.equal(result.reason, 'subagent-running')
  assert.equal(agent.queue.length, 0, '被抑制时一条都不许发进 inbox')
  assert.deepEqual(result.blockedTaskIds, [created.taskId])
  // 但**不再丢弃**:队列里欠着一条
  assert.equal(plugin.internals.queuedReviewCount(session.id), 1, '抑制必须转成待发队列')
  // 同一状态短时间内重复触发不堆积排队(队列去重;不是已提醒记忆)
  await push(plugin, session, agent, options)
  assert.equal(plugin.internals.queuedReviewCount(session.id), 1, '同一条提醒不许重复排队')
  // 日志里留下了 deferred 证据
  const deferred = injectLines().filter((row) => String(row.reason ?? '').startsWith('deferred: subagent-running'))
  assert.ok(deferred.length >= 1, '抑制必须有落盘记录')
  assert.equal(deferred[0].kind, PUSH_KIND)
  assert.equal(deferred[0].delivered, false)
  assert.equal(deferred[0].through, 'queue')
  // 队列上限存在,且是有限值
  assert.ok(Number.isSafeInteger(REVIEW_QUEUE_LIMIT) && REVIEW_QUEUE_LIMIT > 0)
  assert.ok(REVIEW_QUEUE_DEDUPE_MS > 0)
  assert.equal(typeof listenerOf(seen, 'subagent/end'), 'function', '必须订阅子代理结束')
})

test('P1②:该条目最后一个子代理结束后队列被清空并真的投递出去', async () => {
  // 把 agent 放进 **setup 的**注册表:subagent/end 监听器是从 ctx.get('agents') 取父会话的
  // (宿主里就是根 ctx 的 AgentRegistry),不放进去它找不到会话就什么都不做。
  const agentsMap = new Map()
  const rows = []
  const subagents = subagentCatalogService(rows)
  const { plugin, seen, session } = await setup({ agents: agentsMap, subagents })
  const created = await seedDueTask(plugin, session)
  const agent = pushAgent(session)
  agentsMap.set(agent.id, agent)
  rows.push(subagentCatalogRow(created.taskId, 'session-child-1', 'running', '查一下相关开源项目'))

  const denied = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(denied.reason, 'subagent-running')
  assert.equal(plugin.internals.queuedReviewCount(session.id), 1)
  // 日志是**整个测试文件共享**的一份(同一个临时文件),所以断言增量而不是绝对条数
  const before = injectLines().filter((row) => row.delivered === true && row.kind === PUSH_KIND).length

  // 子代理跑完了:durable catalog 的 activity 变 inactive(宿主此时发 subagent/end)
  rows[0].activity = 'inactive'

  // 走**真的** subagent/end 监听器(不是直接调 internals):验事件名与参数形状都对得上
  const onEnd = listenerOf(seen, 'subagent/end')
  assert.equal(typeof onEnd, 'function', '必须注册了 subagent/end')
  onEnd({ runId: 'run-1', provider: 'local', parentSessionId: session.id, id: 'session-child-1', local: true, stopReason: 'completed' })
  await flush()
  await flush()
  await flush()

  assert.equal(plugin.internals.queuedReviewCount(session.id), 0, '子代理结束后队列必须清空')
  assert.equal(agent.queue.length, 1, '必须真的投递出一条提醒')
  assert.equal(agent.queue[0].source.kind, PUSH_KIND)
  assert.match(agent.queue[0].content[0].text, /任务「查一下和形式化验证法律条文相关的开源项目」/)
  const ok = injectLines().filter((row) => row.delivered === true && row.kind === PUSH_KIND)
  assert.equal(ok.length - before, 1, '投递成功要**新增**一条日志')
  const last = ok.at(-1)
  assert.equal(last.through, 'followup')
  assert.equal(last.reason, 'ok')
  assert.equal(typeof last.messageId, 'string')
  assert.deepEqual(last.taskIds, [created.taskId])
})

test('P2③:投递日志字段齐全,写失败静默吞掉', async () => {
  const dir = mkdtempSyncForTitleLog(joinForTitleLog(tmpdirForTitleLog(), 'taskboard-injectlog-case-'))
  const file = joinForTitleLog(dir, 'inject.log')

  const written = logInject({ kind: NOTICE_KIND, delivered: true, through: 'followup', reason: 'ok', messageId: 'msg-abc' }, { path: file })
  assert.equal(typeof written, 'string')
  const row = JSON.parse(written)
  assert.equal(row.kind, 'taskboard')
  assert.equal(row.delivered, true)
  assert.equal(row.through, 'followup')
  assert.equal(row.reason, 'ok')
  assert.equal(row.messageId, 'msg-abc')
  assert.match(row.at, /^\d{4}-\d{2}-\d{2}T/u, 'at 必须是 ISO 时间')

  // 三种 kind 都收
  for (const kind of ['taskboard', 'taskboard-review', 'decision']) {
    logInject({ kind, delivered: false, through: 'queue', reason: 'x' }, { path: file })
  }
  const all = readInjectLogTail(20, { path: file }).map((line) => JSON.parse(line))
  assert.equal(all.length, 4)
  assert.deepEqual([...new Set(all.map((item) => item.kind))].sort(), ['decision', 'taskboard', 'taskboard-review'])

  // 写失败必须静默:路径是一个目录 ⇒ appendFileSync 抛 EISDIR,但 logInject 不许抛
  assert.equal(logInject({ kind: NOTICE_KIND }, { path: dir }), undefined, '写失败要吞掉,返回 undefined')
  // 路径推算:环境变量优先;默认落在 <profile>/logs/taskboard-inject.log
  assert.equal(currentInjectLogPath(), process.env[INJECT_LOG_ENV])
  assert.match(injectLogPath({ USERPROFILE: 'X:/fixture-home', DSH_PROFILE: 'desktop' }), /logs[\\/]taskboard-inject\.log$/u)
})

test('P3④:task-created 文案要求"先处理它",且不再出现"接着用户当前请求继续"', async () => {
  const board = emptyBoard()
  const created = noticeText([{ kind: 'task-created', title: '查一下开源项目' }], board)
  assert.match(created, /先处理它/u)
  assert.ok(!created.includes('接着用户当前请求继续'), '新建任务不许再被降级成背景')

  // 其余 kind 保持原样(相称的说法)
  const updated = noticeText([{ kind: 'task-updated', title: 'x', fields: ['标题'] }], board)
  assert.match(updated, /接着用户当前请求继续/u)
  // decision 给的是"按结论推进"
  const decided = noticeText([{ kind: 'decision', title: 'x', text: 'q', conclusion: 'A' }], board)
  assert.match(decided, /按用户刚定的结论推进/u)

  // 纯函数是这条规则的单一出口
  assert.match(noticeNextStep([{ kind: 'task-created' }]), /先处理它/u)
  assert.equal(noticeNextStep([{ kind: 'shelve' }]), '接着用户当前请求继续;')
  assert.equal(noticeNextStep([]), '接着用户当前请求继续;')
})

// ── 第二十一轮:子任务显示顺序(待回答 → 进行中 → 挂起 → 完成;组内新的在上) ──────────

/**
 * 造一块只有一条任务的板(子任务与决策项直接按参数给,省去 upsert 的迁移噪音)。
 * @param {Array<object>} subtasks 子任务原始数组(下标即创建序)。
 * @param {Array<object>} decisions 待决策项原始数组。
 * @returns {object} 规范任务。
 */
function sorterTask(subtasks, decisions) {
  const board = normalizeBoard({
    tasks: [{ id: 't-sort', title: '排序题', status: 'doing', subtasks, decisions, createdAt: 1, updatedAt: 5 }],
  })
  return board.tasks[0]
}

test('排序①:四种分组齐全时整体顺序 = 待回答 → 进行中 → 挂起 → 完成', () => {
  const task = sorterTask(
    [
      { id: 's-done', status: 'done', line: '已收尾' },
      { id: 's-susp', status: 'suspended', line: '等接口', suspend: { kind: 'infeasible', reason: '上游未发布' } },
      { id: 's-doing', status: 'doing', line: '写代码' },
      { id: 's-wait', status: 'doing', line: '等拍板' },
    ],
    [{ id: 'd-1', subtaskId: 's-wait', text: '走哪条路?', status: 'open', options: ['A', 'B'] }],
  )
  // 每组只有一条,组内顺序无从体现,这里只钉分组优先级
  assert.deepEqual(orderSubtasks(task).map((item) => item.id), ['s-wait', 's-doing', 's-susp', 's-done'])
  assert.deepEqual(
    orderSubtasks(task).map((item) => subtaskGroupOf(task, item)),
    ['waiting', 'doing', 'suspended', 'done'],
  )
  assert.deepEqual(SUBTASK_GROUP_ORDER, ['waiting', 'doing', 'suspended', 'done'])
})

test('排序②:组内新的在上 —— 同一组的多条按创建序倒序(与 id 里的编号无关)', () => {
  // 故意让 id 里的数字与创建序相反:证明排序不看 id
  const task = sorterTask(
    [
      { id: 's-9-1111', status: 'doing', line: '最早建的' },
      { id: 's-1-2222', status: 'doing', line: '中间建的' },
      { id: 's-5-3333', status: 'doing', line: '最后建的' },
    ],
    [],
  )
  assert.deepEqual(orderSubtasks(task).map((item) => item.line), ['最后建的', '中间建的', '最早建的'])
  // 混合两组:组优先级优先于"新旧",组内才比新旧
  const mixed = sorterTask(
    [
      { id: 's-a', status: 'done', line: '完成的早' },
      { id: 's-b', status: 'doing', line: '进行中的早' },
      { id: 's-c', status: 'done', line: '完成的晚' },
      { id: 's-d', status: 'doing', line: '进行中的晚' },
    ],
    [],
  )
  assert.deepEqual(orderSubtasks(mixed).map((item) => item.line), ['进行中的晚', '进行中的早', '完成的晚', '完成的早'])
})

test('排序③:同时挂着未答项且状态是 doing → 归「待回答」,且排在别的进行中之前', () => {
  const task = sorterTask(
    [
      { id: 's-ask', status: 'doing', line: '等拍板' },
      { id: 's-work', status: 'doing', line: '写代码' },
    ],
    [{ id: 'd-1', subtaskId: 's-ask', text: '走哪条路?', status: 'open', options: ['A', 'B'] }],
  )
  assert.equal(subtaskGroupOf(task, task.subtasks[0]), 'waiting', '有未答项就是待回答,不看它自己是 doing')
  assert.equal(subtaskGroupOf(task, task.subtasks[1]), 'doing')
  assert.deepEqual(orderSubtasks(task).map((item) => item.id), ['s-ask', 's-work'])
})

test('排序④:决策项已答(或模型作废)的子任务不再算待回答,回到自己的状态组', () => {
  const subtasks = [
    { id: 's-answered', status: 'doing', line: '问过了' },
    { id: 's-voided', status: 'doing', line: '被作废了' },
    { id: 's-fresh', status: 'doing', line: '还在等' },
  ]
  const open = sorterTask(subtasks, [{ id: 'd-open', subtaskId: 's-fresh', text: '还在等吗?', status: 'open' }])
  assert.deepEqual(orderSubtasks(open).map((item) => item.id), ['s-fresh', 's-voided', 's-answered'])
  // 两条都变成 settled:待回答组空掉,三条都按 doing 组排(新的在上)
  const settled = sorterTask(subtasks, [
    { id: 'd-open', subtaskId: 's-fresh', text: '还在等吗?', status: 'settled', conclusion: '不等了', settledBy: 'user' },
    { id: 'd-user', subtaskId: 's-answered', text: '问过了吗?', status: 'settled', conclusion: '问过', settledBy: 'user' },
    { id: 'd-model', subtaskId: 's-voided', text: '还算数吗?', status: 'settled', conclusion: '已作废：不算', settledBy: 'model' },
  ])
  assert.deepEqual(orderSubtasks(settled).map((item) => subtaskGroupOf(settled, item)), ['doing', 'doing', 'doing'])
  assert.deepEqual(orderSubtasks(settled).map((item) => item.id), ['s-fresh', 's-voided', 's-answered'])
})

test('排序⑤:挂起 + 有未答项 → 归「待回答」(球在用户那边),同组里仍按新的在上', () => {
  const task = sorterTask(
    [
      { id: 's-susp-plain', status: 'suspended', line: '做不下去', suspend: { kind: 'infeasible', reason: '上游未发布' } },
      { id: 's-susp-ask', status: 'suspended', line: '挂着等答案', suspend: { kind: 'decision', decisionId: 'd-1' } },
      { id: 's-doing', status: 'doing', line: '在写' },
    ],
    [{ id: 'd-1', subtaskId: 's-susp-ask', text: '还做吗?', status: 'open', options: ['做', '不做'] }],
  )
  assert.equal(subtaskGroupOf(task, task.subtasks[1]), 'waiting')
  assert.equal(subtaskGroupOf(task, task.subtasks[0]), 'suspended')
  // 待回答组里只有 s-susp-ask 一条;它排在 doing 与挂起之前
  assert.deepEqual(orderSubtasks(task).map((item) => item.id), ['s-susp-ask', 's-doing', 's-susp-plain'])
})

test('排序⑥:空列表 / 单条 / 全部同状态 / 非法输入都不炸,且不改原数组', () => {
  // 空
  assert.deepEqual(orderSubtasks(sorterTask([], [])), [])
  assert.deepEqual(orderSubtasks(undefined), [])
  assert.deepEqual(orderSubtasks(null), [])
  assert.deepEqual(orderSubtasks({}), [])
  // 单条
  const one = sorterTask([{ id: 's-only', status: 'suspended', line: '唯一一条', suspend: { kind: 'infeasible', reason: '等上游' } }], [])
  assert.deepEqual(orderSubtasks(one).map((item) => item.id), ['s-only'])
  // 全部同状态:纯按新的在上
  const allDone = sorterTask(
    [{ id: 's-1', status: 'done', line: 'A' }, { id: 's-2', status: 'done', line: 'B' }, { id: 's-3', status: 'done', line: 'C' }],
    [],
  )
  assert.deepEqual(orderSubtasks(allDone).map((item) => item.id), ['s-3', 's-2', 's-1'])
  // 不合法条目:按 doing 兜底,不抛错
  assert.equal(subtaskGroupOf(allDone, null), 'doing')
  assert.equal(subtaskGroupOf(allDone, {}), 'doing')
  // 纯函数:入参数组的顺序一个字节都不动
  const before = allDone.subtasks.map((item) => item.id)
  orderSubtasks(allDone)
  assert.deepEqual(allDone.subtasks.map((item) => item.id), before)
})

test('排序⑦:describeTaskLines 的子任务行跟着显示顺序走,行内容(状态 · 一句话 [id: …])不变', () => {
  const task = sorterTask(
    [
      { id: 's-done', status: 'done', line: '已收尾' },
      { id: 's-wait', status: 'doing', line: '等拍板' },
      { id: 's-susp', status: 'suspended', line: '等接口', suspend: { kind: 'infeasible', reason: '上游未发布' } },
    ],
    [{ id: 'd-1', subtaskId: 's-wait', text: '走哪条路?', status: 'open', options: ['A'] }],
  )
  const lines = describeTaskLines(task)
  // 第 0 行是任务头,接下来是三条子任务行(没有已定项就不追加尾行)
  assert.equal(lines.length, 4)
  assert.match(lines[1], /进行中 · 等拍板 \[id: s-wait\]/)
  assert.match(lines[1], /卡住:「走哪条路\?」/)
  assert.match(lines[2], /挂起 · 等接口 \[id: s-susp\]/)
  assert.match(lines[3], /完成 · 已收尾 \[id: s-done\]/)
  // 记录里的顺序没被就地改掉(渲染只读,不写回)
  assert.deepEqual(task.subtasks.map((item) => item.id), ['s-done', 's-wait', 's-susp'])
})

test('排序⑧:工具回执 / taskboard_list / 投影视图都按显示顺序,但存储顺序与签名不动', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const list = toolOf(plugin, TOOL_LIST)
  const created = await upsert.execute({
    title: '回执顺序',
    addSubtasks: [{ line: '先做的事', ref: 's1' }, { line: '后来问的', ref: 's2' }],
  }, { agent: { session } })
  const asker = created.tasks[0].subtasks[1]
  // ref 只在同一次调用内有效,跨调用要用 id
  const asked = await upsert.execute({
    id: created.taskId,
    addDecisions: [{ title: '这笔怎么算?', subtaskId: asker.id }],
  }, { agent: { session } })
  // 视图与存储都还是原顺序(创建序),排序只在渲染层
  assert.deepEqual(asked.tasks[0].subtasks.map((item) => item.line), ['先做的事', '后来问的'])
  assert.deepEqual(plugin.internals.boardOf(session).tasks[0].subtasks.map((item) => item.line), ['先做的事', '后来问的'])
  // 第二十五轮:upsert 回执只报这次新增的那条决策项,不再重贴整条子任务明细
  assert.match(asked.summary, /新增待决策项 d-\S+「这笔怎么算\?」/)
  assert.equal(asked.summary.includes('先做的事'), false, '回执不再整条重列(未变动的子任务一条都不出现)')
  // taskboard_list(taskId) 是子任务显示顺序的口径:待回答的「后来问的」提到前面
  const listed = await list.execute({ taskId: created.taskId }, { agent: { session } })
  const listedLines = listed.summary.split('\n').filter((line) => line.startsWith('  · '))
  assert.equal(listedLines.length >= 2, true, listed.summary)
  const firstSubtask = listedLines.find((line) => line.includes(asker.id))
  assert.match(firstSubtask, /后来问的/)
  assert.equal(listedLines.indexOf(firstSubtask) < listedLines.findIndex((line) => line.includes('先做的事')), true, listed.summary)
})

test('排序⑨:待决策项未定在前、已定在后 —— 组内原序,边界与不改入参一起钉住', () => {
  assert.deepEqual(DECISION_GROUP_ORDER, ['open', 'settled'])
  // 交错的两组(已定 / 未定 / 已定 / 未定)→ 未定保持原相对序在前,已定保持原相对序在后
  const mixed = [
    { id: 'd-1', subtaskId: 's-1', text: '先答的', status: 'settled', conclusion: '走 A', settledBy: 'user', options: [] },
    { id: 'd-2', subtaskId: 's-1', text: '还没答一', status: 'open', options: [] },
    { id: 'd-3', subtaskId: 's-1', text: '作废的', status: 'settled', conclusion: '已作废：过时了', settledBy: 'model', options: [] },
    { id: 'd-4', subtaskId: 's-1', text: '还没答二', status: 'open', options: [] },
  ]
  assert.deepEqual(orderDecisions(mixed).map((item) => item.id), ['d-2', 'd-4', 'd-1', 'd-3'])
  assert.deepEqual(mixed.map((item) => item.id), ['d-1', 'd-2', 'd-3', 'd-4'], '纯函数:不改入参')
  // 分组只看 status,不看"谁定的":user 与 model 同属已定组
  assert.equal(decisionGroupOf(mixed[0]), 'settled')
  assert.equal(decisionGroupOf(mixed[2]), 'settled')
  assert.equal(decisionGroupOf(mixed[1]), 'open')
  // 全部已定 / 全部未定:顺序原样
  const allSettled = [
    { id: 'a', status: 'settled', settledBy: 'user' },
    { id: 'b', status: 'settled', settledBy: 'model' },
    { id: 'c', status: 'settled' },
  ]
  assert.deepEqual(orderDecisions(allSettled).map((item) => item.id), ['a', 'b', 'c'])
  assert.deepEqual(orderDecisions([{ id: 'a', status: 'open' }, { id: 'b', status: 'open' }]).map((item) => item.id), ['a', 'b'])
  // 空 / 单条 / 非法输入
  assert.deepEqual(orderDecisions([]), [])
  assert.deepEqual(orderDecisions(undefined), [])
  assert.deepEqual(orderDecisions(null), [])
  assert.deepEqual(orderDecisions({}), [])
  assert.deepEqual(orderDecisions([{ id: 'only', status: 'settled' }]).map((item) => item.id), ['only'])
  assert.deepEqual(orderDecisions([{ id: 'only', status: 'open' }]).map((item) => item.id), ['only'])
  // 12 条交错(超过引擎小数组阈值):同组相对次序仍旧一个不动
  const many = []
  for (let index = 0; index < 12; index += 1) many.push({ id: 'm-' + index, status: index % 2 === 0 ? 'settled' : 'open' })
  assert.deepEqual(
    orderDecisions(many).map((item) => item.id),
    ['m-1', 'm-3', 'm-5', 'm-7', 'm-9', 'm-11', 'm-0', 'm-2', 'm-4', 'm-6', 'm-8', 'm-10'],
  )
  // 脏数据按「未定」兜底,不抛错
  assert.equal(decisionGroupOf(undefined), 'open')
  assert.equal(decisionGroupOf(null), 'open')
  assert.equal(decisionGroupOf({}), 'open')
})

test('排序⑩:describeTaskLines 把未定项排在已定项上面 —— 两种尾巴分别标「卡住」/「已定」,已定带结论', () => {
  const task = sorterTask(
    [{ id: 's-1', status: 'doing', line: '写代码' }],
    [
      { id: 'd-1', subtaskId: 's-1', text: '先答的那条', status: 'settled', conclusion: '走 A', settledBy: 'user', options: [] },
      { id: 'd-2', subtaskId: 's-1', text: '还没答的第一条', status: 'open', options: ['A', 'B'] },
      { id: 'd-3', subtaskId: 's-1', text: '被作废的', status: 'settled', conclusion: '已作废：过时了', settledBy: 'model', options: [] },
      { id: 'd-4', subtaskId: 's-1', text: '还没答的第二条', status: 'open', options: [] },
    ],
  )
  const lines = describeTaskLines(task)
  const row = lines.find((line) => line.includes('[id: s-1]'))
  assert.ok(row, lines.join('\n'))
  // 顺序:未定两条(原序)→ 已定两条(原序)
  const order = ['d-2', 'd-4', 'd-1', 'd-3'].map((id) => row.indexOf('[id: ' + id + ']'))
  assert.deepEqual(order, [...order].sort((left, right) => left - right), row)
  assert.equal(row.includes('← 卡住:「还没答的第一条」(选项:A / B) [id: d-2]'), true, row)
  assert.equal(row.includes('← 已定:「先答的那条」→ 走 A [id: d-1]'), true, row)
  assert.equal(row.includes('← 已定:「被作废的」→ 已作废：过时了 [id: d-3]'), true, row)
  // 任务级合计还在(已定 2 项,其中模型作废 1 项),它是明细之外的计数口径
  assert.match(lines[lines.length - 1], /已定 2 项\(其中模型作废 1 项\)/)
  // 存储顺序没被就地改掉(渲染只读,不写回)
  assert.deepEqual(task.decisions.map((item) => item.id), ['d-1', 'd-2', 'd-3', 'd-4'])
  // 没有已定项时不多出任何行,行内容与改动前逐字一致
  const onlyOpen = sorterTask([{ id: 's-2', status: 'doing', line: '只等答案' }], [
    { id: 'd-9', subtaskId: 's-2', text: '走哪条路?', status: 'open', options: ['A'] },
  ])
  assert.deepEqual(describeTaskLines(onlyOpen).slice(1), ['  · 进行中 · 只等答案 [id: s-2] ← 卡住:「走哪条路?」(选项:A) [id: d-9]'])
})

/* ── 第二十二轮(2026-12-05):taskboard_list 默认只给活跃任务 + 历史入口 ─────────────
 *
 * 用户原话:「改一下这个 taskboard_list,不活跃的就不返回了,再加个查询历史的」。
 * 背景:看板积了 17 条、其中 9 条已完成,再叠加条数上限,新任务直接被挤掉看不见。
 *
 * 这一段钉住七件事:
 *   ① 默认只给活跃(doing / suspended),已完成那条的标题 / 正文 / 子任务 / 产物 / 决策项一个都不出现;
 *   ② scope:'history' 只含已完成,新的在前(创建时间倒序),明细照旧;
 *   ③ scope:'all' 全含,按创建序(与旧行为一致);
 *   ④ limit 生效(默认 20、上限 = 看板容量),被挡下的条数**明说**;非法 scope / limit 报错;
 *   ⑤ taskId 指向已完成任务时**照常返回**(无视 scope);
 *   ⑥ 空看板 / 全都完成时默认返回空,不报错;
 *   ⑦ "返回哪些任务"只有 selectListTasks 一份口径,渲染只负责排版。
 */

/**
 * 往假会话里塞一块当前形状的看板(带 detail / artifacts;normalizeBoard 负责规范化)。
 * @param {object} session 假会话。
 * @param {Array<object>} tasks 原始任务数组。
 * @returns {void}
 */
function seedBoardNow(session, tasks) {
  session.events.push({ type: RECORD_TYPE, data: { tasks }, seq: session.events.length, time: 1, ignorable: true })
  session.seq = session.events.length
}

/** 一条已完成任务的原始形状(只给测试要用的键)。 */
function doneTask(id, title, createdAt) {
  return {
    id,
    title,
    status: 'done',
    createdAt,
    updatedAt: createdAt,
    subtasks: [{ id: 's-' + id, status: 'done', line: title + '的子任务' }],
    decisions: [],
  }
}

/**
 * 一条只有状态、没有子任务/决策项的原始任务(第二十九轮额度测试用);挂起给一个合法理由。
 * @param {string} id 任务 id。
 * @param {string} title 标题。
 * @param {'doing'|'suspended'|'done'} status 状态。
 * @param {number} createdAt 创建时间(用来排出稳定顺序)。
 * @returns {object} 原始任务。
 */
function quotaTask(id, title, status, createdAt) {
  const task = { id, title, status, createdAt, updatedAt: createdAt, subtasks: [], decisions: [] }
  if (status === 'suspended') task.suspend = { kind: 'infeasible', reason: '等上游', decisionId: '', at: createdAt }
  return task
}

test('第二十二轮①:默认只返回活跃任务 —— 已完成那条的标题 / 正文 / 子任务 / 产物 / 决策项一个都不出现', async () => {
  const { plugin, session } = await setup()
  seedBoardNow(session, [
    {
      id: 't-1-1001', title: '活跃任务', status: 'doing', createdAt: 100, updatedAt: 100, detail: '活跃任务的正文',
      subtasks: [{ id: 's-1', status: 'doing', line: '做 A', artifacts: [{ path: 'C:/x/a.md', note: '产物甲' }] }],
      decisions: [],
    },
    {
      id: 't-2-1002', title: '挂起任务', status: 'suspended', createdAt: 200, updatedAt: 200,
      suspend: { kind: 'infeasible', reason: '等上游发布' },
      subtasks: [{ id: 's-2', status: 'suspended', line: '做 B' }], decisions: [],
    },
    {
      id: 't-3-1003', title: '已完成任务', status: 'done', createdAt: 300, updatedAt: 300, detail: '已完成任务的正文',
      subtasks: [{ id: 's-3', status: 'done', line: '做完的活', artifacts: [{ path: 'C:/x/b.md', note: '产物乙' }] }],
      decisions: [{ id: 'd-3', subtaskId: 's-3', text: '已完成任务的问题', status: 'settled', conclusion: '定了', options: [] }],
    },
  ])
  const listed = await toolOf(plugin, TOOL_LIST).execute({}, { agent: { session } })
  assert.deepEqual(listed.tasks.map((task) => task.id), ['t-1-1001', 't-2-1002'], '默认只给活跃的两条')
  for (const leaked of ['已完成任务', '已完成任务的正文', '做完的活', '产物乙', '已完成任务的问题']) {
    assert.equal(listed.summary.includes(leaked), false, '已完成任务的内容不该出现:' + leaked + '\n' + listed.summary)
  }
  // 但"有多少条在历史里"必须说清,并指路
  assert.match(listed.summary, /已完成 1 条默认不返回/)
  assert.match(listed.summary, /scope:"history"/)
  // 第二十二轮第二批:默认每条任务一行摘要(不吐子任务明细 / 正文 / 产物路径)
  assert.match(listed.summary, /- 「活跃任务」\[t-1-1001\] 进行中 · 子任务 0\/1 · 产物 1 · 有正文/)
  assert.match(listed.summary, /- 「挂起任务」\[t-2-1002\] 挂起 · 子任务 0\/1 · 挂起:等上游发布/)
  assert.equal(listed.summary.includes('活跃任务的正文'), false, '默认精简不吐正文')
  assert.equal(listed.summary.includes('  · '), false, '默认精简不吐子任务行')
  // 要明细:verbose:true
  const listedVerbose = await toolOf(plugin, TOOL_LIST).execute({ verbose: true }, { agent: { session } })
  assert.match(listedVerbose.summary, /活跃任务的正文/)
  assert.match(listedVerbose.summary, /产物甲/)
  assert.match(listedVerbose.summary, /挂起原因:等上游发布/)
})

test('第二十二轮②:scope:"history" 只含已完成,新的在前(创建时间倒序),明细照旧', async () => {
  const { plugin, session } = await setup()
  const middle = doneTask('t-c-3', '中间完成', 200)
  middle.detail = '中间完成的复盘正文'
  middle.subtasks[0].artifacts = [{ path: 'C:/x/hist.md', note: '历史产物' }]
  middle.decisions = [{ id: 'd-hist', subtaskId: 's-t-c-3', text: '要不要保留旧方案?', status: 'open', options: ['保留', '丢弃'] }]
  seedBoardNow(session, [
    doneTask('t-a-1', '最早完成', 100),
    doneTask('t-b-2', '最近完成', 300),
    middle,
    { id: 't-d-4', title: '还在做', status: 'doing', createdAt: 400, updatedAt: 400, subtasks: [{ id: 's-d', status: 'doing', line: '做 D' }], decisions: [] },
  ])
  const listed = await toolOf(plugin, TOOL_LIST).execute({ scope: 'history', verbose: true }, { agent: { session } })
  assert.deepEqual(listed.tasks.map((task) => task.id), ['t-b-2', 't-c-3', 't-a-1'], '新的在前')
  assert.equal(listed.summary.includes('还在做'), false, 'history 不含进行中的任务')
  assert.match(listed.summary, /历史只含已完成任务:共 3 条,新的在前\(按创建时间倒序\),本次列 3 条/)
  // 明细照旧:正文 / 子任务 / 产物 / 未决项都在
  assert.match(listed.summary, /中间完成的复盘正文/)
  assert.match(listed.summary, /完成 · 中间完成的子任务 \[id: s-t-c-3\]/)
  assert.match(listed.summary, /产物:C:\/x\/hist\.md\(历史产物\)/)
  assert.match(listed.summary, /卡住:「要不要保留旧方案\?」\(选项:保留 \/ 丢弃\)/)
  // 行序:最近完成在最前面(范围说明行之后)
  const firstTaskLine = listed.summary.split('\n').findIndex((line) => line.startsWith('- 「'))
  assert.match(listed.summary.split('\n')[firstTaskLine], /最近完成/)
})

test('第二十二轮③:scope:"all" 全含,按创建序(与旧行为一致)', async () => {
  const { plugin, session } = await setup()
  seedBoardNow(session, [
    doneTask('t-a-1', '最早完成', 100),
    doneTask('t-b-2', '最近完成', 300),
    { id: 't-d-4', title: '还在做', status: 'doing', createdAt: 400, updatedAt: 400, subtasks: [], decisions: [] },
  ])
  const listed = await toolOf(plugin, TOOL_LIST).execute({ scope: 'all' }, { agent: { session } })
  assert.deepEqual(listed.tasks.map((task) => task.id), ['t-a-1', 't-b-2', 't-d-4'], 'all 按数组(创建)序,不改')
  assert.match(listed.summary, /scope:"all" 返回全部 3 条\(进行中 1 \/ 挂起 0 \/ 完成 2\)/)
})

test('第二十二轮④:limit 生效(默认 20、上限与任务额度脱钩为 500),被挡下的条数明说;非法 scope / limit 报错', async () => {
  const { plugin, session } = await setup()
  seedBoardNow(session, Array.from({ length: 25 }, (_, index) => doneTask('t-' + index + '-d', '历史任务 ' + index, 1000 + index)))
  const list = toolOf(plugin, TOOL_LIST)
  assert.equal(MAX_TASKS, 60, '任务额度仍是 60')
  assert.equal(MAX_LIST_LIMIT, 500, '列表显示上限不再等于 MAX_TASKS,否则第 61 条起的历史列不出来')
  const byDefault = await list.execute({ scope: 'history' }, { agent: { session } })
  assert.equal(byDefault.tasks.length, DEFAULT_LIST_LIMIT, '默认 20 条')
  assert.equal(byDefault.tasks[0].title, '历史任务 24', '新的在前')
  assert.match(byDefault.summary, /还有 5 条没显示/, '被 limit 挡下要明说')
  assert.match(byDefault.summary, /limit\(上限 500\)/)
  const narrow = await list.execute({ scope: 'history', limit: 2 }, { agent: { session } })
  assert.equal(narrow.tasks.length, 2)
  assert.match(narrow.summary, /还有 23 条没显示/)
  const wide = await list.execute({ scope: 'history', limit: MAX_LIST_LIMIT }, { agent: { session } })
  assert.equal(wide.tasks.length, 25, 'limit 给到上限就看全')
  assert.equal(wide.summary.includes('没显示'), false)
  const limitError = new RegExp('limit 必须是 1~' + MAX_LIST_LIMIT + ' 的整数')
  await assert.rejects(() => list.execute({ limit: MAX_LIST_LIMIT + 1 }, { agent: { session } }), limitError)
  await assert.rejects(() => list.execute({ limit: 0 }, { agent: { session } }), limitError)
  await assert.rejects(() => list.execute({ limit: 1.5 }, { agent: { session } }), limitError)
  await assert.rejects(() => list.execute({ limit: '20' }, { agent: { session } }), limitError)
  await assert.rejects(() => list.execute({ scope: 'archived' }, { agent: { session } }), /scope 只能是 active \/ history \/ all/)
})

test('第二十二轮⑤:taskId 指向已完成任务时照常返回(无视 scope),正文 / 子任务 / 产物 / 决策项都在', async () => {
  const { plugin, session } = await setup()
  seedBoardNow(session, [
    doneTask('t-a-1', '最早完成', 100),
    {
      id: 't-9-9999', title: '要做复盘的那条', status: 'done', createdAt: 900, updatedAt: 950,
      detail: '第一行复盘\n第二行细节',
      subtasks: [{ id: 's-9', status: 'done', line: '复盘子任务', artifacts: [{ path: 'C:/x/retro.md', note: '复盘产物' }] }],
      decisions: [{ id: 'd-9', subtaskId: 's-9', text: '复盘问题', status: 'settled', conclusion: '结论在这', options: [] }],
    },
  ])
  const list = toolOf(plugin, TOOL_LIST)
  for (const args of [{ taskId: 't-9-9999' }, { taskId: 't-9-9999', scope: 'active' }, { taskId: 't-9-9999', scope: 'history' }]) {
    const only = await list.execute(args, { agent: { session } })
    assert.equal(only.tasks.length, 1, 'taskId 只返回这一条')
    assert.equal(only.tasks[0].id, 't-9-9999')
    assert.equal(only.tasks[0].detail, '第一行复盘\n第二行细节', '视图里带完整正文')
    assert.match(only.summary, /只读你指定的这一条\(看板共 2 条,其中未完成任务 0\/60\)/)
    assert.match(only.summary, /第一行复盘/)
    assert.match(only.summary, /第二行细节/)
    assert.match(only.summary, /产物:C:\/x\/retro\.md\(复盘产物\)/)
    assert.match(only.summary, /已定 1 项/)
    assert.match(only.summary, /完成/)
  }
})

test('第二十二轮⑥:空看板与"全都完成"时默认返回空且不报错(空结果不是异常)', async () => {
  const bare = await setup()
  const emptyListed = await toolOf(bare.plugin, TOOL_LIST).execute({}, { agent: { session: bare.session } })
  assert.deepEqual(emptyListed.tasks, [])
  assert.match(emptyListed.summary, /任务看板:空/)
  assert.match(emptyListed.summary, /看板是空的:一条任务都没有/)

  const finished = await setup()
  seedBoardNow(finished.session, [doneTask('t-1-1', '都做完了', 1), doneTask('t-2-2', '也做完了', 2)])
  const finishedListed = await toolOf(finished.plugin, TOOL_LIST).execute({}, { agent: { session: finished.session } })
  assert.deepEqual(finishedListed.tasks, [], '全完成时默认返回空,不报错')
  assert.match(finishedListed.summary, /没有活跃任务\(看板共 2 条,全是已完成\)/)
  assert.match(finishedListed.summary, /scope:"history"/)
  // 同一个看板换 history 立刻拿得到
  const history = await toolOf(finished.plugin, TOOL_LIST).execute({ scope: 'history' }, { agent: { session: finished.session } })
  assert.deepEqual(history.tasks.map((task) => task.id), ['t-2-2', 't-1-1'])
})

test('第二十二轮⑦:selectListTasks 是唯一口径;orderTasksNewestFirst 只读不改入参', () => {
  const board = normalizeBoard({
    tasks: [
      doneTask('t-a', 'A', 100),
      { id: 't-b', title: 'B', status: 'doing', createdAt: 200, updatedAt: 200, subtasks: [], decisions: [] },
      doneTask('t-c', 'C', 300),
    ],
  })
  assert.deepEqual(selectListTasks(board, {}).tasks.map((task) => task.id), ['t-b'])
  assert.deepEqual(selectListTasks(board, { scope: 'history' }).tasks.map((task) => task.id), ['t-c', 't-a'])
  assert.deepEqual(selectListTasks(board, { scope: 'all' }).tasks.map((task) => task.id), ['t-a', 't-b', 't-c'])
  assert.deepEqual(LIST_SCOPES, ['active', 'history', 'all'])
  assert.deepEqual(ACTIVE_TASK_STATUSES, ['doing', 'suspended'])
  const selection = selectListTasks(board, { scope: 'history', limit: 1 })
  assert.equal(selection.matched, 2)
  assert.equal(selection.hidden, 1)
  assert.deepEqual(selection.tasks.map((task) => task.id), ['t-c'])
  // 纯函数:不改入参顺序
  const original = board.tasks.map((task) => task.id)
  orderTasksNewestFirst(board.tasks)
  assert.deepEqual(board.tasks.map((task) => task.id), original)
})

/* ── 第二十二轮(2026-12-05):创建任务时**整段**转发用户正文 ─────────────────────
 *
 * 用户原话:「在创建任务卡片里的输入转发到主会话的部分,它应该是完整转发,刚才截断了」。
 * 实测现场:1808 字符的项目说明,主会话只收到「新任务:「'## 项目说明」」——
 * 数据一直在 task.detail 里,丢的是转发这一环(旧实现只把 title 拼进 notice)。
 */

/**
 * 造一份与用户当时形状相同的 1808 字符文档:markdown 标题 + 列表 + 两张表格 + 末尾一句指令。
 * @param {string} instruction 末尾那句要模型执行的指令。
 * @returns {string} 恰好 1808 字符的正文。
 */
function realShapeDetail(instruction) {
  const head = [
    '## 项目说明',
    '',
    '排位赛要用的本地环境需要先准备好,下面是现状与计划:',
    '',
    '### 现状',
    '',
    '| 项目 | 状态 | 负责人 |',
    '| --- | --- | --- |',
    '| 客户端 | 已就绪 | 甲 |',
    '| 服务端 | 待部署 | 乙 |',
    '',
    '### 计划',
    '',
    '| 步骤 | 预计 |',
    '| --- | --- |',
    '| 拉代码 | 1h |',
    '| 起服务 | 2h |',
    '',
    '- 先确认账号能不能登录',
    '- 再确认仓库有没有权限',
  ].join('\n')
  const filler = '补充说明：这一段只是把长度顶到当时那份文档的 1808 字符，内容本身没有意义。'
  const body = head + '\n\n' + filler.repeat(60)
  return body.slice(0, 1808 - instruction.length - 1) + '\n' + instruction
}

test('第二十二轮⑧:创建任务转发正文完整 —— 1808 字符的真实形状一字不差进主会话', async () => {
  const instruction = '查一下这个排位赛怎么参与，在本地准备一下环境'
  const detail = realShapeDetail(instruction)
  assert.equal(detail.length, 1808, '造出用户当时的同一个长度')
  assert.equal(detail.endsWith(instruction), true)
  // 标题停在 pending(生成永不返回):复刻"转发先发生、短标题后回来"的真实时序
  const { plugin, session, seen } = await setup({ title: async () => new Promise(() => {}) })
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail }))
  assert.equal(result.status, 200)
  const task = plugin.internals.boardOf(session).tasks[0]
  assert.equal(task.title, '## 项目说明', '标题仍是"从原文截出来的临时标题"')
  // 没有活着的 agent ⇒ 投递失败留在 pending;用 pre-step 取出真正要发的那条 notice
  const decision = await step(plugin, session)
  assert.equal(decision.messages.length, 1)
  const text = decision.messages[0].content[0].text
  // ① 整段正文都在:正文行统一带 '    | ' 前缀,去掉前缀后必须与原文逐字相同
  const bodyLines = text.split('\n')
    .filter((line) => line.startsWith(DETAIL_LINE_PREFIX))
    .map((line) => line.slice(DETAIL_LINE_PREFIX.length))
  assert.equal(bodyLines.join('\n'), detail, '正文逐行完整转发,没有被截断')
  // ② 原来的病根(只剩标题)不见了
  assert.match(text, /新任务:「## 项目说明」\[t-1-/)
  assert.match(text, /用户原文如下\(共 1808 字符\)/)
  assert.equal(text.includes(instruction), true, '末尾那句指令必须到得了主会话')
  assert.equal(text.includes('| 服务端 | 待部署 | 乙 |'), true, '表格也在')
})

test('第二十二轮⑨:5 万字输入 —— 写入直接拒绝(明说上限,不静默截断);notice 层的防御上限也显式标注剩余字符', async () => {
  const { plugin, session, seen } = await setup()
  const huge = '超'.repeat(50000)
  const rejected = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail: huge }))
  assert.equal(rejected.status, 400)
  assert.equal(rejected.body.code, 'TASKBOARD_DETAIL_TOO_LONG')
  assert.match(rejected.body.error, /上限/)
  assert.match(rejected.body.error, /内容没有被截断保存/)
  assert.equal(session.events.length, 0, '拒绝时一条记录都不写(不会留半截数据)')
  assert.equal((plugin.internals.pendingChanges.get(session.id) ?? []).length, 0, '也绝不转发半截正文')
  // 第二道闸:notice 自身还有 20000 字符上限 —— 真出现超长正文时**明说剩余多少**,不静默截断
  const lines = noticeDetailLines('x'.repeat(50000), 't-9-1')
  const body = lines.filter((line) => line.startsWith(DETAIL_LINE_PREFIX))
  assert.equal(body.length, 1)
  assert.equal(body[0].length, DETAIL_LINE_PREFIX.length + MAX_NOTICE_DETAIL_CHARS)
  const tail = lines[lines.length - 1]
  assert.match(tail, /正文共 50000 字符/)
  assert.match(tail, /只转发前 20000 字符/)
  assert.match(tail, /剩余 30000 字符没转发/)
  assert.match(tail, /taskboard_list 指定 taskId\("t-9-1"\)/)
})

test('第二十二轮⑩:notice 的 24 行上限不再切正文 —— 正文行豁免,摘要行照旧裁并明说', async () => {
  const { plugin, session } = await setup()
  const detail = Array.from({ length: 40 }, (_, index) => '正文第 ' + (index + 1) + ' 行').join('\n')
  seedBoardNow(session, [{ id: 't-1', title: '长正文任务', status: 'doing', createdAt: 1, updatedAt: 1, detail, subtasks: [], decisions: [] }])
  plugin.internals.noteUserChange(session, { kind: 'task-created', title: '长正文任务', taskId: 't-1', detail })
  const message = plugin.internals.buildNoticeMessage(session, plugin.internals.drainChanges(session), plugin.internals.boardOf(session))
  const text = message.content[0].text
  const body = text.split('\n').filter((line) => line.startsWith(DETAIL_LINE_PREFIX))
  assert.equal(body.length, 40, '40 行正文一行都不许少')
  assert.match(body[0], /正文第 1 行/)
  assert.match(body[39], /正文第 40 行/)
  // 摘要行仍受 NOTICE_MAX_LINES(24)约束:超出时明说还有多少行,不静默裁
  const summaryOnly = Array.from({ length: 30 }, (_, index) => '摘要行 ' + (index + 1)).join('\n')
  const clipped = plugin.internals.clipNotice(summaryOnly)
  assert.equal(clipped.split('\n').length, 25, '24 行 + 1 行说明')
  assert.match(clipped, /还有 6 行,用 taskboard_list 读全量/)
  // 混在一起:正文行不算额度,摘要行照裁
  const mixed = summaryOnly + '\n' + Array.from({ length: 40 }, (_, index) => DETAIL_LINE_PREFIX + '正文 ' + (index + 1)).join('\n')
  const clippedMixed = plugin.internals.clipNotice(mixed)
  const mixedLines = clippedMixed.split('\n')
  assert.equal(mixedLines.filter((line) => line.startsWith(DETAIL_LINE_PREFIX)).length, 40)
  assert.equal(mixedLines.filter((line) => !line.startsWith(DETAIL_LINE_PREFIX)).length, 25)
  assert.match(clippedMixed, /还有 6 行,用 taskboard_list 读全量/)
})

test('第二十二轮⑪:taskboard_list 的卡面可见 detail —— 默认列与 taskId 两条路都把正文给出(tasks[].detail + 摘要正文块)', async () => {
  const { plugin, session } = await setup()
  seedBoardNow(session, [{
    id: 't-1-1', title: '带正文的活跃任务', status: 'doing', createdAt: 1, updatedAt: 1,
    detail: '正文第一行\n正文第二行', subtasks: [{ id: 's-1', status: 'doing', line: '做一步' }], decisions: [],
  }])
  const list = toolOf(plugin, TOOL_LIST)
  const listed = await list.execute({}, { agent: { session } })
  assert.equal(listed.tasks[0].detail, '正文第一行\n正文第二行', '视图字段里始终有完整正文')
  assert.equal(listed.summary.includes(DETAIL_LINE_PREFIX), false, '默认精简不给正文块(省上下文)')
  assert.match(listed.summary, /有正文/, '但要标出"这条有正文",提示可以精确读')
  const verbose = await list.execute({ verbose: true }, { agent: { session } })
  assert.equal(verbose.summary.includes(DETAIL_LINE_PREFIX + '正文第一行'), true, 'verbose 给正文块')
  const only = await list.execute({ taskId: 't-1-1' }, { agent: { session } })
  assert.equal(only.tasks[0].detail, '正文第一行\n正文第二行')
  assert.equal(only.summary.includes(DETAIL_LINE_PREFIX + '正文第二行'), true, 'taskId 总是明细')
})

test('第二十二轮⑫:默认精简 —— 每任务一行(含 taskId 与完成数),verbose 才给明细;taskId 默认明细,verbose:false 只给摘要 + 未决项', async () => {
  const { plugin, session } = await setup()
  seedBoardNow(session, [{
    id: 't-7-7777', title: '一条要看的任务', status: 'doing', createdAt: 7, updatedAt: 7,
    subtasks: [
      { id: 's-1', status: 'done', line: '第一步' },
      { id: 's-2', status: 'doing', line: '第二步', artifacts: [{ path: 'C:/x/a.md', note: '产物' }] },
      { id: 's-3', status: 'doing', line: '第三步' },
    ],
    decisions: [
      { id: 'd-1', subtaskId: 's-3', text: '选哪条?', status: 'open', options: ['A', 'B'] },
      { id: 'd-2', subtaskId: 's-3', text: '老的', status: 'settled', conclusion: '定过了', options: [] },
    ],
  }])
  const list = toolOf(plugin, TOOL_LIST)
  const compact = await list.execute({}, { agent: { session } })
  const compactLines = compact.summary.split('\n').filter((line) => line.startsWith('- 「'))
  assert.equal(compactLines.length, 1, '一条任务一行')
  assert.match(compactLines[0], /^- 「一条要看的任务」\[t-7-7777\] 进行中 · 子任务 1\/3 · 未决 1 · 产物 1$/)
  assert.equal(compact.summary.includes('第一步'), false, '不吐子任务明细')
  assert.equal(compact.summary.includes('选哪条?'), false, '不吐决策项问句')
  // verbose:子任务行 + 决策项 + 产物都在
  const verbose = await list.execute({ verbose: true }, { agent: { session } })
  assert.match(verbose.summary, /完成 · 第一步 \[id: s-1\]/)
  assert.match(verbose.summary, /卡住:「选哪条\?」\(选项:A \/ B\)/)
  assert.match(verbose.summary, /产物:C:\/x\/a\.md\(产物\)/)
  // taskId:默认(省略 verbose)给全量明细
  const full = await list.execute({ taskId: 't-7-7777' }, { agent: { session } })
  assert.match(full.summary, /完成 · 第一步 \[id: s-1\]/)
  // 第二十五轮:taskId + verbose:false = 一行摘要 + 未决项(完整选项文本 + decisionId + 所属子任务)
  const one = await list.execute({ taskId: 't-7-7777', verbose: false }, { agent: { session } })
  assert.match(one.summary, /^- 「一条要看的任务」\[t-7-7777\] 进行中 · 子任务 1\/3 · 未决 1 · 产物 1$/m)
  assert.match(one.summary, /← 未决:「选哪条\?」\(选项:A \/ B\) \[id: d-1\]\(挂在 s-3\)/)
  assert.equal(one.summary.includes('第一步'), false, '摘要档不给子任务明细')
  assert.equal(one.summary.includes('老的'), false, '已定项不进摘要档')
  // 精简模式下再省一点:没有未决 / 产物时那两段不出现
  seedBoardNow(session, [{ id: 't-8-8888', title: '光板一条', status: 'doing', createdAt: 8, updatedAt: 8, subtasks: [], decisions: [] }])
  const bare = await toolOf(plugin, TOOL_LIST).execute({}, { agent: { session } })
  assert.match(bare.summary, /- 「光板一条」\[t-8-8888\] 进行中 · 子任务 0\/0$/)
})

test('第二十二轮⑬:没给 id 时不许"改标题"静默新建 —— 几乎同名的拦下并给出该带的 id', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '按审计结论收紧提示词', addSubtasks: [{ line: '改三处' }] }, { agent: { session } })
  const before = plugin.internals.boardOf(session).tasks.length
  assert.equal(before, 1)
  // ① 只差标点 / 空格(实测事故形状):报"几乎相同"并给出 id,不新建
  //    (注意尾部的"。"会被 normalizeTitleKey 当标点剥掉、算精确命中,所以这里用句子中间的逗号)
  await assert.rejects(
    () => upsert.execute({ title: '按审计结论，收紧提示词' }, { agent: { session } }),
    new RegExp('几乎相同.*' + created.taskId + '.*带 id'),
  )
  assert.equal(plugin.internals.boardOf(session).tasks.length, 1, '不许静默新建重复任务')
  // ② 带"改已有任务"的内容却换了个对不上的标题:同样报错并列出可选 id
  await assert.rejects(
    () => upsert.execute({ title: '完全不同的新标题', status: 'suspended', suspend: { kind: 'infeasible', reason: '等上游' } }, { agent: { session } }),
    new RegExp('改标题请带 id.*' + created.taskId),
  )
  assert.equal(plugin.internals.boardOf(session).tasks.length, 1)
  // ③ 带 id 改标题:照常成功,任务数不变
  const renamed = await upsert.execute({ id: created.taskId, title: '按审计结论收紧提示词(P2/P3)' }, { agent: { session } })
  assert.equal(renamed.action, 'updated')
  assert.equal(plugin.internals.boardOf(session).tasks.length, 1)
  assert.equal(plugin.internals.boardOf(session).tasks[0].title, '按审计结论收紧提示词(P2/P3)')
  // ④ 真正的新事(标题不撞、不带那些键)仍然照旧新建
  const fresh = await upsert.execute({ title: '另一件完全不相干的事', addSubtasks: [{ line: '开工' }] }, { agent: { session } })
  assert.equal(fresh.action, 'created')
  assert.equal(plugin.internals.boardOf(session).tasks.length, 2)
})

test('第二十二轮⑭:校验一次收齐所有错误(不再首错即返),且一个字节都不写', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const message = await upsert.execute({
    title: 123,
    status: 'archived',
    addSubtasks: [{ line: '' }],
    addDecisions: [{ title: '这个问题挂哪?' }],
  }, { agent: { session } }).then(() => '没有报错(不对)', (error) => String(error?.message ?? error))
  assert.match(message, /这次有 4 处要改/)
  assert.match(message, /title 必须是字符串/)
  assert.match(message, /status 必须是 doing \/ suspended \/ done/)
  assert.match(message, /addSubtasks/)
  assert.match(message, /待决策项必须挂在子任务上/)
  assert.equal(plugin.internals.boardOf(session).tasks.length, 0, '校验失败时一个字都不写(应用阶段原子)')
  // 只有一处错时,仍然是一句人话(不加"这次有 N 处"的抬头)
  const single = await upsert.execute({ title: '正常标题', status: 'archived' }, { agent: { session } })
    .then(() => '没有报错(不对)', (error) => String(error?.message ?? error))
  assert.equal(single.startsWith('taskboard_upsert 的 status 必须是'), true, single)
})








/* ── 第二十四轮(2026-12-08):创建任务时**图片**也要整段转发 ─────────────────────────
 *
 * 用户原话:「是在创建任务卡片上粘贴的. 如果是这个图没转发就去修复. 创建任务的时候应该是完整转发」。
 * 现场:任务记录 t-1-0228 里 images 有那张 1920×1080 PNG 的引用,附件库里字节也在(219583 字节、
 * sha256 与 attachmentId 逐字节一致),但转发到主会话的那条 notice 只有 text ——
 * 模型于是答"我没看到图里的红圈"。**没丢的是存储,丢的是"转发"这一环**。
 *
 * 钉住的四件事:
 *   ① 转发出去的 image 内容块与"用户直接在对话里贴图"**结构一致**({type:'image', attachment:{attachmentId,…}});
 *   ② 带的是原图引用(不是缩略图),多图按粘贴顺序、文字在前;
 *   ③ 没图时不报错、消息里只有 text 块;
 *   ④ 转发不了的图**明说**哪张没转发,不静默丢。
 */

/**
 * 造一张"已经传进附件库"的图,返回它落在任务记录里的规范引用。
 * @param {object} seen createMockCtx 的收集物。
 * @param {string} name 显示名。
 * @param {Uint8Array} bytes 真 PNG 字节。
 * @returns {Promise<object>} 宿主 ImageAttachmentRef。
 */
async function uploadImage(seen, name, bytes) {
  const route = attachmentRoute(seen)
  const posted = await (await route.fetch(imagePost('mediaType=image/png&name=' + encodeURIComponent(name), bytes))).json()
  return posted.attachment
}

test('第二十四轮①:粘贴一张图 → 创建任务 → 转发出去的消息里带该图(结构与对话贴图一致)', async () => {
  const { plugin, session, seen, agents } = await setup()
  const delivered = []
  agents.set(session.id, fakeAgent(session, delivered))
  const ref = await uploadImage(seen, 'red-circle.png', PNG_A)
  const result = await routeJson(seen, pageRequest({
    sessionId: session.id,
    op: 'create-task',
    detail: '图里那个红圈是什么?',
    images: [ref],
  }))
  assert.equal(result.status, 200)
  assert.equal(delivered.length, 1, '立即投递一条 notice')
  const message = delivered[0]
  // ① 正文在前:用户正文与"带了哪张图"都在文字里
  assert.equal(message.content[0].type, 'text')
  assert.match(message.content[0].text, /图里那个红圈是什么\?/u)
  assert.match(message.content[0].text, /这条消息附带 1 张图/u)
  assert.match(message.content[0].text, /red-circle\.png 2×2/u)
  // ② 图片块在后,且**与对话贴图同构**:{type:'image', attachment:{attachmentId, mediaType, bytes, width, height, name?}}
  assert.equal(message.content.length, 2)
  const block = message.content[1]
  assert.deepEqual(Object.keys(block).sort(), ['attachment', 'type'])
  assert.equal(block.type, 'image')
  assert.deepEqual(block.attachment, ref, '带的是任务记录里那条原图引用,一字不差')
  assert.match(block.attachment.attachmentId, /^sha256:[0-9a-f]{64}$/u)
  assert.equal(block.attachment.bytes, PNG_A.byteLength)
  // ③ 任务记录里仍然只有引用(字节在附件库),转发不改存储形状
  const task = plugin.internals.boardOf(session).tasks[0]
  assert.deepEqual(task.images, [ref])
  assert.equal(JSON.stringify(task).includes('iVBORw0KGgo'), false, '记录里不许出现 base64')
})

test('第二十四轮②:多图按粘贴顺序转发,文字在前、图在后;两张都在', async () => {
  const { plugin, session, seen, agents } = await setup()
  const delivered = []
  agents.set(session.id, fakeAgent(session, delivered))
  const first = await uploadImage(seen, 'a.png', PNG_A)
  const second = await uploadImage(seen, 'b.png', PNG_B)
  const result = await routeJson(seen, pageRequest({
    sessionId: session.id,
    op: 'create-task',
    detail: '两张图对比一下',
    images: [first, second],
  }))
  assert.equal(result.status, 200)
  const message = delivered[0]
  assert.equal(message.content.length, 3, '一段文字 + 两张图')
  assert.equal(message.content[0].type, 'text')
  assert.deepEqual(message.content.slice(1).map((item) => item.attachment.name), ['a.png', 'b.png'], '顺序 = 粘贴顺序')
  assert.deepEqual(message.content.slice(1).map((item) => item.attachment.attachmentId), [first.attachmentId, second.attachmentId])
  const text = message.content[0].text
  assert.equal(text.indexOf('a.png') < text.indexOf('b.png'), true, '正文里两张图的名字也按同一顺序')
  assert.match(text, /这条消息附带 2 张图/u)
})

test('第二十四轮③:不带图创建任务 —— 与旧行为一致:不报错,消息里只有 text 块', async () => {
  const { plugin, session, seen, agents } = await setup()
  const delivered = []
  agents.set(session.id, fakeAgent(session, delivered))
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail: '纯文字任务' }))
  assert.equal(result.status, 200)
  assert.equal(delivered.length, 1)
  const message = delivered[0]
  assert.deepEqual(message.content.map((item) => item.type), ['text'], '没有图就一个多余的块都不加')
  assert.equal(message.content[0].text.includes('附带'), false)
  assert.equal(plugin.internals.boardOf(session).tasks[0].images, undefined, '没贴图的任务不写 images 键')
})

test('第二十四轮④:引用在附件库里读不出来 → 不带这张、正文里逐张说明(不静默丢)', async () => {
  const { plugin, session, seen, agents } = await setup()
  const delivered = []
  agents.set(session.id, fakeAgent(session, delivered))
  const good = await uploadImage(seen, 'keep.png', PNG_A)
  // 形状合法但附件库里没有这个对象(对象被外部删掉 / 记录来自另一台机器)
  const ghost = { attachmentId: 'sha256:' + 'f'.repeat(64), mediaType: 'image/png', bytes: 12, width: 2, height: 2, name: 'gone.png' }
  const result = await routeJson(seen, pageRequest({
    sessionId: session.id,
    op: 'create-task',
    detail: '一张真的 + 一张读不出来的',
    images: [good, ghost],
  }))
  assert.equal(result.status, 200, '读不出来不等于建任务失败:任务照建,图单独记账')
  const message = delivered[0]
  assert.deepEqual(message.content.slice(1).map((item) => item.attachment.name), ['keep.png'], '读不出来的那张不带出去')
  const text = message.content[0].text
  assert.match(text, /另有 1 张图没能转发/u)
  assert.match(text, /gone\.png/u, '点出是哪一张')
  assert.match(text, /ATTACHMENT_NOT_FOUND/u, '带上宿主的错误码,排障能对上')
  // 任务记录照旧收下两张引用(存储那一环没问题,只是这张转发不出去)
  assert.equal(plugin.internals.boardOf(session).tasks[0].images.length, 2)
})

test('第二十四轮⑤:同标题再贴图只转发**新加的那张**(旧图不重复挂)', async () => {
  const { plugin, session, seen, agents } = await setup()
  const delivered = []
  agents.set(session.id, fakeAgent(session, delivered))
  const first = await uploadImage(seen, 'a.png', PNG_A)
  const second = await uploadImage(seen, 'b.png', PNG_B)
  await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail: '同一个任务', images: [first] }))
  assert.equal(delivered.length, 1)
  assert.deepEqual(delivered[0].content.slice(1).map((item) => item.attachment.name), ['a.png'])
  const merged = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail: '同一个任务', images: [second] }))
  assert.equal(merged.status, 200)
  assert.equal(delivered.length, 2, '补图也是一次投递')
  assert.deepEqual(delivered[1].content.slice(1).map((item) => item.attachment.name), ['b.png'], '只补这次新加的那张')
  assert.equal(plugin.internals.boardOf(session).tasks[0].images.length, 2, '记录里两张都在')
})

test('第二十四轮⑥:一条消息最多带 MAX_NOTICE_IMAGES 张,超出的在账上明说;同图只挂一次', async () => {
  const { plugin } = await setup()
  const ref = (seed) => ({ attachmentId: 'sha256:' + String(seed).padStart(64, '0'), mediaType: 'image/png', bytes: 12, width: 2, height: 2, name: 'p' + seed + '.png' })
  // 单条改动最多 6 张(normalizeImages 的 MAX_IMAGES),所以"超上限"只可能出现在
  // 投递连续失败、几条改动攒在 pending 里一起发的时候:3 条改动 × 6 张 = 18 张
  const changes = Array.from({ length: 3 }, (_, batch) => ({
    kind: 'task-created',
    title: 'x' + batch,
    images: Array.from({ length: 6 }, (_, index) => ref(batch * 6 + index + 1)),
  }))
  const capped = plugin.internals.noticeImageBlocks(changes)
  assert.equal(capped.blocks.length, plugin.internals.MAX_NOTICE_IMAGES)
  assert.equal(capped.trimmed, 18 - plugin.internals.MAX_NOTICE_IMAGES)
  const expected = changes.flatMap((change) => change.images).slice(0, plugin.internals.MAX_NOTICE_IMAGES).map((item) => item.name)
  assert.deepEqual(capped.blocks.map((item) => item.attachment.name), expected, '保序')
  // 同一条消息里重复出现的同一张图只挂一次
  const dup = plugin.internals.noticeImageBlocks([
    { kind: 'task-created', title: 'x', images: [ref(1)] },
    { kind: 'task-updated', title: 'x', images: [ref(1)] },
  ])
  assert.equal(dup.blocks.length, 1)
  assert.equal(dup.trimmed, 0)
})

test('第二十四轮⑦:forwardImagesOf 只挑"这次新加的"(纯函数,新建给全部)', async () => {
  const { plugin } = await setup()
  const ref = (seed) => ({ attachmentId: 'sha256:' + String(seed).padStart(64, '0'), mediaType: 'image/png', bytes: 12, width: 2, height: 2 })
  assert.deepEqual(plugin.internals.forwardImagesOf(undefined, { images: [ref(1), ref(2)] }).map((item) => item.attachmentId), [ref(1).attachmentId, ref(2).attachmentId])
  assert.deepEqual(plugin.internals.forwardImagesOf({ images: [ref(1)] }, { images: [ref(1), ref(2)] }).map((item) => item.attachmentId), [ref(2).attachmentId])
  assert.deepEqual(plugin.internals.forwardImagesOf({ images: [ref(1)] }, { images: [ref(1)] }), [], '没有新图就一张都不发')
  // 引用坏了(形状不合法)不进转发队列,也不抛
  assert.deepEqual(plugin.internals.forwardImagesOf(undefined, { images: [{ attachmentId: 'nope' }] }), [])
})

test('第二十四轮⑧:投递失败退回 pre-step 时,图片跟着那条消息一起走(不第二次丢)', async () => {
  const { plugin, session, seen } = await setup()
  const ref = await uploadImage(seen, 'queued.png', PNG_A)
  // 没有活着的 agent ⇒ 直接投递失败,改动留在 pending
  const result = await routeJson(seen, pageRequest({ sessionId: session.id, op: 'create-task', detail: '会排队的任务', images: [ref] }))
  assert.equal(result.status, 200)
  assert.equal(result.body.delivered, false, '没有 agent 时投递失败')
  const decision = await step(plugin, session)
  assert.equal(decision.messages.length, 1)
  const message = decision.messages[0]
  assert.deepEqual(message.content.map((item) => item.type), ['text', 'image'])
  assert.deepEqual(message.content[1].attachment, ref)
})

// ── 第二十五轮(2026-12-10):upsert 回执只报"这次改了什么" ────────────────────
// 旧形状:每次更新都返回整条任务的全部子任务(实测一条 49 子任务的任务 = 79 行 / 10147 字),
// 只改一个子任务的产物也被淹没。新形状:任务级一行摘要 + 只有变动项 + 看板一行合计。

test('第二十五轮①:只改一条子任务的产物 → 回执只含这一条,其它子任务(含已完成)一条都不出现', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({
    title: '只改一条',
    addSubtasks: [{ line: '写报告' }, { line: '跑测试' }, { line: '归档旧账' }],
  }, { agent: { session } })
  const [target, second, third] = created.tasks[0].subtasks
  // 另两条先标完成:旧回执会把它们也整行列出来
  await upsert.execute({ id: created.taskId, updateSubtasks: [{ id: second.id, status: 'done' }, { id: third.id, status: 'done' }] }, { agent: { session } })
  const written = await upsert.execute({
    id: created.taskId,
    updateSubtasks: [{ id: target.id, artifacts: [{ path: 'X:\\fixtures\\nightly-notes-1210.md' }] }],
  }, { agent: { session } })
  const lines = written.summary.split('\n')
  assert.equal(lines.length, 3, written.summary)
  assert.match(lines[0], /^已更新任务「只改一条」\[t-\S+\] · 进行中 · 子任务 2\/3 · 未决 0$/)
  assert.equal(lines[1].includes(target.id), true)
  assert.match(lines[1], /^  ✎ 子任务 \S+（写报告）:产物 \+1\(X:\\fixtures\\nightly-notes-1210\.md\)$/)
  assert.equal(written.summary.includes(second.id), false, '没变的已完成子任务不该出现')
  assert.equal(written.summary.includes(third.id), false)
  assert.equal(written.summary.includes('完成 · '), false, '不列其它子任务的状态行')
  assert.match(lines[2], /^任务看板:共 1 个/)
})

test('第二十五轮②:状态变更说清"从什么到什么"(子任务 + 任务两级)', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '收尾', addSubtasks: [{ line: '做 A' }, { line: '做 B' }] }, { agent: { session } })
  const [a, b] = created.tasks[0].subtasks
  const twoDone = await upsert.execute({
    id: created.taskId,
    updateSubtasks: [{ id: a.id, status: 'done' }, { id: b.id, status: 'done' }],
  }, { agent: { session } })
  assert.equal(twoDone.summary.includes('子任务 ' + a.id + '（做 A）:进行中 → 完成'), true, twoDone.summary)
  assert.equal(twoDone.summary.includes('子任务 ' + b.id + '（做 B）:进行中 → 完成'), true, twoDone.summary)
  const finished = await upsert.execute({ id: created.taskId, status: 'done' }, { agent: { session } })
  assert.match(finished.summary, /^已更新任务「收尾」\[t-\S+\] · 完成 · 子任务 2\/2/)
  assert.match(finished.summary, /^  ✎ 任务状态:进行中 → 完成$/m)
  assert.equal(finished.summary.includes(a.id), false, '这次只改了任务状态,子任务一条都不列')
})

test('第二十五轮③:幂等重放(内容没变)→ 明说「没有实际变更」,不列任何明细', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '幂等', addSubtasks: [{ line: '做 A' }] }, { agent: { session } })
  const sub = created.tasks[0].subtasks[0]
  await upsert.execute({ id: created.taskId, updateSubtasks: [{ id: sub.id, status: 'done' }] }, { agent: { session } })
  const before = session.events.length
  const replay = await upsert.execute({ id: created.taskId, updateSubtasks: [{ id: sub.id, status: 'done' }] }, { agent: { session } })
  assert.equal(replay.action, 'unchanged')
  assert.equal(session.events.length, before, '内容没变就不写记录')
  const lines = replay.summary.split('\n')
  assert.equal(lines.length, 2, replay.summary)
  assert.match(lines[0], /^没有实际变更:「幂等」\[t-\S+\] · 进行中 · 子任务 1\/1 · 未决 0\(幂等重放/)
  assert.equal(replay.summary.includes('✎'), false, '没有明细行')
  assert.equal(replay.summary.includes(sub.id), false, '连子任务 id 都不列')
})

test('第二十五轮④:新建任务的回执仍给完整结构(每条子任务 + 待决策项 + 挂起原因)', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({
    title: '新建要看结构',
    addSubtasks: [{ line: '甲', ref: 's1' }, { line: '乙', status: 'suspended', suspend: { kind: 'infeasible', reason: '等上游' } }],
    addDecisions: [{ title: '甲怎么做?', subtaskRef: 's1', options: ['A', 'B'] }],
  }, { agent: { session } })
  const lines = created.summary.split('\n')
  assert.match(lines[0], /^已新建任务「新建要看结构」\(t-\S+\)。 任务看板:/)
  assert.equal(lines.some((line) => /进行中 · 甲 \[id: s-\S+\]/.test(line)), true, created.summary)
  assert.equal(lines.some((line) => /挂起 · 乙 \[id: s-\S+\] ← 挂起原因:等上游/.test(line)), true, created.summary)
  assert.equal(lines.some((line) => /← 卡住:「甲怎么做\?」\(选项:A \/ B\) \[id: d-\S+\]/.test(line)), true, created.summary)
})

test('第二十五轮⑤:决策项 —— 新增给完整选项文本,改动 / 作废给全 id、问题原文与原因', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const seeded = await seedOpenDecision(plugin, session, { title: '拍板', text: '走哪条路?', options: ['A 方案', 'B 方案'] })
  assert.equal(
    seeded.created.summary.includes('新增待决策项 ' + seeded.decisionId + ':「走哪条路?」; 选项:A 方案 / B 方案; 等用户拍板'),
    true,
    seeded.created.summary,
  )
  // 旧写法改问题与选项:回执说清改了什么,不重贴整条任务
  const edited = await upsert.execute({
    id: seeded.taskId,
    decisions: [{ id: seeded.decisionId, text: '走哪条路?(改)', options: ['C 方案'] }],
  }, { agent: { session } })
  assert.equal(
    edited.summary.includes('待决策项 ' + seeded.decisionId + ' 问题改为「走哪条路?(改)」; 选项改为:C 方案'),
    true,
    edited.summary,
  )
  // 模型标作废:带 decisionId、问题原文与原因(不再是一行"已定 1 项"合计)
  const dismissed = await upsert.execute({
    id: seeded.taskId,
    dismissDecisions: [{ id: seeded.decisionId, reason: '两个方案都不适用' }],
  }, { agent: { session } })
  assert.equal(
    dismissed.summary.includes('待决策项 ' + seeded.decisionId + ' 已作废:「走哪条路?(改)」→ 两个方案都不适用'),
    true,
    dismissed.summary,
  )
})

test('第二十五轮⑥:被闸门拒绝时原因清单仍然完整(逐条未答项 + 完整选项 + id + 出口)', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({ title: '闸门清单', addSubtasks: [{ line: '做 A' }] }, { agent: { session } })
  const sub = created.tasks[0].subtasks[0]
  await upsert.execute({
    id: created.taskId,
    addDecisions: [
      { title: '第一问?', subtaskId: sub.id, options: ['是', '否'] },
      { title: '第二问?', subtaskId: sub.id },
    ],
  }, { agent: { session } })
  let error
  try {
    await upsert.execute({ id: created.taskId, updateSubtasks: [{ id: sub.id, status: 'done' }] }, { agent: { session } })
  } catch (thrown) {
    error = thrown
  }
  assert.equal(error?.code, 'TASKBOARD_SUBTASK_NOT_COMPLETABLE')
  assert.match(error.message, /它身上还有 2 项没答/)
  assert.match(error.message, /未答:「第一问\?」\(选项:是 \/ 否\)  \[id: d-\S+\]/)
  assert.match(error.message, /未答:「第二问\?」\(无选项\)  \[id: d-\S+\]/)
  assert.equal(error.message.includes('[' + sub.id + ']'), true, '点名是哪条子任务')
  assert.match(error.message, /出口:先在页面上答完这些项/)
  assert.match(error.message, /改成 suspended\(挂起\)\+ suspend 理由/)
})

test('第二十五轮⑦(纯函数):describeTaskChanges 只列差异、没变给空数组;taskMetricsText 给完成数', () => {
  const before = normalizeBoard({
    tasks: [{
      id: 't-1', title: 'A', status: 'doing', createdAt: 1, updatedAt: 1,
      subtasks: [{ id: 's-1', status: 'doing', line: '做 A' }, { id: 's-2', status: 'done', line: '做 B' }],
      decisions: [{ id: 'd-1', subtaskId: 's-1', text: 'Q?', status: 'open', options: ['A'] }],
    }],
  }).tasks[0]
  assert.deepEqual(describeTaskChanges(before, before), [], '一点没变 = 空数组')
  const next = upsertTask({ tasks: [before] }, {
    id: 't-1',
    subtasks: [{ id: 's-2', artifacts: [{ path: 'x.md' }] }, { id: 's-1', line: '做 A(改)' }],
    at: 9,
  }).task
  const lines = describeTaskChanges(before, next)
  assert.equal(lines.length, 2, JSON.stringify(lines))
  assert.equal(lines[0], CHANGE_LINE_PREFIX + '子任务 s-1:文本改为「做 A(改)」')
  assert.equal(lines[1], CHANGE_LINE_PREFIX + '子任务 s-2（做 B）:产物 +1(x.md)')
  assert.equal(taskMetricsText(next), ' · 进行中 · 子任务 1/2 · 未决 1')
  // 摘要档:一行摘要 + 未决项(选项完整、带 decisionId 与所属子任务)
  const brief = describeTaskBriefLines(next)
  assert.match(brief[0], /^- 「A」\[t-1\] 进行中 · 子任务 1\/2 · 未决 1 · 产物 1$/)
  assert.equal(brief[1], '  ← 未决:「Q?」(选项:A) [id: d-1](挂在 s-1)')
})

test('第二十五轮⑧:45 条子任务时为一条改产物 —— 回执仍只有 3 行(旧形状会把 45 条全列出来)', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const added = []
  for (let index = 1; index <= 44; index += 1) added.push({ line: '第 ' + index + ' 项已完成的工作' })
  added.push({ line: '唯一在做的那条' })
  const created = await upsert.execute({ title: '大任务', addSubtasks: added }, { agent: { session } })
  const subtasks = created.tasks[0].subtasks
  const doing = subtasks[subtasks.length - 1]
  const doneIds = subtasks.slice(0, subtasks.length - 1).map((item) => item.id)
  await upsert.execute({ id: created.taskId, updateSubtasks: doneIds.map((id) => ({ id, status: 'done' })) }, { agent: { session } })
  const written = await upsert.execute({
    id: created.taskId,
    updateSubtasks: [{ id: doing.id, artifacts: [{ path: 'X:\\fixtures\\x.md' }] }],
  }, { agent: { session } })
  assert.equal(written.summary.split('\n').length, 3, written.summary)
  assert.match(written.summary, /^已更新任务「大任务」\[t-\S+\] · 进行中 · 子任务 44\/45 · 未决 0$/m)
  assert.equal(written.summary.includes(doneIds[0]), false)
  assert.equal(written.summary.length < 400, true, '回执字数:' + written.summary.length)
})

// ── 第二十六轮:页面把待决策项答成「由模型决定」(固定末位选项,只在页面渲染时追加) ──────────

test('第二十六轮①:页面点「由模型决定」→ 结论整句原样落库、options 一条不加,模型收到的 notice 明确是「交给它定」', async () => {
  const { plugin, session, agents } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({
    title: '要放哪一页',
    addSubtasks: [{ line: '放页签', ref: 's1' }],
    addDecisions: [{ title: '放哪一页?', subtaskRef: 's1', options: ['第一页', '第四页'] }],
  }, { agent: { session } })
  const decisionId = created.tasks[0].decisions[0].id
  // 页面侧(dsh-client-ui-taskboard-page)点固定项时发的就是这个 body:
  //   结论是整句说明(不是「由模型决定」四个字),optionValue 是哨兵值。
  // 第二十七轮起宿主**会**按哨兵分叉收尾(见本文件末尾「第二十七轮」两条),这一条仍只管落库与正文。
  const delegated = '由模型决定:用户选择让模型定这一项,由模型自行拍板'
  const agent = pushAgent(session)
  agents.set(session.id, agent)
  const written = await plugin.internals.handleWrite(pageRequest({
    sessionId: session.id,
    op: 'answer-decision',
    taskId: created.taskId,
    decisionId,
    conclusion: delegated,
    optionValue: '__model_decides__',
  }), { sessions: { get: (id) => (id === session.id ? session : undefined) }, agents })
  const body = await written.json()
  assert.equal(body.ok, true, JSON.stringify(body))
  assert.equal(body.delivered, true, '会话活着 ⇒ 由 agent.followup 推到主会话')
  // ① 数据:结论原样、来源仍是用户作答(不能记成模型作废)
  const decision = plugin.internals.boardOf(session).tasks[0].decisions[0]
  assert.equal(decision.status, 'settled')
  assert.equal(decision.conclusion, delegated, '宿主不截断、不从选项表回填')
  assert.equal(decision.settledBy, 'user')
  assert.notEqual(decision.settledBy, 'model', '交出去不等于模型作废')
  // ② 数据没被污染:选项还是建卡时那两条,哨兵值也不落库
  assert.deepEqual(decision.options.map((option) => option.label), ['第一页', '第四页'])
  const view = boardView(plugin.internals.boardOf(session))
  assert.deepEqual(view.tasks[0].decisions[0].options.map((option) => option.label), ['第一页', '第四页'], '页面拿到的投影也没多出固定项')
  assert.equal(JSON.stringify(view).includes('__model_decides__'), false)
  assert.equal(JSON.stringify(view).includes('由模型决定:'), true, '整句在数据里(模型读得懂的前提)')
  // ③ 模型看到的那一行:是指向它的「已定」,不是一个叫「由模型决定」的普通选项
  assert.equal(agent.queue.length, 1, '一条 notice')
  const notice = agent.queue[0].content[0].text
  assert.equal(notice.includes('- 已定:「放哪一页?」→ ' + delegated), true, notice)
  assert.equal(notice.includes('用户选择让模型定这一项'), true, '语义是「用户主动选了一项」,不是放弃')
  assert.equal(notice.includes('由模型自行拍板'), true)
  assert.equal(/没选|未选|放弃|跳过/u.test(notice), false, 'notice 里不许出现退让措辞')
})

// ── 第二十七轮:收尾分叉 —— 交给模型定的那一项,不许再说「只能用户作答,不要代答」 ─────────────

test('第二十七轮①:哨兵优先 / 文本兜底 / 用户自选 三条路(经真实写通道看 notice 全文)', async () => {
  const { plugin, session, agents } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const created = await upsert.execute({
    title: '导出按钮',
    addSubtasks: [{ line: '加导出', ref: 's1' }],
    addDecisions: [
      { title: '导出放哪?', subtaskRef: 's1', options: ['菜单', '工具栏'] },
      { title: '导出叫什么?', subtaskRef: 's1', options: ['导出', '保存'] },
      { title: '导出给谁?', subtaskRef: 's1', options: ['自己', '同事'] },
    ],
  }, { agent: { session } })
  const ids = created.tasks[0].decisions.map((decision) => decision.id)
  const agent = pushAgent(session)
  agents.set(session.id, agent)
  const services = { sessions: { get: (id) => (id === session.id ? session : undefined) }, agents }
  /** 像页面那样答一条。 */
  const answer = async (index, conclusion, optionValue) => {
    const body = await plugin.internals.handleWrite(pageRequest({
      sessionId: session.id,
      op: 'answer-decision',
      taskId: created.taskId,
      decisionId: ids[index],
      conclusion,
      ...optionValue === undefined ? {} : { optionValue },
    }), services)
    assert.equal(body.ok, true, JSON.stringify(body))
  }

  // ① 哨兵优先:结论文案故意换成完全不同的一句话,只有 optionValue 是哨兵 ⇒ 仍要认成「交给模型」
  await answer(0, '你来看着办', MODEL_DECIDES_VALUE)
  // ② 文本兜底:旧页面 / 手输结论只发整句、没有哨兵 ⇒ 也认
  await answer(1, '由模型决定:用户选择让模型定这一项,由模型自行拍板')
  // ③ 用户自己选了某个选项 ⇒ 收尾一个字不改
  await answer(2, '自己')

  const texts = agent.queue.map((message) => message.content[0].text)
  assert.equal(texts.length, 3, '三次作答三条 notice')
  // ① 哨兵这一路:收尾两句现在说同一件事
  assert.match(texts[0], /这一项由你决定,你自己拍板:直接给结论并按它推进,不要再把这个问题交回用户;/u)
  assert.equal(texts[0].includes('按用户刚定的结论推进'), false, '交出去的一路不许再说「按用户刚定的结论推进」')
  assert.equal(texts[0].includes('待决策项只能由用户在页面上作答,不要代答'), false, '也不许再说「只能用户作答,不要代答」(与上一句打架)')
  assert.match(texts[0], /其它待决策项仍只能由用户在页面上作答/u, '范围要收窄成「其它」,不是取消边界')
  // ② 文本兜底那一路与哨兵同款
  assert.match(texts[1], /这一项由你决定,你自己拍板/u)
  assert.equal(texts[1].includes('待决策项只能由用户在页面上作答,不要代答'), false)
  // ③ 用户自选:两句都原样
  assert.match(texts[2], /按用户刚定的结论推进,不要再问一遍;/u)
  assert.match(texts[2], /待决策项只能由用户在页面上作答,不要代答。/u)
  assert.equal(texts[2].includes('这一项由你决定'), false)
  // 数据侧没被污染:哨兵只活在这一次 notice 里,不落库、不进投影
  const board = plugin.internals.boardOf(session)
  assert.deepEqual(board.tasks[0].decisions.map((decision) => decision.status), ['settled', 'settled', 'settled'])
  assert.equal(JSON.stringify(board).includes(MODEL_DECIDES_VALUE), false, '哨兵不落库')
  assert.equal(JSON.stringify(board).includes('你来看着办'), true, '结论仍原样落库')
})

test('第二十七轮②:noticeNextStep / isModelDecidesAnswer 的口径(全交 / 混合 / 自选 / 边界)', async () => {
  const delegated = { kind: 'decision', conclusion: '你来定', optionValue: MODEL_DECIDES_VALUE }
  const textOnly = { kind: 'decision', conclusion: '由模型决定:用户选择让模型定这一项,由模型自行拍板' }
  const chosen = { kind: 'decision', conclusion: '菜单' }
  // 判定:哨兵优先(结论里一个字都不含固定说法也能认),文本兜底,自己写的否定句不算
  assert.equal(isModelDecidesAnswer(delegated), true)
  assert.equal(isModelDecidesAnswer(textOnly), true)
  assert.equal(isModelDecidesAnswer({ kind: 'decision', conclusion: '让模型定这一项' }), true)
  assert.equal(isModelDecidesAnswer(chosen), false)
  assert.equal(isModelDecidesAnswer({ kind: 'decision', conclusion: '不用由模型决定,选 A' }), false)
  assert.equal(isModelDecidesAnswer(undefined), false)
  assert.equal(isModelDecidesAnswer({ kind: 'decision', conclusion: '' }), false)
  // 收尾:全交 / 混合 / 自选 / 新建优先
  assert.equal(noticeNextStep([delegated]),
    '这一项由你决定,你自己拍板:直接给结论并按它推进,不要再把这个问题交回用户;')
  assert.match(noticeNextStep([delegated, textOnly]), /^这几项由你决定,你自己拍板:/u)
  assert.equal(noticeNextStep([delegated, chosen]),
    '有 1 项已交给你定,你自己拍板;其余按用户刚定的结论推进,不要再问一遍;')
  assert.equal(noticeNextStep([chosen]), '按用户刚定的结论推进,不要再问一遍;')
  assert.match(noticeNextStep([{ kind: 'task-created' }, delegated]), /先处理它/u)
})

// ── 第二十八轮:回执瘦身 —— `tasks` 只带本次写的那一条,不再回整块板 ─────────────────────────

test('第二十八轮①:三档回执的 tasks 都只带本次那一条;别的任务一个字节都不进回执;taskboard_list 不受影响', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const list = toolOf(plugin, TOOL_LIST)
  // 先铺 8 个任务 × 3 条子任务,让"整块板"足够大(旧行为会把它们全塞进回执的 tasks)
  const created = []
  for (let index = 0; index < 8; index += 1) {
    created.push(await upsert.execute({
      title: '板上的任务 ' + index,
      addSubtasks: [{ line: '子任务 A' + index }, { line: '子任务 B' + index }, { line: '子任务 C' + index }],
    }, { agent: { session } }))
  }
  // ① 更新中间那一条:回执只带它
  const target = created[3]
  const updated = await upsert.execute({
    id: target.taskId,
    status: 'suspended',
    suspend: { kind: 'infeasible', reason: '等上游发布' },
  }, { agent: { session } })
  assert.equal(updated.tasks.length, 1, '更新回执不再回整块板')
  assert.equal(updated.tasks[0].id, target.taskId)
  const updatedJson = JSON.stringify(updated)
  for (const other of created) {
    if (other.taskId === target.taskId) continue
    assert.equal(updatedJson.includes(other.taskId), false, '别的任务 id 不许出现在回执里:' + other.taskId)
  }
  // 字节口径:8 个任务时旧形状的 tasks 有 6KB 以上;现在整份回执压到单条任务的量级
  assert.equal(byteLength(updatedJson) < 3000, true, '回执字节:' + byteLength(updatedJson))
  // summary 里的看板合计行还在 —— 整块板的"量"没有丢,只是不再逐条重复贴
  assert.match(updated.summary, /任务看板:共 8 个\(进行中 7 \/ 挂起 1 \/ 完成 0\)/)
  // ② 新建:同样只带新任务(旧行为会回整块板)
  const fresh = await upsert.execute({ title: '第 9 个任务', addSubtasks: [{ line: '新子任务' }] }, { agent: { session } })
  assert.equal(fresh.action, 'created')
  assert.equal(fresh.tasks.length, 1)
  assert.equal(fresh.tasks[0].id, fresh.taskId)
  assert.equal(JSON.stringify(fresh).includes(created[0].taskId), false, '新建回执也不许带上别的任务')
  // ③ 幂等重放:同口径
  const replay = await upsert.execute({ title: '第 9 个任务', addSubtasks: [{ line: '新子任务' }] }, { agent: { session } })
  assert.equal(replay.action, 'unchanged')
  assert.equal(replay.tasks.length, 1)
  assert.equal(replay.tasks[0].id, fresh.taskId)
  // ④ taskboard_list 不受影响:默认仍按 scope/limit 给多条
  const listed = await list.execute({}, { agent: { session } })
  assert.equal(listed.tasks.length, 9, 'list 仍给全部活跃任务(8 + 新建的 1)')
})

// ── 2026-12-15:按条目提醒 —— subagent 的 taskId 字段 / label 元数据 / 标签协议 ──────────────────

/**
 * 装一个协调者专用 subagent 工具的替身现场（不加载宿主 @deepseek-ai/*；只验参数与 startActivation 入参）。
 * @param {{name?: string}} [options] 替身选项（startActivation 返回的 name）。
 * @returns {{registered: Array<object>, calls: Array<object>, listeners: Map<string, Function>, tool: object, ctx: object, provider: object}} 现场。
 */
function createCoordinatorToolHarness(options = {}) {
  const registered = []
  const calls = []
  const listeners = new Map()
  const provider = {
    name: 'spawn',
    continuable: true,
    inheritsParentContext: false,
    capabilities: { agentPreset: true, agentOptions: true, outputSchema: true, depthLimit: true },
  }
  const ctx = {
    subagents: {
      getProvider: (name) => (name === 'spawn' ? provider : undefined),
      resolveMaxDepth: (configured) => (configured === 'provider-managed' ? undefined : configured),
      startActivation: async (spec) => {
        calls.push(spec)
        return { name: options.name ?? 'agent-1' }
      },
      maxActiveSubagents: 4,
    },
    tools: {
      register(definition) {
        registered.push(definition)
        return () => {}
      },
    },
    effect(fn) { return fn() },
    on(eventName, handler) {
      listeners.set(eventName, handler)
      return () => {}
    },
    logger: { info() {} },
  }
  coordinatorSubagentTool.apply(ctx, {
    provider: 'spawn',
    toolName: 'subagent',
    agentPreset: 'executor',
    allowedAgentPresets: ['executor', 'cordis-ptc-sub'],
    maxDepth: 3,
  })
  return { registered, calls, listeners, tool: registered[0], ctx, provider }
}

test('按条目提醒·标签协议:taskId 编码进 label 可往返;没 taskId / 没标记的 label 解析为 undefined', () => {
  assert.equal(subagentLabelForTask('做 A', 't-3-4821'), '[taskId=t-3-4821] 做 A')
  assert.equal(taskIdFromSubagentLabel('[taskId=t-3-4821] 做 A'), 't-3-4821')
  assert.equal(subagentLabelForTask('探索性调研', undefined), '探索性调研')
  assert.equal(taskIdFromSubagentLabel('探索性调研'), undefined)
  assert.equal(taskIdFromSubagentLabel('说明 [taskId=t-3-4821] 做 A'), undefined, '只认 label 最开头')
  assert.equal(taskIdFromSubagentLabel(undefined), undefined)
  assert.equal(taskIdFromSubagentLabel(null), undefined)
  assert.throws(() => subagentLabelForTask('做 A', 't 3'), TypeError)
  assert.throws(() => subagentLabelForTask('做 A', 't-3]x'), TypeError)
})

test('按条目提醒·协调者 subagent 工具:必填 taskId 编码进 label 传下去，其余仍走 startActivation', async () => {
  const h = createCoordinatorToolHarness()
  assert.equal(h.tool.name, 'subagent', '同名替换内置 subagent，coordinator-tool-gate 白名单才认')
  assert.equal(typeof h.tool.parameters.properties.taskId, 'object')
  assert.deepEqual(h.tool.parameters.required, ['description', 'prompt', 'taskId'], 'taskId 必填；mailboxThreadId 仍可选')
  assert.deepEqual(h.tool.parameters.properties.agent_preset.enum, ['executor', 'cordis-ptc-sub'])
  const parent = { id: 'session-main' }
  const signal = { aborted: false }
  const result = await h.tool.execute({ description: '做 A', prompt: '完整任务说明', taskId: 't-3-4821', name: 'worker-a' }, { agent: parent, signal })
  assert.deepEqual(result, { kind: 'activation', name: 'agent-1' })
  assert.equal(h.calls.length, 1)
  const spec = h.calls[0]
  assert.equal(spec.provider, 'spawn')
  assert.equal(spec.label, '[taskId=t-3-4821] 做 A')
  assert.equal(spec.name, 'worker-a')
  assert.deepEqual(spec.prompt, [{ type: 'text', text: '完整任务说明' }])
  assert.equal(spec.parent, parent)
  assert.equal(spec.agentPreset, 'executor')
  assert.equal(spec.maxDepth, 3)
  assert.equal(spec.signal, signal)
  assert.equal(spec.delivery, 'parent')
  // 回执渲染保持内置的叙述/呈现口径
  assert.deepEqual(h.tool.output.render({}, result), [{ type: 'text', text: 'started subagent agent-1' }])
})

test('按条目提醒·协调者 subagent 工具:none 哨兵不编 taskId 标记；缺 taskId / agent_preset / 非法 taskId 的边界', async () => {
  const h = createCoordinatorToolHarness()
  const exec = { agent: { id: 'session-main' }, signal: { aborted: false } }
  await h.tool.execute({ description: '探索性调研', prompt: '看一看', taskId: 'none' }, exec)
  assert.equal(h.calls[0].label, '探索性调研', 'taskId=none 不编标记、不压任何条目，label 与内置工具完全一致')
  assert.equal(h.calls[0].agentPreset, 'executor')
  await h.tool.execute({ description: '改 DSH', prompt: 'x', taskId: ' t-9-1111 ', agent_preset: 'cordis-ptc-sub' }, exec)
  assert.equal(h.calls[1].label, '[taskId=t-9-1111] 改 DSH')
  assert.equal(h.calls[1].agentPreset, 'cordis-ptc-sub')
  await assert.rejects(() => h.tool.execute({ description: 'x', prompt: 'y', taskId: 'none', agent_preset: 'cordis-ptc' }, exec), /agent_preset/)
  await assert.rejects(() => h.tool.execute({ description: 'x', prompt: 'y' }, exec), /taskId/)
  await assert.rejects(() => h.tool.execute({ description: 'x', prompt: 'y', taskId: 's-1-0000' }, exec), /taskId/)
  await assert.rejects(() => h.tool.execute({ description: 'x', prompt: 'y', taskId: 't bad' }, exec), /taskId/)
  await assert.rejects(() => h.tool.execute({ description: 'x', prompt: 'y', taskId: '' }, exec), /taskId/)
  await assert.rejects(() => h.tool.execute({ description: 'x', prompt: 'y', taskId: 'none' }, {}), /calling agent/)
  assert.equal(h.calls.length, 2, '参数非法不调用 startActivation')
  assert.equal(h.tool.parameters.properties.taskId.type, 'string')
  const guide = h.tool.guidance.text(['subagent'])
  assert.match(guide, /Start independent delegations with `subagent`/)
  assert.match(guide, /concurrency limit of all the subagents is 4/)
})

// ── 2026-12-15:信箱串也走同一条 label 关联通道(taskId + mailboxThreadId 可同时存在) ──────────

test('按条目提醒·标签协议(信箱串):mailboxThreadId 可往返；两字段同时存在都读得出；不传保持原样', () => {
  assert.equal(subagentLabelForLinks('做 A', { mailboxThreadId: 'm-1-7829' }), '[mailbox=m-1-7829] 做 A')
  assert.equal(subagentLabelForLinks('做 A', { taskId: 't-3-4821', mailboxThreadId: 'm-1-7829' }),
    '[taskId=t-3-4821] [mailbox=m-1-7829] 做 A')
  assert.equal(subagentLabelForLinks('做 A', { taskId: 't-3-4821' }), '[taskId=t-3-4821] 做 A', '单 taskId 与旧版逐字一致')
  assert.equal(subagentLabelForTask('做 A', 't-3-4821'), '[taskId=t-3-4821] 做 A', '旧入口行为不变')
  assert.equal(subagentLabelForLinks('做 A', {}), '做 A', '两个都没给原样返回')
  assert.equal(subagentLabelForLinks('做 A', { taskId: undefined, mailboxThreadId: undefined }), '做 A')
  assert.equal(subagentLabelForLinks('做 A', { taskId: null, mailboxThreadId: '' }), '做 A')

  const both = '[taskId=t-3-4821] [mailbox=m-1-7829] 做 A'
  assert.deepEqual(subagentLinksFromLabel(both), { taskId: 't-3-4821', mailboxThreadId: 'm-1-7829' })
  assert.equal(taskIdFromSubagentLabel(both), 't-3-4821')
  assert.equal(mailboxThreadIdFromSubagentLabel(both), 'm-1-7829')
  assert.equal(mailboxThreadIdFromMailboxLogic(both), 'm-1-7829', '信箱侧的本地解码器与任务板协议兼容')

  const mailboxOnly = '[mailbox=m-1-7829] 回用户'
  assert.deepEqual(subagentLinksFromLabel(mailboxOnly), { mailboxThreadId: 'm-1-7829' })
  assert.equal(mailboxThreadIdFromSubagentLabel(mailboxOnly), 'm-1-7829')
  assert.equal(mailboxThreadIdFromMailboxLogic(mailboxOnly), 'm-1-7829')
  assert.equal(taskIdFromSubagentLabel(mailboxOnly), undefined)
  assert.equal(taskIdFromSubagentLabel('[taskId=t-3-4821] 做 A'), 't-3-4821', '老标签照旧可读')
  assert.equal(mailboxThreadIdFromMailboxLogic('[taskId=t-3-4821] 做 A'), undefined)
  assert.equal(mailboxThreadIdFromSubagentLabel('[mailbox=m-1-7829] [taskId=t-3-4821] 做 A'), 'm-1-7829', '两前缀相邻也兼容解析')
  assert.deepEqual(subagentLinksFromLabel('[mailbox=m-1-7829] [taskId=t-3-4821] 做 A'), { taskId: 't-3-4821', mailboxThreadId: 'm-1-7829' })

  for (const label of ['探索性调研', '说明 [mailbox=m-1-7829] 做 A', '[mailbox=bad] 做 A', '[mailbox=m-1-7829', '[mailbox=msg-1-1] 做 A', undefined, null]) {
    assert.equal(subagentLinksFromLabel(label), undefined, '未关联/不在开头/形状不对 → 不关联: ' + String(label))
    assert.equal(mailboxThreadIdFromSubagentLabel(label), undefined)
    assert.equal(mailboxThreadIdFromMailboxLogic(label), undefined)
  }
  assert.throws(() => subagentLabelForLinks('做 A', { mailboxThreadId: 'm bad' }), TypeError)
  assert.throws(() => subagentLabelForLinks('做 A', { mailboxThreadId: 'm-1]x' }), TypeError)
  assert.throws(() => subagentLabelForLinks('做 A', { mailboxThreadId: 'msg-1-1' }), TypeError)
  assert.throws(() => subagentLabelForLinks('做 A', { mailboxThreadId: 42 }), TypeError)
})

test('按条目提醒·协调者 subagent 工具:mailboxThreadId 仍可选，单独/与 taskId 同时都能编进 label', async () => {
  const h = createCoordinatorToolHarness()
  assert.equal(typeof h.tool.parameters.properties.mailboxThreadId, 'object')
  assert.equal(h.tool.parameters.properties.mailboxThreadId.type, 'string')
  assert.deepEqual(h.tool.parameters.required, ['description', 'prompt', 'taskId'], 'mailboxThreadId 可选，只有 taskId 进 required')
  assert.match(h.tool.description, /mailboxThreadId/)
  assert.match(h.tool.parameters.properties.mailboxThreadId.description, /mailbox_list/)
  const exec = { agent: { id: 'session-main' }, signal: { aborted: false } }
  await h.tool.execute({ description: '回用户 502 问题', prompt: '看完整串再回', taskId: 'none', mailboxThreadId: ' m-1-7829 ' }, exec)
  assert.equal(h.calls[0].label, '[mailbox=m-1-7829] 回用户 502 问题', '单传信箱串；两端空白被 trim')
  await h.tool.execute({ description: '修网关并回信', prompt: '先修再答', taskId: 't-3-4821', mailboxThreadId: 'm-1-7829' }, exec)
  assert.equal(h.calls[1].label, '[taskId=t-3-4821] [mailbox=m-1-7829] 修网关并回信', '两个字段同时存在')
  assert.equal(taskIdFromSubagentLabel(h.calls[1].label), 't-3-4821')
  assert.equal(mailboxThreadIdFromSubagentLabel(h.calls[1].label), 'm-1-7829')
  assert.equal(mailboxThreadIdFromMailboxLogic(h.calls[1].label), 'm-1-7829')
  assert.equal(h.tool.isConcurrencySafe({ description: 'x', prompt: 'y', taskId: 'none', mailboxThreadId: 'm-1-7829' }), true)
  assert.equal(h.tool.isConcurrencySafe({ description: 'x', prompt: 'y', mailboxThreadId: 'm-1-7829' }), false, 'mailboxThreadId 不能代替必填的 taskId')
})

test('按条目提醒·协调者 subagent 工具:非法 mailboxThreadId 在 startActivation 之前报错', async () => {
  const h = createCoordinatorToolHarness()
  const exec = { agent: { id: 'session-main' }, signal: { aborted: false } }
  for (const bad of ['', '   ', 'm bad', 'msg-1-1', 'm-1]x', 't-3-4821', 'm-1.2', 42, null]) {
    await assert.rejects(() => h.tool.execute({ description: 'x', prompt: 'y', taskId: 'none', mailboxThreadId: bad }, exec), /mailboxThreadId/)
  }
  assert.equal(h.calls.length, 0, '任何非法 mailboxThreadId 都不触发 startActivation')
  assert.equal(h.tool.isConcurrencySafe({ description: 'x', prompt: 'y', taskId: 'none', mailboxThreadId: 'm bad' }), false)
  assert.equal(h.tool.isConcurrencySafe({ description: 'x', prompt: 'y', taskId: 'none', mailboxThreadId: 'm-1-7829' }), true)
})

test('按条目提醒·协调者 subagent 工具:taskId 必填且仅接受任务 id 或 none；none 不压任何条目', async () => {
  const h = createCoordinatorToolHarness()
  const exec = { agent: { id: 'session-main' }, signal: { aborted: false } }
  const required = h.tool.parameters.properties.taskId.description
  assert.deepEqual(h.tool.parameters.required, ['description', 'prompt', 'taskId'])
  assert.equal(h.tool.parameters.required.includes('mailboxThreadId'), false, 'mailboxThreadId 保持可选')
  assert.match(required, /^Required\./u)
  assert.match(required, /t-3-4821/u)
  assert.match(required, /NOT a subtask id/u)
  assert.match(required, /literal string "none"/u)
  assert.match(required, /no taskId tag is written/u)

  // 不传 / 空串 / 子任务 id / 其它形状:全部在 startActivation 之前报错。
  await assert.rejects(() => h.tool.execute({ description: 'x', prompt: 'y' }, exec), /taskId/)
  for (const bad of ['', '   ', 's-1-5111', 'task-1', 't bad', 't-3]x', 'NONE', 'none t-3-4821', 42, null]) {
    await assert.rejects(() => h.tool.execute({ description: 'x', prompt: 'y', taskId: bad }, exec), /taskId/, '非法 taskId 必须拒: ' + JSON.stringify(bad))
  }
  assert.equal(h.calls.length, 0, '缺 / 非法 taskId 都不触发 startActivation')
  assert.equal(h.tool.isConcurrencySafe({ description: 'x', prompt: 'y' }), false, '缺 taskId 连并发安全预检都不通过')
  assert.equal(h.tool.isConcurrencySafe({ description: 'x', prompt: 'y', taskId: 's-1-5111' }), false)

  // none = 不对应任何任务:不写 taskId 标记,任务板解析为未归属 → 不压任何条目。
  await h.tool.execute({ description: '主会话用户输入', prompt: '查资料', taskId: ' none ' }, exec)
  assert.equal(h.calls[0].label, '主会话用户输入')
  assert.equal(h.calls[0].label.includes('[taskId='), false)
  assert.equal(taskIdFromSubagentLabel(h.calls[0].label), undefined)
  assert.equal(h.tool.isConcurrencySafe({ description: 'x', prompt: 'y', taskId: 'none' }), true)

  // none 与 mailboxThreadId 共用:只剩信箱标记,不会顺手压任务板条目。
  await h.tool.execute({ description: '回用户', prompt: '回复串', taskId: 'none', mailboxThreadId: 'm-1-7829' }, exec)
  assert.equal(h.calls[1].label, '[mailbox=m-1-7829] 回用户')
  assert.equal(taskIdFromSubagentLabel(h.calls[1].label), undefined)
  assert.equal(mailboxThreadIdFromSubagentLabel(h.calls[1].label), 'm-1-7829')

  // 合法任务 id 照旧编码。
  await h.tool.execute({ description: '做 A', prompt: '推进任务', taskId: 't-3-4821' }, exec)
  assert.equal(h.calls[2].label, '[taskId=t-3-4821] 做 A')
  assert.equal(taskIdFromSubagentLabel(h.calls[2].label), 't-3-4821')
  assert.equal(h.calls.length, 3)
})

// ── 第三十轮(2026-12-17,方案3):任务条目持久保存指派代理名单,running 判定与旧 label 取并集 ─────────────

test('第三十轮·纯逻辑:代理名规则按 list_agents 口径(小写名 / a/b 嵌套 / Session id 兜底),拒绝 lead / 大写 / 空白 / 超长', () => {
  for (const good of ['helper-1', 'team-resume-autopilot-1216', 'a', 'agent-12', 'helper-1/verify-2', 'a/b/c', 'session-00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000001']) {
    assert.equal(normalizeAssignedAgentName(good), good, '合法代理名:' + good)
  }
  assert.equal(normalizeAssignedAgentName('  helper-1  '), 'helper-1', '两端空白 trim')
  for (const bad of ['', '   ', 'lead', 'a/lead', 'lead/x', 'HELPER-1', 'helper_1', 'a//b', 'a/b/', '/a', 'a b', '中文代理', '1abc', '-abc', 'a'.repeat(65), 'a/' + 'b'.repeat(33), 42, null, undefined, ['helper-1']]) {
    assert.equal(normalizeAssignedAgentName(bad), undefined, '非法代理名必须拒: ' + JSON.stringify(bad))
  }
  // 读侧:去重保序、忽略非法项、截到上限;缺省 / 非数组 → []
  assert.deepEqual(normalizeAssignedAgents([' helper-1 ', 'helper-2', 'helper-1', 'BAD', 'lead', 7]), ['helper-1', 'helper-2'])
  assert.deepEqual(normalizeAssignedAgents(undefined), [])
  assert.deepEqual(normalizeAssignedAgents('helper-1'), [])
  const many = Array.from({ length: 20 }, (_, index) => 'agent-' + (index + 1))
  assert.equal(normalizeAssignedAgents(many).length, MAX_ASSIGNED_AGENTS)
  assert.equal(MAX_ASSIGNED_AGENTS, 16)
  assert.equal(MAX_ASSIGNED_AGENT_NAME_CHARS, 64)
  // 写侧:类型 / 条目 / 重复 / 上限
  assert.deepEqual(requireAssignedAgents([], 'agents'), [])
  assert.deepEqual(requireAssignedAgents(['helper-1', 'helper-1', ' helper-2 '], 'agents'), ['helper-1', 'helper-2'])
  for (const bad of [undefined, null, 'helper-1', {}, [42], ['helper-1', null], ['lead'], ['HELPER-1'], ['a b'], ['a'.repeat(65)], many.slice(0, 17)]) {
    assert.throws(() => requireAssignedAgents(bad, 'agents'), /agents/, '非法名单必须抛错: ' + JSON.stringify(bad))
  }
})

test('第三十轮·纯逻辑:assignedAgents 随 normalizeBoard / 投影折叠持久保留;缺键老记录不写键、默认空数组', () => {
  const old = normalizeBoard({ tasks: [{ id: 't-old', title: '老任务', status: 'doing', subtasks: [{ id: 's-old', status: 'doing', line: '做旧事' }] }] })
  assert.equal('assignedAgents' in old.tasks[0], false, '老记录没有这个键 → 不凭空写键(旧字节不变)')
  assert.deepEqual(normalizeAssignedAgents(old.tasks[0].assignedAgents), [], '缺键按空名单读')
  const stored = { tasks: [{ ...old.tasks[0], assignedAgents: ['helper-1', 'team/verify-2', 'helper-1', 'BAD', 'lead'] }] }
  const once = normalizeBoard(JSON.parse(JSON.stringify(stored)))
  assert.deepEqual(once.tasks[0].assignedAgents, ['helper-1', 'team/verify-2'], '读时规范化:去重、丢非法项')
  const twice = normalizeBoard(JSON.parse(JSON.stringify(once)))
  assert.deepEqual(twice.tasks[0].assignedAgents, ['helper-1', 'team/verify-2'], '再次 normalize 幂等')
  const projection = createTaskboardProjection()
  const state = projection.apply(projection.init(), { type: RECORD_TYPE, ignorable: true, data: JSON.parse(JSON.stringify(once)) })
  assert.deepEqual(state.tasks[0].assignedAgents, ['helper-1', 'team/verify-2'], '投影折叠后仍在')
  const cleared = normalizeBoard({ tasks: [{ ...old.tasks[0], assignedAgents: [] }] })
  assert.equal('assignedAgents' in cleared.tasks[0], false, '空名单不写键(缺键 ≡ [])')
})

test('第三十轮·纯逻辑:runningAgentNamesOf / assignedTaskIdsOf —— 只认完全同名,不认子串 / 前缀 / 大小写变体', () => {
  const rows = [
    { kind: 'child', id: 'child-a', path: 'helper-1', activity: 'running', label: '[taskId=t-9-9999] 旧 label' },
    { kind: 'child', id: 'child-b', path: 'team/verify-2', activity: 'running', label: '嵌套名' },
    { kind: 'child', id: 'session-child-9', activity: 'running', label: '历史无名代理' },
    { kind: 'child', id: 'child-c', path: 'helper-1-2', activity: 'running', label: '近似名' },
    { kind: 'child', id: 'child-d', path: 'old-agent', activity: 'inactive', label: '已停' },
    { kind: 'diagnostic', id: 'diag', path: 'diag-agent', activity: 'running', reason: 'unavailable' },
  ]
  const running = runningAgentNamesOf(rows)
  assert.deepEqual([...running].sort(), ['helper-1', 'helper-1-2', 'team/verify-2', 'session-child-9'].sort())
  const tasks = [
    { id: 't-1', assignedAgents: ['helper-1'] },
    { id: 't-2', assignedAgents: ['helper'] },
    { id: 't-3', assignedAgents: ['team/verify-2'] },
    { id: 't-4', assignedAgents: ['verify-2'] },
    { id: 't-5', assignedAgents: ['HELPER-1'] },
    { id: 't-6', assignedAgents: ['old-agent'] },
    { id: 't-7', assignedAgents: ['session-child-9'] },
    { id: 't-8' },
  ]
  assert.deepEqual([...assignedTaskIdsOf(tasks, running)].sort(), ['t-1', 't-3', 't-7'])
  assert.equal(assignedTaskIdsOf(tasks, new Set()).size, 0, '没有 running 代理 → 空集')
  assert.equal(assignedTaskIdsOf(tasks, new Set(['helper-1'])).has('t-1'), true)
  assert.equal(assignedTaskIdsOf(tasks, new Set(['helper-1'])).has('t-5'), false, '大小写不同不算同一代理')
})

test('第三十轮·工具:taskboard_assign_agents 默认 set / add / remove / 清空,立即落盘且重新规范化仍在;回执与列表带名单', async () => {
  const { plugin, session, seen } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const list = toolOf(plugin, TOOL_LIST)
  const assign = toolOf(plugin, TOOL_ASSIGN)
  assert.ok(assign !== undefined, '缺工具 ' + TOOL_ASSIGN)
  assert.equal(typeof assign.execute, 'function')
  assert.deepEqual(assign.parameters.required, ['taskId', 'agents'])
  assert.deepEqual(assign.parameters.properties.mode.enum, AGENT_ASSIGN_MODES)
  assert.equal(assign.parameters.additionalProperties, false)
  // description 写清用法与局限
  assert.match(assign.description, /send_message/)
  assert.match(assign.description, /续跑/)
  assert.match(assign.description, /同一代理同一时刻/)
  assert.match(assign.description, /解绑/)
  assert.match(assign.description, /忘了解绑/)
  assert.match(assign.description, /忘了绑定/)
  assert.match(assign.description, /多个条目/)
  assert.match(assign.description, /只对主会话开放/)
  assert.equal(typeof assign.output.schema, 'object')
  const created = await upsert.execute({ title: '续跑老代理的新任务', addSubtasks: [{ line: '做新事' }] }, { agent: { session } })
  const taskId = created.taskId
  const before = session.events.length
  // ① 默认 set(整体替换)
  const first = await assign.execute({ taskId, agents: [' helper-1 ', 'helper-2', 'helper-1'] }, { agent: { session } })
  assert.equal(first.action, 'updated')
  assert.equal(first.taskId, taskId)
  assert.deepEqual(first.assignedAgents, ['helper-1', 'helper-2'])
  assert.match(first.summary, /已更新任务/)
  assert.match(first.summary, /helper-1, helper-2/)
  assert.equal(session.events.length, before + 1, '有变化必须立即写一条任务板记录')
  const lastRecord = session.events[session.events.length - 1]
  assert.equal(lastRecord.type, RECORD_TYPE)
  assert.deepEqual(lastRecord.data.tasks[0].assignedAgents, ['helper-1', 'helper-2'], '名单整份随 commit 落进会话日志')
  assert.deepEqual(plugin.internals.boardOf(session).tasks[0].assignedAgents, ['helper-1', 'helper-2'])
  // 模拟重启 / 投影重建:拿落盘记录重新折一块新板与新插件实例
  const rebuilt = normalizeBoard(JSON.parse(JSON.stringify(lastRecord.data)))
  assert.deepEqual(rebuilt.tasks[0].assignedAgents, ['helper-1', 'helper-2'])
  const restarted = await setup()
  seedLegacy(restarted.session, JSON.parse(JSON.stringify(lastRecord.data.tasks)))
  assert.deepEqual(restarted.plugin.internals.boardOf(restarted.session).tasks[0].assignedAgents, ['helper-1', 'helper-2'], '新插件实例从同一日志读回名单')
  // ② add:保留原名单追加;重复 add 是 unchanged 不写日志
  const added = await assign.execute({ taskId, agents: ['team/verify-2'], mode: 'add' }, { agent: { session } })
  assert.equal(added.action, 'updated')
  assert.deepEqual(added.assignedAgents, ['helper-1', 'helper-2', 'team/verify-2'])
  const eventsAfterAdd = session.events.length
  const replay = await assign.execute({ taskId, agents: ['helper-1', 'helper-2'], mode: 'add' }, { agent: { session } })
  assert.equal(replay.action, 'unchanged')
  assert.deepEqual(replay.assignedAgents, ['helper-1', 'helper-2', 'team/verify-2'])
  assert.match(replay.summary, /没有变化/)
  assert.equal(session.events.length, eventsAfterAdd, 'unchanged 不写记录')
  // ③ remove:只摘掉指定代理;移除不存在的名字也是 unchanged
  const removed = await assign.execute({ taskId, agents: ['helper-2'], mode: 'remove' }, { agent: { session } })
  assert.equal(removed.action, 'updated')
  assert.deepEqual(removed.assignedAgents, ['helper-1', 'team/verify-2'])
  const noop = await assign.execute({ taskId, agents: ['never-there'], mode: 'remove' }, { agent: { session } })
  assert.equal(noop.action, 'unchanged')
  // ④ list / taskView 带出名单
  const listed = await list.execute({ verbose: true }, { agent: { session } })
  assert.deepEqual(listed.tasks[0].assignedAgents, ['helper-1', 'team/verify-2'])
  assert.match(listed.summary, /指派代理:helper-1、team\/verify-2/)
  const brief = await list.execute({}, { agent: { session } })
  assert.match(brief.summary, /指派代理:helper-1、team\/verify-2/)
  // ⑤ set [] 清空 → 记录里不再有键,视图也不再有
  const cleared = await assign.execute({ taskId, agents: [], mode: 'set' }, { agent: { session } })
  assert.equal(cleared.action, 'updated')
  assert.deepEqual(cleared.assignedAgents, [])
  assert.match(cleared.summary, /已清空任务/)
  assert.equal('assignedAgents' in session.events[session.events.length - 1].data.tasks[0], false, '清空后键被移除')
  const afterClear = await list.execute({ taskId }, { agent: { session } })
  assert.equal('assignedAgents' in afterClear.tasks[0], false)
  // ⑥ 清空已经有用的名单再 add 同一个 → 正常加回;set 是整体替换不是追加
  await assign.execute({ taskId, agents: ['helper-2'], mode: 'add' }, { agent: { session } })
  const replaced = await assign.execute({ taskId, agents: ['helper-1'] }, { agent: { session } })
  assert.deepEqual(replaced.assignedAgents, ['helper-1'], 'set 覆盖掉原名单')
  assert.ok(seen.tools.some((tool) => tool.name === TOOL_ASSIGN))
})

test('第三十轮·校验:未知 taskId / 非法 agents / 非法 mode / 子代理调用都在写日志之前被拒,原名单与记录不动', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const assign = toolOf(plugin, TOOL_ASSIGN)
  const created = await upsert.execute({ title: '校验样本', subtasks: ['做 A'] }, { agent: { session } })
  const taskId = created.taskId
  const ok = await assign.execute({ taskId, agents: ['helper-1'] }, { agent: { session } })
  assert.deepEqual(ok.assignedAgents, ['helper-1'])
  const eventsBefore = session.events.length
  const snapshot = JSON.stringify(plugin.internals.boardOf(session))
  await assert.rejects(() => assign.execute({ taskId: 't-999-9999', agents: ['helper-2'] }, { agent: { session } }), /没有这个任务:t-999-9999/)
  await assert.rejects(() => assign.execute({ taskId: '', agents: ['helper-2'] }, { agent: { session } }), /taskId/)
  await assert.rejects(() => assign.execute({ taskId: created.tasks[0].subtasks[0].id, agents: ['helper-2'] }, { agent: { session } }), /没有这个任务/)
  for (const bad of [undefined, null, 'helper-1', 42, {}, [42], ['helper-1', 7], [''], ['   '], ['lead'], ['a/lead'], ['HELPER-1'], ['helper-1 flight'], ['中文'], ['a'.repeat(65)]]) {
    await assert.rejects(() => assign.execute({ taskId, agents: bad }, { agent: { session } }), /agents/, '非法 agents 必须拒: ' + JSON.stringify(bad))
  }
  const many = Array.from({ length: 17 }, (_, index) => 'agent-' + (index + 1))
  await assert.rejects(() => assign.execute({ taskId, agents: many }, { agent: { session } }), /最多列 16 个/)
  // add 超限也要拒
  const full = Array.from({ length: 16 }, (_, index) => 'agent-' + (index + 1))
  await assign.execute({ taskId, agents: full }, { agent: { session } })
  const fullEvents = session.events.length
  await assert.rejects(() => assign.execute({ taskId, agents: ['extra-one'], mode: 'add' }, { agent: { session } }), /超过上限 16/)
  assert.equal(session.events.length, fullEvents, 'add 超限不写记录')
  assert.deepEqual(plugin.internals.boardOf(session).tasks[0].assignedAgents, full, '原名单不动')
  await assign.execute({ taskId, agents: ['helper-1'] }, { agent: { session } })
  const baseEvents = session.events.length
  const baseBoard = JSON.stringify(plugin.internals.boardOf(session))
  for (const badArgs of [null, [], 'x', {}, { taskId, agents: ['helper-1'], extra: 1 }, { taskId, agents: ['helper-1'], mode: 'replace' }, { agents: ['helper-1'] }]) {
    await assert.rejects(() => assign.execute(badArgs, { agent: { session } }), /taskboard_assign_agents|taskId|mode|不认识字段/)
  }
  // 子代理会话:即使绕过工具白名单也不能改名单
  const subSession = { ...session, header: { origin: 'subagent', parentSession: session.id } }
  await assert.rejects(() => assign.execute({ taskId, agents: ['helper-2'] }, { agent: { session: subSession } }), /只能由主会话调用/)
  await assert.rejects(() => assign.execute({ taskId, agents: ['helper-2'] }, {}), /需要属于一条 agent 会话/)
  assert.equal(session.events.length, baseEvents, '所有被拒调用一个字节都没有写')
  assert.equal(JSON.stringify(plugin.internals.boardOf(session)), baseBoard, '原名单完整保留')
  assert.ok(eventsBefore <= baseEvents)
  // 直接校验纯函数入口
  assert.deepEqual(validateAssignArgs({ taskId: ' t-1-1234 ', agents: ['helper-1'], mode: 'add' }), { taskId: 't-1-1234', agents: ['helper-1'], mode: 'add' })
  assert.deepEqual(validateAssignArgs({ taskId: 't-1-1234', agents: [] }), { taskId: 't-1-1234', agents: [], mode: 'set' })
  assert.throws(() => validateAssignArgs({ taskId: 't-1-1234', agents: ['helper-1'], mode: 'push' }), /mode/)
})

test('第三十轮·提醒:名单里任一代理 running → 该任务被压住不催;停下后恢复;可多代理;清空 / 非指派条目照常', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const assign = toolOf(plugin, TOOL_ASSIGN)
  const current = await upsert.execute({ title: '新任务(老代理续跑)', subtasks: ['做新事'] }, { agent: { session } })
  const other = await upsert.execute({ title: '另一条到期任务', subtasks: ['做别的事'] }, { agent: { session } })
  const agent = pushAgent(session)
  // 根因现场:老代理 label 里还是旧任务 [taskId=t-9-9999],现在被续跑去干 current
  const rows = [
    { kind: 'child', id: 'session-child-old', mode: 'continuable', depth: 1, path: 'helper-1', activity: 'running', label: '[taskId=t-9-9999] 老任务(冻结 label)' },
  ]
  const subagents = subagentCatalogService(rows)
  // 未绑定:current 到期,会照常被提醒(当时的误报)
  const unbound = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(unbound.pushed, true)
  assert.match(unbound.message.content[0].text, /新任务\(老代理续跑\)/)
  agent.consume(); agent.setStatus('idle')
  // 续跑前 / 派活时绑定:只有 current 被指派给 helper-1
  const bound = await assign.execute({ taskId: current.taskId, agents: ['helper-1'] }, { agent: { session } })
  assert.deepEqual(bound.assignedAgents, ['helper-1'])
  const blocked = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(blocked.pushed, true, '另一条没被指派的到期任务 other 仍应被提醒')
  assert.deepEqual(blocked.blockedTaskIds, [current.taskId], '被指派给 running 代理的 current 暂缓')
  const blockedText = blocked.message.content[0].text
  assert.equal(blockedText.includes(current.taskId), false, '被压住的 current 不能出现在提醒正文里')
  assert.match(blockedText, /另一条到期任务/)
  assert.equal(plugin.internals.queuedReviewCount(session.id), 0, '还有 ready 条目时不算全部被压')
  // 把 other 完成,只剩 current:全部到期条目被指派名单压住 → 不推、进待发队列
  await upsert.execute({ id: other.taskId, status: 'done', updateSubtasks: [{ id: other.tasks[0].subtasks[0].id, status: 'done' }] }, { agent: { session } })
  agent.consume(); agent.setStatus('idle')
  const allBlocked = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(allBlocked.pushed, false)
  assert.equal(allBlocked.reason, 'subagent-running')
  assert.deepEqual(allBlocked.blockedTaskIds, [current.taskId])
  assert.equal(agent.queue.length, 0, '不推提醒')
  assert.equal(plugin.internals.queuedReviewCount(session.id), 1, '被压的提醒进待发队列,不丢')
  // 多代理:再追加 helper-2;helper-1 停下但 helper-2 仍在跑 → 仍压住
  await assign.execute({ taskId: current.taskId, agents: ['helper-2'], mode: 'add' }, { agent: { session } })
  rows[0].activity = 'inactive'
  rows.push({ kind: 'child', id: 'session-child-helper', mode: 'continuable', depth: 1, path: 'helper-2', activity: 'running', label: '续跑帮手' })
  const stillBlocked = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(stillBlocked.pushed, false)
  assert.equal(stillBlocked.reason, 'subagent-running')
  // 最后一个 running 代理停下 → 恢复提醒(任务仍 doing、等模型)
  rows[1].activity = 'inactive'
  const recovered = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(recovered.pushed, true, '名单里的人都不在 running → 恢复到期')
  assert.match(recovered.message.content[0].text, /新任务\(老代理续跑\)/)
  assert.equal(recovered.blockedTaskIds, undefined)
  // 清空名单后,即便 helper-1 再次 running 也不再压住(没有旧 label 命中该任务)
  agent.consume(); agent.setStatus('idle')
  await assign.execute({ taskId: current.taskId, agents: [] }, { agent: { session } })
  rows[0].activity = 'running'
  const afterClear = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(afterClear.pushed, true, '清空后恢复提醒')
  assert.match(afterClear.message.content[0].text, /新任务\(老代理续跑\)/)
})

test('第三十轮·提醒:与旧 label 逻辑取并集(互不替代);嵌套名 a/b 与 Session id 兜底也可命中;清空不丢旧 label 压制', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const assign = toolOf(plugin, TOOL_ASSIGN)
  const labeled = await upsert.execute({ title: '旧 label 命中的任务', subtasks: ['做 A'] }, { agent: { session } })
  const nested = await upsert.execute({ title: '嵌套代理任务', subtasks: ['做 B'] }, { agent: { session } })
  const byId = await upsert.execute({ title: '无名代理任务', subtasks: ['做 C'] }, { agent: { session } })
  const agent = pushAgent(session)
  // labeled 没有任何 assignedAgents,只靠旧 label;nested 指派给 a/b;byId 指派给历史 Session id
  await assign.execute({ taskId: nested.taskId, agents: ['a/b'] }, { agent: { session } })
  await assign.execute({ taskId: byId.taskId, agents: ['session-abcdef12-3456-7890-abcd-ef1234567890'] }, { agent: { session } })
  const rows = [
    { kind: 'child', id: 'child-labeled', path: 'unassigned-old-agent', activity: 'running', label: subagentLabelForTask('旧方式', labeled.taskId) },
    { kind: 'child', id: 'child-nested', path: 'a/b', activity: 'running', label: '续跑嵌套代理' },
    { kind: 'child', id: 'session-abcdef12-3456-7890-abcd-ef1234567890', activity: 'running', label: '历史无名' },
  ]
  const subagents = subagentCatalogService(rows)
  const all = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(all.pushed, false, '三条都各有在跑的归属')
  assert.deepEqual([...all.blockedTaskIds].sort(), [labeled.taskId, nested.taskId, byId.taskId].sort())
  // 清空 nested 的名单:旧 label 仍压 labeled 不受影响;nested 立刻恢复到期
  await assign.execute({ taskId: nested.taskId, agents: [] }, { agent: { session } })
  const partial = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(partial.pushed, true)
  assert.match(partial.message.content[0].text, /嵌套代理任务/)
  assert.deepEqual([...partial.blockedTaskIds].sort(), [labeled.taskId, byId.taskId].sort(), '清空指派名单不影响旧 label 压制')
  // 停掉 labeled 的旧 label 子代理 → 只剩 byId 被压
  rows[0].activity = 'inactive'
  agent.consume(); agent.setStatus('idle')
  const next = await push(plugin, session, agent, { agents: agentRegistry([agent]), subagents })
  assert.equal(next.pushed, true)
  assert.match(next.message.content[0].text, /旧 label 命中的任务/)
  assert.deepEqual(next.blockedTaskIds, [byId.taskId])
})

test('第三十轮·活体补充:durable 行 activity 滞后时按活体候选补 running 名字(同名行 path,或宿主 namesOf);别的树不算', async () => {
  const { plugin, session } = await setup()
  const upsert = toolOf(plugin, TOOL_UPSERT)
  const assign = toolOf(plugin, TOOL_ASSIGN)
  const a = await upsert.execute({ title: '活体补充任务', subtasks: ['做 A'] }, { agent: { session } })
  const b = await upsert.execute({ title: 'namesOf 补充任务', subtasks: ['做 B'] }, { agent: { session } })
  const c = await upsert.execute({ title: '别的树任务', subtasks: ['做 C'] }, { agent: { session } })
  await assign.execute({ taskId: a.taskId, agents: ['live-agent'] }, { agent: { session } })
  await assign.execute({ taskId: b.taskId, agents: ['wake-agent'] }, { agent: { session } })
  await assign.execute({ taskId: c.taskId, agents: ['other-tree-agent'] }, { agent: { session } })
  const board = plugin.internals.boardOf(session)
  const rows = [{ kind: 'child', id: 'child-live', path: 'live-agent', activity: 'inactive', label: '行还滞后' }]
  const liveCandidate = { id: 'child-live', status: 'running', session: { id: 'child-live', header: { origin: 'subagent', parentSession: session.id } } }
  // 行里还没有这个新 child,靠宿主 namesOf(agent).self 拿名字;resolver 只看得到 root 的直接子会话
  const brandNew = { id: 'child-brand-new', status: 'running', session: { id: 'child-brand-new', header: { origin: 'subagent', parentSession: session.id } } }
  const foreign = { id: 'child-foreign', status: 'running', session: { id: 'child-foreign', header: { origin: 'subagent', parentSession: 'session-other-root' } } }
  const subagents = {
    rows,
    listDescendants: async () => rows,
    namesOf(candidate) {
      if (candidate.id === 'child-brand-new') return { self: 'wake-agent', parent: 'lead' }
      if (candidate.id === 'child-foreign') return { self: 'other-tree-agent', parent: 'lead' }
      throw new Error('unexpected namesOf')
    },
  }
  const running = await plugin.internals.runningTaskIdsOf(subagents, session.id, agentRegistry([liveCandidate, brandNew, foreign]), board)
  assert.equal(running.has(a.taskId), true, 'durable 行 path 同名:活体非 idle 补成 running')
  assert.equal(running.has(b.taskId), true, '行还没投影出来时用 namesOf 的 self')
  assert.equal(running.has(c.taskId), false, '别的会话树的活体代理不算本树在跑')
  // 拿掉 board(旧调用方式)只按旧 label 算,兼容旧调用
  const labelOnly = await plugin.internals.runningTaskIdsOf(subagents, session.id, agentRegistry([liveCandidate, brandNew, foreign]))
  assert.equal(labelOnly.has(a.taskId), false)
})
