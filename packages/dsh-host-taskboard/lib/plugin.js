/**
 * dsh-host-taskboard 的宿主主体(除本包内的相对 import 外不引任何宿主包 —— 宿主依赖由 index.js 注入)。
 *
 * 四个零件,每个都抄本机/宿主已有的先例:
 *   1. **状态**:写进会话日志的 plugin record 'plugin:taskboard/board'(整份看板),
 *      再由 taskboard 会话投影折叠 —— 与 dsh-tool-todo 的 todos 同一手法:
 *      随会话走、随 fork 继承、跨重启重建、模型经工具可读。
 *   2. **写通道**:'/api/taskboard/write' 同源 Fetch 路由(ctx.inject(['connection']) 下
 *      connection.fetch.register),沿用宿主插件设置页接口的做法。浏览器「任务」页走这条。
 *   3. **回发**:agent/pre-step(prepend)在**用户动过看板之后**往本轮请求追加一条
 *      source.form = "notice" 的用户消息,前端渲染成折叠摘要 + 原文 —— 抄 dsh-action-cards。
 *      **第二十四轮(2026-12-08)**:用户在创建任务卡片里贴的图也随这条消息转发 ——
 *      content 里除了一段 text,还按粘贴顺序挂上 {type:'image', attachment:ImageAttachmentRef} 块
 *      (与用户在对话里直接贴图完全同构),所以模型真的"看得见"那张图。
 *      它只在**下一次请求**出现,不会唤醒空闲会话(宿主机制,不是本插件的取舍)。
 *   4. **收口提醒**(2026-11-25 起是**独立推送**,不再搭 pre-step;2026-12-15 起按条目粒度):
 *      条件 = 主会话已停止(agent.status === 'idle')**且** 存在到期的「等模型」doing 条目
 *      (状态不是 suspended/done、身上没有 open 待决策项、**名下没有仍在跑的子代理**)。
 *      按条目逐条判:条目 A 的子代理全停了而 B 的还在跑 ⇒ 只提醒 A;没有 taskId 的子代理不压任何条目。
 *      到期条目就用 agent.followup 推一条(正文只列本次到期的条目),唤醒会话起新一轮;本轮结束又变空闲时再判一次 ——
 *      只要到期条件还成立就一直推(**没有**次数上限、**没有**"看板没变/已提醒过就不推"的抑制),
 *      推到条目各自走完三条出口(挂待决策项 / 改挂起 / 标完成)为止。唯一抑制是"队列里已有一条未消费的提醒"。
 *      用户改动回执仍走原路(deliverNow / pre-step 兜底),两路分开。
 *
 * **第四轮起工具面只有两个**:写/改任务(含子任务与挂在子任务上的决策项)与读。
 * 待决策项的作答能力只在页面:模型没有 resolve 工具,upsert 也不接受 decision 的 status / conclusion;
 * /api 的每个 POST 还要过 checkPageRequest(页面标记头 + 同源校验),所以"模型/脚本直接调接口代答"被拒。
 * **第九轮**唯一例外:模型可用 decisions:[{id, dismiss:{reason}}] 把已作废/过时的未答项标为完成
 * (数据写 settledBy:'model' + conclusion:'已作废：<reason>',与用户作答区分;未答闸门语义不变)。
 * **第五轮**:决策项必须挂子任务(upsert 缺 subtaskId 直接报错,不再有任务级决策项);
 * 子任务置 done 时它身上不能有未答项(子任务闸门,见 board.js assertSubtaskCompletable)。
 * **第六轮**:挂起必须有理由(upsert 的 suspend:一条待决策项或一段不可行原因,见 board.js taskSuspendFor)。
 * **第七轮**:①收口提醒只等 waiter=model 的 doing 条目(全在等用户时一条不发,见 board.js reviewBoard);
 * ③子任务产物清单 artifacts(工具可写,视图带上,见 board.js requireArtifacts);④页面 op:'shelve'
 * (人侧挂起 doing 条目,理由必填 ≥4 字,见 board.js shelveByUser);⑤页头三档筛选是纯客户端派生。
 * **2026-11-21**:页面增加 op:'complete-task'(标完成,走完成闸门)与 op:'delete-task'(删除整条任务)。
 * **2026-11-30**:「标完成」改名「归档」,op 名与 done 状态都不变;人侧多一个 force:true 旁路(有 blocker 也置 done,
 * 前端先弹一次确认)。**模型侧没有 force**,工具路径仍走 assertCompletable。
 *
 * **第十五轮(方案 B,参数重排 + 字段拆分)**:工具面多出 addSubtasks / updateSubtasks / addDecisions /
 * dismissDecisions 四个语义化键,`id` 挪到参数表最后;旧键 subtasks / decisions **原样保留**(按 id 自动分派、
 * 三种 decisions 形态照收),用了旧键只在回执末尾提示一次。新键内部转译成同一套 subtasks / decisions 数组,
 * 交给 board.js 的 upsertTask 一次合并 —— 所以新旧写法共用同一批闸门与记录形状。详见 validateUpsert。
 *
 * **第二十五轮(2026-12-10,回执精简)**:更新回执只报本次实际变动(updatedReceipt;幂等重放走
 * unchangedReceipt),新建任务仍给完整结构(receipt);taskboard_list 的 taskId 多一档 verbose:false
 * (一行摘要 + 未决项 —— 49 条子任务的整条明细实测 79 行 / 10061 字)。
 *
 * **第二十八轮(2026-12-13,回执瘦身)**:`tasks` 从"整块板"收成"本次写入涉及的那一条"(receiptTasks) ——
 * 第二十五轮只瘦了 summary,实测 5 个任务 77 个子任务时回执 17135 B 里 16768 B(98%)是整块板。
 * 三档回执(created / updated / unchanged)同口径;要看整块板走 taskboard_list(默认只给活跃任务)。
 *
 * **第三十轮(2026-12-17,指派代理名单;用户拍板的方案3)**:工具面多出第三个工具 taskboard_assign_agents ——
 * 在任务条目上持久保存 assignedAgents(主会话在 list_agents 看到的小写代理名,支持 a/b 嵌套名),
 * 收口提醒判定(runningTaskIdsOf → reviewGate)把这些名单里当前 running 的代理也算作在跑,与旧 label
 * [taskId=…] 逻辑取并集(不改 label、不替换 send_message)。仅主会话可调;子代理会话被拒。
 *
 * 工具定义是**裸 JSON Schema** 而不是 defineTool({...}):defineTool 的参数 DSL 来自
 * @deepseek-ai/dsh-tools,而本包要在纯 node 下可单测(profile 里解析不到那个包)。工具注册表
 * 只要求 {name, description, parameters(JSON Schema), output:{schema, render}, execute},
 * 这正是 defineTool 最终产出的形状;代价是参数校验得自己做 —— 见 validateUpsert / validateAnswer。
 */

/**
 * **缓存键透传(第十四轮)**:宿主的 `?v=` 只给 index.js 破缓存(见 index.js 顶部注释),
 * 本文件再把它带到 board.js / projection.js —— 否则"改了 board.js、重组合后还是旧文案"。
 * 纯 node(单测/自检)直接 import 本文件时查询串为空,下层就是 `./board.js` 本身,
 * 与测试里的 `import '../lib/board.js'` 是同一个模块实例(不会出现两份常量或两个错误类)。
 */
const CACHE_QUERY = new URL(import.meta.url).search

/** board.js 的实际加载 URL(排障用)。 */
export const BOARD_MODULE_HREF = new URL('./board.js' + CACHE_QUERY, import.meta.url).href

/** projection.js 的实际加载 URL(排障用)。 */
export const PROJECTION_MODULE_HREF = new URL('./projection.js' + CACHE_QUERY, import.meta.url).href

const {
  AGENT_ASSIGN_MODES,
  DECISION_STATUSES,
  IMAGE_MEDIA_TYPES,
  MAX_ASSIGNED_AGENTS,
  MAX_ASSIGNED_AGENT_NAME_CHARS,
  MAX_ARTIFACTS,
  MAX_IMAGES,
  MAX_IMAGE_BYTES,
  MAX_TASK_IMAGE_BYTES_TOTAL,
  MAX_ARTIFACT_NOTE_BYTES,
  MAX_ARTIFACT_PATH_BYTES,
  MAX_DECISIONS,
  MAX_DECISION_DETAIL_BYTES,
  MAX_OPTIONS,
  MAX_SUBTASKS,
  MAX_TASKS,
  MAX_TASK_DETAIL_BYTES,
  RECORD_TYPE,
  TITLE_SOURCES,
  STATUS_LABELS,
  SUBTASK_STATUSES,
  SUSPEND_KINDS,
  TASK_STATUSES,
  TaskboardShelveError,
  TaskboardTaskActionError,
  appendUserLine,
  assignTaskAgents,
  assignedTaskIdsOf,
  completeTaskByUser,
  deleteTaskByUser,
  DEFAULT_LIST_LIMIT,
  DETAIL_LINE_PREFIX,
  LIST_SCOPES,
  MAX_LIST_LIMIT,
  describeBoard,
  describeListLines,
  describeTaskBriefLines,
  describeTaskChanges,
  describeTaskLines,
  taskMetricsText,
  selectListTasks,
  doingCountOf,
  emptyBoard,
  findTaskByLooseTitle,
  findTaskByTitle,
  activeTaskCountOf,
  normalizeBoard,
  normalizeAssignedAgents,
  noticeSummary,
  noticeText,
  // 第二十四轮:图片与文字一起转发 —— 这里只借它的"折引用"口径,文案由 noticeText 统一出
  noticeImageRefs,
  normalizeImageRef,
  normalizeImages,
  requireArtifacts,
  requireAssignedAgents,
  requireDecisionDetail,
  requireDismissReason,
  requireTaskDetail,
  fallbackTitleOf,
  sniffImageMediaType,
  requireImages,
  overflowOf,
  overflowText,
  resolveDecision,
  reviewBoard,
  reviewNow,
  reviewReminderText,
  runningAgentNamesOf,
  shelveByUser,
  summarize,
  suspendText,
  upsertTask,
  waiterCountsOf,
} = await import(BOARD_MODULE_HREF)

const { PROJECTION_KEY, createTaskboardProjection } = await import(PROJECTION_MODULE_HREF)

/** 子代理 label ↔ 任务板 taskId 的落盘协议(与协调者预设的 subagent 工具共用同一份)。 */
const { taskIdFromSubagentLabel } = await import(new URL('./subagent-task-link.js' + CACHE_QUERY, import.meta.url).href)

/**
 * 短标题生成的**落盘日志**(第十九轮)。走同一个缓存键透传,保证跟其余模块是同一次加载。
 * 它只做一件事:把"标题为什么失败"写进 <profile>/logs/taskboard-title.log ——
 * 宿主 logger 在本机不落盘,只发 logger 等于没有证据(详见 lib/title-log.js 顶部)。
 */
const { logTitleEvent, currentTitleLogPath } = await import(new URL('./title-log.js' + CACHE_QUERY, import.meta.url).href)

/**
 * 看板消息的**投递日志**(第二十轮,2026-12-01)。与 title-log 同款落盘写法,见 lib/inject-log.js 顶部。
 * 记录每一次「想塞一条看板消息」的结果:kind / delivered / through / reason / messageId。
 * 2026-12-01 的事故正是卡在这里:投递被抑制或静默丢弃时**没有任何痕迹**,
 * 会话日志只能看到"消息进来了"或"什么都没发生",看不到插件侧走的哪条路。
 */
const { logInject } = await import(new URL('./inject-log.js' + CACHE_QUERY, import.meta.url).href)

// 转出投影 key:自检脚本与单测都从入口这一侧核对它(客户端 lib/client.js 的常量必须与它一致)。
export { PROJECTION_KEY }

/** Cordis 插件名(插件页/日志里的标识)。 */
export const name = 'taskboard'

/**
 * 必须等到的服务由 ctx.inject([...]) 在 apply 内部按需索取 —— 导出为空数组,
 * 意味着任何宿主(含没有 connection / 非 web 的宿主)都能把本插件加载起来而不是整行失败。
 */
export const inject = []

/** 浏览器「任务」页打的接口(客户端 lib/client.js 里的 ROUTE 必须与它一致)。 */
export const ROUTE_PATH = '/api/taskboard/write'

/**
 * 图片附件通道(第八轮):POST 存图 / GET 取图。
 * 客户端 lib/client.js 的 UPLOAD_ROUTE / ATTACHMENT_ROUTE 必须与它一致。
 */
export const ATTACHMENT_PATH = '/api/taskboard/attachment'

/**
 * 贴图通道的 requestBody 模式:**只能 buffered**。
 *
 * 根因(2026-11-15 实测,见 dsh-client-connection 的 bridge):
 *   requestBodyMode({method,url}) 对**所有**命中路由的方法都返回同一个 route.requestBody;
 *   值为 streaming 时,它一律构造 new Request(url, {method, body: Readable.toWeb(req), duplex:'half'}),
 *   ⇒ GET/HEAD 触发 WHATWG 的 TypeError: Request with GET/HEAD method cannot have body;
 *   异常被 dsh-host-webserver 的兜底捕获成 writeHead(400); res.end()(空体、无 content-type)。
 *   表现:POST 能存,GET/HEAD 全 400 ⇒ 浏览器 <img> 永远拿不到图。
 *
 * 取舍:该版本的 Fetch 路由注册表里 requestBody 是**按路由**而不是按方法声明的
 * (registerFetchRoute 只存一个 requestBody),所以"GET 单独声明无 body"做不到(除非改官方包);
 * buffered 把请求体先读进内存,上限是连接的 maxRequestBodyBytes(默认 300MB),
 * 而我们自己只收 8MB —— 对单用户本地应用可以接受,顺带消掉 streaming 模式下
 * "请求体没读完就回响应 ⇒ connection: close" 的怪现象。
 */
export const ATTACHMENT_ROUTE_REQUEST_BODY = 'buffered'

/**
 * 注册期自检:带 GET/HEAD 的精确路由**不能**用 streaming 模式。
 * 为什么要有它:这类错误单测抓不到(测试直接调 route.fetch),只有真跑在连接层上才炸;
 * 与其等重启后 400,不如在装载时就把话说清楚。
 * @param {{path: string, methods: string[], requestBody: string}} route 待注册的路由。
 * @returns {void}
 * @throws {Error} 带 GET/HEAD 却声明 streaming。
 */
export function assertRouteBodyMode(route) {
  const methods = Array.isArray(route?.methods) ? route.methods : []
  const hasBodylessMethod = methods.includes('GET') || methods.includes('HEAD')
  if (hasBodylessMethod && route?.requestBody === 'streaming') {
    throw new Error('[taskboard] ' + String(route?.path) + ' 同时声明了 GET/HEAD 与 requestBody:streaming —— 连接层会给 GET/HEAD 也塞请求体,结果是一律 400;改成 buffered')
  }
}

/**
 * 贴图通道的**廉价闸**(不做 GC,也不做配额系统,只防一个页面把附件 store 灌满):
 *   · 每次上传记一笔,同一个桶 60 秒窗口内最多 {@link IMAGE_UPLOAD_LIMIT_PER_WINDOW} 次;
 *   · 单张 8MB、单任务总量 32MB(见 board.js 的 MAX_IMAGE_BYTES / MAX_TASK_IMAGE_BYTES_TOTAL)。
 * 桶 = 请求里带的 sessionId(浏览器每张图都会带);没带就落到 anonymous 桶,照样限流。
 */
export const IMAGE_UPLOAD_LIMIT_PER_WINDOW = 10
/** 限流窗口(毫秒)。 */
export const IMAGE_UPLOAD_WINDOW_MS = 60 * 1000

/**
 * **兜底全局桶**:不管请求里写什么 sessionId,60 秒内整个宿主最多这么多次上传。
 * 为什么要它:查询串里的 sessionId 是**不可信**输入 —— 改个 id 或干脆不带就能换桶,
 * 知道别人 id 还能反向打满对方的桶。本机单用户下真正的认证边界是连接层的签名 cookie,
 * 这里只做"别让一个页面把 store 灌满"的廉价闸:
 *   · 会话桶(10/min):只有通过格式白名单的 sessionId 才单独分桶,给正常多会话使用;
 *   · 全局桶(20/min):换个 id 继续刷也很快撞到这层。
 */
export const IMAGE_UPLOAD_GLOBAL_LIMIT_PER_WINDOW = 20

/** 分桶用的 sessionId 白名单:session-<uuid> / uuid / 下划线短横线都过;带引号空格、超长、路径符号一律判无效 → 落全局桶。 */
export const IMAGE_SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,96}$/

/** 全局兜底桶的名字(不与任何会话桶冲突)。 */
const GLOBAL_BUCKET = 'global'

/**
 * 页面写通道支持的 op(单测/自检/报错文案共用)。
 * 第七轮加 'shelve'(人侧只能往下挂起,理由必填);2026-11-21 加 'complete-task'(走完成闸门)
 * 与 'delete-task'(整条移除);仍没有改回 doing / 任意选状态的 op。
 */
export const ROUTE_OPS = ['create-task', 'answer-decision', 'append-subtask', 'shelve', 'complete-task', 'delete-task']

/** 模型侧两个工具:写/改 + 读。 */
export const TOOL_UPSERT = 'taskboard_upsert'
export const TOOL_LIST = 'taskboard_list'
/** 第三十轮:给任务条目持久保存「指派代理」名单(仅主会话;收口提醒按 running 判定用)。 */
export const TOOL_ASSIGN = 'taskboard_assign_agents'

/** 第四轮删掉的能力(工具面里不再有):名单只用于单测与自检断言"它确实不在"。 */
export const RETIRED_TOOL_NAMES = ['taskboard_resolve']

/** 三个工具的名单(单测/自检用)。 */
export const TOOL_NAMES = [TOOL_UPSERT, TOOL_LIST, TOOL_ASSIGN]

/** 看板写入的 notice 的 source.kind(客户端据此认出来源)。 */
export const NOTICE_KIND = 'taskboard'

/**
 * 收口提醒**独立推送**时的 source.kind(2026-11-25)。
 *
 * 与用户改动那一路(NOTICE_KIND + form:'notice')分开:这条消息是插件在"主会话停下 + 至少有一条
 * 名下没有在跑子代理的等模型条目"时用 agent.followup 主动推的,不是用户动作的回执,前端折叠行也该能分辨。
 * source 里还带 form:'notice' + 一个稳定的 marker 字段,host 用它判断"队列里是不是已经有一条未消费的提醒"。
 */
export const PUSH_KIND = 'taskboard-review'

/**
 * **延后队列的上限**(第二十轮,2026-12-01)。
 *
 * 到期条目名下都还有子代理在跑(整批 `subagent-running`)时不再丢弃,而是进这个内存队列等下一次能推的时机。
 * 上限存在的理由:pile up 没有意义 —— 队列里堆 20 条"看板还没收口"不会让模型更听话,只会
 * 在子代理结束后一口气灌进去一片噪音。到上限就丢**最旧的一条**并记 `queue-dropped` 日志。
 */
export const REVIEW_QUEUE_LIMIT = 8

/**
 * 同一条提醒在队列里的去重键存活期(毫秒)。
 *
 * 与 hasQueuedReminder(查宿主 inbox)配合:inbox 那条防"同一时刻两条都满足条件",
 * 这一个防"同一条提醒被反复排进队列"。超过这个时长再看板还没动,允许重排一次。
 */
export const REVIEW_QUEUE_DEDUPE_MS = 15 * 60 * 1000

/** 页面请求标记头:只有本页的 fetch 会带(BROWSER 跨站页面带不上自定义头,预检也不会被放行)。 */
export const PAGE_CLIENT_HEADER = 'x-taskboard-client'

/** 标记头的值(客户端 lib/client.js 的 PAGE_MARKER 必须与它一致)。 */
export const PAGE_CLIENT_MARKER = 'page'

/**
 * 单次 notice 里最多列几行(超出的只报数,避免把一整块板塞进上下文)。
 * 第六轮从 16 提到 24:收口提醒每轮都发,要装得下"每个 doing 条目 + 它身上的未答项 + 三条出口"。
 */
const NOTICE_MAX_LINES = 24

/**
 * 一条 notice 消息里最多带几张图(第二十四轮,2026-12-08)。
 *
 * 单条任务上限 MAX_IMAGES = 6;这里给两倍余量,只兜"投递连续失败、几条改动攒在 pending 里
 * 一起发"的极端情况 —— 再多就把消息撑得又大又慢,而用户真正要的那几张一定在前面。
 * 被截掉的不静默丢:正文里明说还有几张没随本条转发。
 */
const MAX_NOTICE_IMAGES = 12

/**
 * 客户端可读的任务视图 schema(id / 标题 / 状态 / 子任务 / 待决策项 / 贴图引用,不含时间戳与来源)。
 *
 * ⚠ 宿主对工具返回值做**严格**校验(additionalProperties:false):`taskView()` 里新增任何键,
 * 这里必须同时加进 properties 与 required,否则 taskboard_upsert / taskboard_list 会整体报
 * "is not a declared property" 而不可用(2026-11-15 的 P0 回归就是这么来的)。
 */
/** 工具参数里的挂起理由(第六轮):二选一,形状在 validateSuspend 里验,语义在 board.js 里验。 */
const SUSPEND_PARAM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', enum: SUSPEND_KINDS, description: 'decision = 等用户拍板的那条待决策项;infeasible = 做不下去的原因。' },
    decisionId: { type: 'string', description: 'kind = decision 时必填:本任务里还没答的那条待决策项的 id。' },
    reason: { type: 'string', description: 'kind = infeasible 时必填:为什么做不下去,例「依赖的上游功能未发布」。' },
  },
  required: ['kind'],
}

/**
 * 子任务的产物清单(参数侧,第十五轮抽出共用一份:addSubtasks / updateSubtasks / 旧 subtasks)。
 * 口径不变(第七轮):给了就整体替换,[] = 清空,不传 = 不动;path ≤ MAX_ARTIFACT_PATH_BYTES,note ≤ MAX_ARTIFACT_NOTE_BYTES。
 */
const ARTIFACTS_PARAM_SCHEMA = {
  type: 'array',
  items: {
    type: 'object',
    additionalProperties: false,
    properties: {
      path: { type: 'string', description: '文件路径(绝对路径或仓库内相对路径),≤' + MAX_ARTIFACT_PATH_BYTES + ' 字节。' },
      note: { type: 'string', description: '一句说明(可省),≤' + MAX_ARTIFACT_NOTE_BYTES + ' 字节。' },
    },
    required: ['path'],
  },
  description: '产物清单(写完的文件):给了就整体替换这条子任务的清单,[] = 清空,不传 = 不动;最多 ' + MAX_ARTIFACTS + ' 条。',
}

