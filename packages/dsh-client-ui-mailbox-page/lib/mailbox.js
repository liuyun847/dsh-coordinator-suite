/**
 * 信箱 —— 纯逻辑层(无任何 import;宿主 ESM 与单测共用)。
 *
 * 一块信箱 = 若干条**串(thread)**,一条串 = 若干条**消息(message)**:
 *   {
 *     id: 'm-1-9027', subject: '为什么部署脚本报 502', status: 'open' | 'closed',
 *     createdAt: 1733760000000, updatedAt: 1733760123000,      // updatedAt = 最后一条消息的时间(排序键)
 *     title: '部署 502 排查', titleSource: 'pending' | 'generated' | 'fallback',   // 2026-12-14 起;可选
 *     titleError: 'max-tokens',                                  // 生成失败原因(成功/没生成时没有这个键)
 *     messages: [
 *       { id: 'msg-1-9027', role: 'user' | 'model', text: '完整原文', at: …, images?: ImageRef[] },
 *       // 2026-12-15 起可选:createTask: true = 用户点「创建任务」发的这条消息(转发时据此附 taskboard_upsert 指令)
 *     ],
 *   }
 *
 * **短标题(2026-12-14)**:用户没填主题时,宿主会用一次独立的模型调用给这条串起一句短标题,
 * 存进 title/titleSource;失败则 title 退回"正文首行 / 180 字节"、titleSource='fallback',
 * 并把原因记进 titleError。用户**手填了主题的串不生成标题**(subject 就是最高优先级,一个字段都不加),
 * 老记录没有这三个键也照旧能读(见 normalizeThread)。页面上显示的是 displayTitleOf(thread) = title || subject。
 *
 * 四条不变量:
 *   1. **串按"最后消息时间"从新到旧**({@link orderThreads})。有新消息的串自动浮顶 ——
 *      排序只发生在**读取/渲染这一层**,记录里的 threads 数组仍是创建序(投影、签名、id 分配都按它)。
 *   2. **「未回复」是派生态,不落库**:{@link isUnreplied} = 串还开着(open)且最后一条消息是用户的。
 *      模型回一条(model)就自动变成"已回";用户再追加一条又变回"未回复"。不维护额外的布尔字段,
 *      也就没有"标记与实际不一致"这种脏状态。
 *   3. **用户输入完整进记录**:每条消息的 text 直存,上限 MAX_MESSAGE_CHARS(20000 字符),
 *      超了**拒绝写入**(不静默截断);转发给主会话时整段给(见 {@link noticeText})。
 *   4. **串只能由用户结掉**(页面 op:'close-thread')。模型侧只有"回复"一个出口 ——
 *      它不能把串标成已结来躲开未回复提醒(与任务板"决策项只能由用户作答"同一个理由)。
 *
 * 第三十轮(2026-12-17,方案3):**串可持久保存 assignedAgents: string[]**(主会话经 mailbox_assign_agents 维护)。
 *   名单里任一代理当前在 running 时,该串算「有人在做」,未回复提醒闸门(runningThreadIdsOf / reviewGate)不催它;
 *   与旧 label [mailbox=…] 取并集,不改 label、不替换 send_message。空名单不写键(缺键 ≡ []),老记录逐字节不变。
 *   改名单不动 updatedAt(排序键);待回复判定 isUnreplied 不读名单,计数/分组照旧。已知局限:一个代理同时指派给多条串
 *   且 running 时这些串都会被压住;忘绑定仍误报,忘解绑会悬挂提醒 —— 靠调用方按工具描述及时维护。
 *
 * 图片:消息可带 images(宿主的 ImageAttachmentRef 引用,≤ MAX_IMAGES 张),字节在宿主附件库
 * (@deepseek-ai/dsh-attachment-local 的内容寻址 store)里,记录只存引用 —— 投影帧不会被图片撑大。
 * 同一批引用随 notice 整段转发给主会话({@link noticeText} + plugin.js 的 noticeImageBlocks),
 * 所以模型真的"看得见"用户贴的图。
 */

/** 会话日志里信箱的记录类型(plugin record 语法:plugin: + 小写斜杠分段)。 */
export const RECORD_TYPE = 'plugin:mailbox/threads'

/** 串的两档状态:open 还在讨论 / closed 用户已结(不再提醒)。 */
export const MAILBOX_STATUSES = ['open', 'closed']

/** 两档状态的中文名(页面徽标、工具回执、提醒正文共用同一套口径)。 */
export const STATUS_LABELS = { open: '未结', closed: '已结' }

/** 消息作者:user = 用户在信箱页写的;model = 主会话经 mailbox_reply 追加的回复。 */
export const MESSAGE_ROLES = ['user', 'model']

/** 作者的中文名。 */
export const ROLE_LABELS = { user: '用户', model: '模型' }

/** 一条会话最多几条串(超了拒绝新建,不静默丢)。 */
export const MAX_THREADS = 40

/** 一条串最多几条消息(超了拒绝追加 —— 讨论该结掉另开一串)。 */
export const MAX_MESSAGES = 60

/** 2026-12-17:主会话归档串的来源标记(thread.metadata.source);只有带它的串才带归档角标、走内容指纹防重。 */
export const MAIN_ARCHIVE_SOURCE = 'main-session-archive'

/** 归档时记下时间戳来自调用方还是服务端时钟(thread.metadata.timeSource)。 */
export const ARCHIVE_TIME_SOURCES = ['provided', 'clock']

/** 一条归档串最多几轮问答(每轮 2 条消息,与 MAX_MESSAGES 同口径)。 */
export const MAX_ARCHIVE_ITEMS = Math.floor(MAX_MESSAGES / 2)

/** 主题最多多少字符(留空时由正文首行派生,见 fallbackSubjectOf)。 */
export const MAX_SUBJECT_CHARS = 120

// ── 短标题(2026-12-14,参数逐项照抄 dsh-host-taskboard/lib/board.js) ──────────

/** 生成的短标题落库限长(字节)。与 MAX_SUBJECT_CHARS 分工:一个管字节上界,一个管手填字符数。 */
export const MAX_TITLE_BYTES = 300

/** titleError(生成失败原因)最多多少字节 —— 它要跟着串走、被页面 tooltip 显示,不能无限长。 */
export const MAX_TITLE_ERROR_BYTES = 400

/** 兜底标题的字节上限(与任务板 FALLBACK_TITLE_BYTES 同一个实测值)。 */
export const FALLBACK_TITLE_BYTES = 180

/**
 * titleSource 的合法取值。**没有 'provided'**:用户手填主题的串根本不写标题字段(见 createThread),
 * "缺这个键"本身就表达了"没有生成标题"—— 这样老记录一个字节都不用改。
 */
export const TITLE_SOURCES = ['pending', 'generated', 'fallback']

/** 一条消息正文最多多少字符(用户输入的上限;超过**拒绝写入**,不截断)。 */
export const MAX_MESSAGE_CHARS = 20000

/** 一条消息最多几张图。 */
export const MAX_IMAGES = 6

/** 单张图字节上限(与任务页同一口径)。 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024

/**
 * 重试窗口(毫秒):同一串里**相邻**两条模型回复正文完全相同、且间隔不超过这么久 ⇒
 * 判为同一条回复的重试,不重复落盘(mailbox_reply 幂等;也用于清理已经写重的脏数据)。
 * 窗口取 10 分钟:2026-12-09 那次真实事故的两条间隔 8 分钟(宿主输出校验失败 → 调用方重试)。
 */
export const DUPLICATE_REPLY_WINDOW_MS = 10 * 60 * 1000

/** 只认这四种图片格式(宿主 attachments 侧同样只收这四种)。 */
export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

/** 附件内容的寻址 id 形状(sha256 摘要)。 */
export const IMAGE_ID_PATTERN = /^sha256:[0-9a-f]{64}$/

/** mailbox_list / 页面筛选的三档范围。 */
export const LIST_SCOPES = ['open', 'closed', 'all']

/** 列表默认给几条 / 最多给几条。 */
export const DEFAULT_LIST_LIMIT = 20
export const MAX_LIST_LIMIT = MAX_THREADS

/**
 * ── 指派代理名单(2026-12-17,第三十轮;用户拍板的方案3)────────────────────────
 * 为什么要有它:子代理标签里的 [mailbox=…] 只在首次创建时固定,原生 send_message 唤醒老代理续做新串,
 * 或让旧代理改做别的串时标签不会变,单靠标签会把正在回的串误判成没人管、反复催回复。
 * 名单由主会话显式登记在线程记录里,跨重启保留;未回复提醒判定时与旧 label 取并集,不替换旧逻辑。
 */

/** 一条串最多登记几个指派代理(整份名单随 thread 落进会话日志与投影,必须有界)。 */
export const MAX_ASSIGNED_AGENTS = 16

/** 单个代理名的字符上限(顶层名字 ≤32,嵌套路径留余量;Session id 兜底也在这条线内)。 */
export const MAX_ASSIGNED_AGENT_NAME_CHARS = 64

/** mailbox_assign_agents 的三种写入模式:set 整体替换 / add 追加 / remove 移除。 */
export const AGENT_ASSIGN_MODES = ['set', 'add', 'remove']

/** 宿主 dsh-subagent 的代理名规则:每段 1–32 位小写字母/数字/短横线,字母开头,不能叫 lead(根代理名)。 */
const ASSIGNED_AGENT_NAME_SEGMENT = /^[a-z][a-z0-9-]{0,31}$/u
/** 历史无名子代理在 list_agents 里显示的是 Session id:小写字母/数字/短横线(如 UUID、session-…),≥8 位。 */
const ASSIGNED_AGENT_ID_FALLBACK = /^[0-9a-z][0-9a-z-]{7,63}$/u
/** 根代理的固定名字;未回复提醒只判主会话是否空闲,把它写进名单没有意义。 */
const ROOT_AGENT_NAME = 'lead'

/**
 * 规范一个代理名(读旧数据与写入共用)。大小写敏感、不做子串/前缀匹配:
 * 名字照 list_agents 显示的原文存(list_agents 用 row.path ?? row.id),判定时要求集合里存在完全相同的字符串。
 * @param {unknown} raw 候选代理名。
 * @returns {string|undefined} 去掉两端空白后的规范名;非法返回 undefined。
 */
export function normalizeAssignedAgentName(raw) {
  if (typeof raw !== 'string') return undefined
  const name = raw.trim()
  if (name.length === 0 || name.length > MAX_ASSIGNED_AGENT_NAME_CHARS) return undefined
  if (name.includes('/')) {
    const segments = name.split('/')
    if (!segments.every((segment) => ASSIGNED_AGENT_NAME_SEGMENT.test(segment) && segment !== ROOT_AGENT_NAME)) return undefined
    return name
  }
  if (name === ROOT_AGENT_NAME) return undefined
  if (ASSIGNED_AGENT_NAME_SEGMENT.test(name)) return name
  if (ASSIGNED_AGENT_ID_FALLBACK.test(name)) return name
  return undefined
}

