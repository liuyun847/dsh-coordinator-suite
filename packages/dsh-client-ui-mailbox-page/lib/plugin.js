/**
 * 信箱的**宿主主体**(除本包内的相对 import 外不引任何宿主包 —— 宿主依赖由 index.js 注入)。
 *
 * 五个零件,每个都抄本机已有的先例(dsh-host-taskboard 是最近的参照物):
 *   1. **状态**:写进会话日志的 plugin record 'plugin:mailbox/threads'(整块信箱),
 *      再由 mailbox 会话投影折叠 —— 与任务板同一个手法:随会话走、随 fork 继承、跨重启重建、模型经工具可读。
 *   2. **写通道**:'/api/mailbox/write' 同源 Fetch 路由(ctx.inject(['connection']) 下 connection.fetch.register),
 *      浏览器「信箱」页走这条。每个 POST 都要过 checkPageRequest(页面标记头 + 同源校验)。
 *   3. **输入转发**:用户在信箱里发的每条消息**整段**转发给主会话 —— agent/pre-step 兜底 + 直接
 *      agent.followup 送达,content 里除 text 还按粘贴顺序挂上图片内容块(原图引用),
 *      与用户在对话里直接贴图同构,所以模型真的"看得见"那张图。
 *   4. **回复**:模型经 mailbox_reply 往指定串追加一条 model 消息,页面靠投影帧自动刷新。
 *   5. **未回复提醒**(2026-12-15 起按串粒度,抄任务板按条目口径):
 *      主会话已停止且存在"用户在等回复"的串(派生态,见 mailbox.js 的 isUnreplied)时,
 *      逐串看 label 带 [mailbox=<threadId>] 的关联子代理:名下有在跑的就暂缓该串,没有就进入 due。
 *      全被压才入队暂缓;部分放行就推 ready 的串;没关联任何串的在跑子代理不压任何串。
 *      推一条唤醒会话;本轮结束又空闲时再判 —— 只要还成立就一直推(无次数上限、无"信箱没变"抑制),
 *      推到每个串被回复或被用户标为已结为止。唯一抑制是"队列里已有一条未消费的提醒"。
 *
 * 工具面五个:list(列/搜)、read(读整串)、reply(回复)、2026-12-17 起主会话有条件用的 mailbox_create_thread(归档),以及
 * 同日的 mailbox_assign_agents(给串持久保存「指派代理」名单,仅主会话可调;提醒判定把名单里当前 running 的代理也算作在跑,
 * 与旧 label [mailbox=…] 取并集)。mailbox_create_thread 不是"模型主动开串提问":只把主会话里**已经答完**的
 * 「用户输入 + 回复」原样归档成新串(末条是回复、不欠回复、不转发/不唤醒自己);普通的新话题提问仍只能由用户在页面上开串。
 *
 * 工具定义是**裸 JSON Schema** 而不是 defineTool(...):defineTool 的参数 DSL 来自
 * @deepseek-ai/dsh-tools,而本包要在纯 node 下可单测(profile 里解析不到那个包)。工具注册表
 * 只要求 name / description / parameters(JSON Schema) / output{schema, render} / execute,
 * 这正是 defineTool 最终产出的形状;代价是参数校验得自己做。
 */

import { createHash } from 'node:crypto'

/**
 * **缓存键透传**:宿主的挂载点是 lib/index.js(可能带 ?v=),那一段只给 index.js 破缓存 ——
 * 本文件再把它带到 mailbox.js / projection.js,否则"改了 mailbox.js、重组合后还是旧文案"。
 * 纯 node(单测/自检)直接 import 本文件时查询串为空,下层就是 './mailbox.js' 本身,
 * 与测试里的静态 import 是同一个模块实例(不会出现两份常量或两个错误类)。
 */
const CACHE_QUERY = new URL(import.meta.url).search

/** mailbox.js 的实际加载 URL(排障用)。 */
export const MAILBOX_MODULE_HREF = new URL('./mailbox.js' + CACHE_QUERY, import.meta.url).href

/** projection.js 的实际加载 URL(排障用)。 */
export const PROJECTION_MODULE_HREF = new URL('./projection.js' + CACHE_QUERY, import.meta.url).href

const {
  AGENT_ASSIGN_MODES,
  DEFAULT_LIST_LIMIT,
  DETAIL_LINE_PREFIX,
  DUPLICATE_REPLY_WINDOW_MS,
  IMAGE_MEDIA_TYPES,
  LIST_SCOPES,
  MAIN_ARCHIVE_SOURCE,
  MAX_ARCHIVE_ITEMS,
  MAX_ASSIGNED_AGENT_NAME_CHARS,
  MAX_ASSIGNED_AGENTS,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_LIST_LIMIT,
  MAX_MESSAGE_CHARS,
  MAX_MESSAGES,
  MAX_THREADS,
  RECORD_TYPE,
  ROLE_LABELS,
  STATUS_LABELS,
  appendMessage,
  assignThreadAgents,
  assignedThreadIdsOf,
  createArchivedThread,
  createThread,
  displayTitleOf,
  describeBoard,
  describeMessagesLines,
  describeThreadLines,
  emptyBoard,
  fallbackTitleOf,
  findArchivedByHash,
  findThread,
  formatTime,
  isMainArchivedThread,
  isUnreplied,
  mailboxThreadIdFromSubagentLabel,
  normalizeAssignedAgents,
  normalizeBoard,
  normalizeImageRef,
  noticeImageLines,
  noticeImageRefs,
  noticeSummary,
  noticeText,
  orderThreads,
  pruneDuplicateReplies,
  requireAssignedAgents,
  requireMessageText,
  requireSubjectInput,
  reviewNow,
  reminderText,
  runningAgentNamesOf,
  requireImages,
  searchThreads,
  settleStaleTitles,
  setThreadStatus,
  setThreadTitle,
  sniffImageMediaType,
  summarize,
  threadView,
  TITLE_SOURCES,
  unrepliedThreads,
} = await import(MAILBOX_MODULE_HREF)

const { PROJECTION_KEY, createMailboxProjection } = await import(PROJECTION_MODULE_HREF)

export { PROJECTION_KEY }

/** title-log.js 的实际加载 URL(排障用;缓存键透传同 mailbox.js)。 */
export const TITLE_LOG_MODULE_HREF = new URL('./title-log.js' + CACHE_QUERY, import.meta.url).href

/**
 * 标题生成的**落盘日志**(照任务板 lib/title-log.js:宿主 logger 在本机不落盘,
 * 失败原因必须有自己拥有的文件;文件名 <profile>/logs/mailbox-title.log)。
 * 它自己吞掉所有异常,所以这里不需要 try —— 日志坏掉绝不能影响建串。
 */
const { currentTitleLogPath, logTitleEvent } = await import(TITLE_LOG_MODULE_HREF)

/** 插件名(Cordis 模块插件的 name 字段)。 */
export const name = 'mailbox'

/** 本插件不强制依赖任何服务(全部走 ctx.inject,缺席时对应能力自动降级)。 */
export const inject = []

/** 页面写通道(只接受页面请求:带 x-mailbox-client 头 + 同源)。 */
export const ROUTE_PATH = '/api/mailbox/write'

/** 图片通道(POST 存图 / GET 取图)。 */
export const ATTACHMENT_PATH = '/api/mailbox/attachment'

/** 页面标记头(与任务板 x-taskboard-client 同一个手法,名字各自独立)。 */
export const PAGE_CLIENT_HEADER = 'x-mailbox-client'

/** 页面标记头的值。 */
export const PAGE_MARKER = 'page'

/** 图片路由的请求体模式(GET 也走这条路由,streaming 会让连接层给 GET 塞请求体 → 一律 400)。 */
export const ATTACHMENT_ROUTE_REQUEST_BODY = 'buffered'

/** 写通道支持的操作(白名单;任何别的 op 一律 400)。 */
export const ROUTE_OPS = ['create-thread', 'append-message', 'close-thread', 'reopen-thread']

/** 模型侧工具名。 */
export const TOOL_LIST = 'mailbox_list'
export const TOOL_READ = 'mailbox_read'
export const TOOL_REPLY = 'mailbox_reply'
/** 2026-12-17:主会话把已答完的问答归档成新串(仅主会话;子代理会被 execute 拒掉)。 */
export const TOOL_CREATE = 'mailbox_create_thread'
/** 2026-12-17(方案3):给信箱串持久保存「指派代理」名单(仅主会话;未回复提醒按 running 判定用)。 */
export const TOOL_ASSIGN = 'mailbox_assign_agents'

/** 全部工具名(单测与排障按它断言)。 */
export const TOOL_NAMES = [TOOL_LIST, TOOL_READ, TOOL_REPLY, TOOL_CREATE, TOOL_ASSIGN]

/** 用户输入转发那条消息的 source.kind(前端按 form:'notice' 渲染成折叠摘要 + 原文)。 */
export const NOTICE_KIND = 'mailbox'

/** 未回复提醒那条独立推送的 source.kind(与用户输入转发分开,便于排障分辨)。 */
export const PUSH_KIND = 'mailbox-unreplied'

/** notice 正文的行数上限(**正文行不占额度**,见 clipNotice)。 */
export const NOTICE_MAX_LINES = 24

/** 一条消息最多带几张图(超出的在正文里明说)。 */
export const MAX_NOTICE_IMAGES = 6

/** 提醒待发队列:最多几条 / 同一去重键多久内只排一次。 */
export const REVIEW_QUEUE_LIMIT = 8
export const REVIEW_QUEUE_DEDUPE_MS = 15 * 60 * 1000

/** 图片上传限流:每个会话桶每分钟多少张 / 整个宿主多少张。 */
export const IMAGE_UPLOAD_LIMIT_PER_WINDOW = 10
export const IMAGE_UPLOAD_WINDOW_MS = 60 * 1000
export const IMAGE_UPLOAD_GLOBAL_LIMIT_PER_WINDOW = 20

/** 会话 id 的形状白名单(限流桶键用;不可信输入)。 */
export const IMAGE_SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,96}$/

/** 全局兜底桶名。 */
const GLOBAL_BUCKET = 'global'

/**
/**
 * 把 lib/index.js 装配的**引擎**(BlockAssembler + generate)与本文件能拿到的三样东西(llm 访问器 /
 * 造用户消息 / 默认路由)拼成 requestTitle 认的 `titleDeps`。
 *
 * **为什么要单独成函数并导出**:这里到 requestTitle 之间是一个**纯字面量的契约**(`generate` 这个名字),
 * 拼错了不会抛任何错 —— requestTitle 只会返回 `{started:false}` 然后悄悄退回"正文首行截取"。
 * 任务板 2026-11-30 正是把键名写成 `generateTitle` 而没人发现:**每个任务**都静默退化成截取,
 * 而且因为提前 return,连一条 warn 都不会有。抽出来才能被单测直接断言(见 test/plugin.test.mjs)。
 *
 * @param {object|undefined} engine index.js 给的引擎 {BlockAssembler, generate}(缺件时整体不可用)。
 * @param {{llm?: Function|object, createUserMessage?: Function, defaultRoute?: Function}} parts 运行时补件。
 * @returns {object|undefined} 装配好的 titleDeps;缺件时 undefined(标题一律走首行兜底)。
 */
export function buildTitleRuntime(engine, parts) {
  const BlockAssembler = engine?.BlockAssembler
  // ⚠ 键名 generate 是 requestTitle 的硬契约,改名等于关闭整个功能(见上面的注释)
  const generate = engine?.generate
  if (typeof BlockAssembler !== 'function' || typeof generate !== 'function') return undefined
  const createUserMessage = parts?.createUserMessage
  if (typeof createUserMessage !== 'function') return undefined
  const llmSource = parts?.llm
  const defaultRoute = parts?.defaultRoute
  return {
    BlockAssembler,
    generate,
    createUserMessage,
    // llm 允许给"访问器"(请求时才求值,避开行序坑)或直接给服务对象
    llm: typeof llmSource === 'function' ? llmSource : () => llmSource,
    defaultRoute: typeof defaultRoute === 'function' ? defaultRoute : () => undefined,
  }
}

/**
 * 造一份信箱能力(依赖注入:appendPluginRecord / createUserMessage)。
 * @param {{appendPluginRecord?: Function, createUserMessage?: Function, now?: Function, titleDeps?: object}} deps 宿主依赖;
 *   titleDeps 是短标题生成的引擎(2026-12-14,可选:缺了只是标题退回正文首行)。
 * @returns {object} name / inject / apply / tools / projection / internals。
 */