/** 待决策项的选项(参数侧,第十五轮抽出共用一份:addDecisions 与旧 decisions)。字符串按 label=value 处理。 */
const OPTIONS_PARAM_SCHEMA = {
  type: 'array',
  items: {
    anyOf: [
      { type: 'string' },
      {
        type: 'object',
        additionalProperties: false,
        properties: {
          label: { type: 'string', description: '按钮文字。' },
          value: { type: 'string', description: '机器可读值;省略时等于 label。' },
        },
        required: ['label'],
      },
    ],
  },
  description: '选项最多 ' + MAX_OPTIONS + ' 个;页面渲染成按钮,点一下即视为回答。',
}

const SUSPEND_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: { type: 'string', description: 'decision = 等一条待决策项;infeasible = 不可行原因;空串 = 不在挂起。' },
    reason: { type: 'string', description: 'kind = infeasible 时的原因;其它情况空串。' },
    decisionId: { type: 'string', description: 'kind = decision 时指向的那条待决策项;其它情况空串。' },
    at: { type: 'number', description: '写下理由的时间戳。' },
  },
  required: ['kind', 'reason', 'decisionId', 'at'],
}

const ARTIFACT_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    path: { type: 'string', description: '文件路径(绝对路径或仓库内相对路径;只当文本显示,不做 diff)。' },
    note: { type: 'string', description: '一句说明(可为空串)。' },
  },
  required: ['path', 'note'],
}

const IMAGE_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    attachmentId: { type: 'string', description: '内容寻址 id(sha256:<64 位十六进制>);取图路由用它。' },
    mediaType: { type: 'string', description: 'image/png / image/jpeg / image/webp / image/gif。' },
    bytes: { type: 'number', description: '规范化后对象的字节数(取图时宿主会拿它核对)。' },
    width: { type: 'number', description: '规范化后的宽(像素)。' },
    height: { type: 'number', description: '规范化后的高(像素)。' },
    name: { type: 'string', description: '显示名(可空串)。' },
  },
  required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height', 'name'],
}

const SUBTASK_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    status: { type: 'string' },
    line: { type: 'string' },
    suspend: SUSPEND_VIEW_SCHEMA,
    artifacts: { type: 'array', items: ARTIFACT_VIEW_SCHEMA },
  },
  required: ['id', 'status', 'line', 'suspend', 'artifacts'],
}

const DECISION_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    subtaskId: { type: 'string' },
    text: { type: 'string' },
    status: { type: 'string' },
    conclusion: { type: 'string' },
    settledBy: { type: 'string', description: '谁定的:user = 用户作答;model = 模型判定作废;空串 = 旧记录(来源未知)。' },
    detail: { type: 'string', description: '背景说明:为什么要用户拍板、背景是什么(可空串;旧记录没有这个字段时为空串)。' },
    options: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          label: { type: 'string' },
          value: { type: 'string' },
        },
        required: ['label', 'value'],
      },
    },
  },
  required: ['id', 'subtaskId', 'text', 'status', 'conclusion', 'settledBy', 'options', 'detail'],
}

const TASK_VIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    id: { type: 'string' },
    title: { type: 'string' },
    status: { type: 'string' },
    updatedAt: { type: 'number' },
    subtasks: { type: 'array', items: SUBTASK_VIEW_SCHEMA },
    decisions: { type: 'array', items: DECISION_VIEW_SCHEMA },
    suspend: SUSPEND_VIEW_SCHEMA,
    // 第八轮:贴图引用。taskView() 总是给数组(没图给 []),所以这里也必须是 required ——
    // 少声明会被宿主的 additionalProperties:false 直接拒掉(taskboard_upsert / taskboard_list 全废)。
    images: { type: 'array', items: IMAGE_VIEW_SCHEMA },
    // 第三十轮:指派代理名单。只在非空时出现(老任务/未指派没有这个键,旧输出逐字节不变)。
    assignedAgents: { type: 'array', items: { type: 'string' }, description: '登记在这条任务上的指派代理名(list_agents 里的名字);缺省 = 没有指派。' },
    // 第十八轮:用户输入的全文(没有正文时为空串)。
    detail: { type: 'string', description: '用户写的任务全文(新建任务时输入框里的原文);模型建的任务为空串。' },
    // 第十八轮:标题来源 —— provided(调用方直接给)/ generated(模型生成)/ fallback(本地截取)/ pending(生成中)。
    titleSource: { type: 'string', enum: TITLE_SOURCES, description: '标题来源:pending = 还在生成;generated = 模型生成;fallback = 生成失败后从原文截取;provided = 直接给。' },
    // 第十九轮:标题失败原因(诊断字段,fallback 时才有;成功/未失败时为空串)。
    titleError: { type: 'string', description: '标题生成失败的真实原因(max-tokens / empty-output / error:… 等);成功或未生成时为空串。' },
  },
  required: ['id', 'title', 'status', 'updatedAt', 'subtasks', 'decisions', 'suspend', 'images', 'detail', 'titleSource', 'titleError'],
}

/** 工具输出 JSON Schema(object 根 + 显式 additionalProperties)。 */
const TOOL_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string', description: '给模型读的人话结果(含当前看板摘要与本次任务明细)。' },
    action: { type: 'string', description: 'created = 新建;updated = 更新了已有任务;unchanged = 内容没变、没有写入。' },
    taskId: { type: 'string', description: '这次写入的任务 id。' },
    tasks: {
      type: 'array',
      items: TASK_VIEW_SCHEMA,
      description: '本次写入涉及的那一条任务(0 或 1 个元素);要看整块板用 taskboard_list。',
    },
  },
  required: ['summary'],
}

/**
 * taskboard_assign_agents 的输出 schema(第三十轮):回执文本 + 更新后的名单,taskId 指回那条任务。
 * 单独定义而不复用 TOOL_OUTPUT_SCHEMA:本工具不写任务状态/子任务,只返回名单,免得调用方误以为改了任务内容。
 */
const ASSIGN_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string', description: '给模型读的人话结果:改了哪条任务、现在的指派名单、下一次何时解绑。' },
    action: { type: 'string', description: 'updated = 名单有变化并已写入任务记录;unchanged = 名单本来就是这样,没有写入。' },
    taskId: { type: 'string', description: '本次指派名单所属的任务 id。' },
    assignedAgents: { type: 'array', items: { type: 'string' }, description: '更新后的完整指派名单(空数组 = 未指派,该任务不再因指派名单被压住提醒)。' },
  },
  required: ['summary', 'action', 'taskId', 'assignedAgents'],
}

/**
 * 一份可复用的待决策项视图(含页面按钮要用的选项与所属子任务)。
 *
 * 第十三轮:detail(背景说明)总是给字符串 —— 旧记录没有这个键时给空串,页面因此不用判断键在不在;
 * 页面写通道(answer-decision)与工具回执共用这一份视图。
 *
 * @param {object} item 规范待决策项。
 * @returns {{id: string, subtaskId: string, text: string, status: string, conclusion: string, settledBy: string, options: Array<object>, detail: string}} 视图。
 */
export function decisionView(item) {
  return {
    id: item.id,
    subtaskId: item.subtaskId,
    text: item.text,
    status: item.status,
    conclusion: item.conclusion,
    settledBy: typeof item.settledBy === 'string' ? item.settledBy : '',
    options: item.options.map((option) => ({ label: option.label, value: option.value })),
    detail: typeof item.detail === 'string' ? item.detail : '',
  }
}

/**
 * 一份挂起理由的视图(没有理由时给全空串对象,页面据此判断"不在挂起")。
 * @param {object|undefined} suspend 规范理由。
 * @returns {{kind: string, reason: string, decisionId: string, at: number}} 视图。
 */
export function suspendView(suspend) {
  if (suspend === null || suspend === undefined || typeof suspend !== 'object') {
    return { kind: '', reason: '', decisionId: '', at: 0 }
  }
  return {
    kind: typeof suspend.kind === 'string' ? suspend.kind : '',
    reason: typeof suspend.reason === 'string' ? suspend.reason : '',
    decisionId: typeof suspend.decisionId === 'string' ? suspend.decisionId : '',
    at: Number.isSafeInteger(suspend.at) && suspend.at >= 0 ? suspend.at : 0,
  }
}

/**
 * 一份产物的视图(第七轮):只留 path + note。
 * @param {object} artifact 规范产物。
 * @returns {{path: string, note: string}} 视图。
 */
export function artifactView(artifact) {
  return {
    path: typeof artifact?.path === 'string' ? artifact.path : '',
    note: typeof artifact?.note === 'string' ? artifact.note : '',
  }
}

/** 一份可复用的「任务」视图(去掉内部时间戳以外的宿主字段)。 */
export function taskView(task) {
  const view = {
    id: task.id,
    title: task.title,
    // 第十八轮:用户输入的全文(标题是模型生成的短标题,正文才是原文)。
    // 空串 / 缺省一律给 ''(客户端按这个判断要不要显示「原文」折叠块)。
    detail: typeof task.detail === 'string' ? task.detail : '',
    // 第十八轮:标题来源。**总是给**(缺省 = provided):视图键必须与 TASK_VIEW_SCHEMA 一一对应,
    // 有条件出现的键会让宿主的 additionalProperties:false 时有时无地报错。
    titleSource: typeof task.titleSource === 'string' ? task.titleSource : 'provided',
    // 第十九轮:标题失败原因。**总是给**(缺省 = 空串),理由同上:视图键必须与 schema 一一对应。
    titleError: typeof task.titleError === 'string' ? task.titleError : '',
    status: task.status,
    updatedAt: task.updatedAt,
    subtasks: task.subtasks.map((item) => ({
      id: item.id,
      status: item.status,
      line: item.line,
      suspend: suspendView(item.suspend),
      artifacts: (Array.isArray(item.artifacts) ? item.artifacts : []).map(artifactView),
    })),
    decisions: task.decisions.map(decisionView),
    suspend: suspendView(task.suspend),
    // 第八轮:贴图只传引用(每张 ≈120 字节),字节由 /api/taskboard/attachment 单独取。
    images: (Array.isArray(task.images) ? task.images : []).map(imageView),
  }
  // 第三十轮:指派名单只在非空时给(缺省不出现,旧任务的视图与输出 schema 一个字节不变)。
  const assignedAgents = normalizeAssignedAgents(task.assignedAgents)
  if (assignedAgents.length > 0) view.assignedAgents = assignedAgents
  return view
}

/**
 * 一份图片引用的视图(第八轮):只留取图 + 展示要用的字段。
 * @param {object} image 规范引用。
 * @returns {{attachmentId: string, mediaType: string, bytes: number, width: number, height: number, name: string}} 视图。
 */
export function imageView(image) {
  return {
    attachmentId: typeof image?.attachmentId === 'string' ? image.attachmentId : '',
    mediaType: typeof image?.mediaType === 'string' ? image.mediaType : '',
    bytes: Number.isSafeInteger(image?.bytes) ? image.bytes : 0,
    width: Number.isSafeInteger(image?.width) ? image.width : 0,
    height: Number.isSafeInteger(image?.height) ? image.height : 0,
    name: typeof image?.name === 'string' ? image.name : '',
  }
}

/**
 * 把板折成客户端视图。
 * @param {{tasks: Array<object>}} board 规范板。
 * @returns {{tasks: Array<object>}} 只含展示字段的视图。
 */
export function boardView(board) {
  return { tasks: normalizeBoard(board).tasks.map(taskView) }
}

/**
 * 页面「新建任务」命中已有任务时,算出这次到底补了什么(给 notice 与页面回执用)。
 * @param {object|undefined} previous 变更前的任务。
 * @param {object} next 变更后的任务。
 * @returns {string[]} 中文片段,如 ['子任务 +1', '待决策项 +1']。
 */
function describeTaskDelta(previous, next) {
  if (previous === undefined || previous === null) return []
  const fields = []
  if (previous.status !== next.status) {
    const reason = next.status === 'suspended' && next.suspend !== undefined ? '(' + suspendText(next.suspend, next) + ')' : ''
    fields.push('状态→' + STATUS_LABELS[next.status] + reason)
  }
  if (next.subtasks.length > previous.subtasks.length) fields.push('子任务 +' + (next.subtasks.length - previous.subtasks.length))
  if (next.decisions.length > previous.decisions.length) fields.push('待决策项 +' + (next.decisions.length - previous.decisions.length))
  if (previous.title !== next.title) fields.push('标题')
  return fields
}

/**
 * 校验"挂起理由"的形状(工具边界;语义由 board.js 的 taskSuspendFor / subtaskSuspendFor 判)。
 * @param {unknown} raw 候选理由。
 * @param {string} label 报错时点名的字段。
 * @returns {object} 原样返回(交给 board.js 再规范化一次)。
 * @throws {Error} 不是对象、kind 不在枚举里、decision 类缺 decisionId 或 infeasible 类缺 reason。
 */
export function validateSuspend(raw, label) {
  const name = typeof label === 'string' && label.length > 0 ? label : 'suspend'
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(name + ' 必须是对象:{kind:"decision", decisionId} 或 {kind:"infeasible", reason}')
  }
  if (!SUSPEND_KINDS.includes(raw.kind)) {
    throw new Error(name + ' 的 kind 必须是 ' + SUSPEND_KINDS.join(' / ') + '(收到 ' + JSON.stringify(raw.kind) + ')')
  }
  if (raw.decisionId !== undefined && typeof raw.decisionId !== 'string') throw new Error(name + ' 的 decisionId 必须是字符串')
  if (raw.reason !== undefined && typeof raw.reason !== 'string') throw new Error(name + ' 的 reason 必须是字符串')
  const decisionId = typeof raw.decisionId === 'string' ? raw.decisionId.trim() : ''
  const reason = typeof raw.reason === 'string' ? raw.reason.trim() : ''
  if (raw.kind === 'decision' && decisionId.length === 0) {
    throw new Error(name + ' 是 decision 类,必须给 decisionId(指向本任务里还没答的那条待决策项)')
  }
  if (raw.kind === 'infeasible' && reason.length === 0) {
    throw new Error(name + ' 是 infeasible 类,必须给非空 reason(为什么做不下去,例:「依赖的上游功能未发布」)')
  }
  return raw
}

/**
 * 旧写法的参数名(第十五轮):调用方用了它们,回执末尾就追加一句弃用提示(每会话只加一次)。
 * 旧写法**全部继续可用** —— 这里只用来决定要不要提一句,不参与任何校验分支。
 */
export const LEGACY_UPSERT_KEYS = ['subtasks', 'decisions']

/** 弃用提示正文(工具回执末尾追加一行;见 createTaskboard 里的每会话去重)。 */
export const LEGACY_HINT_TEXT = '(旧写法仍可用,不必急着改;新写法:addSubtasks / updateSubtasks / addDecisions / dismissDecisions)'

/**
 * 校验一份子任务数组(addSubtasks / updateSubtasks / 旧 subtasks 三个入口共用一份规则)。
 *
 * 三种模式的区别就是"这一项是新建还是改已有":
 *   · add    —— 只新建:每项必须带 line,带 id 直接拒(让调用方去 updateSubtasks);
 *   · update —— 只改已有:每项必须带 id,不带 line 也行(常用写法 {id, status});
 *   · legacy —— 旧 subtasks:按有没有 id 自动判断(老行为,一个字节都没改)。
 * 对象的其它键(status / suspend / artifacts / ref)三种模式同一套校验。
 *
 * @param {unknown} raw 模型给的数组。
 * @param {string} field 报错时点名的键名。
 * @param {'add'|'update'|'legacy'} mode 见上。
 * @returns {Array<string|object>} 原样返回(交给 board.js 的 mergeSubtasks 再规范化一次)。
 * @throws {Error} 不是数组、条目类型不对、缺 line / 缺 id、状态不是三档、挂起理由形状不对、产物不合法。
 */
export function validateSubtaskList(raw, field, mode) {
  const name = 'taskboard_upsert 的 ' + field
  if (!Array.isArray(raw)) throw new Error(name + ' 必须是数组(元素为字符串或 {id, line, status, suspend?, artifacts?, ref?})')
  for (const entry of raw) {
    if (typeof entry === 'string') {
      if (mode === 'update') throw new Error(name + ' 只改已有子任务,每项必须带 id(新建请用 addSubtasks)')
      if (entry.trim().length === 0) throw new Error(name + ' 里的字符串不能是空白')
      continue
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(name + ' 元素必须是字符串或 {id, line, status, suspend?, artifacts?, ref?} 对象')
    }
    const entryId = typeof entry.id === 'string' ? entry.id.trim() : ''
    const entryLine = typeof entry.line === 'string' ? entry.line.trim() : ''
    if (mode === 'add' && entryId.length > 0) {
      throw new Error(name + ' 只新建:这一项带了 id(' + entryId + '),要改已有子任务请用 updateSubtasks')
    }
    if (mode === 'update' && entryId.length === 0) {
      throw new Error(name + ' 只改已有子任务:每一项都必须带 id(要新建请用 addSubtasks;两者可以同时出现在一次调用里)')
    }
    if (mode !== 'update' && entryId.length === 0 && entryLine.length === 0) {
      throw new Error(name + ' 新建的每一项必须带 line(一句话说清这条子任务是什么)')
    }
    if (entry.status !== undefined && !SUBTASK_STATUSES.includes(entry.status)) {
      throw new Error('子任务状态必须是 ' + SUBTASK_STATUSES.join(' / '))
    }
    if (entry.line !== undefined && typeof entry.line !== 'string') throw new Error('子任务的 line 必须是字符串')
    if (entry.ref !== undefined && (typeof entry.ref !== 'string' || entry.ref.trim().length === 0)) {
      throw new Error('子任务的 ref 必须是非空字符串(本次调用内的临时引用名,给 addDecisions 的 subtaskRef 指回用)')
    }
    if (entry.suspend !== undefined) {
      validateSuspend(entry.suspend, '子任务的 suspend')
      if (entry.status !== undefined && entry.status !== 'suspended') {
        throw new Error('子任务的 suspend 只在把 status 改成 suspended(挂起)时用:这条现在是 ' + entry.status)
      }
    }
    // 第七轮:产物清单(整份替换;[] = 清空)
    if (entry.artifacts !== undefined) requireArtifacts(entry.artifacts, '子任务的 artifacts')
  }
  return raw
}

/**
 * 校验并转译 addDecisions(第十五轮的"新建待决策项"入口)。
 *
 * 新字段 → 旧记录的映射:title → text(要用户拍板的那一句),description → detail(为什么/背景)。
 * 挂哪条子任务二选一:subtaskId(已有子任务的 id)或 subtaskRef(同一次调用里 addSubtasks 给的 ref)。
 * 两个都给 / 都不给都报错 —— 猜归属比报错危险。
 *
 * @param {unknown} raw 模型给的数组。
 * @returns {Array<object>} 规范成 `{text, detail?, subtaskId?|subtaskRef?, options?}` 的条目。
 * @throws {Error} 不是数组、缺 title、挂载目标缺失或重复、带 status / conclusion / id / dismiss。
 */
export function validateAddDecisions(raw) {
  const name = 'taskboard_upsert 的 addDecisions'
  if (!Array.isArray(raw)) throw new Error(name + ' 必须是数组(元素为 {title, description?, subtaskId | subtaskRef, options?})')
  return raw.map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(name + ' 元素必须是 {title, description?, subtaskId | subtaskRef, options?} 对象')
    }
    if (entry.status !== undefined || entry.conclusion !== undefined) {
      throw new Error('待决策项只能由用户在页面上作答(模型要标作废请用 dismissDecisions):addDecisions 不要带 status / conclusion')
    }
    if (entry.id !== undefined) {
      throw new Error(name + ' 只用来新建:要改已有项用旧写法 decisions:[{id, text, options}](仍支持),要标作废用 dismissDecisions')
    }
    if (entry.dismiss !== undefined) throw new Error('标作废请用 dismissDecisions:[{id, reason}],不要写在 addDecisions 里')
    // title / description 是新名字;text / detail 是同一份数据的旧名字(text 直接可用,便于新旧混写)
    const title = typeof (entry.title ?? entry.text) === 'string' ? String(entry.title ?? entry.text).trim() : ''
    if (title.length === 0) throw new Error(name + ' 的每一项必须给 title(要用户拍板的那一句话)')
    const rawDescription = entry.description ?? entry.detail
    if (rawDescription !== undefined && typeof rawDescription !== 'string') {
      throw new Error(name + ' 的 description 必须是字符串(为什么需要用户拍板 + 背景;可省略)')
    }
    const description = rawDescription === undefined ? undefined : requireDecisionDetail(rawDescription)
    if (entry.subtaskIndex !== undefined) {
      throw new Error('待决策项用 subtaskId 或 subtaskRef 指明挂在哪个子任务上(subtaskIndex 只给页面表单用)')
    }
    if (entry.subtaskId !== undefined && typeof entry.subtaskId !== 'string') throw new Error('待决策项的 subtaskId 必须是字符串')
    if (entry.subtaskRef !== undefined && typeof entry.subtaskRef !== 'string') throw new Error('待决策项的 subtaskRef 必须是字符串')
    const subtaskId = typeof entry.subtaskId === 'string' ? entry.subtaskId.trim() : ''
    const subtaskRef = typeof entry.subtaskRef === 'string' ? entry.subtaskRef.trim() : ''
    if (subtaskId.length > 0 && subtaskRef.length > 0) {
      throw new Error(name + ' 的 subtaskId 与 subtaskRef 二选一:已有子任务用 id,同一次调用里新建的用 ref')
    }
    if (subtaskId.length === 0 && subtaskRef.length === 0) {
      throw new Error('待决策项必须挂在子任务上:addDecisions 每一项要给 subtaskId(已有子任务)或 subtaskRef(同一次调用里新建的子任务 ref)')
    }
    if (entry.options !== undefined && !Array.isArray(entry.options)) throw new Error('待决策项的 options 必须是数组')
    const normalized = { text: title }
    if (description !== undefined) normalized.detail = description
    if (subtaskId.length > 0) normalized.subtaskId = subtaskId
    else normalized.subtaskRef = subtaskRef
    if (entry.options !== undefined) normalized.options = entry.options
    return normalized
  })
}