/**
 * 读侧折名单:非法项与非字符串忽略、去重(保序)、截到 MAX_ASSIGNED_AGENTS;永远返回新数组。
 * @param {unknown} raw 记录里的 assignedAgents(可为缺省/脏数据)。
 * @returns {string[]} 规范名单(空数组 = 未指派)。
 */
export function normalizeAssignedAgents(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const item of raw) {
    const name = normalizeAssignedAgentName(item)
    if (name === undefined || seen.has(name)) continue
    if (out.length >= MAX_ASSIGNED_AGENTS) break
    seen.add(name)
    out.push(name)
  }
  return out
}

/**
 * 写侧校验名单:类型/格式/去重/上限;任何一项非法都抛错,调用方据此在 commit 之前拒绝、不写坏数据。
 * @param {unknown} raw 模型给的 agents 参数。
 * @param {string} [label] 报错时点名的字段名(默认 agents)。
 * @returns {string[]} 规范名单(去重保序、去两端空白)。
 * @throws {Error} 不是数组、条目不是字符串、空白/lead/非法名字、去重后超过 MAX_ASSIGNED_AGENTS。
 */
export function requireAssignedAgents(raw, label) {
  const field = typeof label === 'string' && label.length > 0 ? label : 'agents'
  if (!Array.isArray(raw)) throw new Error(field + ' 必须是字符串数组,例如 ["helper-1"];[] = 清空')
  const out = []
  const seen = new Set()
  for (let index = 0; index < raw.length; index += 1) {
    const entry = raw[index]
    if (typeof entry !== 'string') throw new Error(field + '[' + index + '] 必须是字符串(收到 ' + JSON.stringify(entry) + ')')
    const name = normalizeAssignedAgentName(entry)
    if (name === undefined) {
      const trimmed = entry.trim()
      if (trimmed === ROOT_AGENT_NAME) throw new Error(field + ' 不能包含 "' + ROOT_AGENT_NAME + '":那是主会话自己的名字;未回复提醒只判主会话是否空闲,把主会话列进名单不会压住串')
      if (trimmed.length === 0) throw new Error(field + '[' + index + '] 不能是空白;照抄 list_agents 里显示的名字,如 helper-1 或 a/b')
      if (trimmed.length > MAX_ASSIGNED_AGENT_NAME_CHARS) throw new Error(field + '[' + index + '] 太长(' + trimmed.length + ' 字符,上限 ' + MAX_ASSIGNED_AGENT_NAME_CHARS + ')')
      throw new Error(field + '[' + index + '] 不是合法的代理名:' + JSON.stringify(entry) + '。照抄 list_agents 里显示的原样小写名字(如 helper-1;嵌套写 a/b;历史无名代理可填其 Session id)')
    }
    if (!seen.has(name)) { seen.add(name); out.push(name) }
  }
  if (out.length > MAX_ASSIGNED_AGENTS) {
    throw new Error(field + ' 最多列 ' + MAX_ASSIGNED_AGENTS + ' 个代理(去重后收到 ' + out.length + ' 个);只填此刻确实指派给这件事的代理')
  }
  return out
}

/**
 * 按模式算新名单(set 替换 / add 并集 / remove 差集),保序。
 * @param {unknown} current 当前名单。
 * @param {string[]} incoming 已校验的新增/目标名单。
 * @param {'set'|'add'|'remove'} mode 写入模式。
 * @returns {string[]} 新名单。
 * @throws {Error} add 后超过 MAX_ASSIGNED_AGENTS。
 */
export function combineAssignedAgents(current, incoming, mode) {
  const before = normalizeAssignedAgents(current)
  const delta = normalizeAssignedAgents(incoming)
  if (mode === 'add') {
    const next = [...before]
    for (const name of delta) if (!next.includes(name)) next.push(name)
    if (next.length > MAX_ASSIGNED_AGENTS) {
      throw new Error('追加后指派代理会有 ' + next.length + ' 个,超过上限 ' + MAX_ASSIGNED_AGENTS + ';先用 mode:"set" 整体替换,或用 mode:"remove" 移除不再做的代理')
    }
    return next
  }
  if (mode === 'remove') return before.filter((name) => !delta.includes(name))
  return delta
}

/**
 * 从 subagents.listDescendants 的 durable 行算出「当前 running 的代理名」集合(纯函数)。
 * 行形状见宿主 dsh-subagent list-children.ts:kind:'child' + activity:'running'|'inactive' + path(命名代理的完整路径,
 * 顶层就是名字、嵌套是 a/b);activity === 'running' 表示该子会话的 session 仍在宿主里、即这一轮还在跑。
 * 名字口径与 list_agents 一致:row.path ?? row.id(历史无名代理显示 Session id)。绝不含子串/前缀匹配。
 * @param {Array<object>} rows listDescendants 返回的行。
 * @returns {Set<string>} 正在 running 的代理名集合。
 */
export function runningAgentNamesOf(rows) {
  const names = new Set()
  if (!Array.isArray(rows)) return names
  for (const row of rows) {
    if (row === null || row === undefined || row.kind !== 'child' || row.activity !== 'running') continue
    const name = typeof row.path === 'string' && row.path.length > 0 ? row.path : (typeof row.id === 'string' ? row.id : '')
    if (name.length > 0) names.add(name)
  }
  return names
}

/**
 * 纯判定:给定串与当前 running 的代理名集合,哪些 threadId 因 assignedAgents 命中而算「有人在做」。
 * 只有名字与集合里某个字符串完全相等才命中;没写名单的老串永不命中(旧 label 逻辑另算、取并集)。
 * @param {Array<object>} threads 串数组(规范或原始;名单经 normalizeAssignedAgents 折)。
 * @param {Iterable<string>} runningAgentNames 当前 running 的代理名集合。
 * @returns {Set<string>} 被指派代理压住的 threadId 集合。
 */
export function assignedThreadIdsOf(threads, runningAgentNames) {
  const running = runningAgentNames instanceof Set ? runningAgentNames : new Set(runningAgentNames ?? [])
  const out = new Set()
  if (!Array.isArray(threads) || running.size === 0) return out
  for (const thread of threads) {
    if (thread === null || thread === undefined || typeof thread.id !== 'string' || thread.id.length === 0) continue
    const assigned = normalizeAssignedAgents(thread.assignedAgents)
    if (assigned.some((name) => running.has(name))) out.add(thread.id)
  }
  return out
}

/**
 * 改一条串的指派代理名单(纯函数,不碰宿主、不 commit)。
 * 整体替换默认 mode:'set';串不存在 / agents 非法 / add 超限都在返回之前抛错,原板不动。
 * **不动 updatedAt**:那是「最后一条消息的时间」兼排序键,改名单不是新消息,不能把串顶到最前。
 * 名单清空时删掉 assignedAgents 键(缺键 ≡ [])。
 * @param {{threads: Array<object>}} board 当前信箱。
 * @param {{threadId: string, agents: unknown, mode?: 'set'|'add'|'remove'}} options 目标与名单。
 * @returns {{board: object, thread: object, previous: object, assignedAgents: string[], changed: boolean, action: 'updated'|'unchanged'}} 结果。
 * @throws {Error} 参数非法 / 没有这个串 / 追加超限。
 */
export function assignThreadAgents(board, options = {}) {
  const current = normalizeBoard(board)
  const threadId = typeof options?.threadId === 'string' ? options.threadId.trim() : ''
  if (threadId.length === 0) throw new Error('threadId 必须是非空字符串(串 id,形如 m-1-9027;来自 mailbox_list 或 mailbox_read)')
  const mode = options?.mode === undefined ? 'set' : options.mode
  if (!AGENT_ASSIGN_MODES.includes(mode)) throw new Error('mode 只能是 ' + AGENT_ASSIGN_MODES.join(' / ') + '(收到 ' + JSON.stringify(options?.mode) + ')')
  const incoming = requireAssignedAgents(options?.agents, 'agents')
  const previous = current.threads.find((thread) => thread.id === threadId)
  if (previous === undefined) {
    const choices = current.threads.map((thread) => thread.id + '「' + thread.subject + '」').join('、')
    throw new Error('没有这个串:' + threadId + (choices.length === 0 ? '(信箱是空的)' : '(现有:' + choices + ')'))
  }
  const before = normalizeAssignedAgents(previous.assignedAgents)
  const after = combineAssignedAgents(before, incoming, mode)
  const changed = before.length !== after.length || before.some((name, index) => name !== after[index])
  if (!changed) return { board: current, thread: previous, previous, assignedAgents: before, changed: false, action: 'unchanged' }
  const next = { ...previous }
  if (after.length > 0) next.assignedAgents = after
  else delete next.assignedAgents
  const threads = current.threads.map((thread) => (thread.id === threadId ? next : thread))
  return { board: { threads }, thread: next, previous, assignedAgents: after, changed: true, action: 'updated' }
}

/** 未回复提醒里最多逐条列几个串(其余只报总数)。 */
export const MAX_REMINDER_ENTRIES = 12

/** 转发正文的明细行前缀(与任务板 DETAIL_LINE_PREFIX 逐字相同;clipNotice 靠它认"正文行不占额度")。 */
export const DETAIL_LINE_PREFIX = '    | '

/** 一条 notice 里正文最多转发多少字符(单条消息本来就 ≤ MAX_MESSAGE_CHARS,这里只是兜底)。 */
export const MAX_NOTICE_DETAIL_CHARS = 20000

/** 一条 notice 最多挂几张图(超出的在正文里明说,不静默丢)。 */
export const MAX_NOTICE_IMAGES = 6

/** 摘要行的长度上限(列表里的"最后一句"、提醒里的"用户说…")。 */
export const SNIPPET_CHARS = 80

/** 图片名的显示长度上限(notice 正文里)。 */
export const MAX_NOTICE_IMAGE_NAME_CHARS = 40

// ── 小工具 ──────────────────────────────────────────────────────────────

/**
 * 文本的 UTF-8 字节数。
 * @param {string} text 任意文本。
 * @returns {number} 字节数。
 */
export function byteLength(text) {
  return new TextEncoder().encode(typeof text === 'string' ? text : '').length
}

/**
 * 按"字符"截断(不切半个代理对),真截断了补一个省略号。
 * 只用于**读**旧数据与摘要的兜底;写入路径走 requireXxx 报错,不静默改用户内容。
 * @param {unknown} value 任意值(非字符串按空串)。
 * @param {number} maxChars 字符上限(正整数;<=0 视为空串)。
 * @returns {string} 截断后的文本。
 */
export function clipChars(value, maxChars) {
  const text = typeof value === 'string' ? value : ''
  const limit = Number.isSafeInteger(maxChars) && maxChars > 0 ? maxChars : 0
  if (limit === 0) return ''
  const chars = Array.from(text)
  if (chars.length <= limit) return text
  return chars.slice(0, limit).join('') + '…'
}

/**
 * 按 UTF-8 **字节**上限截断(逐字符累加,不劈汉字、不劈代理对;真截断了补一个省略号)。
 *
 * 为什么不能用 clipChars 代替:标题/失败原因的上界是字节(宿主显示与日志都按字节算),
 * 而一个汉字 3 字节、一个 emoji 4 字节 —— 按字符截会在长中文标题上超限。
 * 与任务板 board.js 的 clipBytes 同一个算法(那边带省略号的口径也一致)。
 *
 * @param {unknown} value 任意值(非字符串按空串)。
 * @param {number} maxBytes 字节上限(正整数;<=0 视为空串)。
 * @returns {string} 截断后的文本。
 */