export function createMailbox(deps) {
  const appendPluginRecord = deps?.appendPluginRecord
  if (typeof appendPluginRecord !== 'function') {
    throw new TypeError('[mailbox] 需要注入 appendPluginRecord(宿主 @deepseek-ai/dsh-session)')
  }
  const createUserMessage = deps?.createUserMessage
  if (typeof createUserMessage !== 'function') {
    throw new TypeError('[mailbox] 需要注入 createUserMessage(宿主 @deepseek-ai/dsh-llm)')
  }
  const clock = typeof deps?.now === 'function' ? deps.now : () => Date.now()

  /** 宿主 logger(apply 时补上;纯 node 单测里是 undefined)。 */
  let logger
  /** 投影注册句柄(带 stateOf(session);注册失败时保持 undefined,boardOf 走空板)。 */
  let handle

  /** 每个会话"用户刚做了但还没送达"的改动。 */
  const pendingChanges = new Map()
  /** 每个会话欠着的未回复提醒(只存去重键与条数,不存正文 —— 正文投递时按当下的板现造)。 */
  const reviewQueue = new Map()
  /** 图片上传限流窗口(桶名 → 时间戳数组)。 */
  const uploadWindows = new Map()

  /**
   * 当前时间(可注入,单测能固定)。
   * @returns {number} 毫秒时间戳。
   */
  function now() {
    return clock()
  }

  // ── 状态:会话日志里的整块信箱 ────────────────────────────────────────

  /**
   * 读某会话的整块信箱(投影句柄缺席/抛错时退回空板,绝不把页面卡住)。
   * @param {object} session 目标会话。
   * @returns {{threads: Array<object>}} 规范信箱。
   */
  function boardOf(session) {
    if (handle === undefined || session === undefined || session === null) return emptyBoard()
    try {
      return normalizeBoard(handle.stateOf(session))
    } catch {
      return emptyBoard()
    }
  }

  /**
   * 把整块信箱写进会话日志(每条记录都带完整快照,折叠 = 最后一条赢)。
   * @param {object} session 目标会话。
   * @param {{threads: Array<object>}} board 新板。
   * @returns {{threads: Array<object>}} 同一个板。
   * @throws {Error} 宿主拒绝写入(会话不在存储里 / 数据不可 JSON 序列化)。
   */
  function commit(session, board) {
    if (typeof appendPluginRecord !== 'function') throw new Error('宿主没有提供 appendPluginRecord,信箱写不进会话日志')
    appendPluginRecord(session, RECORD_TYPE, { threads: board.threads, updatedAt: now() })
    return board
  }

  /**
   * 记一条"用户刚做的改动"(只有页面写通道会调;模型自己的写入不记 —— 它知道)。
   * @param {object} session 会话。
   * @param {object} change 改动描述。
   * @returns {void}
   */
  function noteUserChange(session, change) {
    const id = session === null || session === undefined ? undefined : session.id
    if (id === undefined) return
    const list = pendingChanges.get(id) ?? []
    list.push(change)
    pendingChanges.set(id, list)
  }

  /**
   * 取并清空某会话的待通知改动。
   * @param {object} session 会话。
   * @returns {Array<object>} 改动列表(可能为空)。
   */
  function drainChanges(session) {
    const id = session === null || session === undefined ? undefined : session.id
    if (id === undefined) return []
    const list = pendingChanges.get(id) ?? []
    pendingChanges.delete(id)
    return list
  }

  /**
   * 把一段 notice 正文裁到 NOTICE_MAX_LINES 行。
   *
   * **正文行不占额度**:用户原文由 noticeDetailLines 渲染成 DETAIL_LINE_PREFIX 开头的行,
   * 它自己已经按 MAX_NOTICE_DETAIL_CHARS 收敛过(超限会明说剩余多少),再被行数上限一刀切
   * 就成了"转发又被截断"。其余行(说明、现状、收尾)照旧计数,裁掉时明说还有多少行。
   *
   * @param {string} text 完整正文。
   * @returns {string} 裁剪后的正文。
   */
  function clipNotice(text) {
    const lines = text.split('\n')
    if (lines.length <= NOTICE_MAX_LINES) return text
    const kept = []
    let counted = 0
    let dropped = 0
    for (const line of lines) {
      if (line.startsWith(DETAIL_LINE_PREFIX)) {
        kept.push(line)
        continue
      }
      if (counted >= NOTICE_MAX_LINES) {
        dropped += 1
        continue
      }
      kept.push(line)
      counted += 1
    }
    if (dropped === 0) return kept.join('\n')
    kept.push('…(还有 ' + dropped + ' 行,用 mailbox_list 读全量)')
    return kept.join('\n')
  }

  // ── 图片转发 ────────────────────────────────────────────────────────────

  /**
   * 逐张预检:附件库里读得出来才转发,读不出来的那张单独记账(不静默丢)。
   *
   * 为什么要真读一遍:消息记录里的图片只是**指针**(attachmentId),对象被外部删掉、或记录来自另一台机器时,
   * 失败会晚到"请求装配/适配器解码"那一步 —— 那一下是整轮对话报错,而不是"这张图没转发"。
   *
   * @param {Array<object>} refs 规范图片引用。
   * @param {{readImage?: Function}} [attachments] 宿主 attachments 服务(缺席 = 不预检,照旧转发)。
   * @returns {Promise<{usable: Array<object>, skipped: Array<string>}>} 能转发的引用 + 每张跳过的中文原因。
   */
  async function verifyForwardImages(refs, attachments) {
    const usable = []
    const skipped = []
    const canRead = attachments !== undefined && attachments !== null && typeof attachments.readImage === 'function'
    for (let index = 0; index < refs.length; index += 1) {
      const ref = refs[index]
      if (!canRead) {
        usable.push(ref)
        continue
      }
      try {
        await attachments.readImage(ref)
        usable.push(ref)
      } catch (error) {
        const name = typeof ref?.name === 'string' && ref.name.length > 0 ? '「' + ref.name + '」' : ''
        const code = typeof error?.code === 'string' ? error.code : ''
        skipped.push('第 ' + (index + 1) + ' 张' + name + ' 在附件库里读不出来' + (code.length > 0 ? '(' + code + ')' : ''))
      }
    }
    return { usable, skipped }
  }

  /**
   * 把预检结果折成 notice 改动的两个可选键(没有图就一个键都不写)。
   * @param {{usable?: Array<object>, skipped?: Array<string>}} forward verifyForwardImages 的结果。
   * @returns {{images?: Array<object>, imagesSkipped?: Array<string>}} 直接展开进 change 对象。
   */
  function forwardPatch(forward) {
    const patch = {}
    if (Array.isArray(forward?.usable) && forward.usable.length > 0) patch.images = forward.usable
    if (Array.isArray(forward?.skipped) && forward.skipped.length > 0) patch.imagesSkipped = forward.skipped
    return patch
  }

  /**
   * 把若干条用户改动里的图片折成一条消息能带的 image 内容块(去重、保序、封顶 MAX_NOTICE_IMAGES)。
   *
   * 块形状与"用户直接在对话里贴图"完全一致:{type:'image', attachment:{attachmentId, mediaType, bytes, width, height, name?}}。
   * 宿主请求装配阶段按这个引用去附件库读原图字节 —— 所以转发的是**原图**,不是页面上的缩略图。
   *
   * @param {Array<object>} changes 本次要发出去的用户改动。
   * @returns {{blocks: Array<object>, trimmed: number}} 内容块 + 因超上限没带上的张数。
   */
  function noticeImageBlocks(changes) {
    const blocks = []
    const seen = new Set()
    let trimmed = 0
    for (const change of changes) {
      for (const ref of noticeImageRefs(change)) {
        if (seen.has(ref.attachmentId)) continue
        seen.add(ref.attachmentId)
        if (blocks.length >= MAX_NOTICE_IMAGES) {
          trimmed += 1
          continue
        }
        blocks.push({ type: 'image', attachment: ref })
      }
    }
    return { blocks, trimmed }
  }

  /**
   * 这批改动里一共挂了多少张图(排障日志用;0 时不写进日志,免得每行都多一个噪声键)。
   * @param {Array<object>} changes 本次要发出去的用户改动。
   * @returns {number} 图片张数。
   */
  function noticeImageCount(changes) {
    let count = 0
    for (const change of Array.isArray(changes) ? changes : []) count += noticeImageRefs(change).length
    return count
  }

  /**
   * 造一条给用户看、也给模型读的 notice 用户消息。
   *
   * 用户贴的图**一起**发出去 —— 正文(说清带了哪几张)在前,image 内容块在后,顺序与粘贴顺序一致;
   * 没带上的(引用坏了 / 超上限)在正文里明说,绝不静默丢。
   *
   * @param {object} session 会话(取 seq 作 through)。
   * @param {Array<object>} changes 本次用户改动。
   * @param {{threads: Array<object>}} board 变更后的整块信箱。
   * @returns {object|undefined} 冻结的用户消息;没有可报内容时 undefined。
   */
  function buildNoticeMessage(session, changes, board) {
    const images = noticeImageBlocks(Array.isArray(changes) ? changes : [])
    let text = noticeText(changes, board)
    if (text.length === 0) return undefined
    if (images.trimmed > 0) {
      text += '\n- 这条消息最多带 ' + MAX_NOTICE_IMAGES + ' 张图,另有 ' + images.trimmed
        + ' 张没随本条转发(引用仍在信箱记录里,没丢)。'
    }
    const through = typeof session?.seq === 'number' ? session.seq : 0
    const content = [{ type: 'text', text: clipNotice(text) }]
    for (const block of images.blocks) content.push(block)
    return createUserMessage({
      content,
      source: { kind: NOTICE_KIND, form: 'notice', summary: noticeSummary(changes), through },
    })
  }

  // ── 送达:用户输入 → 主会话 ────────────────────────────────────────────

  /**
   * 把信箱 notice **排队**投给会话并触发一轮(followup = send(input,'next-turn',true))。
   *
   * 为什么用 followup 而不是 steer:steer 把消息插进**当前轮**的下一个步边界,模型正在干别的活
   * 时很容易把它当背景一笔带过(2026-12-01 任务板那次事故就是这么发生的)。followup 排到
   * **下一条用户回合**的位置,等模型自然停下才被看到,与"用户刚发了一条消息"同权重。
   *
   * 失败(会话没有活着的 Agent / 投递抛错)返回 delivered=false,调用方把改动重新记进 pending,
   * 退回 agent/pre-step 的下一轮注入。
   *
   * @param {object} session 会话。
   * @param {Array<object>} changes 本次用户改动(可含之前投递失败的积压)。
   * @param {{get?: Function}} registry Agent 注册表(宿主 agents 服务)。
   * @returns {{delivered: boolean, message?: object, immediate?: boolean, through?: string, reason?: string}} 投递结果。
   */
  function deliverNow(session, changes, registry) {
    const list = Array.isArray(changes) ? changes : []
    if (list.length === 0) return { delivered: false, through: 'none', reason: 'empty' }
    const agent = typeof registry?.get === 'function' && session !== null && session !== undefined
      ? registry.get(session.id)
      : undefined
    if (agent === undefined || agent === null || typeof agent.followup !== 'function') {
      return { delivered: false, through: 'queue', reason: 'no-agent' }
    }
    const message = buildNoticeMessage(session, list, boardOf(session))
    if (message === undefined) return { delivered: false, through: 'queue', reason: 'empty' }
    try {
      agent.followup(message)
      return { delivered: true, message, immediate: true, through: 'followup' }
    } catch (error) {
      logger?.warn?.('[mailbox] 投递 notice 失败,退回下一次请求注入:' + String(error?.message ?? error))
      return { delivered: false, through: 'followup', reason: 'followup-failed' }
    }
  }

  /**
   * 记一次用户改动并立刻投递;投递不成就把它(连同之前积压)留在 pending 里。
   * @param {object} session 会话。
   * @param {object} change 本次改动。
   * @param {{get?: Function}} registry Agent 注册表。
   * @returns {{delivered: boolean, message?: object, immediate?: boolean, reason?: string}} 投递结果。
   */
  function queueAndDeliver(session, change, registry) {
    const changes = [...drainChanges(session), change]
    const result = deliverNow(session, changes, registry)
    if (result.delivered !== true) {
      for (const item of changes) noteUserChange(session, item)
    }
    return result
  }

  /**
   * agent/pre-step:**只兜底"直接投递失败的用户改动"**(与任务板同一个分工)。
   *
   * 主路径是写通道里的 deliverNow(用户发完立即 followup);只有会话没有活着的 Agent、
   * 或投递抛错时才走到这一路。同一条改动只会在 pending 里待一次,发出即清。
   * 未回复提醒走独立的 pushReview,不在这里重复塞 —— 否则同一个条件会被投递两次。
   *
   * @param {{agent?: {session?: object}, step?: number, signal?: {aborted?: boolean}}} payload 步前上下文。
   * @param {Function} next 后续处理链(必须调用,否则本轮被吞)。
   * @returns {Promise<object>} 本轮决定(可能带追加的 notice 消息)。
   */
  async function preStep(payload, next) {
    const decision = await next()
    if (decision === null || typeof decision !== 'object') return decision
    if (decision.kind === 'reject') return decision
    if (payload?.signal?.aborted === true) return decision
    const session = payload?.agent?.session
    const changes = drainChanges(session)
    if (changes.length === 0) return decision
    const message = buildNoticeMessage(session, changes, boardOf(session))
    if (message === undefined) return decision
    const messages = Array.isArray(decision.messages) ? decision.messages : []
    return { ...decision, messages: [...messages, message] }
  }

  // ── 未回复提醒(抄任务板收口提醒的三条件判定 + 待发队列) ───────────────

  /**
   * 「这个会话现在该提醒哪些串」的闸门(2026-12-15 起按串粒度;纯判定,不发消息)。
   *
   *   a. 主会话已停止 —— agent.status 必须是 'idle';没拿到 agent 按不空闲处理,宁可不推。
   *   b. 存在未回复的串 —— reviewNow(board).due 非空(串还开着且最后一条是用户写的)。
   *   c. **按串看名下子代理** —— due 的每条单独看:该 threadId 还在 runningThreadIds 里
   *      (label 带 [mailbox=<threadId>] 的关联子代理仍在跑)就暂缓这一串,不在就进入 due(ready)。
   *      串 A 名下全停而串 B 名下还有在跑 ⇒ ready 只有 A,别的串在跑不影响 A;
   *      没关联子代理的串不进集合,照常进入 ready。全部到期串都被压才 ok=false/reason=subagent-running。
   *
   * @param {object|undefined} agent 宿主 Agent(可为空:没拿到就当作不满足 a)。
   * @param {{threads: Array<object>}} board 当前信箱。
   * @param {Iterable<string>} [runningThreadIds] 名下仍有子代理在跑的信箱串 id 集合。
   * @returns {{ok: boolean, reason: string, due: Array<object>, blocked: Array<object>}} 判定与 due(ready)/blocked 快照。
   */
  function reviewGate(agent, board, runningThreadIds) {
    const review = reviewNow(board)
    const running = runningThreadIds instanceof Set ? runningThreadIds : new Set(runningThreadIds ?? [])
    const ready = []
    const blocked = []
    for (const item of review.due) {
      if (running.has(item.threadId)) blocked.push(item)
      else ready.push(item)
    }
    const denied = (reason) => ({ ok: false, reason, due: ready, blocked })
    if (agent === undefined || agent === null || agent.status !== 'idle') return denied('agent-not-idle')
    const sessionId = typeof agent.session?.id === 'string' ? agent.session.id : ''
    if (sessionId.length === 0) return denied('no-session')
    if (review.due.length === 0) return denied('nothing-due')
    if (ready.length === 0) return denied('subagent-running')
    return { ok: true, reason: 'ok', due: ready, blocked }
  }

  /**
   * 这个 agent 是不是 rootSessionId 的后代(顺着 header.parentSession 往上爬;有环保护)。
   *
   * 与宿主 dsh-subagent 的 headerAncestors 同一口径:子会话恒有 header.origin === 'subagent'
   * 与 header.parentSession;父会话不在内存里时链就断(那说明那条链上已经没有活着的 agent)。
   *
   * @param {object} candidate 候选 Agent(子代理)。
   * @param {string} rootSessionId 主会话 id。
   * @param {{get?: Function}} [agents] 宿主 agents 注册表(取父 agent 的 header)。
   * @returns {boolean} true = 是这条会话树里的后代。
   */
  function isDescendantOf(candidate, rootSessionId, agents) {
    const visited = new Set()
    let header = candidate?.session?.header
    while (header !== undefined && header !== null && header.origin === 'subagent') {
      const parentId = typeof header.parentSession === 'string' ? header.parentSession : ''
      if (parentId.length === 0 || visited.has(parentId)) return false
      if (parentId === rootSessionId) return true
      visited.add(parentId)
      const parent = typeof agents?.get === 'function' ? agents.get(parentId) : undefined
      if (parent === undefined || parent === null) return false
      header = parent.session?.header
    }
    return false
  }

  /**
   * 按串算出「名下还有子代理在跑」的信箱串 id 集合(异步查 durable catalog;查不到当作空集)。
   *
   * 为什么用 subagents.listDescendants:返回行带 durable 的 label(subagent 工具传下来的 description
   * 成为 label,其中带 [mailbox=<threadId>] 关联标记)与 activity;覆盖冷恢复中的子代理,不只本进程 agents 表。
   * 只认 row.kind === 'child' 且 label 能解析出合法信箱串 id 的行:没打标的子代理不归任何串,不压任何串。
   * row.activity === 'running' 表示该子会话的 session 还在宿主里(见 dsh-subagent 的 listDescendants)。
   * 另外用 agents.list() 补「仍活着且 status !== 'idle'」的本树后代:它必须能从 durable 行拿到同一个 child id
   * 的 label 才归到串;拿不到 label 的候选不进任何串。
   *
   * 第三十轮(方案3)起再取**并集**:串记录的 assignedAgents 里任一名字出现在「当前 running 的代理名」集合里,
   * 该 threadId 同样进集合。running 名字的口径与 list_agents 一致:durable 行的 path ?? id(命名代理是
   * helper-1 / a/b,历史无名代理是 Session id),只认完全相等;活体一侧的候选优先用同一 child id 的 durable
   * 名字,行还没投影出来时问宿主 subagents.namesOf(candidate).self(失败就不猜)。旧 label 归属与指派名单互不替代。
   *
   * @param {object} [subagents] 宿主 subagents 服务。
   * @param {string} rootSessionId 主会话 id(树根)。
   * @param {{get?: Function, list?: Function}} [agents] 宿主 agents 注册表(补活体一侧;可缺)。
   * @param {{threads: Array<object>}} [board] 当前信箱(取串上的 assignedAgents;缺省只按旧 label 算,兼容旧调用)。
   * @returns {Promise<Set<string>>} 名下仍有子代理在跑 / 被指派给 running 代理的串 id 集合(空集 = 没有串被压)。
   */
  async function runningThreadIdsOf(subagents, rootSessionId, agents, board) {
    const rows = []
    if (typeof subagents?.listDescendants === 'function') {
      try {
        const listed = await subagents.listDescendants(rootSessionId)
        if (Array.isArray(listed)) rows.push(...listed)
      } catch (error) {
        logger?.warn?.('[mailbox] 查子代理树失败(按"没有归属明确的在跑子代理"继续):' + String(error?.message ?? error))
      }
    }
    const threadByChild = new Map()
    const running = new Set()
    // 第三十轮:同一个 child id → 名字(list_agents 口径),给指派名单匹配与活体补充共用
    const nameByChild = new Map()
    for (const row of rows) {
      if (row === null || row === undefined || row.kind !== 'child') continue
      const rowName = typeof row.path === 'string' && row.path.length > 0 ? row.path : (typeof row.id === 'string' ? row.id : '')
      if (rowName.length > 0) nameByChild.set(row.id, rowName)
      const threadId = mailboxThreadIdFromSubagentLabel(row.label)
      if (threadId === undefined) continue
      threadByChild.set(row.id, threadId)
      if (row.activity === 'running') running.add(threadId)
    }
    // 第三十轮:durable 行里当前 running 的代理名(path ?? id);活动标记与旧 label 路径同一个来源
    const runningNames = runningAgentNamesOf(rows)
    // durable 投影可能比内存注册表慢半拍:还活着且不在 idle 的本树后代同样算在跑。
    // 旧 label 归属仍只认 durable catalog 的 label;指派名单按名字完全相等匹配。
    const live = typeof agents?.list === 'function' ? agents.list() : []
    for (const candidate of live) {
      if (candidate === null || candidate === undefined || candidate.status === 'idle') continue
      if (candidate.session?.header?.origin !== 'subagent') continue
      const id = typeof candidate.session?.id === 'string' ? candidate.session.id : candidate.id
      if (!isDescendantOf(candidate, rootSessionId, agents)) continue
      const threadId = threadByChild.get(id)
      if (threadId !== undefined) running.add(threadId)
      let name = nameByChild.get(id)
      if (name === undefined && typeof subagents?.namesOf === 'function') {
        try {
          const named = subagents.namesOf(candidate)
          if (typeof named?.self === 'string' && named.self.length > 0 && named.self !== 'lead') name = named.self
        } catch {
          // 拿不到名字的活体候选不进指派名单匹配 —— 不能靠猜名字压串
        }
      }
      if (typeof name === 'string' && name.length > 0 && name !== 'lead') runningNames.add(name)
    }
    // 第三十轮:名单里任一代理当前 running,该串也算有人在做(与旧 label 取并集)
    if (board !== undefined && board !== null) {
      for (const threadId of assignedThreadIdsOf(board.threads, runningNames)) running.add(threadId)
    }
    return running
  }

  /**
   * 队列里是否已经有一条**未被消费**的未回复提醒(竞态保护,不是终止条件)。
   * @param {object} agent 宿主 Agent(有 inbox 才有队列可查)。
   * @returns {boolean} true = 已有一条待消费的提醒。
   */
  function hasQueuedReminder(agent) {
    const inbox = agent?.inbox
    if (inbox === undefined || inbox === null) return false
    for (const list of [inbox.nextTurn, inbox.nextStep]) {
      if (!Array.isArray(list)) continue
      for (const message of list) {
        if (message?.source?.kind === PUSH_KIND) return true
      }
    }
    return false
  }

  /**
   * 造一条**独立推送**的未回复提醒消息(source.kind = PUSH_KIND;与用户输入那条路分开)。
   * @param {object} session 会话(取 seq 作 through)。
   * @param {Array<object>} due 当前未回复的串(现算,不发陈旧文本)。
   * @returns {object|undefined} 冻结的用户消息;没有未回复串时 undefined。
   */
  function buildReminderMessage(session, due) {
    const text = reminderText(due)
    if (text.length === 0) return undefined
    const through = typeof session?.seq === 'number' ? session.seq : 0
    return createUserMessage({
      content: [{ type: 'text', text: clipNotice(text) }],
      source: {
        kind: PUSH_KIND,
        form: 'notice',
        summary: '信箱:' + (Array.isArray(due) ? due.length : 0) + ' 个串待回复',
        through,
      },
    })
  }

  /**
   * 把一条**被抑制**的提醒放进待发队列(抑制不能等于丢弃 —— 这正是任务板 2026-12-01 修的 P1)。
   * 队列只存"哪个会话欠一条提醒"+ 去重键,**不存正文**:正文在真正投递时按当时的板现造。
   * @param {string} sessionId 会话 id。
   * @param {string} reason 被抑制的原因(排障用)。
   * @param {string} dedupeKey 去重键。
   * @returns {{queued: boolean, size: number, reason: string}} 结果。
   */
  function deferReview(sessionId, reason, dedupeKey) {
    if (sessionId.length === 0) return { queued: false, size: 0, reason: 'no-session' }
    const entry = reviewQueue.get(sessionId) ?? { keys: new Map(), size: 0 }
    const previous = entry.keys.get(dedupeKey)
    const at = now()
    if (previous !== undefined && at - previous < REVIEW_QUEUE_DEDUPE_MS) {
      return { queued: false, size: entry.size, reason: 'deferred-dedupe' }
    }
    entry.keys.set(dedupeKey, at)
    while (entry.keys.size > REVIEW_QUEUE_LIMIT) {
      const oldest = entry.keys.keys().next()
      if (oldest.done === true) break
      entry.keys.delete(oldest.value)
    }
    entry.size = entry.keys.size
    reviewQueue.set(sessionId, entry)
    return { queued: true, size: entry.size, reason: 'deferred: ' + reason }
  }

  /**
   * 清掉某个会话的待发队列(投递成功 / 会话销毁时调)。
   * @param {string} sessionId 会话 id。
   * @returns {number} 清掉的条数。
   */
  function clearReviewQueue(sessionId) {
    const entry = reviewQueue.get(sessionId)
    if (entry === undefined) return 0
    reviewQueue.delete(sessionId)
    return entry.size
  }

  /**
   * 这个会话现在欠不欠一条提醒(排障入口,单测用)。
   * @param {string} sessionId 会话 id。
   * @returns {number} 队列里待发的条数(0 = 不欠)。
   */
  function queuedReviewCount(sessionId) {
    return reviewQueue.get(sessionId)?.size ?? 0
  }

  /**
   * 有可提醒的串就**独立推送**一条未回复提醒(agent.followup → 唤醒空闲会话,不等用户发消息)。
   *
   * 流程(2026-12-15 起按串粒度,与任务板按条目同一口径):
   *   1. 先过不依赖子代理的预检:主会话 idle、reviewNow(board).due 非空。
   *   2. 调 runningThreadIdsOf 查 durable catalog,得到「名下有子代理在跑」的信箱串 id 集合 —— 旧 label [mailbox=…]
   *      与串记录 assignedAgents 里当前 running 的代理取并集(第三十轮,方案3)。
   *   3. reviewGate 按串过滤:due 只留 runningThreadIds 不含的串(ready),其余进 blocked。
   *      全部到期串都被压才 reason=subagent-running;部分放行就只投递 ready 的串。
   *   4. 正文由 reminderText(gate.due) 现造,只列本次 ready 的串。
   *
   * 循环语义(与任务板一致):只要有 ready 的串就继续推 —— 推一条 → 会话被唤醒 →
   * 模型回复 → 本轮结束(agent/status 变 idle)→ 再判一次 → 还成立就再推。
   * 直到每个串被回复或被用户标为已结。没有新增任何按串的已提醒记忆,唯一抑制是 hasQueuedReminder。
   *
   * 被 agent-not-idle / 全部到期串都 subagent-running 拦下的提醒**入队**,等下一次 idle 或
   * subagent/end 时由 drainReviewQueue 重算并投递 —— 不再有"拦下就永久消失"这条路。
   *
   * @param {object} session 会话。
   * @param {{get?: Function, list?: Function}} [agents] 宿主 agents 注册表。
   * @param {object} [subagents] 宿主 subagents 服务。
   * @returns {Promise<{pushed: boolean, reason: string, message?: object, blockedThreadIds?: string[]}>} 结果;blockedThreadIds 只列因名下子代理在跑而暂缓的到期串。
   */
  async function pushReview(session, agents, subagents) {
    const id = typeof session?.id === 'string' ? session.id : ''
    if (id.length === 0) return { pushed: false, reason: 'no-session' }
    const agent = typeof agents?.get === 'function' ? agents.get(id) : undefined
    const board = boardOf(session)
    // 先做不需要异步查子代理清单的预检;不空闲或没有到期串就别去查树。
    const precheck = reviewGate(agent, board)
    if (precheck.ok !== true) {
      if (precheck.reason === 'agent-not-idle') deferReview(id, precheck.reason, 'gate:' + precheck.reason)
      return { pushed: false, reason: precheck.reason }
    }
    // 按串看名下子代理:旧 label [mailbox=<threadId>] ∪ 串 assignedAgents 里当前 running 的代理(第三十轮,方案3)。
    const runningThreadIds = await runningThreadIdsOf(subagents, id, agents, board)
    const gate = reviewGate(agent, board, runningThreadIds)
    const blockedThreadIds = gate.blocked.map((item) => item.threadId)
    const withBlocked = (result) => (blockedThreadIds.length > 0 ? { ...result, blockedThreadIds } : result)
    if (gate.ok !== true) {
      if (gate.reason === 'subagent-running' || gate.reason === 'agent-not-idle') {
        deferReview(id, gate.reason, 'gate:' + gate.reason)
      }
      return withBlocked({ pushed: false, reason: gate.reason })
    }
    // 补查期间相位可能变了(会话又开跑),再看一眼;别在 running 时插队。
    if (agent.status !== 'idle') {
      deferReview(id, 'agent-not-idle', 'gate:agent-not-idle')
      return withBlocked({ pushed: false, reason: 'agent-not-idle' })
    }
    if (hasQueuedReminder(agent)) return withBlocked({ pushed: false, reason: 'already-queued' })
    const message = buildReminderMessage(session, gate.due)
    if (message === undefined) return { pushed: false, reason: 'empty' }
    try {
      agent.followup(message)
      clearReviewQueue(id)
      return withBlocked({ pushed: true, reason: 'ok', message })
    } catch (error) {
      logger?.warn?.('[mailbox] 未回复提醒推送失败:' + String(error?.message ?? error))
      deferReview(id, 'followup-failed', 'fail:' + String(error?.message ?? error).slice(0, 60))
      return { pushed: false, reason: 'followup-failed' }
    }
  }

  /**
   * **下一次能推的时机**的统一入口:先把欠的队列清掉,再走一遍正常判定。
   * 调用点:①agent/status 变 idle;②subagent/end(子代理跑完时把它自己关上的那道闸重新打开)。
   * @param {object} session 会话。
   * @param {{get?: Function, list?: Function}} [agents] 宿主 agents 注册表。
   * @param {object} [subagents] 宿主 subagents 服务。
   * @returns {Promise<{pushed: boolean, reason: string, message?: object}>} 结果。
   */
  async function drainReviewQueue(session, agents, subagents) {
    const id = typeof session?.id === 'string' ? session.id : ''
    if (id.length === 0) return { pushed: false, reason: 'no-session' }
    clearReviewQueue(id)
    return await pushReview(session, agents, subagents)
  }

  // ── 工具参数校验(JSON Schema 之外的语义校验;错一次列全) ────────────────

  /**
   * 校验 mailbox_list 的参数。
   * @param {unknown} raw 模型给的参数。
   * @returns {{query: string, status: string, limit: number}} 规范参数。
   * @throws {Error} 未知键 / 类型不对 / status 不在三档 / limit 超范围。
   */
  function validateListArgs(raw) {
    const args = raw === null || raw === undefined ? {} : raw
    if (typeof args !== 'object' || Array.isArray(args)) throw new Error('参数必须是对象')
    const problems = []
    for (const key of Object.keys(args)) {
      if (!['query', 'status', 'limit'].includes(key)) problems.push('未知参数 ' + key)
    }
    let query = ''
    if (args.query !== undefined && args.query !== null) {
      if (typeof args.query !== 'string') problems.push('query 必须是字符串')
      else query = args.query
    }
    let status = 'open'
    if (args.status !== undefined && args.status !== null) {
      if (!LIST_SCOPES.includes(args.status)) problems.push('status 只能是 ' + LIST_SCOPES.join(' / '))
      else status = args.status
    }
    let limit = DEFAULT_LIST_LIMIT
    if (args.limit !== undefined && args.limit !== null) {
      if (!Number.isSafeInteger(args.limit) || args.limit <= 0) problems.push('limit 必须是正整数')
      else if (args.limit > MAX_LIST_LIMIT) problems.push('limit 最大 ' + MAX_LIST_LIMIT)
      else limit = args.limit
    }
    if (problems.length > 0) throw new Error(problems.join(';'))
    return { query, status, limit }
  }

  /**
   * 校验 mailbox_read / 写通道的 threadId。
   * @param {unknown} raw 原始值。
   * @param {string} label 报错里的名字。
   * @returns {string} 串 id。
   * @throws {Error} 缺失或不是字符串。
   */
  function requireThreadId(raw, label) {
    const name = typeof label === 'string' && label.length > 0 ? label : 'threadId'
    if (typeof raw !== 'string' || raw.trim().length === 0) throw new Error('需要 ' + name + '(串 id,形如 m-1-9027;用 mailbox_list 取)')
    return raw.trim()
  }

  /**
   * 校验 mailbox_assign_agents 的参数(第三十轮;串是否存在 / 名单合并规则在 assignThreadAgents 里)。
   * 只收 threadId / agents / mode;agents 交给 requireAssignedAgents(类型、格式、去重、上限一次验清)。
   * @param {unknown} raw 模型给的参数。
   * @returns {{threadId: string, agents: string[], mode: 'set'|'add'|'remove'}} 规范参数。
   * @throws {Error} 参数不是对象 / 未知键 / threadId 缺失 / mode 非法 / agents 非法。
   */
  function validateAssignArgs(raw) {
    const name = TOOL_ASSIGN + ' 的参数'
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(name + '必须是对象:{threadId, agents, mode?}')
    const problems = []
    for (const key of Object.keys(raw)) if (!['threadId', 'agents', 'mode'].includes(key)) problems.push('不认识字段 ' + key)
    if (problems.length > 0) throw new Error(name + ':' + problems.join('; ') + '(只收 threadId / agents / mode)')
    if (typeof raw.threadId !== 'string' || raw.threadId.trim().length === 0) {
      throw new Error(TOOL_ASSIGN + ' 的 threadId 必须是非空字符串(串 id,形如 m-1-9027;来自 mailbox_list 或 mailbox_read)')
    }
    const mode = raw.mode === undefined ? 'set' : raw.mode
    if (!AGENT_ASSIGN_MODES.includes(mode)) {
      throw new Error(TOOL_ASSIGN + ' 的 mode 只能是 ' + AGENT_ASSIGN_MODES.join(' / ') + '(收到 ' + JSON.stringify(raw.mode) + ')')
    }
    const agents = requireAssignedAgents(raw.agents, TOOL_ASSIGN + ' 的 agents')
    return { threadId: raw.threadId.trim(), agents, mode }
  }
  /**
   * 校验 mailbox_read 的参数。
   * @param {unknown} raw 模型给的参数。
   * @returns {{threadId: string}} 规范参数。
   * @throws {Error} 未知键 / threadId 缺失。
   */
  function validateReadArgs(raw) {
    const args = raw === null || raw === undefined ? {} : raw
    if (typeof args !== 'object' || Array.isArray(args)) throw new Error('参数必须是对象')
    const problems = []
    for (const key of Object.keys(args)) {
      if (key !== 'threadId') problems.push('未知参数 ' + key)
    }
    if (problems.length > 0) throw new Error(problems.join(';'))
    return { threadId: requireThreadId(args.threadId) }
  }

  /**
   * 校验 mailbox_reply 的参数。
   * @param {unknown} raw 模型给的参数。
   * @returns {{threadId: string, text: string}} 规范参数。
   * @throws {Error} 未知键 / threadId 缺失 / 正文为空或超长。
   */
  function validateReplyArgs(raw) {
    const args = raw === null || raw === undefined ? {} : raw
    if (typeof args !== 'object' || Array.isArray(args)) throw new Error('参数必须是对象')
    const problems = []
    for (const key of Object.keys(args)) {
      if (!['threadId', 'text'].includes(key)) problems.push('未知参数 ' + key)
    }
    if (problems.length > 0) throw new Error(problems.join(';'))
    const threadId = requireThreadId(args.threadId)
    if (typeof args.text !== 'string' || args.text.trim().length === 0) throw new Error('需要 text(回复正文)')
    const length = Array.from(args.text).length
    if (length > MAX_MESSAGE_CHARS) throw new Error('回复最多 ' + MAX_MESSAGE_CHARS + ' 个字符(收到 ' + length + ' 个)')
    return { threadId, text: args.text }
  }

  /**
   * 校验归档里的一条正文(收集问题,不立刻抛)。
   * 与 requireMessageText 同一上限:超了拒绝不截断;两端空白去掉,中间的换行 / 缩进 / Markdown 原样保留。
   * @param {unknown} raw 候选正文。
   * @param {string} label 报错里的字段路径(如 items[0].user_text)。
   * @param {Array<string>} problems 问题收集数组(副作用:追加)。
   * @returns {string|undefined} 规范正文;非法时 undefined。
   */
  function validateArchiveText(raw, label, problems) {
    if (typeof raw !== 'string') {
      problems.push(label + ' 必须是字符串')
      return undefined
    }
    const text = raw.replace(/^\s+|\s+$/gu, '')
    if (text.length === 0) {
      problems.push(label + ' 不能为空(只有空白也不行)')
      return undefined
    }
    const length = Array.from(text).length
    if (length > MAX_MESSAGE_CHARS) {
      problems.push(label + ' 最多 ' + MAX_MESSAGE_CHARS + ' 个字符(收到 ' + length + ' 个);超长会被拒,不截断')
      return undefined
    }
    return text
  }

  /**
   * 校验 mailbox_create_thread 的参数(两种形态二选一:items 问答对 / messages 严格交替的多轮)。
   * 一次收集全部问题再抛,免得模型改一个试一次;返回的是规范后的内部消息(role 只用 user/model)。
   * @param {unknown} raw 模型给的参数。
   * @returns {{messages: Array<{role: 'user'|'model', text: string}>, title: string, at: number|undefined}} 规范参数。
   * @throws {Error} 未知参数 / items 与 messages 同给或都没给 / 空内容 / 不配对 / 角色不交替 / 超长或超条数 / title 或 at 非法。
   */
  function validateCreateArgs(raw) {
    const args = raw === null || raw === undefined ? {} : raw
    if (typeof args !== 'object' || Array.isArray(args)) throw new Error('参数必须是对象')
    const problems = []
    for (const key of Object.keys(args)) {
      if (!['items', 'messages', 'title', 'at'].includes(key)) {
        if (key === 'id') problems.push('不要传 id:串 id 由宿主分配,避免冲突')
        else if (key === 'metadata') problems.push('未知参数 metadata:归档来源 / 会话 id / 内容指纹 / 时间来源由宿主自动写入,不要传')
        else problems.push('未知参数 ' + key)
      }
    }
    const hasItems = args.items !== undefined && args.items !== null
    const hasMessages = args.messages !== undefined && args.messages !== null
    const messages = []
    if (hasItems && hasMessages) {
      problems.push('items 和 messages 只能传一种,不要同时给')
    } else if (!hasItems && !hasMessages) {
      problems.push('需要 items(问答对列表)或 messages(user/assistant 交替的消息列表),二选一')
    } else if (hasItems) {
      if (!Array.isArray(args.items)) {
        problems.push('items 必须是数组,每项 {user_text, reply_text}')
      } else if (args.items.length === 0) {
        problems.push('items 不能为空:至少一对「用户输入 + 回复」')
      } else if (args.items.length > MAX_ARCHIVE_ITEMS) {
        problems.push('items 最多 ' + MAX_ARCHIVE_ITEMS + ' 对(共 ' + MAX_MESSAGES + ' 条消息),收到 ' + args.items.length + ' 对')
      } else {
        for (let index = 0; index < args.items.length; index += 1) {
          const item = args.items[index]
          const label = 'items[' + index + ']'
          if (item === null || typeof item !== 'object' || Array.isArray(item)) {
            problems.push(label + ' 必须是对象 {user_text, reply_text}')
            continue
          }
          for (const key of Object.keys(item)) {
            if (!['user_text', 'reply_text'].includes(key)) problems.push(label + ' 未知字段 ' + key + '(只接受 user_text / reply_text)')
          }
          const userText = validateArchiveText(item.user_text, label + '.user_text', problems)
          const replyText = validateArchiveText(item.reply_text, label + '.reply_text', problems)
          if (userText !== undefined && replyText !== undefined) {
            messages.push({ role: 'user', text: userText }, { role: 'model', text: replyText })
          }
        }
      }
    } else if (!Array.isArray(args.messages)) {
      problems.push('messages 必须是数组,每条 {role, text}')
    } else if (args.messages.length === 0) {
      problems.push('messages 不能为空:至少 user + assistant 两条')
    } else if (args.messages.length % 2 !== 0) {
      problems.push('messages 必须成对(偶数条):user→assistant 交替,以 user 开头、assistant 结尾;当前 ' + args.messages.length + ' 条')
    } else if (args.messages.length > MAX_MESSAGES) {
      problems.push('messages 最多 ' + MAX_MESSAGES + ' 条(即 ' + MAX_ARCHIVE_ITEMS + ' 轮),收到 ' + args.messages.length + ' 条')
    } else {
      for (let index = 0; index < args.messages.length; index += 1) {
        const item = args.messages[index]
        const label = 'messages[' + index + ']'
        const expected = index % 2 === 0 ? 'user' : 'assistant'
        if (item === null || typeof item !== 'object' || Array.isArray(item)) {
          problems.push(label + ' 必须是对象 {role, text}')
          continue
        }
        for (const key of Object.keys(item)) {
          if (!['role', 'text'].includes(key)) problems.push(label + ' 未知字段 ' + key + '(只接受 role / text)')
        }
        if (item.role !== 'user' && item.role !== 'assistant') {
          problems.push(label + '.role 只能是 user 或 assistant(收到 ' + JSON.stringify(item.role ?? null) + ')')
        } else if (item.role !== expected) {
          problems.push(label + '.role 应为 ' + expected + '(必须 user→assistant 严格交替,以 user 开头、assistant 结尾)')
        }
        const text = validateArchiveText(item.text, label + '.text', problems)
        if (item.role === expected && text !== undefined) {
          messages.push({ role: expected === 'user' ? 'user' : 'model', text })
        }
      }
    }
    let title = ''
    try {
      title = requireSubjectInput(args.title)
    } catch (error) {
      problems.push(String(error?.message ?? error))
    }
    let at
    if (args.at !== undefined && args.at !== null) {
      if (!Number.isSafeInteger(args.at) || args.at <= 0) problems.push('at 必须是正整数的毫秒时间戳(省略则用当前时间)')
      else at = args.at
    }
    if (problems.length === 0) {
      if (messages.length === 0) problems.push('没有可归档的问答对:至少需要一条完整的「用户输入 + 对应回复」')
      else if (messages.length % 2 !== 0) problems.push('归档消息必须 user + model 成对')
    }
    if (problems.length > 0) throw new Error(problems.join(';'))
    return { messages, title, at }
  }

  /**
   * 归档内容的稳定指纹(sha256):只算规范化后的 role + text,不含标题 / 时间 / 会话 id。
   * 为什么不算标题:同一段问答改了标题再来一次仍是重复归档,不该多出一条。
   * @param {Array<{role: string, text: string}>} messages 规范消息。
   * @returns {string} 64 位十六进制摘要。
   */
  function archiveContentHash(messages) {
    const canonical = JSON.stringify(messages.map((message) => [message.role, message.text]))
    return createHash('sha256').update(canonical, 'utf8').digest('hex')
  }

  /**
   * 工具回执里的页内定位文本。信箱没有 URL 级深链(选中只记在浏览器 localStorage),不编造可点网址。
   * @param {string} title 显示标题。
   * @param {string} threadId 串 id。
   * @returns {string} 形如「DSH 当前会话 → 信箱页签 → 「标题」[m-1-…]」。
   */
  function archiveLinkOf(title, threadId) {
    return 'DSH 当前会话 → 信箱页签 → 「' + title + '」[' + threadId + ']'
  }

  // ── 视图(HTTP 响应与工具回执共用) ──────────────────────────────────────

  /** 工具输出里的串视图(JSON Schema;additionalProperties:false)。 */
  const THREAD_VIEW_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    properties: {
      id: { type: 'string', description: '串 id(回复时填进 threadId)。' },
      subject: { type: 'string', description: '主题。' },
      // 2026-12-14:短标题三件套。**必须在这里声明**:additionalProperties:false 会把没声明的字段判成
      // INVALID_TOOL_OUTPUT(2026-12-09 的 createdAt 事故同一个形状 —— 数据写进去了、调用方却看到失败)。
      title: { type: 'string', description: '短标题(用户没填主题时由模型生成或正文首行兜底);空串 = 没有。' },
      titleSource: { type: 'string', enum: ['', ...TITLE_SOURCES], description: '标题来源:pending 生成中 / generated 模型生成 / fallback 生成失败后的首行兜底;空串 = 用户手填主题,没有生成标题。' },
      titleError: { type: 'string', description: '标题生成失败的真实原因(max-tokens / empty-output / no-route …);成功或没生成时是空串。' },
      status: { type: 'string', enum: ['open', 'closed'], description: 'open 未结 / closed 已结。' },
      statusLabel: { type: 'string', description: '状态中文名。' },
      createdAt: { type: 'integer', description: '串创建时间(毫秒时间戳)。' },
      updatedAt: { type: 'integer', description: '最后一条消息的时间(排序键)。' },
      updatedTime: { type: 'string', description: '最后一條消息的本地时间。' },
      messageCount: { type: 'integer', description: '消息条数。' },
      unreplied: { type: 'boolean', description: 'true = 串开着且最后一条是用户写的(等你回复)。' },
      lastRole: { type: 'string', description: '最后一条消息的作者(user / model)。' },
      lastSnippet: { type: 'string', description: '最后一条消息的首行摘要。' },
      imageCount: { type: 'integer', description: '串里一共几张图。' },
      // 第三十轮:指派代理名单。只在非空时出现(老串 / 未指派没有这个键,旧输出逐字节不变);schema 必须声明它。
      assignedAgents: { type: 'array', items: { type: 'string' }, description: '登记在这条串上的指派代理名(list_agents 里显示的名字);缺省 = 没有指派。' },
      // 2026-12-17:主会话归档来源(只有 mailbox_create_thread 建的串才有;老串缺这个键)。
      // 必须在 additionalProperties:false 的 schema 里声明,否则又会出现"数据写进去了、调用方看到 INVALID_TOOL_OUTPUT"。
      metadata: {
        type: 'object',
        additionalProperties: false,
        description: '归档来源(可选):source 固定 main-session-archive;sessionId 来源主会话;contentHash 内容指纹;timeSource provided/clock。',
        properties: {
          source: { type: 'string', description: '固定 main-session-archive。' },
          sessionId: { type: 'string', description: '来源主会话 id(仅不透明标识)。' },
          contentHash: { type: 'string', description: '内容指纹 sha256(防重复归档用)。' },
          timeSource: { type: 'string', description: '时间戳来源:provided 调用方给的 at / clock 服务端当前时间。' },
        },
        required: ['source'],
      },
      messages: {
        type: 'array',
        description: 'detailed:true 时才有;每条消息(正文完整,不截断)。',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            index: { type: 'integer', description: '第几条(0 起)。' },
            id: { type: 'string', description: '消息 id。' },
            role: { type: 'string', enum: ['user', 'model'], description: '作者。' },
            roleLabel: { type: 'string', description: '作者中文名。' },
            at: { type: 'integer', description: '时间戳。' },
            time: { type: 'string', description: '本地时间。' },
            text: { type: 'string', description: '正文(完整)。' },
            images: { type: 'array', items: { type: 'object' }, description: '图片引用(宿主 ImageAttachmentRef)。' },
            // 2026-12-15:用户点「创建任务」发的消息才有这个可选键(缺省 = 普通消息)。
            createTask: { type: 'boolean', description: 'true = 用户点「创建任务」发的这条消息(已请主会话用 taskboard_upsert 建任务)。' },
          },
        },
      },
    },
    required: ['id', 'subject', 'status', 'updatedAt', 'messageCount', 'unreplied'],
  }

  /** mailbox_list 的输出 schema。 */
  const LIST_OUTPUT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    properties: {
      summary: { type: 'string', description: '给模型读的人话结果(信箱摘要 + 逐串一行)。' },
      threads: { type: 'array', items: THREAD_VIEW_SCHEMA, description: '本次范围内的串(从新到旧)。' },
    },
    required: ['summary'],
  }

  /** mailbox_read / mailbox_reply 的输出 schema。 */
  const THREAD_OUTPUT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    properties: {
      summary: { type: 'string', description: '给模型读的人话结果。' },
      thread: THREAD_VIEW_SCHEMA,
    },
    required: ['summary'],
  }

  /** mailbox_create_thread 的输出 schema(新建或命中已归档的同内容串;字段给全,免得模型还要再调 mailbox_read 才知道 id/标题)。 */
  const CREATE_OUTPUT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    properties: {
      summary: { type: 'string', description: '给模型读的人话结果。' },
      thread: THREAD_VIEW_SCHEMA,
      threadId: { type: 'string', description: '新串 id;duplicate=true 时是同内容既有串的 id。' },
      title: { type: 'string', description: '显示标题(生成的短标题优先,其次 title / 主题)。自动标题生成中时为占位标题。' },
      messageCount: { type: 'integer', description: '消息条数(每条用户输入 + 每条回复各算一条)。' },
      createdAt: { type: 'integer', description: '串创建时间(毫秒时间戳)。' },
      updatedAt: { type: 'integer', description: '最后一条消息时间(毫秒时间戳)。' },
      created: { type: 'boolean', description: 'true = 这次新建并落盘;false = 同内容已有归档,没有重复写。' },
      duplicate: { type: 'boolean', description: 'true = 命中内容指纹相同的既有归档串。' },
      link: { type: 'string', description: '在界面里找到这条串的位置说明(信箱没有 URL 级深链,这是页内定位文本,不是可点网址)。' },
    },
    required: ['summary', 'thread', 'threadId', 'title', 'messageCount', 'createdAt', 'updatedAt', 'created', 'duplicate', 'link'],
  }

  /** mailbox_assign_agents 的输出 schema(第三十轮):回执 + 更新后的完整名单;不返回整条串,免得误以为改了消息。 */
  const ASSIGN_OUTPUT_SCHEMA = {
    type: 'object',
    additionalProperties: false,
    properties: {
      summary: { type: 'string', description: '给模型读的人话结果:改了哪条串、现在的指派名单、何时解绑。' },
      action: { type: 'string', description: 'updated = 名单有变化并已写入串记录;unchanged = 名单本来就是这样,没有写入。' },
      threadId: { type: 'string', description: '本次指派名单所属的串 id。' },
      assignedAgents: { type: 'array', items: { type: 'string' }, description: '更新后的完整指派名单(空数组 = 未指派,该串不再因指派名单被压住提醒)。' },
    },
    required: ['summary', 'action', 'threadId', 'assignedAgents'],
  }
  /**
   * 一条串的一行摘要(工具回执用;列表项比 describeThreadLines 更省上下文)。
   * @param {object} thread 规范串。
   * @returns {string} 形如「- 「主题」[m-1-9027] 未结 · 待回复 · 3 条消息 · 最后 2026-12-09 14:33」。
   */
  function threadRow(thread) {
    const view = threadView(thread)
    // 用显示标题(生成的短标题优先):模型读列表时看到的名字与用户在页面上看到的一致
    return '- 「' + displayTitleOf(thread) + '」[' + view.id + '] ' + view.statusLabel
      + (isMainArchivedThread(thread) ? ' · 主会话归档' : '')
      + (view.unreplied ? ' · 待回复' : '')
      + (Array.isArray(view.assignedAgents) ? ' · 指派代理:' + view.assignedAgents.join('、') : '')
      + ' · ' + view.messageCount + ' 条消息'
      + (view.updatedTime.length > 0 ? ' · 最后 ' + view.updatedTime : '')
  }

  // ── 四个工具 ────────────────────────────────────────────────────────────

  const listTool = {
    name: TOOL_LIST,
    description: '读当前会话的「信箱」页(会话视图第三个页签,形态像邮件:一串串问答)。'
      + '默认只给未结(open)的串,按最后消息时间从新到旧;每条一行摘要,省上下文。'
      + '搜索:query 按空格分词,**全部**词元都要命中(标题或主题或任一条消息,大小写无关),命中消息的首行会进摘要。'
      + 'status:open(默认)/ closed / all;limit 默认 ' + DEFAULT_LIST_LIMIT + ',上限 ' + MAX_LIST_LIMIT + '。'
      + '行尾的 [m-…] 就是 mailbox_read / mailbox_reply 要填的 threadId。'
      + '「待回复」= 串还开着且用户最后一条消息之后你还没回 —— 这种串会让你在停下时收到未回复提醒。'
      + '行尾出现「指派代理:…」= 主会话为这条串登记的在跑归属(mailbox_assign_agents);它与旧 label 关联取并集,不影响待回复状态。'
      + '什么时候调:收到「信箱」转发、要核对还有哪些串没回、或要拿 threadId 时;不要每轮调。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: '可选:搜索词,按空格分词,全部命中才算(标题 / 主题 + 全部消息)。' },
        status: { type: 'string', enum: LIST_SCOPES, description: '可选:open 只看未结(默认)/ closed 只看已结 / all 全部。' },
        limit: { type: 'integer', description: '可选:最多列几条,默认 ' + DEFAULT_LIST_LIMIT + ',上限 ' + MAX_LIST_LIMIT + '。' },
      },
      required: [],
    },
    output: {
      schema: LIST_OUTPUT_SCHEMA,
      /**
       * @param {object} _args 本次参数(未用到)。
       * @param {object} value execute 的返回值。
       * @returns {Array<object>} 落进会话历史的内容。
       */
      render(_args, value) {
        return [{ type: 'text', text: value.summary }]
      },
    },
    /**
     * @param {unknown} rawArgs 模型给的参数。
     * @param {{agent?: {session?: object}}} exec 工具执行上下文。
     * @returns {Promise<object>} {summary, threads}。
     * @throws {Error} 参数非法 / 没有所属会话。
     */
    async execute(rawArgs, exec) {
      const args = validateListArgs(rawArgs)
      const session = exec?.agent?.session
      if (session === undefined || session === null) throw new Error(TOOL_LIST + ' 需要属于一条 agent 会话')
      const board = boardOf(session)
      const found = searchThreads(board, args)
      const summary = summarize(board)
      const head = summary.threads === 0
        ? '信箱是空的(用户还没在「信箱」页写过东西)。'
        : describeBoard(board) + '。'
      const scopeText = args.status === 'all' ? '全部' : args.status === 'closed' ? '已结' : '未结'
      const queryText = found.terms.length === 0 ? '' : '(搜索:' + found.query.trim() + ')'
      const rows = found.entries.map((entry) => threadRow(entry.thread))
      const body = [head + '范围:' + scopeText + queryText + ',命中 ' + found.matched + ' 个'
        + (found.hidden > 0 ? '(另有 ' + found.hidden + ' 个没显示,加大 limit)' : '') + '。']
      if (rows.length > 0) body.push(...rows)
      else body.push('- (没有命中的串)')
      body.push('读整串用 mailbox_read({"threadId":"m-…"});回复用 mailbox_reply({"threadId":"m-…","text":"…"})。')
      return {
        summary: body.join('\n'),
        threads: found.entries.map((entry) => threadView(entry.thread)),
      }
    },
  }

  const readTool = {
    name: TOOL_READ,
    description: '读信箱里某一条串的**全部消息**(正文完整,不做截断)。'
      + '什么时候调:收到信箱转发但需要看上下文、或要确认用户前几轮说过什么。'
      + '返回每条的序号 [i/N]、作者(用户 / 模型)、时间与正文;带图的会列出图片张数与尺寸。'
      + 'threadId 来自 mailbox_list 的行尾 [m-…],不要自己造。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        threadId: { type: 'string', description: '串 id(必填),形如 m-1-9027。' },
      },
      required: ['threadId'],
    },
    output: {
      schema: THREAD_OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: value.summary }]
      },
    },
    /**
     * @param {unknown} rawArgs 模型给的参数。
     * @param {{agent?: {session?: object}}} exec 工具执行上下文。
     * @returns {Promise<object>} {summary, thread}。
     * @throws {Error} 参数非法 / 没有所属会话 / 串不存在。
     */
    async execute(rawArgs, exec) {
      const args = validateReadArgs(rawArgs)
      const session = exec?.agent?.session
      if (session === undefined || session === null) throw new Error(TOOL_READ + ' 需要属于一条 agent 会话')
      const board = boardOf(session)
      const thread = findThread(board, args.threadId)
      if (thread === undefined) {
        const choices = board.threads.map((item) => item.id + '「' + item.subject + '」').join('、')
        throw new Error('没有这个串:' + args.threadId + (choices.length === 0 ? '(信箱是空的)' : '(现有:' + choices + ')'))
      }
      const view = threadView(thread, { detailed: true })
      const lines = ['串「' + view.subject + '」[' + view.id + '] ' + view.statusLabel
        + (view.unreplied ? ' · 待回复' : '') + ' · ' + view.messageCount + ' 条消息', '']
      if (isMainArchivedThread(thread)) {
        lines.push('来源:主会话归档(把主会话里已经答完的问答原样留存;最后一条是回复,不算待回复、不会触发未回复提醒)。', '')
      }
      lines.push(...describeMessagesLines(thread))
      if (Array.isArray(view.assignedAgents)) {
        lines.push('', '指派代理:' + view.assignedAgents.join(', ') + '(名单里任一代理在 running 时,该串不催未回复;代理停下 / 解绑后恢复)。')
      }
      if (isUnreplied(thread)) {
        lines.push('', '这条串还在等你回复:mailbox_reply({"threadId":"' + view.id + '","text":"…"}).')
      }
      return { summary: lines.join('\n'), thread: view }
    },
  }

  const replyTool = {
    name: TOOL_REPLY,
    description: '往信箱里指定的串追加一条**你的回复**(页面「信箱」页签里能看到)。'
      + '回复只进信箱,不会出现在对话正文里;用户看信箱时按串阅读。'
      + 'threadId 必须是 mailbox_list / mailbox_read 里出现过的 id(不要自己造);已结(closed)的串不能回复。'
      + '什么时候调:用户发到信箱里的问题/讨论要你答,或未回复提醒点名了某个串时。'
      + '一次调用只回一条串;要回多个串就调多次。回复正文上限 ' + MAX_MESSAGE_CHARS + ' 字符。'
      + '别把回复再写进对话正文 —— 用户要的是串里的答案。'
      + '若这条串曾用 mailbox_assign_agents 登记过指派代理:回复完(或改派后)及时用 mode:"remove" 摘掉自己 / 用 mode:"set" 整体替换;解绑后若串仍待回复且你停下,会照常恢复提醒。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        threadId: { type: 'string', description: '串 id(必填),形如 m-1-9027,来自 mailbox_list / mailbox_read。' },
        text: { type: 'string', description: '回复正文(必填,最多 ' + MAX_MESSAGE_CHARS + ' 字符)。支持换行与 Markdown。' },
      },
      required: ['threadId', 'text'],
    },
    output: {
      schema: THREAD_OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: value.summary }]
      },
    },
    /**
     * @param {unknown} rawArgs 模型给的参数。
     * @param {{agent?: {session?: object}}} exec 工具执行上下文。
     * @returns {Promise<object>} {summary, thread}。
     * @throws {Error} 参数非法 / 没有所属会话 / 串不存在或已结 / 写入失败。
     */
    async execute(rawArgs, exec) {
      const args = validateReplyArgs(rawArgs)
      const session = exec?.agent?.session
      if (session === undefined || session === null) throw new Error(TOOL_REPLY + ' 需要属于一条 agent 会话')
      const board = boardOf(session)
      let result
      try {
        result = appendMessage(board, { threadId: args.threadId, role: 'model', text: args.text, at: now() })
      } catch (error) {
        throw new Error(String(error?.message ?? error))
      }
      // 幂等:与上一条模型回复逐字相同且在窗口内 ⇒ 不重复落盘,也不 commit(板没变)
      if (result.duplicate === true) {
        const existing = threadView(result.thread, { detailed: true })
        return {
          summary: '这条回复已经在串「' + existing.subject + '」[' + existing.id + '] 里了(与上一条模型消息逐字相同,'
            + '间隔 ≤ ' + Math.round(DUPLICATE_REPLY_WINDOW_MS / 60000) + ' 分钟)。没有重复写;'
            + '串里现在共 ' + existing.messageCount + ' 条消息。若不是重试,请改写措辞再发。',
          thread: existing,
        }
      }
      commit(session, result.board)
      const view = threadView(result.thread)
      const index = result.thread.messages.length
      const lines = [
        '已回复到串「' + view.subject + '」[' + view.id + '](这是第 ' + index + ' 条消息,串里共 ' + view.messageCount + ' 条)。',
        '回复只进信箱,页面「信箱」页签里能看到;对话正文不需要再重复一遍。',
      ]
      if (result.thread.status === 'open' && isUnreplied(result.thread) === false) {
        lines.push('这个串现在不欠回复了(最后一条消息是你写的)。')
      }
      return { summary: lines.join('\n'), thread: view }
    },
  }

  // 2026-12-17:insert-create-tool

  /**
   * 2026-12-17:主会话归档写新串。
   *
   * 为什么单开一个工具而不是放开页面的写通道:页面 create-thread 写的是"用户在信箱里发来信",会整段转发、变成待回复;
   * 这里写的是主会话**已经答完**的问答留档,不通知/不唤醒、不占待回复。只有主会话可调用(子代理即使被误放进工具面也会在这里被拒),
   * 页面 HTTP 路由不暴露这个 op。
   */
  const createTool = {
    name: TOOL_CREATE,
    description: '把主会话里已经答完的一轮或多轮「用户输入 + 你的回复」原样归档成信箱的一条新串(用户能在信箱页签打开、阅读、继续回复)。'
      + '只在用户要求把主会话问答留档/转到信箱,或确有必要留存已完成的回复时调用;不要用它向用户提问、催回复,也不要把未回答或现编的内容归档。'
      + '仅主会话可调用(子代理会被拒)。items 与 messages 二选一:items 每项 {user_text, reply_text};messages 按 user→assistant 严格交替、以 assistant 结尾(多轮 U1,A1,U2,A2)。'
      + '正文保留换行 / Markdown,每条上限 ' + MAX_MESSAGE_CHARS + ' 字符,最多 ' + MAX_ARCHIVE_ITEMS + ' 轮。title 省略则从首条用户输入自动生成短标题;at 省略用当前时间。'
      + '同内容重复调用返回已有串、不重复建。新串标「主会话归档」,末条是回复,不算待回复、不触发未回复提醒。返回 threadId、title、messageCount、createdAt/updatedAt、link 与 thread。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        items: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_ARCHIVE_ITEMS,
          description: '问答对数组(与 messages 二选一,不要同时给)。每项一对「用户输入 + 对应回复」,多项按对话时间顺序排;最多 ' + MAX_ARCHIVE_ITEMS + ' 对。',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              user_text: { type: 'string', description: '用户在主会话里说的原文(role=user,界面显示为「用户 / 我」)。必填非空,≤' + MAX_MESSAGE_CHARS + ' 字符;勿加「用户:」前缀或改写。' },
              reply_text: { type: 'string', description: '主会话对这条用户输入的真实回复原文(role=model,界面显示为「主会话」)。必填非空,≤' + MAX_MESSAGE_CHARS + ' 字符;不要为凑对被拒而现编。' },
            },
            required: ['user_text', 'reply_text'],
          },
        },
        messages: {
          type: 'array',
          minItems: 2,
          maxItems: MAX_MESSAGES,
          description: '按顺序排列的消息数组(与 items 二选一,不要同时给)。role 只能是 user / assistant,必须 user→assistant 严格交替,以 user 开头、assistant 结尾;2–' + MAX_MESSAGES + ' 条(最多 ' + MAX_ARCHIVE_ITEMS + ' 轮)。',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              role: { type: 'string', enum: ['user', 'assistant'], description: 'user = 用户原话;assistant = 主会话回复。' },
              text: { type: 'string', description: '该条原文,非空,≤' + MAX_MESSAGE_CHARS + ' 字符;保留换行与 Markdown。' },
            },
            required: ['role', 'text'],
          },
        },
        title: { type: 'string', maxLength: 120, description: '可选:新串标题(相当于手填主题,≤120 字符)。给了就不再自动生成短标题;省略则按现有机制用独立模型调用从首条用户输入生成短标题,失败时用首行兜底。' },
        at: { type: 'integer', description: '可选:归档时间(正整数毫秒时间戳);整条归档串的创建 / 消息 / 更新时间都用它。省略 = 服务端当前时间。只在明确要保留原对话时间时传。' },
      },
      required: [],
    },
    output: {
      schema: CREATE_OUTPUT_SCHEMA,
      /**
       * @param {object} _args 本次参数(未用到)。
       * @param {object} value execute 的返回值。
       * @returns {Array<object>} 落进会话历史的内容。
       */
      render(_args, value) {
        return [{ type: 'text', text: value.summary }]
      },
    },
    /**
     * @param {unknown} rawArgs 模型给的参数。
     * @param {{agent?: {session?: object}}} exec 工具执行上下文。
     * @returns {Promise<object>} {summary, thread, threadId, title, messageCount, createdAt, updatedAt, created, duplicate, link}。
     * @throws {Error} 参数非法 / 没有所属会话 / 来自子代理 / 信箱已满 / 写入失败。
     */
    async execute(rawArgs, exec) {
      const args = validateCreateArgs(rawArgs)
      const session = exec?.agent?.session
      if (session === undefined || session === null) throw new Error(TOOL_CREATE + ' 需要属于一条 agent 会话')
      // 技术兜底:白名单 / 子代理 deny 之外再按会话来源挡一层 —— 归档是主会话对用户说过的话的留档,子代理不能往里写。
      if (session.header?.origin === 'subagent') {
        throw new Error(TOOL_CREATE + ' 只能由主会话调用;子代理不能归档主会话对话')
      }
      const board = boardOf(session)
      const contentHash = archiveContentHash(args.messages)
      // 幂等:同一会话里相同 role+text 序列已经归档过 → 直接返回既有串,不 commit、不重复写。
      const existing = findArchivedByHash(board, contentHash)
      if (existing !== undefined) {
        const existingView = threadView(existing)
        const existingTitle = displayTitleOf(existing)
        const existingLink = archiveLinkOf(existingTitle, existingView.id)
        const summary = '同样内容的问答已经归档在信箱串「' + existingTitle + '」[' + existingView.id + '] 里了(内容指纹相同),没有重复创建。'
          + '现有 ' + existingView.messageCount + ' 条消息,状态:' + existingView.statusLabel + ',最后一条时间 ' + existingView.updatedTime + '。'
          + '位置:' + existingLink
        return {
          summary,
          thread: existingView,
          threadId: existingView.id,
          title: existingTitle,
          messageCount: existingView.messageCount,
          createdAt: existingView.createdAt,
          updatedAt: existingView.updatedAt,
          created: false,
          duplicate: true,
          link: existingLink,
        }
      }
      const at = args.at ?? now()
      let result
      try {
        result = createArchivedThread(board, {
          messages: args.messages,
          title: args.title,
          at,
          sessionId: typeof session.id === 'string' ? session.id : '',
          contentHash,
          timeSource: args.at === undefined ? 'clock' : 'provided',
        })
      } catch (error) {
        throw new Error(String(error?.message ?? error))
      }
      // 只落盘:不 queueAndDeliver / 不写 pendingChanges —— 归档是主会话自己写的留档,不是用户新来信,不该唤醒自己或伪造来信。
      commit(session, result.board)
      const firstUserText = args.messages[0].text
      // title 省略才走自动短标题(与页面 create-thread 同一套 requestTitle + 立刻兜底,绝不把串留在 pending 等不到结果)。
      if (result.subjectProvided !== true) {
        const request = requestTitle(session, result.thread.id, firstUserText)
        if (request.started !== true) applyFallbackTitle(session, result.thread.id, firstUserText, request.reason)
      }
      const responseBoard = result.subjectProvided === true ? result.board : boardOf(session)
      const thread = findThread(responseBoard, result.thread.id) ?? result.thread
      const view = threadView(thread)
      const title = displayTitleOf(thread)
      const link = archiveLinkOf(title, view.id)
      const titleNote = result.subjectProvided === true
        ? '使用你给的 title(手填,不自动生成)'
        : view.titleSource === 'pending'
          ? '自动短标题生成中,先显示首条用户输入兜底'
          : view.titleSource === 'fallback'
            ? '自动短标题未生成,先用正文首行兜底(' + (view.titleError.length > 0 ? view.titleError : 'unknown') + ')'
            : '自动短标题'
      const timeNote = view.updatedTime.length > 0 ? view.updatedTime : String(view.updatedAt)
      const sourceSession = typeof view.metadata?.sessionId === 'string' && view.metadata.sessionId.length > 0
        ? view.metadata.sessionId : '未记录'
      const lines = [
        '已把 ' + (view.messageCount / 2) + ' 轮问答归档成信箱新串「' + title + '」[' + view.id + ']。',
        '共 ' + view.messageCount + ' 条消息(用户输入 role=user → 你的回复 role=model,原样保存);标题:' + titleNote + '。',
        '时间:' + timeNote + '(' + (args.at === undefined ? '服务端当前时间' : '调用方传入的 at') + ');来源:主会话归档(会话 ' + sourceSession + ')。',
        '串是未结(open),但最后一条是模型回复,所以不算待回复、不会触发未回复提醒;用户可在信箱里接着回复。位置:' + link,
      ]
      return {
        summary: lines.join('\n'),
        thread: view,
        threadId: view.id,
        title,
        messageCount: view.messageCount,
        createdAt: view.createdAt,
        updatedAt: view.updatedAt,
        created: true,
        duplicate: false,
        link,
      }
    },
  }

  /**
   * 第三十轮(2026-12-17,方案3):mailbox_assign_agents —— 给信箱串持久保存「指派代理」名单。
   *
   * 为什么要有它:原生 send_message 续跑老代理时 label 不变,旧 [mailbox=…] 只认首次创建的串;
   * 名单是主会话显式声明的归属,未回复提醒判定时与旧 label 取并集。只登记元数据,不发消息、不改串状态或未读;
   * 仅主会话可调用(子代理会话在 execute 里被拒;子代理 gate 的 mailbox_* 通配也挡)。
   */
  const assignTool = {
    name: TOOL_ASSIGN,
    description: '给信箱里的某条串保存「指派代理」名单(随串记录持久保存,重启 / 投影重建后仍在)。'
      + '提醒判定:名单里任一代理当前在 running(名字与 list_agents 里显示的完全相同),该串就算有人在做,不会被未回复提醒催;代理停下后若串仍待回复(open 且最后一条是用户写的),恢复提醒。'
      + '它与 subagent 调用里传 mailboxThreadId 写进 label 的旧关联取并集,不替换旧逻辑;主会话归档串本来不欠回复,名单只在之后变待回复时起作用。'
      + '怎么用:①启动或续跑任何子代理去做某条串之前(包括用 send_message 唤醒老代理、或让旧代理改做新串),先调用本工具把它指派到对应串;②同一代理同一时刻只应指派给正在做的那件事;③代理回复完成、被改派或不再需要它压住提醒时,及时解绑 —— 整体换人 / 清空用默认 mode:"set" + agents(清空传 []),只追加用 mode:"add",只摘掉某个代理用 mode:"remove"。'
      + '这是显式登记:忘了绑定仍会被照常催;忘了解绑会在该代理再次 running 时错误压住串;一个代理同时留在多个条目的名单里且 running 时这些条目都会被压住(分不清它此刻在做哪件),所以换串务必先从旧串摘掉。'
      + '只登记归属:不发消息、不回复、不唤醒或中断任何代理,也不改串的已结 / 待回复状态。只对主会话开放,子代理不能调用。'
      + '名字照抄 list_agents 里显示的原样小写名(如 helper-1;嵌套写 a/b;历史上无名的代理显示的是 Session id),不要填 lead、不要自己造别名;最多 ' + MAX_ASSIGNED_AGENTS + ' 个,每个 ≤' + MAX_ASSIGNED_AGENT_NAME_CHARS + ' 字符。'
      + '参数:{threadId:串 id(必填,形如 m-1-9027,来自 mailbox_list / mailbox_read), agents:[代理名…], mode?: "set"(默认,整体替换;[] 清空)| "add"(追加)| "remove"(移除)}。回执给更新后的完整名单。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        threadId: { type: 'string', description: '串 id(必填),形如 m-1-9027,来自 mailbox_list / mailbox_read。' },
        agents: { type: 'array', items: { type: 'string' }, description: '代理名列表(照抄 list_agents 里显示的名字,如 helper-1 或 a/b;历史上无名的填 Session id)。set: 目标名单,[] = 清空;add: 要追加的名字;remove: 要移除的名字。最多 ' + MAX_ASSIGNED_AGENTS + ' 个,每个 ≤' + MAX_ASSIGNED_AGENT_NAME_CHARS + ' 字符;不含 lead。' },
        mode: { type: 'string', enum: AGENT_ASSIGN_MODES, description: '可选:set(默认)= 整体替换为 agents;add = 在当前名单上追加;remove = 从名单移除。' },
      },
      required: ['threadId', 'agents'],
    },
    output: {
      schema: ASSIGN_OUTPUT_SCHEMA,
      /**
       * @param {object} _args 本次参数(未用到)。
       * @param {object} value execute 的返回值。
       * @returns {Array<{type: string, text: string}>} 落进会话历史的内容。
       */
      render(_args, value) {
        return [{ type: 'text', text: value.summary }]
      },
    },
    /**
     * @param {unknown} rawArgs 模型给的参数:{threadId, agents, mode?}。
     * @param {{agent?: {session?: object}}} exec 工具执行上下文。
     * @returns {Promise<{summary: string, action: string, threadId: string, assignedAgents: string[]}>} 回执。
     * @throws {Error} 参数非法 / 没有所属会话 / 子代理调用 / 串不存在或名单非法 / 写入失败。
     */
    async execute(rawArgs, exec) {
      const args = validateAssignArgs(rawArgs)
      const session = exec?.agent?.session
      if (session === undefined || session === null) throw new Error(TOOL_ASSIGN + ' 需要属于一条 agent 会话')
      // 技术兜底:子代理 deny 的 mailbox_* 通配之外再按会话来源挡一层 —— 指派名单只该由主会话维护
      if (session.header?.origin === 'subagent') throw new Error(TOOL_ASSIGN + ' 只能由主会话调用;子代理不能修改信箱串的指派代理名单')
      const board = boardOf(session)
      // assignThreadAgents 先校验并算出新板,任何非法都抛在 commit 之前,不会写坏串记录
      const result = assignThreadAgents(board, { threadId: args.threadId, agents: args.agents, mode: args.mode })
      if (result.action !== 'unchanged') commit(session, result.board)
      const thread = result.thread
      const title = displayTitleOf(thread)
      const listText = result.assignedAgents.length > 0 ? result.assignedAgents.join(', ') : '(空)'
      const lines = []
      if (result.action === 'unchanged') lines.push('信箱串「' + title + '」[' + thread.id + '] 的指派代理名单没有变化:' + listText + '。')
      else if (result.assignedAgents.length === 0) lines.push('已清空信箱串「' + title + '」[' + thread.id + '] 的指派代理名单;该串不再因指派名单被压住未回复提醒(旧 label 关联照旧生效)。')
      else lines.push('已更新信箱串「' + title + '」[' + thread.id + '] 的指派代理名单:' + listText + '。')
      lines.push('名单里任一代理在 running 时该串不催回复;代理停下后若串仍待回复(open 且最后一条是用户写的),恢复提醒。')
      if (result.assignedAgents.length > 0 && isUnreplied(thread) !== true) {
        lines.push('注意:该串当前不欠回复(已结或最后一条不是用户消息),不会触发未回复提醒;名单照常保存,之后待回复时生效。')
      }
      if (result.assignedAgents.length > 0) lines.push('代理回复完成 / 改派后请及时解绑(mode:"remove" 或 mode:"set" 整体替换);同一代理同一时刻只应指派给正在做的这件事。')
      return { summary: lines.join('\n'), action: result.action, threadId: thread.id, assignedAgents: [...result.assignedAgents] }
    },
  }
  // ── HTTP:页面写通道 ────────────────────────────────────────────────────

  /**
   * Origin 是否与请求本身同源(请求 URL 或 Host 头任一能对上就算)。
   * @param {Request} request 入站请求。
   * @param {string} origin 请求头里的 Origin。
   * @param {(name: string) => (string|undefined)} read 读请求头。
   * @returns {boolean} true = 同源。
   */
  function originMatchesRequest(request, origin, read) {
    let expected = ''
    try {
      expected = new URL(request.url).origin
    } catch {
      expected = ''
    }
    if (expected.length > 0 && origin === expected) return true
    const host = read('host')
    if (typeof host === 'string' && host.length > 0) {
      try {
        if (origin === new URL('http://' + host).origin) return true
        if (origin === new URL('https://' + host).origin) return true
      } catch {
        // Host 不是合法 authority:交给下面的 false
      }
    }
    return false
  }

  /**
   * 判定一次写请求是不是**页面**发的(三条判据,任一不满足即拒):
   *   1. 带页面标记头 x-mailbox-client: page(跨站页面加自定义头会触发预检,本路由不答预检);
   *   2. 有 Origin 时必须同源;
   *   3. 有 Sec-Fetch-Site 时必须是 same-origin / none。
   * 模型侧没有这条路由 —— 它只能经 mailbox_reply 写,回复也是 model 身份。
   *
   * @param {Request} request 入站请求。
   * @returns {{ok: boolean, reason?: string}} 判定(ok=false 时 reason 给人看)。
   */
  function checkPageRequest(request) {
    const headers = request === null || request === undefined ? undefined : request.headers
    const read = (name) => (headers !== undefined && headers !== null && typeof headers.get === 'function' ? headers.get(name) : undefined)
    const marker = read(PAGE_CLIENT_HEADER)
    if (marker !== PAGE_MARKER) {
      return { ok: false, reason: '只接受页面请求:缺少 ' + PAGE_CLIENT_HEADER + ': ' + PAGE_MARKER + ' 头' }
    }
    const site = read('sec-fetch-site')
    if (typeof site === 'string' && site.length > 0 && site !== 'same-origin' && site !== 'none') {
      return { ok: false, reason: '只接受页面请求:Sec-Fetch-Site=' + site }
    }
    const origin = read('origin')
    if (typeof origin === 'string' && origin.length > 0 && originMatchesRequest(request, origin, read) !== true) {
      return { ok: false, reason: '只接受页面请求:来源不匹配(' + origin + ')' }
    }
    return { ok: true }
  }

  /**
   * 取图闸门:GET 由 img src 发起,带不了自定义头,所以只做同源判定 + 引用自证。
   * @param {Request} request 入站请求。
   * @returns {{ok: boolean, reason?: string}} 判定。
   */
  function checkSameOriginRequest(request) {
    const headers = request === null || request === undefined ? undefined : request.headers
    const read = (name) => (headers !== undefined && headers !== null && typeof headers.get === 'function' ? headers.get(name) : undefined)
    const site = read('sec-fetch-site')
    if (typeof site === 'string' && site.length > 0 && site !== 'same-origin' && site !== 'none') {
      return { ok: false, reason: '只接受同源取图:Sec-Fetch-Site=' + site }
    }
    const origin = read('origin')
    if (typeof origin === 'string' && origin.length > 0 && originMatchesRequest(request, origin, read) !== true) {
      return { ok: false, reason: '只接受同源取图:来源不匹配(' + origin + ')' }
    }
    return { ok: true }
  }

  /**
   * 造一个 JSON 响应。
   * @param {unknown} body 会被 JSON.stringify 的值。
   * @param {number} [status] HTTP 状态码。
   * @returns {Response} 响应对象。
   */
  function jsonResponse(body, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    })
  }

  /**
   * 页面写通道。
   *
   * GET  ?sessionId=...                     读当前信箱(排障/首屏兜底)
   * POST {sessionId, op:'create-thread', subject?, text, images?, createTask?}   新串(第一条消息就是用户输入,**整段转发**)
   * POST {sessionId, op:'append-message', threadId, text, images?, createTask?}  往已有串追加一条用户消息(同样整段转发)
   * createTask:true = 用户点的是「创建任务」:消息照常落盘转发,notice 里按这个标记多带一段 taskboard_upsert 指令
   * POST {sessionId, op:'close-thread', threadId}                   用户结掉一个串(不再提醒)
   * POST {sessionId, op:'reopen-thread', threadId}                  用户重新打开一个串
   *
   * 写成功后立即 queueAndDeliver:把 notice followup 给活着的 Agent 并触发一轮;
   * 只有投递不成时才退回 pre-step 的下一次请求注入。响应里的 delivered 告诉页面走了哪条。
   *
   * @param {Request} request 入站请求。
   * @param {{sessions?: object, agents?: object, attachments?: object}} services 需要的宿主服务。
   * @returns {Promise<Response>} JSON 响应。
   */
  async function handleWrite(request, services) {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (request.method === 'GET' || request.method === 'HEAD') {
      const sessionId = url.searchParams.get('sessionId')
      if (sessionId === null || sessionId.length === 0) return jsonResponse({ ok: false, error: '缺少 sessionId 查询参数' }, 400)
      const session = services?.sessions?.get?.(sessionId)
      if (session === undefined) return jsonResponse({ ok: false, error: '会话不在线:' + sessionId }, 404)
      const board = boardOf(session)
      return jsonResponse({
        ok: true,
        view: { threads: board.threads.map((thread) => threadView(thread, { detailed: true })) },
        summary: describeBoard(board),
      })
    }
    const gate = checkPageRequest(request)
    if (gate.ok !== true) return jsonResponse({ ok: false, code: 'MAILBOX_PAGE_ONLY', error: gate.reason }, 403)
    let body
    try {
      body = await request.json()
    } catch {
      return jsonResponse({ ok: false, error: '请求体不是合法 JSON' }, 400)
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return jsonResponse({ ok: false, error: '请求体必须是对象' }, 400)
    }
    const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
    if (sessionId.length === 0) return jsonResponse({ ok: false, error: '需要 sessionId' }, 400)
    const session = services?.sessions?.get?.(sessionId)
    if (session === undefined) return jsonResponse({ ok: false, error: '会话不在线:' + sessionId }, 404)
    const op = typeof body.op === 'string' ? body.op : ''
    if (!ROUTE_OPS.includes(op)) {
      return jsonResponse({ ok: false, error: '不支持的 op:' + (op.length === 0 ? '(空)' : op) + '(只支持 ' + ROUTE_OPS.join(' / ') + ')' }, 400)
    }
    const before = boardOf(session)
    // 2026-12-15:「创建任务」按钮的标记。只认严格 true(老页面不发这个键 → 行为一个字不变)。
    const createTask = body.createTask === true
    if (op === 'create-thread') {
      let images
      try {
        images = requireImages(body.images, '图片')
      } catch (error) {
        return jsonResponse({ ok: false, code: 'MAILBOX_IMAGE_INVALID', error: String(error?.message ?? error) }, 400)
      }
      let next
      try {
        next = createThread(before, { subject: body.subject, text: body.text, images, at: now(), createTask })
      } catch (error) {
        return jsonResponse({ ok: false, code: 'MAILBOX_INPUT_INVALID', error: String(error?.message ?? error) }, 400)
      }
      try {
        commit(session, next.board)
      } catch (error) {
        return jsonResponse({ ok: false, error: '写入会话日志失败:' + String(error?.message ?? error) }, 500)
      }
      const forward = await verifyForwardImages(noticeImageRefs({ images }), services?.attachments)
      const delivery = queueAndDeliver(session, {
        kind: 'thread-created',
        threadId: next.thread.id,
        subject: next.thread.subject,
        text: next.message.text,
        ...(next.message.createTask === true ? { createTask: true } : {}),
        ...forwardPatch(forward),
      }, services?.agents)
      // 2026-12-14:用户没填主题 ⇒ 正文**进库之后**异步起一次短标题生成(不 await、不阻塞这条回执)。
      // 为什么是这个时候:标题要读的就是这段正文,而页面此刻已经能拿到"首行兜底"的占位标题;
      // 手填了主题的串不调(subjectProvided=true)—— 手填是最强意图,一个字段都不动。
      if (next.subjectProvided !== true) {
        const request = requestTitle(session, next.thread.id, next.message.text)
        // 引擎没装配 / 取不到路由:立刻把占位标题标成 fallback 并记原因(titleError),
        // 否则这条串的 titleSource 会永远停在 pending,页面上的"生成中"角标也永远不消失。
        if (request.started !== true) applyFallbackTitle(session, next.thread.id, next.message.text, request.reason)
      }
      // 上面那次兜底可能刚提交了一条新记录:回执按**当下**的板给学生,免得页面先收到"生成中"再跳一次。
      // (标题生成成功是异步的,那条记录走投影帧,不在这条回执里 —— 这正是"不阻塞"的含义。)
      const responseBoard = next.subjectProvided === true ? next.board : boardOf(session)
      const responseThread = findThread(responseBoard, next.thread.id) ?? next.thread
      return jsonResponse({
        ok: true,
        changed: true,
        threadId: next.thread.id,
        thread: threadView(responseThread, { detailed: true }),
        view: { threads: responseBoard.threads.map((thread) => threadView(thread, { detailed: true })) },
        summary: describeBoard(next.board),
        delivered: delivery.delivered,
        immediate: delivery.immediate === true,
        delivery: delivery.delivered ? 'sent' : 'pending',
      })
    }
    if (op === 'append-message') {
      let images
      try {
        images = requireImages(body.images, '图片')
      } catch (error) {
        return jsonResponse({ ok: false, code: 'MAILBOX_IMAGE_INVALID', error: String(error?.message ?? error) }, 400)
      }
      let next
      try {
        next = appendMessage(before, {
          threadId: body.threadId,
          role: 'user',
          text: body.text,
          images,
          at: now(),
          createTask,
        })
      } catch (error) {
        return jsonResponse({ ok: false, code: 'MAILBOX_INPUT_INVALID', error: String(error?.message ?? error) }, 400)
      }
      try {
        commit(session, next.board)
      } catch (error) {
        return jsonResponse({ ok: false, error: '写入会话日志失败:' + String(error?.message ?? error) }, 500)
      }
      const forward = await verifyForwardImages(noticeImageRefs({ images }), services?.attachments)
      const delivery = queueAndDeliver(session, {
        kind: 'message-added',
        threadId: next.thread.id,
        subject: next.thread.subject,
        text: next.message.text,
        messageIndex: next.thread.messages.length,
        ...(next.message.createTask === true ? { createTask: true } : {}),
        ...forwardPatch(forward),
      }, services?.agents)
      return jsonResponse({
        ok: true,
        changed: true,
        threadId: next.thread.id,
        reopened: next.reopened === true,
        thread: threadView(next.thread, { detailed: true }),
        view: { threads: next.board.threads.map((thread) => threadView(thread, { detailed: true })) },
        summary: describeBoard(next.board),
        delivered: delivery.delivered,
        immediate: delivery.immediate === true,
        delivery: delivery.delivered ? 'sent' : 'pending',
      })
    }
    // close-thread / reopen-thread
    let next
    try {
      next = setThreadStatus(before, { threadId: body.threadId, status: op === 'close-thread' ? 'closed' : 'open', at: now() })
    } catch (error) {
      return jsonResponse({ ok: false, code: 'MAILBOX_THREAD_INVALID', error: String(error?.message ?? error) }, 400)
    }
    if (next.changed !== true) {
      return jsonResponse({
        ok: true,
        changed: false,
        threadId: next.thread.id,
        thread: threadView(next.thread, { detailed: true }),
        view: { threads: next.board.threads.map((thread) => threadView(thread, { detailed: true })) },
        summary: describeBoard(next.board),
        delivered: false,
        immediate: false,
        delivery: 'none',
      })
    }
    try {
      commit(session, next.board)
    } catch (error) {
      return jsonResponse({ ok: false, error: '写入会话日志失败:' + String(error?.message ?? error) }, 500)
    }
    const delivery = queueAndDeliver(session, {
      kind: op === 'close-thread' ? 'thread-closed' : 'thread-reopened',
      threadId: next.thread.id,
      subject: next.thread.subject,
    }, services?.agents)
    return jsonResponse({
      ok: true,
      changed: true,
      threadId: next.thread.id,
      thread: threadView(next.thread, { detailed: true }),
      view: { threads: next.board.threads.map((thread) => threadView(thread, { detailed: true })) },
      summary: describeBoard(next.board),
      delivered: delivery.delivered,
      immediate: delivery.immediate === true,
      delivery: delivery.delivered ? 'sent' : 'pending',
    })
  }

  // ── HTTP:图片通道(贴图 / 取图) ──────────────────────────────────────────

  /**
   * 注册期自检:带 GET/HEAD 的精确路由**不能**用 streaming 模式(连接层会给 GET 塞请求体 → 一律 400)。
   * @param {{path: string, methods: Array<string>, requestBody: string}} route 待注册的路由。
   * @returns {void}
   * @throws {Error} 带 GET/HEAD 却声明 streaming。
   */
  function assertRouteBodyMode(route) {
    const methods = Array.isArray(route?.methods) ? route.methods : []
    const hasBodylessMethod = methods.includes('GET') || methods.includes('HEAD')
    if (hasBodylessMethod && route?.requestBody === 'streaming') {
      throw new Error('[mailbox] ' + String(route?.path) + ' 同时声明了 GET/HEAD 与 requestBody:streaming —— 连接层会给 GET/HEAD 也塞请求体,结果是一律 400;改成 buffered')
    }
  }

  /**
   * 从查询串折出一份图片引用(取图用);形状不对返回 undefined。
   * @param {URL} url 请求 URL。
   * @returns {object|undefined} 引用。
   */
  function imageRefFromQuery(url) {
    const number = (key) => {
      const raw = url.searchParams.get(key)
      if (raw === null || raw.length === 0) return 0
      const value = Number(raw)
      return Number.isSafeInteger(value) && value > 0 ? value : 0
    }
    const name = url.searchParams.get('name')
    return normalizeImageRef({
      attachmentId: url.searchParams.get('attachmentId') ?? '',
      mediaType: url.searchParams.get('mediaType') ?? '',
      bytes: number('bytes'),
      width: number('width'),
      height: number('height'),
      ...name === null || name.length === 0 ? {} : { name },
    })
  }

  /**
   * 从请求里取"分桶键"。**不可信输入**:只做格式白名单,非法/缺失一律落到全局桶。
   * @param {URL} url 请求 URL。
   * @returns {{keys: Array<string>, degraded: boolean}} 桶名列表 + 是否降级。
   */
  function uploadBuckets(url) {
    const raw = String(url.searchParams.get('sessionId') ?? '').trim()
    if (raw.length === 0 || !IMAGE_SESSION_ID_PATTERN.test(raw)) return { keys: [GLOBAL_BUCKET], degraded: true }
    return { keys: ['session:' + raw, GLOBAL_BUCKET], degraded: false }
  }

  /**
   * **检查**有没有名额(不扣)。被 413/415 拒掉的请求不该占额度,所以"扣"放在校验全过之后。
   * @param {Array<string>} keys 桶名列表。
   * @returns {{ok: boolean, retryAfterMs?: number}} 判定。
   */
  function peekUploadSlot(keys) {
    const at = now()
    let retryAfterMs = 0
    for (const key of keys) {
      const limit = key === GLOBAL_BUCKET ? IMAGE_UPLOAD_GLOBAL_LIMIT_PER_WINDOW : IMAGE_UPLOAD_LIMIT_PER_WINDOW
      const kept = (uploadWindows.get(key) ?? []).filter((stamp) => at - stamp < IMAGE_UPLOAD_WINDOW_MS)
      uploadWindows.set(key, kept)
      if (kept.length >= limit) {
        const oldest = kept.length > 0 ? kept[0] : at
        retryAfterMs = Math.max(retryAfterMs, IMAGE_UPLOAD_WINDOW_MS - (at - oldest))
      }
    }
    return retryAfterMs > 0 ? { ok: false, retryAfterMs } : { ok: true }
  }

  /**
   * **占**一个名额(校验全过、马上落盘时才调)。
   * @param {Array<string>} keys 桶名列表。
   * @returns {void}
   */
  function commitUploadSlot(keys) {
    const at = now()
    for (const key of keys) {
      const kept = (uploadWindows.get(key) ?? []).filter((stamp) => at - stamp < IMAGE_UPLOAD_WINDOW_MS)
      kept.push(at)
      uploadWindows.set(key, kept)
    }
  }

  /**
   * 读一个有上限的请求体(POST 图片):超过上限立刻抛错,不把字节攒进内存。
   * @param {Request} request 入站请求。
   * @param {number} limit 字节上限。
   * @returns {Promise<Uint8Array>} 完整字节。
   * @throws {Error} 超过上限(code = MAILBOX_IMAGE_TOO_LARGE)。
   */
  async function readBoundedBody(request, limit) {
    const body = request?.body
    if (body === null || body === undefined) return new Uint8Array(0)
    const reader = body.getReader()
    const chunks = []
    let total = 0
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        total += chunk.value.byteLength
        if (total > limit) {
          const error = new Error('image exceeds the byte limit')
          error.code = 'MAILBOX_IMAGE_TOO_LARGE'
          throw error
        }
        chunks.push(chunk.value)
      }
    } finally {
      reader.releaseLock()
    }
    const out = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      out.set(chunk, offset)
      offset += chunk.byteLength
    }
    return out
  }

  /**
   * 把宿主的 attachment 失败码翻成一句给人看的中文(页面直接显示这句)。
   * @param {string} code 稳定失败码。
   * @param {unknown} error 原始错误。
   * @returns {string} 中文说明。
   */
  function describeAttachmentFailure(code, error) {
    const table = {
      UNSUPPORTED_IMAGE_TYPE: '图片格式不支持(只收 PNG / JPEG / WebP / GIF)',
      INVALID_IMAGE: '图片内容无法解码(文件可能损坏或后缀不符)',
      IMAGE_TYPE_MISMATCH: '图片字节与声明的格式不一致(改过后缀?)',
      IMAGE_TOO_LARGE: '图片超过宿主上限',
      IMAGE_TOO_MANY_PIXELS: '图片像素太多(超过宿主的像素上限)',
      IMAGE_DIMENSION_TOO_LARGE: '图片长宽超过宿主上限',
      TOO_MANY_IMAGES: '一次贴的图片太多',
      IMAGES_TOO_LARGE: '这批图片总字节超过宿主上限',
      ATTACHMENT_WRITE_FAILED: '写附件失败(磁盘满或没有权限?)',
    }
    if (typeof table[code] === 'string') return table[code]
    return '存图失败' + (code.length > 0 ? '(' + code + ')' : '') + ':' + String(error?.message ?? error)
  }

  /**
   * 图片附件通道:POST 存图,GET 取图。
   *
   * POST ?sessionId=<id>&mediaType=<mime>&name=<显示名>,body 是**原始字节**(application/octet-stream):
   *   过 checkPageRequest 后交给宿主的 ctx.attachments.saveImages —— 规范化(8bit sRGB)、按 digest
   *   内容寻址、去重、限格式/尺寸/字节都在宿主那一侧,本插件只加一条更紧的 8MB 上限。
   * GET ?attachmentId=&mediaType=&bytes=&width=&height=(&name=):回图片字节(private, immutable)。
   *
   * 为什么不让页面把 base64 塞进 create-thread:那会让每次投影帧都背着图片走一遍。
   *
   * @param {Request} request 入站请求。
   * @param {{attachments?: object, logger?: object}} services 需要的宿主服务。
   * @returns {Promise<Response>} 二进制或 JSON 响应。
   */
  async function handleAttachment(request, services) {
    const url = new URL(request.url, 'http://127.0.0.1')
    const attachments = services?.attachments
    if (attachments === undefined || attachments === null) {
      services?.logger?.warn?.('[mailbox] 贴图不可用:ctx.get("attachments") 是空的(@deepseek-ai/dsh-attachment-local 没挂或不在本插件的服务作用域里)')
      return jsonResponse({
        ok: false,
        code: 'MAILBOX_ATTACHMENT_UNAVAILABLE',
        error: '宿主没有 attachments 服务(@deepseek-ai/dsh-attachment-local 未挂载),贴图不可用',
      }, 503)
    }
    if (request.method === 'GET' || request.method === 'HEAD') {
      const gate = checkSameOriginRequest(request)
      if (gate.ok !== true) return new Response(gate.reason ?? 'forbidden', { status: 403 })
      const ref = imageRefFromQuery(url)
      if (ref === undefined) return new Response('bad attachment reference', { status: 400 })
      try {
        const stored = await attachments.readImage(ref, request.signal)
        const bytes = stored?.data
        if (bytes === undefined || bytes === null) return new Response('attachment unavailable', { status: 404 })
        return new Response(request.method === 'HEAD' ? null : bytes, {
          status: 200,
          headers: {
            'content-type': ref.mediaType,
            'content-length': String(bytes.byteLength),
            'cache-control': 'private, max-age=31536000, immutable',
            'x-content-type-options': 'nosniff',
          },
        })
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : ''
        const status = code === 'ATTACHMENT_NOT_FOUND' ? 404 : code === 'ATTACHMENT_CORRUPT' ? 409 : 500
        services?.logger?.warn?.('[mailbox] 取图失败(' + (code || 'unknown') + '):' + String(error?.message ?? error))
        return new Response(code || 'attachment read failed', { status })
      }
    }
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD, POST' } })
    const gate = checkPageRequest(request)
    if (gate.ok !== true) return jsonResponse({ ok: false, code: 'MAILBOX_PAGE_ONLY', error: gate.reason }, 403)
    const mediaType = String(url.searchParams.get('mediaType') ?? '').trim().toLowerCase()
    const declared = Array.isArray(attachments.imageLimits?.mediaTypes) ? attachments.imageLimits.mediaTypes : IMAGE_MEDIA_TYPES
    if (!IMAGE_MEDIA_TYPES.includes(mediaType) || !declared.includes(mediaType)) {
      return jsonResponse({
        ok: false,
        code: 'MAILBOX_IMAGE_TYPE_UNSUPPORTED',
        error: '图片格式不支持:' + (mediaType || '(空)') + ',只支持 ' + IMAGE_MEDIA_TYPES.join(' / '),
      }, 415)
    }
    const buckets = uploadBuckets(url)
    const limited = peekUploadSlot(buckets.keys)
    if (limited.ok !== true) {
      return jsonResponse({
        ok: false,
        code: 'MAILBOX_IMAGE_RATE_LIMITED',
        error: '上传太频繁:每分钟最多 ' + (buckets.degraded ? IMAGE_UPLOAD_GLOBAL_LIMIT_PER_WINDOW : IMAGE_UPLOAD_LIMIT_PER_WINDOW)
          + ' 张(整个宿主另有 ' + IMAGE_UPLOAD_GLOBAL_LIMIT_PER_WINDOW + ' 张/分钟的兜底),请稍后再试',
        retryAfterMs: limited.retryAfterMs,
      }, 429)
    }
    const limit = Math.min(MAX_IMAGE_BYTES, Number.isSafeInteger(attachments.imageLimits?.maxImageBytes) ? attachments.imageLimits.maxImageBytes : MAX_IMAGE_BYTES)
    let data
    try {
      data = await readBoundedBody(request, limit)
    } catch (error) {
      const tooLarge = error?.code === 'MAILBOX_IMAGE_TOO_LARGE'
      return jsonResponse({
        ok: false,
        code: tooLarge ? 'MAILBOX_IMAGE_TOO_LARGE' : 'MAILBOX_IMAGE_READ_FAILED',
        error: tooLarge
          ? '图片超过 ' + Math.floor(limit / 1048576) + 'MB 上限'
          : '读取上传字节失败:' + String(error?.message ?? error),
      }, tooLarge ? 413 : 400)
    }
    if (data.byteLength === 0) return jsonResponse({ ok: false, code: 'MAILBOX_IMAGE_EMPTY', error: '图片是空文件' }, 400)
    const sniffed = sniffImageMediaType(data)
    if (sniffed.length === 0) {
      return jsonResponse({
        ok: false,
        code: 'MAILBOX_IMAGE_UNSUPPORTED_CONTENT',
        error: '这份字节不是 PNG / JPEG / WebP / GIF(改了后缀或不是图片),没有存',
      }, 415)
    }
    if (sniffed !== mediaType) {
      return jsonResponse({
        ok: false,
        code: 'MAILBOX_IMAGE_TYPE_MISMATCH',
        error: '声明的是 ' + mediaType + ',但字节是 ' + sniffed + '(后缀/类型不符),没有存',
      }, 415)
    }
    const name = url.searchParams.get('name')
    commitUploadSlot(buckets.keys)
    let ref
    try {
      const saved = await attachments.saveImages([{
        data,
        mediaType,
        ...name === null || name.trim().length === 0 ? {} : { name: name.trim() },
      }])
      ref = Array.isArray(saved) ? saved[0] : undefined
    } catch (error) {
      const code = typeof error?.code === 'string' ? error.code : ''
      return jsonResponse({
        ok: false,
        code: code.length > 0 ? code : 'MAILBOX_IMAGE_SAVE_FAILED',
        error: describeAttachmentFailure(code, error),
      }, 400)
    }
    if (ref === undefined) return jsonResponse({ ok: false, code: 'MAILBOX_IMAGE_SAVE_FAILED', error: '宿主没有返回图片引用' }, 500)
    return jsonResponse({ ok: true, attachment: threadImageRef(ref) })
  }

  /**
   * 存图回执里的引用(只给页面需要的字段,与消息记录里的形状一致)。
   * @param {object} ref 宿主返回的引用。
   * @returns {object} 视图。
   */
  function threadImageRef(ref) {
    const normalized = normalizeImageRef(ref)
    if (normalized !== undefined) return normalized
    const fallback = { ...ref }
    if (fallback.data !== undefined) delete fallback.data
    return fallback
  }

  // ── 装配 ────────────────────────────────────────────────────────────────

  /**
   * **一次性数据修复**:把活着的会话里"相邻重复的模型回复"折叠掉(插件挂载时跑一次,幂等)。
   *
   * 为什么需要:mailbox_reply 是**先落盘再返回**,宿主对返回值做 output.schema 校验 ——
   * 校验失败时调用方看到"失败"会重试,于是同一条回复写两遍(2026-12-09 的真实事故:
   * THREAD_VIEW_SCHEMA 漏声明 createdAt,主会话两次调用都报 INVALID_TOOL_OUTPUT,串里两条一样的回复)。
   * 幂等闸(appendMessage 的 duplicate 判定)防新账,这个函数清旧账。
   *
   * 2026-12-14 起同一遍还做第二件事:**收尾上次进程留下的 pending 标题**(`settleStaleTitles`)。
   * 两件事都是"读旧数据 → 有变化才 commit",所以共用一个遍历、一次日志、一次投影帧。
   *
   * @param {object} ctx Cordis 上下文(取 agents 注册表)。
   * @returns {number} 被改动过的会话数(两项合计)。
   */
  function repairDuplicateReplies(ctx) {
    const agents = typeof ctx?.get === 'function' ? ctx.get('agents') : ctx?.agents
    const list = typeof agents?.list === 'function' ? agents.list() : []
    let repaired = 0
    for (const agent of list) {
      const session = agent?.session
      if (session === undefined || session === null) continue
      let pruned
      try {
        pruned = pruneDuplicateReplies(boardOf(session))
      } catch (error) {
        logger?.warn?.('[mailbox] 清理重复回复失败(读取):' + String(error?.message ?? error))
        continue
      }
      // 2026-12-14:顺手收掉**上一次进程**留下的 pending 标题。宿主刚挂载、不可能有在飞的生成,
      // 所以 pending 一定是"标题还没回来进程就重启了"——不收掉的话页面上那个「生成中」角标再也不消失。
      let settled
      try {
        settled = settleStaleTitles(pruned.board)
      } catch (error) {
        logger?.warn?.('[mailbox] 收尾残留的生成中标题失败(读取):' + String(error?.message ?? error))
        continue
      }
      if (pruned.removed === 0 && settled.repaired === 0) continue
      try {
        commit(session, settled.board)
        repaired += 1
      } catch (error) {
        logger?.warn?.('[mailbox] 清理重复回复失败(写入):' + String(error?.message ?? error))
      }
    }
    if (repaired > 0) {
      const line = '[mailbox] 已清理重试产生的重复回复 / 收尾残留的生成中标题:改了 ' + repaired + ' 个会话'
      logger?.info?.(line)
      console.log(line)
    }
    return repaired
  }

  /**
   * 装上本插件:Cordis 模块插件的 apply(ctx)。
   *
   * 服务全部按 cordis 的规矩 inject(不直接 ctx.get):服务缺席时 inject 回调根本不会跑,
   * 也就不会在每次状态切换时报未知服务。工具 / 路由 / 投影各自独立注册,一个缺席不影响其它。
   *
   * @param {object} ctx Cordis 上下文。
   * @returns {void}
   */
  function apply(ctx) {
    logger = ctx.logger
    ctx.inject(['sessionProjections'], (scoped) => {
      const registration = scoped.sessionProjections.register(createMailboxProjection())
      Promise.resolve(registration).then(
        (value) => {
          handle = value
          // 一次性数据修复:重试写重的相邻重复回复在这里折叠(幂等,没重复一个字节都不写)
          repairDuplicateReplies(ctx)
        },
        (error) => {
          handle = undefined
          scoped.logger?.error?.('[mailbox] mailbox 投影注册失败:' + String(error?.message ?? error))
        },
      )
      scoped.effect(() => () => {
        handle = undefined
      }, 'mailbox: mailbox 投影')
    })

    ctx.inject(['tools'], (scoped) => {
      scoped.tools.register(listTool)
      scoped.tools.register(readTool)
      scoped.tools.register(replyTool)
      scoped.tools.register(createTool)
      scoped.tools.register(assignTool)
    })

    ctx.inject(['connection', 'sessions'], (scoped) => {
      const registry = scoped.connection?.fetch
      if (typeof registry?.register !== 'function') {
        scoped.logger?.warn?.('[mailbox] connection 服务没有 fetch.register,「信箱」页的写入通道不可用(工具与提醒不受影响)')
        return
      }
      scoped.effect(() => registry.register({
        path: ROUTE_PATH,
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        fetch: (request) => handleWrite(request, {
          sessions: scoped.get('sessions'),
          agents: scoped.get('agents'),
          attachments: scoped.get('attachments'),
        }),
      }), 'mailbox: /api 写通道')
      // 2026-12-14:引擎(BlockAssembler + generate)已由 lib/index.js 装进 deps.titleDeps;
      // 这里只补"怎么拿 llm / 默认路由"两件事 —— 它们必须在**请求时**取:apply 时 llm 服务可能还没装上
      // (行序坑,任务板踩过)。服务缺席不能让整条写路由注册不上:页面至少还能建串,标题退回正文首行。
      const injectedDefaultRoute = deps?.titleDeps?.defaultRoute
      titleDeps = buildTitleRuntime(deps?.titleDeps, {
        createUserMessage,
        llm: () => (typeof scoped.get === 'function' ? scoped.get('llm') : undefined) ?? ctx.get('llm'),
        defaultRoute: () => {
          const injected = typeof injectedDefaultRoute === 'function' ? injectedDefaultRoute() : undefined
          if (injected !== undefined && injected !== null) return injected
          // 会话还没有 request/header 时(新建会话里立刻开串)用宿主"新会话默认模型"顶上,
          // 而不是直接放弃。只在请求时读,读不到不影响任何东西。
          try {
            const model = (typeof scoped.get === 'function' ? scoped.get('agentDefaultModel') : undefined) ?? ctx.get('agentDefaultModel')
            const selection = typeof model?.currentSelection === 'function' ? model.currentSelection() : undefined
            const provider = typeof selection?.provider === 'string' ? selection.provider : ''
            const id = typeof selection?.model === 'string' ? selection.model : ''
            return provider.length > 0 && id.length > 0 ? { provider, model: id } : undefined
          } catch {
            return undefined
          }
        },
      })
      // 装配不上也**明确记一句**:排障时一眼看出"标题为什么总是首行截取"
      if (titleDeps === undefined) {
        scoped.logger?.warn?.('[mailbox] 短标题生成不可用(宿主 dsh-llm 未装配):新串会用正文首行当标题')
      } else {
        try {
          logger?.info?.('[mailbox] 短标题生成已装配;失败原因写进串的 titleError 与 ' + currentTitleLogPath())
        } catch {
          // 日志路径推不出来也不影响功能
        }
      }
    })

    // 贴图通道只 inject connection:attachments 在请求时才 get —— 否则该服务缺席时整条路由都不会注册,
    // 页面拿到的是一个莫名其妙的 404;现在改成注册好、回 503 并说清"宿主没挂 attachments"。
    ctx.inject(['connection'], (scoped) => {
      const registry = scoped.connection?.fetch
      if (typeof registry?.register !== 'function') {
        scoped.logger?.warn?.('[mailbox] connection 服务没有 fetch.register,贴图通道不可用')
        return
      }
      const route = {
        path: ATTACHMENT_PATH,
        methods: ['GET', 'HEAD', 'POST'],
        requestBody: ATTACHMENT_ROUTE_REQUEST_BODY,
        fetch: (request) => handleAttachment(request, { attachments: scoped.get('attachments'), logger: scoped.logger }),
      }
      assertRouteBodyMode(route)
      scoped.effect(() => registry.register(route), 'mailbox: /api 贴图通道')
    })

    // 用户输入转发的**兜底**路(deliverNow 投递失败时才走到这里)
    ctx.on('agent/pre-step', preStep, { prepend: true })

    // ── 未回复提醒的独立推送 ──────────────────────────────────────────────
    // 触发点是**会话重新变空闲的那一刻**:agent/status 的 status 变成 'idle'。
    // 判定与推送的逻辑在 pushReview / reviewGate 里(纯函数 + followup),这里只负责"什么时候看"。
    // 推送自身会起新的一轮(status → running),再结束时再判一次 —— 这就是那个循环。
    let agentsService
    ctx.inject(['agents'], (scoped) => {
      agentsService = typeof scoped.get === 'function' ? scoped.get('agents') : scoped.agents
    })
    let subagentsService
    ctx.inject(['subagents'], (scoped) => {
      subagentsService = typeof scoped.get === 'function' ? scoped.get('subagents') : scoped.subagents
    })
    ctx.on('agent/status', (payload) => {
      const agent = payload?.agent
      if (payload?.status !== 'idle') return
      const session = agent?.session
      if (session === undefined || session === null) return
      // 子代理不推:它们各看各的会话信箱,而且「信箱」页只服务用户所在的主会话
      if (session.header?.origin === 'subagent') return
      // 事件回调是同步 emit,不能 await;放到微任务里跑,并把失败关在日志里(不影响状态机)
      void Promise.resolve()
        .then(() => drainReviewQueue(session, agentsService ?? ctx.get('agents'), subagentsService ?? ctx.get('subagents')))
        .catch((error) => logger?.warn?.('[mailbox] 未回复提醒推送流程失败:' + String(error?.message ?? error)))
    })

    // 子代理结束时重新判定一次:reviewGate 的 subagent-running 闸会拦下提醒,
    // 若没有这个订阅,子代理一跑完那条提醒就永久消失了(任务板 2026-12-01 的 P1 正是这个形状)。
    ctx.on('subagent/end', (info) => {
      const parentSessionId = typeof info?.parentSessionId === 'string' ? info.parentSessionId : ''
      if (parentSessionId.length === 0) return
      const agents = agentsService ?? ctx.get('agents')
      const session = typeof agents?.get === 'function' ? agents.get(parentSessionId)?.session : undefined
      if (session === undefined || session === null) return
      void Promise.resolve()
        .then(() => drainReviewQueue(session, agents, subagentsService ?? ctx.get('subagents')))
        .catch((error) => logger?.warn?.('[mailbox] 子代理结束后重开推送失败:' + String(error?.message ?? error)))
    })

    // 会话/Agent 销毁时把内存态丢掉(数据只在会话日志里,这里都是可重建的缓存)
    ctx.on('agent/disposed', ({ agent }) => {
      const id = typeof agent?.session?.id === 'string' ? agent.session.id : ''
      if (id.length === 0) return
      pendingChanges.delete(id)
      clearReviewQueue(id)
    })
  }

  // ── 短标题生成(2026-12-14;做法与实测参数照抄 dsh-host-taskboard) ────────────
  //
  // 为什么在宿主侧:它要 ctx.llm(宿主服务)与会话日志(写回 thread.title),这两样浏览器都拿不到。
  // 为什么单独一小节而不是塞进 handleWrite:生成是**旁路**(一次独立模型调用,不经 Agent、不占主会话轮次),
  // handleWrite 只负责"写完正文之后点一下火",失败绝不影响回执。

  /**
   * 生成引擎(第二层依赖)。`deps.titleDeps` 由 lib/index.js 懒加载宿主 @deepseek-ai/dsh-llm 后注入:
   * { BlockAssembler(流装配器), generate(lib/title.js 的 generateTitle) };
   * 本文件再补两件事 —— 怎么拿 llm、默认路由怎么取 —— 它们必须在**请求时**取:
   * apply 时 llm 服务可能还没装上(行序坑,任务板踩过)。
   *
   * 缺省 undefined ⇒ requestTitle 返回 {started:false, reason:'engine-missing'},标题停在"正文首行"兜底。
   */
  let titleDeps
  /**
   * 正在生成标题的串:key = `<sessionId>\u0000<threadId>`,value = { cancel }。
   *
   * 两个用途:① **幂等**(同一个串不会并发起两次生成);
   * ② **失效**(串已经拿到生成标题时丢弃迟到的结果,别把新标题盖回旧的)。
   */
  const titleJobs = new Map()
  /**
   * 已经记过日志的"标题生成起不来"原因(每进程只记第一次)。
   * 为什么要去重:requestTitle 是**每个新串**调一次的,同一个故障会跟着每个新串重复刷。
   */
  const titleWarned = new Set()

  /**
   * 生成标题的任务键。
   * @param {string} sessionId 会话 id。
   * @param {string} threadId 串 id。
   * @returns {string} 唯一键。
   */
  function titleJobKey(sessionId, threadId) {
    return String(sessionId) + '\u0000' + String(threadId)
  }

  /**
   * 一段文本的 UTF-8 字节数(日志里记正文大小用;拿不到就 0)。
   * @param {unknown} text 任意值。
   * @returns {number} 字节数。
   */
  function byteLengthOf(text) {
    try {
      return new TextEncoder().encode(typeof text === 'string' ? text : '').length
    } catch {
      return 0
    }
  }

  /**
   * 记一条"标题生成起不来"的日志(同一原因每进程只记第一次)。**不许抛**。
   * @param {string} reasonKey 去重键(engine / route / llm)。
   * @param {string} message 日志正文。
   * @returns {void}
   */
  function warnTitleOnce(reasonKey, message) {
    if (titleWarned.has(reasonKey)) return
    titleWarned.add(reasonKey)
    try {
      logger?.warn?.(message)
    } catch {
      // logger 自己坏掉也不能影响建串
    }
  }

  /**
   * 从会话的**最近一次请求头**里取模型路由(provider / model)。
   *
   * 为什么读 request/header 而不是注入"新会话默认模型":请求头记的是这条会话**实际用过**的路由,
   * 与用户当前选的模型一致;用户切过模型之后,默认值就对不上了。
   *
   * @param {object} session 会话。
   * @returns {{provider: string, model: string}|undefined} 路由;取不到时 undefined(调用方退回默认路由)。
   */
  function routeOfSession(session) {
    const events = Array.isArray(session?.events) ? session.events : []
    for (let index = events.length - 1; index >= 0; index -= 1) {
      const event = events[index]
      if (event === null || typeof event !== 'object' || event.type !== 'request/header') continue
      const config = event.data?.header?.config
      const provider = typeof config?.provider === 'string' ? config.provider : ''
      const model = typeof config?.model === 'string' ? config.model : ''
      if (provider.length > 0 && model.length > 0) return { provider, model }
    }
    return undefined
  }

  /**
   * 把短标题写回串(模型给的短标题 / 本地截取)。写失败只记日志,不影响其它功能。
   *
   * 为什么走 setThreadTitle 而不是直接改记录:它是这条字段的唯一写入口(负责校验、限长、
   * 删掉上一次的 titleError、以及"内容没变就不写"),绕过它等于另开一条不经闸门的写路径。
   *
   * @param {object} session 会话。
   * @param {string} threadId 串 id。
   * @param {string} title 新标题。
   * @param {'generated'|'fallback'|'pending'} titleSource 标题来源。
   * @param {string} [titleError] 失败原因(**只在 fallback 时带**;generated 带空串表示把旧原因清掉)。
   * @returns {boolean} 是否真写成功(串已被删 / 内容没变 → false)。
   */
  function writeTitle(session, threadId, title, titleSource, titleError) {
    let next
    try {
      next = setThreadTitle(boardOf(session), {
        threadId,
        title,
        titleSource,
        // titleError 让失败原因**跟着串走**:页面上直接读得到,不用翻文件、不用重启
        ...titleError === undefined ? {} : { titleError },
      })
    } catch (error) {
      logger?.warn?.('[mailbox] 短标题写回失败:' + String(error?.message ?? error))
      return false
    }
    // 串可能已被删:什么都不写(别为了写标题把删掉的串复活)
    if (next.thread === undefined || next.changed !== true) return false
    try {
      commit(session, next.board)
    } catch (error) {
      logger?.warn?.('[mailbox] 短标题写回会话日志失败:' + String(error?.message ?? error))
      return false
    }
    return true
  }

  /**
   * 兜底:用"正文首行 / 180 字节"当标题,并标 fallback(页面上给角标 + tooltip)。
   *
   * 为什么单独一个函数:两条失败路径(引擎起不来 / 生成失败)都要用它,且都不许抛错 ——
   * 兜底本身失败会让串停在 pending,那是这套设计里最不能接受的状态。
   *
   * @param {object} session 会话。
   * @param {string} threadId 串 id。
   * @param {string} text 串的正文(第一条消息全文)。
   * @param {string} [reason] 失败原因(写进 thread.titleError)。
   * @returns {boolean} 是否真写成功。
   */
  function applyFallbackTitle(session, threadId, text, reason) {
    const fallback = fallbackTitleOf(text)
    if (fallback.length === 0) return false
    return writeTitle(session, threadId, fallback, 'fallback', typeof reason === 'string' && reason.length > 0 ? reason : undefined)
  }

  /**
   * 这条串**还在等标题**吗(titleSource 还是 pending / 压根没有标题)。
   *
   * 用来丢弃迟到的结果:用户可能很快就删掉/改写这条串的标题(将来),
   * 那时一个 20 秒后才回来的模型标题不该把现状盖掉。
   * @param {object} session 会话。
   * @param {string} threadId 串 id。
   * @returns {boolean} true = 可以写。
   */
  function titleStillPending(session, threadId) {
    const thread = findThread(boardOf(session), threadId)
    if (thread === undefined) return false
    if (typeof thread.title === 'string' && thread.title.length > 0 && thread.titleSource === 'generated') return false
    return thread.titleSource === 'pending' || thread.titleSource === undefined || thread.titleSource === 'fallback'
  }

  /**
   * 起一次**独立**的短标题生成(旁路:不经过 Agent、不占主会话轮次、不阻塞页面回执)。
   *
   * 只在"用户写完新串、正文已经进库"之后调用一次(见 handleWrite 的 create-thread 分支):
   *   · 用户**手填了主题**的串根本不调(subject 是最高优先级,标题字段一个都不写);
   *   · 追加消息(append-message)不调 —— 串的主题不该每聊一句就换一次名字;
   *   · 模型回复(mailbox_reply)不调 —— 同上,而且模型没有"给串起名"这个出口。
   *
  * 失败/超时/返回空 → 立刻把标题退回"正文首行"并标 fallback + titleError,串永远有标题。
  * 成功 → title 换成模型给的短标题、titleSource 换成 generated(投影帧自动推给页面)。
  *
  * @param {object} session 会话。
  * @param {string} threadId 串 id。
  * @param {string} text 串的正文(第一条消息全文,送给模型的就是它)。
 * @returns {{started: boolean, reason?: string}} started=false = 起不来(调用方应**立刻**用本地截取兜底,
 *   并把 reason 记进 titleError,别让页面永远停在"生成中");started=true = 已经发起(或已在生成)。
  */
  function requestTitle(session, threadId, text) {
    const sessionId = typeof session?.id === 'string' ? session.id : ''
    if (sessionId.length === 0 || typeof threadId !== 'string' || threadId.length === 0) {
      return { started: false, reason: 'no-session' }
    }
    const engine = titleDeps
    // 起不来的三种原因都**记一条日志**:否则"引擎没装配 / llm 没注入 / 取不到路由"在页面上长得一模一样
    // (都只是"自动截取"),排障时无从下手 —— 任务板 2026-11-30 的键名 bug 正是这么藏了一整天。
    if (engine === undefined || engine === null || typeof engine.generate !== 'function') {
      warnTitleOnce('engine', '[mailbox] 短标题生成未装配(titleDeps 缺少 generate),新串一律用正文首行当标题')
      logTitleEvent('skip', { reason: 'engine-missing', threadId, detailBytes: byteLengthOf(text) })
      return { started: false, reason: 'engine-missing' }
    }
    const key = titleJobKey(sessionId, threadId)
    // 幂等:同一个串已经在生成就不再来一次
    if (titleJobs.has(key)) return { started: true }
    // "llm 服务在不在"由 lib/title.js 的 generateTitle 自己判(它本来就要判)——
    // 这里再判一次等于两处口径,而且会把"注入替身做单测"这条路堵死。
    const llm = typeof engine.llm === 'function' ? engine.llm() : engine.llm
    // 路由:会话最近一次请求头 > 调用方给的缺省路由 > 放弃(走首行兜底)
    const route = routeOfSession(session) ?? (typeof engine.defaultRoute === 'function' ? engine.defaultRoute() : undefined)
    if (route === undefined || route === null || typeof route.provider !== 'string' || route.provider.length === 0) {
      warnTitleOnce('route', '[mailbox] 短标题生成取不到模型路由(会话还没有 request/header,且没有 agentDefaultModel),本次用正文首行当标题')
      logTitleEvent('skip', { reason: 'no-route', threadId, detailBytes: byteLengthOf(text) })
      return { started: false, reason: 'no-route' }
    }
    logTitleEvent('start', { threadId, provider: route.provider, model: route.model, detailBytes: byteLengthOf(text) })
    let cancelled = false
    titleJobs.set(key, { cancel: () => { cancelled = true } })
    // 不 await:调用方(HTTP 写通道)立刻返回,页面不等标题
    void engine.generate(
      { llm, BlockAssembler: engine.BlockAssembler, createUserMessage },
      { detail: text, provider: route.provider, model: route.model },
    )
      .then(
        (result) => {
          if (cancelled) return
          if (titleStillPending(session, threadId) !== true) {
            logTitleEvent('skip', { reason: 'stale', threadId })
            return
          }
          if (result !== null && result !== undefined && result.ok === true && typeof result.title === 'string' && result.title.length > 0) {
            // 成功:把 titleError 清掉(重试成功后不该留着上次的失败原因)
            writeTitle(session, threadId, result.title, 'generated', '')
            return
          }
          const reason = result !== null && result !== undefined && typeof result.reason === 'string' ? result.reason : 'unknown'
          logger?.warn?.('[mailbox] 短标题生成失败(' + reason + '),改用正文首行:' + threadId)
          // 双写:文件日志(跨重启可查)+ 串记录里的 titleError(页面上直接看得到)
          logTitleEvent('fallback', { threadId, reason })
          applyFallbackTitle(session, threadId, text, reason)
        },
        (error) => {
          if (cancelled) return
          if (titleStillPending(session, threadId) !== true) return
          const message = String(error?.message ?? error)
          logger?.warn?.('[mailbox] 短标题生成抛错,改用正文首行:' + message)
          logTitleEvent('fallback', { threadId, reason: 'throw', error: message })
          applyFallbackTitle(session, threadId, text, 'throw:' + message)
        },
      )
      .finally(() => {
        titleJobs.delete(key)
      })
    return { started: true }
  }

  return {
    name,
    inject,
    apply,
    tools: [listTool, readTool, replyTool, createTool, assignTool],
    projection: createMailboxProjection(),
    // 单测与排障用的内部入口(宿主不消费)。
    internals: {
      boardOf,
      commit,
      noteUserChange,
      drainChanges,
      preStep,
      handleWrite,
      handleAttachment,
      buildNoticeMessage,
      clipNotice,
      deliverNow,
      queueAndDeliver,
      verifyForwardImages,
      forwardPatch,
      noticeImageBlocks,
      noticeImageCount,
      reviewGate,
      pushReview,
      buildReminderMessage,
      drainReviewQueue,
      deferReview,
      clearReviewQueue,
      queuedReviewCount,
      hasQueuedReminder,
      runningThreadIdsOf,
      isDescendantOf,
      validateListArgs,
      validateReadArgs,
      validateReplyArgs,
      validateCreateArgs,
      validateAssignArgs,
      assignThreadAgents,
      archiveContentHash,
      pruneDuplicateReplies,
      repairDuplicateReplies,
      pendingChanges,
      // 2026-12-14:短标题生成(单测直接调这几处:发起 / 回写 / 兜底 / 迟到结果判定)
      titleJobs,
      requestTitle,
      writeTitle,
      applyFallbackTitle,
      titleStillPending,
      reviewQueue,
      MAX_NOTICE_IMAGES,
      TOOL_LIST,
      TOOL_READ,
      TOOL_REPLY,
      TOOL_CREATE,
      TOOL_ASSIGN,
    },
  }
}