/**
 * 校验并转译 dismissDecisions(第十五轮的"标作废"入口):`{id, reason}` → 记录层的 `{id, dismiss:{reason}}`。
 *
 * 语义完全沿用第九轮:只把 **open** 项置 settled,写 settledBy:'model' + conclusion:'已作废：<reason>';
 * 不是替用户作答,未答闸门照旧拦。这里只做形状校验,条目是否 open 由 mergeDecisions 判。
 *
 * @param {unknown} raw 模型给的数组。
 * @returns {Array<{id: string, dismiss: {reason: string}}>} 转译后的条目(旧 decisions 的写法)。
 * @throws {Error} 不是数组、缺 id、缺 reason。
 */
export function validateDismissDecisions(raw) {
  const name = 'taskboard_upsert 的 dismissDecisions'
  if (!Array.isArray(raw)) throw new Error(name + ' 必须是数组(元素为 {id, reason})')
  return raw.map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(name + ' 元素必须是 {id, reason} 对象')
    }
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (id.length === 0) throw new Error('标作废要用 id 指一条已有的待决策项:{id, reason}')
    if (entry.text !== undefined || entry.options !== undefined || entry.subtaskId !== undefined
      || entry.subtaskRef !== undefined || entry.detail !== undefined || entry.description !== undefined) {
      throw new Error('dismissDecisions 只用来标作废,写法是 {id, reason}:不要同时带 text / options / subtaskId / detail')
    }
    // 复用第九轮的理由校验:去空白非空、不超过 MAX_TEXT_BYTES
    return { id, dismiss: { reason: requireDismissReason({ reason: entry.reason }) } }
  })
}

/**
 * 校验**旧写法**的 decisions 数组(第十五轮之前的唯一写法,继续支持)。
 *
 * 三种合法形态:
 *   1. `{text, subtaskId, options, detail?}` —— 新建(必须挂子任务);
 *   2. `{id, ...}` —— 改已有项(按 id 命中);
 *   3. `{id, dismiss:{reason}}` —— 标作废(第九轮);
 * 外加第十五轮的两处放宽:可写 `subtaskRef` 代替 `subtaskId`(同一次调用里新建的子任务),
 * 也可用 `title`/`description` 这两个新名字(内部映射到 text/detail)。
 * 字符串写法仍然被拒(没有归属就没有"挂哪条子任务"),错误里点明改用 addDecisions + subtaskRef。
 *
 * @param {unknown} raw 模型给的 decisions 数组。
 * @returns {Array<object>} 规范条目(subtaskRef 留着,由 board.js 在同一次写入内解析)。
 * @throws {Error} 不是数组、条目是字符串、带 status / conclusion、没挂子任务、或 detail / options 不合法。
 */
export function validateLegacyDecisions(raw) {
  const name = 'taskboard_upsert 的 decisions'
  if (!Array.isArray(raw)) throw new Error(name + ' 必须是数组(元素为 {text, subtaskId, options})')
  return raw.map((entry) => {
    if (typeof entry === 'string') {
      throw new Error('待决策项必须挂在子任务上:字符串写法没有 subtaskId,改用 {text, subtaskId, options}(没有子任务就先在 subtasks 里加一条)')
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(name + ' 元素必须是 {text, subtaskId, options} 对象')
    }
    if (entry.status !== undefined || entry.conclusion !== undefined) {
      throw new Error('待决策项只能由用户在页面上作答(模型要标作废请用 dismiss):taskboard_upsert 的 decisions 不要带 status / conclusion')
    }
    // 新名字也能用:title → text,description → detail(旧字段优先,显式写了 text 就以它为准)
    const out = { ...entry }
    if (entry.text === undefined && typeof entry.title === 'string') out.text = entry.title
    if (entry.detail === undefined && typeof entry.description === 'string') out.detail = entry.description
    delete out.title
    delete out.description
    const id = typeof out.id === 'string' ? out.id.trim() : ''
    // 第九轮:模型只能"标作废",不能作答 —— 必须指一条已有项,且只带 id + dismiss:{reason}
    if (out.dismiss !== undefined) {
      if (out.text !== undefined || out.options !== undefined || out.subtaskId !== undefined || out.subtaskRef !== undefined
        || out.subtaskIndex !== undefined || out.detail !== undefined) {
        throw new Error('dismiss 只用来把已有项标作废,写法是 {id, dismiss:{reason}}:不要同时带 text / options / subtaskId / detail')
      }
      if (id.length === 0) throw new Error('标作废要用 id 指一条已有的待决策项:{id, dismiss:{reason}}')
      requireDismissReason(out.dismiss)
      return out
    }
    // 第十三轮:背景说明(可选)—— 类型/长度在这里就拦,让模型拿到明确报错而不是写盘时才炸
    if (out.detail !== undefined) requireDecisionDetail(out.detail)
    if (out.options !== undefined && !Array.isArray(out.options)) throw new Error('待决策项的 options 必须是数组')
    if (out.subtaskIndex !== undefined) {
      throw new Error('待决策项用 subtaskId 指明挂在哪个子任务上(subtaskIndex 只给页面表单用):从 taskboard_list 里拿子任务 id')
    }
    if (out.subtaskId !== undefined && typeof out.subtaskId !== 'string') throw new Error('待决策项的 subtaskId 必须是字符串')
    if (out.subtaskRef !== undefined && typeof out.subtaskRef !== 'string') throw new Error('待决策项的 subtaskRef 必须是字符串')
    // 新建项(没有 id)必须自带 subtaskId(或同一批里新建子任务的 subtaskRef):第五轮起不再有"任务级决策项"
    const subtaskId = typeof out.subtaskId === 'string' ? out.subtaskId.trim() : ''
    const subtaskRef = typeof out.subtaskRef === 'string' ? out.subtaskRef.trim() : ''
    if (id.length === 0 && subtaskId.length === 0 && subtaskRef.length === 0) {
      throw new Error('待决策项必须挂在子任务上:缺少 subtaskId(先建子任务,再用它的 id 挂上;要承载讨论可建一条「待定事项」)')
    }
    return out
  })
}

/**
 * 没给 id 时的两条护栏(第二十二轮第二批,2026-12-05):**不许"改标题"静默变成新建一条重复任务**。
 *
 * 现场事故:模型想改标题,调用 `taskboard_upsert({title:"新标题", …})` 没带 id —— 标题对不上任何现有任务,
 * 于是新建了一条内容相同的重复任务(实测 t-1-6782 / t-1-1000),而这两条都删不掉,只能归档。
 *
 * 两条判据:
 *   1. **几乎同名**:宽松归一化后与某条现有任务相同(只差标点 / 空格)⇒ 报"改标题请带 id"并给出那个 id;
 *   2. **只可能是改**:带了改状态 / 改子任务 / 挂决策项这类"改已有任务"的内容,标题又对不上任何任务
 *      ⇒ 报"改标题请带 id",并把现有 id + 标题列出来(不让调用方猜)。
 * 真正的新事(标题不撞、也不带这些键)仍然照旧新建 —— 那是模型建任务的正路。
 *
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {object} args validateUpsert 规范化后的参数。
 * @returns {void}
 * @throws {Error} 命中上面两条判据。
 */
export function requireIdForUpdate(board, args) {
  const id = typeof args?.id === 'string' ? args.id : ''
  if (id.length > 0) return
  const title = typeof args?.title === 'string' ? args.title : ''
  const intent = args?.status !== undefined || args?.suspend !== undefined || args?.images !== undefined
    || (Array.isArray(args?.updateSubtasks) && args.updateSubtasks.length > 0)
    || (Array.isArray(args?.dismissDecisions) && args.dismissDecisions.length > 0)
    || (Array.isArray(args?.subtasks) && args.subtasks.some((item) => typeof item?.id === 'string' && item.id.length > 0))
    || (Array.isArray(args?.decisions) && args.decisions.some((item) => typeof item?.id === 'string' && item.id.length > 0))
  if (findTaskByTitle(board, title) === undefined) {
    const loose = findTaskByLooseTitle(board, title)
    if (loose !== undefined) {
      throw new Error('标题与已有任务「' + loose.title + '」(' + loose.id + ')几乎相同(只差标点 / 空格)。'
        + '要改它就带 id:taskboard_upsert({id:"' + loose.id + '", title:…});不带 id 会新建一条重复任务')
    }
  }
  if (intent) {
    const choices = board.tasks.map((item) => item.id + '「' + item.title + '」').join('、')
    throw new Error('这次带的是"改已有任务"的内容(status / 子任务 / 决策项),但没给 id,标题也对不上任何任务:'
      + JSON.stringify(title) + '。改标题请带 id;现有:' + (choices.length === 0 ? '(看板是空的)' : choices))
  }
}

/**
 * 校验 upsert 的参数(裸 JSON Schema 的校验要自己做:注册表只把 args 原样交给 execute)。
 *
 * 第五轮起 decisions 只收对象,且**新建项必须带 subtaskId**:字符串写法没有归属,直接拒。
 * 第九轮起多一种合法写法 `{id, dismiss:{reason}}`:把已作废/过时的未答项标为完成(不是替用户作答)。
 * 第十三轮起元素可带可选的 `detail`(背景说明):给了就按 requireDecisionDetail 的口径验类型与长度。
 * 第十五轮(方案 B,旧写法全部照旧可用):
 *   · 子任务拆成 addSubtasks(新建,必须 line)/ updateSubtasks(改,必须 id),旧 subtasks 按有没有 id 自动判断;
 *   · 决策项拆成 addDecisions(title / description)/ dismissDecisions({id, reason}),
 *     旧 decisions 的三种形态继续收;
 *   · 新旧三组按 add → update → 旧 的顺序拼成同一个 subtasks / decisions 数组交给 board.js,
 *     所以"同一次调用里混着写"也是两次合并,不是两次写入。
 *
 * @param {unknown} raw 模型给的参数。
 * @returns {{id?: string, title?: string, status?: string, subtasks?: Array<object|string>, decisions?: Array<object>, legacyKeys?: string[]}} 规范参数。
 * @throws {Error} 字段类型不对、用了已删除的 outcomes、决策项没挂子任务、或试图替用户作答。
 */
export function validateUpsert(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('taskboard_upsert 的参数必须是对象')
  const out = {}
  // 第二十二轮第二批(2026-12-05):**一次把所有错误收齐**,不再首错即返 ——
  // 一次调用里错两个字段时,原来只报第一个,改完再试才发现第二个,来回几轮。
  // 做法:每段独立校验,抛出的错误收进 problems,全部跑完再一次性抛出;应用阶段仍然原子(有错就一个字不写)。
  const problems = []
  const guard = (fn) => {
    try {
      fn()
    } catch (error) {
      problems.push(String(error?.message ?? error))
    }
  }
  guard(() => {
    if (raw.outcomes !== undefined) {
      throw new Error('taskboard_upsert 不再接受 outcomes:成果已合并进子任务,改用 subtasks(每项 {line, status?} 或字符串)')
    }
    for (const key of ['id', 'title']) {
      if (raw[key] !== undefined) {
        if (typeof raw[key] !== 'string') throw new Error('taskboard_upsert 的 ' + key + ' 必须是字符串')
        out[key] = raw[key]
      }
    }
  })
  guard(() => {
    if (raw.status === undefined) return
    if (!TASK_STATUSES.includes(raw.status)) {
      throw new Error('taskboard_upsert 的 status 必须是 ' + TASK_STATUSES.join(' / ') + '(todo / blocked / shelved 已取消)')
    }
    out.status = raw.status
  })
  guard(() => {
    if (raw.suspend === undefined) return
    const suspend = validateSuspend(raw.suspend, 'taskboard_upsert 的 suspend')
    if (out.status !== undefined && out.status !== 'suspended') {
      throw new Error('suspend 只在把任务改成 suspended(挂起)时用:这次 status 是 ' + out.status + ';要挂起就传 status:"suspended"')
    }
    out.suspend = suspend
  })
  // 子任务:addSubtasks → updateSubtasks → 旧 subtasks(同一批合并,顺序决定"先建后改")
  guard(() => {
    if (raw.addSubtasks === undefined && raw.updateSubtasks === undefined && raw.subtasks === undefined) return
    const subtasks = []
    if (raw.addSubtasks !== undefined) subtasks.push(...validateSubtaskList(raw.addSubtasks, 'addSubtasks', 'add'))
    if (raw.updateSubtasks !== undefined) subtasks.push(...validateSubtaskList(raw.updateSubtasks, 'updateSubtasks', 'update'))
    if (raw.subtasks !== undefined) subtasks.push(...validateSubtaskList(raw.subtasks, 'subtasks', 'legacy'))
    out.subtasks = subtasks
  })
  // 待决策项:addDecisions(新建)→ dismissDecisions(标作废)→ 旧 decisions(三种形态)
  guard(() => {
    if (raw.addDecisions === undefined && raw.dismissDecisions === undefined && raw.decisions === undefined) return
    const decisions = []
    if (raw.addDecisions !== undefined) decisions.push(...validateAddDecisions(raw.addDecisions))
    if (raw.dismissDecisions !== undefined) decisions.push(...validateDismissDecisions(raw.dismissDecisions))
    if (raw.decisions !== undefined) decisions.push(...validateLegacyDecisions(raw.decisions))
    out.decisions = decisions
  })
  const legacyKeys = LEGACY_UPSERT_KEYS.filter((key) => raw[key] !== undefined)
  if (legacyKeys.length > 0) out.legacyKeys = legacyKeys
  if (problems.length > 0) {
    if (problems.length === 1) throw new Error(problems[0])
    throw new Error('这次有 ' + problems.length + ' 处要改(一起列出来,不用改一个试一次):\n- ' + problems.join('\n- '))
  }
  if (out.id === undefined && out.title === undefined) throw new Error('taskboard_upsert 新建任务必须给 title')
  return out
}

/**
 * 校验页面「回答了某条待决策项」的参数(路由 answer-decision 用)。
 * @param {unknown} raw 页面给的参数。
 * @returns {{taskId: string, decisionId: string, conclusion: string, optionValue?: string, status?: string}} 规范参数。
 * @throws {Error} 缺少必填或类型不对。
 */
export function validateAnswer(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('answer-decision 的参数必须是对象')
  for (const key of ['taskId', 'decisionId']) {
    if (typeof raw[key] !== 'string' || raw[key].trim().length === 0) throw new Error('answer-decision 需要 ' + key)
  }
  const out = { taskId: raw.taskId.trim(), decisionId: raw.decisionId.trim() }
  if (raw.status !== undefined) {
    if (!DECISION_STATUSES.includes(raw.status)) throw new Error('待决策项状态必须是 open / settled')
    out.status = raw.status
  }
  if (raw.conclusion !== undefined) {
    if (typeof raw.conclusion !== 'string') throw new Error('answer-decision 的 conclusion 必须是字符串')
    out.conclusion = raw.conclusion
  }
  if (raw.optionValue !== undefined) {
    if (typeof raw.optionValue !== 'string') throw new Error('answer-decision 的 optionValue 必须是字符串')
    out.optionValue = raw.optionValue
  }
  return out
}

/**
 * 校验页面「挂起某条 doing 条目」的参数(第七轮:op:'shelve')。
 * @param {unknown} raw 页面给的参数。
 * @returns {{taskId: string, subtaskId: string, reason: string}} 规范参数(subtaskId 空串 = 挂起整个任务)。
 * @throws {Error} 缺少 taskId / reason 不是字符串。
 */
export function validateShelve(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('shelve 的参数必须是对象')
  if (typeof raw.taskId !== 'string' || raw.taskId.trim().length === 0) throw new Error('shelve 需要 taskId')
  const out = { taskId: raw.taskId.trim(), subtaskId: '', reason: typeof raw.reason === 'string' ? raw.reason : '' }
  if (raw.subtaskId !== undefined) {
    if (typeof raw.subtaskId !== 'string') throw new Error('shelve 的 subtaskId 必须是字符串')
    out.subtaskId = raw.subtaskId.trim()
  }
  return out
}

/**
 * 校验 taskboard_list 的参数(第二十二轮)。
 *
 * 三个键都可有可无:不传 = scope:'active' + limit 默认值 + 整板;
 * 给 taskId = 精确读一条(调用方会在 execute 里**无条件返回**它,不管是不是 done、也不看 scope)。
 *
 * @param {unknown} raw 模型给的参数。
 * @returns {{taskId?: string, scope?: string, limit?: number}} 只保留**合法且非空**的键。
 * @throws {Error} scope 不在三档里、limit 不是 1~MAX_LIST_LIMIT 的整数、taskId 不是字符串。
 */
export function validateListArgs(raw) {
  const out = {}
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return out
  if (raw.taskId !== undefined) {
    if (typeof raw.taskId !== 'string') throw new Error('taskId 必须是字符串(任务 id,形如 t-3-4821)')
    const taskId = raw.taskId.trim()
    if (taskId.length > 0) out.taskId = taskId
  }
  if (raw.scope !== undefined) {
    const scope = typeof raw.scope === 'string' ? raw.scope.trim() : ''
    if (!LIST_SCOPES.includes(scope)) {
      throw new Error('scope 只能是 ' + LIST_SCOPES.join(' / ') + '(不传 = active;收到 ' + JSON.stringify(raw.scope) + ')')
    }
    out.scope = scope
  }
  if (raw.limit !== undefined) {
    if (!Number.isSafeInteger(raw.limit) || raw.limit < 1 || raw.limit > MAX_LIST_LIMIT) {
      throw new Error('limit 必须是 1~' + MAX_LIST_LIMIT + ' 的整数(收到 ' + JSON.stringify(raw.limit) + ')')
    }
    out.limit = raw.limit
  }
  if (raw.verbose !== undefined) {
    if (typeof raw.verbose !== 'boolean') throw new Error('verbose 必须是布尔值(收到 ' + JSON.stringify(raw.verbose) + ')')
    out.verbose = raw.verbose
  }
  return out
}

/**
 * 校验 taskboard_assign_agents 的参数(第三十轮;JSON Schema 之外的语义校验)。
 * 只允许 taskId / agents / mode;agents 交给 requireAssignedAgents(类型、格式、去重、上限一次验清);
 * taskId 必须是非空字符串;mode 缺省 set。任何非法都在碰看板之前抛错。
 * @param {unknown} raw 模型给的参数。
 * @returns {{taskId: string, agents: string[], mode: 'set'|'add'|'remove'}} 规范参数。
 * @throws {Error} 未知键 / taskId 非字符串或空白 / mode 不在三档 / agents 非法。
 */
export function validateAssignArgs(raw) {
  const name = TOOL_ASSIGN + ' 的参数'
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(name + '必须是对象:{taskId, agents, mode?}')
  for (const key of Object.keys(raw)) {
    if (!['taskId', 'agents', 'mode'].includes(key)) throw new Error(name + '不认识字段 ' + key + '(只收 taskId / agents / mode)')
  }
  if (typeof raw.taskId !== 'string' || raw.taskId.trim().length === 0) {
    throw new Error(TOOL_ASSIGN + ' 的 taskId 必须是非空字符串(任务 id,形如 t-1-9027;来自 taskboard_list 或回执,不是子任务 id)')
  }
  const mode = raw.mode === undefined ? 'set' : raw.mode
  if (!AGENT_ASSIGN_MODES.includes(mode)) {
    throw new Error(TOOL_ASSIGN + ' 的 mode 只能是 ' + AGENT_ASSIGN_MODES.join(' / ') + '(收到 ' + JSON.stringify(raw.mode) + ')')
  }
  const agents = requireAssignedAgents(raw.agents, TOOL_ASSIGN + ' 的 agents')
  return { taskId: raw.taskId.trim(), agents, mode }
}

/**
 * 请求的 Origin 是否与本路由同源(2026-11-21 修复页面写入 403)。
 *
 * 连接层交给插件的 Fetch Request 里，url 是用占位 origin 拼的：
 *   · /api 写通道走 bridge 的 `new URL(req.url, "http://dsh.internal")`；
 *   · 贴图 GET 走 webserver 的 `new URL(req.url, "http://x")`。
 * 直接用 `new URL(request.url).origin` 会拿这些占位 origin 去比页面真实 Origin，导致页面的
 * append/answer(以及贴图)全部 403。
 * 这里先按 request.url 比(直连 handler 仍有效)，再按请求的 Host 头补出 http/https 同源。
 *
 * @param {Request} request 入站请求。
 * @param {string} origin Origin 头的值。
 * @param {(name: string) => string|undefined} read 读请求头的函数。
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
 * 判定一次写请求是不是**页面**发的(第四轮:作答只认页面)。
 *
 * 三条判据,任一不满足即拒:
 *   1. 带页面标记头 x-taskboard-client: page —— 只有本页的 fetch 会加;跨站页面加自定义头会触发
 *      预检,而本路由不答 CORS 预检,所以外部网页伪造不了(模型的工具面里更没有这条路由)。
 *   2. 有 Origin 时必须是同源(本路由的 origin)。
 *   3. 有 Sec-Fetch-Site 时必须是 same-origin / none(浏览器直发或书签);跨站值为 cross-site 即拒。
 *
 * 为什么不只靠 Origin:同一个宿主的脚本/工具调用没有 Origin,只看它会放行一切本机调用。
 * 为什么不只靠标记头:标记头是约定,配合同源校验才能挡住"别的页面替我答"。
 *
 * @param {Request} request 入站请求。
 * @returns {{ok: boolean, reason?: string}} 判定(ok=false 时 reason 给人看)。
 */