export function clipBytes(value, maxBytes) {
  const text = typeof value === 'string' ? value : ''
  const limit = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : 0
  if (limit === 0) return ''
  if (byteLength(text) <= limit) return text
  let out = ''
  let used = 0
  // 留 3 字节给省略号(它自己 3 字节),保证加上省略号后仍然 ≤ limit
  for (const char of text) {
    const size = byteLength(char)
    if (used + size + 3 > limit) break
    out += char
    used += size
  }
  return out + '…'
}

/**
 * 取一段文本的第一行非空内容(摘要用)。
 * @param {unknown} value 任意文本。
 * @param {number} [maxChars] 长度上限(缺省 SNIPPET_CHARS)。
 * @returns {string} 摘要;空文本给空串。
 */
export function firstLineOf(value, maxChars) {
  const text = typeof value === 'string' ? value : ''
  const lines = text.split(/\r?\n/u)
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed.length > 0) return clipChars(trimmed, Number.isSafeInteger(maxChars) ? maxChars : SNIPPET_CHARS)
  }
  return ''
}

/**
 * 时间戳 → 人读的本地时间(提醒正文与工具回执用)。
 * @param {unknown} at 毫秒时间戳。
 * @returns {string} 形如 2026-12-09 14:33;非法值给空串。
 */
export function formatTime(at) {
  if (!Number.isSafeInteger(at) || at <= 0) return ''
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value) => String(value).padStart(2, '0')
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
}

// ── 图片引用 ────────────────────────────────────────────────────────────

/**
 * 折一份图片引用(宿主 ImageAttachmentRef 的规范形状);不合法的返回 undefined。
 * @param {unknown} raw 任意值。
 * @returns {{attachmentId: string, mediaType: string, bytes: number, width: number, height: number, name?: string}|undefined} 规范引用。
 */
export function normalizeImageRef(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const attachmentId = typeof raw.attachmentId === 'string' ? raw.attachmentId.trim() : ''
  if (!IMAGE_ID_PATTERN.test(attachmentId)) return undefined
  const mediaType = typeof raw.mediaType === 'string' ? raw.mediaType.trim().toLowerCase() : ''
  if (!IMAGE_MEDIA_TYPES.includes(mediaType)) return undefined
  const bytes = Number.isSafeInteger(raw.bytes) && raw.bytes > 0 ? raw.bytes : 0
  const width = Number.isSafeInteger(raw.width) && raw.width > 0 ? raw.width : 0
  const height = Number.isSafeInteger(raw.height) && raw.height > 0 ? raw.height : 0
  if (bytes === 0 || width === 0 || height === 0) return undefined
  const name = typeof raw.name === 'string' && raw.name.trim().length > 0 ? raw.name.trim().slice(0, 120) : undefined
  const out = { attachmentId, mediaType, bytes, width, height }
  if (name !== undefined) out.name = name
  return out
}

/**
 * 折一组图片引用(去重、截到 MAX_IMAGES);非法条目丢弃,不抛错(读旧记录用)。
 * @param {unknown} raw 候选数组。
 * @returns {Array<object>} 规范引用(可能为空)。
 */
export function normalizeImages(raw) {
  const list = Array.isArray(raw) ? raw : []
  const out = []
  const seen = new Set()
  for (const entry of list) {
    if (out.length >= MAX_IMAGES) break
    const ref = normalizeImageRef(entry)
    if (ref === undefined || seen.has(ref.attachmentId)) continue
    seen.add(ref.attachmentId)
    out.push(ref)
  }
  return out
}

/**
 * 严格版 normalizeImages(页面写通道用):形状不对或超量直接抛错,让页面看到明确原因。
 * @param {unknown} raw 候选数组。
 * @param {string} [label] 报错里的名字。
 * @returns {Array<object>} 规范引用。
 * @throws {Error} 不是数组、单条不合法、单张过大或超过 MAX_IMAGES。
 */
export function requireImages(raw, label) {
  const name = typeof label === 'string' && label.length > 0 ? label : '图片'
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error(name + '必须是数组')
  if (raw.length > MAX_IMAGES) throw new Error(name + '最多 ' + MAX_IMAGES + ' 张(收到 ' + raw.length + ' 张)')
  const out = []
  const seen = new Set()
  for (const entry of raw) {
    const ref = normalizeImageRef(entry)
    if (ref === undefined) throw new Error(name + '的引用不合法(需要 attachmentId / mediaType / bytes / width / height)')
    if (ref.bytes > MAX_IMAGE_BYTES) throw new Error(name + '单张超过 ' + Math.floor(MAX_IMAGE_BYTES / 1048576) + 'MB')
    if (seen.has(ref.attachmentId)) continue
    seen.add(ref.attachmentId)
    out.push(ref)
  }
  return out
}

/**
 * 按文件头认图片格式(落盘前挡掉"改了后缀"的字节)。
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView} input 原始字节。
 * @returns {'image/png'|'image/jpeg'|'image/webp'|'image/gif'|''} 认出来的 MIME,认不出给空串。
 */
export function sniffImageMediaType(input) {
  let bytes
  if (input instanceof Uint8Array) bytes = input
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input)
  else if (input !== null && input !== undefined && ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  else return ''
  if (bytes.byteLength < 12) return ''
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  return ''
}

// ── 规范化 ──────────────────────────────────────────────────────────────

/** 空信箱。
 * @returns {{threads: Array<object>}} 新对象(不与任何调用方共享引用)。
 */
export function emptyBoard() {
  return { threads: [] }
}

/**
 * 折归档来源 metadata(只认白名单键;老串没有这个字段 → undefined,一个键都不添)。
 * 只收固定来源、来源会话 id、内容指纹、时间来源:主会话路径 / 窗口标题 / 凭据等一律不落进来,也不回显给模型。
 * @param {unknown} raw 候选 metadata。
 * @returns {{source: string, sessionId?: string, contentHash?: string, timeSource?: string}|undefined} 规范 metadata。
 */
export function normalizeArchiveMetadata(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  if (raw.source !== MAIN_ARCHIVE_SOURCE) return undefined
  const out = { source: MAIN_ARCHIVE_SOURCE }
  if (typeof raw.sessionId === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(raw.sessionId)) out.sessionId = raw.sessionId
  if (typeof raw.contentHash === 'string' && /^[0-9a-f]{64}$/u.test(raw.contentHash)) out.contentHash = raw.contentHash
  if (ARCHIVE_TIME_SOURCES.includes(raw.timeSource)) out.timeSource = raw.timeSource
  return out
}

/**
 * 这条串是不是主会话归档进来的(界面角标 / 工具行摘要 / 读取提示共用这一处判据)。
 * @param {unknown} thread 任意串。
 * @returns {boolean} true = metadata.source 是主会话归档。
 */
export function isMainArchivedThread(thread) {
  return thread !== null && typeof thread === 'object' && !Array.isArray(thread)
    && thread.metadata !== null && typeof thread.metadata === 'object' && thread.metadata.source === MAIN_ARCHIVE_SOURCE
}

/**
 * 折一条消息(读旧记录用;非法条目返回 undefined,不抛错)。
 * @param {unknown} raw 任意值。
 * @param {number} index 在数组里的下标(派生 id 的兜底)。
 * @param {string} threadId 所属串 id(派生 id 用)。
 * @returns {{id: string, role: string, text: string, at: number, images?: Array<object>}|undefined} 规范消息。
 */
export function normalizeMessage(raw, index, threadId) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const role = MESSAGE_ROLES.includes(raw.role) ? raw.role : 'user'
  const text = typeof raw.text === 'string' ? raw.text : ''
  const at = Number.isSafeInteger(raw.at) && raw.at > 0 ? raw.at : 0
  const rawId = typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : ''
  const id = rawId.length > 0 ? rawId : 'msg-' + threadId + '-' + (index + 1)
  const images = normalizeImages(raw.images)
  const out = { id, role, text, at }
  if (images.length > 0) out.images = images
 // 2026-12-15:「创建任务」发的消息带 createTask:true —— 只有严格 true 才写,老记录缺这个键时
 // 一个字节都不改(转发时也就照旧,不追加任何指令)。
 if (raw.createTask === true) out.createTask = true
  return out
}

/**
 * 折一条串(读旧记录用;非法条目返回 undefined)。
 * @param {unknown} raw 任意值。
 * @param {number} index 在数组里的下标(派生 id 的兜底)。
 * @returns {{id: string, subject: string, status: string, createdAt: number, updatedAt: number, messages: Array<object>}|undefined} 规范串。
 */
export function normalizeThread(raw, index) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rawId = typeof raw.id === 'string' && raw.id.trim().length > 0 ? raw.id.trim() : ''
  const id = rawId.length > 0 ? rawId : 'm-' + (index + 1) + '-0'
  const messages = []
  const list = Array.isArray(raw.messages) ? raw.messages : []
  for (let i = 0; i < list.length && messages.length < MAX_MESSAGES; i += 1) {
    const message = normalizeMessage(list[i], i, id)
    if (message !== undefined) messages.push(message)
  }
  const status = MAILBOX_STATUSES.includes(raw.status) ? raw.status : 'open'
  const first = messages.length > 0 ? messages[0].at : 0
  const last = messages.length > 0 ? messages[messages.length - 1].at : 0
  const createdAt = Number.isSafeInteger(raw.createdAt) && raw.createdAt > 0 ? raw.createdAt : (first > 0 ? first : 0)
  // updatedAt 以**最后一条消息**为准:旧记录里的 updatedAt 与消息对不上时,排序要跟着真实消息走
  const updatedAt = Math.max(
    Number.isSafeInteger(raw.updatedAt) && raw.updatedAt > 0 ? raw.updatedAt : 0,
    last,
    createdAt,
  )
  const rawSubject = typeof raw.subject === 'string' ? raw.subject.trim() : ''
  const subject = rawSubject.length > 0 ? clipChars(rawSubject, MAX_SUBJECT_CHARS) : fallbackSubjectOf(messages[0]?.text ?? '')
  // 短标题(2026-12-14):老记录没有这三个键 → 一个都不写(向后兼容,签名也不变)
  const title = normalizeTitle(raw.title)
  const titleSource = title === undefined ? undefined : normalizeTitleSource(raw.titleSource)
  const titleError = normalizeTitleError(raw.titleError)
  const out = { id, subject, status, createdAt, updatedAt, messages }
  if (title !== undefined) out.title = title
  if (titleSource !== undefined) out.titleSource = titleSource
  if (titleError !== undefined) out.titleError = titleError
  // 2026-12-17:主会话归档来源(可选)。只折白名单键,老记录没有就一个键都不添。
  const metadata = normalizeArchiveMetadata(raw.metadata)
  if (metadata !== undefined) out.metadata = metadata
  // 第三十轮:指派代理名单(可选)。空 / 缺省不写键(旧串读出来逐字节不变);缺键 ≡ []。
  const assignedAgents = normalizeAssignedAgents(raw.assignedAgents)
  if (assignedAgents.length > 0) out.assignedAgents = assignedAgents
  return out
}

/**
 * 折整块信箱(读旧记录 / HTTP / 工具参数共用;总是不抛错)。
 * @param {unknown} raw 任意值。
 * @returns {{threads: Array<object>}} 规范信箱(条数受 MAX_THREADS 约束)。
 */
export function normalizeBoard(raw) {
  const source = raw !== null && raw !== undefined && typeof raw === 'object' && Array.isArray(raw.threads) ? raw.threads : []
  const threads = []
  const seen = new Set()
  for (let index = 0; index < source.length && threads.length < MAX_THREADS; index += 1) {
    const thread = normalizeThread(source[index], index)
    if (thread === undefined || seen.has(thread.id)) continue
    seen.add(thread.id)
    threads.push(thread)
  }
  return { threads }
}

// ── id 分配 ─────────────────────────────────────────────────────────────

/**
 * 分配一个没被占用的 id:前缀-序号-时间戳尾数(抄任务板 nextId 的口径)。
 * @param {Array<object>} list 已有条目(取 id)。
 * @param {string} prefix id 前缀('m' / 'msg')。
 * @param {number} at 时间戳(取 % 10000 当尾数)。
 * @returns {string} 新 id。
 */
function nextId(list, prefix, at) {
  const used = new Set()
  for (const entry of Array.isArray(list) ? list : []) {
    if (entry !== null && entry !== undefined && typeof entry.id === 'string') used.add(entry.id)
  }
  const stamp = Math.abs(Number.isSafeInteger(at) ? at : 0) % 10000
  for (let serial = 1; serial <= MAX_THREADS * MAX_MESSAGES; serial += 1) {
    const candidate = prefix + '-' + serial + '-' + String(stamp).padStart(4, '0')
    if (!used.has(candidate)) return candidate
  }
  return prefix + '-' + (used.size + 1) + '-' + String(stamp).padStart(4, '0')
}

/**
 * 新串的 id。
 * @param {{threads: Array<object>}} board 当前信箱。
 * @param {number} at 时间戳。
 * @returns {string} 形如 m-1-9027。
 */
export function nextThreadId(board, at) {
  return nextId(normalizeBoard(board).threads, 'm', at)
}

/**
 * 一条串里新消息的 id。
 * @param {object} thread 规范串(可为空对象)。
 * @param {number} at 时间戳。
 * @returns {string} 形如 msg-1-9027。
 */
export function nextMessageId(thread, at) {
  const messages = Array.isArray(thread?.messages) ? thread.messages : []
  return nextId(messages, 'msg', at)
}

// ── 校验(写入路径) ─────────────────────────────────────────────────────

/**
 * 校验主题(可为空串:留空时由正文首行派生)。
 * @param {unknown} raw 任意值。
 * @returns {string} 规范主题(可能为空串)。
 * @throws {Error} 主题超长或含控制字符。
 */
export function requireSubjectInput(raw) {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') throw new Error('主题必须是字符串')
  const text = raw.trim()
  if (text.length === 0) return ''
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/u.test(text)) throw new Error('主题里有不可见控制字符,删掉再来')
  const length = Array.from(text).length
  if (length > MAX_SUBJECT_CHARS) {
    throw new Error('主题最多 ' + MAX_SUBJECT_CHARS + ' 个字符(收到 ' + length + ' 个);写不下就把详细内容放进正文')
  }
  return text
}

/**
 * 校验一条消息正文 —— 用户输入的上限就在这里:**超了拒绝写入**,不静默截断。
 * @param {unknown} raw 任意值。
 * @param {string} [label] 报错里的名字。
 * @returns {string} 原文(两端空白去掉,中间的换行与缩进原样保留)。
 * @throws {Error} 不是字符串 / 空白 / 超过 MAX_MESSAGE_CHARS。
 */
export function requireMessageText(raw, label) {
  const name = typeof label === 'string' && label.length > 0 ? label : '消息'
  if (typeof raw !== 'string') throw new Error(name + '正文必须是字符串')
  const text = raw.replace(/^\s+|\s+$/gu, '')
  if (text.length === 0) throw new Error(name + '正文是空的')
  const length = Array.from(text).length
  if (length > MAX_MESSAGE_CHARS) {
    throw new Error(name + '正文最多 ' + MAX_MESSAGE_CHARS + ' 个字符(收到 ' + length + ' 个);'
      + '超过上限会被拒(不截断) —— 请拆成几条,或把长文放到工作区文件里再指路')
  }
  return text
}

/**
 * 正文首行派生的主题(用户留空主题时用)。
 * @param {unknown} text 消息正文。
 * @returns {string} 主题;正文为空时给「(无主题)」。
 */
export function fallbackSubjectOf(text) {
  const first = firstLineOf(text, MAX_SUBJECT_CHARS)
  return first.length > 0 ? first : '(无主题)'
}

// ── 短标题(2026-12-14) ─────────────────────────────────────────────────

/**
 * 校验一条生成出来的短标题(读旧记录 / 写回路径共用)。空串 = "没有标题" → undefined(不写这个键)。
 * @param {unknown} raw 候选标题。
 * @returns {string|undefined} 截到 MAX_TITLE_BYTES 字节的标题;空/非字符串返回 undefined。
 */
export function normalizeTitle(raw) {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  return clipBytes(trimmed, MAX_TITLE_BYTES)
}

/**
 * 校验标题来源(不写这个键时视为"没有生成标题"——旧记录一个字节不变)。
 * @param {unknown} raw 候选来源。
 * @returns {string|undefined} 合法来源;非法/缺省返回 undefined(不写这个键)。
 */
export function normalizeTitleSource(raw) {
  return typeof raw === 'string' && TITLE_SOURCES.includes(raw) ? raw : undefined
}

/**
 * 校验标题失败原因(空串 = "没有失败原因",调用方据此删键)。
 * @param {unknown} raw 候选原因。
 * @returns {string|undefined} 截到 MAX_TITLE_ERROR_BYTES 字节的原因;空/非字符串返回 undefined。
 */
export function normalizeTitleError(raw) {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  return clipBytes(trimmed, MAX_TITLE_ERROR_BYTES)
}

/**
 * 从正文里截一段当**兜底标题**(独立模型调用失败/超时/返回空时用;口径照抄任务板 fallbackTitleOf)。
 *
 * 取首个非空行(长文常以一句话开头,比硬切前 N 字节更像"标题"),再按字节截到 FALLBACK_TITLE_BYTES;
 * 两者都做,是因为首行也可能本身就是一大段。
 *
 * @param {unknown} text 完整正文。
 * @returns {string} 临时标题(正文为空时返回空串,调用方自行决定用占位文案)。
 */
export function fallbackTitleOf(text) {
  const body = typeof text === 'string' ? text.trim() : ''
  if (body.length === 0) return ''
  const firstLine = body.split(/\r?\n/u).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
  const source = firstLine.length > 0 ? firstLine : body
  return clipBytes(source, FALLBACK_TITLE_BYTES).trim()
}

/**
 * 一条串**显示用**的标题:有生成/兜底标题就用它,否则退回用户填的主题。
 *
 * 页面列表行、详情标题、工具回执、未回复提醒都用这一处 —— 免得四处各写一遍 `title || subject`
 * 然后某处忘了 title(用户会看到"列表是短标题、详情是正文首行")。
 *
 * @param {object} thread 规范串(可脏:非对象一律当空串)。
 * @returns {string} 显示标题;两样都没有时给「(无主题)」。
 */
export function displayTitleOf(thread) {
  const rawTitle = thread !== null && thread !== undefined && typeof thread.title === 'string' ? thread.title.trim() : ''
  if (rawTitle.length > 0) return rawTitle
  const subject = thread !== null && thread !== undefined && typeof thread.subject === 'string' ? thread.subject.trim() : ''
  return subject.length > 0 ? subject : '(无主题)'
}

// ── 派生状态 ────────────────────────────────────────────────────────────

/**
 * 一条串的最后一条消息。
 * @param {object} thread 规范串。
 * @returns {object|undefined} 消息;空串给 undefined。
 */
export function lastMessageOf(thread) {
  const messages = Array.isArray(thread?.messages) ? thread.messages : []
  return messages.length === 0 ? undefined : messages[messages.length - 1]
}

/**
 * 这条串是不是**在等模型回复**(派生态,不落库)。
 *
 * 判据只有两条:串还开着(open)**且**最后一条消息是用户写的。
 * 用户刚发完 → true;模型回一条 → false;用户再追加一条 → 又变 true。
 * 已结(closed)的串永远不是"未回复":用户已经把它结掉了,催模型没有意义。
 *
 * @param {object} thread 规范串。
 * @returns {boolean} true = 未回复。
 */
export function isUnreplied(thread) {
  if (thread === null || typeof thread !== 'object') return false
  if (thread.status !== 'open') return false
  const last = lastMessageOf(thread)
  return last !== undefined && last.role === 'user'
}

/**
 * 整块信箱里"未回复"的串(已按从新到旧排好)。
 * @param {{threads: Array<object>}} board 任意信箱。
 * @returns {Array<object>} 规范串(可能为空)。
 */
export function unrepliedThreads(board) {
  return orderThreads(normalizeBoard(board).threads).filter((thread) => isUnreplied(thread))
}

/**
 * 分档计数(页面页头、工具回执、提醒正文共用同一套口径)。
 * @param {{threads: Array<object>}} board 任意信箱。
 * @returns {{threads: number, open: number, closed: number, unreplied: number, messages: number, images: number}} 计数。
 */
export function summarize(board) {
  const threads = normalizeBoard(board).threads
  const counts = { threads: threads.length, open: 0, closed: 0, unreplied: 0, messages: 0, images: 0 }
  for (const thread of threads) {
    counts[thread.status] += 1
    counts.messages += thread.messages.length
    for (const message of thread.messages) counts.images += Array.isArray(message.images) ? message.images.length : 0
    if (isUnreplied(thread)) counts.unreplied += 1
  }
  return counts
}

/**
 * 信箱的一行摘要(工具回执 / HTTP 响应 / 页头共用)。
 * @param {{threads: Array<object>}} board 任意信箱。
 * @returns {string} 形如「信箱:5 个串(未结 3 / 已结 2,待回复 1),共 12 条消息」。
 */
export function describeBoard(board) {
  const counts = summarize(board)
  if (counts.threads === 0) return '信箱:空'
  return '信箱:' + counts.threads + ' 个串(未结 ' + counts.open + ' / 已结 ' + counts.closed
    + ',待回复 ' + counts.unreplied + '),共 ' + counts.messages + ' 条消息'
}

// ── 排序 ────────────────────────────────────────────────────────────────

/**
 * 串的显示顺序:**最后消息时间从新到旧**(有新消息的串自动浮顶)。
 *
 * 为什么用 updatedAt 而不是 createdAt:信箱是"讨论板"—— 一条老串只要用户又写了一句,
 * 它就该回到最上面(与邮件客户端同一直觉)。并列时用**数组下标倒序**兜底
 * (记录里的 threads 只追加,下标大 = 更晚),旧数据缺时间戳也排得出来。
 *
 * 排序只发生在读取/渲染层:记录的数组顺序仍是创建序(id 分配、投影、内容签名都用它)。
 *
 * @param {Array<object>} threads 候选串(可含脏数据)。
 * @returns {Array<object>} 新的在前的新数组(不改入参)。
 */