export function checkPageRequest(request) {
  const headers = request === null || request === undefined ? undefined : request.headers
  const read = (name) => (headers !== undefined && headers !== null && typeof headers.get === 'function' ? headers.get(name) : undefined)
  const marker = read(PAGE_CLIENT_HEADER)
  if (marker !== PAGE_CLIENT_MARKER) {
    return { ok: false, reason: '只接受页面请求:缺少 ' + PAGE_CLIENT_HEADER + ': ' + PAGE_CLIENT_MARKER + ' 头' }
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
 * 建一块看板的宿主插件实例。
 *
 * @param {{appendPluginRecord: Function, createUserMessage: Function, now?: () => number}} deps
 *   appendPluginRecord / createUserMessage 由 index.js 从宿主包懒加载后注入;
 *   now 可注入固定时钟(单测用)。
 * @returns {{name: string, inject: string[], apply: Function, tools: object[], projection: object}} 插件对象。
 * @throws {TypeError} 没有注入 appendPluginRecord 或 createUserMessage。
 */
export function createTaskboard(deps) {
  const appendPluginRecord = deps?.appendPluginRecord
  if (typeof appendPluginRecord !== 'function') {
    throw new TypeError('[taskboard] 需要注入 appendPluginRecord(宿主 @deepseek-ai/dsh-session)')
  }
  const createUserMessage = deps?.createUserMessage
  if (typeof createUserMessage !== 'function') {
    throw new TypeError('[taskboard] 需要注入 createUserMessage(宿主 @deepseek-ai/dsh-llm)')
  }
  const now = typeof deps?.now === 'function' ? deps.now : () => Date.now()

  /** 已注册的投影 handle(注册是异步交接的,拿到之前读板一律当空板)。 */
  let handle
  /** 宿主 logger(投递失败时记一条警告;单测里可以没有)。 */
  let logger
  /** sessionId -> 用户刚做、还没告诉模型的改动。内存态:重启后丢一次通知,不影响看板数据。 */
  const pendingChanges = new Map()
  /**
   * 上传限流账本:桶名(会话 id,拿不到时 anonymous) -> 最近 60s 内的上传时间戳。
   * 内存态(重启即清);只用于"别让一个页面把附件 store 灌满",不做持久配额。
   */
  const uploadWindows = new Map()
  /**
   * sessionId -> 收口提醒的轮次账本 { round, emittedRound }(emittedRound = 上一次发提醒的轮次)。
   * 内存态:重启后从 0 重来(第一轮就会立刻提醒一次),不影响板数据。
   */
  const reviewRounds = new Map()
  /**
   * 已经提示过"旧写法"的会话 id(第十五轮)。
   * 为什么要有它:旧键(subtasks / decisions)保留一版,提示只在**第一次用旧键**时给一句;
   * 每次都给会在模型每轮调用时重复刷屏,也占上下文。内存态:重启后重新提示一次,无所谓。
   */
  const legacyNoted = new Set()
  /**
   * 第二层依赖:短标题生成(第十八轮)。
   *
   * `deps.titleDeps` 由 index.js 懒加载宿主 @deepseek-ai/dsh-llm 后注入,含 llm 服务访问器、
   * BlockAssembler、createUserMessage。为什么不像现在这样直接拿 ctx.llm:本包在纯 node 下单测,
   * 那里没有宿主服务;把"怎么拿到 llm"留在 index.js,plugin.js 只认一个可注入的小对象,
   * 单测就能塞一个假的进去(见 test/plugin.test.mjs 的第十八轮用例)。
   *
   * 缺省时是 undefined → requestTitle 直接返回 false → 立刻走本地截取兜底(功能可用,只是没有模型标题)。
   * 在 apply() 里装配:llm 服务要**请求时**取(apply 时它可能还没装上,行序坑)。
   */
  let titleDeps
  /**
   * 正在生成标题的任务:key = `<sessionId>\u0000<taskId>`,value = 取消句柄 { cancel }。
   *
   * 两个用途:
   *   ① **幂等**:同一个任务不会因为重复提交 / 重复调用而并发起两次标题生成;
   *   ② **失效**:任务被删除 / 会话销毁时取消在飞的调用,省一次网络往返,也不会往已删除的任务上写。
   */
  const titleJobs = new Map()
  /**
   * 已经记过日志的"标题生成起不来"原因(2026-11-30)。
   *
   * 为什么要去重:requestTitle 是**每个任务**调一次的,同一个故障(引擎没装配 / 没有路由)
   * 会跟着每个新任务重复刷;排障只需要第一次那条。内存态,重启后重新记一遍。
   */
  const titleWarned = new Set()

  /**
   * **待发的收口提醒队列**(第二十轮,2026-12-01):sessionId → { keys: Map<去重键, 时间戳>, size }。
   *
   * 只存"这个会话欠一条提醒"这个事实,**不存消息正文** —— 正文在真正投递时按当下的板现造,
   * 所以永远不会发出陈旧文本(看板在这期间可能已经变了)。
   *
   * ⚠ **内存态,重启即丢**。取舍写在 deferReview 的注释里:丢的只是"这条已被抑制过一次"的记录,
   * 不是提醒本身 —— 重启后第一条 agent/status(idle) 会重新判定,条件成立照常推。
   *
   * 上限 {@link REVIEW_QUEUE_LIMIT}:到顶丢最旧的,不丢最新的(最新的代表当前看板状态)。
   */
  const reviewQueue = new Map()

  /**
   * 一段文本的 UTF-8 字节数(日志里记 detail 大小用;拿不到就记 0)。
   *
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
   * 生成标题任务键。
   * @param {string} sessionId 会话 id。
   * @param {string} taskId 任务 id。
   * @returns {string} 唯一键。
   */
  function titleJobKey(sessionId, taskId) {
    return String(sessionId) + '\u0000' + String(taskId)
  }

  /**
   * 记一条"标题生成起不来"的日志(同一原因每进程只记第一次)。
   *
   * 为什么单开一个函数:三条提前返回的路径都要记,且都不许抛 —— 标题生成失败绝不能让建任务失败。
   *
   * @param {string} reasonKey 去重键(engine / route)。
   * @param {string} message 日志正文。
   * @returns {void}
   */
  function warnTitleOnce(reasonKey, message) {
    if (titleWarned.has(reasonKey)) return
    titleWarned.add(reasonKey)
    try {
      logger?.warn?.(message)
    } catch {
      // logger 本身坏掉也不能影响建任务
    }
  }

  /**
   * 从会话的**最近一次请求头**里取模型路由(provider / model)。
   *
   * 为什么读 request/header 而不是注入 agentDefaultModel:请求头记的是这条会话**实际用过**的路由
   * (dsh-session 的 foldRequestHeader / EpochHeader,字段 config.provider / config.model),
   * 与用户当前选的模型一致;而 agentDefaultModel 是"新会话的默认值",用户切过模型就对不上了。
   * 读不到就返回 undefined,让调用方退回 agentDefaultModel。
   *
   * @param {object} session 会话。
   * @returns {{provider: string, model: string}|undefined} 路由。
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
   * 起一次**独立**的短标题生成(旁路:不经过 Agent、不占主会话轮次、不阻塞页面回执)。
   *
   * 失败/超时/返回空 → 立刻把标题退回本地截取并标 fallback,任务永远有标题。
   * 成功 → 把 title 换成模型给的短标题、titleSource 换成 generated,写一条新记录(投影帧自动推给页面)。
   *
   * @param {object} session 会话。
   * @param {string} taskId 任务 id。
   * @param {string} detail 全文。
   * @param {object} [services] 宿主服务(这里要 agents 之外的 titleDeps 已由闭包持有)。
   * @returns {boolean} 是否真的发起了生成(false = 起不来,调用方应立刻用本地截取兜底)。
   */
  function requestTitle(session, taskId, detail, services) {
    const sessionId = typeof session?.id === 'string' ? session.id : ''
    if (sessionId.length === 0 || typeof taskId !== 'string' || taskId.length === 0) return false
    const engine = titleDeps
    // 起不来的三种原因都**记一条日志**(2026-11-30):这三个 return false 以前是全静默的,
    // 于是"引擎没装配好 / llm 没注入 / 取不到路由"三种完全不同的故障在页面上长得一模一样
    // (都只是「自动截取」),排障时无从下手 —— 本轮的键名 bug 正是这么藏了一整天。
    // 只记一次(每进程),不刷屏,也不抛给用户。
    if (engine === undefined || engine === null || typeof engine.generate !== 'function') {
      warnTitleOnce('engine', '[taskboard] 短标题生成未装配(titleDeps 缺少 generate),新建任务一律用原文截取')
      logTitleEvent('skip', { reason: 'engine-missing', taskId, detailBytes: byteLengthOf(detail) })
      return false
    }
    const key = titleJobKey(sessionId, taskId)
    // 幂等:同一个任务已经在生成就不再来一次(重复提交同一段话会走到这里)
    if (titleJobs.has(key)) return true
    // "llm 服务在不在"由 lib/title.js 的 generateTitle 自己判(它本来就要判)——
    // 这里再判一次等于两处口径,而且会把"注入替身做单测"这条路堵死。
    const llm = typeof engine.llm === 'function' ? engine.llm() : engine.llm
    // 路由:会话最近一次请求头 > 调用方给的缺省路由 > 放弃(走截取兜底)
    const route = routeOfSession(session) ?? (typeof engine.defaultRoute === 'function' ? engine.defaultRoute() : undefined)
    if (route === undefined || route === null || typeof route.provider !== 'string' || route.provider.length === 0) {
      warnTitleOnce('route', '[taskboard] 短标题生成取不到模型路由(会话还没有 request/header,且没有 agentDefaultModel),本次用原文截取')
      logTitleEvent('skip', { reason: 'no-route', taskId, detailBytes: byteLengthOf(detail) })
      return false
    }
    logTitleEvent('start', {
      taskId, provider: route.provider, model: route.model, detailBytes: byteLengthOf(detail),
    })
    let cancelled = false
    const job = { cancel: () => { cancelled = true } }
    titleJobs.set(key, job)
    // 不 await:调用方(HTTP 写通道)立刻返回,页面不等标题
    void engine.generate({ llm, BlockAssembler: engine.BlockAssembler, createUserMessage }, { detail, provider: route.provider, model: route.model })
      .then(
        (result) => {
          if (cancelled) return
          if (result !== null && result !== undefined && result.ok === true && typeof result.title === 'string' && result.title.length > 0) {
            // 成功:把 titleError 清掉(重试成功后不该留着上次的失败原因)
            writeTitle(session, taskId, result.title, 'generated', '')
            return
          }
          const reason = result !== null && result !== undefined && typeof result.reason === 'string' ? result.reason : 'unknown'
          logger?.warn?.('[taskboard] 短标题生成失败(' + reason + '),改用原文截取:' + taskId)
          // 双写:文件日志(跨重启可查)+ 任务记录里的 titleError(看板上直接读得到)
          logTitleEvent('fallback', { taskId, reason })
          applyFallbackTitle(session, taskId, detail, reason)
        },
        (error) => {
          if (cancelled) return
          const message = String(error?.message ?? error)
          logger?.warn?.('[taskboard] 短标题生成抛错,改用原文截取:' + message)
          logTitleEvent('fallback', { taskId, reason: 'throw', error: message })
          applyFallbackTitle(session, taskId, detail, 'throw:' + message)
        },
      )
      .finally(() => {
        titleJobs.delete(key)
      })
    return true
  }

  /**
   * 把标题写回任务(模型给的短标题 / 本地截取)。写失败只记日志,不影响其它功能。
   *
   * 为什么走 upsertTask 而不是直接改记录:upsertTask 才是这条记录的唯一写入口
   * (它负责 title 校验、签名比较、unknown 字段的取舍);绕过它等于另开一条不经闸门的写路径。
   *
   * @param {object} session 会话。
   * @param {string} taskId 任务 id。
   * @param {string} title 新标题。
   * @param {'generated'|'fallback'} titleSource 标题来源。
   * @param {string} [titleError] 失败原因(**只在 fallback 时带**;generated 带空串表示把旧原因清掉)。
   * @returns {boolean} 是否写成功(任务已被删 / 内容没变 → false)。
   */
  function writeTitle(session, taskId, title, titleSource, titleError) {
    const board = boardOf(session)
    const existing = board.tasks.find((task) => task.id === taskId)
    // 任务可能已被用户删掉:那就什么都不写(别为了写标题把删掉的任务复活)
    if (existing === undefined) return false
    let next
    try {
      next = upsertTask(board, {
        id: taskId,
        title,
        titleSource,
        // titleError 让失败原因**跟着任务走**:看板上直接读得到,不用翻文件、不用重启
        ...titleError === undefined ? {} : { titleError },
        at: now(),
      })
    } catch (error) {
      logger?.warn?.('[taskboard] 短标题写回失败:' + String(error?.message ?? error))
      return false
    }
    if (next.action === 'unchanged') return false
    try {
      commit(session, next.board)
    } catch (error) {
      logger?.warn?.('[taskboard] 短标题写回会话日志失败:' + String(error?.message ?? error))
      return false
    }
    return true
  }

  /**
   * 取消某个任务上还在飞的标题生成(任务被删除时调用;幂等,没有就什么都不做)。
   * @param {object} session 会话。
   * @param {string} taskId 任务 id。
   * @returns {void}
   */
  function cancelTitleJob(session, taskId) {
    const sessionId = typeof session?.id === 'string' ? session.id : ''
    if (sessionId.length === 0 || typeof taskId !== 'string' || taskId.length === 0) return
    const key = titleJobKey(sessionId, taskId)
    const job = titleJobs.get(key)
    if (job === undefined) return
    job.cancel()
    titleJobs.delete(key)
  }

  /**
   * 兜底:用原文截取当标题,并标 fallback(UI 上标「自动截取」)。
   *
   * 为什么单独一个函数:两条失败路径(请求没发起 / 生成失败)都要用它,而且都不许抛错 ——
   * 兜底本身失败就会让任务停在 pending,那是这套设计里最不能接受的状态。
   *
   * @param {object} session 会话。
   * @param {string} taskId 任务 id。
   * @param {string} detail 全文。
   * @param {string} [reason] 失败原因(写进任务的 titleError;不给就不写这个字段)。
   * @returns {boolean} 是否写成功。
   */
  function applyFallbackTitle(session, taskId, detail, reason) {
    const fallback = fallbackTitleOf(detail)
    if (fallback.length === 0) return false
    return writeTitle(session, taskId, fallback, 'fallback', typeof reason === 'string' && reason.length > 0 ? reason : undefined)
  }

  /**
   * 是否需要给"用了旧写法"的回执追加一句弃用提示(每会话只给一次)。
   * @param {object} session 会话(取 id 去重;没有 id 就不去重)。
   * @param {string[]|undefined} legacyKeys 本次参数里出现的旧键名(validateUpsert 的 legacyKeys)。
   * @returns {string} 要追加的文本(含前导换行);不需要追加时是空串。
   */
  function deprecationHint(session, legacyKeys) {
    if (!Array.isArray(legacyKeys) || legacyKeys.length === 0) return ''
    const id = typeof session?.id === 'string' ? session.id : ''
    if (id.length > 0) {
      if (legacyNoted.has(id)) return ''
      legacyNoted.add(id)
    }
    return '\n' + LEGACY_HINT_TEXT
  }

  /**
   * 读某个会话当前的看板。
   * @param {object} session 会话对象(有 id 即可)。
   * @returns {{tasks: Array<object>}} 规范板(读不到就是空板)。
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
   * 把整份看板写进会话日志。
   * @param {object} session 目标会话。
   * @param {{tasks: Array<object>}} board 新板。
   * @returns {{tasks: Array<object>}} 同一个板。
   * @throws {Error} 宿主拒绝写入(会话不在存储里 / 数据不可 JSON 序列化)。
   */
  function commit(session, board) {
    appendPluginRecord(session, RECORD_TYPE, { tasks: board.tasks, updatedAt: now() })
    return board
  }

  /**
   * 记一条"用户刚做的改动"(只有 HTTP 写通道会调;模型自己的写入不记 —— 它知道)。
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
   * 第二十二轮(2026-12-05):**正文行不占额度**。用户粘贴的原文由 noticeDetailLines 渲染成
   * DETAIL_LINE_PREFIX 开头的行,它自己已经按 MAX_NOTICE_DETAIL_CHARS 收敛过(超限会明说剩余多少),
   * 再被这里的 24 行上限一刀切就成了"转发又被截断"—— 那正是这次要修的病根。
   * 其余行(变更摘要、提醒、收尾)照旧计数,裁掉时仍然明说还有多少行。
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
    kept.push('…(还有 ' + dropped + ' 行,用 taskboard_list 读全量)')
    return kept.join('\n')
  }

  /**
   * 这一次要随 notice 转发给主会话的图片(第二十四轮,2026-12-08)。
   *
   * **新建**带任务上的全部图;**同标题再贴图**(upsertTask 的 merge 路径)只带这次新加的那几张 ——
   * 旧图早就转发过了,重复挂只会让主会话为同一张图再付一次图片 token。
   *
   * @param {object|undefined} previousTask 变更前的任务(新建时 undefined)。
   * @param {object} task 变更后的任务(规范形状,images 是宿主 ImageAttachmentRef 数组)。
   * @returns {Array<object>} 规范图片引用(按粘贴顺序;可能为空)。
   */
  function forwardImagesOf(previousTask, task) {
    const all = normalizeImages(task?.images)
    if (previousTask === undefined || previousTask === null) return all
    const forwarded = new Set(normalizeImages(previousTask.images).map((ref) => ref.attachmentId))
    return all.filter((ref) => !forwarded.has(ref.attachmentId))
  }

  /**
   * 逐张预检:附件库里读得出来才转发,读不出来的那张单独记账(不静默丢)。
   *
   * 为什么要真读一遍:任务记录里的图片只是**指针**(attachmentId),对象被外部删掉、或记录来自另一台机器时,
   * 失败会晚到"请求装配/适配器解码"那一步 —— 那一下是整轮对话报错,而不是"这张图没转发"。
   * 代价是每张一次本地读(≤8MB),只在用户贴了图的那一次动作里发生。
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
   * 把预检结果折成 notice 改动的两个可选键(没有图就一个键都不写,旧路径逐字节不变)。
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
   * 宿主 @deepseek-ai/dsh-llm 的 ImageBlock 就是这么定义的,请求装配阶段按这个引用去附件库读原图字节 ——
   * 所以转发的是**原图**,不是页面上的缩略图(缩略图只是 CSS 尺寸,字节从头到尾只有一份)。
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
   * 这批改动里一共挂了多少张图(投递日志用;0 时不写进日志,免得每行都多一个噪声键)。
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
   * 第二十四轮:用户贴的图**一起**发出去 —— 正文(说清带了哪几张)在前,image 内容块在后,
   * 顺序与粘贴顺序一致;没带上的(引用坏了 / 超上限)在正文里明说,绝不静默丢。
   *
   * @param {object} session 会话(取 seq 作 through)。
   * @param {Array<object>} changes 本次用户改动。
   * @param {{tasks: Array<object>}} board 变更后的整块板。
   * @param {{due?: Array<object>, waiting?: Array<object>}} [review] 本轮的收口提醒(等模型的条目 + 等用户的汇总)。
   * @returns {object|undefined} 冻结的用户消息;没有可报内容时 undefined(全在等用户时就是这里返回 undefined)。
   */
  function buildNoticeMessage(session, changes, board, review) {
    const due = Array.isArray(review?.due) ? review.due : []
    const waiting = Array.isArray(review?.waiting) ? review.waiting : []
    const images = noticeImageBlocks(Array.isArray(changes) ? changes : [])
    let text = noticeText(changes, board, due, waiting)
    if (text.length === 0) return undefined
    if (images.trimmed > 0) {
      text += '\n- 这条消息最多带 ' + MAX_NOTICE_IMAGES + ' 张图,另有 ' + images.trimmed
        + ' 张没随本条转发(引用仍在任务记录里,没丢)。'
    }
    const through = typeof session?.seq === 'number' ? session.seq : 0
    const content = [{ type: 'text', text: clipNotice(text) }]
    for (const block of images.blocks) content.push(block)
    return createUserMessage({
      content,
      source: { kind: NOTICE_KIND, form: 'notice', summary: noticeSummary(changes, due, waiting), through },
    })
  }

  /**
   * 收口提醒(第六轮 goal 式循环 + 第七轮按 waiter 分叉):算出本轮该提醒的条目。
   *
   * **2026-11-25 起不再按轮次算**:收口提醒改由 pushReview 在"会话停下 + 有到期条目"时独立推送(2026-12-15 起按条目),
   * 轮次账本不再参与任何判定。这里保留同名函数(单测与排障在用)只做"当前快照 + 记一笔轮次读数":
   * state.round 仍随 step===1 递增(排障用),state.emittedRound 不再抑制重复提醒。
   *
   * 判定条件仍是"存在 waiter=model 的 doing 条目"(与 waiterOfTask / waiterOfSubtask 同口径)。
   *
   * @param {object} session 会话。
   * @param {number|undefined} step 本轮步号(1 = 本轮第一步;只影响排障读数)。
   * @returns {{due: Array<object>, waiting: Array<object>}} due 为空 = 没有等模型的条目;waiting 只用于正文一行汇总。
   */
  function collectReviews(session, step) {
    const id = typeof session?.id === 'string' ? session.id : ''
    if (id.length === 0) return { due: [], waiting: [] }
    const state = reviewRounds.get(id) ?? { round: 0, emittedRound: -1 }
    const newRound = step === undefined ? true : step === 1
    const round = (Number.isSafeInteger(state.round) ? state.round : 0) + (newRound ? 1 : 0)
    const result = reviewBoard(state, boardOf(session), round)
    reviewRounds.set(id, result.state)
    return { due: result.due, waiting: result.waiting }
  }

  /**
   * 把看板 notice **排队**投给会话并触发一轮。
   *
   * ## 第二十轮(2026-12-01)改了什么:**从"插入"改成"排队"**
   * 用户原话:「把消息从插入改成排队」。旧实现优先 `agent.steer`(target=next-step):
   * 消息插进**当前轮**的下一个步边界,模型正在干别的活(画图、跑长任务)时很容易把它当成背景一笔带过 ——
   * 2026-12-01 的事故就是这个形状:消息在 turn 154 step 2 被消费,模型在推理里写了
   * "there's also a new user task… I should handle it",然后继续画图。
   *
   * 现在一律走 `agent.followup`(target=next-turn):消息排到**下一条用户回合**的位置,
   * 等模型自然停下时才被看到,与"用户刚发了一条消息"同权重。
   * steer 在本插件里**不再使用** —— 备注留着:宿主 ReactLoopAgent 的 steer = send(input,'next-step',true),
   * followup = send(input,'next-turn',true),两者都会唤醒 driver,区别只在插在哪个边界。
   *
   * 失败(会话没有活着的 Agent / 投递抛错)返回 delivered=false,调用方把改动重新记进 pending,
   * 退回 agent/pre-step 的下一轮注入 —— 这条路保持不变,它本来就是"排队"。
   *
   * ⚠ 2026-11-25:这条路只送"用户刚做了什么"(用户改动回执),**收口提醒不再搭这趟车**;
   * 提醒走 pushReview(独立 followup + 按条目的闸门判定),两路互不合并。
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
      logInject({ kind: NOTICE_KIND, delivered: false, through: 'queue', reason: 'no-agent', changes: list.length })
      return { delivered: false, through: 'queue', reason: 'no-agent' }
    }
    // 这条路只报"用户刚干了什么",不带收口提醒 —— 提醒由 pushReview 在会话停下时独立 followup(2026-11-25)
    const message = buildNoticeMessage(session, list, boardOf(session))
    if (message === undefined) {
      logInject({ kind: NOTICE_KIND, delivered: false, through: 'queue', reason: 'empty', changes: list.length })
      return { delivered: false, through: 'queue', reason: 'empty' }
    }
    // 第二十四轮:日志里带上"这条带了几张图"(0 时不写这个键) —— 排障时一眼看出图片有没有跟着走
    const imageCount = noticeImageCount(list)
    try {
      // 排队,不插队:followup = send(message,'next-turn',true) —— 排到下一条用户回合并唤醒 driver。
      agent.followup(message)
      logInject({ kind: NOTICE_KIND, delivered: true, through: 'followup', reason: 'ok', messageId: message.id, changes: list.length, ...(imageCount > 0 ? { images: imageCount } : {}) })
      return { delivered: true, message, immediate: true, through: 'followup' }
    } catch (error) {
      logger?.warn?.('[taskboard] 投递 notice 失败,退回下一次请求注入:' + String(error?.message ?? error))
      logInject({ kind: NOTICE_KIND, delivered: false, through: 'followup', reason: 'followup-failed: ' + String(error?.message ?? error), messageId: message.id })
      return { delivered: false, through: 'followup', reason: 'followup-failed' }
    }
  }

  /**
   * 「这个会话现在该提醒哪些条目」的闸门(2026-12-15 起按条目粒度;纯判定,不发消息)。
   *
   * 条件:
   *   a. 主会话已停止 —— agent.status 必须是 'idle';没拿到 agent 按不空闲处理,宁可不推。
   *   b. 存在到期的「等模型」doing 条目 —— reviewNow(board).due 非空(状态不是 suspended/done,
   *      身上没有 open 待决策项);全部在等用户 / 全挂起 / 全完成时为空。
   *   c. **按条目看名下子代理** —— 每条到期条目单独看:该 taskId 还在 runningTaskIds 里
   *      (名下还有子代理在跑)就暂缓这一条;不在就进入本次可提醒的 due。
   *      条目 A 名下全停、条目 B 名下还有在跑的 ⇒ due 里只有 A,别的条目在跑不影响 A。
   *
   * 旧实现是全有全无:树里任何一个子代理在跑就把整批拦掉。现在不看整棵树。
   * runningTaskIds 由 pushReview 调 runningTaskIdsOf 得出:旧 label [taskId=…] 归属 ∪ 任务 assignedAgents 里
   * 当前 running 的代理(第三十轮,方案3;名字口径与 list_agents 相同);没标记也没被指派的子代理不压任何条目。
   *
   * @param {object|undefined} agent 宿主 Agent(可为空:没拿到就当不满足 a)。
   * @param {{tasks: Array<object>}} board 当前板。
   * @param {Iterable<string>} [runningTaskIds] 名下仍有子代理在跑的 taskId 集合。
   * @returns {{ok: boolean, reason: string, due: Array<object>, blocked: Array<object>, waiting: Array<object>}}
   *   due = 本次可提醒的条目(过滤后);blocked = 因名下子代理还在跑而暂缓的条目;waiting 原样透传。
   */
  function reviewGate(agent, board, runningTaskIds) {
    const review = reviewNow(board)
    const running = runningTaskIds instanceof Set ? runningTaskIds : new Set(runningTaskIds ?? [])
    const ready = []
    const blocked = []
    for (const item of review.due) {
      if (running.has(item.taskId)) blocked.push(item)
      else ready.push(item)
    }
    const snapshot = (reason) => ({ ok: false, reason, due: ready, blocked, waiting: review.waiting })
    if (agent === undefined || agent === null || agent.status !== 'idle') return snapshot('agent-not-idle')
    const sessionId = typeof agent.session?.id === 'string' ? agent.session.id : ''
    if (sessionId.length === 0) return snapshot('no-session')
    if (review.due.length === 0) return snapshot('nothing-due')
    if (ready.length === 0) return snapshot('subagent-running')
    return { ok: true, reason: 'ok', due: ready, blocked, waiting: review.waiting }
  }

  /**
   * 这个 agent 是不是 rootSessionId 的后代(顺着 header.parentSession 往上爬)。
   *
   * 与宿主 @deepseek-ai/dsh-subagent 的 headerAncestors 同一口径:子会话恒有 header.origin==='subagent'
   * 与 header.parentSession;父会话不在内存里时链就断(那说明那条链上已经没有活着的 agent,按"不是后代"算安全)。
   * 爬升有环保护。
   *
   * @param {object} candidate 候选 Agent(子代理)。
   * @param {string} rootSessionId 主会话 id。
   * @param {{get?: Function}} [agents] 宿主 agents 注册表(用来取父 agent 的 header)。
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
      // 父 agent 不在内存里:这条链已经断开,不再往上爬(宿主 headerAncestors 同样在这里 break)
      if (parent === undefined || parent === null) return false
      header = parent.session?.header
    }
    return false
  }

  /**
   * 按条目算出「名下还有子代理在跑」的 taskId 集合(异步查 durable catalog;查不到当作空集)。
   *
   * 为什么用 subagents.listDescendants:①返回行带 durable 的 label(subagent 工具传下来的 description
   * 原样成为 label,其中带 [taskId=...] 关联标记)与 activity;②覆盖冷恢复中的子代理,不只本进程 agents 表。
   * activity === 'running' 表示该子会话的 session 还在宿主里(见 dsh-subagent 的 listDescendants)。
   * 另外用 agents.list() 补「仍活着且 status !== 'idle'」的本树后代:它必须能从 durable 行拿到同一个
   * child id 的 label 才归到条目;没打标的(含探索性派活、为主会话输入派的活)不进集合,不压任何条目。
   *
   * 第三十轮(方案3)起再取**并集**:任务记录的 assignedAgents 里任一名字出现在「当前 running 的代理名」集合
   * 里,该 taskId 同样进集合。running 名字的口径与 list_agents 一致:durable 行的 path ?? id(命名代理是
   * helper-1 / a/b,历史无名代理是 Session id),只认完全相等;活体一侧的候选优先用同一 child id 的 durable
   * 名字,行还没投影出来时问宿主 subagents.namesOf(candidate).self(失败就不猜)。旧 label 归属与指派名单互不替代。
   *
   * @param {object} [subagents] 宿主 subagents 服务。
   * @param {string} rootSessionId 主会话 id(树根)。
   * @param {{get?: Function, list?: Function}} [agents] 宿主 agents 注册表(补活体一侧;可缺)。
   * @param {{tasks: Array<object>}} [board] 当前看板(取任务上的 assignedAgents;缺省只按旧 label 算,兼容旧调用)。
   * @returns {Promise<Set<string>>} 名下仍有子代理在跑 / 被指派给 running 代理的 taskId 集合(空集 = 没有条目被压)。
   */
  async function runningTaskIdsOf(subagents, rootSessionId, agents, board) {
    const rows = []
    if (typeof subagents?.listDescendants === 'function') {
      try {
        const listed = await subagents.listDescendants(rootSessionId)
        if (Array.isArray(listed)) rows.push(...listed)
      } catch (error) {
        logger?.warn?.('[taskboard] 查子代理树失败(按"没有归属明确的在跑子代理"继续):' + String(error?.message ?? error))
      }
    }
    const taskByChild = new Map()
    const running = new Set()
    // 第三十轮:同一个 child id → 名字(list_agents 口径),给指派名单匹配与活体补充共用
    const nameByChild = new Map()
    for (const row of rows) {
      if (row === null || row === undefined || row.kind !== 'child') continue
      const rowName = typeof row.path === 'string' && row.path.length > 0 ? row.path : (typeof row.id === 'string' ? row.id : '')
      if (rowName.length > 0) nameByChild.set(row.id, rowName)
      const taskId = taskIdFromSubagentLabel(row.label)
      if (taskId === undefined) continue
      taskByChild.set(row.id, taskId)
      if (row.activity === 'running') running.add(taskId)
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
      const taskId = taskByChild.get(id)
      if (taskId !== undefined) running.add(taskId)
      let name = nameByChild.get(id)
      if (name === undefined && typeof subagents?.namesOf === 'function') {
        try {
          const named = subagents.namesOf(candidate)
          if (typeof named?.self === 'string' && named.self.length > 0 && named.self !== 'lead') name = named.self
        } catch {
          // 拿不到名字的活体候选不进指派名单匹配 —— 不能靠猜名字压条目
        }
      }
      if (typeof name === 'string' && name.length > 0 && name !== 'lead') runningNames.add(name)
    }
    // 第三十轮:名单里任一代理当前 running,该任务也算有人在做(与旧 label 取并集)
    if (board !== undefined && board !== null) {
      for (const taskId of assignedTaskIdsOf(board.tasks, runningNames)) running.add(taskId)
    }
    return running
  }

  /**
   * 队列里是否已经有一条**未被消费**的收口提醒(竞态保护,不是终止条件)。
   *
   * 判据只看队列:agent.inbox 的两条 pending 列表(next-turn / next-step)里有没有 source.kind === PUSH_KIND
   * 的消息。有就不再入队第二条 —— 两轮结束时刻极接近时,条件 a 可能两边都还成立。
   * 不看看板内容、不累计次数:提醒每轮都按最新板重算,工作没做完就一直推(用户要的就是这个)。
   *
   * @param {object} agent 宿主 Agent(有 inbox 才有队列可查)。
   * @returns {boolean} true = 已有一条待消费的提醒。
   */
  function hasQueuedReminder(agent) {
    const inbox = agent?.inbox
    if (inbox === undefined || inbox === null) return false
    const lists = [inbox.nextTurn, inbox.nextStep]
    for (const list of lists) {
      if (!Array.isArray(list)) continue
      for (const message of list) {
        if (message?.source?.kind === PUSH_KIND) return true
      }
    }
    return false
  }

  /**
   * 造一条**独立推送**的收口提醒消息(source.kind = PUSH_KIND;与用户改动那一路分开)。
   * @param {object} session 会话(取 seq 作 through)。
   * @param {{tasks: Array<object>}} board 当前板(每次都现算,不发陈旧文本)。
   * @param {{due: Array<object>, waiting: Array<object>}} review reviewNow 的快照。
   * @returns {object|undefined} 冻结的用户消息;没有等模型条目时 undefined。
   */
  function buildReviewMessage(session, board, review) {
    const text = reviewReminderText(review.due, review.waiting, board)
    if (text.length === 0) return undefined
    const through = typeof session?.seq === 'number' ? session.seq : 0
    return createUserMessage({
      content: [{ type: 'text', text: clipNotice(text) }],
      source: {
        kind: PUSH_KIND,
        form: 'notice',
        summary: noticeSummary([], review.due, review.waiting),
        through,
      },
    })
  }

  /**
   * 把一条**被抑制**的收口提醒放进待发队列(第二十轮,2026-12-01)。
   *
   * ## 为什么要有这个队列:P1「抑制即丢弃」
   * pushReview 的按条目闸门在"全部到期条目名下还有子代理在跑"时会 `return {pushed:false}`。
   * 而本插件只订阅了 agent/status / agent/pre-step / agent/disposed 三个事件,**从来没有订阅子代理结束** ——
   * 子代理一跑完,这条提醒就永久消失了:再也不会有人因为"子代理结束"再看一眼看板。
   * 实测 2026-12-01 当天:due>0 的回合结束共 4 次,kind=taskboard-review 一条都没推。
   *
   * 现在改成:被抑制时把它排进这个队列,**下一次能推的时机**(子代理结束 / 会话再次变空闲)统一由
   * drainReviewQueue 重算并投递。队列只存"哪个会话欠一条提醒"+ 去重键,**不存消息正文** ——
   * 正文由 buildReviewMessage 在真正投递时按当时的板现造,绝不会发出陈旧文本。
   *
   * ⚠ **队列只在内存里,重启就丢**。这是有意的取舍:提醒说的是"看板里还有等模型的条目",
   * 而看板本身持久在会话日志里 —— 重启后第一条 agent/status(idle) 会重新判定一次,
   * 条件还成立就照常推。丢的只是"这条已经被抑制过一次"这个事实,不是提醒本身。
   *
   * @param {string} sessionId 会话 id。
   * @param {string} reason 被抑制的原因(排障用,也进日志)。
   * @param {string} dedupeKey 去重键(同一条提醒在 REVIEW_QUEUE_DEDUPE_MS 内只排一次)。
   * @returns {{queued: boolean, size: number, reason: string}} 结果(queued=false 表示去重命中/已满)。
   */
  function deferReview(sessionId, reason, dedupeKey) {
    if (sessionId.length === 0) return { queued: false, size: 0, reason: 'no-session' }
    const entry = reviewQueue.get(sessionId) ?? { keys: new Map(), size: 0 }
    const previous = entry.keys.get(dedupeKey)
    const at = now()
    if (previous !== undefined && at - previous < REVIEW_QUEUE_DEDUPE_MS) {
      logInject({ kind: PUSH_KIND, delivered: false, through: 'queue', reason: 'deferred-dedupe: ' + reason, dedupeKey })
      return { queued: false, size: entry.size, reason: 'deferred-dedupe' }
    }
    entry.keys.set(dedupeKey, at)
    // 上限:丢最旧的那条(不丢刚排进来的这条 —— 它代表最新的看板状态)
    while (entry.keys.size > REVIEW_QUEUE_LIMIT) {
      const oldest = entry.keys.keys().next()
      if (oldest.done === true) break
      entry.keys.delete(oldest.value)
      logInject({ kind: PUSH_KIND, delivered: false, through: 'queue', reason: 'queue-dropped', droppedKey: oldest.value })
    }
    entry.size = entry.keys.size
    reviewQueue.set(sessionId, entry)
    logInject({ kind: PUSH_KIND, delivered: false, through: 'queue', reason: 'deferred: ' + reason, dedupeKey, queueSize: entry.size })
    return { queued: true, size: entry.size, reason: 'deferred' }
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
   * **下一次能推的时机**的统一入口:先把欠的队列清掉,再走一遍正常判定。
   *
   * 调用点有两个:①agent/status 变 idle(原有);②**subagent/end**(第二十轮新增 ——
   * 这正是原来缺的那一半:子代理跑完时把它自己关上的那道闸重新打开)。
   *
   * 顺序是有讲究的:队列里的"欠账"只是一个**触发信号**,不是待发正文 ——
   * pushReview 每次都按当下的板重算,所以队列非空时直接清队列 + 照常判定即可;
   * 判定通过就发一条最新的,不通过(比如还有别的子代理在跑)就再排一次。
   *
   * @param {object} session 会话。
   * @param {{get?: Function, list?: Function}} [agents] 宿主 agents 注册表。
   * @param {object} [subagents] 宿主 subagents 服务。
   * @returns {Promise<{pushed: boolean, reason: string, message?: object}>} 结果。
   */
  async function drainReviewQueue(session, agents, subagents) {
    const id = typeof session?.id === 'string' ? session.id : ''
    if (id.length === 0) return { pushed: false, reason: 'no-session' }
    const pending = queuedReviewCount(id)
    if (pending > 0) {
      clearReviewQueue(id)
      logInject({ kind: PUSH_KIND, delivered: false, through: 'queue', reason: 'draining', queued: pending })
    }
    return await pushReview(session, agents, subagents)
  }

  /**
   * 推送一条收口提醒 —— 2026-12-15 起按条目粒度(只提醒名下没有在跑子代理的到期条目)。
   *
   * 流程:
   *   1. 先过不依赖子代理的闸:主会话 idle、reviewNow(board).due 非空。
   *   2. 调 runningTaskIdsOf 查 durable subagentCatalog,得到「名下还有子代理在跑」的 taskId 集合 —— 旧 label 归属
   *      与任务记录 assignedAgents 里当前 running 的代理取并集(第三十轮,方案3)。
   *   3. reviewGate 按条目过滤:due 里只留下 runningTaskIds 不含的条目;blocked 是暂缓的其余到期条目。
   *      只要还有一条到期条目可提醒就推;全部到期条目被压 ⇒ reason 'subagent-running' 入队等待重算。
   *   4. 正文由 reviewReminderText(due=过滤后的条目) 现造,只列本次到期的条目。
   *
   * 循环语义(用户 2026-11-25 明确,2026-12-15 续):只要还有到期条目就继续推 —— 推一条 → 会话被唤醒 →
   * 模型干活 → 本轮结束(agent/status 变 idle)→ 再判一次 → 还有到期条目就再推。**没有**次数上限、
   * **没有**「看板没变就不推」的抑制,也**没有**条目级「已提醒」记忆。唯一的去重是 hasQueuedReminder:
   * inbox 里已有一条未消费的提醒时不再叠第二条(同一时刻的竞态保护);消费掉之后同一状态照常再推。
   *
   * 被闸拦下(agent-not-idle / 全部到期条目 subagent-running)的提醒进 deferReview 待发队列,
   * 等 subagent/end 或下一次 idle 时由 drainReviewQueue 重算并投递。nothing-due / no-session 不排队。
   *
   * @param {object} session 会话。
   * @param {{get?: Function, list?: Function}} [agents] 宿主 agents 注册表。
   * @param {object} [subagents] 宿主 subagents 服务。
   * @returns {Promise<{pushed: boolean, reason: string, message?: object, blockedTaskIds?: string[]}>} 结果;
   *   blockedTaskIds 只列因名下还有子代理在跑而暂缓的到期条目。
   */
  async function pushReview(session, agents, subagents) {
    const id = typeof session?.id === 'string' ? session.id : ''
    if (id.length === 0) return { pushed: false, reason: 'no-session' }
    const agent = typeof agents?.get === 'function' ? agents.get(id) : undefined
    const board = boardOf(session)
    // 先做不需要异步查子代理清单的闸(a/b);不空闲或没有到期条目就别去查树。
    const precheck = reviewGate(agent, board)
    if (precheck.ok !== true) {
      if (precheck.reason === 'agent-not-idle') deferReview(id, precheck.reason, 'gate:' + precheck.reason)
      else logInject({ kind: PUSH_KIND, delivered: false, through: 'none', reason: precheck.reason })
      return { pushed: false, reason: precheck.reason }
    }
    // 按条目看名下子代理:旧 label [taskId=…] ∪ 任务 assignedAgents 里当前 running 的代理(第三十轮,方案3)。
    const runningTaskIds = await runningTaskIdsOf(subagents, id, agents, board)
    const gate = reviewGate(agent, board, runningTaskIds)
    const blockedTaskIds = gate.blocked.map((item) => item.taskId)
    if (gate.ok !== true) {
      if (gate.reason === 'subagent-running' || gate.reason === 'agent-not-idle') {
        deferReview(id, gate.reason, 'gate:' + gate.reason)
      } else {
        logInject({ kind: PUSH_KIND, delivered: false, through: 'none', reason: gate.reason })
      }
      return { pushed: false, reason: gate.reason, ...(blockedTaskIds.length > 0 ? { blockedTaskIds } : {}) }
    }
    // 补查期间相位可能变了(会话被抓起来跑),再看一眼 a,别在 running 时插队
    if (agent.status !== 'idle') {
      deferReview(id, 'agent-not-idle', 'gate:agent-not-idle')
      return { pushed: false, reason: 'agent-not-idle', ...(blockedTaskIds.length > 0 ? { blockedTaskIds } : {}) }
    }
    if (hasQueuedReminder(agent)) {
      logInject({ kind: PUSH_KIND, delivered: false, through: 'followup', reason: 'already-queued' })
      return { pushed: false, reason: 'already-queued', ...(blockedTaskIds.length > 0 ? { blockedTaskIds } : {}) }
    }
    const message = buildReviewMessage(session, board, gate)
    if (message === undefined) return { pushed: false, reason: 'empty' }
    try {
      // followup = 排队到下一轮并唤醒 driver(dsh-agent-loop 的 followup → send(input, 'next-turn', true));
      // steer 是"下一步就插话",这里要的是"这一轮结束后起新的一轮",所以用 followup。
      agent.followup(message)
      clearReviewQueue(id)
      logInject({
        kind: PUSH_KIND,
        delivered: true,
        through: 'followup',
        reason: 'ok',
        messageId: message.id,
        due: gate.due.length,
        taskIds: gate.due.map((item) => item.taskId),
        ...(blockedTaskIds.length > 0 ? { blockedTaskIds } : {}),
      })
      return { pushed: true, reason: 'ok', message, ...(blockedTaskIds.length > 0 ? { blockedTaskIds } : {}) }
    } catch (error) {
      logger?.warn?.('[taskboard] 收口提醒推送失败:' + String(error?.message ?? error))
      deferReview(id, 'followup-failed', 'fail:' + String(error?.message ?? error).slice(0, 60))
      return { pushed: false, reason: 'followup-failed' }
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
   * 回执里的 `tasks`:只放**本次写入涉及的那一条**任务(第二十八轮,2026-12-13)。
   *
   * 为什么不回整块板:一次 upsert 只动一条任务,整块板的信息由 `summary` 末行(任务 / 子任务 / 未决计数)
   * 与 `taskboard_list` 负责;实测 5 个任务 77 个子任务时,整块板占回执 98% 的字节(17135 B 里 16768 B),
   * 而模型真正要看的是 `summary` 与 `taskId`。三档回执(created / updated / unchanged)用同一个口径,
   * 调用方按 `taskId` 或 `tasks[0].id` 都能定位这条任务。
   *
   * @param {object} [task] 本次写入涉及的任务(没有就给空数组)。
   * @returns {Array<object>} 0 或 1 个 element 的任务视图。
   */
  function receiptTasks(task) {
    return task === undefined || task === null ? [] : [taskView(task)]
  }

  /**
   * 工具回执:**完整结构**那一版(新建任务专用)。
   *
   * 为什么只留给新建:用户得看见"建成了什么"(每条子任务、每条待决策项、产物),否则
   * 下一次调用无从下手;更新时再全量列出来,只会把唯一改动的那一条淹没(见 updatedReceipt)。
   * 这里的"完整结构"说的是 `summary` 里的逐条明细;`tasks` 与其它两档一样只带这一条(见 receiptTasks)。
   *
   * @param {string} summary 一句话结果。
   * @param {{tasks: Array<object>}} board 变更后的板。
   * @param {object} [focusTask] 本次改动的任务(有就附上逐子任务明细)。
   * @returns {object} 符合 TOOL_OUTPUT_SCHEMA 的值。
   */
  function receipt(summary, board, focusTask) {
    const lines = [summary + ' ' + describeBoard(board)]
    if (focusTask !== undefined && focusTask !== null) lines.push(...describeTaskLines(focusTask))
    return { summary: lines.join('\n'), tasks: receiptTasks(focusTask) }
  }

  /**
   * 更新回执(第二十五轮):**只报本次实际改了什么** + 任务级一行摘要 + 看板一行合计。
   *
   * 形状:
   *   已更新任务「…」[t-1-4646] · 进行中 · 子任务 48/49 · 未决 1
   *     ✎ 子任务 s-1-0598（…）:产物 +1(X:\fixtures\nightly-notes-1210.md)
   *     任务看板:共 30 个(进行中 1 / 挂起 2 / 完成 27),子任务 167,未决 2 项
   *
   * 看板那一行留着:工具描述承诺"条数超过上限时回执会写明另有 N 条未显示",那是全局信息,
   * 只占一行;任务级摘要里给的是"这条现在什么样",两行合起来才够判断下一步。
   * `tasks` 只带这一条(第二十八轮;整块板要看用 taskboard_list)。
   *
   * @param {object} result upsertTask 的返回值(带 task / board / matchedBy / reopened / revived / voided*).
   * @param {object|undefined} previous 变更前的任务(写之前那块板上按 id 取到的那条)。
   * @returns {object} 符合 TOOL_OUTPUT_SCHEMA 的值。
   */
  function updatedReceipt(result, previous) {
    const task = result.task
    const note = result.matchedBy === 'title' ? '(按标题命中同一条)' : ''
    const lines = ['已更新任务「' + task.title + '」[' + task.id + ']' + note + taskMetricsText(task)]
    lines.push(...describeTaskChanges(previous, task))
    if (lines.length === 1) lines.push('  · 本次没有可展示的字段差异(记录时间已推进)')
    // 引擎顺手改的状态与条目单独说一句:它们没写在参数里,但确实是这次写入的实际后果
    if (result.reopened) lines.push('  · 新增了未答项或进行中的子任务,状态已从完成退回进行中')
    if (result.revived) lines.push('  · 被作废的待决策项正是某条挂起理由,相关条目已放回进行中')
    if (result.voidedCompleted > 0) lines.push('  · 挂起理由已失效的 ' + result.voidedCompleted + ' 条子任务按完成算')
    else if (result.voidedRevived > 0) lines.push('  · 挂起理由已失效的 ' + result.voidedRevived + ' 条子任务已放回进行中')
    lines.push(describeBoard(result.board))
    return { summary: lines.join('\n'), tasks: receiptTasks(task) }
  }

  /**
   * 幂等重放的回执(第二十五轮):**明说没有实际变更**,不列任何明细。
   *
   * 重复提交同一份内容时 upsertTask 返回 action:'unchanged' 且不写记录、不推进 updatedAt;
   * 回执原来是"没有变化 + 整条明细",明细恰恰是最容易让人误以为"又改了一遍"的部分。
   *
   * @param {object} result upsertTask 的返回值(action 必须是 'unchanged')。
   * @returns {object} 符合 TOOL_OUTPUT_SCHEMA 的值。
   */
  function unchangedReceipt(result) {
    const task = result.task
    const note = result.matchedBy === 'title' ? '(按标题命中同一条)' : ''
    const lines = [
      '没有实际变更:「' + task.title + '」[' + task.id + ']' + note + taskMetricsText(task)
        + '(幂等重放:内容与写入前完全一致,未推进更新时间)',
      describeBoard(result.board),
    ]
    return { summary: lines.join('\n'), tasks: receiptTasks(task) }
  }

  const upsertTool = {
    name: TOOL_UPSERT,
    description: '维护「任务」页看板(会话视图顶部第四个标签页;与协调者的 task_board 待办板无关,别混用)。'
      + '同一件事就是同一条任务:先 taskboard_list,有同一条就带 id 更新;不带 id 时按标题命中同一条。'
      + '改标题必须带 id:不带 id 且标题对不上任何任务(或与已有任务几乎同名)会被拒并给出该带的 id,不会静默新建重复任务。'
      + '参数有错会一次列全(不用改一个试一次)。'
      + '调用时机:①新事 → 给 title 与 addSubtasks:[{line}];②子任务变了 → 带 id,updateSubtasks:[{id, status}];'
      + '③要用户拍板 → addDecisions:[{title, description?, subtaskId 或 subtaskRef, options}],同一次调用里新建的子任务写 ref,决策项用 subtaskRef 指回,不必先 list 回读;'
      + 'description 写"为什么需要他决定 + 背景/影响"(用户只看卡片,不翻会话正文;省略也行);④收尾 → 带 id,status:"done"。'
      + '状态只有 doing 进行中 / suspended 挂起 / done 完成,由你设置;用户可以在页面点「归档」(置 done,带未完成项时确认后可越过闸门),但不能改回 doing 或任选状态。'
      + '挂起必须给理由(否则被拒):suspend:{kind:"decision", decisionId} 指一条还没答的待决策项,'
      + '或 suspend:{kind:"infeasible", reason} 写为什么做不下去;子任务挂起时 suspend 写在那个子任务对象里。'
      + '闸门:子任务置 done 时它身上不能有未答项;任务置 done 时要求所有子任务都 done、所有决策项都已答,否则被拒并回清单。'
      + '挂起理由已失效(它指的决策项已答或已作废)的子任务不算"没完成":收尾时直接按完成算,其余写入放回进行中;'
      + '理由还挂着一条未答项的、或 kind:"infeasible" 的挂起,照旧拦住。'
      + '写完文件就把路径登记进这条子任务的 artifacts:[{path, note}](最多 ' + MAX_ARTIFACTS + ' 条;给了就整体替换,[] 清空);收口时产物可以为空。'
      + '还有「等模型」的 doing 条目、且该条目名下没有仍在跑的子代理、你这一轮已经停下时,会收到一条收口提醒;'
      + '为任务派子代理时,在 subagent 调用里传 taskId(任务 id,不是子任务 id),该任务的提醒就会等这些子代理都停下;不传就不压任何任务。'
      + '原生 send_message 续跑老代理(或让旧代理改做别的任务)时,label 仍是首次创建时的旧 [taskId=…]:派活前先用 taskboard_assign_agents 把该代理指派到这次真正要做的任务;名单里的代理在 running 时该任务不催,停下后若仍 doing 且等模型会恢复提醒。同一代理同一时刻只挂正在做的那件事,完成/改派后解绑(mode:"remove")或用 mode:"set" 整体替换。'
      + '提醒会一直推到你走完三条出口之一(挂待决策项交回用户/改挂起/标完成);都卡在等用户或全挂起/完成时不来(别停在 doing)。'
      + '任务额度只计未完成任务(进行中 / 挂起,上限 ' + MAX_TASKS + ' 条):已完成 / 已归档(done)是历史,不占额度、不挡新增,可用 taskboard_list 的 history / all 查;未完成任务满额时新增或退回活跃会被拒并说明原因。'
      + '被上限挡下的条目,回执与提醒会写明「另有 N 条未显示」。'
      + '回执只报**本次实际变动**的子任务 / 待决策项(带 id 与完整选项),任务级只给一行摘要(标题 / 状态 / 子任务完成数 / 未决数),末尾一行看板合计;'
      + '没有实际变动(幂等重放)时明说「没有实际变更」。新建任务仍给完整结构;要某条任务的全量明细用 taskboard_list(taskId)。'
      + '用户也能在页面上挂起(理由必填),被用户挂起的条目不要自己改回进行中。'
      + '待决策项只能由用户在页面上作答:你只写 title / options / description / subtaskId,不要写 status / conclusion;'
      + '只有一种例外:某项已作废/过时(选项不再适用)时,用 dismissDecisions:[{id, reason}] 把它标为完成 —— '
      + '这会记成「模型作废」(settledBy:"model"),不算替用户作答;未答项仍然阻塞子任务 done。'
      + '旧写法(仍完全可用,看到回执提示再改):subtasks / decisions 两个键按老规则收 —— '
      + 'subtasks 按有没有 id 自动判断建还是改;decisions:[{text, subtaskId, options, detail?}] 新建、{id, text, options} 改已有项、{id, dismiss:{reason}} 标作废。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        title: { type: 'string', description: '任务标题,一句话说清要做什么(≤100 字)。新建时必填;不带 id 时用它找同一条任务。' },
        status: {
          type: 'string',
          enum: TASK_STATUSES,
          description: 'doing 进行中 / suspended 挂起 / done 完成(旧档位 todo / blocked / shelved 已取消)。置 suspended 时必须同时给 suspend。',
        },
        suspend: SUSPEND_PARAM_SCHEMA,
        addSubtasks: {
          type: 'array',
          items: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  line: { type: 'string', description: '一句话解释:这条子任务是什么(必填)。' },
                  status: { type: 'string', enum: SUBTASK_STATUSES, description: 'doing / suspended / done;新建时默认 doing。置 suspended 时必须同时给 suspend。' },
                  suspend: SUSPEND_PARAM_SCHEMA,
                  artifacts: ARTIFACTS_PARAM_SCHEMA,
                  ref: { type: 'string', description: '本次调用内的临时引用名(如 "s1"):给 addDecisions 的 subtaskRef 指回,省一次 list 回读;不落记录。' },
                },
                required: ['line'],
              },
            ],
          },
          description: '新建子任务(每项必须带 line):字符串 = 一句话的新子任务;按 line 命中已有子任务时不重复建(只认 trim 后完全相等:差一个字就静默新建一条,要改已有那条请用 updateSubtasks + id)。最多 ' + MAX_SUBTASKS + ' 条。',
        },
        updateSubtasks: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', description: '已有子任务的 id(必填),形如 s-1-9027:写在 taskboard_list 与 taskboard_upsert 回执的子任务行尾,即那里的 [id: …]。' },
              line: { type: 'string', description: '改一句话解释(可选)。' },
              status: { type: 'string', enum: SUBTASK_STATUSES, description: '改成 doing / suspended / done;置 suspended 时必须同时给 suspend。' },
              suspend: SUSPEND_PARAM_SCHEMA,
              artifacts: ARTIFACTS_PARAM_SCHEMA,
              ref: { type: 'string', description: '可选临时引用名(同 addSubtasks 的 ref),给同一次调用的 addDecisions.subtaskRef 指回这条已有子任务。' },
            },
            required: ['id'],
          },
          description: '改已有子任务(每项必须带 id):只写要改的键,{id, status:"done"} 就够了;最多 ' + MAX_SUBTASKS + ' 条。',
        },
        addDecisions: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              title: { type: 'string', description: '要用户拍板的那一句话(问题本身)。' },
              description: {
                type: 'string',
                description: '背景说明(可选,≤' + MAX_DECISION_DETAIL_BYTES + ' 字节):为什么要他做这个决定、背景/影响是什么;'
                  + '写成用户不用翻正文就能判断的两三句。省略 = 不显示背景。',
              },
              subtaskId: { type: 'string', description: '挂在哪个子任务上(已有子任务的 id);与 subtaskRef 二选一。' },
              subtaskRef: { type: 'string', description: '与 subtaskId 二选一:指向同一次调用里 addSubtasks / updateSubtasks 写的 ref(新建子任务时用)。' },
              options: OPTIONS_PARAM_SCHEMA,
            },
            required: ['title'],
          },
          description: '新建待决策项:title 是问题、description 是背景;挂到子任务用 subtaskId 或 subtaskRef。'
            + '不能写 status / conclusion(作答只在页面);最多 ' + MAX_DECISIONS + ' 条。',
        },
        dismissDecisions: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              id: { type: 'string', description: '要标作废的那条待决策项的 id。' },
              reason: { type: 'string', description: '为什么这项已作废/过时(必填,会写进 conclusion),例:选项里的第三页已取消。' },
            },
            required: ['id', 'reason'],
          },
          description: '把已作废/过时的未答项标为完成(settledBy:"model",不是替用户作答);未答闸门照旧拦。最多 ' + MAX_DECISIONS + ' 条。',
        },
        subtasks: {
          type: 'array',
          items: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string', description: '已有子任务的 id(改状态/改一句话);省略则按 line 匹配或新建。' },
                  line: { type: 'string', description: '一句话解释:这条子任务是什么(新建时必填)。' },
                  status: { type: 'string', enum: SUBTASK_STATUSES, description: 'doing / suspended / done;新建时默认 doing。置 suspended 时必须同时给 suspend。' },
                  suspend: SUSPEND_PARAM_SCHEMA,
                  artifacts: ARTIFACTS_PARAM_SCHEMA,
                  ref: { type: 'string', description: '可选临时引用名(同 addSubtasks 的 ref)。' },
                },
              },
            ],
          },
          description: '【旧写法,将弃用】建与改混在一个键里:字符串 = 新建一条进行中的;对象带 id 就改、不带 id 按 line 新建或匹配(只认 trim 后完全相等,不相等会静默新建一条)。'
            + '建议改用 addSubtasks / updateSubtasks(两者可同时出现在一次调用里);最多 ' + MAX_SUBTASKS + ' 条。',
        },
        decisions: {
          type: 'array',
          items: {
            anyOf: [
              { type: 'string' },
              {
                type: 'object',
                additionalProperties: false,
                properties: {
                  id: { type: 'string', description: '已有待决策项的 id(只改文本/选项/背景;标作废时必填)。' },
                  text: { type: 'string', description: '要用户拍板的那一句话(问题本身;也可写 title)。' },
                  detail: {
                    type: 'string',
                    description: '背景说明(可选,≤' + MAX_DECISION_DETAIL_BYTES + ' 字节):为什么要他做这个决定、背景/影响是什么;'
                      + '写成用户不用翻正文就能判断的两三句。省略 = 不显示背景;给空串 = 清空已有背景。',
                  },
                  subtaskId: { type: 'string', description: '挂在哪个子任务上:新建项必填,填已有子任务 id(形如 s-1-9027,见回执子任务行尾的 [id: …]);subtaskRef 只在同一次调用内有效,跨调用只能给这个 id。' },
                  subtaskRef: { type: 'string', description: '可选:指向同一次调用里子任务的 ref(代替 subtaskId,不用先 list)。' },
                  dismiss: {
                    type: 'object',
                    additionalProperties: false,
                    description: '把这条已有待决策项标为完成(仅用于选项已不适用/已过时);只带 id + dismiss,不要同时写 text / options / subtaskId;不算替用户作答。',
                    properties: {
                      reason: { type: 'string', description: '为什么这项已作废/过时(必填,会写进 conclusion),例:选项里的第三页已取消。' },
                    },
                    required: ['reason'],
                  },
                  options: OPTIONS_PARAM_SCHEMA,
                },
              },
            ],
          },
          description: '【旧写法,将弃用】要用户拍板的问题:新建项必须带 subtaskId(或同一次调用的 subtaskRef);不能写 status / conclusion。'
            + '每项可带 detail 写背景(为什么需要他决定、背景/影响;省略也行)。'
            + '已有某项已作废/过时时用 {id, dismiss:{reason}} 标为完成(settledBy:"model",不是替用户作答);最多 ' + MAX_DECISIONS + ' 条。'
            + '本键继续支持 {text, subtaskId, options, detail?} 这套写法;建议改用 addDecisions / dismissDecisions。',
        },
        id: { type: 'string', description: '已有任务的 id(精确更新;放在参数列表最后);省略则按 title 匹配同一条任务,匹配不到才新建。' },
      },
      required: [],
    },
    output: {
      schema: TOOL_OUTPUT_SCHEMA,
      /**
       * @param {object} _args 本次参数(未用到)。
       * @param {object} value receipt() 的返回值。
       * @returns {Array<{type: string, text: string}>} 落进会话历史的内容。
       */
      render(_args, value) {
        return [{ type: 'text', text: value.summary }]
      },
    },
    /**
     * @param {unknown} rawArgs 模型给的参数。
     * @param {{agent?: {session?: object}}} exec 工具执行上下文。
     * @returns {Promise<object>} receipt() 的返回值。
     * @throws {Error} 参数非法、没有所属会话或 id 不存在。
     */
    async execute(rawArgs, exec) {
      const args = validateUpsert(rawArgs)
      const session = exec?.agent?.session
      if (session === undefined || session === null) throw new Error(TOOL_UPSERT + ' 需要属于一条 agent 会话')
      // 用了旧键(subtasks / decisions)就在回执末尾提一句,每会话只提一次
      const hint = deprecationHint(session, args.legacyKeys)
      const board = boardOf(session)
      // 第二十二轮第二批:没给 id 时先拦"改标题变成新建"的两种形状(见 requireIdForUpdate)
      requireIdForUpdate(board, args)
      const result = upsertTask(board, { ...args, at: now(), source: 'model' })
      if (result.action === 'unchanged') {
        // 重复提交幂等:内容没变就不写记录、不推进 updatedAt;回执只说明这点,不列明细
        const viewed = unchangedReceipt(result)
        return {
          ...viewed,
          summary: viewed.summary + hint,
          action: 'unchanged',
          taskId: result.task.id,
        }
      }
      commit(session, result.board)
      // 第二十五轮:回执按"写入前后对比"只报实际变动 —— 先留下写之前那条(新建时没有)
      const previous = result.created ? undefined : board.tasks.find((item) => item.id === result.task.id)
      const viewed = result.created
        // 新建:完整结构照旧(用户得看见建成了什么)
        ? receipt('已新建任务「' + result.task.title + '」(' + result.task.id + ')。', result.board, result.task)
        : updatedReceipt(result, previous)
      return { ...viewed, summary: viewed.summary + hint, action: result.action, taskId: result.task.id }
    },
  }

  const listTool = {
    name: TOOL_LIST,
    description: '读当前会话的「任务」看板。默认每条任务只给一行摘要(标题、状态、子任务完成数如 3/6、未决数、产物数),省上下文;'
      + '要子任务明细 / 决策项 / 产物 / 用户原文,加 verbose:true,或给 taskId 只读那一条(默认全量明细;再加 verbose:false 只要一行摘要 + 未决项)。'
      + '默认只返回活跃任务(doing 进行中 / suspended 挂起),已完成的(done)整条不出现;'
      + '查已完成的用 scope:"history"(新的在前,默认 20 条,limit 最大 ' + MAX_LIST_LIMIT + '),scope:"all" 全要。'
      + '任务额度只计未完成任务(上限 ' + MAX_TASKS + ' 条),已完成 / 已归档(done)不占额度,历史条数不受该额度限制。'
      + '给了 taskId 就只读那一条:无视 scope,已完成的任务也照样返回。'
      + '子任务行按显示顺序给出(待回答 → 进行中 → 挂起 → 完成,同组内新的在上);数组本身仍是创建序,下标不要拿来当顺序用。'
      + '子任务行尾的待决策项同样按显示顺序:未定(← 卡住)排在已定(← 已定)上面,组内仍是创建序。'
      + '子任务行尾的 [id: s-1-9027] 就是 subtaskId 要填的值(跨调用只能用它,subtaskRef 只在同一次调用内有效);决策项行尾的 [id: d-…] 是 decisionId。'
      + '任务行尾出现「指派代理:…」= 主会话为这条任务登记的在跑归属(taskboard_assign_agents);它与旧 label 关联取并集,不影响任务状态与子任务。'
      + '什么时候调用:需要核对还剩什么没定、找回一条旧任务、或要拿 taskId / subtaskId / decisionId 时;不要每轮调。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        scope: {
          type: 'string',
          enum: LIST_SCOPES,
          description: '可选:active(默认,只进行中 / 挂起)/ history(只已完成,新的在前)/ all(全部,按创建序)。给 taskId 时本参数无效。',
        },
        limit: {
          type: 'integer',
          description: '可选:最多列几条,默认 ' + DEFAULT_LIST_LIMIT + ',上限 ' + MAX_LIST_LIMIT + '(超出报错)。给 taskId 时无效。',
        },
        taskId: { type: 'string', description: '可选:只读这一条任务(精确 id,来自回执或上一次 list);无视 scope,done 也返回。省略就按 scope 返回。' },
        verbose: { type: 'boolean', description: '可选:true 才给逐条明细(子任务 / 决策项 / 产物 / 正文);默认每条任务只给一行摘要。给 taskId 时:省略或 true = 全量明细,false = 只给一行摘要 + 未决项(带选项与 id)。' },
      },
      required: [],
    },
    output: {
      schema: TOOL_OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: value.summary }]
      },
    },
    /**
     * @param {{taskId?: string, scope?: string, limit?: number}} rawArgs 见 validateListArgs。
     * @param {{agent?: {session?: object}}} exec 工具执行上下文。
     * @returns {Promise<object>} receipt() 的返回值(tasks 只含本次范围、本次条数内的任务)。
     * @throws {Error} 参数非法、没有所属会话,或 taskId 指向的任务不存在。
     */
    async execute(rawArgs, exec) {
      const args = validateListArgs(rawArgs)
      const session = exec?.agent?.session
      if (session === undefined || session === null) throw new Error(TOOL_LIST + ' 需要属于一条 agent 会话')
      const board = boardOf(session)
      if (args.taskId !== undefined) {
        // 第十五轮:只读一条 —— 调用方常常只要"刚才那条任务现在卡在哪",全量读白付上下文
        // 第二十二轮:这条路径**无条件返回**,不看 scope、不看状态 —— 否则复核一条已完成任务就查不到了
        const task = board.tasks.find((item) => item.id === args.taskId)
        if (task === undefined) {
          const choices = board.tasks.map((item) => item.id + '「' + item.title + '」').join('、')
          throw new Error('没有这个任务:' + args.taskId + (choices.length === 0 ? '(看板是空的)' : '(现有:' + choices + ')'))
        }
        // 第二十五轮:显式 verbose:false = 只要"一行摘要 + 未决项";省略或 true 仍给全量明细
        const lines = ['只读你指定的这一条(看板共 ' + board.tasks.length + ' 条,其中未完成任务 ' + activeTaskCountOf(board) + '/' + MAX_TASKS + '):',
          ...(args.verbose === false ? describeTaskBriefLines(task) : describeTaskLines(task))]
        return { summary: lines.join('\n'), tasks: [taskView(task)], taskId: task.id }
      }
      const counts = summarize(board)
      const doing = doingCountOf(board)
      const waiters = waiterCountsOf(board)
      const lines = [describeBoard(board) + (counts.openDecisions > 0 ? ',有 ' + counts.openDecisions + ' 项等用户拍板。' : ',没有未决项。')]
      const obsolete = board.tasks.reduce((sum, task) => sum + task.decisions.filter((item) => item.settledBy === 'model').length, 0)
      if (obsolete > 0) lines.push('另有 ' + obsolete + ' 项由模型标作废(settledBy:"model",选项已不适用),不算替用户作答。')
      // 2026-11-25:溢出必须可见 —— 被上限挡下的条目在这里点名,不允许再静默消失
      const overflowed = overflowText(board)
      if (overflowed.length > 0) {
        // 2026-12-17:额度只计未完成任务 —— 再叫用户去收已完成/已挂起是错的:已完成的不占额度、收它腾不出位置,挂起照旧占额度
        const hidden = overflowOf(board)
        lines.push(overflowed + (hidden.tasks > 0
          ? '。看板里看不到它们;请先完成或删除一些未完成任务(已完成/已归档不占额度),腾出额度后再新增。'
          : '。看板里看不到它们,先按上面的上限收掉超出的条目再新增。'))
      }
      if (doing > 0 && args.scope !== 'history') {
        lines.push('还有 ' + doing + ' 处进行中(等模型 ' + waiters.model + ' / 等用户 ' + waiters.user
          + ');只有「等模型」的条目会在你停下来时收到收口提醒,全在等用户时不提醒。')
      }
      // 第二十二轮:返回哪些任务只由 selectListTasks 决定(范围一句话与明细一起给,见 describeListLines)
      const selection = selectListTasks(board, { scope: args.scope, limit: args.limit })
      lines.push(...describeListLines(selection, { verbose: args.verbose === true }))
      return { summary: lines.join('\n'), tasks: selection.tasks.map(taskView) }
    },
  }

  /**
   * 第三十轮(2026-12-17,方案3):taskboard_assign_agents —— 给任务条目持久保存「指派代理」名单。
   *
   * 为什么要有这个工具:原生 send_message 续跑老代理时 label 不变,旧 [taskId=…] 只认首次创建的任务;
   * 名单是主会话显式声明的归属,收口提醒判定时与旧 label 取并集。只存元数据,不启动/唤醒/中断任何代理,
   * 也不改任务状态与子任务。仅主会话可调用(子代理会话在 execute 里被拒;taskboard 插件也只挂在协调者预设)。
   */
  const assignTool = {
    name: TOOL_ASSIGN,
    description: '给任务条目保存「指派代理」名单(随任务记录持久保存,重启 / 投影重建后仍在)。'
      + '提醒判定:名单里任一代理当前在 running(名字与 list_agents 里显示的完全相同),该任务就算有人在做,不会被收口提醒催;代理停下后若任务仍 doing 且等模型,恢复提醒。'
      + '它与 subagent 调用里传 taskId 写进 label 的旧关联取并集,不替换旧逻辑。'
      + '怎么用:①启动或续跑任何子代理去做某任务之前(包括用 send_message 唤醒老代理、或让旧代理改做新任务),先调用本工具把它指派到对应任务;②同一代理同一时刻只应指派给正在做的那件事;③代理完成、被改派或不再需要它压住提醒时,及时解绑 —— 整体换人 / 清空用默认 mode:"set" + agents(清空传 []),只追加用 mode:"add",只摘掉某个代理用 mode:"remove"。'
      + '这是显式登记:忘了绑定仍会被照常催;忘了解绑会在该代理再次 running 时错误压住任务;一个代理同时留在多个条目的名单里且 running 时这些条目都会被压住(分不清它此刻在做哪件),所以换任务务必先从旧条目摘掉。'
      + '只登记归属:不启动、不唤醒、不中断任何代理,也不改任务状态 / 子任务。只对主会话开放,子代理不能调用。'
      + '名字照抄 list_agents 里显示的原样小写名(如 helper-1;嵌套写 a/b;历史上无名的代理显示的是 Session id),不要填 lead、不要自己造别名;最多 ' + MAX_ASSIGNED_AGENTS + ' 个,每个 ≤' + MAX_ASSIGNED_AGENT_NAME_CHARS + ' 字符。'
      + '参数:{taskId:任务 id(必填,形如 t-1-9027,不是子任务 id), agents:[代理名…], mode?: "set"(默认,整体替换;[] 清空)| "add"(追加)| "remove"(移除)}。回执给更新后的完整名单。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        taskId: { type: 'string', description: '任务 id(必填),形如 t-1-9027,来自 taskboard_list 或回执;不是子任务 id。' },
        agents: { type: 'array', items: { type: 'string' }, description: '代理名列表(照抄 list_agents 里显示的名字,如 helper-1 或 a/b;历史上无名的填 Session id)。set: 目标名单,[] = 清空;add: 要追加的名字;remove: 要移除的名字。最多 ' + MAX_ASSIGNED_AGENTS + ' 个,每个 ≤' + MAX_ASSIGNED_AGENT_NAME_CHARS + ' 字符;不含 lead。' },
        mode: { type: 'string', enum: AGENT_ASSIGN_MODES, description: '可选:set(默认)= 整体替换为 agents;add = 在当前名单上追加;remove = 从名单移除。' },
      },
      required: ['taskId', 'agents'],
    },
    output: {
      schema: ASSIGN_OUTPUT_SCHEMA,
      render(_args, value) {
        return [{ type: 'text', text: value.summary }]
      },
    },
    /**
     * @param {unknown} rawArgs 模型给的参数:{taskId, agents, mode?}。
     * @param {{agent?: {session?: object}}} exec 工具执行上下文。
     * @returns {Promise<{summary: string, action: string, taskId: string, assignedAgents: string[]}>} 回执。
     * @throws {Error} 参数非法 / 没有所属会话 / 子代理调用 / 任务不存在或名单非法 / 写入失败。
     */
    async execute(rawArgs, exec) {
      const args = validateAssignArgs(rawArgs)
      const session = exec?.agent?.session
      if (session === undefined || session === null) throw new Error(TOOL_ASSIGN + ' 需要属于一条 agent 会话')
      // 技术兜底:白名单 / 预设挂载之外再按会话来源挡一层 —— 指派名单只该由主会话维护
      if (session.header?.origin === 'subagent') throw new Error(TOOL_ASSIGN + ' 只能由主会话调用;子代理不能修改任务的指派代理名单')
      const board = boardOf(session)
      // assignTaskAgents 先校验并算出新板,任何非法都抛在 commit 之前,不会写坏任务记录
      const result = assignTaskAgents(board, { taskId: args.taskId, agents: args.agents, mode: args.mode, at: now() })
      if (result.action !== 'unchanged') commit(session, result.board)
      const task = result.task
      const listText = result.assignedAgents.length > 0 ? result.assignedAgents.join(', ') : '(空)'
      const lines = []
      if (result.action === 'unchanged') lines.push('任务「' + task.title + '」[' + task.id + '] 的指派代理名单没有变化:' + listText + '。')
      else if (result.assignedAgents.length === 0) lines.push('已清空任务「' + task.title + '」[' + task.id + '] 的指派代理名单;该任务不再因指派名单被压住提醒(旧 label 关联照旧生效)。')
      else lines.push('已更新任务「' + task.title + '」[' + task.id + '] 的指派代理名单:' + listText + '。')
      lines.push('名单里任一代理在 running 时该任务不催收口;代理停下后若任务仍 doing 且等模型,恢复提醒。')
      if (result.assignedAgents.length > 0 && task.status !== 'doing') {
        lines.push('注意:该任务当前状态是「' + (STATUS_LABELS[task.status] || task.status) + '」,不会因收口提醒被催;名单照常保存,任务回到进行中后生效。')
      }
      if (result.assignedAgents.length > 0) lines.push('代理完成 / 改派后请及时解绑(mode:"remove" 或 mode:"set" 整体替换);同一代理同一时刻只应指派给正在做的这件事。')
      return { summary: lines.join('\n'), action: result.action, taskId: task.id, assignedAgents: [...result.assignedAgents] }
    },
  }

  /**
   * agent/pre-step:**只兜底"直接投递失败的用户改动"**(2026-11-25 起不再负责收口提醒)。
   *
   * 主路径是 HTTP 写通道里的 deliverNow(用户答完立即 steer 插话);只有会话没有活着的 Agent、
   * 或投递抛错时才走到这一路。同一条改动只会在 pending 里待一次,发出即清。
   *
   * 收口提醒已改为**独立推送**(见 pushReview):它在会话停下且存在到期条目时用 followup 起一轮,
   * 不再等下一次用户消息。这里若顺手再塞一条提醒,同一个条件会被投递两次,所以彻底剥离。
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
    if (message === undefined) {
      logInject({ kind: NOTICE_KIND, delivered: false, through: 'pre-step', reason: 'empty', changes: changes.length })
      return decision
    }
    const messages = Array.isArray(decision.messages) ? decision.messages : []
    const imageCount = noticeImageCount(changes)
    logInject({ kind: NOTICE_KIND, delivered: true, through: 'pre-step', reason: 'ok', messageId: message.id, changes: changes.length, ...(imageCount > 0 ? { images: imageCount } : {}) })
    return { ...decision, messages: [...messages, message] }
  }

  /**
   * 取图闸门(第八轮)。
   *
   * 为什么 GET 不能复用 checkPageRequest:图片是 <img src> 拉取的,浏览器不会带自定义请求头,
   * 也就带不了 x-taskboard-client。所以取图只做两件在浏览器里做得到的事:
   *   1. 同源判定:有 Sec-Fetch-Site 时必须是 same-origin / none;有 Origin 时必须同源;
   *   2. 引用自证:attachments.readImage(ref) 会拿 ref 里的 digest/尺寸/字节数与磁盘对象逐项核对,
   *      引用对不上就一个字节都不给(瞎猜拿不到别人的图)。
   * 真正的认证仍是连接层的签名 cookie —— 这条路由在认证之后才被调到。
   *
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
   * 从查询串折出一份图片引用(取图用);形状不对返回 undefined。
   * @param {URL} url 请求 URL。
   * @returns {{attachmentId: string, mediaType: string, bytes: number, width: number, height: number, name?: string}|undefined} 引用。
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
   * 图片附件通道(第八轮):POST 存图,GET 取图。
   *
   * POST ?sessionId=<id>&mediaType=<mime>&name=<显示名>,body 是**原始字节**(application/octet-stream):
   *   过 checkPageRequest(页面标记头 + 同源)后交给宿主的 ctx.attachments.saveImages ——
   *   规范化(8bit sRGB)、按 digest 内容寻址、去重、限格式/尺寸/字节都在宿主那一侧,
   *   本插件只加一条更紧的 8 MB 上限。回执 {ok, attachment:{...}} 就是任务记录里存的那几行引用。
   * GET ?attachmentId=&mediaType=&bytes=&width=&height=(&name=):
   *   回图片字节(private, max-age=1y, immutable;内容寻址 ⇒ 同一个 id 字节永不改变)。
   *
   * 为什么不让页面把 base64 塞进 create-task:那会让每次投影帧都背着图片走一遍。
   *
   * @param {Request} request 入站请求。
   * @param {{attachments?: object, logger?: object}} services 需要的宿主服务。
   * @returns {Promise<Response>} 二进制或 JSON 响应。
   */
  async function handleAttachment(request, services) {
    const url = new URL(request.url, 'http://127.0.0.1')
    const attachments = services?.attachments
    if (attachments === undefined || attachments === null) {
      services?.logger?.warn?.('[taskboard] 贴图不可用:ctx.get("attachments") 是空的(@deepseek-ai/dsh-attachment-local 没挂或不在本插件的服务作用域里)')
      return jsonResponse({
        ok: false,
        code: 'TASKBOARD_ATTACHMENT_UNAVAILABLE',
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
        const headers = {
          'content-type': ref.mediaType,
          'content-length': String(bytes.byteLength),
          'cache-control': 'private, max-age=31536000, immutable',
          'x-content-type-options': 'nosniff',
        }
        return new Response(request.method === 'HEAD' ? null : bytes, { status: 200, headers })
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : ''
        const status = code === 'ATTACHMENT_NOT_FOUND' ? 404 : code === 'ATTACHMENT_CORRUPT' ? 409 : 500
        services?.logger?.warn?.('[taskboard] 取图失败(' + (code || 'unknown') + '):' + String(error?.message ?? error))
        return new Response(code || 'attachment read failed', { status })
      }
    }
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'GET, HEAD, POST' } })
    const gate = checkPageRequest(request)
    if (gate.ok !== true) return jsonResponse({ ok: false, code: 'TASKBOARD_PAGE_ONLY', error: gate.reason }, 403)
    const mediaType = String(url.searchParams.get('mediaType') ?? '').trim().toLowerCase()
    const declared = Array.isArray(attachments.imageLimits?.mediaTypes) ? attachments.imageLimits.mediaTypes : IMAGE_MEDIA_TYPES
    if (!IMAGE_MEDIA_TYPES.includes(mediaType) || !declared.includes(mediaType)) {
      return jsonResponse({
        ok: false,
        code: 'TASKBOARD_IMAGE_TYPE_UNSUPPORTED',
        error: '图片格式不支持:' + (mediaType || '(空)') + ',只支持 ' + IMAGE_MEDIA_TYPES.join(' / '),
      }, 415)
    }
    // 廉价闸(第一段:只看不扣):会话桶 + 全局兜底桶。被拒的请求不占额度,所以"扣"放到校验全过之后。
    const buckets = uploadBuckets(url)
    const limited = peekUploadSlot(buckets.keys)
    if (limited.ok !== true) {
      return jsonResponse({
        ok: false,
        code: 'TASKBOARD_IMAGE_RATE_LIMITED',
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
      const tooLarge = error?.code === 'TASKBOARD_IMAGE_TOO_LARGE'
      return jsonResponse({
        ok: false,
        code: tooLarge ? 'TASKBOARD_IMAGE_TOO_LARGE' : 'TASKBOARD_IMAGE_READ_FAILED',
        error: tooLarge
          ? '图片超过 ' + Math.floor(limit / 1048576) + 'MB 上限'
          : '读取上传字节失败:' + String(error?.message ?? error),
      }, tooLarge ? 413 : 400)
    }
    if (data.byteLength === 0) return jsonResponse({ ok: false, code: 'TASKBOARD_IMAGE_EMPTY', error: '图片是空文件' }, 400)
    // 落盘前先按文件头认一次:后缀/声明类型与字节不符的,连 store 都不碰
    const sniffed = sniffImageMediaType(data)
    if (sniffed.length === 0) {
      return jsonResponse({
        ok: false,
        code: 'TASKBOARD_IMAGE_UNSUPPORTED_CONTENT',
        error: '这份字节不是 PNG / JPEG / WebP / GIF(改了后缀或不是图片),没有存',
      }, 415)
    }
    if (sniffed !== mediaType) {
      return jsonResponse({
        ok: false,
        code: 'TASKBOARD_IMAGE_TYPE_MISMATCH',
        error: '声明的是 ' + mediaType + ',但字节是 ' + sniffed + '(后缀/类型不符),没有存',
      }, 415)
    }
    const name = url.searchParams.get('name')
    // 第二段:到这里所有闸都过了,才真正占名额(413/415 不扣额度)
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
        code: code.length > 0 ? code : 'TASKBOARD_IMAGE_SAVE_FAILED',
        error: describeAttachmentFailure(code, error),
      }, 400)
    }
    if (ref === undefined) return jsonResponse({ ok: false, code: 'TASKBOARD_IMAGE_SAVE_FAILED', error: '宿主没有返回图片引用' }, 500)
    return jsonResponse({ ok: true, attachment: imageView(ref) })
  }

  /**
   * 从请求里取"分桶键"。**不可信输入**:只做格式白名单,非法/缺失一律落到全局桶。
   * @param {URL} url 请求 URL。
   * @returns {{keys: string[], degraded: boolean}} 桶名列表(会话桶 + 全局桶)与是否降级。
   */
  function uploadBuckets(url) {
    const raw = String(url.searchParams.get('sessionId') ?? '').trim()
    if (raw.length === 0 || !IMAGE_SESSION_ID_PATTERN.test(raw)) return { keys: [GLOBAL_BUCKET], degraded: true }
    return { keys: ['session:' + raw, GLOBAL_BUCKET], degraded: false }
  }

  /**
   * **检查**有没有名额(不扣):会话桶与全局桶都要过。
   * 两段式的原因:被 413/415 拒掉的请求不该占额度,所以"扣"放在所有校验都过了之后。
   * @param {string[]} keys 桶名列表。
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
   * @param {string[]} keys 桶名列表。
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
          error.code = 'TASKBOARD_IMAGE_TOO_LARGE'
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
    const message = String(error?.message ?? error)
    return '存图失败' + (code.length > 0 ? '(' + code + ')' : '') + ':' + message
  }

  /**
   * HTTP 处理器:浏览器「任务」页新建任务 / 回答待决策项 / 给已完成任务追加一句话都打这里。
   *
   * **每个 POST 都要过 checkPageRequest**:只有页面能写、能作答(模型侧没有这条能力)。
   *
   * GET  ?sessionId=...                      读当前看板(排障/首屏兜底)
   * POST {sessionId, op:'create-task', title, subtasks?, decisions?, images?}    同标题命中已有任务时更新那一条(action: created|updated|unchanged);
   *   images 是页面先传到 /api/taskboard/attachment 后拿到的宿主引用:第二十四轮起它们**随 notice 转发**给主会话
   *   (新建给全部、同标题补图只给新加的;转发前逐张预检"读得出来",读不出来的那张在正文里点名说明);
   *   页面表单没写 subtaskId 的 decision 会挂到「待定事项」子任务上(upsertTask 的 orphanDecisions:'carrier')
   * POST {sessionId, op:'answer-decision', taskId, decisionId, conclusion?, optionValue?}
   * POST {sessionId, op:'append-subtask', taskId, text, subtaskId?}     已完成卡片底部的输入框:新增子任务或给已有子任务补一句
   * POST {sessionId, op:'shelve', taskId, subtaskId?, reason}          第七轮:人侧挂起 doing 的条目(理由必填 ≥4 字)
   * POST {sessionId, op:'complete-task', taskId, force?}              2026-11-21:人侧标完成;
   *   2026-11-30 改名「归档」并开人侧旁路:force:true 时有未完成项也置 done(前端弹一次确认后才带),
   *   不带 force 仍走完成闸门 → 409 TASKBOARD_TASK_NOT_COMPLETABLE(模型工具路径没有 force,闸门照旧)
   * POST {sessionId, op:'delete-task', taskId}                        2026-11-21:人侧删除整条任务(不可恢复)
   *
   * 状态只能经 taskboard_upsert 或页面 complete-task 设置:op:'set-status' 一律拒绝(不能任意改状态)。
   * 人侧挂起 / 归档 / 删除是三个独立出口;**没有**改回 doing 的 op。
   *
   * 写成功后立即 queueAndDeliver:把 notice steer 给活着的 Agent(没有 steer 退回 followup)并触发一轮;
   * 只有投递不成时才退回 pre-step 的下一次请求注入。响应里的 delivered 告诉页面走了哪条。
   *
   * @param {Request} request 入站请求。
   * @param {{sessions?: object, agents?: object}} services 需要的宿主服务。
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
      return jsonResponse({ ok: true, view: boardView(board), summary: describeBoard(board) })
    }
    const gate = checkPageRequest(request)
    if (gate.ok !== true) return jsonResponse({ ok: false, code: 'TASKBOARD_PAGE_ONLY', error: gate.reason }, 403)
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
    if (op === 'create-task') {
      const before = boardOf(session)
      // 旧 bundle 的窗口期兼容:老页面把子任务写成 outcomes,这里按子任务收,不丢内容
      const subtasks = Array.isArray(body.subtasks) ? body.subtasks : Array.isArray(body.outcomes) ? body.outcomes : []
      let images
      try {
        images = requireImages(body.images, '图片')
      } catch (error) {
        return jsonResponse({
          ok: false,
          code: typeof error?.code === 'string' ? error.code : 'TASKBOARD_IMAGE_INVALID',
          error: String(error?.message ?? error),
        }, 400)
      }
      // ── 第十八轮:输入全文进 detail,标题交给独立的模型调用(旁路,不占主会话轮次) ──────────
      // 口径(用户 2026-11-26):输入不限长度 → 全文进 detail;title 只放**短标题**,
      // 短标题由一次独立调用生成,生成期间先用本地截取顶上并标 pending(UI 显示「生成标题中…」)。
      // 为什么先用截取:任务从第一帧起就有标题,绝不会出现"无标题任务"这种卡死状态。
      let detail
      try {
        detail = requireTaskDetail(body.detail)
      } catch (error) {
        return jsonResponse({ ok: false, code: 'TASKBOARD_DETAIL_TOO_LONG', error: String(error?.message ?? error) }, 400)
      }
      const hasDetail = detail.length > 0
      // 有全文时:标题 = 本地截取的临时标题(马上可用),source = pending(等模型回来替换)。
      // 没有全文时:沿用旧行为 —— 就用 body.title(模型工具/旧页面那条路),source = provided。
      let initialTitle
      try {
        initialTitle = hasDetail ? fallbackTitleOf(detail) : body.title
      } catch (error) {
        return jsonResponse({ ok: false, error: String(error?.message ?? error) }, 400)
      }
      let next
      try {
        next = upsertTask(before, {
          title: initialTitle,
          // 第十八轮:全文与标题来源一起进记录。detail 让「同一段话再提交一次」精确命中同一条任务
          // (按标题命中不够:截取出来的临时标题可能撞车)。
          ...hasDetail ? { detail, titleSource: 'pending' } : {},
          subtasks,
          decisions: Array.isArray(body.decisions) ? body.decisions : [],
          images,
          // 页面表单只有一个输入框:没写 subtaskId 的决策项挂到「待定事项」子任务上(模型那条路是严格的)
          orphanDecisions: 'carrier',
          at: now(),
          source: 'user',
        })
      } catch (error) {
        // 合并路径(同标题再贴图)也可能撞到图片总量上限:带上稳定 code,别折成一句普通 400
        const code = typeof error?.code === 'string' ? error.code : undefined
        return jsonResponse(code === undefined ? { ok: false, error: String(error?.message ?? error) } : { ok: false, code, error: String(error?.message ?? error) }, 400)
      }
      if (next.action === 'unchanged') {
        return jsonResponse({
          ok: true,
          changed: false,
          duplicate: true,
          action: 'unchanged',
          view: boardView(next.board),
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
      // 标题命中已有任务时,页面这一次「新建」其实是「补一条」—— 用 task-updated 才不会让模型以为多了一个任务。
      // 第二十二轮:变化里带上 taskId 与用户正文 —— 转发到主会话时**整段**给出(见 board.js 的 noticeDetailLines),
      // 只带 title 会把用户粘的项目说明丢成一句"临时标题"(实测 1808 字符只剩前 6 个字)。
      //
      // 第二十四轮(2026-12-08):**图片也整段转发**。用户原话「创建任务的时候应该是完整转发」——
      // 上一轮只修了文字,图片一直留在任务记录里没进主会话(模型于是答"我没看到红圈")。
      // 图片字节本来就在宿主附件库(任务只存引用),所以这里要做的只是把同一批引用挂到 notice 消息上;
      // 先逐张预检(读不出来的那张不带、并写明原因),再交给 buildNoticeMessage 排成 image 内容块。
      const previousTask = next.action === 'updated' ? before.tasks.find((task) => task.id === next.task.id) : undefined
      const forward = await verifyForwardImages(forwardImagesOf(previousTask, next.task), services?.attachments)
      const change = next.action === 'created'
        ? {
          kind: 'task-created',
          title: next.task.title,
          taskId: next.task.id,
          detail: typeof next.task.detail === 'string' ? next.task.detail : '',
          ...forwardPatch(forward),
        }
        : {
          kind: 'task-updated',
          title: next.task.title,
          taskId: next.task.id,
          detail: typeof next.task.detail === 'string' ? next.task.detail : '',
          fields: describeTaskDelta(previousTask, next.task),
          ...forwardPatch(forward),
        }
      const delivery = queueAndDeliver(session, change, services?.agents)
      // 第十八轮:全文已落库,标题还在等独立的模型调用 —— 在这里把它挂上去(不等结果就返回)。
      // 注意顺序:先 commit + queueAndDeliver,再调度标题 —— 用户拿到回执的速度不受标题生成影响。
      if (hasDetail) {
        const requested = requestTitle(session, next.task.id, detail, services)
        if (requested === false) {
          // 起不来(没有 llm 服务 / 任务已被删):立刻退回本地截取标题,别让它卡在 pending
          applyFallbackTitle(session, next.task.id, detail)
        }
      }
      return jsonResponse({
        ok: true,
        changed: true,
        action: next.action,
        taskId: next.task.id,
        task: taskView(next.task),
        view: boardView(next.board),
        summary: describeBoard(next.board),
        delivered: delivery.delivered,
        immediate: delivery.immediate === true,
        delivery: delivery.delivered ? 'sent' : 'pending',
        // 第十八轮:页面据此显示「生成标题中…」;标题生成完会以一条新的看板记录推回来(投影帧自动刷新)。
        // 注意看的是**记录中的任务**(next.task 是 upsertTask 生成新对象之前的快照):
        // 引擎起不来时 requestTitle 已经把它改成 fallback 了,回执必须反映那个结果。
        titlePending: hasDetail && boardOf(session).tasks.some((task) => task.id === next.task.id && task.titleSource === 'pending'),
      })
    }
    if (op === 'answer-decision') {
      let args
      try {
        args = validateAnswer(body)
      } catch (error) {
        return jsonResponse({ ok: false, error: String(error?.message ?? error) }, 400)
      }
      const conclusion = typeof args.conclusion === 'string' ? args.conclusion.trim() : ''
      const before = boardOf(session)
      const beforeTask = before.tasks.find((task) => task.id === args.taskId)
      const beforeDecision = beforeTask === undefined ? undefined : beforeTask.decisions.find((item) => item.id === args.decisionId)
      // 同一条结论只通知一次:已经定成同一结论的重复请求直接回执,不再写记录、不再投递。
      if (beforeTask !== undefined && beforeDecision !== undefined && beforeDecision.status === 'settled'
        && conclusion.length > 0 && beforeDecision.conclusion === conclusion) {
        return jsonResponse({
          ok: true,
          duplicate: true,
          delivered: false,
          delivery: 'none',
          view: boardView(before),
          task: taskView(beforeTask),
          decision: decisionView(beforeDecision),
          summary: describeBoard(before),
        })
      }
      let next
      try {
        next = resolveDecision(before, {
          taskId: args.taskId,
          decisionId: args.decisionId,
          status: args.status,
          conclusion,
          optionValue: args.optionValue,
          at: now(),
        })
      } catch (error) {
        return jsonResponse({ ok: false, error: String(error?.message ?? error) }, 409)
      }
      try {
        commit(session, next.board)
      } catch (error) {
        return jsonResponse({ ok: false, error: '写入会话日志失败:' + String(error?.message ?? error) }, 500)
      }
      const delivery = queueAndDeliver(session, {
        kind: 'decision',
        title: next.task.title,
        text: next.decision.text,
        conclusion: next.decision.conclusion,
        // 第二十七轮(2026-12-13):把页面发的 optionValue 一起交给 notice ——
        // 它是「由模型决定」这条固定项的机器可读哨兵(__model_decides__),收尾分叉优先认它
        // (见 board.js 的 isModelDecidesAnswer)。只活在这一次通知里,**不落库**:
        // 决策项记录仍只有 conclusion / settledBy,投影与工具输出都不会多出这个值。
        optionValue: typeof args.optionValue === 'string' ? args.optionValue : '',
      }, services?.agents)
      return jsonResponse({
        ok: true,
        duplicate: false,
        view: boardView(next.board),
        task: taskView(next.task),
        decision: decisionView(next.decision),
        summary: describeBoard(next.board),
        delivered: delivery.delivered,
        immediate: delivery.immediate === true,
        delivery: delivery.delivered ? 'sent' : 'pending',
      })
    }
    if (op === 'append-subtask') {
      const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : ''
      const text = typeof body.text === 'string' ? body.text : ''
      const subtaskId = typeof body.subtaskId === 'string' ? body.subtaskId.trim() : ''
      let next
      try {
        next = appendUserLine(boardOf(session), { taskId, subtaskId, text, at: now() })
      } catch (error) {
        return jsonResponse({ ok: false, error: String(error?.message ?? error) }, 400)
      }
      try {
        commit(session, next.board)
      } catch (error) {
        return jsonResponse({ ok: false, error: '写入会话日志失败:' + String(error?.message ?? error) }, 500)
      }
      const change = next.created
        ? { kind: 'subtask-added', title: next.task.title, line: next.subtask.line }
        : { kind: 'subtask-note', title: next.task.title, subtaskLine: next.subtask.line, note: text.trim() }
      const delivery = queueAndDeliver(session, change, services?.agents)
      return jsonResponse({
        ok: true,
        created: next.created,
        reopened: next.reopened,
        taskId: next.task.id,
        subtask: { id: next.subtask.id, status: next.subtask.status, line: next.subtask.line },
        task: taskView(next.task),
        view: boardView(next.board),
        summary: describeBoard(next.board),
        delivered: delivery.delivered,
        immediate: delivery.immediate === true,
        delivery: delivery.delivered ? 'sent' : 'pending',
      })
    }
    if (op === 'shelve') {
      // 第七轮:人侧唯一的状态出口 —— 只能把 doing 的条目挂起,且必须给理由
      let args
      try {
        args = validateShelve(body)
      } catch (error) {
        return jsonResponse({ ok: false, code: 'TASKBOARD_SHELVE_BAD_REQUEST', error: String(error?.message ?? error) }, 400)
      }
      let next
      try {
        next = shelveByUser(boardOf(session), { ...args, at: now() })
      } catch (error) {
        const code = error instanceof TaskboardShelveError ? error.code : 'TASKBOARD_SHELVE_FAILED'
        const status = code === 'TASKBOARD_SHELVE_TARGET_MISSING' ? 404 : 400
        return jsonResponse({ ok: false, code, error: String(error?.message ?? error), detail: error?.detail ?? {} }, status)
      }
      try {
        commit(session, next.board)
      } catch (error) {
        return jsonResponse({ ok: false, error: '写入会话日志失败:' + String(error?.message ?? error) }, 500)
      }
      const delivery = queueAndDeliver(session, {
        kind: 'shelve',
        scope: next.kind,
        title: next.task.title,
        subtaskLine: next.subtask === undefined ? '' : next.subtask.line,
        reason: next.reason,
      }, services?.agents)
      return jsonResponse({
        ok: true,
        changed: true,
        kind: next.kind,
        reason: next.reason,
        taskId: next.task.id,
        subtask: next.subtask === undefined ? undefined : { id: next.subtask.id, status: next.subtask.status, line: next.subtask.line },
        task: taskView(next.task),
        view: boardView(next.board),
        summary: describeBoard(next.board),
        delivered: delivery.delivered,
        immediate: delivery.immediate === true,
        delivery: delivery.delivered ? 'sent' : 'pending',
      })
    }
    if (op === 'complete-task') {
      // 2026-11-21 页面新增的「标完成」:走宿主完成闸门,前端不伪造状态
      // 2026-11-30 改名「归档」:force:true 是**人侧专用**旁路(前端弹确认后才带),模型工具路径没有它
      const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : ''
      const force = body.force === true
      let next
      try {
        next = completeTaskByUser(boardOf(session), { taskId, at: now(), force })
      } catch (error) {
        const code = error instanceof TaskboardTaskActionError ? error.code : 'TASKBOARD_TASK_ACTION_FAILED'
        const status = code === 'TASKBOARD_TASK_MISSING' ? 404 : 409
        return jsonResponse({ ok: false, code, error: String(error?.message ?? error), detail: error?.detail ?? {} }, status)
      }
      try {
        commit(session, next.board)
      } catch (error) {
        return jsonResponse({ ok: false, error: '写入会话日志失败:' + String(error?.message ?? error) }, 500)
      }
      const delivery = next.changed
        ? queueAndDeliver(session, { kind: 'task-completed', title: next.task.title, forced: next.forced === true }, services?.agents)
        : { delivered: false }
      return jsonResponse({
        ok: true,
        changed: next.changed,
        // 2026-11-30:强制归档(有 blocker + force)要把"越过了闸门"如实回给页面,便于提示文案
        forced: next.forced === true,
        bypassed: next.forced === true && next.blocker !== undefined
          ? { openDecisions: next.blocker.open.length, unfinishedSubtasks: next.blocker.unfinishedSubtasks.length }
          : undefined,
        taskId: next.task.id,
        task: taskView(next.task),
        view: boardView(next.board),
        summary: describeBoard(next.board),
        delivered: delivery.delivered,
        immediate: delivery.immediate === true,
        delivery: delivery.delivered ? 'sent' : 'pending',
      })
    }
    if (op === 'delete-task') {
      // 页面新增的「删除」:从看板快照里移除并 commit,刷新/投影都不会再回来
      const taskId = typeof body.taskId === 'string' ? body.taskId.trim() : ''
      let next
      try {
        next = deleteTaskByUser(boardOf(session), { taskId })
      } catch (error) {
        const code = error instanceof TaskboardTaskActionError ? error.code : 'TASKBOARD_TASK_ACTION_FAILED'
        const status = code === 'TASKBOARD_TASK_MISSING' ? 404 : 409
        return jsonResponse({ ok: false, code, error: String(error?.message ?? error), detail: error?.detail ?? {} }, status)
      }
      try {
        commit(session, next.board)
      } catch (error) {
        return jsonResponse({ ok: false, error: '写入会话日志失败:' + String(error?.message ?? error) }, 500)
      }
      // 第十八轮:任务没了,还在飞的标题就没意义了 —— 取消掉(省一次网络往返,也不会往已删任务上写)
      cancelTitleJob(session, next.task.id)
      const delivery = queueAndDeliver(session, { kind: 'task-deleted', title: next.task.title }, services?.agents)
      return jsonResponse({
        ok: true,
        deleted: true,
        taskId: next.task.id,
        task: taskView(next.task),
        view: boardView(next.board),
        summary: describeBoard(next.board),
        delivered: delivery.delivered,
        immediate: delivery.immediate === true,
        delivery: delivery.delivered ? 'sent' : 'pending',
      })
    }
    if (op === 'set-status') {
      // 第四轮:页面不能用一个通用入口任意改状态;标完成必须走上面的 complete-task 完成闸门
      return jsonResponse({
        ok: false,
        code: 'TASKBOARD_STATUS_READONLY',
        error: '用户不能改任务状态:状态由模型用 taskboard_upsert 设置;页面只提供回答待决策项与追加子任务',
      }, 400)
    }
    return jsonResponse({ ok: false, error: "op 必须是 '" + ROUTE_OPS.join("' / '") + "'" }, 400)
  }

  /**
   * 装上去。服务都走 ctx.inject:服务缺席时那段回调根本不跑(不报错、不阻塞其它注册),
   * 服务后到会补跑 —— 这是宿主插件常见的行序坑。
   * @param {object} ctx Cordis 上下文。
   * @returns {void}
   */
  function apply(ctx) {
    logger = ctx.logger
    ctx.inject(['sessionProjections'], (scoped) => {
      const registration = scoped.sessionProjections.register(createTaskboardProjection())
      Promise.resolve(registration).then(
        (value) => {
          handle = value
        },
        (error) => {
          handle = undefined
          scoped.logger?.error?.('[taskboard] taskboard 投影注册失败:' + String(error?.message ?? error))
        },
      )
      scoped.effect(() => () => {
        handle = undefined
      }, 'taskboard: taskboard 投影')
    })

    ctx.inject(['tools'], (scoped) => {
      scoped.tools.register(upsertTool)
      scoped.tools.register(listTool)
      scoped.tools.register(assignTool)
    })

    ctx.inject(['connection', 'sessions'], (scoped) => {
      const registry = scoped.connection?.fetch
      if (typeof registry?.register !== 'function') {
        scoped.logger?.warn?.('[taskboard] connection 服务没有 fetch.register,「任务」页的写入通道不可用(工具与 notice 不受影响)')
        return
      }
      scoped.effect(() => registry.register({
        path: ROUTE_PATH,
        methods: ['GET', 'POST'],
        requestBody: 'buffered',
        // 第二十四轮:多给一份 attachments —— 转发前要逐张预检"这张图在库里读得出",读不出来就不带。
        fetch: (request) => handleWrite(request, {
          sessions: scoped.get('sessions'),
          agents: scoped.get('agents'),
          attachments: scoped.get('attachments'),
        }),
      }), 'taskboard: /api 写通道')
      // 第十八轮:标题生成要用的 llm 服务在**请求时**取(apply 时它可能还没装上 —— 行序坑),
      // 且服务缺席不能让整条写路由注册不上:页面至少还能建任务,标题退回本地截取。
      // 引擎本身(BlockAssembler + generate)已由 index.js 装进 deps.titleDeps;这里只补"怎么拿 llm"。
      const injectedDefaultRoute = deps?.titleDeps?.defaultRoute
      titleDeps = typeof deps?.titleDeps === 'object' && deps.titleDeps !== null
        ? {
          ...deps.titleDeps,
          llm: () => (typeof scoped.get === 'function' ? scoped.get('llm') : undefined) ?? ctx.get('llm'),
          createUserMessage,
          // 第十八轮兜底(2026-11-30 补):会话还没有 request/header 时(新建会话里立刻建任务),
          // 用宿主「新会话默认模型」顶上,而不是直接放弃。只在请求时读,读不到不影响任何东西。
          // **链式**:注入方(单测 / 未来别的调用方)给的 defaultRoute 优先,拿不到才问 agentDefaultModel。
          defaultRoute: () => {
            const injected = typeof injectedDefaultRoute === 'function' ? injectedDefaultRoute() : undefined
            if (injected !== undefined && injected !== null) return injected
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
        }
        : undefined
      // 引擎没装配上(纯 node 单测 / 宿主没挂 dsh-llm):明确记一句,排障时一眼看出"标题为什么总是截取"
      if (titleDeps === undefined) {
        scoped.logger?.warn?.('[taskboard] 短标题生成不可用(宿主 dsh-llm 未装配):新建任务会用原文截取当标题')
      }
    })

    // 第八轮:贴图通道。attachments 是宿主 @deepseek-ai/dsh-attachment-local 提供的服务。
    // 这里**只 inject connection**:attachments 在请求时才 get —— 否则该服务缺席时整条路由都不会注册,
    // 页面拿到的是一个莫名其妙的 404;现在改成注册好、回 503 并说清"宿主没挂 attachments"(不静默失败)。
    ctx.inject(['connection'], (scoped) => {
      const registry = scoped.connection?.fetch
      if (typeof registry?.register !== 'function') {
        scoped.logger?.warn?.('[taskboard] connection 服务没有 fetch.register,贴图通道不可用')
        return
      }
      // buffered 不是随便挑的:streaming 会让连接层给 GET/HEAD 也塞请求体 → 一律 400(见常量注释)
      const route = {
        path: ATTACHMENT_PATH,
        methods: ['GET', 'HEAD', 'POST'],
        requestBody: ATTACHMENT_ROUTE_REQUEST_BODY,
        fetch: (request) => handleAttachment(request, { attachments: scoped.get('attachments'), logger: scoped.logger }),
      }
      assertRouteBodyMode(route)
      scoped.effect(() => registry.register(route), 'taskboard: /api 贴图通道')
    })

    ctx.on('agent/pre-step', preStep, { prepend: true })

    // ── 收口提醒的独立推送(2026-11-25)────────────────────────────────────────────
    // 触发点是**会话重新变空闲的那一刻**:agent/status 的 status 变成 'idle'(宿主 dsh-agent-loop 的
    // setPhase 在相位切换时 emit;idle = phase.kind 为 'idle' 或 'maintenance')。
    // 判定与推送的逻辑在 pushReview / reviewGate 里(纯函数 + followup),这里只负责"什么时候看"。
    // 推送自身会起新的一轮(status → running),再结束时再判一次 —— 这就是那个循环。
    // 两个服务都按 cordis 的规矩 inject 拿(不直接 ctx.get:服务缺席时 inject 回调根本不会跑,
    // 也就不会在每次状态切换时报未知服务)。拿不到就是"没有",reviewGate 会按不满足条件处理。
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
      // 子代理不推:它们各自有自己的看板,而且没有本工具(见预设说明)
      if (session.header?.origin === 'subagent') return
      // 事件回调是同步 emit,不能 await;放到微任务里跑,并把失败关在日志里(不影响状态机)
      // 走 drainReviewQueue:顺带把"之前被子代理闸拦下的那条"一起清掉(第二十轮)
      void Promise.resolve()
        .then(() => drainReviewQueue(session, agentsService ?? ctx.get('agents'), subagentsService ?? ctx.get('subagents')))
        .catch((error) => logger?.warn?.('[taskboard] 收口提醒推送流程失败:' + String(error?.message ?? error)))
    })

    // ── 子代理结束时重开会话的推送判定(第二十轮,2026-12-01)──────────────────────────
    // **P1 缺的就是这一半**:名下还有子代理在跑的条目会被按条目闸门暂缓,而原来全插件
    // 只有 agent/status、agent/pre-step、agent/disposed 三个订阅 —— 没有任何一个会因为"子代理跑完"
    // 再来看一眼看板。于是子代理一结束,那些被暂缓的条目就永久没人再提醒了。
    //
    // ## 事件名是怎么核实的(不是猜的)
    // 从 app.asar 里直接读宿主源码(路径 dsh/node_modules/@deepseek-ai/dsh-subagent/lib/):
    //   · manager.js:825  this.host.emitLifecycle('subagent/start', this.runInfo(activation), root)
    //   · manager.js:1009 this.host.emitLifecycle('subagent/end',   {...runInfo, stopReason, lastAssistantMessage?}, activation.root)
    //   · lifecycle.js:19  export function createLifecycleEmitter(ctx, carrier) —— 内部
    //     `for (const callback of ctx.events.dispatch('emit', dispatchArgs))` ⇒ 走的是 Cordis 的
    //     ctx.on(...) 普通 emit 通道(不是 serial/waterfall/bail)。
    //   · runInfo 的字段(manager.js:836):{ runId, provider, parentSessionId, id, local }
    //     —— parentSessionId 是**直接父会话**,正是"哪个会话的子代理结束了"的答案。
    //
    // ## 作用域过滤(为什么内层会话的 ctx.on 收得到)
    // 派发用的 carrier 是 `scopeTarget(this, parent)`(types/index.js:92),而 scopeTarget
    // (dsh-scope/lib/index.js:327-338)的过滤器是:监听器**没有作用域标签** ⇒ 一律放行(return true);
    // 有标签 ⇒ 只收自己与**祖先**作用域的事件。本插件是宿主级插件、监听器不带标签,所以收得到。
    //
    // ## 为什么不用 agent/status
    // 子代理自己的 ctx 确实会 emit agent/status(idle),但 scopeTarget 先按 baseFilter 过滤:
    // 本插件的 agents 服务是从**根 ctx** 拿的(dsh-agent 的 AgentRegistry filter 会排除子作用域),
    // 子代理的 agent/status 到不了这里 —— 上一轮"子代理跑完再也不会重触发"正是这个原因。
    ctx.on('subagent/end', (info) => {
      const parentSessionId = typeof info?.parentSessionId === 'string' ? info.parentSessionId : ''
      if (parentSessionId.length === 0) return
      const agents = agentsService ?? ctx.get('agents')
      const session = typeof agents?.get === 'function' ? agents.get(parentSessionId)?.session : undefined
      if (session === undefined || session === null) return
      void Promise.resolve()
        .then(() => drainReviewQueue(session, agents, subagentsService ?? ctx.get('subagents')))
        .catch((error) => logger?.warn?.('[taskboard] 子代理结束后重开推送失败:' + String(error?.message ?? error)))
    })

    // 会话/Agent 销毁时把两块内存态一起丢掉(数据只在会话日志里,这里都是可重建的缓存)
    ctx.on('agent/disposed', ({ agent }) => {
      const id = typeof agent?.session?.id === 'string' ? agent.session.id : ''
      if (id.length === 0) return
      pendingChanges.delete(id)
      reviewRounds.delete(id)
      legacyNoted.delete(id)
      // 第二十轮:会话没了,它名下还没发出去的提醒也一并丢掉(否则这张表只进不出)
      clearReviewQueue(id)
      // 第十八轮:会话没了,它名下还在飞的标题调用一并取消
      for (const [key, job] of titleJobs) {
        if (!key.startsWith(id + '\u0000')) continue
        job.cancel()
        titleJobs.delete(key)
      }
    })
  }

  return {
    name,
    inject,
    apply,
    tools: [upsertTool, listTool, assignTool],
    projection: createTaskboardProjection(),
    // 单测与排障用的内部入口(宿主不消费)。
    internals: { boardOf, commit, noteUserChange, drainChanges, preStep, handleWrite, handleAttachment, buildNoticeMessage, clipNotice, deliverNow, queueAndDeliver, forwardImagesOf, verifyForwardImages, noticeImageBlocks, MAX_NOTICE_IMAGES, collectReviews, reviewGate, pushReview, buildReviewMessage, hasQueuedReminder, runningTaskIdsOf, isDescendantOf, validateAssignArgs, assignTaskAgents, pendingChanges, reviewRounds, legacyNoted, titleJobs, requestTitle, writeTitle, applyFallbackTitle, deferReview, clearReviewQueue, queuedReviewCount, drainReviewQueue, reviewQueue },
  }
}