export function orderThreads(threads) {
  const list = Array.isArray(threads) ? threads : []
  return list
    .map((thread, index) => ({ thread, index }))
    .sort((left, right) => {
      const at = Number.isSafeInteger(left.thread?.updatedAt) ? left.thread.updatedAt : 0
      const bt = Number.isSafeInteger(right.thread?.updatedAt) ? right.thread.updatedAt : 0
      if (at !== bt) return bt - at
      return right.index - left.index
    })
    .map((entry) => entry.thread)
}

// ── 搜索 ────────────────────────────────────────────────────────────────

/**
 * 把搜索框里的词拆成词元(空格分词,全小写)。
 * @param {unknown} query 搜索词。
 * @returns {Array<string>} 词元(空数组 = 不过滤)。
 */
export function matchTerms(query) {
  const text = typeof query === 'string' ? query : ''
  return text.toLowerCase().split(/\s+/u).map((term) => term.trim()).filter((term) => term.length > 0)
}

/**
 * 一段文本是否命中**全部**词元(大小写无关;空词元数组一律算不命中)。
 * @param {unknown} text 被搜的文本。
 * @param {Array<string>} terms 词元。
 * @returns {boolean} true = 命中。
 */
export function textMatches(text, terms) {
  const list = Array.isArray(terms) ? terms : []
  if (list.length === 0) return false
  const haystack = (typeof text === 'string' ? text : '').toLowerCase()
  for (const term of list) {
    if (!haystack.includes(term)) return false
  }
  return true
}

/**
 * 一条串的命中位置:主题命中与否 + 命中的消息 id(按消息顺序)。
 * @param {object} thread 规范串。
 * @param {Array<string>} terms 词元。
 * @returns {{subject: boolean, messageIds: Array<string>}} 命中情况。
 */
export function threadHits(thread, terms) {
  const list = Array.isArray(terms) ? terms : []
  // "标题"这一路同时搜**显示标题**(生成的短标题优先)+ 主题本身:换过标题的串,两个词都能搜到
  const heading = displayTitleOf(thread) + '\n' + String(thread?.subject ?? '')
  const subject = list.length > 0 && textMatches(heading, list)
  const messageIds = []
  for (const message of Array.isArray(thread?.messages) ? thread.messages : []) {
    if (list.length > 0 && textMatches(message.text, list)) messageIds.push(message.id)
  }
  return { subject, messageIds }
}

/**
 * 一条串的一句话摘要:优先用**命中词元的那条消息**首行,否则用最后一条消息首行。
 * @param {object} thread 规范串。
 * @param {Array<string>} terms 词元。
 * @returns {string} 摘要(空串给空串)。
 */
export function snippetOf(thread, terms) {
  const list = Array.isArray(terms) ? terms : []
  const messages = Array.isArray(thread?.messages) ? thread.messages : []
  for (const message of messages) {
    if (list.length > 0 && textMatches(message.text, list)) return firstLineOf(message.text)
  }
  const last = lastMessageOf(thread)
  return last === undefined ? '' : firstLineOf(last.text)
}

/**
 * 搜索 / 筛选 + 分页(mailbox_list 与页面共用同一套口径)。
 *
 * 命中规则:**主题或任一条消息**里出现**全部**词元(空格分词,大小写无关)。
 * 结果仍按"从新到旧"排;matched 是命中总数,hidden 是被 limit 挡下的条数(绝不静默丢)。
 *
 * @param {{threads: Array<object>}} board 任意信箱。
 * @param {{query?: string, status?: string, limit?: number}} [options]
 *   status: open(默认)/ closed / all;limit 缺省 DEFAULT_LIST_LIMIT、上限 MAX_LIST_LIMIT。
 * @returns {{scope: string, query: string, terms: Array<string>, limit: number,
 *   entries: Array<object>, matched: number, hidden: number, counts: object}} 选中结果。
 */
export function searchThreads(board, options = {}) {
  const scope = LIST_SCOPES.includes(options?.status) ? options.status : 'open'
  const query = typeof options?.query === 'string' ? options.query : ''
  const terms = matchTerms(query)
  const wanted = Number.isSafeInteger(options?.limit) && options.limit > 0 ? options.limit : DEFAULT_LIST_LIMIT
  const limit = Math.min(wanted, MAX_LIST_LIMIT)
  const normalized = normalizeBoard(board)
  const ordered = orderThreads(normalized.threads).filter((thread) => (scope === 'all' ? true : thread.status === scope))
  const entries = []
  let matched = 0
  for (const thread of ordered) {
    const hits = threadHits(thread, terms)
    const hit = terms.length === 0 || hits.subject === true || hits.messageIds.length > 0
    if (hit !== true) continue
    matched += 1
    if (entries.length >= limit) continue
    entries.push({ thread, hits, snippet: snippetOf(thread, terms), unreplied: isUnreplied(thread) })
  }
  return {
    scope,
    query,
    terms,
    limit,
    entries,
    matched,
    hidden: Math.max(0, matched - entries.length),
    counts: summarize(normalized),
  }
}

// ── 写入(纯函数:返回新板,不改入参) ───────────────────────────────────

/**
 * 找一条串。
 * @param {{threads: Array<object>}} board 任意信箱。
 * @param {string} threadId 串 id。
 * @returns {object|undefined} 规范串(找不到 undefined)。
 */
export function findThread(board, threadId) {
  const id = typeof threadId === 'string' ? threadId.trim() : ''
  if (id.length === 0) return undefined
  return normalizeBoard(board).threads.find((thread) => thread.id === id)
}

/**
 * 造一条消息对象。
 * @param {string} id 消息 id。
 * @param {'user'|'model'} role 作者。
 * @param {string} text 原文。
 * @param {number} at 时间戳。
 * @param {Array<object>} images 规范图片引用。
 * @param {boolean} [createTask] true = 这条用户消息要请主会话建成任务板任务(写 createTask:true)。
 * @returns {object} 消息。
 */
function makeMessage(id, role, text, at, images, createTask) {
  const out = { id, role, text, at }
  if (Array.isArray(images) && images.length > 0) out.images = images
  // 只有用户消息能带:mailbox_reply 的 model 回复永远没有创建任务语义(也不收这个参数)。
  if (createTask === true && role === 'user') out.createTask = true
  return out
}

/**
 * 新建一条串(用户从页面发起;模型没有新建工具 —— 见 README「为什么不给 mailbox_new」)。
 * @param {{threads: Array<object>}} board 当前信箱。
 * @param {{subject?: unknown, text?: unknown, images?: unknown, at?: number, createTask?: boolean}} patch 新串内容。
 * @returns {{board: object, thread: object, message: object, subjectProvided: boolean}} 新板 + 新串 + 第一条消息
 *   + 用户有没有手填主题(subjectProvided:false = 该去生成短标题,见 plugin.js 的 requestTitle)。
 * @throws {Error} 条数超上限 / 正文非法 / 图片非法。
 */
export function createThread(board, patch) {
  const current = normalizeBoard(board)
  if (current.threads.length >= MAX_THREADS) {
    throw new Error('信箱里已经有 ' + MAX_THREADS + ' 个串(上限);先把已聊完的串标为已结,再开新串')
  }
  const at = Number.isSafeInteger(patch?.at) && patch.at > 0 ? patch.at : Date.now()
  const text = requireMessageText(patch?.text)
  const typed = requireSubjectInput(patch?.subject)
  // 手填主题 = 最高优先级:这种串**不生成标题**,连 title 键都不写(见 displayTitleOf)。
  const subjectProvided = typed.length > 0
  const subject = subjectProvided ? typed : fallbackSubjectOf(text)
  const images = requireImages(patch?.images, '图片')
  const id = nextThreadId(current, at)
  const message = makeMessage(nextId([], 'msg', at), 'user', text, at, images, patch?.createTask === true)
  const thread = { id, subject, status: 'open', createdAt: at, updatedAt: at, messages: [message] }
  if (subjectProvided !== true) {
    // 主题留空 ⇒ 先用「首行 / 180 字节」占位、来源标 pending,页面立刻有得显示;
    // 宿主随后用一次独立的模型调用把它换成生成的短标题(成功 generated / 失败 fallback + titleError)。
    // 为什么不在生成完再写:页面在等回执,不能为了标题把建串卡住。
    const placeholder = fallbackTitleOf(text)
    if (placeholder.length > 0) {
      thread.title = placeholder
      thread.titleSource = 'pending'
    }
  }
  return { board: { threads: [...current.threads, thread] }, thread, message, subjectProvided }
}

/**
 * 2026-12-17:主会话把已完成的问答归档成一条**新串**(纯函数;只在宿主工具 mailbox_create_thread 里调用)。
 *
 * 与页面 createThread 的差别:一次写入整段「用户输入(user) → 主会话回复(model)」交替序列,末条必为 model,
 * 所以 isUnreplied=false、不欠回复、不进未回复提醒;状态仍是 open,用户之后可以在信箱里接着回复(按正常流程变待回复)。
 * 不写 createTask / images;每条消息沿用 MAX_MESSAGE_CHARS 上限且不截断。title 给了就当作手填主题(不生成短标题),
 * 省略则同页面新串:首行兜底占位 + titleSource='pending',由调用方随后发起已有的自动短标题。
 * 时间:at 省略用当前时间;给了则整条串(创建 / 每条消息 / 更新)都用它,并记 metadata.timeSource。
 * @param {{threads: Array<object>}} board 当前信箱。
 * @param {{messages: Array<{role: 'user'|'model', text: string}>, title?: string, at?: number, sessionId?: string, contentHash?: string, timeSource?: 'provided'|'clock'}} patch 已校验的归档内容。
 * @returns {{board: object, thread: object, subjectProvided: boolean}} 新板 + 新串 + 是否有手填 title。
 * @throws {Error} 条数上限 / 消息不是 user→model 成对交替 / 正文或主题非法。
 */
export function createArchivedThread(board, patch) {
  const current = normalizeBoard(board)
  if (current.threads.length >= MAX_THREADS) {
    throw new Error('信箱里已经有 ' + MAX_THREADS + ' 个串(上限);先把已聊完的串标为已结,再开新串')
  }
  const source = Array.isArray(patch?.messages) ? patch.messages : []
  if (source.length < 2 || source.length % 2 !== 0) {
    throw new Error('归档至少需要一对「用户输入 + 回复」,消息必须是 user/model 成对交替')
  }
  if (source.length > MAX_MESSAGES) {
    throw new Error('归档最多 ' + MAX_MESSAGES + ' 条消息(即 ' + MAX_ARCHIVE_ITEMS + ' 轮),收到 ' + source.length + ' 条')
  }
  const at = Number.isSafeInteger(patch?.at) && patch.at > 0 ? patch.at : Date.now()
  const typed = requireSubjectInput(patch?.title)
  const subjectProvided = typed.length > 0
  const normalized = []
  for (let index = 0; index < source.length; index += 1) {
    const expected = index % 2 === 0 ? 'user' : 'model'
    const item = source[index]
    if (item === null || typeof item !== 'object' || item.role !== expected) {
      throw new Error('第 ' + (index + 1) + ' 条消息的角色应为 ' + expected + '(必须 user/model 成对交替)')
    }
    const label = (expected === 'user' ? '用户输入' : '回复') + '第 ' + (Math.floor(index / 2) + 1) + ' 轮'
    normalized.push({ role: expected, text: requireMessageText(item.text, label) })
  }
  const firstText = normalized[0].text
  const subject = subjectProvided ? typed : fallbackSubjectOf(firstText)
  const id = nextThreadId(current, at)
  const messages = []
  for (const item of normalized) {
    messages.push(makeMessage(nextId(messages, 'msg', at), item.role, item.text, at, [], false))
  }
  const thread = { id, subject, status: 'open', createdAt: at, updatedAt: at, messages }
  if (subjectProvided !== true) {
    const placeholder = fallbackTitleOf(firstText)
    if (placeholder.length > 0) {
      thread.title = placeholder
      thread.titleSource = 'pending'
    }
  }
  const metadata = normalizeArchiveMetadata({
    source: MAIN_ARCHIVE_SOURCE,
    sessionId: patch?.sessionId,
    contentHash: patch?.contentHash,
    timeSource: patch?.timeSource,
  })
  if (metadata !== undefined) thread.metadata = metadata
  return { board: { threads: [...current.threads, thread] }, thread, subjectProvided }
}

/**
 * 按内容指纹找已经归档过的串(幂等防重:同一会话里同样的问答只留一条归档串)。
 * @param {{threads: Array<object>}} board 任意信箱。
 * @param {string} contentHash 插件算好的 sha256。
 * @returns {object|undefined} 既有归档串(规范串);没有则 undefined。
 */
export function findArchivedByHash(board, contentHash) {
  if (typeof contentHash !== 'string' || contentHash.length === 0) return undefined
  return normalizeBoard(board).threads.find((thread) => isMainArchivedThread(thread) === true && thread.metadata.contentHash === contentHash)
}

/**
 * 往指定串追加一条消息(页面用户消息 / 模型的 mailbox_reply 都走这里)。
 *
 * 用户往已结的串里再说一句 → **自动重开**(与邮件客户端同一直觉:回了信就等于重新开口)。
 * 模型不能往已结的串里回复(抛错):已结是用户的出口,模型不该把它重新翻开。
 *
 * @param {{threads: Array<object>}} board 当前信箱。
 * @param {{threadId: string, role?: string, text?: unknown, images?: unknown, at?: number, createTask?: boolean}} patch 追加内容。
 * @returns {{board: object, thread: object, message: object, reopened: boolean}} 新板 + 更新后的串 + 新消息。
 * @throws {Error} 串不存在 / 消息条数超上限 / 正文非法 / 图片非法 / 模型回复已结串。
 */
export function appendMessage(board, patch) {
  const current = normalizeBoard(board)
  const threadId = typeof patch?.threadId === 'string' ? patch.threadId.trim() : ''
  if (threadId.length === 0) throw new Error('需要 threadId(串 id,形如 m-1-9027;用 mailbox_list 取)')
  const index = current.threads.findIndex((thread) => thread.id === threadId)
  if (index < 0) {
    const choices = current.threads.map((thread) => thread.id + '「' + thread.subject + '」').join('、')
    throw new Error('没有这个串:' + threadId + (choices.length === 0 ? '(信箱是空的)' : '(现有:' + choices + ')'))
  }
  const before = current.threads[index]
  const role = MESSAGE_ROLES.includes(patch?.role) ? patch.role : 'user'
  if (before.status === 'closed' && role === 'model') {
    throw new Error('串「' + before.subject + '」(' + threadId + ')已经被用户标为已结,不能再往里回复')
  }
  if (before.messages.length >= MAX_MESSAGES) {
    throw new Error('这个串已经有 ' + MAX_MESSAGES + ' 条消息(上限);请用户结掉这一串另开一串')
  }
  const at = Number.isSafeInteger(patch?.at) && patch.at > 0 ? patch.at : Date.now()
  const text = requireMessageText(patch?.text)
  const images = requireImages(patch?.images, '图片')
  // 幂等:模型回复与上一条**逐字相同**、间隔在窗口内 ⇒ 同一次写入的重试,直接返回既有那条。
  // 只对 model 生效 —— 用户消息永远不吞(用户可能就是想连说两遍同样的话)。
  const last = before.messages[before.messages.length - 1]
  if (role === 'model' && last !== undefined && last.role === 'model' && last.text === text
    && Number.isSafeInteger(last.at) && Math.abs(at - last.at) <= DUPLICATE_REPLY_WINDOW_MS) {
    return { board: current, thread: before, message: last, reopened: false, duplicate: true }
  }
  // createTask 只认 user 消息:模型回复(mailbox_reply)不带、也不能带这个标记。
  const message = makeMessage(nextMessageId(before, at), role, text, at, images, role === 'user' && patch?.createTask === true)
  const reopened = before.status === 'closed'
  const after = {
    ...before,
    status: reopened ? 'open' : before.status,
    updatedAt: at,
    messages: [...before.messages, message],
  }
  const threads = current.threads.slice()
  threads[index] = after
  return { board: { threads }, thread: after, message, reopened }
}

/**
 * 折叠**相邻重复的模型回复**(纯函数;重试写重之后的脏数据修复,幂等)。
 *
 * 判据与 appendMessage 的幂等闸同一条:相邻、都是 model、正文逐字相同、间隔 ≤ withinMs。
 * 用在两处:①插件挂载时对活着的会话做一次一次性修复;②单测。
 *
 * @param {{threads: Array<object>}} board 任意信箱。
 * @param {{withinMs?: number}} [options] 窗口(缺省 DUPLICATE_REPLY_WINDOW_MS)。
 * @returns {{board: object, removed: number}} 清理后的板 + 删掉几条(0 = 原样返回)。
 */
export function pruneDuplicateReplies(board, options = {}) {
  const withinMs = Number.isSafeInteger(options?.withinMs) && options.withinMs > 0
    ? options.withinMs
    : DUPLICATE_REPLY_WINDOW_MS
  const current = normalizeBoard(board)
  let removed = 0
  const threads = current.threads.map((thread) => {
    const messages = Array.isArray(thread.messages) ? thread.messages : []
    const kept = []
    for (const message of messages) {
      const previous = kept[kept.length - 1]
      const duplicate = previous !== undefined && previous.role === 'model' && message.role === 'model'
        && previous.text === message.text
        && Number.isSafeInteger(previous.at) && Number.isSafeInteger(message.at)
        && Math.abs(message.at - previous.at) <= withinMs
      if (duplicate) {
        removed += 1
        continue
      }
      kept.push(message)
    }
    if (kept.length === messages.length) return thread
    const last = kept[kept.length - 1]
    return { ...thread, messages: kept, updatedAt: last !== undefined && Number.isSafeInteger(last.at) ? last.at : thread.updatedAt }
  })
  return { board: removed === 0 ? current : { threads }, removed }
}

/**
 * 改串的状态(只有页面能调:用户结掉 / 重新打开)。
 * @param {{threads: Array<object>}} board 当前信箱。
 * @param {{threadId: string, status: unknown, at?: number}} patch 目标状态。
 * @returns {{board: object, thread: object, changed: boolean, previous: string}} 新板 + 串 + 有没有真变。
 * @throws {Error} 串不存在或状态非法。
 */
export function setThreadStatus(board, patch) {
  const current = normalizeBoard(board)
  const threadId = typeof patch?.threadId === 'string' ? patch.threadId.trim() : ''
  const status = MAILBOX_STATUSES.includes(patch?.status) ? patch.status : ''
  if (threadId.length === 0) throw new Error('需要 threadId')
  if (status.length === 0) throw new Error('状态只能是 ' + MAILBOX_STATUSES.join(' / '))
  const index = current.threads.findIndex((thread) => thread.id === threadId)
  if (index < 0) throw new Error('没有这个串:' + threadId)
  const before = current.threads[index]
  if (before.status === status) return { board: current, thread: before, changed: false, previous: before.status }
  const after = { ...before, status }
  const threads = current.threads.slice()
  threads[index] = after
  return { board: { threads }, thread: after, changed: true, previous: before.status }
}

/**
 * 写一条串的短标题(独立模型调用的结果回写;**纯函数**,不碰宿主、不 commit)。
 *
 * 三种写入形态:
 *   · titleSource='generated' → 模型给的短标题,titleError 传空串表示"把上次的失败原因清掉";
 *   · titleSource='fallback'  → 生成失败,标题退回本地截取,titleError 记原因(页面上给角标 + tooltip);
 *   · titleSource='pending'   → 建串时的占位(一般由 createThread 直接写,这里留给测试/重试)。
 *
 * @param {{threads: Array<object>}} board 当前信箱。
 * @param {{threadId: string, title: unknown, titleSource?: string, titleError?: unknown}} patch 目标内容。
 * @returns {{board: object, thread: object|undefined, changed: boolean}} 新板 + 更新后的串 + 有没有真变;
 *   串不存在时 {thread: undefined, changed:false}(调用方据此不写回 —— 别为了标题把删掉的串复活)。
 * @throws {Error} threadId 缺失 / 标题不是非空字符串。
 */
export function setThreadTitle(board, patch) {
  const current = normalizeBoard(board)
  const threadId = typeof patch?.threadId === 'string' ? patch.threadId.trim() : ''
  if (threadId.length === 0) throw new Error('需要 threadId')
  const title = normalizeTitle(patch?.title)
  if (title === undefined) throw new Error('标题不能为空')
  const titleSource = normalizeTitleSource(patch?.titleSource) ?? 'generated'
  const titleError = normalizeTitleError(patch?.titleError)
  const index = current.threads.findIndex((thread) => thread.id === threadId)
  if (index < 0) return { board: current, thread: undefined, changed: false }
  const before = current.threads[index]
  const after = { ...before, title, titleSource }
  // 空串/非法原因 = 没有失败原因:把键删掉(重新生成成功后不该留着上一次的报错)
  if (titleError === undefined) delete after.titleError
  else after.titleError = titleError
  const sameTitle = before.title === after.title
  const sameSource = before.titleSource === after.titleSource
  const sameError = before.titleError === after.titleError
  if (sameTitle && sameSource && sameError) return { board: current, thread: before, changed: false }
  const threads = current.threads.slice()
  threads[index] = after
  return { board: { threads }, thread: after, changed: true }
}

// ── 视图(工具输出 / HTTP 响应 / 页面共用形状) ───────────────────────────

/**
 * 把**上一次进程**留下的 `titleSource:'pending'` 收成 `fallback`(幂等;没有 pending 的板原样返回)。
 *
 * 为什么需要:标题生成是**旁路**,进程在"已建串、标题还没回来"的那几秒里重启时,
 * 这条串会永远停在 pending —— 页面上那个「生成中」角标就再也不消失,看着像坏了。
 * 挂载时(宿主刚起来、不可能有在飞的生成)跑一遍就能判定:pending 一定是上次留下的。
 *
 * 收成 fallback 而不是删掉 titleSource:页面上要给「标题失败」角标 + tooltip(原因写 `stale-pending`),
 * 让用户知道"这次没生成出来",而不是静默变成普通标题。
 *
 * @param {{threads: Array<object>}} board 任意信箱。
 * @returns {{board: object, repaired: number}} 规范化的新板 + 修了几条(0 = 内容一个字节没变,调用方据此不 commit)。
 */
export function settleStaleTitles(board) {
  const current = normalizeBoard(board)
  let repaired = 0
  const threads = current.threads.map((thread) => {
    if (thread.titleSource !== 'pending') return thread
    const text = Array.isArray(thread.messages) && thread.messages.length > 0 && typeof thread.messages[0].text === 'string'
      ? thread.messages[0].text
      : ''
    const fallback = fallbackTitleOf(text)
    const next = { ...thread, titleSource: 'fallback', titleError: 'stale-pending' }
    if (fallback.length > 0) next.title = fallback
    repaired += 1
    return next
  })
  return { board: repaired === 0 ? current : { threads }, repaired }
}

/**
 * 一条消息的视图(图片只给引用与"怎么取",不发字节)。
 * @param {object} message 规范消息。
 * @param {number} index 消息在串里的下标(0 起)。
 * @returns {object} 视图。
 */
export function messageView(message, index) {
  const out = {
    index: Number.isSafeInteger(index) ? index : 0,
    id: String(message?.id ?? ''),
    role: String(message?.role ?? 'user'),
    roleLabel: ROLE_LABELS[message?.role] ?? ROLE_LABELS.user,
    at: Number.isSafeInteger(message?.at) ? message.at : 0,
    time: formatTime(message?.at),
    text: typeof message?.text === 'string' ? message.text : '',
    images: normalizeImages(message?.images),
  }
  // 2026-12-15:创建任务标记(只有 true 才带,老数据视图一个键都不多)。工具输出 schema 里也声明了这个可选字段。
  if (message?.createTask === true) out.createTask = true
  return out
}

/**
 * 一条串的视图(列表行与详情共用)。
 * @param {object} thread 规范串。
 * @param {{detailed?: boolean}} [options] detailed:true 时带全部消息。
 * @returns {object} 视图。
 */
export function threadView(thread, options = {}) {
  const messages = Array.isArray(thread?.messages) ? thread.messages : []
  const last = lastMessageOf(thread)
  const out = {
    id: String(thread?.id ?? ''),
    subject: String(thread?.subject ?? ''),
    // 短标题(2026-12-14):一律给字符串,缺省空串 —— 页面与工具都按"空串 = 没有"处理,
    // 这样老串(根本没有这几个键)与"生成失败"在同一条读路径上,不用分支。
    title: typeof thread?.title === 'string' ? thread.title : '',
    titleSource: typeof thread?.titleSource === 'string' ? thread.titleSource : '',
    titleError: typeof thread?.titleError === 'string' ? thread.titleError : '',
    status: String(thread?.status ?? 'open'),
    statusLabel: STATUS_LABELS[thread?.status] ?? STATUS_LABELS.open,
    createdAt: Number.isSafeInteger(thread?.createdAt) ? thread.createdAt : 0,
    updatedAt: Number.isSafeInteger(thread?.updatedAt) ? thread.updatedAt : 0,
    updatedTime: formatTime(thread?.updatedAt),
    messageCount: messages.length,
    unreplied: isUnreplied(thread),
    lastRole: String(last?.role ?? ''),
    lastSnippet: last === undefined ? '' : firstLineOf(last.text),
    imageCount: messages.reduce((sum, message) => sum + (Array.isArray(message.images) ? message.images.length : 0), 0),
  }
  // 2026-12-17:归档来源(可选;老串没有这个键,视图零变化)。输出 schema 必须声明它,否则会踩 2026-12-09 的 INVALID_TOOL_OUTPUT。
  const metadata = normalizeArchiveMetadata(thread?.metadata)
  if (metadata !== undefined) out.metadata = metadata
  // 第三十轮:指派代理名单只在非空时给(老串 / 未指派没有这个键,旧视图与输出逐字节不变)。
  const assignedAgents = normalizeAssignedAgents(thread?.assignedAgents)
  if (assignedAgents.length > 0) out.assignedAgents = assignedAgents
  if (options?.detailed === true) out.messages = messages.map((message, index) => messageView(message, index))
  return out
}

/**
 * 一条串的多行明细(工具回执用):主题 / 状态 / 条数 / 最后一句 / id。
 * @param {object} thread 规范串。
 * @returns {Array<string>} 行数组。
 */
export function describeThreadLines(thread) {
  const view = threadView(thread)
  const lines = [
    '- 「' + displayTitleOf(thread) + '」[' + view.id + '] ' + view.statusLabel
      + (view.unreplied ? ' · 待回复' : '') + ' · ' + view.messageCount + ' 条消息'
      + (view.updatedTime.length > 0 ? ' · 最后 ' + view.updatedTime : '')
      + (Array.isArray(view.assignedAgents) ? ' · 指派代理:' + view.assignedAgents.join('、') : ''),
  ]
  if (view.lastSnippet.length > 0) lines.push('    ' + view.lastRole + ':' + view.lastSnippet)
  return lines
}

/**
 * 一条串的全部消息(工具 mailbox_read 的明细;正文**整段**给,不截断)。
 * @param {object} thread 规范串。
 * @returns {Array<string>} 行数组。
 */
export function describeMessagesLines(thread) {
  const messages = Array.isArray(thread?.messages) ? thread.messages : []
  const lines = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]
    const label = ROLE_LABELS[message.role] ?? ROLE_LABELS.user
    const time = formatTime(message.at)
    lines.push('[' + (index + 1) + '/' + messages.length + '] ' + label + (time.length > 0 ? ' · ' + time : '') + ':')
    for (const line of message.text.split(/\r?\n/u)) lines.push('    ' + line)
    const images = normalizeImages(message.images)
    if (images.length > 0) {
      lines.push('    (图片 ' + images.length + ' 张:' + images.map((ref, i) => noticeImageLabel(ref, i)).join(';') + ')')
    }
  }
  return lines
}

// ── 转发给主会话的 notice 正文 ───────────────────────────────────────────

/**
 * 折一条改动里带的图片引用。
 * @param {object} change 一条用户改动(kind / threadId / subject / images / imagesSkipped)。
 * @returns {Array<object>} 规范引用(可能为空)。
 */
export function noticeImageRefs(change) {
  const raw = change !== null && typeof change === 'object' && Array.isArray(change.images) ? change.images : []
  return normalizeImages(raw)
}

/**
 * 一张图在 notice 文本里的标签(序号 + 名字 + 宽×高)。
 * @param {{name?: string, width?: number, height?: number}} ref 规范引用。
 * @param {number} index 从 0 开始的序号。
 * @returns {string} 形如 1) image.png 1920×1080。
 */
export function noticeImageLabel(ref, index) {
  const rawName = typeof ref?.name === 'string' ? ref.name.trim() : ''
  const name = rawName.length === 0
    ? ''
    : (rawName.length > MAX_NOTICE_IMAGE_NAME_CHARS ? rawName.slice(0, MAX_NOTICE_IMAGE_NAME_CHARS) + '…' : rawName) + ' '
  const width = Number.isSafeInteger(ref?.width) && ref.width > 0 ? ref.width : 0
  const height = Number.isSafeInteger(ref?.height) && ref.height > 0 ? ref.height : 0
  const size = width > 0 && height > 0 ? width + '×' + height : '尺寸未知'
  const order = Number.isSafeInteger(index) && index >= 0 ? index + 1 : 1
  return order + ') ' + name + size
}

/**
 * 把用户正文渲染成 notice 里的明细行(**完整转发**):只在超过 MAX_NOTICE_DETAIL_CHARS 时截,
 * 且明确写出剩余多少字符 + 从哪读全文 —— 静默截断不许再出现。
 * @param {unknown} text 用户正文。
 * @param {string} [threadId] 串 id(截断说明里用来指路)。
 * @returns {Array<string>} 行数组:正文行带 DETAIL_LINE_PREFIX。
 */
export function noticeDetailLines(text, threadId) {
  const body = typeof text === 'string' ? text : ''
  if (body.length === 0) return []
  const chars = Array.from(body)
  const clipped = chars.length > MAX_NOTICE_DETAIL_CHARS
  const kept = clipped ? chars.slice(0, MAX_NOTICE_DETAIL_CHARS).join('') : body
  const lines = kept.split(/\r?\n/u).map((line) => DETAIL_LINE_PREFIX + line)
  if (clipped) {
    lines.push('  …(正文共 ' + chars.length + ' 字符,这里只转发前 ' + MAX_NOTICE_DETAIL_CHARS + ' 字符,剩余 '
      + (chars.length - MAX_NOTICE_DETAIL_CHARS) + ' 字符没转发;完整正文用 mailbox_read'
      + (typeof threadId === 'string' && threadId.length > 0 ? '({"threadId":"' + threadId + '"})' : '') + ' 读)')
  }
  return lines
}

/**
 * 一条改动的"图片转发"明细行(说清带了哪几张;没转发出去的逐张写明)。
 * @param {object} change 一条用户改动。
 * @returns {Array<string>} 行数组(没有图也没有跳过时是空数组)。
 */
export function noticeImageLines(change) {
  const refs = noticeImageRefs(change)
  const skippedRaw = change !== null && typeof change === 'object' && Array.isArray(change.imagesSkipped) ? change.imagesSkipped : []
  const skipped = skippedRaw.filter((item) => typeof item === 'string' && item.trim().length > 0)
  const lines = []
  const threadId = typeof change?.threadId === 'string' && change.threadId.length > 0 ? change.threadId : ''
  if (refs.length > 0) {
    lines.push('- 这条消息附带 ' + refs.length + ' 张图(原图,按粘贴顺序:'
      + refs.map((ref, index) => noticeImageLabel(ref, index)).join(';') + ');'
      + '它们就是串' + (threadId.length > 0 ? '[' + threadId + ']' : '') + '这条消息上的那 ' + refs.length + ' 张,不用再问用户要。')
  }
  if (skipped.length > 0) {
    lines.push('- 另有 ' + skipped.length + ' 张图没能转发(不静默丢弃):' + skipped.join(';') + '。')
  }
  return lines
}

/**
 * 「创建任务」指令的正文(2026-12-15):用户点「创建任务」发送时,由 noticeText 追加在对应消息明细之后。
 *
 * 写作口径:①明确点名 taskboard_upsert;②标题概括正文、要点写 addSubtasks —— 任务**没有** description 字段,
 * 写了会被 additionalProperties:false 拒掉,所以不能照抄「把正文作为任务描述」这句话;③先查有没有同一件事,
 * 有就带 id 更新、别重复新建;④建不成不影响消息已送达,照常回复用户。⑤整段是给模型看的系统指令,
 * 不采用 DETAIL_LINE_PREFIX(不能混进用户原话)。
 *
 * @param {string} [threadId] 这条消息所在的串 id(拼进 mailbox_read 的指引)。
 * @returns {string} 单行指令文本。
 */
export function createTaskInstructionText(threadId) {
  const id = typeof threadId === 'string' && threadId.trim().length > 0 ? ' [' + threadId.trim() + ']' : ''
  return '[创建任务指令 · 系统附加,不是用户原话] 用户点了「创建任务」:请调用 taskboard_upsert 把上面这条消息建成任务板上的一个任务。'
    + 'title 用一句话概括这条消息;正文要点写进 addSubtasks(完整原文用 mailbox_read 读这条串' + id + ')。'
    + '先看任务板上有没有同一件事,有就带 id 更新、别重复新建;没建成也照常回复用户并说明。'
}

/**
 * notice 的折叠摘要(前端一行):「信箱:用户开了 1 个新串、带图 2 张」。
 * @param {Array<object>} changes 本次用户改动。
 * @returns {string} 摘要。
 */
export function noticeSummary(changes) {
  const list = Array.isArray(changes) ? changes : []
  const created = list.filter((change) => change?.kind === 'thread-created').length
  const added = list.filter((change) => change?.kind === 'message-added').length
  const closed = list.filter((change) => change?.kind === 'thread-closed').length
  const reopened = list.filter((change) => change?.kind === 'thread-reopened').length
  let imageCount = 0
  for (const change of list) imageCount += noticeImageRefs(change).length
  const taskWanted = list.filter((change) => change?.createTask === true).length
  const parts = []
  if (created > 0) parts.push('用户开了 ' + created + ' 个新串')
  if (added > 0) parts.push('用户追加了 ' + added + ' 条消息')
  if (closed > 0) parts.push('用户结了 ' + closed + ' 个串')
  if (reopened > 0) parts.push('用户重开了 ' + reopened + ' 个串')
  if (imageCount > 0) parts.push('带图 ' + imageCount + ' 张')
  if (taskWanted > 0) parts.push('要建任务 ' + taskWanted + ' 条')
  return '信箱:' + (parts.length === 0 ? '有更新' : parts.join('、'))
}

/**
 * 拼给模型看、也给人看的 notice 正文(用户输入 → 主会话的**完整转发**)。
 *
 * 结构:一句说明 → 每条改动(主题 + id + 原文行 + 图片行)→ 信箱现状 → 接下来怎么做。
 * 正文行由 noticeDetailLines 渲染(带 DETAIL_LINE_PREFIX),plugin.js 的 clipNotice 认这个前缀
 * 不把它计入行数额度 —— 所以长文不会被行数上限腰斩。
 *
 * @param {Array<object>} changes 本次用户改动。
 * @param {{threads: Array<object>}} board 变更后的整块信箱。
 * @returns {string} 多行文本;没有改动时返回空串。
 */
export function noticeText(changes, board) {
  const list = Array.isArray(changes) ? changes : []
  if (list.length === 0) return ''
  const lines = ['[信箱] 用户刚在「信箱」页里发了内容,以下是原文(完整转发,不当背景、不要重问):']
  for (const change of list) {
    if (change?.kind === 'thread-created') {
      const threadId = typeof change.threadId === 'string' ? change.threadId : ''
      const text = typeof change.text === 'string' ? change.text : ''
      lines.push('- 新串「' + change.subject + '」' + (threadId.length > 0 ? '[' + threadId + ']' : '')
        + ',用户第 1 条消息(共 ' + Array.from(text).length + ' 字符):')
      lines.push(...noticeDetailLines(text, threadId))
      lines.push(...noticeImageLines(change))
      if (change?.createTask === true) lines.push(createTaskInstructionText(threadId))
      continue
    }
    if (change?.kind === 'message-added') {
      const threadId = typeof change.threadId === 'string' ? change.threadId : ''
      const text = typeof change.text === 'string' ? change.text : ''
      const order = Number.isSafeInteger(change.messageIndex) && change.messageIndex > 0 ? change.messageIndex : 0
      lines.push('- 串「' + change.subject + '」' + (threadId.length > 0 ? '[' + threadId + ']' : '')
        + (order > 0 ? ' 追加了用户第 ' + order + ' 条消息' : ' 追加了一条用户消息')
        + '(共 ' + Array.from(text).length + ' 字符):')
      lines.push(...noticeDetailLines(text, threadId))
      lines.push(...noticeImageLines(change))
      if (change?.createTask === true) lines.push(createTaskInstructionText(threadId))
      continue
    }
    if (change?.kind === 'thread-closed') {
      lines.push('- 用户把串「' + change.subject + '」[' + change.threadId + '] 标为已结(不用再回这个串)')
      continue
    }
    if (change?.kind === 'thread-reopened') {
      lines.push('- 用户把串「' + change.subject + '」[' + change.threadId + '] 重新打开了(还在等回复)')
    }
  }
  lines.push(describeBoard(board) + '。')
  lines.push('回复用 mailbox_reply({"threadId":"串 id","text":"回复正文"}),要读全串用 mailbox_read({"threadId":"串 id"});'
    + '别在对话正文里自问自答,也别重问用户已经写过的内容。')
  return lines.join('\n')
}

// ── 未回复提醒 ──────────────────────────────────────────────────────────

/** 子代理 label 里信箱串关联的规范前缀(与 dsh-host-taskboard/lib/subagent-task-link.js 同一协议)。 */
const MAILBOX_LABEL_PREFIX = '[mailbox='
const TASK_LABEL_PREFIX = '[taskId='
const LABEL_TASK_ID_PATTERN = /^t-[A-Za-z0-9_-]+$/u
const LABEL_MAILBOX_ID_PATTERN = /^m-[A-Za-z0-9_-]+$/u

/**
 * 从子代理 label 解析关联的信箱串 id(宿主的提醒闸门靠它找到同串的在跑子代理)。
 * 规范形状: `[taskId=t-…] [mailbox=m-…] <description>` / `[mailbox=m-…] <description>`。
 * 只认 label 最开头;没标记、形状不对、或 task 标记存在但非法都返回 undefined。
 * @param {unknown} label subagent/catalog 行的 label。
 * @returns {string|undefined} 信箱串 id(如 m-1-7829),未关联时 undefined。
 */
export function mailboxThreadIdFromSubagentLabel(label) {
  if (typeof label !== 'string') return undefined
  let rest = label
  if (rest.startsWith(TASK_LABEL_PREFIX)) {
    const close = rest.indexOf(']')
    if (close < 0) return undefined
    const taskId = rest.slice(TASK_LABEL_PREFIX.length, close)
    if (LABEL_TASK_ID_PATTERN.test(taskId) !== true) return undefined
    rest = rest.slice(close + 1).replace(/^\s?/u, '')
  }
  if (!rest.startsWith(MAILBOX_LABEL_PREFIX)) return undefined
  const close = rest.indexOf(']')
  if (close < 0) return undefined
  const mailboxThreadId = rest.slice(MAILBOX_LABEL_PREFIX.length, close)
  return LABEL_MAILBOX_ID_PATTERN.test(mailboxThreadId) === true ? mailboxThreadId : undefined
}

/**
 * 未回复提醒的**当前快照**(纯函数):哪些串在等模型回复。
 * @param {{threads: Array<object>}} board 任意信箱。
 * @returns {{due: Array<object>}} due 每项:串 id / 主题 / 消息数 / 最后消息时间 / 摘要。
 */
export function reviewNow(board) {
  const due = []
  for (const thread of orderThreads(normalizeBoard(board).threads)) {
    if (isUnreplied(thread) !== true) continue
    const last = lastMessageOf(thread)
    due.push({
      threadId: thread.id,
      subject: thread.subject,
      title: typeof thread.title === 'string' ? thread.title : '',
      messages: thread.messages.length,
      lastAt: last !== undefined && Number.isSafeInteger(last.at) ? last.at : 0,
      excerpt: last === undefined ? '' : firstLineOf(last.text),
    })
  }
  return { due }
}

/**
 * 未回复提醒的正文(独立推给主会话;与"用户输入转发"那一路分开)。
 *
 * 写作原则(抄任务板收口提醒):①说清这是**停工提醒**、不是定时催办;②写清唯一的出口
 * (mailbox_reply)与怎么取全串;③逐条列串(最多 MAX_REMINDER_ENTRIES 条,其余报总数)。
 *
 * @param {Array<object>} due reviewNow 的 due。
 * @returns {string} 多行文本;due 为空时返回空串(调用方据此不推)。
 */
export function reminderText(due) {
  const list = Array.isArray(due) ? due : []
  if (list.length === 0) return ''
  const lines = ['[信箱 · 未回复提醒] 你这一轮已经结束,但信箱里还有 ' + list.length
    + ' 个串等你回复(用户最后一条消息之后你还没回)。',
  '这不是定时催办:只要这些串还没被你回复、也没被用户标为已结,主会话又停下来,这条提醒就会再推一条 —— '
    + '所以别干耗,现在就回。',
  '怎么收口:mailbox_reply({"threadId":"串 id","text":"回复正文"}) 把回复追加到指定串(回复只进信箱,不占对话正文);'
    + '要读全串用 mailbox_read({"threadId":"串 id"})。串只能由用户在页面上标为已结,你不能 —— 把话答清楚就是你的出口。',
  '等回复的串(从新到旧):']
  const shown = Math.min(list.length, MAX_REMINDER_ENTRIES)
  for (let index = 0; index < shown; index += 1) {
    const item = list[index]
    const time = formatTime(item?.lastAt)
    lines.push('- 「' + displayTitleOf(item) + '」[' + String(item?.threadId ?? '') + '] 用户'
      + (time.length > 0 ? ' ' + time : '') + ' 说:「' + String(item?.excerpt ?? '') + '」'
      + '(串里 ' + (Number.isSafeInteger(item?.messages) ? item.messages : 0) + ' 条消息)')
  }
  if (list.length > shown) lines.push('- …还有 ' + (list.length - shown) + ' 个串(mailbox_list 看全量)')
  return lines.join('\n')
}

/**
 * 信箱的内容签名(排障 / 单测用:判断"有没有变")。
 * @param {{threads: Array<object>}} board 任意信箱。
 * @returns {string} 稳定字符串。
 */
export function signature(board) {
  return normalizeBoard(board).threads.map((thread) => [
    thread.id,
    thread.status,
    thread.subject,
    // 短标题也算内容:生成标题回写是与建串**分开的**一次 commit,不含它签名就看不出"标题到了"
    typeof thread.title === 'string' ? thread.title : '',
    typeof thread.titleSource === 'string' ? thread.titleSource : '',
    typeof thread.titleError === 'string' ? thread.titleError : '',
    // 第三十轮:指派名单也算串的内容(排障签名能看出它变了)
    normalizeAssignedAgents(thread.assignedAgents).join('~'),
    thread.updatedAt,
    thread.messages.map((message) => [
      message.id,
      message.role,
      message.at,
      message.text,
      (Array.isArray(message.images) ? message.images : []).map((ref) => ref.attachmentId).join(','),
    ].join('=')).join('\u001f'),
  ].join('\u001d')).sort().join('\u001c')
}
