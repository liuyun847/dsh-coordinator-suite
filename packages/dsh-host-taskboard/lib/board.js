/**
 * dsh-host-taskboard —— 「任务」看板页的纯逻辑层(无任何 import)。
 *
 * 一块看板 = 若干条任务,每条:
 *   { id, title, status: 'doing'|'suspended'|'done',
 *     subtasks: [{ id, status: 'doing'|'suspended'|'done', line, suspend? }],
 *     decisions: [{ id, subtaskId, text, status: 'open'|'settled', conclusion, settledBy: 'user'|'model'|'', options, updatedAt, detail? }],
 *     suspend?: { kind: 'decision'|'infeasible', reason, decisionId, at },   // 只在 suspended 时有
 *     createdAt, updatedAt, source }
 *
 * 第五轮的四条不变量(理由与判据见设计说明 §15):
 *   1. **状态只有三档**(doing 进行中 / suspended 挂起 / done 完成),只由模型经 taskboard_upsert 设置;
 *      页面不提供任何改状态的控件。旧日志里的 todo / blocked / shelved 由 migrateStatus() 迁移。
 *   2. **成果已合并进子任务**:一条子任务 = 状态 + 一句话解释;旧记录的 outcomes 在 normalizeTask()
 *      里就地迁移成子任务,新写入不再有独立成果数组。
 *   3. **待决策项必须挂在子任务上**(decision.subtaskId 非空):新建时缺 subtaskId 直接报错;
 *      旧数据里的"任务级决策项"在读的时候挂到合适的子任务,没有合适的就补一条「待定事项」子任务
 *      (adoptOrphanDecisions,幂等,不改日志字节)。
 *   4. **待决策项由用户作答**(第四轮):模型侧没有 resolve 工具,upsert 也不接受 status / conclusion。
 *      第九轮开了唯一例外:模型可把**已作废/过时**的未答项用 dismiss 标为完成(settledBy:'model'),见 §12。
 *
 * 第六轮的两条(理由与判据见设计说明 §16):
 *   5. **挂起必须有理由**:任务或子任务置 suspended 时必须带 suspend(一条待决策项,或一段不可行原因),
 *      否则拒绝(TaskboardSuspendReasonError / TASKBOARD_SUSPEND_REASON_REQUIRED)。不变式:
 *      "status === 'suspended' ⇔ suspend 非空";状态离开 suspended 就清掉它。旧数据里没理由的挂起
 *      在 normalizeTask() 里补成 kind:'infeasible' + LEGACY_SUSPEND_REASON(读时不拒,不写日志)。
 *   6. **收口提醒改成 goal 式循环**:只要板上还有 doing 的任务或子任务,每新一轮就发一条提醒
 *      (不再要求"跨过一轮内容没变",也不是只提醒一次);全部 suspended / done 时立刻停(reviewBoard)。
 *
 * 第七轮的四条(理由与判据见设计说明 §17):
 *   7. **派生「等谁」waiter**:每条 doing 条目派生 waiter —— 有未答项 = user(等人答),没有未答项 = model(等模型做);
 *      非 doing(done / suspended)没有 waiter。提醒**只在存在 waiter=model 的 doing 条目时才注入**,
 *      全部卡在等用户时一条都不发(页面仍显示「等你」),治"每轮刷屏";正文按 waiter 分两组。
 *   8. **子任务产物清单**:子任务可带 artifacts:[{path, note}](≤ MAX_ARTIFACTS 条,path ≤ 512B,note ≤ 200B);
 *      模型经 taskboard_upsert 写,页面列为「产物」(只当文本显示,不做 diff);收口时允许为空。
 *   9. **人侧挂起入口**:页面可把 doing 的任务/子任务挂起(shelveByUser),理由必填且 ≥ SHELVE_REASON_MIN_CHARS 个字符,
 *      写成 suspend:{kind:'infeasible', reason};2026-11-21 起页面另有 completeTaskByUser(标完成,
 *      走完成闸门)与 deleteTaskByUser(删除);用户仍不能改回 doing 或任意选状态。
 *      2026-11-30:页面按钮改名「归档」,并给人侧开了 force:true 旁路(有未完成项也置 done;
 *      前端先弹一次确认)。模型侧没有这条旁路,assertCompletable 照旧;状态仍只有三档,没有 archived。
 *  10. **页头三档筛选**是纯客户端派生(全部 / 等我 / 等模型),宿主侧只提供 waiter 的判定口径(waiterOfTask / waiterOfSubtask)。
 *
 * 第八轮(新建任务可贴图):
 *  11. **任务可带 images:[{attachmentId, mediaType, bytes, width, height, name?}]**(≤ MAX_IMAGES 张);
 *      字节本身在宿主 @deepseek-ai/dsh-attachment 的内容寻址 store 里,记录里只有引用(每张 ≈120 字节),
 *      所以投影帧不会被图片撑大。读旧记录时没有 images 就**不写这个键**(旧数据一个字节不变)。
 *      **第二十四轮(2026-12-08)**:同一批引用现在也随创建任务的 notice **整段转发**给主会话
 *      (见 noticeImageLines / plugin.js 的 buildNoticeMessage):带的是原图引用,不是缩略图。
 *
 * 第九轮(2026-11-15,用户四条改动里的第 3 条):
 *  12. **模型可把已作废/过时的待决策项标为完成**:taskboard_upsert 的 decisions 元素可写
 *      `{id, dismiss:{reason}}`,把一条 open 项置 settled,并写 settledBy:'model' +
 *      conclusion:'已作废：<reason>'。它不是"替用户作答":来源字段与文案都和页面作答(user)分开;
 *      闸门口径不变 —— 未答项仍阻塞子任务 done,标作废只是"这项不再需要答案"的合法出口。
 *      理由指向的挂起条目会被放回 doing(与页面答完同一套"理由失效"处理)。
 *
 * 第十三轮(2026-11-16,决策项背景说明):
 *  13. **待决策项可带 detail(可选背景说明)**:text 是"要用户拍板的那一句",detail 是"为什么要拍板、背景是什么"
 *      (≤ MAX_DECISION_DETAIL_BYTES 字节)。写时超限**报错**(模型自己删短),读时按字节截断兜底。
 *      可选字段:旧记录没有这个键就**不写**(读出来与之前完全一样);'' = 清空(删掉这个键)。
 *      页面把它独占一行渲染在问句下面,不参与选项/作答行的 flex 布局。
 *
 * 第十四轮(2026-11-16,收口与两处收尾修正):
 *  14. **提醒人称统一**:收口提醒里指用户的地方一律"等用户的 N 处"(原来那句用第二人称指用户,还带口语补充),
 *      指模型的那行"等模型的(逐条列,需要你推进)"保持不变;摘要与 taskboard_list 同步成"等用户"。
 *  15. **挂起理由已失效即按完成算**:子任务的挂起理由(kind:'decision')指的决策项已答/已作废
 *      (或旧数据里已不存在)时,这条挂起不再当"没完成" —— 本次写入要收尾就直接算完成,其余写入放回 doing
 *      并清理由(voidSuspendedSubtasksOf / voidedSuspendReason)。理由还指着未答项的、kind:'infeasible' 的照旧拦住。
 *      同时 sameSuspend 让 settleSubtaskSuspend 不再把"沿用旧理由"当"重新声明挂起"来校验
 *      (否则一条失效理由会把改标题这类无关写入都顶回去)。
 *
 * 第十五轮(2026-11-17,参数重排 + 字段拆分):
 *  16. **一次调用内解析临时引用**:子任务条目可带 ref(如 "s1"),同一批 decisions 可用 subtaskRef 指回;
 *      子任务先落、id 生成后立刻替换(resolveSubtaskRefs),于是"新建子任务 + 挂决策项"不用再 list 回读。
 *      ref 只在本次调用的内存里,不落记录;不写 ref 时行为与之前逐字节一致。
 *
 * 第二十一轮(2026-12-04,子任务的显示顺序):
 *  17. **子任务列表按状态分组显示**:自上而下「待回答 → 进行中 → 挂起 → 完成」,每组内部**新的在上**。
 *      「待回答」不是子任务的一个状态,而是**它身上挂着还没答的待决策项**(decisions[].status === 'open');
 *      挂起、但仍在等某个答案的,也归这一组(答案一到,宿主 voidedSuspendReason 会顺手把它放回 doing)。
 *      排序只发生在**渲染这一层**(describeTaskLines 与页面详情),task.subtasks 的数组顺序、内容签名
 *      与两道闸门一律不动 —— 投影帧、工具入参里的说子任务下标都还按原顺序。见 orderSubtasks()。
 *
 * 第二十三轮(2026-12-07,待决策项的显示顺序):
 *  18. **一条子任务下的待决策项按「未定 → 已定」显示**:与第 17 条同一套思路 —— 最上面是**还要用户给答案**的,
 *      最下面是**已经不用再看**的;组内保持记录原序(创建序),不按 id、时间或"谁定的"重排。
 *      「已定」内部不再细分「用户已答 / 模型作废」(第 23 条明确不做),两者同组按原序。
 *      同样只发生在渲染这一层:task.decisions 的数组顺序、内容签名、页面投影与工具入参都不动。见 orderDecisions()。
 *
 * 第二十五轮(2026-12-10,更新回执只报变动):
 *  19. **taskboard_upsert 的回执只说这次改了什么**:任务级一行摘要(状态 + 子任务完成数 + 未决数)
 *      + 逐条变动行(子任务 / 待决策项,带 id 与完整选项)+ 一行看板合计;没变的一条都不出现,
 *      幂等重放明说"没有实际变更"。新建任务仍给完整结构(describeTaskLines)。
 *      口径是**写入前后两条任务**的对比,不是调用参数 —— 见 describeTaskChanges();抬头见 taskMetricsText()。
 *
 * 第二十九轮(2026-12-17,额度只计未完成任务):
 *  20. **MAX_TASKS 只限制活跃任务(doing / suspended)**:done(含页面「归档」)是历史,不占额度,
 *      读取时也不因额度被裁掉;新建活跃任务、把已完成任务退回活跃,同样要占一个额度。
*      读侧只有异常原始数据里出现超过 60 条活跃任务时才裁掉多出的活跃条目并记进 board.overflow.tasks。
*
 * 第三十轮(2026-12-17,指派代理名单;用户拍板的方案3):
 *  21. **任务条目可持久保存 assignedAgents: string[]**:名单里的代理当前在 running 时,该任务算「有人在做」,
 *      收口提醒闸门(runningTaskIdsOf / reviewGate)不把它算到期。名单与旧 label [taskId=…] 判定取**并集**,
 *      不改 label、不替换 send_message。写入只走 taskboard_assign_agents(set / add / remove)。
 *      空名单不写键(缺键 ≡ []),老记录读出来逐字节不变;最多 MAX_ASSIGNED_AGENTS 个、每个 ≤
 *      MAX_ASSIGNED_AGENT_NAME_CHARS 字符;代理名按宿主 list_agents 的口径(小写名字或 a/b 嵌套路径,
 *      历史无名条目退回的 Session id 也收),绝不把 lead 写进名单 —— 提醒只判主会话空闲,指派 lead 没有意义。
 *      已知局限:一个代理同时在多个条目的名单里且 running 时这些条目都会被压住(分不清此刻在做哪件);
 *      忘了绑定仍会误报,忘了解绑会在它再次 running 时悬挂提醒 —— 这两件只能靠调用方按工具描述及时维护。
 *
* 继承前几轮的三条断言(第五轮把闸门从任务级下沉到子任务级):
 *   · 子任务 done ⇐ 它身上没有未答项(assertSubtaskCompletable,错误码 TASKBOARD_SUBTASK_NOT_COMPLETABLE);
 *   · 任务 done ⇐ 所有子任务都 done 且没有未答项(assertCompletable);
 *   · 例外(第十四轮):挂起理由已失效的子任务不算"没完成",收尾时按完成算 —— 见第 15 条。
 *
 * 为什么整份快照而不是增量:会话日志里的每条记录都带**变更后的完整清单**
 * (与 dsh-tool-todo 的 todo/write 同一手法),折叠 = 最后一条赢。代价是记录重复,
 * 收益是投影 apply 只需一次赋值、永远不怕漏折叠。
 *
 * 本文件被宿主(ESM)与单测共用;**不要**在这里 import 任何东西 —— 纯 node 下必须能直接加载。
 */

/** 会话日志里看板的记录类型(plugin record 语法:plugin: + 小写斜杠分段)。 */
export const RECORD_TYPE = 'plugin:taskboard/board'

/** 任务与子任务共用的三档状态(顺序即工具报错里的枚举顺序)。 */
export const TASK_STATUSES = ['doing', 'suspended', 'done']

/** 子任务状态(与任务同一套三档,页面按同一套文案渲染)。 */
export const SUBTASK_STATUSES = TASK_STATUSES

/** 待决策项两档:未定 / 已定。 */
export const DECISION_STATUSES = ['open', 'settled']

/**
 * 已定项由谁定下(第九轮):user = 用户在页面作答;model = 模型判定这一项已作废/过时;
 * '' = 旧记录(来源未知,界面只说"已定",不冒充任何一方)。
 */
export const DECISION_SETTLED_BY = ['user', 'model', '']

/** 已定来源的中文名(页面徽标与工具回执共用;'' 表示旧记录,不显示来源)。 */
export const DECISION_SOURCE_LABELS = { user: '用户已答', model: '模型作废', '': '' }

/** 模型标作废时写进 conclusion 的前缀(与 settledBy:'model' 一起,数据与文案两处都能看出不是用户答的)。 */
export const OBSOLETE_CONCLUSION_PREFIX = '已作废：'

/** 状态中文名(界面与工具回执共用)。 */
export const STATUS_LABELS = { doing: '进行中', suspended: '挂起', done: '完成' }

/**
 * 旧五档 → 新三档。只用于读旧日志(第四轮迁移),写入一律只认三档。
 * 映射口径:todo / blocked 都表示"还在推进"→ doing;搁置 → suspended;已完成不动。
 */
export const LEGACY_STATUS_MAP = {
  todo: 'doing',
  blocked: 'doing',
  shelved: 'suspended',
  doing: 'doing',
  suspended: 'suspended',
  done: 'done',
}

/**
 * 单块看板最多几条**未完成**任务(doing / suspended;超限拒绝新增活跃任务)。
 *
 * 2026-12-17:额度只计未完成任务 —— done(含页面「归档」)是历史,不占额度、读时也永不因额度被裁掉。
 * 为什么改:原来按总条数计,一个会话攒到 60 条(例如 57 条已完成 + 2 挂起 + 1 进行中)后新任务就被拒;
 * 历史只增不减,总额度等于越用越窄。现在没有脏数据时写路径保证活跃任务不超过这个数;
 * 读旧日志时超出的**活跃**任务记进 board.overflow(绝不静默消失)。
 *
 * 2026-11-25:数值 40 → 60(当时按总条数计)。
 */
export const MAX_TASKS = 60

/**
 * 单条任务最多几条子任务(读时超出的记进该任务的 subtasksOverflow)。
 *
 * 2026-11-25:24 → 60(与 MAX_TASKS 对齐)。理由:长任务确实会攒到十几二十条子任务
 * (实际已出现 14 条的任务),24 会把"正常推进"误判成溢出;而工具面**没有删子任务的能力**
 * (mergeSubtasks 只做新增/按 id 更新),所以压不了历史、只能把结构上限放宽 —— 好在溢出现在已可见,
 * 放宽不等于再留一个静默丢失的口子。
 */
export const MAX_SUBTASKS = 60

/** 单条任务最多几条待决策项(读时超出的记进该任务的 decisionsOverflow)。 */
export const MAX_DECISIONS = 12

/** 单条待决策项最多几个选项(与 ask_user_question 的选项规模对齐)。 */
export const MAX_OPTIONS = 8

/**
 * ── 指派代理名单(2026-12-17,第三十轮;方案3)─────────────────────────────────
 * 为什么要有它:子代理的 [taskId=…] 只在**首次创建**的 label 里,frozen descriptor 之后不再变;
 * 用原生 send_message 唤醒老代理续做新任务时 label 还是旧的,单靠 label 会把正在做的任务误判到期反复催。
 * 名单是调用方(主会话)显式登记在任务记录里的归属,跨重启保留;判定时与旧 label 取并集,不替换旧逻辑。
 */

/** 一条任务最多登记几个指派代理(名单整份落进会话日志与投影,必须有界)。 */
export const MAX_ASSIGNED_AGENTS = 16

/** 单个代理名的字符上限(宿主的顶层名字 ≤32,嵌套路径留余量;Session id 兜底也在这条线内)。 */
export const MAX_ASSIGNED_AGENT_NAME_CHARS = 64

/** taskboard_assign_agents 的三种写入模式:set 整体替换 / add 追加 / remove 移除。 */
export const AGENT_ASSIGN_MODES = ['set', 'add', 'remove']

/**
 * 宿主 @deepseek-ai/dsh-subagent 的代理名规则(见其 names.ts 的 isAgentName):
 * 每段 1–32 位小写字母/数字/短横线,字母开头,且不能叫 lead(根代理的固定名字)。
 * 这里只做格式校验、不要求代理此刻存在 —— 绑定常发生在启动/续跑之前,那时它还没进注册表。
 */
const ASSIGNED_AGENT_NAME_SEGMENT = /^[a-z][a-z0-9-]{0,31}$/u
/** 历史无名子代理(或旧会话)在 list_agents 里显示的是 Session id:小写字母/数字/短横线(如 UUID、session-…),≥8 位。 */
const ASSIGNED_AGENT_ID_FALLBACK = /^[0-9a-z][0-9a-z-]{7,63}$/u
/** 根代理的固定名字;收口提醒只判主会话空闲,把它写进名单没有意义。 */
const ROOT_AGENT_NAME = 'lead'

/**
 * 规范一个代理名(读旧数据与写入共用)。**大小写敏感、不做子串/前缀匹配**:
 * 名字按 list_agents 显示的原文存(list_agents 用 row.path ?? row.id),判定时要求集合里存在完全相同的字符串。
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
 * 写侧校验名单:类型/格式/去重/上限；任何一项非法都抛错，调用方据此在 commit 之前拒绝、不写坏数据。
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
      if (trimmed === ROOT_AGENT_NAME) throw new Error(field + ' 不能包含 "' + ROOT_AGENT_NAME + '":那是主会话自己的名字;提醒只判主会话是否空闲,把主会话列进名单不会压住条目')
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
 * 顶层就是名字、嵌套是 a/b) ;activity === 'running' 表示该子会话的 session 仍在宿主里、即这一轮还在跑。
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
 * 纯判定:给定任务与当前 running 的代理名集合,哪些 taskId 因 assignedAgents 命中而算「有人在做」。
 * 只有名字与集合里某个字符串**完全相等**才命中;没写名单的老任务永不命中(旧 label 逻辑另算、取并集)。
 * @param {Array<object>} tasks 任务数组(规范或原始;名单经 normalizeAssignedAgents 折)。
 * @param {Iterable<string>} runningAgentNames 当前 running 的代理名集合。
 * @returns {Set<string>} 被指派代理压住的 taskId 集合。
 */
export function assignedTaskIdsOf(tasks, runningAgentNames) {
  const running = runningAgentNames instanceof Set ? runningAgentNames : new Set(runningAgentNames ?? [])
  const out = new Set()
  if (!Array.isArray(tasks) || running.size === 0) return out
  for (const task of tasks) {
    if (task === null || task === undefined || typeof task.id !== 'string' || task.id.length === 0) continue
    const assigned = normalizeAssignedAgents(task.assignedAgents)
    if (assigned.some((name) => running.has(name))) out.add(task.id)
  }
  return out
}

/**
 * 改一条任务的指派代理名单(纯函数,不碰宿主、不 commit)。
 * 整体替换默认 mode:'set';任务不存在 / agents 非法 / add 超限都在返回之前抛错,原板不动。
 * 有变化时推进任务的 updatedAt;名单清空时删掉 assignedAgents 键(缺键 ≡ [])。
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {{taskId: string, agents: unknown, mode?: 'set'|'add'|'remove', at?: number}} options 目标与名单。
 * @returns {{board: object, task: object, previous: object, assignedAgents: string[], changed: boolean, action: 'updated'|'unchanged'}} 结果。
 * @throws {Error} 参数非法 / 没有这个任务 / 追加超限。
 */
export function assignTaskAgents(board, options = {}) {
  const current = normalizeBoard(board)
  const taskId = typeof options?.taskId === 'string' ? options.taskId.trim() : ''
  if (taskId.length === 0) throw new Error('taskId 必须是非空字符串(任务 id,形如 t-1-9027;不要填子任务 id)')
  const mode = options?.mode === undefined ? 'set' : options.mode
  if (!AGENT_ASSIGN_MODES.includes(mode)) throw new Error('mode 只能是 ' + AGENT_ASSIGN_MODES.join(' / ') + '(收到 ' + JSON.stringify(options?.mode) + ')')
  const incoming = requireAssignedAgents(options?.agents, 'agents')
  const previous = current.tasks.find((task) => task.id === taskId)
  if (previous === undefined) {
    const choices = current.tasks.map((task) => task.id + '「' + task.title + '」').join('、')
    throw new Error('没有这个任务:' + taskId + (choices.length === 0 ? '(看板是空的)' : '(现有:' + choices + ')'))
  }
  const before = normalizeAssignedAgents(previous.assignedAgents)
  const after = combineAssignedAgents(before, incoming, mode)
  const changed = before.length !== after.length || before.some((name, index) => name !== after[index])
  if (!changed) return { board: current, task: previous, previous, assignedAgents: before, changed: false, action: 'unchanged' }
  const at = Number.isSafeInteger(options?.at) && options.at >= 0 ? options.at : previous.updatedAt
  const next = { ...previous }
  if (after.length > 0) next.assignedAgents = after
  else delete next.assignedAgents
  if (Number.isSafeInteger(at)) next.updatedAt = at
  const tasks = current.tasks.map((task) => (task.id === taskId ? next : task))
  return { board: { ...current, tasks }, task: next, previous, assignedAgents: after, changed: true, action: 'updated' }
}

/** 选项 label / value 的字节上限。 */
export const MAX_OPTION_BYTES = 200

/**
 * 标题字节上限(中文 3 字节/字,300 字节 ≈ 100 字)。
 *
 * 2026-11-26(第十八轮)重新定调:**上限仍然保留,但只约束"显示用的短标题",不再约束用户输入**。
 * 依据:
 *   · 标题现在是**模型生成的短标题**(或模型不可用时的本地截取),来源固定、长度可控;
 *     给模型的目标是 CJK 10 字左右,300 字节(≈100 汉字)是"目标 10 倍"的兜底闸,
 *     防的是模型抽风回一整段,而不是防用户输入;
 *   · 用户输入的**全文**不再进 title,进 task.detail(上限见 MAX_TASK_DETAIL_BYTES),
 *     所以"用户能输入多长"与这个常量彻底解耦;
 *   · 保留一个上限的理由:title 出现在每一帧投影、每条 notice、每个卡片头,
 *     无上限会让一条任务把整个看板的渲染/提示词预算吃掉。
 */
export const MAX_TITLE_BYTES = 300

/**
 * 任务正文(detail = 用户在「任务」输入框里写的**全文**)的字节上限。
 *
 * 2026-11-26(第十八轮)新增。为什么是 20000 字节(≈6600 汉字):
 *   · 需求是"移除输入长度限制",但**存储必须有界** —— 一条任务记录整份写进会话日志、
 *     再整份进投影帧,无界就是让一次粘贴把日志与每一帧都撑爆;
 *   · 20000 是"远超正常一条任务描述"的量级:本机实测一条 2000 字的长任务只占 6KB,
 *     20000 字节 ≈ 6600 汉字 ≈ 3.3 条那种长文,正常使用撞不到;
 *   · 撞到也**不静默丢内容**:写入报错(明确说要短一点),而不是悄悄截断让用户以为记下了。
 * 与 MAX_TITLE_BYTES 的分工:title 是**显示**用的短标题,detail 是**全文**。
 */
export const MAX_TASK_DETAIL_BYTES = 20000

/**
 * 标题的三种来源(第十八轮)。决定 UI 上显不显示「生成标题中…」/「自动截取」这类角标。
 *   · provided = 调用方(模型工具)直接给的标题,不需要生成;
 *   · generated = 由独立的模型调用生成的短标题(旁路,不占主会话轮次);
 *   · fallback = 独立调用失败/超时/返回空时,从原文截取的临时标题(UI 标「自动截取」);
 *   · pending = 已受理、标题还没回来(UI 显示「生成标题中…」)。
 */
export const TITLE_SOURCES = ['provided', 'generated', 'fallback', 'pending']

/**
 * 标题失败原因字段的长度上限(字节)。**只做截断,不做校验**:它是一条诊断信息,
 * 写不进去也绝不能连带让建任务失败。
 */
export const MAX_TITLE_ERROR_BYTES = 400

/**
 * 从全文里截一段当临时标题时取多少字节(≈60 汉字)。
 * 为什么是 60 而不是更长:标题在卡片头、页头统计、notice 里都只有一行;
 * 60 汉字已经能看出"这是件什么事",再长反而看不出重点(真要读全文有 detail)。
 */
export const FALLBACK_TITLE_BYTES = 180

/** 单条子任务 / 待决策文本的字节上限。 */
export const MAX_TEXT_BYTES = 2000

/**
 * 待决策项背景说明(detail)的字节上限(第十三轮):≈400 汉字。
 * 为什么单列一个上限:背景是给用户读的"为什么 + 背景",比问句长、但比正文短;
 * 写时超限**报错**(模型自己删短),读旧数据时按字节截断兜底(页面不会被一条长文撑爆)。
 */
export const MAX_DECISION_DETAIL_BYTES = 1200

/** 页面给已有子任务"追加一句说明"时的连接符(仍是一句话解释,不新增字段)。 */
export const NOTE_SEPARATOR = ' · '

/**
 * 迁移时给"无家可归"的待决策项自动补的那条子任务的一句话(第五轮)。
 * 只在读旧数据、且任务里没有能承接它的子任务时才用到;一旦补上,它就和其他子任务一样可改状态/改文字。
 */
export const CARRIER_SUBTASK_LINE = '待定事项'

/**
 * 挂起理由的两种形态(第六轮):decision = 等用户拍板的那条待决策项;infeasible = 做不下去的原因。
 * 为什么必须二选一:没有理由的挂起 = "既不在提醒里、也没人知道卡在哪",等于偷偷脱离收口循环。
 */
export const SUSPEND_KINDS = ['decision', 'infeasible']

/** 旧数据里"已经挂起但没有理由"的条目在**读**时补的默认原因(日志一个字节都不改)。 */
export const LEGACY_SUSPEND_REASON = '（历史挂起，未填原因）'

/** 收口提醒里最多列几条 doing 条目(超出的只报数,避免一条 notice 塞满上下文)。 */
export const MAX_REMINDER_ENTRIES = 12

/**
 * 「活跃 / 历史」的口径(第二十二轮,2026-12-05)。
 *
 * **不活跃 = 状态 done**(用户点「归档」置 done,或模型收口时置 done);
 * 活跃 = doing / suspended。taskboard_list 默认只给活跃的,历史另开 scope 查 —— 依据见 {@link selectListTasks}。
 * 2026-12-17 起 MAX_TASKS 额度也只数这两档(done 不占额度),见 {@link isActiveTask} / {@link activeTaskCountOf}。
 */
export const ACTIVE_TASK_STATUSES = ['doing', 'suspended']

/**
 * 一条任务是否占看板额度(第二十九轮):活跃 = doing / suspended;done(已完成 / 已归档)不占。
 * @param {object} task 规范任务(或至少带 status 的对象)。
 * @returns {boolean} true = 计入 MAX_TASKS。
 */
export function isActiveTask(task) {
  return task !== null && typeof task === 'object' && ACTIVE_TASK_STATUSES.includes(task.status)
}

/** taskboard_list 的三档范围:active(默认)/ history(只看已完成)/ all(全量)。 */
export const LIST_SCOPES = ['active', 'history', 'all']

/**
 * 一次最多列几条任务(第二十二轮)。
 *
 * 20 的依据:一条任务平均 6~10 行 —— 20 条 ≈ 120~200 行,正好是一次工具回执读得完、
 * 又足够覆盖当天活跃工作量的量级;再多就是在给上下文灌水。
 * 要更多由调用方显式给 limit(上限 MAX_LIST_LIMIT,与任务额度脱钩,见下)。
 */
export const DEFAULT_LIST_LIMIT = 20

/**
 * list 的 limit 上限(2026-12-17 起与 MAX_TASKS 脱钩)。
 *
 * 以前等于 MAX_TASKS=60,依据是"看板总共就这么多条,再大也没有任务可给"。现在 MAX_TASKS 只限未完成任务,
 * done 是只增不减的历史,总条数可以超过 60 —— 若 limit 还封在 60,第 61 条起的历史(以及 scope:'all' 里
 * 排在后面的新任务)永远列不出来,"仍可通过 history / all 查询"就成了空话。这里改成独立的单次回执保护值 500;
 * 默认仍 20,只有调用方显式调大才用到,被挡下的条数照旧由 describeListLines 明说。
 */
export const MAX_LIST_LIMIT = 500

/**
 * notice 里转发用户正文的**字符**上限(第二十二轮,2026-12-05)。
 *
 * 为什么是 20000 字符:与 MAX_TASK_DETAIL_BYTES(20000 **字节**)同一个量级 ——
 * 正常写入的正文根本撞不到这条线,它只是"旧记录 / 导入数据里出现超长正文"时的第二道闸,
 * 保证一条 notice 不会把主会话撑爆。超限时**显式写出剩余多少字符**(见 {@link noticeDetailLines}),
 * 绝不静默截断。
 */
export const MAX_NOTICE_DETAIL_CHARS = 20000

/**
 * 正文块的行前缀:notice 与 taskboard_list 用同一个(4 空格 + '| '),模型一眼能分出"这是正文不是子任务"。
 * 同时也是 plugin.js 里 clipNotice 的**豁免标记** —— 正文行不占 NOTICE_MAX_LINES 的额度。
 */
export const DETAIL_LINE_PREFIX = '    | '

/**
 * notice 里每张图名字最多给几个字符(第二十四轮,2026-12-08)。
 *
 * 为什么截:文件名是用户那边带过来的自由文本,截图工具常给一长串;notice 是给模型读的正文,
 * 一行里放六张图的长文件名会把真正要说的挤掉。截了会带省略号,序号与尺寸照旧完整。
 */
export const MAX_NOTICE_IMAGE_NAME_CHARS = 40


/**
 * 「谁在等谁」的两档派生值(第七轮;不写库、不进日志,读的时候算):
 *   · user  = 这条 doing 条目身上有未答项,等人作答;
 *   · model = 这条 doing 条目没有未答项,等模型做完;
 *   · 空串 = 不是 doing(done / suspended),谁也不等。
 */
export const WAITERS = ['user', 'model']

/** waiter 的中文名(提醒正文、页面徽标共用同一口径)。 */
export const WAITER_LABELS = { user: '等你', model: '等模型' }

/** 一条子任务最多挂几条产物(第七轮;超限报错,不静默丢)。 */
export const MAX_ARTIFACTS = 8

/** 产物路径的字节上限(足够放 Windows 绝对路径)。 */
export const MAX_ARTIFACT_PATH_BYTES = 512

/** 产物说明的字节上限(一句话,别写成段落)。 */
export const MAX_ARTIFACT_NOTE_BYTES = 200

/**
 * 第八轮:任务附件(新建任务时贴的图)的上限。
 *
 * 页面把图**先传到宿主 attachments 服务**(内容寻址、可去重、跨重启存活),任务里只存一份
 * 小引用 {attachmentId, mediaType, bytes, width, height, name?}(每个 ≈120 字节)。
 * 为什么不在记录里存 base64:整份看板会随每次投影帧回传给页面,图片必须留在 store 里。
 */
export const MAX_IMAGES = 6
/** 单张图的上限(8 MB);宿主 attachments.imageLimits.maxImageBytes 是更宽的 50 MB,这里取小值当页面口径。 */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
/** 附件 id 的形状(与 @deepseek-ai/dsh-attachment-local 的 attachmentId 同形:sha256:<64 位小写十六进制>)。 */
export const IMAGE_ID_PATTERN = /^sha256:[0-9a-f]{64}$/
/** 页面能贴的图片格式(与宿主 attachments.imageLimits.mediaTypes 的交集;宿主是最终裁决)。 */
export const IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

/**
 * 一条任务的图片总量超过 {@link MAX_TASK_IMAGE_BYTES_TOTAL} 的结构化错误。
 * code 让页面/路由把"总量超了"(用户能改)与"引用形状不对"(多半是调用方 bug)分开报。
 */
export class TaskboardImageLimitError extends Error {
  /**
   * @param {string} message 给人看的中文说明。
   * @param {number} [totalBytes] 这批引用加起来多少字节。
   */
  constructor(message, totalBytes) {
    super(message)
    this.name = 'TaskboardImageLimitError'
    this.code = 'TASKBOARD_IMAGE_TOTAL_EXCEEDED'
    this.totalBytes = Number.isSafeInteger(totalBytes) ? totalBytes : 0
  }
}

/**
 * 一条任务的图片**总字节**上限:单张 8MB × 最多 6 张 = 48MB 太重,收到 32MB。
 * 字节仍在宿主 attachments store 里,这里管的是"这些引用背后那几张图加起来"有多大。
 */
export const MAX_TASK_IMAGE_BYTES_TOTAL = 32 * 1024 * 1024

/**
 * 按**魔术数**认图片格式(不看后缀、不看声明的 mediaType)。
 *
 * 为什么这一层放在本插件:宿主 attachments 那边也会验(整幅解码 + 类型核对),但那是
 * "字节交给它之后"的事;先认一次能在**落盘前**用一句中文挡掉"后缀/类型不符",
 * 也避免把 8MB 垃圾递进解码器。只认四种格式的文件头,认不出就是空串。
 *
 * @param {Uint8Array|ArrayBuffer|ArrayBufferView} input 原始字节。
 * @returns {'image/png'|'image/jpeg'|'image/webp'|'image/gif'|''} 认出来的 MIME。
 */
export function sniffImageMediaType(input) {
  let bytes
  if (input instanceof Uint8Array) bytes = input
  else if (input instanceof ArrayBuffer) bytes = new Uint8Array(input)
  else if (input !== null && input !== undefined && ArrayBuffer.isView(input)) bytes = new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
  else return ''
  if (bytes.byteLength < 12) return ''
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return 'image/png'
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  // GIF: "GIF8"
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif'
  // WebP: "RIFF" .... "WEBP"
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp'
  return ''
}

/** 人侧挂起的理由至少几个字符(第七轮;少于它按"没写理由"拒)。 */
export const SHELVE_REASON_MIN_CHARS = 4

/**
 * 文本的 UTF-8 字节数。
 * @param {string} text 任意文本。
 * @returns {number} 字节数。
 */
export function byteLength(text) {
  return new TextEncoder().encode(text).length
}

/**
 * 按 UTF-8 字节上限截断文本(不切半个字;真截断了补一个省略号)。
 *
 * 只用于**读**旧数据时的兜底;写入路径走 requireDecisionDetail 报错,不静默改内容。
 * 逐字符累加而不是按字节切片:按字节切会把一个汉字劈成两半,页面上变成乱码方块。
 *
 * @param {string} text 任意文本(非字符串按空串)。
 * @param {number} maxBytes 字节上限(正整数;<=0 视为"必须为空")。
 * @returns {string} 截断后的文本(未超限时原样返回)。
 */
export function clipBytes(text, maxBytes) {
  if (typeof text !== 'string') return ''
  const limit = Number.isSafeInteger(maxBytes) && maxBytes > 0 ? maxBytes : 0
  if (limit === 0) return ''
  if (byteLength(text) <= limit) return text
  let out = ''
  let used = 0
  for (const char of text) {
    const size = byteLength(char)
    if (used + size > limit) return out + '…'
    out += char
    used += size
  }
  return out
}

/**
 * 空板。
 * @returns {{tasks: Array<object>}} 新对象(不与任何调用方共享引用)。
 */
export function emptyBoard() {
  return { tasks: [] }
}

/**
 * 把一个状态折成三档之一(旧档位走 LEGACY_STATUS_MAP;未知值当 doing,不抛错)。
 * @param {unknown} raw 任意值(来自日志、HTTP 或工具参数)。
 * @returns {'doing'|'suspended'|'done'} 规范状态。
 */
export function migrateStatus(raw) {
  if (typeof raw !== 'string') return 'doing'
  const key = raw.trim().toLowerCase()
  if (TASK_STATUSES.includes(key)) return key
  const mapped = LEGACY_STATUS_MAP[key]
  return mapped === undefined ? 'doing' : mapped
}

/**
 * 把一个选项折成 {label, value};空值或超长返回 undefined。
 * 字符串按 label=value 处理,对象取 label(缺失时用 value)与 value(缺失时用 label)。
 * @param {unknown} raw 任意值(来自日志、HTTP 或工具参数)。
 * @returns {{label: string, value: string}|undefined} 规范选项。
 */
export function normalizeOption(raw) {
  if (typeof raw === 'string') {
    const label = raw.trim()
    if (label.length === 0 || byteLength(label) > MAX_OPTION_BYTES) return undefined
    return { label, value: label }
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rawLabel = typeof raw.label === 'string' ? raw.label.trim() : ''
  const rawValue = typeof raw.value === 'string' ? raw.value.trim() : ''
  const label = rawLabel.length > 0 ? rawLabel : rawValue
  if (label.length === 0) return undefined
  const value = rawValue.length > 0 ? rawValue : label
  if (byteLength(label) > MAX_OPTION_BYTES || byteLength(value) > MAX_OPTION_BYTES) return undefined
  return { label, value }
}

/**
 * 折一组选项(宽容:坏条目丢弃、按 value 去重、截到上限)。
 * @param {unknown} raw 任意值。
 * @returns {Array<{label: string, value: string}>} 规范选项数组。
 */
export function normalizeOptions(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const entry of raw) {
    const option = normalizeOption(entry)
    if (option === undefined || seen.has(option.value)) continue
    seen.add(option.value)
    out.push(option)
    if (out.length >= MAX_OPTIONS) break
  }
  return out
}

/**
 * 校验一组选项(写入时用:坏条目报错,不静默丢弃)。
 * @param {unknown} raw 任意值。
 * @returns {Array<{label: string, value: string}>} 规范选项数组。
 * @throws {Error} 不是数组、条目非法或超过 MAX_OPTIONS。
 */
export function requireOptions(raw) {
  if (!Array.isArray(raw)) throw new Error('待决策项的 options 必须是数组')
  const out = []
  const seen = new Set()
  for (const entry of raw) {
    const option = normalizeOption(entry)
    if (option === undefined) throw new Error('每个选项必须是非空字符串或 {label, value} 对象')
    if (seen.has(option.value)) continue
    seen.add(option.value)
    out.push(option)
  }
  if (out.length > MAX_OPTIONS) throw new Error('待决策项最多 ' + MAX_OPTIONS + ' 个选项')
  return out
}

/**
 * 校验待决策项的背景说明 detail(第十三轮;**可选**字段)。
 *
 * 口径:省略 / undefined / null → 空串(不动);必须是字符串;去空白后不超过
 * {@link MAX_DECISION_DETAIL_BYTES} 字节。超限**报错**而不是静默截断 —— 模型能据此改短,
 * 静默截断会让"我明明写了理由"与页面显示对不上。空串 = 清空(调用方删掉这个键)。
 *
 * @param {unknown} raw 模型给的 detail。
 * @returns {string} 去空白后的规范文本(空串 = 没写或要清空)。
 * @throws {Error} 不是字符串或超过字节上限。
 */
export function requireDecisionDetail(raw) {
  if (raw === undefined || raw === null) return ''
  if (typeof raw !== 'string') {
    throw new Error('待决策项的 detail 必须是字符串(背景说明:为什么需要用户拍板、背景是什么;可省略)')
  }
  const text = raw.trim()
  const bytes = byteLength(text)
  if (bytes > MAX_DECISION_DETAIL_BYTES) {
    throw new Error('待决策项的 detail 太长(' + bytes + ' 字节,上限 ' + MAX_DECISION_DETAIL_BYTES
      + '):这里只写"为什么要他拍板 + 背景",细节留在会话正文')
  }
  return text
}

/**
 * 把一条产物折成 {path, note};不合法返回 undefined(读旧数据/脏数据时丢弃,不抛错)。
 *
 * 第七轮:产物只是**文本索引**(路径 + 一句说明),页面不做 diff、也不做文件系统校验 ——
 * 真伪交给会话里的 read / git 工具,这里只保证形状与长度。
 *
 * @param {unknown} raw 任意值(来自日志、HTTP 或工具参数)。
 * @returns {{path: string, note: string}|undefined} 规范产物。
 */
export function normalizeArtifact(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const path = typeof raw.path === 'string' ? raw.path.trim() : ''
  if (path.length === 0 || byteLength(path) > MAX_ARTIFACT_PATH_BYTES) return undefined
  const note = typeof raw.note === 'string' ? raw.note.trim() : ''
  if (byteLength(note) > MAX_ARTIFACT_NOTE_BYTES) return undefined
  return { path, note }
}

/**
 * 折一组产物(宽容:坏条目丢弃、按 path 去重、截到上限)。**读**旧数据走这里。
 * @param {unknown} raw 任意值。
 * @returns {Array<{path: string, note: string}>} 规范产物数组(可能为空)。
 */
export function normalizeArtifacts(raw) {
  if (!Array.isArray(raw)) return []
  const out = []
  const seen = new Set()
  for (const entry of raw) {
    const artifact = normalizeArtifact(entry)
    if (artifact === undefined || seen.has(artifact.path)) continue
    seen.add(artifact.path)
    out.push(artifact)
    if (out.length >= MAX_ARTIFACTS) break
  }
  return out
}

/**
 * 校验一组产物(**写**入时用:坏条目报错,不静默丢弃)。
 * @param {unknown} raw 模型给的 artifacts。
 * @param {string} [label] 报错时点名的字段。
 * @returns {Array<{path: string, note: string}>} 规范产物数组(空数组合法 = 清空)。
 * @throws {Error} 不是数组、条目不是对象、path 为空/太长、note 太长、path 重复或超过 MAX_ARTIFACTS。
 */
export function requireArtifacts(raw, label) {
  const name = typeof label === 'string' && label.length > 0 ? label : '产物的 artifacts'
  if (!Array.isArray(raw)) throw new Error(name + ' 必须是数组:[{path, note}](最多 ' + MAX_ARTIFACTS + ' 条)')
  const out = []
  const seen = new Set()
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(name + ' 的每一项必须是 {path, note} 对象')
    }
    if (typeof entry.path !== 'string' || entry.path.trim().length === 0) {
      throw new Error(name + ' 的每一项必须有非空 path(文件路径,例:"C:\\work\\a.md")')
    }
    if (entry.note !== undefined && typeof entry.note !== 'string') {
      throw new Error(name + ' 的 note 必须是字符串')
    }
    const pathBytes = byteLength(entry.path.trim())
    if (pathBytes > MAX_ARTIFACT_PATH_BYTES) {
      throw new Error(name + ' 的 path 太长(' + pathBytes + ' 字节,上限 ' + MAX_ARTIFACT_PATH_BYTES + ')')
    }
    const noteBytes = typeof entry.note === 'string' ? byteLength(entry.note.trim()) : 0
    if (noteBytes > MAX_ARTIFACT_NOTE_BYTES) {
      throw new Error(name + ' 的 note 太长(' + noteBytes + ' 字节,上限 ' + MAX_ARTIFACT_NOTE_BYTES + ')')
    }
    const artifact = normalizeArtifact(entry)
    if (artifact === undefined) throw new Error(name + ' 的 path 不能为空')
    if (seen.has(artifact.path)) throw new Error(name + ' 里 path 重复:' + artifact.path + '(同一份文件只登记一条)')
    seen.add(artifact.path)
    out.push(artifact)
  }
  if (out.length > MAX_ARTIFACTS) throw new Error(name + ' 最多 ' + MAX_ARTIFACTS + ' 条(收到的超了)')
  return out
}

/**
 * 把一条"图片引用"折成规范形状;不合法返回 undefined。
 *
 * 形状必须与宿主 @deepseek-ai/dsh-attachment 的 ImageAttachmentRef 一致 —— 宿主的
 * readImage(ref) 会拿 ref 里的 mediaType / bytes / width / height 与磁盘对象逐项核对,
 * 少一个字段就读不出来(报 ATTACHMENT_CORRUPT)。所以这些字段全部原样存进任务记录。
 *
 * @param {unknown} raw 候选引用。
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
 * 折一组图片引用(去重、截到 MAX_IMAGES);非法条目丢弃,不抛错。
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
 * @param {string} label 报错里的名字。
 * @returns {Array<object>} 规范引用。
 * @throws {Error} 不是数组、单条不合法、格式不支持、超大或超过 MAX_IMAGES。
 */
export function requireImages(raw, label) {
  const name = typeof label === 'string' && label.length > 0 ? label : '图片'
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw)) throw new Error(name + ' 必须是数组')
  if (raw.length > MAX_IMAGES) throw new Error(name + ' 最多 ' + MAX_IMAGES + ' 张(收到 ' + raw.length + ' 张)')
  const out = []
  const seen = new Set()
  let total = 0
  for (const entry of raw) {
    const ref = normalizeImageRef(entry)
    if (ref === undefined) throw new Error(name + ' 的引用不合法(需要 attachmentId / mediaType / bytes / width / height)')
    if (ref.bytes > MAX_IMAGE_BYTES) throw new Error(name + ' 单张超过 ' + Math.floor(MAX_IMAGE_BYTES / 1048576) + 'MB')
    if (seen.has(ref.attachmentId)) continue
    seen.add(ref.attachmentId)
    total += ref.bytes
    if (total > MAX_TASK_IMAGE_BYTES_TOTAL) {
      throw new TaskboardImageLimitError(name + ' 总量超过 ' + Math.floor(MAX_TASK_IMAGE_BYTES_TOTAL / 1048576)
        + 'MB(一条任务上的图片加起来太多)', total)
    }
    out.push(ref)
  }
  return out
}

/**
 * 合并两组图片引用(按 attachmentId 去重,旧图在前、新图在后,总数截到 MAX_IMAGES)。
 *
 * **总量也在这里兜一次**:页面"同一标题再贴几张"走的是合并路径(upsertTask 的 update 分支),
 * 不经过 requireImages —— 少了这道,一条任务能攒到 6×8MB = 48MB。判的是**最终留下那几张**的和
 * (先按 MAX_IMAGES 截断再求和);超了抛 {@link TaskboardImageLimitError},调用方据此不写记录。
 *
 * @param {unknown} previous 已有引用。
 * @param {unknown} incoming 新引用。
 * @returns {Array<object>} 合并结果(≤ MAX_IMAGES 张)。
 * @throws {TaskboardImageLimitError} 合并后总量超过 MAX_TASK_IMAGE_BYTES_TOTAL。
 */
export function mergeImages(previous, incoming) {
  const out = []
  const seen = new Set()
  const collect = (source) => {
    for (const ref of source) {
      if (seen.has(ref.attachmentId)) continue
      seen.add(ref.attachmentId)
      out.push(ref)
      if (out.length >= MAX_IMAGES) return true
    }
    return false
  }
  if (collect(normalizeImages(previous))) return assertImageTotal(out)
  collect(normalizeImages(incoming))
  return assertImageTotal(out)
}

/**
 * 一组图片引用的总字节闸(合并路径用;超限抛错)。
 * @param {Array<object>} list 合并后的引用。
 * @returns {Array<object>} 同一个数组(便于直接 return)。
 * @throws {TaskboardImageLimitError} 总量超过 MAX_TASK_IMAGE_BYTES_TOTAL。
 */
function assertImageTotal(list) {
  let total = 0
  for (const ref of list) total += Number.isSafeInteger(ref.bytes) ? ref.bytes : 0
  if (total > MAX_TASK_IMAGE_BYTES_TOTAL) {
    throw new TaskboardImageLimitError('图片总量超过 ' + Math.floor(MAX_TASK_IMAGE_BYTES_TOTAL / 1048576)
      + 'MB(合并后这条任务上的图加起来太多,当前 ' + (total / 1048576).toFixed(1) + 'MB)', total)
  }
  return list
}

/**
 * 一组图片引用的签名片段(内容签名用;没有图片时是空串)。
 * @param {object} entry 任务。
 * @returns {string} 稳定片段。
 */
export function imagesSignature(entry) {
  const list = entry !== null && typeof entry === 'object' && Array.isArray(entry.images) ? entry.images : []
  return list.map((item) => item.attachmentId).join('~')
}

/**
 * 一条条目(任务/子任务)的产物签名片段(内容签名用;没有产物时是空串)。
 * @param {object} entry 任务或子任务。
 * @returns {string} 稳定片段。
 */
export function artifactsSignature(entry) {
  const list = entry !== null && typeof entry === 'object' && Array.isArray(entry.artifacts) ? entry.artifacts : []
  return list.map((item) => item.path + '=' + item.note).join('~')
}

/**
 * 把外部来的一条子任务折成规范形状;不合法返回 undefined(整条丢弃,不抛错)。
 *
 * 第六轮:挂起的子任务必须带 suspend;旧数据里没有的(或整条被写成字符串的)在这里补
 * {@link legacySuspend}(读时补,日志不改)。
 * 第七轮:子任务可带 artifacts(产物清单);没有产物时**不写这个键**(旧记录一个字节不变)。
 *
 * @param {unknown} raw 字符串或 {id, line, status, suspend?, artifacts?}。
 * @param {number} index 在数组里的序号(用来给缺 id 的旧条目编一个稳定 id)。
 * @param {string} fallbackStatus 旧数据没有子任务状态时沿用的任务状态。
 * @returns {{id: string, status: string, line: string, suspend?: object, artifacts?: Array<object>}|undefined} 规范子任务。
 */
export function normalizeSubtask(raw, index, fallbackStatus) {
  const ordinal = Number.isSafeInteger(index) && index >= 0 ? index : 0
  const generatedId = 's-' + (ordinal + 1) + '-0000'
  const fallback = migrateStatus(fallbackStatus)
  if (typeof raw === 'string') {
    const line = raw.trim()
    if (line.length === 0) return undefined
    // 字符串写法没有地方放理由:挂起状态只能补默认理由(历史数据)
    return fallback === 'suspended'
      ? { id: generatedId, status: fallback, line, suspend: legacySuspend() }
      : { id: generatedId, status: fallback, line }
  }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const line = typeof raw.line === 'string' ? raw.line.trim() : ''
  if (line.length === 0) return undefined
  const rawId = typeof raw.id === 'string' ? raw.id.trim() : ''
  const status = raw.status === undefined ? fallback : migrateStatus(raw.status)
  const subtask = { id: rawId.length > 0 ? rawId : generatedId, status, line }
  if (status === 'suspended') subtask.suspend = normalizeSuspend(raw.suspend, 0) ?? legacySuspend()
  // 第七轮:只有真带产物时才加这个键(旧记录读出来与第六轮完全一样)
  const artifacts = normalizeArtifacts(raw.artifacts)
  if (artifacts.length > 0) subtask.artifacts = artifacts
  return subtask
}

/**
 * 把外部来的一条待决策项折成规范形状;不合法返回 undefined(整条丢弃,不抛错)。
 *
 * 第十三轮:可选的 detail(背景说明)按字节截断后**只在非空时写这个键** ——
 * 旧记录读出来与之前逐字节一致(与 artifacts / images 同一套"没有就不写"口径)。
 *
 * @param {unknown} raw 任意值(来自日志、HTTP 或工具参数)。
 * @param {Set<string>} [subtaskIds] 任务内已有子任务 id(用来把悬空的 subtaskId 归零)。
 * @returns {object|undefined} 规范条目。
 */
export function normalizeDecision(raw, subtaskIds) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const text = typeof raw.text === 'string' ? raw.text.trim() : ''
  if (id.length === 0 || text.length === 0) return undefined
  const status = DECISION_STATUSES.includes(raw.status) ? raw.status : 'open'
  const conclusion = typeof raw.conclusion === 'string' ? raw.conclusion.trim() : ''
  const options = normalizeOptions(raw.options)
  const rawSubtaskId = typeof raw.subtaskId === 'string' ? raw.subtaskId.trim() : ''
  const subtaskId = rawSubtaskId.length > 0 && (subtaskIds === undefined || subtaskIds.has(rawSubtaskId)) ? rawSubtaskId : ''
  const settledBy = DECISION_SETTLED_BY.includes(raw.settledBy) ? raw.settledBy : ''
  const updatedAt = Number.isSafeInteger(raw.updatedAt) && raw.updatedAt >= 0 ? raw.updatedAt : 0
  // 第十三轮:读旧数据时按字节截断(写路径已经拦过,这里只防手改/超长的历史数据)
  const detail = typeof raw.detail === 'string' ? clipBytes(raw.detail.trim(), MAX_DECISION_DETAIL_BYTES) : ''
  const decision = { id, subtaskId, text, status, conclusion, settledBy, options, updatedAt }
  if (detail.length > 0) decision.detail = detail
  return decision
}

/**
 * 把外部来的"挂起理由"折成规范形状;不合法返回 undefined(读旧数据时不抛错)。
 *
 * 规范形状固定四个键:`{kind, reason, decisionId, at}`;与 kind 无关的两个填空串 —— 页面与单测
 * 因此不用判断字段在不在。
 *
 * @param {unknown} raw 任意值(来自日志、HTTP 或工具参数)。
 * @param {number} [at] 写入时间(读旧日志固定 0;给了 raw.at 且合法时以 raw.at 为准)。
 * @returns {{kind: 'decision'|'infeasible', reason: string, decisionId: string, at: number}|undefined} 规范理由。
 */
export function normalizeSuspend(raw, at) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const rawKind = typeof raw.kind === 'string' ? raw.kind.trim().toLowerCase() : ''
  const reason = typeof raw.reason === 'string' ? raw.reason.trim() : ''
  const decisionId = typeof raw.decisionId === 'string' ? raw.decisionId.trim() : ''
  let kind = SUSPEND_KINDS.includes(rawKind) ? rawKind : ''
  // 缺 kind(旧数据 / 手写)时按字段推断:给了 decisionId 当"等决策",给了 reason 当"不可行"
  if (kind.length === 0) {
    if (decisionId.length > 0) kind = 'decision'
    else if (reason.length > 0) kind = 'infeasible'
    else return undefined
  }
  if (kind === 'decision' && decisionId.length === 0) return undefined
  if (kind === 'infeasible' && reason.length === 0) return undefined
  const stamp = Number.isSafeInteger(raw.at) && raw.at >= 0
    ? raw.at
    : Number.isSafeInteger(at) ? at : 0
  return {
    kind,
    reason: kind === 'infeasible' ? reason : '',
    decisionId: kind === 'decision' ? decisionId : '',
    at: stamp,
  }
}

/**
 * 旧数据里"已经挂起但没有理由"的默认理由(第六轮迁移的唯一入口,normalizeTask/normalizeSubtask 调它)。
 * @returns {{kind: 'infeasible', reason: string, decisionId: string, at: number}} 规范理由。
 */
export function legacySuspend() {
  return { kind: 'infeasible', reason: LEGACY_SUSPEND_REASON, decisionId: '', at: 0 }
}

/**
 * 去掉不挂起条目身上的 suspend(状态回到 doing / done 时清掉,不留陈旧理由)。
 * @param {object} entry 任务或子任务。
 * @returns {object} 同一个引用(无需清理时)或去掉 suspend 的新对象。
 */
export function stripSuspend(entry) {
  if (entry === null || typeof entry !== 'object') return entry
  if (entry.status === 'suspended' || entry.suspend === undefined) return entry
  const next = { ...entry }
  delete next.suspend
  return next
}

/**
 * 一条挂起理由的**一句人话**(工具回执、页面与单测共用同一口径)。
 * @param {{kind: string, reason: string, decisionId: string}} suspend 规范理由。
 * @param {object} [task] 所属任务(用于把 decisionId 翻成问题原文)。
 * @returns {string} 形如「等「放哪一页?」」/「依赖的上游功能未发布」。
 */
export function suspendText(suspend, task) {
  if (suspend === null || suspend === undefined || typeof suspend !== 'object') return ''
  if (suspend.kind === 'decision') {
    const decision = Array.isArray(task?.decisions)
      ? task.decisions.find((item) => item.id === suspend.decisionId)
      : undefined
    if (decision === undefined) return '等待决策项 ' + suspend.decisionId
    return '等「' + decision.text + '」' + (decision.status === 'settled' ? '(已答:' + (decision.conclusion || '没填结论') + ')' : '')
  }
  const reason = typeof suspend.reason === 'string' ? suspend.reason.trim() : ''
  return reason.length > 0 ? reason : '（未填原因）'
}

/**
 * 给一条"没挂子任务"的待决策项挑一个承载者(第五轮:决策项一律挂子任务)。
 *
 * 规则是确定性的,好让迁移报告能逐条对上:
 *   · 有 doing 子任务 → 挂第一条 doing(正在推进的那条,问题就卡在它身上);
 *   · 未答项 + 只有 suspended 子任务 → 挂第一条 suspended(挂起也能承接问题);
 *   · 已答项 + 只剩 done 子任务 → 挂第一条(已经答完,不会再和子任务闸门打架);
 *   · 都没有(未答项且子任务全是 done,或一条子任务都没有)→ create = true,由调用方补「待定事项」。
 *
 * @param {Array<object>} subtasks 任务现有子任务。
 * @param {'open'|'settled'} decisionStatus 待决策项状态。
 * @returns {{subtaskId: string, subtaskLine: string, create: boolean}} 承载者(create=true 时 subtaskId 是空串)。
 */
export function pickDecisionHome(subtasks, decisionStatus) {
  const list = Array.isArray(subtasks) ? subtasks : []
  const doing = list.find((item) => item.status === 'doing')
  if (doing !== undefined) return { subtaskId: doing.id, subtaskLine: doing.line, create: false }
  if (decisionStatus === 'open') {
    const suspended = list.find((item) => item.status === 'suspended')
    if (suspended !== undefined) return { subtaskId: suspended.id, subtaskLine: suspended.line, create: false }
    return { subtaskId: '', subtaskLine: CARRIER_SUBTASK_LINE, create: true }
  }
  const any = list[0]
  if (any !== undefined) return { subtaskId: any.id, subtaskLine: any.line, create: false }
  return { subtaskId: '', subtaskLine: CARRIER_SUBTASK_LINE, create: true }
}

/**
 * 自动补出来的「待定事项」子任务该用什么状态。
 * 进行中的任务 → doing;挂起/已完成的任务 → suspended(不冒充 done:done 的子任务身上挂未答项与闸门口径冲突)。
 * @param {string} taskStatus 规范任务状态。
 * @returns {'doing'|'suspended'} 子任务状态。
 */
export function carrierStatusFor(taskStatus) {
  return taskStatus === 'doing' ? 'doing' : 'suspended'
}

/**
 * 把任务里"没挂子任务"的待决策项归位(第五轮迁移的唯一入口,normalizeTask 末尾调用)。
 *
 * 幂等:所有决策项都有 subtaskId 时原样返回**同一个对象**(不新增子任务、不改顺序);
 * 给补出来的子任务编 id 用的是 at=0,所以同一份旧日志读多少次都得到同一个 id。
 *
 * @param {object} task 规范任务(可含 subtaskId 为空串的决策项)。
 * @param {number} [at] 时间戳(只用于编 id 的后四位;迁移固定传 0)。
 * @returns {{task: object, adopted: Array<{decisionId: string, subtaskId: string, subtaskLine: string, created: boolean}>}} 新任务与逐条归属。
 */
export function adoptOrphanDecisions(task, at) {
  if (task === null || typeof task !== 'object') return { task, adopted: [] }
  const decisions = Array.isArray(task.decisions) ? task.decisions : []
  if (!decisions.some((item) => item.subtaskId === '')) return { task, adopted: [] }
  const stamp = Number.isSafeInteger(at) ? at : 0
  const subtasks = (Array.isArray(task.subtasks) ? task.subtasks : []).map((item) => ({ ...item }))
  const nextDecisions = []
  const adopted = []
  for (const decision of decisions) {
    if (decision.subtaskId !== '') {
      nextDecisions.push(decision)
      continue
    }
    const home = pickDecisionHome(subtasks, decision.status)
    let subtaskId = home.subtaskId
    let created = false
    if (home.create) {
      if (subtasks.length >= MAX_SUBTASKS) {
        // 子任务已满:退而挂第一条(总比留一条"任务级未决"强);一条都没有才只能留空
        subtaskId = subtasks.length > 0 ? subtasks[0].id : ''
      } else {
        const carrierStatus = carrierStatusFor(task.status)
        const carrier = { id: nextSubtaskId({ subtasks }, stamp), status: carrierStatus, line: CARRIER_SUBTASK_LINE }
        // 第六轮:挂起的条目必须带理由;迁移补出来的承载体没有真实理由,用同一个默认原因(见设计说明 §16.3)
        if (carrierStatus === 'suspended') carrier.suspend = legacySuspend()
        subtasks.push(carrier)
        subtaskId = carrier.id
        created = true
      }
    }
    const owner = subtasks.find((item) => item.id === subtaskId)
    nextDecisions.push({ ...decision, subtaskId })
    adopted.push({
      decisionId: decision.id,
      subtaskId,
      subtaskLine: owner === undefined ? '' : owner.line,
      created,
    })
  }
  return { task: { ...task, subtasks, decisions: nextDecisions }, adopted }
}

/**
 * 把外部来的一条任务折成规范形状;不合法返回 undefined。
 *
 * **这里是第四轮的迁移入口**(第五轮另加决策项归位、第六轮另加挂起理由补默认值):
 * 旧记录的 status 走 migrateStatus(),旧记录的 outcomes(字符串数组)在没有 subtasks 时折成子任务,
 * 状态沿用任务状态(done 任务的成果 = done 子任务;doing / suspended 任务的成果 = doing / suspended 子任务)。
 *
 * @param {unknown} raw 任意值。
 * @returns {object|undefined} 规范任务。
 */
export function normalizeTask(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  const title = typeof raw.title === 'string' ? raw.title.trim() : ''
  if (id.length === 0 || title.length === 0) return undefined
  const status = migrateStatus(raw.status)
  const subtasks = []
  const seenSubtasks = new Set()
  // 2026-11-25:被 MAX_SUBTASKS 挡下的条数(只有真发生截断时才写这个键,旧记录逐字节不变)
  let subtasksOverflow = 0
  if (Array.isArray(raw.subtasks)) {
    for (let index = 0; index < raw.subtasks.length; index += 1) {
      const subtask = normalizeSubtask(raw.subtasks[index], index, status)
      if (subtask === undefined || seenSubtasks.has(subtask.id)) continue
      if (subtasks.length >= MAX_SUBTASKS) {
        subtasksOverflow += 1
        continue
      }
      seenSubtasks.add(subtask.id)
      subtasks.push(subtask)
    }
  } else if (Array.isArray(raw.outcomes)) {
    for (let index = 0; index < raw.outcomes.length; index += 1) {
      const text = typeof raw.outcomes[index] === 'string' ? raw.outcomes[index].trim() : ''
      if (text.length === 0) continue
      const migrated = { id: 's-' + (index + 1) + '-0000', status, line: text }
      if (seenSubtasks.has(migrated.id)) continue
      if (subtasks.length >= MAX_SUBTASKS) {
        subtasksOverflow += 1
        continue
      }
      seenSubtasks.add(migrated.id)
      subtasks.push(migrated)
    }
  }
  const subtaskIds = new Set(subtasks.map((item) => item.id))
  const decisions = []
  const seenDecisions = new Set()
  let decisionsOverflow = 0
  if (Array.isArray(raw.decisions)) {
    for (const entry of raw.decisions) {
      const decision = normalizeDecision(entry, subtaskIds)
      if (decision === undefined || seenDecisions.has(decision.id)) continue
      if (decisions.length >= MAX_DECISIONS) {
        decisionsOverflow += 1
        continue
      }
      seenDecisions.add(decision.id)
      decisions.push(decision)
    }
  }
  const createdAt = Number.isSafeInteger(raw.createdAt) && raw.createdAt >= 0 ? raw.createdAt : 0
  const updatedAt = Number.isSafeInteger(raw.updatedAt) && raw.updatedAt >= 0 ? raw.updatedAt : createdAt
  const source = raw.source === 'user' ? 'user' : 'model'
  const task = { id, title, status, subtasks, decisions, createdAt, updatedAt, source }
  // 2026-11-25:溢出条数只在真溢出时写键(旧记录读出来逐字节不变)
  if (subtasksOverflow > 0) task.subtasksOverflow = subtasksOverflow
  if (decisionsOverflow > 0) task.decisionsOverflow = decisionsOverflow
  // 第十八轮:用户输入的全文(可选)。没有这个键就是模型建的任务 / 旧记录,**不写键**。
  // 读时按 MAX_TASK_DETAIL_BYTES 截断兜底(与 detail 决策项同一口径:写入报错、读时截断防撑爆)。
  const detail = typeof raw.detail === 'string' ? clipBytes(raw.detail, MAX_TASK_DETAIL_BYTES) : ''
  if (detail.length > 0) task.detail = detail
  // 第十八轮:标题来源。只在**非默认值** provided 时写键,旧记录读出来仍是逐字节不变。
  const titleSource = normalizeTitleSource(raw.titleSource)
  if (titleSource !== undefined && titleSource !== 'provided') task.titleSource = titleSource
  // 第十九轮:标题失败的**原因**(诊断字段)。只在非空时写键 —— 旧记录读出来逐字节不变。
  const titleError = normalizeTitleError(raw.titleError)
  if (titleError !== undefined && titleError.length > 0) task.titleError = titleError
  // 第八轮:任务附件(贴图)只存引用;没有图片时**不写这个键**(旧记录一个字节不变)。
  const images = normalizeImages(raw.images)
  if (images.length > 0) task.images = images
  // 第三十轮:指派代理名单(可选)。没有/清空时不写键(旧记录读出来逐字节不变);缺键 ≡ []。
  const assignedAgents = normalizeAssignedAgents(raw.assignedAgents)
  if (assignedAgents.length > 0) task.assignedAgents = assignedAgents
  // 第六轮:挂起的任务必须带理由;旧数据里没有的补默认理由(读时补,日志一个字节都不改)
  if (status === 'suspended') task.suspend = normalizeSuspend(raw.suspend, 0) ?? legacySuspend()
  // 第五轮:读旧日志时把"任务级决策项"挂到合适的子任务上(没有合适的就补一条「待定事项」)。
  // 幂等 + 只在读的时候发生,日志一个字节都不改。
  return adoptOrphanDecisions(task, 0).task
}

/**
 * 把日志/HTTP 里的板折成规范形状(不可用则空板;重复 id 保留第一条)。
 *
 * **溢出一律可见(2026-11-25)**:以前的读路径在 MAX_TASKS / MAX_SUBTASKS / MAX_DECISIONS
 * 处直接 break —— 超出的条目从板上凭空消失、不计数、没有任何提示("静默截断")。
 * 现在先把原始长度数完,再把被挡下的条数写进 board.overflow(只写非零项,旧记录读出来逐字节不变),
 * 由 taskboard_list 的回执、收口提醒、describeBoard 三处明说"另有 N 条未显示"。
 *
 * **2026-12-17(额度只计未完成任务)**:任务这一档只裁活跃任务(doing / suspended)超出 MAX_TASKS 的部分;
 * done(含页面「归档」)是历史,一条都不裁、不占额度。正常写路径在新增/退回活跃时就挡住超限,
 * 所以这里只对旧日志/手改的脏数据兜底(写路径保证合法数据的活跃任务不超过上限)。
 *
 * @param {unknown} raw 任意值。
 * @returns {{tasks: Array<object>, overflow?: {tasks: number, subtasks: number, decisions: number}}} 规范板(overflow.tasks 只数被挡下的活跃任务)。
 */
export function normalizeBoard(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return emptyBoard()
  const list = Array.isArray(raw.tasks) ? raw.tasks : []
  const tasks = []
  const seen = new Set()
  // 已经在板上的 overflow 要**带下去**:投影折叠存的就是规范化后的板,读一次再规范化一次不能把计数抹掉
  // (带下来的部分是"更早那次截断"留下的,不会与本次新算的重复:本次只可能对 raw.tasks 里超限的部分计数)
  const carried = overflowOf(raw)
  let tasksOverflow = carried.tasks
  let subtasksOverflow = carried.subtasks
  let decisionsOverflow = carried.decisions
  let activeTasks = 0
  for (const entry of list) {
    const task = normalizeTask(entry)
    if (task === undefined || seen.has(task.id)) continue
    if (isActiveTask(task)) {
      if (activeTasks >= MAX_TASKS) {
        tasksOverflow += 1
        continue
      }
      activeTasks += 1
    }
    seen.add(task.id)
    tasks.push(task)
    subtasksOverflow += Number.isSafeInteger(task.subtasksOverflow) ? task.subtasksOverflow : 0
    decisionsOverflow += Number.isSafeInteger(task.decisionsOverflow) ? task.decisionsOverflow : 0
  }
  // 计数键本身是派生的:算完再从任务上摘掉,免得它混进签名/视图/工具输出
  for (const task of tasks) {
    delete task.subtasksOverflow
    delete task.decisionsOverflow
  }
  const board = { tasks }
  if (tasksOverflow > 0 || subtasksOverflow > 0 || decisionsOverflow > 0) {
    board.overflow = { tasks: tasksOverflow, subtasks: subtasksOverflow, decisions: decisionsOverflow }
  }
  return board
}

/**
 * 板的溢出条数(没有溢出时是三个 0)。
 * @param {{overflow?: {tasks?: number, subtasks?: number, decisions?: number}}} board 任意板。
 * @returns {{tasks: number, subtasks: number, decisions: number}} 三档溢出条数。
 */
export function overflowOf(board) {
  const overflow = board !== null && board !== undefined && typeof board === 'object' ? board.overflow : undefined
  const count = (value) => (Number.isSafeInteger(value) && value > 0 ? value : 0)
  return {
    tasks: count(overflow?.tasks),
    subtasks: count(overflow?.subtasks),
    decisions: count(overflow?.decisions),
  }
}

/**
 * 溢出的**一句人话**(空板/无溢出返回空串):工具回执、提醒正文、describeBoard 共用这一份口径。
 * @param {{overflow?: object}} board 任意板。
 * @returns {string} 形如「另有 3 个未完成任务、2 条子任务、1 项待决策项因上限未显示(上限:任务 60 条只计未完成任务…)」。
 */
export function overflowText(board) {
  const overflow = overflowOf(board)
  const parts = []
  if (overflow.tasks > 0) parts.push(overflow.tasks + ' 个未完成任务')
  if (overflow.subtasks > 0) parts.push(overflow.subtasks + ' 条子任务')
  if (overflow.decisions > 0) parts.push(overflow.decisions + ' 项待决策项')
  if (parts.length === 0) return ''
  return '另有 ' + parts.join('、') + '因上限未显示(上限:任务 ' + MAX_TASKS
    + ' 条只计未完成任务(进行中 / 挂起;已完成/已归档不占额度) / 子任务 ' + MAX_SUBTASKS
    + ' / 待决策项 ' + MAX_DECISIONS + (overflow.tasks > 0 ? ';先完成或删除一些未完成任务再新增' : '') + ')'
}

/**
 * 生成一个板内唯一的任务 id(顺序号 + 时间戳后四位,冲突再自增)。
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {number} at 时间戳(毫秒)。
 * @returns {string} 形如 t-3-4821 的 id。
 */
export function nextTaskId(board, at) {
  return nextId(board?.tasks ?? [], 't', at)
}

/**
 * 生成一个任务内唯一的子任务 id。
 * @param {object} task 任务(只需 subtasks)。
 * @param {number} at 时间戳(毫秒)。
 * @returns {string} 形如 s-2-4821 的 id。
 */
export function nextSubtaskId(task, at) {
  return nextId(task?.subtasks ?? [], 's', at)
}

/**
 * 生成一个任务内唯一的待决策项 id。
 * @param {object} task 任务。
 * @param {number} at 时间戳(毫秒)。
 * @returns {string} 形如 d-2-4821 的 id。
 */
export function nextDecisionId(task, at) {
  return nextId(task?.decisions ?? [], 'd', at)
}

/**
 * id 生成器(内部共用)。
 * @param {Array<object>} list 现有条目。
 * @param {string} prefix 前缀字母。
 * @param {number} at 时间戳。
 * @returns {string} 未占用的 id。
 */
function nextId(list, prefix, at) {
  const taken = new Set(list.map((item) => item.id))
  const stamp = String(Math.abs(Math.trunc(at)) % 10000).padStart(4, '0')
  for (let index = 1; index <= 99; index += 1) {
    const candidate = prefix + '-' + index + '-' + stamp
    if (!taken.has(candidate)) return candidate
  }
  return prefix + '-100-' + stamp
}

/**
 * 校验一条标题。
 * @param {unknown} title 候选标题。
 * @returns {string} 去空白后的标题。
 * @throws {Error} 空标题或超过 MAX_TITLE_BYTES。
 */
export function requireTitle(title) {
  const trimmed = typeof title === 'string' ? title.trim() : ''
  if (trimmed.length === 0) throw new Error('任务标题不能为空')
  const bytes = byteLength(trimmed)
  if (bytes > MAX_TITLE_BYTES) throw new Error('任务标题太长(' + bytes + ' 字节,上限 ' + MAX_TITLE_BYTES + ')')
  return trimmed
}

/**
 * 校验任务正文(detail = 用户输入全文,第十八轮)。
 *
 * 与 requireTitle 分开的理由:正文**不需要**"能不能当标题显示"的那套约束,
 * 只需要一个存储上界(MAX_TASK_DETAIL_BYTES)。空串 = 没有正文(删掉这个键),不报错 ——
 * 模型用 taskboard_upsert 建任务时本来就不带正文。
 *
 * @param {unknown} detail 候选正文。
 * @returns {string} 去首尾空白后的正文(可为空串)。
 * @throws {Error} 超过 MAX_TASK_DETAIL_BYTES(报错而不是静默截断)。
 */
export function requireTaskDetail(detail) {
  const trimmed = typeof detail === 'string' ? detail.trim() : ''
  if (trimmed.length === 0) return ''
  const bytes = byteLength(trimmed)
  if (bytes > MAX_TASK_DETAIL_BYTES) {
    throw new Error('任务正文太长(' + bytes + ' 字节,上限 ' + MAX_TASK_DETAIL_BYTES
      + ' ≈ ' + Math.floor(MAX_TASK_DETAIL_BYTES / 3) + ' 汉字);请删短一些再提交,内容没有被截断保存')
  }
  return trimmed
}

/**
 * 从全文里截一段当临时标题(第十八轮:独立模型调用失败/超时/返回空时的兜底)。
 *
 * 取首个非空行(长文常以一句话开头,比硬切前 N 字节更像"标题"),再按字节截到
 * FALLBACK_TITLE_BYTES;两者都做,是因为首行也可能本身就是一大段。
 *
 * @param {unknown} detail 全文。
 * @returns {string} 临时标题(原文为空时返回空串,调用方自行决定用占位文案)。
 */
export function fallbackTitleOf(detail) {
  const text = typeof detail === 'string' ? detail.trim() : ''
  if (text.length === 0) return ''
  const firstLine = text.split(/\r?\n/u).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
  const source = firstLine.length > 0 ? firstLine : text
  return clipBytes(source, FALLBACK_TITLE_BYTES).trim()
}

/**
 * 校验标题来源(第十八轮;不写这个键时视为 provided —— 旧记录一个字节不变)。
 * @param {unknown} raw 候选来源。
 * @returns {string|undefined} 合法来源;非法/缺省返回 undefined(不写这个键)。
 */
export function normalizeTitleSource(raw) {
  return typeof raw === 'string' && TITLE_SOURCES.includes(raw) ? raw : undefined
}

/**
 * 校验标题失败原因(第十九轮)。空串 = "没有失败原因"(调用方据此删键)。
 *
 * @param {unknown} raw 候选原因。
 * @returns {string|undefined} 截断后的原因;空/非字符串返回 undefined(不写这个键)。
 */
export function normalizeTitleError(raw) {
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  if (trimmed.length === 0) return undefined
  return clipBytes(trimmed, MAX_TITLE_ERROR_BYTES)
}

/**
 * 校验一条正文(子任务 / 待决策项)。
 * @param {unknown} text 候选文本。
 * @param {string} label 报错时点名的字段。
 * @returns {string} 去空白后的文本。
 * @throws {Error} 空文本或超过 MAX_TEXT_BYTES。
 */
export function requireText(text, label) {
  const trimmed = typeof text === 'string' ? text.trim() : ''
  const name = typeof label === 'string' && label.length > 0 ? label : '文本'
  if (trimmed.length === 0) throw new Error(name + '不能为空')
  const bytes = byteLength(trimmed)
  if (bytes > MAX_TEXT_BYTES) throw new Error(name + '太长(' + bytes + ' 字节,上限 ' + MAX_TEXT_BYTES + ')')
  return trimmed
}

/**
 * 校验模型"标作废"给的理由(第九轮)。
 *
 * 为什么必填:作废会让闸门放行(未答项不再阻塞子任务 done),没有理由的作废等于悄悄吞掉
 * 一个用户可能还想回答的问题;理由留在 conclusion 里,用户与后续模型都能看出发生了什么。
 *
 * @param {unknown} raw 工具里 decisions[].dismiss(规范形状是 {reason})。
 * @returns {string} 去空白后的理由。
 * @throws {Error} 不是对象 / 缺 reason / reason 为空 / 超过 MAX_TEXT_BYTES。
 */
export function requireDismissReason(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('dismiss 必须是对象:{reason:"为什么这项已作废/过时"}')
  }
  const reason = typeof raw.reason === 'string' ? raw.reason.trim() : ''
  if (reason.length === 0) {
    throw new Error('dismiss.reason 必填:写一句为什么这项已作废/过时(例:选项里的第三页已取消)')
  }
  const bytes = byteLength(reason)
  if (bytes > MAX_TEXT_BYTES) throw new Error('dismiss.reason 太长(' + bytes + ' 字节,上限 ' + MAX_TEXT_BYTES + ')')
  return reason
}

/**
 * 从一批 decisions 变更里挑出"标作废"的目标 id(第九轮;upsertTask 据此放回被挂起的条目)。
 * @param {unknown} entries 本次写入的 decisions 原始数组。
 * @returns {string[]} 去重后的待决策项 id(没有 dismiss 时为空数组)。
 */
export function dismissedDecisionIds(entries) {
  const out = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
    if (entry.dismiss === undefined) continue
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    if (id.length > 0 && !out.includes(id)) out.push(id)
  }
  return out
}

/**
 * 标题归一化键:同一件事写两遍时用它对上(全角/半角、大小写、空白、句末标点都不算差别)。
 *
 * 规则(NFKC → 小写 → 删掉所有空白 → 去句末标点),例:
 * 「重做 任务看板。」/「重做任务看板」/「重做　任务看板」得到同一个键。
 *
 * @param {unknown} title 任意标题。
 * @returns {string} 归一化后的比较键(空标题返回空串)。
 */
export function normalizeTitleKey(title) {
  if (typeof title !== 'string') return ''
  let text = title
  if (typeof text.normalize === 'function') text = text.normalize('NFKC')
  // 空白一律删掉(中文标题常带全角空格;英文少空格只是比较键更宽松,两边同规则不会误配)
  text = text.toLowerCase().replace(/\s+/gu, '')
  return text.replace(/[。．.、,，;；:：!！?？~～\-—]+$/u, '')
}

/**
 * 标题的**宽松**归一化键(第二十二轮第二批,2026-12-05):去掉空白与中英文标点,只留可比较的正文。
 *
 * 用来抓"几乎同名"的重复任务:实测事故里两条任务的标题只差标点 / 空格,按 normalizeTitleKey 比不出,
 * 于是同一件事被建成了两条(t-1-6782 / t-1-1000)。
 *
 * @param {unknown} title 标题。
 * @returns {string} 宽松键(空标题给空串)。
 */
export function looseTitleKey(title) {
  const text = typeof title === 'string' ? title : ''
  return text
    .replace(/[\s\u3000]+/gu, '')
    .replace(/[，。、；：！？“”‘’（）【】《》,.;:!?"'()\[\]<>·…\-—]/gu, '')
    .trim()
}

/**
 * 按**宽松**标题找已有任务(找"几乎同名"的那条;找不到返回 undefined)。
 *
 * 只在工具边界用(模型没给 id 时拦重复),页面那条路不受影响 —— 页面按标题归一化已能命中同一条。
 *
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {unknown} title 待匹配标题。
 * @returns {object|undefined} 命中的规范任务(doing / suspended 优先,再按 updatedAt 倒序)。
 */
export function findTaskByLooseTitle(board, title) {
  const key = looseTitleKey(title)
  if (key.length === 0) return undefined
  const matched = normalizeBoard(board).tasks.filter((task) => looseTitleKey(task.title) === key)
  if (matched.length === 0) return undefined
  const active = matched.filter((task) => task.status !== 'done')
  const pool = active.length > 0 ? active : matched
  return pool.reduce((best, task) => (task.updatedAt > best.updatedAt ? task : best), pool[0])
}

/**
 * 按标题找同一条任务(不动入参)。命中规则:
 *   1. 归一化标题相同;
 *   2. 命中多条时优先未收尾的(doing / suspended),再按 updatedAt 倒序取最近一条。
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {unknown} title 待匹配标题。
 * @returns {object|undefined} 命中的规范任务。
 */
export function findTaskByTitle(board, title) {
  const key = normalizeTitleKey(title)
  if (key.length === 0) return undefined
  const matched = normalizeBoard(board).tasks.filter((task) => normalizeTitleKey(task.title) === key)
  if (matched.length === 0) return undefined
  const active = matched.filter((task) => task.status !== 'done')
  const pool = active.length > 0 ? active : matched
  return pool.reduce((best, task) => (task.updatedAt > best.updatedAt ? task : best), pool[0])
}

/**
 * 一条内容里"挂起理由"的签名片段(没有理由时是空串)。
 * @param {object} entry 任务或子任务。
 * @returns {string} kind + 理由/决策 id 拼成的稳定片段。
 */
export function suspendSignature(entry) {
  const suspend = entry !== null && typeof entry === 'object' ? entry.suspend : undefined
  if (suspend === null || suspend === undefined || typeof suspend !== 'object') return ''
  return [suspend.kind, suspend.reason, suspend.decisionId].join('=')
}

/**
 * 一条任务的内容签名(不含时间戳):判断「这次写入有没有实际变化」。
 * @param {object} task 规范任务。
 * @returns {string} 稳定字符串。
 */
export function taskContentSignature(task) {
  if (task === null || typeof task !== 'object') return ''
  return [
    task.title,
    task.status,
    suspendSignature(task),
    imagesSignature(task),
    // 第十八轮:正文与标题来源都算"内容变化",否则"补上全文"/"标题生成回来了"会被判成 unchanged 丢掉
    typeof task.detail === 'string' ? task.detail : '',
    typeof task.titleSource === 'string' ? task.titleSource : '',
    task.subtasks.map((item) => [item.id, item.status, item.line, suspendSignature(item), artifactsSignature(item)].join('=')).join('\u001e'),
    task.decisions.map((item) => [item.id, item.subtaskId, item.text, item.status, item.conclusion, item.settledBy, item.options.map((option) => option.value).join('~'), item.detail === undefined ? '' : item.detail].join('=')).join('\u001e'),
  ].join('\u001d')
}

/**
 * 一条任务的未答项。
 * @param {object} task 规范任务。
 * @returns {Array<object>} status = open 的待决策项(可能为空)。
 */
export function openDecisionsOf(task) {
  return Array.isArray(task?.decisions) ? task.decisions.filter((item) => item.status === 'open') : []
}

/**
 * 一条任务里还在进行中的子任务。
 * @param {object} task 规范任务。
 * @returns {Array<object>} status = doing 的子任务(可能为空)。
 */
export function activeSubtasksOf(task) {
  return Array.isArray(task?.subtasks) ? task.subtasks.filter((item) => item.status === 'doing') : []
}

/**
 * 一条任务里还没完成的子任务(doing + suspended)。
 *
 * 第五轮起任务级闸门要求**所有子任务都 done**:挂起的子任务也算"没完成",
 * 否则右列会出现"已完成的任务里挂着挂起的子任务"。
 *
 * @param {object} task 规范任务。
 * @returns {Array<object>} status !== done 的子任务(可能为空)。
 */
export function unfinishedSubtasksOf(task) {
  return Array.isArray(task?.subtasks) ? task.subtasks.filter((item) => item.status !== 'done') : []
}

/**
 * 一条子任务身上的未答项。
 * @param {object} task 规范任务。
 * @param {string} subtaskId 子任务 id。
 * @returns {Array<object>} 挂在这条子任务上的 open 待决策项(可能为空)。
 */
export function openDecisionsOfSubtask(task, subtaskId) {
  const id = typeof subtaskId === 'string' ? subtaskId : ''
  return openDecisionsOf(task).filter((item) => item.subtaskId === id)
}

/**
 * 子任务列表的分组顺序(第二十一轮):从上到下「待回答 → 进行中 → 挂起 → 完成」。
 *
 * 组的含义就是"谁该动":最上面是**要人给答案**的,最下面是**已经不用看**的。
 * 「待回答」不是一项子任务状态,而是派生出来的组 —— 判据是它身上有没有未答的待决策项。
 */
export const SUBTASK_GROUP_ORDER = ['waiting', 'doing', 'suspended', 'done']

/**
 * 一条子任务该落在哪个显示组(第二十一轮)。
 *
 * 判定顺序(先命中先算):
 *   1. 它身上有 **open** 的待决策项 → 'waiting'(待回答)—— 无论它自己是 doing / suspended / done;
 *   2. 否则按自己的状态:doing → 'doing',suspended → 'suspended',done → 'done'。
 *
 * 为什么"挂起 + 有未答项"归**待回答**而不是挂起:这一组的定义是"球在用户那边",而一条挂起正卡在
 * 等人拍板上时,用户答完宿主会把它自动放回 doing(voidedSuspendReason / reopenSuspendedByDecisions),
 * 它本来就在"进行中"的前置位置上;放进挂起组会把它和"做不下去、没人能动"的挂起混在一起。
 * 同理,done 子任务身上还挂着未答项属于脏数据(写入路径会拒),但也按待回答显示 —— 先把球露出来。
 *
 * @param {object} task 规范任务(取它的 decisions 判归属)。
 * @param {object} subtask 规范子任务。
 * @returns {'waiting'|'doing'|'suspended'|'done'} 组名(非法输入按 doing 兜底,与 STATUS_LABELS 一致)。
 */
export function subtaskGroupOf(task, subtask) {
  if (subtask === null || typeof subtask !== 'object') return 'doing'
  const id = typeof subtask.id === 'string' ? subtask.id : ''
  if (id.length > 0 && openDecisionsOfSubtask(task, id).length > 0) return 'waiting'
  const status = migrateStatus(subtask.status)
  return status === 'suspended' ? 'suspended' : status === 'done' ? 'done' : 'doing'
}

/**
 * 按显示顺序排一份子任务列表(第二十一轮;纯函数,不改入参、不改记录)。
 *
 * 排序键 = (组顺序, 组内新→旧)。组内"新的在上"用**子任务在数组里的下标倒序**判定,不用 id 里的数字:
 *   · id 形如 `s-1-9027`:中段是 nextId() 现场分配的"第一个未被占用的序号"(删过条目就会复用),
 *     末段是 `时间戳 % 10000`(每 10 秒回绕一次),两者都不单调,当不了创建序;
 *   · 而 `task.subtasks` 这个数组本身只**追加**(mergeSubtasks / appendUserLine / attachOrphanDecisions
 *     都只 push),从不插入或重排,所以下标就是创建序 —— 倒序即"新的在上"。
 *
 * 排序只发生在渲染层:task.subtasks 的原顺序仍决定投影、内容签名与两道闸门,不受影响。
 *
 * @param {object} task 规范任务(取 subtasks 与 decisions)。
 * @returns {Array<object>} 新数组(输入为空 / 非法时给空数组)。
 */
export function orderSubtasks(task) {
  const list = Array.isArray(task?.subtasks) ? task.subtasks : []
  return list
    .map((subtask, index) => ({ subtask, index, group: SUBTASK_GROUP_ORDER.indexOf(subtaskGroupOf(task, subtask)) }))
    .sort((left, right) => (left.group - right.group) || (right.index - left.index))
    .map((entry) => entry.subtask)
}

/**
 * 待决策项分组的显示顺序(第二十三轮):从上到下「未定 → 已定」。
 *
 * 与子任务的 SUBTASK_GROUP_ORDER 同一套思路:**谁该动**的排在上面。
 * 一条子任务往往先挂一个问题、答完又挂下一个 —— 记录里于是成了「已定、未定、已定、未定」,
 * 一眼看不出"还剩几件没定"。按组收拢之后,未定项永远从顶上开始数。
 */
export const DECISION_GROUP_ORDER = ['open', 'settled']

/**
 * 一条待决策项该落在哪个显示组(第二十三轮)。
 *
 * 只认两档:status === 'settled' → 'settled';**其它一律按 'open'**(缺字段、脏数据、旧记录都算没定,
 * 与页面 decisionItem 的兜底一致 —— 宁可把一条怪数据当"未定"摆上去,也不要把它藏进已定组)。
 *
 * 这里**只看** status:'user'(用户已答)与 'model'(模型作废)是已定组内的**来源标记**,不参与分组 ——
 * 拆开会与"未定在上"的直觉打架(用户刚答完的那条会跳到模型作废项前面)。
 *
 * @param {object} decision 规范待决策项(可为脏数据)。
 * @returns {'open'|'settled'} 组名。
 */
export function decisionGroupOf(decision) {
  if (decision === null || typeof decision !== 'object') return 'open'
  return decision.status === 'settled' ? 'settled' : 'open'
}

/**
 * 按显示顺序排一份待决策项列表(第二十三轮;纯函数,不改入参、不改记录)。
 *
 * 排序键 = (组顺序, 原下标)。**组内保持原序**用数组下标兜底,不依赖运行时的排序稳定性:
 *   · 记录里的 decisions 只**追加**(mergeDecisions / adoptOrphanDecisions 都只 push),
 *     所以下标就是创建序,照着它排即可;
 *   · 明确写 index 让排序成为**全序**,V8 之外的引擎(或将来换实现)也不会打乱同组相对次序。
 *
 * 与子任务排序的一处**方向差异**:子任务组内是"新的在上"(下标倒序),这里是"原序不动"(下标正序)——
 * 待决策项的顺序是模型**提问的顺序**,用户正在读这一串问题,倒过来会让他重新找"刚才看到的那条"。
 *
 * @param {Array<object>} list 待决策项(可含脏数据)。
 * @returns {Array<object>} 新数组(输入为空 / 非法时给空数组)。
 */
export function orderDecisions(list) {
  const items = Array.isArray(list) ? list : []
  return items
    .map((decision, index) => ({ decision, index, group: DECISION_GROUP_ORDER.indexOf(decisionGroupOf(decision)) }))
    .sort((left, right) => (left.group - right.group) || (left.index - right.index))
    .map((entry) => entry.decision)
}

/**
 * 两条挂起理由是不是同一条(只比语义,不比写入时间 —— `at` 每次落库都可能变)。
 * 用来区分"这次**重新声明**了挂起"与"沿用上一条记录里的理由"。
 *
 * @param {object|undefined} a 旧理由。
 * @param {object|undefined} b 新理由。
 * @returns {boolean} 语义相同(含两者都为空)。
 */
export function sameSuspend(a, b) {
  if (a === undefined || a === null) return b === undefined || b === null
  if (b === undefined || b === null) return false
  return a.kind === b.kind && (a.reason ?? '') === (b.reason ?? '') && (a.decisionId ?? '') === (b.decisionId ?? '')
}

/**
 * 一条挂起理由是不是**已经失效**:它指的是某条待决策项,而那条项已不再是 open
 * (页面答完 / 模型标作废 / 旧数据里干脆不存在)。
 *
 * 失效的理由不再代表"在等某件事":拦着收尾只会让模型先去手动改状态,而报错还会说成
 * "这条待决策项已经答过了,不能再当挂起理由" —— 与真正卡住的完成闸门无关。
 * `kind:'infeasible'`(做不下去的原因)没有"会被解决"的语义,永远不算失效。
 *
 * @param {object} task 规范任务(要用它的 decisions 判)。
 * @param {object|undefined} suspend 规范挂起理由。
 * @returns {{voided: boolean, decisionId: string}} 是否失效 + 指向的待决策项 id(没有时为空串)。
 */
export function voidedSuspendReason(task, suspend) {
  if (suspend === null || suspend === undefined || typeof suspend !== 'object') return { voided: false, decisionId: '' }
  if (suspend.kind !== 'decision') return { voided: false, decisionId: '' }
  const decisionId = typeof suspend.decisionId === 'string' ? suspend.decisionId : ''
  const decisions = Array.isArray(task?.decisions) ? task.decisions : []
  const hit = decisions.find((item) => item.id === decisionId)
  return { voided: hit === undefined || hit.status !== 'open', decisionId }
}

/**
 * 一条任务里"挂起理由已失效"的子任务(见 {@link voidedSuspendReason})。
 * @param {object} task 规范任务。
 * @returns {Array<object>} status = suspended 且理由失效的子任务(可能为空)。
 */
export function voidSuspendedSubtasksOf(task) {
  return (Array.isArray(task?.subtasks) ? task.subtasks : []).filter((item) => item.status === 'suspended'
    && voidedSuspendReason(task, item.suspend).voided)
}

/**
 * 「不能收尾」的结构化原因:给工具报错与页面提示共用同一份清单。
 *
 * 第五轮口径:任务置 done 要求 **所有子任务都 done** 且 **所有决策项都已答**。
 * @param {object} task 规范任务。
 * @returns {{taskId: string, title: string, open: Array<object>, unfinishedSubtasks: Array<object>, message: string}|undefined} 原因(可收尾时 undefined)。
 */
export function completionBlocker(task) {
  const open = openDecisionsOf(task)
  const unfinished = unfinishedSubtasksOf(task)
  if (open.length === 0 && unfinished.length === 0) return undefined
  const lines = []
  open.forEach((item) => {
    const optionText = item.options.length > 0
      ? '(选项:' + item.options.map((option) => option.label).join(' / ') + ')'
      : '(无选项)'
    const owner = Array.isArray(task.subtasks) ? task.subtasks.find((subtask) => subtask.id === item.subtaskId) : undefined
    const where = owner === undefined ? '' : '在子任务「' + owner.line + '」上 '
    lines.push('  ' + (lines.length + 1) + '. 未答:' + where + '「' + item.text + '」' + optionText + '  [id: ' + item.id + ']')
  })
  for (const item of unfinished) {
    lines.push('  ' + (lines.length + 1) + '. 子任务没完成:「' + item.line + '」(当前 ' + STATUS_LABELS[item.status] + ')  [id: ' + item.id + ']')
  }
  const parts = []
  if (open.length > 0) parts.push(open.length + ' 项未答')
  if (unfinished.length > 0) parts.push(unfinished.length + ' 条子任务没完成')
  return {
    taskId: task.id,
    title: task.title,
    open: open.map((item) => ({ id: item.id, subtaskId: item.subtaskId, text: item.text, options: item.options.map((option) => ({ ...option })) })),
    unfinishedSubtasks: unfinished.map((item) => ({ id: item.id, status: item.status, line: item.line })),
    message: '不能把「' + task.title + '」置为完成:还有 ' + parts.join('、') + ' ——\n' + lines.join('\n')
      + '\n收尾要求:所有子任务都 done,且所有决策项都已答(已作废/过时的项可用 dismiss 标作废)。'
      + '答完问题、把子任务逐个置 done;'
      + '要留活口就把任务改成 suspended(挂起)+ suspend 理由(一条待决策项或一段不可行原因,没有理由会被拒)。',
  }
}

/** 收尾被拦(仍有未答项或没完成的子任务)的结构化错误:code 供路由/工具区分「业务拒绝」与「参数错误」。 */
export class TaskboardBlockedError extends Error {
  /**
   * @param {{taskId: string, title: string, open: Array<object>, unfinishedSubtasks: Array<object>, message: string}} blocker 结构化原因。
   */
  constructor(blocker) {
    super(blocker.message)
    this.name = 'TaskboardBlockedError'
    this.code = 'TASKBOARD_NOT_COMPLETABLE'
    this.blocker = blocker
  }
}

/**
 * 校验"置为完成"这一动作:仍有未答项或没完成的子任务就抛 TaskboardBlockedError。
 * @param {object} task 变更后的规范任务。
 * @returns {void}
 * @throws {TaskboardBlockedError} 还不能收尾。
 */
export function assertCompletable(task) {
  const blocker = completionBlocker(task)
  if (blocker !== undefined) throw new TaskboardBlockedError(blocker)
}

/**
 * 子任务闸门的结构化原因(第五轮):这条子任务要置 done,但它身上还有未答项。
 * @param {object} task 任务的**下一版**(已含新的子任务状态)。
 * @param {object} subtask 要置 done 的那条子任务。
 * @returns {{taskId: string, title: string, subtaskId: string, line: string, open: Array<object>, message: string}|undefined} 原因(可置 done 时 undefined)。
 */
export function subtaskCompletionBlocker(task, subtask) {
  if (task === null || typeof task !== 'object' || subtask === null || typeof subtask !== 'object') return undefined
  const open = openDecisionsOfSubtask(task, subtask.id)
  if (open.length === 0) return undefined
  const lines = open.map((item, index) => {
    const optionText = item.options.length > 0
      ? '(选项:' + item.options.map((option) => option.label).join(' / ') + ')'
      : '(无选项)'
    return '  ' + (index + 1) + '. 未答:「' + item.text + '」' + optionText + '  [id: ' + item.id + ']'
  })
  return {
    taskId: task.id,
    title: task.title,
    subtaskId: subtask.id,
    line: subtask.line,
    open: open.map((item) => ({ id: item.id, text: item.text, options: item.options.map((option) => ({ ...option })) })),
    message: '不能把「' + task.title + '」的子任务「' + subtask.line + '」[' + subtask.id + '] 置为完成:'
      + '它身上还有 ' + open.length + ' 项没答 ——\n' + lines.join('\n')
      + '\n出口:先在页面上答完这些项(选项已不适用的用 dismiss:{reason} 标作废),或把这条子任务改成 suspended(挂起)+ suspend 理由'
      + '(一条待决策项或一段不可行原因,没有理由会被拒);有未答项的子任务不能置 done。',
  }
}

/** 子任务收尾被拦(它身上还有未答项)的结构化错误:code 供路由/工具区分「业务拒绝」与「参数错误」。 */
export class TaskboardSubtaskBlockedError extends Error {
  /**
   * @param {{taskId: string, title: string, subtaskId: string, line: string, open: Array<object>, message: string}} blocker 结构化原因。
   */
  constructor(blocker) {
    super(blocker.message)
    this.name = 'TaskboardSubtaskBlockedError'
    this.code = 'TASKBOARD_SUBTASK_NOT_COMPLETABLE'
    this.blocker = blocker
  }
}

/**
 * 校验"把这条子任务置为完成":它身上还有未答项就抛 TaskboardSubtaskBlockedError。
 * @param {object} task 任务的下一版(含新状态)。
 * @param {object} subtask 这条子任务(下一版)。
 * @returns {void}
 * @throws {TaskboardSubtaskBlockedError} 还有未答项。
 */
export function assertSubtaskCompletable(task, subtask) {
  const blocker = subtaskCompletionBlocker(task, subtask)
  if (blocker !== undefined) throw new TaskboardSubtaskBlockedError(blocker)
}

/**
 * 找出本次**新置为 done**、且身上还有未答项的子任务(upsert 的闸门入口)。
 *
 * 只看"新置 done"的转换:老数据里已经不一致的(done 子任务挂着未答项)不在这里拦,
 * 否则模型连修都修不了 —— 修法是先答完,或把子任务改回 doing / suspended。
 *
 * @param {Array<object>} previousSubtasks 变更前的子任务。
 * @param {object} task 变更后的规范任务。
 * @returns {Array<object>} 违规清单(subtaskCompletionBlocker 的数组;空 = 通过)。
 */
export function subtaskCompletionBlockers(previousSubtasks, task) {
  const before = Array.isArray(previousSubtasks) ? previousSubtasks : []
  const blockers = []
  for (const subtask of Array.isArray(task?.subtasks) ? task.subtasks : []) {
    if (subtask.status !== 'done') continue
    const previous = before.find((item) => item.id === subtask.id)
    if (previous !== undefined && previous.status === 'done') continue
    const blocker = subtaskCompletionBlocker(task, subtask)
    if (blocker !== undefined) blockers.push(blocker)
  }
  return blockers
}

/** 挂起没给理由(或理由指错)的结构化错误:code 供工具/路由区分「业务拒绝」与「参数错误」。 */
export class TaskboardSuspendReasonError extends Error {
  /**
   * @param {{subject: string, detail: string, options: Array<string>, message: string}} blocker 结构化原因。
   */
  constructor(blocker) {
    super(blocker.message)
    this.name = 'TaskboardSuspendReasonError'
    this.code = 'TASKBOARD_SUSPEND_REASON_REQUIRED'
    this.blocker = blocker
  }
}

/**
 * 造一条"挂起没给理由"的错误正文(工具报错、HTTP 回执、单测共用同一口径)。
 * @param {string} subject 被挂起的那条(形如「任务「A」」/「「A」的子任务「做 A」」)。
 * @param {string} [detail] 具体哪一步不对(缺字段 / 决策项不存在 / 已答 / 挂错子任务)。
 * @param {string[]} [options] 可选的未答决策项(给人照着改)。
 * @returns {{subject: string, detail: string, options: Array<string>, message: string}} 结构化原因。
 */
export function suspendReasonBlocker(subject, detail, options) {
  const extra = typeof detail === 'string' && detail.length > 0 ? detail : ''
  const choices = Array.isArray(options) ? options.filter((item) => typeof item === 'string' && item.length > 0) : []
  return {
    subject,
    detail: extra,
    options: choices,
    message: '不能把' + subject + '改成挂起:挂起必须给理由(二选一)。\n'
      + '  ① 一条待决策项:suspend:{kind:"decision", decisionId} —— 指向本任务里还没答的一项\n'
      + '     (决定需要用户拍板时先用 decisions 建一条,subtaskId 必填;新建的项可以直接在这里引用)\n'
      + '  ② 一段不可行原因:suspend:{kind:"infeasible", reason} —— 例:「依赖的上游功能未发布」\n'
      + (extra.length > 0 ? extra + '\n' : '')
      + (choices.length > 0 ? '可用的未答项:' + choices.join('、') + '\n' : '')
      + '没有理由的挂起会既不进收口提醒、也没人知道卡在哪;要留活口就二选一。',
  }
}

/**
 * 把一条"待决策项"理由对到本任务里真实存在、还没答、且挂在指定子任务上的那一项。
 * @param {object} task 变更后的任务(决策项已合并)。
 * @param {string} decisionId 理由里写的决策项 id。
 * @param {string} [subtaskId] 子任务级挂起时要求该项挂在这条子任务上(任务级不传)。
 * @returns {{ok: boolean, detail: string, options: Array<string>}} 判定与可选项清单。
 */
export function matchSuspendDecision(task, decisionId, subtaskId) {
  const decisions = Array.isArray(task?.decisions) ? task.decisions : []
  const open = decisions.filter((item) => item.status === 'open')
  const scoped = typeof subtaskId === 'string' && subtaskId.length > 0
    ? open.filter((item) => item.subtaskId === subtaskId)
    : open
  const options = scoped.map((item) => item.id + '「' + item.text + '」')
  const id = typeof decisionId === 'string' ? decisionId.trim() : ''
  const hit = decisions.find((item) => item.id === id)
  if (hit === undefined) return { ok: false, detail: '没有这个待决策项:' + (id.length > 0 ? id : '(空)'), options }
  if (hit.status !== 'open') return { ok: false, detail: '这条待决策项已经答过了,不能再当挂起理由:' + id, options }
  if (scoped.every((item) => item.id !== id)) return { ok: false, detail: '这条待决策项没挂在「' + subtaskId + '」上,不能当它的挂起理由:' + id, options }
  return { ok: true, detail: '', options }
}

/**
 * 定一条任务级的挂起理由(第六轮的唯一入口,upsertTask 调它)。
 *
 * 不变式:**status === 'suspended' ⇔ suspend 非空**。
 *   · 不在挂起:带了 suspend 就是误用 → 报错(免得模型以为记下了理由);
 *   · 已在挂起且这次没给新理由:沿用原记录(重复声明挂起不需要每次都写理由);
 *   · 其余(新挂起 / 换理由):必须给合法的 suspend,且 decision 类要指到本任务里未答的那一项。
 *
 * @param {object} task 变更后的任务(子任务与决策项都已合并)。
 * @param {object|undefined} previous 变更前的任务(判断"是否本来就挂起")。
 * @param {unknown} rawSuspend 本次传的 suspend(可空)。
 * @param {number} at 时间戳。
 * @returns {object|undefined} 规范理由(不在挂起时 undefined)。
 * @throws {TaskboardSuspendReasonError} 挂起没给理由、理由不合法或指错。
 */
export function taskSuspendFor(task, previous, rawSuspend, at) {
  if (task.status !== 'suspended') {
    if (rawSuspend !== undefined) {
      const blocker = suspendReasonBlocker('「' + task.title + '」', '这次没有把任务改成 suspended,suspend 只在挂起时用')
      throw new TaskboardSuspendReasonError(blocker)
    }
    return undefined
  }
  if (rawSuspend === undefined) {
    const kept = previous !== undefined && previous !== null && previous.status === 'suspended' ? previous.suspend : undefined
    if (kept !== undefined) return kept
    throw new TaskboardSuspendReasonError(suspendReasonBlocker('「' + task.title + '」', '缺少 suspend 字段'))
  }
  const candidate = normalizeSuspend(rawSuspend, at)
  if (candidate === undefined) {
    throw new TaskboardSuspendReasonError(suspendReasonBlocker('「' + task.title + '」',
      'suspend 不合法(decision 类要 decisionId,infeasible 类要非空 reason)',
      openDecisionsOf(task).map((item) => item.id + '「' + item.text + '」')))
  }
  if (candidate.kind === 'decision') {
    const matched = matchSuspendDecision(task, candidate.decisionId)
    if (matched.ok !== true) throw new TaskboardSuspendReasonError(suspendReasonBlocker('「' + task.title + '」', matched.detail, matched.options))
  }
  return candidate
}

/**
 * 定一条子任务级的挂起理由(与 {@link taskSuspendFor} 同一口径,decision 类必须挂在这条子任务上)。
 * @param {object} task 变更后的任务(决策项已合并)。
 * @param {object|undefined} previousSubtask 变更前的这条子任务(判断"是否本来就挂起")。
 * @param {object} subtask 变更后的这条子任务(要挂起时 suspend 已由 mergeSubtasks 落在它身上)。
 * @param {unknown} rawSuspend 本次传的 suspend(可空)。
 * @param {number} at 时间戳。
 * @returns {object|undefined} 规范理由(不在挂起时 undefined)。
 * @throws {TaskboardSuspendReasonError} 挂起没给理由、理由不合法或指错。
 */
export function subtaskSuspendFor(task, previousSubtask, subtask, rawSuspend, at) {
  const subject = '「' + task.title + '」的子任务「' + subtask.line + '」'
  if (subtask.status !== 'suspended') {
    if (rawSuspend !== undefined) {
      throw new TaskboardSuspendReasonError(suspendReasonBlocker(subject, '这次没有把子任务改成 suspended,suspend 只在挂起时用'))
    }
    return undefined
  }
  if (rawSuspend === undefined) {
    const kept = previousSubtask !== undefined && previousSubtask !== null && previousSubtask.status === 'suspended'
      ? previousSubtask.suspend
      : undefined
    if (kept !== undefined) return kept
    throw new TaskboardSuspendReasonError(suspendReasonBlocker(subject, '缺少 suspend 字段'))
  }
  const candidate = normalizeSuspend(rawSuspend, at)
  if (candidate === undefined) {
    throw new TaskboardSuspendReasonError(suspendReasonBlocker(subject,
      'suspend 不合法(decision 类要 decisionId,infeasible 类要非空 reason)',
      openDecisionsOfSubtask(task, subtask.id).map((item) => item.id + '「' + item.text + '」')))
  }
  if (candidate.kind === 'decision') {
    const matched = matchSuspendDecision(task, candidate.decisionId, subtask.id)
    if (matched.ok !== true) throw new TaskboardSuspendReasonError(suspendReasonBlocker(subject, matched.detail, matched.options))
  }
  return candidate
}

/**
 * 新增或更新一条任务(纯函数:返回新板,不动入参)。
 *
 * **同一件事就是同一条任务**:带 id 精确命中;不带 id 但标题归一化命中已有任务 → 更新那一条;
 * 都没有才新建。所以模型重复描述同一件事不会在板上堆出多条。
 *
 * 四条不变量在这里落地(第五轮把闸门从任务级下沉到子任务级):
 *   · 子任务置 done 但它身上还有未答项 → 抛 TaskboardSubtaskBlockedError(带清单);
 *   · 任务置 done 时仍有未答项,或还有没 done 的子任务 → 抛 TaskboardBlockedError(带清单);
 *   · 给已完成任务新增未答项或新增没完成的子任务 → 状态自动退回 doing(reopened);
 *   · 待决策项只新建未定项、且必须挂在子任务上,不接受 status / conclusion(模型不能替用户作答)。
 *
 * 子任务与待决策项都是**追加 + 可按 id 更新**,不做整条覆盖;内容与写入前完全一致时返回
 * action:'unchanged' 且不推进 updatedAt(重复提交幂等)。
 *
 * 第十五轮:**一次调用内解析临时引用**。子任务条目可带 `ref`(如 "s1"),同一批 decisions 可用
 * `subtaskRef:"s1"` 指它;子任务先落、id 生成后立刻替换,于是"新建子任务 + 挂决策项"不必再 list 回读。
 * 不写 ref / subtaskRef 时行为与之前逐字节一致。
 *
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {object} patch 变更:id / title / status / subtasks / decisions / at / source / orphanDecisions。
 *   orphanDecisions = 'carrier' 时(只有页面「新建任务」用它),没写 subtaskId 的决策项自动挂到
 *   一条「待定事项」子任务上;模型走工具那条路不支持它 —— 模型必须自己指明 subtaskId。
 *   subtasks 元素与 decisions 元素都可带 ref / subtaskRef(见 resolveSubtaskRefs)。
 * @returns {{board: object, task: object, created: boolean, action: string, matchedBy: string, reopened: boolean}} 新板与结果。
 * @throws {Error} 标题非法、status 非法、id 不存在、决策项没挂子任务,或新增/退回的活跃任务会让未完成任务超过 MAX_TASKS。
 * @throws {TaskboardSubtaskBlockedError} 子任务置 done 但它身上还有未答项。
 * @throws {TaskboardBlockedError} 任务置 done 但还不能收尾。
 */
export function upsertTask(board, patch) {
  const current = normalizeBoard(board)
  const at = Number.isSafeInteger(patch?.at) ? patch.at : 0
  const requested = typeof patch?.id === 'string' ? patch.id.trim() : ''
  if (patch?.status !== undefined && !TASK_STATUSES.includes(patch.status)) {
    throw new Error('任务状态必须是 ' + TASK_STATUSES.join(' / ') + '(todo / blocked / shelved 已取消),收到 ' + JSON.stringify(patch.status))
  }
  let matchedBy = 'new'
  let existingIndex = -1
  if (requested.length > 0) {
    existingIndex = current.tasks.findIndex((task) => task.id === requested)
    if (existingIndex < 0) throw new Error('没有这个任务:' + requested)
    matchedBy = 'id'
  } else if (typeof patch?.title === 'string') {
    const hit = findTaskByTitle(current, patch.title)
    if (hit !== undefined) {
      existingIndex = current.tasks.findIndex((task) => task.id === hit.id)
      matchedBy = 'title'
    }
  }
  if (existingIndex >= 0) {
    const previous = current.tasks[existingIndex]
    let next = {
      ...previous,
      subtasks: previous.subtasks.map((item) => ({ ...item })),
      decisions: previous.decisions.map((item) => ({ ...item })),
    }
    // 按标题命中时保留板上原来的写法(只换大小写/空格不算改名);按 id 命中才允许改标题
    if (patch?.title !== undefined && matchedBy === 'id') next.title = requireTitle(patch.title)
    if (patch?.status !== undefined) next.status = patch.status
    // 第十八轮:正文按 id 命中才覆盖(给空串 = 删掉这个键,与 decisions[].detail 同口径);
    // 标题来源同理 —— 标题回写时一并更新,让 UI 知道"生成中 / 已生成 / 自动截取"。
    if (patch?.detail !== undefined && matchedBy === 'id') {
      const detail = requireTaskDetail(patch.detail)
      if (detail.length > 0) next.detail = detail
      else delete next.detail
    }
    if (patch?.titleSource !== undefined && matchedBy === 'id') {
      const titleSource = normalizeTitleSource(patch.titleSource)
      if (titleSource !== undefined && titleSource !== 'provided') next.titleSource = titleSource
      else delete next.titleSource
    }
    // 第十九轮:标题失败原因(诊断字段)。给空串 = 删掉这个键(标题重生成功后清掉旧原因)。
    if (patch?.titleError !== undefined && matchedBy === 'id') {
      const titleError = normalizeTitleError(patch.titleError)
      if (titleError !== undefined) next.titleError = titleError
      else delete next.titleError
    }
    // 第十五轮:先落子任务(顺手记 ref → id),再把决策项的 subtaskRef 换成真实 id —— 同一次调用内解析
    const subtaskRefs = new Map()
    if (Array.isArray(patch?.subtasks)) next.subtasks = mergeSubtasks(previous.subtasks, patch.subtasks, at, subtaskRefs)
    if (Array.isArray(patch?.decisions)) {
      const incoming = resolveSubtaskRefs(patch.decisions, subtaskRefs)
      const prepared = patch?.orphanDecisions === 'carrier'
        ? attachOrphanDecisions(next.subtasks, incoming, next.status, at)
        : { subtasks: next.subtasks, decisions: incoming }
      next.subtasks = prepared.subtasks
      next.decisions = mergeDecisions(previous.decisions, prepared.decisions, at, next.subtasks)
    }
    // 第九轮:模型标作废 = 这条待决策项不再需要答案 ⇒ 指着它的挂起理由失效,条目放回 doing。
    // 只在本次**显式给了新 suspend** 时不放回:那种情况交给 taskSuspendFor / settleSubtaskSuspend
    // 校验(指着已定项会被拒),而不是被这里悄悄改回 doing。
    let reopened = false
    let revived = false
    const dismissed = dismissedDecisionIds(patch?.decisions)
    if (dismissed.length > 0) {
      const keepSubtasks = new Set()
      for (const entry of Array.isArray(patch?.subtasks) ? patch.subtasks : []) {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) continue
        if (entry.status !== 'suspended' || entry.suspend === undefined) continue
        const entryId = typeof entry.id === 'string' ? entry.id.trim() : ''
        if (entryId.length > 0) keepSubtasks.add(entryId)
      }
      const revivedResult = reopenSuspendedByDecisions(next, dismissed, {
        keepTaskSuspended: patch?.status === 'suspended' && patch?.suspend !== undefined,
        keepSubtaskSuspended: keepSubtasks,
      })
      if (revivedResult.reopened) {
        next = revivedResult.task
        revived = true
      }
    }
    // 第八轮:同一标题再贴图 = 往已有任务上**追加**图片(按 attachmentId 去重,旧图排在前面)。
    if (Array.isArray(patch?.images)) {
      const merged = mergeImages(previous.images, patch.images)
      if (merged.length > 0) next.images = merged
      else delete next.images
    }
    // 第六轮挂起理由闸门:任务与每条子任务都要满足「suspended ⇔ suspend 非空」。
    // 放在完成闸门之前:把任务置挂起时不该被"还没完成"拦(挂起本来就是留活口的出口)。
    const taskSuspend = taskSuspendFor(next, previous, patch?.suspend, at)
    if (taskSuspend === undefined) delete next.suspend
    else next.suspend = taskSuspend
    next.subtasks = next.subtasks.map((subtask) => settleSubtaskSuspend(next, previous.subtasks, subtask, at))
    // 挂起理由已失效的子任务(第九轮补口):它指的是某条已答/已作废/已不存在的待决策项,
    // 已经没有"在等某件事"的含义,不该再当"没完成"的理由。按本次写入的意图收场:
    //   · 这次要收尾(status = done)→ 直接算完成,不用先手动改状态再补一次调用;
    //   · 其余写入 → 放回 doing 并清掉理由(与 dismiss 触发的 reopenSuspendedByDecisions 同一口径)。
    // 只放行理由**确实失效**的:kind:'infeasible'(做不下去的原因)与仍 open 的决策项照旧拦住。
    const voidedSubtasks = voidSuspendedSubtasksOf(next)
    let voidedCompleted = 0
    let voidedRevived = 0
    if (voidedSubtasks.length > 0) {
      const completing = next.status === 'done'
      const voidedIds = new Set(voidedSubtasks.map((item) => item.id))
      next.subtasks = next.subtasks.map((subtask) => {
        if (!voidedIds.has(subtask.id)) return subtask
        if (completing) {
          voidedCompleted += 1
          return stripSuspend({ ...subtask, status: 'done' })
        }
        voidedRevived += 1
        return stripSuspend({ ...subtask, status: 'doing' })
      })
    }
    // 第五轮子任务闸门:先于任务闸门判,错误信息更贴近"卡在哪一条子任务上"
    const subtaskBlocked = subtaskCompletionBlockers(previous.subtasks, next)
    if (subtaskBlocked.length > 0) throw new TaskboardSubtaskBlockedError(subtaskBlocked[0])
    if (next.status === 'done' && patch?.status === 'done') assertCompletable(next)
    if (next.status === 'done' && patch?.status !== 'done'
      && (openDecisionsOf(next).length > 0 || unfinishedSubtasksOf(next).length > 0)) {
      next.status = 'doing'
      reopened = true
    }
    // 2026-12-17:额度只计未完成任务,但把已完成任务改回活跃(显式改状态,或塞入未完成项被引擎自动退回)
    // 是净增一条活跃任务,同样要占额度;否则退回一次就会让活跃数越过上限、读侧还得裁掉真正在做的活。
    if (!isActiveTask(previous) && isActiveTask(next) && activeTaskCountOf(current) >= MAX_TASKS) {
      throw new Error(activeQuotaFullMessage(current, '再把它退回进行中'))
    }
    if (taskContentSignature(next) === taskContentSignature(previous)) {
      return {
        board: current, task: previous, created: false, action: 'unchanged', matchedBy,
        reopened: false, revived: false, voidedCompleted: 0, voidedRevived: 0,
      }
    }
    next.updatedAt = at
    const tasks = [...current.tasks]
    tasks[existingIndex] = next
    return {
      board: { tasks }, task: next, created: false, action: 'updated', matchedBy,
      reopened, revived, voidedCompleted, voidedRevived,
    }
  }
  const status = patch?.status === undefined ? 'doing' : migrateStatus(patch.status)
  // 2026-12-17:额度只计未完成任务。done 不占额度,直接新建一条已完成记录(历史)不需要腾位置;
  // 新建 doing / suspended 则要占一个额度,满 60 条未完成任务时拒绝并说明只统计哪类任务。
  if (isActiveTask({ status }) && activeTaskCountOf(current) >= MAX_TASKS) {
    throw new Error(activeQuotaFullMessage(current, '再新增任务'))
  }
  const title = requireTitle(patch?.title)
  // 先落子任务再挂 decision:decision.subtaskId 要指向本次新建出来的子任务 id
  // 第十五轮:同一次调用里写的 subtaskRef 在这里解析(新建任务这条路上子任务也全是新的)
  const freshRefs = new Map()
  let freshSubtasks = mergeSubtasks([], Array.isArray(patch?.subtasks) ? patch.subtasks : [], at, freshRefs)
  let freshDecisions = Array.isArray(patch?.decisions) ? resolveSubtaskRefs(patch.decisions, freshRefs) : []
  if (patch?.orphanDecisions === 'carrier' && freshDecisions.length > 0) {
    const prepared = attachOrphanDecisions(freshSubtasks, freshDecisions, status, at)
    freshSubtasks = prepared.subtasks
    freshDecisions = prepared.decisions
  }
  const task = {
    id: nextTaskId(current, at),
    title,
    status,
    subtasks: freshSubtasks,
    decisions: mergeDecisions([], freshDecisions, at, freshSubtasks),
    createdAt: at,
    updatedAt: at,
    source: patch?.source === 'user' ? 'user' : 'model',
  }
  // 第八轮:新建时可以直接带图片引用(页面表单贴的图,字节在宿主 attachments store 里)
  const freshImages = normalizeImages(patch?.images)
  if (freshImages.length > 0) task.images = freshImages
  // 第十八轮:新建时带用户输入的全文与标题来源(页面新建走这条;模型建任务不带,键不写)
  const freshDetail = requireTaskDetail(patch?.detail)
  if (freshDetail.length > 0) task.detail = freshDetail
  const freshTitleSource = normalizeTitleSource(patch?.titleSource)
  if (freshTitleSource !== undefined && freshTitleSource !== 'provided') task.titleSource = freshTitleSource
  // 第十九轮:新建时也可以直接带失败原因(目前只有测试/排障会这么写;正常由标题回写补)
  const freshTitleError = normalizeTitleError(patch?.titleError)
  if (freshTitleError !== undefined) task.titleError = freshTitleError
  // 第六轮:新任务也可能直接以 suspended 建(必须同时给理由);子任务同理
  const taskSuspend = taskSuspendFor(task, undefined, patch?.suspend, at)
  if (taskSuspend === undefined) delete task.suspend
  else task.suspend = taskSuspend
  task.subtasks = task.subtasks.map((subtask) => settleSubtaskSuspend(task, [], subtask, at))
  const subtaskBlocked = subtaskCompletionBlockers([], task)
  if (subtaskBlocked.length > 0) throw new TaskboardSubtaskBlockedError(subtaskBlocked[0])
  if (task.status === 'done') assertCompletable(task)
  return {
    board: { tasks: [...current.tasks, task] }, task, created: true, action: 'created', matchedBy: 'new',
    reopened: false, revived: false, voidedCompleted: 0, voidedRevived: 0,
  }
}

/**
 * 定一条子任务的挂起理由并落到条目上(upsertTask 共用:新建任务时 previousSubtasks 传空数组)。
 *
 * 为什么理由要在这里"落"而不是在 mergeSubtasks:decision 类理由要校验 decisionId 是否存在、未答、
 * 且挂在这条子任务上 —— 只有决策项合并完之后才能判。
 *
 * @param {object} task 变更后的任务(决策项已合并)。
 * @param {Array<object>} previousSubtasks 变更前的子任务。
 * @param {object} subtask 变更后的子任务。
 * @param {number} at 时间戳。
 * @returns {object} 新条目(不在挂起时没有 suspend 键)。
 * @throws {TaskboardSuspendReasonError} 挂起没给理由、理由不合法或指错。
 */
function settleSubtaskSuspend(task, previousSubtasks, subtask, at) {
  const before = Array.isArray(previousSubtasks) ? previousSubtasks.find((item) => item.id === subtask.id) : undefined
  // 理由跟变更前完全一样 = 这次没有重新声明挂起,只是"它本来就在挂起"。这种情况不按新理由校验:
  // 否则一条因决策被答/被作废而失效的挂起理由,会把**任何**写入都顶回去
  // (连改标题都报"这条待决策项已经答过了,不能再当挂起理由"),而真正该说的是完成闸门那句话。
  // 失效理由的收场在 upsertTask 里统一处理(收尾算完成,其余写回 doing),见 voidSuspendedSubtasksOf。
  if (before !== undefined && before.status === 'suspended' && before.suspend !== undefined
    && sameSuspend(before.suspend, subtask.suspend)) {
    const kept = { ...subtask }
    kept.suspend = before.suspend
    return kept
  }
  const suspend = subtaskSuspendFor(task, before, subtask, subtask.suspend, at)
  const next = { ...subtask }
  if (suspend === undefined) delete next.suspend
  else next.suspend = suspend
  return next
}

/**
 * 校验"挂起理由"的**形状**(语义留给 taskSuspendFor / subtaskSuspendFor)。
 * @param {unknown} raw 候选理由。
 * @param {number} at 时间戳。
 * @returns {object} 规范理由。
 * @throws {Error} 不是 {kind:'decision', decisionId} 或 {kind:'infeasible', reason}。
 */
export function requireSuspendShape(raw, at) {
  const normalized = normalizeSuspend(raw, at)
  if (normalized === undefined) {
    throw new Error('suspend 必须是 {kind:"decision", decisionId} 或 {kind:"infeasible", reason}(decision 类要非空 decisionId,infeasible 类要非空 reason)')
  }
  return normalized
}

/**
 * 合并子任务:字符串 = 新建一条(doing);对象可按 id 改状态/改一句话,按 line 命中时只改状态。
 *
 * 第六轮:对象可带 `suspend`(挂起理由)。这里只做**形状**校验与落字段,"该不该有理由"由
 * {@link subtaskSuspendFor} 在 upsertTask 里统一判(那时决策项已合并,才校验得了 decisionId);
 * 状态离开 suspended 的条目顺手清掉 suspend(不留陈旧理由)。
 *
 * 第七轮:对象可带 `artifacts`(**整体替换**这条子任务的产物清单;空数组 = 清空,不传 = 不动)。
 *
 * 第十五轮:对象可带 `ref`(本次调用内的临时引用名,**不落记录**)。传了 `refs` 这张 Map 就把
 * `ref → 子任务 id` 填进去(新建的与按 line / id 命中的都填),upsertTask 随后把决策项的
 * `subtaskRef` 换成真实 id —— 于是"新建子任务 + 挂决策项"能在**同一次调用**里完成,不用 list 回读。
 *
 * @param {Array<object>} previous 旧子任务。
 * @param {Array<object|string>} incoming 新子任务。
 * @param {number} at 时间戳。
 * @param {Map<string, string>} [refs] 可选:收集 ref → 子任务 id 的输出表(不传就完全不记)。
 * @returns {Array<object>} 新数组。
 * @throws {Error} 单条不合法、id 不存在、产物不合法或总数超过 MAX_SUBTASKS。
 */
export function mergeSubtasks(previous, incoming, at, refs) {
  const list = previous.map((item) => ({ ...item }))
  /**
   * 记一条临时引用(只给本次调用里的 decisions 用)。
   * @param {string} ref 临时引用名(空串 = 这条没写 ref)。
   * @param {string} id 子任务 id。
   * @returns {void}
   */
  const remember = (ref, id) => {
    if (refs instanceof Map && ref.length > 0 && typeof id === 'string' && id.length > 0) refs.set(ref, id)
  }
  for (const entry of incoming) {
    if (typeof entry === 'string') {
      const line = requireText(entry, '子任务')
      if (list.some((item) => item.line === line)) continue
      if (list.length >= MAX_SUBTASKS) throw new Error('子任务最多 ' + MAX_SUBTASKS + ' 条')
      list.push({ id: nextSubtaskId({ subtasks: list }, at), status: 'doing', line })
      continue
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('子任务必须是字符串或 {id, line, status} 对象')
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const line = typeof entry.line === 'string' ? entry.line.trim() : ''
    // 第十五轮:ref 只是本次调用内的临时引用名,不落记录(见函数头)
    const ref = typeof entry.ref === 'string' ? entry.ref.trim() : ''
    if (entry.status !== undefined && !SUBTASK_STATUSES.includes(entry.status)) {
      throw new Error('子任务状态必须是 ' + SUBTASK_STATUSES.join(' / ') + ',收到 ' + JSON.stringify(entry.status))
    }
    let index = -1
    if (id.length > 0) index = list.findIndex((item) => item.id === id)
    else if (line.length > 0) index = list.findIndex((item) => item.line === line)
    if (index < 0) {
      // 只在给了 line 时允许新建;给 id 找不到就是错(避免静默新建一条重复的)。
      if (id.length > 0) throw new Error('没有这个子任务:' + id)
      if (line.length === 0) throw new Error('新子任务需要 line')
      if (list.length >= MAX_SUBTASKS) throw new Error('子任务最多 ' + MAX_SUBTASKS + ' 条')
      const created = { id: nextSubtaskId({ subtasks: list }, at), status: entry.status === undefined ? 'doing' : entry.status, line: requireText(line, '子任务') }
      if (entry.suspend !== undefined) created.suspend = requireSuspendShape(entry.suspend, at)
      if (entry.artifacts !== undefined) {
        const artifacts = requireArtifacts(entry.artifacts, '子任务的 artifacts')
        if (artifacts.length > 0) created.artifacts = artifacts
      }
      list.push(stripSuspend(created))
      remember(ref, created.id)
      continue
    }
    const next = { ...list[index] }
    if (line.length > 0) next.line = requireText(line, '子任务')
    if (entry.status !== undefined) next.status = entry.status
    if (entry.suspend !== undefined) next.suspend = requireSuspendShape(entry.suspend, at)
    if (entry.artifacts !== undefined) {
      // 给了就整体替换:空数组 = 清掉产物;不传 = 保留原清单(改状态时不会顺手抹掉)
      const artifacts = requireArtifacts(entry.artifacts, '子任务的 artifacts')
      if (artifacts.length === 0) delete next.artifacts
      else next.artifacts = artifacts
    }
    list[index] = stripSuspend(next)
    remember(ref, list[index].id)
  }
  return list
}

/**
 * 把待决策项里的临时引用 `subtaskRef` 换成真实子任务 id(第十五轮)。
 *
 * 场景:一次 upsert 里既要新建子任务、又要给它挂待决策项 —— 子任务 id 由服务端生成,调用方拿不到,
 * 只能"建完再 list 回读"。现在子任务写 `ref:"s1"`、决策项写 `subtaskRef:"s1"`,
 * mergeSubtasks 已经填好 ref → id,这里在**同一次写入内**替换掉,于是一次调用就够。
 *
 * 不写 ref 时行为与之前完全一致(条目不带头,原样返回同一批对象)。
 * 只有真的写了 `subtaskRef` 却解析不到时才报错(拼错/引用了没在本调用里声明的 ref),不静默丢。
 *
 * @param {Array<object|string>} entries 本次写入的待决策项原始数组。
 * @param {Map<string, string>} refs mergeSubtasks 收集到的 ref → 子任务 id。
 * @returns {Array<object|string>} 新数组(subtaskRef 换成 subtaskId;没写的条目原样保留)。
 * @throws {Error} subtaskRef 指向本次调用里不存在的 ref。
 */
export function resolveSubtaskRefs(entries, refs) {
  if (!Array.isArray(entries)) return entries
  const known = refs instanceof Map ? refs : new Map()
  return entries.map((entry) => {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return entry
    const ref = typeof entry.subtaskRef === 'string' ? entry.subtaskRef.trim() : ''
    if (ref.length === 0) return entry
    const id = known.get(ref)
    if (typeof id !== 'string' || id.length === 0) {
      const choices = [...known.keys()]
      throw new Error('没有这个临时引用 subtaskRef:' + ref
        + (choices.length === 0
          ? '(本次调用里没有带 ref 的子任务:先在同一次调用的 addSubtasks / subtasks 里给那条子任务写 ref)'
          : '(本次可用:' + choices.join('、') + ')'))
    }
    const next = { ...entry }
    delete next.subtaskRef
    next.subtaskId = id
    return next
  })
}

/**
 * 把"没写 subtaskId"的待决策项挂到一条「待定事项」子任务上(第五轮,只有页面「新建任务」用)。
 *
 * 模型那条路是严格的(必须自己给 subtaskId);页面表单只有一个输入框,所以这里给它一个确定的家:
 * 任务里已经有可用的「待定事项」就复用,没有就补一条(状态见 carrierStatusFor)。
 *
 * @param {Array<object>} subtasks 任务现有的子任务。
 * @param {Array<object|string>} incoming 本次要写入的待决策项(可含字符串/无 subtaskId 的对象)。
 * @param {string} taskStatus 任务的下一版状态(决定补出来的子任务状态)。
 * @param {number} at 时间戳(编子任务 id 用)。
 * @returns {{subtasks: Array<object>, decisions: Array<object|string>, created: boolean}} 新子任务、补好归属的决策项、是否新建了「待定事项」。
 * @throws {Error} 子任务已达 MAX_SUBTASKS 且需要补承载体。
 */
export function attachOrphanDecisions(subtasks, incoming, taskStatus, at) {
  const list = (Array.isArray(subtasks) ? subtasks : []).map((item) => ({ ...item }))
  const entries = Array.isArray(incoming) ? incoming : []
  const orphan = (entry) => {
    if (typeof entry === 'string') return true
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) return false
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const subtaskId = typeof entry.subtaskId === 'string' ? entry.subtaskId.trim() : ''
    return id.length === 0 && subtaskId.length === 0 && entry.subtaskIndex === undefined
  }
  if (!entries.some(orphan)) return { subtasks: list, decisions: entries.slice(), created: false }
  let created = false
  let carrierId = ''
  const existing = list.find((item) => item.line === CARRIER_SUBTASK_LINE && item.status !== 'done')
  if (existing !== undefined) {
    carrierId = existing.id
  } else {
    if (list.length >= MAX_SUBTASKS) throw new Error('子任务最多 ' + MAX_SUBTASKS + ' 条,先收掉一些再挂待决策项')
    const carrierStatus = carrierStatusFor(migrateStatus(taskStatus))
    const carrier = { id: nextSubtaskId({ subtasks: list }, Number.isSafeInteger(at) ? at : 0), status: carrierStatus, line: CARRIER_SUBTASK_LINE }
    if (carrierStatus === 'suspended') carrier.suspend = legacySuspend()
    list.push(carrier)
    carrierId = carrier.id
    created = true
  }
  const decisions = entries.map((entry) => {
    if (typeof entry === 'string') return { text: entry, subtaskId: carrierId }
    if (!orphan(entry)) return entry
    return { ...entry, subtaskId: carrierId }
  })
  return { subtasks: list, decisions, created }
}

/**
 * 合并待决策项:对象可按 id 更新文本/选项/所属子任务,按 text 命中时当更新。
 *
 * **两条硬规则(第五轮)**:
 *   1. **必须挂在子任务上**:新建项没有 subtaskId(也没给 subtaskIndex)直接报错,并列出可选的子任务;
 *      字符串写法(没有 subtaskId)同样被拒 —— 页面表单走 attachOrphanDecisions 先补归属,模型必须自己给;
 *   2. **模型不能替用户作答**:对象里出现 status / conclusion 直接报错(作答只走页面的 answer-decision);
 *      第九轮唯一例外是 `{id, dismiss:{reason}}`:把**已作废/过时**的未答项标为完成,
 *      写 settledBy:'model' + conclusion:'已作废：<reason>',与用户作答区分开。
 *
 * 额外挡住一种自相矛盾:把**未答项**挂到已经 done 的子任务上(应与子任务闸门同一口径)。
 *
 * 第十三轮:元素可带可选的 detail(背景说明,≤ MAX_DECISION_DETAIL_BYTES 字节;超限报错);
 * 更新已有项时给 detail 就是改这段背景,给空串等于清空。
 *
 * @param {Array<object>} previous 旧条目。
 * @param {Array<object>} incoming 新条目(字符串写法已取消,传了会被拒)。
 * @param {number} at 时间戳。
 * @param {Array<object>} subtasks 任务当前的子任务(用来校验 subtaskId / 解析 subtaskIndex)。
 * @returns {Array<object>} 新数组。
 * @throws {Error} 单条不合法、subtaskId 缺失/不存在、挂到已完成的子任务、detail 太长或总数超过 MAX_DECISIONS。
 */
export function mergeDecisions(previous, incoming, at, subtasks) {
  const list = previous.map((item) => ({ ...item }))
  const targets = Array.isArray(subtasks) ? subtasks : []
  const ids = new Set(targets.map((item) => item.id))
  const choices = targets.length === 0
    ? '本任务还没有子任务,先在 subtasks 里加一条(要承载讨论可以用「待定事项」)'
    : '现有子任务:' + targets.map((item) => item.id + '「' + item.line + '」').join('、')
  for (const entry of incoming) {
    if (typeof entry === 'string') {
      throw new Error('待决策项必须挂在子任务上:字符串写法没有 subtaskId,改用 {text, subtaskId, options} 或 {text, subtaskIndex, options};' + choices)
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('待决策项必须是 {text, subtaskId, options} 对象')
    if (entry.status !== undefined || entry.conclusion !== undefined) {
      throw new Error('待决策项只能由用户在页面上作答(模型要标作废请用 dismiss):这里不要写 status / conclusion,只新建未定项')
    }
    const id = typeof entry.id === 'string' ? entry.id.trim() : ''
    const text = typeof entry.text === 'string' ? entry.text.trim() : ''
    if (id.length === 0 && text.length === 0) throw new Error('待决策项需要 text 或 id')
    // 第九轮:模型唯一的"定"权限 —— 把已作废/过时的未答项标为完成(不碰用户作答那条路)
    if (entry.dismiss !== undefined) {
      if (entry.text !== undefined || entry.options !== undefined || entry.subtaskId !== undefined
        || entry.subtaskIndex !== undefined || entry.detail !== undefined) {
        throw new Error('dismiss 只用来把已有项标作废,写法是 {id, dismiss:{reason}}:不要同时带 text / options / subtaskId / detail')
      }
      if (id.length === 0) throw new Error('标作废要用 id 指一条已有的待决策项:{id, dismiss:{reason}}')
      const targetIndex = list.findIndex((item) => item.id === id)
      if (targetIndex < 0) throw new Error('没有这个待决策项:' + id)
      const target = list[targetIndex]
      if (target.status !== 'open') {
        const source = target.settledBy === 'model' ? '模型作废' : target.settledBy === 'user' ? '用户已答' : '已定'
        throw new Error('待决策项「' + target.text + '」已经定过了(' + source + '),不能重复标作废')
      }
      const reason = requireDismissReason(entry.dismiss)
      list[targetIndex] = {
        ...target,
        status: 'settled',
        conclusion: OBSOLETE_CONCLUSION_PREFIX + reason,
        settledBy: 'model',
        updatedAt: at,
      }
      continue
    }
    // 第十三轮:背景说明(可选;给了就校验类型与长度,空串 = 清空)
    const detail = requireDecisionDetail(entry.detail)
    let rawSubtaskId = typeof entry.subtaskId === 'string' ? entry.subtaskId.trim() : ''
    if (rawSubtaskId.length === 0 && entry.subtaskIndex !== undefined) {
      const index = entry.subtaskIndex
      if (!Number.isSafeInteger(index) || index < 0 || index >= targets.length) {
        throw new Error('subtaskIndex 越界:本任务只有 ' + targets.length + ' 条子任务,收到 ' + JSON.stringify(index))
      }
      rawSubtaskId = targets[index].id
    }
    if (rawSubtaskId.length > 0 && !ids.has(rawSubtaskId)) {
      throw new Error('没有这个子任务:' + rawSubtaskId + '(decision.subtaskId 必须指向本任务的子任务;' + choices + ')')
    }
    const index = id.length > 0 ? list.findIndex((item) => item.id === id) : list.findIndex((item) => item.text === text)
    if (index < 0) {
      // 只在给了 text 时允许新建;给 id 找不到就是错(避免静默新建一条重复的)。
      if (id.length > 0) throw new Error('没有这个待决策项:' + id)
      if (rawSubtaskId.length === 0) {
        throw new Error('待决策项必须挂在子任务上:缺少 subtaskId(先建子任务,再用它的 id 挂上)。' + choices)
      }
      const owner = targets.find((item) => item.id === rawSubtaskId)
      if (owner !== undefined && owner.status === 'done') {
        throw new Error('子任务「' + owner.line + '」[' + owner.id + '] 已经完成,不能再挂未答项:先把它改回 doing,或把问题挂到别的子任务上')
      }
      const options = entry.options === undefined ? [] : requireOptions(entry.options)
      if (list.length >= MAX_DECISIONS) throw new Error('待决策项最多 ' + MAX_DECISIONS + ' 条')
      const created = {
        id: nextDecisionId({ decisions: list }, at),
        subtaskId: rawSubtaskId,
        text,
        status: 'open',
        conclusion: '',
        settledBy: '',
        options,
        updatedAt: at,
      }
      // 没有背景就不写这个键:新记录与旧版本写出来的形状一致,旧页面/旧读法都不受影响
      if (detail.length > 0) created.detail = detail
      list.push(created)
      continue
    }
    const next = { ...list[index] }
    if (text.length > 0) next.text = text
    if (entry.options !== undefined) next.options = requireOptions(entry.options)
    // 第十三轮:detail 给了就整体替换;给空串 = 删掉这个键(与 artifacts 的 [] 清空同口径)
    if (entry.detail !== undefined) {
      if (detail.length > 0) next.detail = detail
      else delete next.detail
    }
    if (entry.subtaskId !== undefined || entry.subtaskIndex !== undefined) {
      if (rawSubtaskId.length === 0) {
        throw new Error('待决策项不能改成任务级:subtaskId 必须指向本任务的子任务。' + choices)
      }
      const owner = targets.find((item) => item.id === rawSubtaskId)
      if (owner !== undefined && owner.status === 'done' && next.status === 'open') {
        throw new Error('子任务「' + owner.line + '」[' + owner.id + '] 已经完成,未答项不能挂过去:先把它改回 doing')
      }
      next.subtaskId = rawSubtaskId
    }
    next.updatedAt = at
    list[index] = next
  }
  if (list.length > MAX_DECISIONS) throw new Error('待决策项最多 ' + MAX_DECISIONS + ' 条')
  return list
}

/**
 * 页面上「已完成」卡片的输入框:追加一句 → 新建一条 doing 子任务,或给已有子任务补一句说明;
 * 任务一律回到 doing(用户又动手了)。
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {{taskId: string, subtaskId?: string, text: string, at: number}} patch 变更。
 * @returns {{board: object, task: object, subtask: object, created: boolean, previousStatus: string, reopened: boolean}} 新板与结果。
 * @throws {Error} 任务/子任务不存在、文本为空、子任务已满,或给已完成任务追加内容会让未完成任务超过 MAX_TASKS。
 */
export function appendUserLine(board, patch) {
  const current = normalizeBoard(board)
  const index = current.tasks.findIndex((task) => task.id === patch?.taskId)
  if (index < 0) throw new Error('没有这个任务:' + String(patch?.taskId))
  const text = requireText(patch?.text, '这句话')
  const at = Number.isSafeInteger(patch?.at) ? patch.at : 0
  const previous = current.tasks[index]
  // 2026-12-17:给已完成(已归档)任务追加一句会让它退回 doing = 多占一个额度;挂起任务本来就在额度里,不拦。
  if (previous.status === 'done' && activeTaskCountOf(current) >= MAX_TASKS) {
    throw new Error(activeQuotaFullMessage(current, '再把它退回进行中'))
  }
  const subtasks = previous.subtasks.map((item) => ({ ...item }))
  const rawSubtaskId = typeof patch?.subtaskId === 'string' ? patch.subtaskId.trim() : ''
  let subtask
  let created = false
  if (rawSubtaskId.length > 0) {
    const targetIndex = subtasks.findIndex((item) => item.id === rawSubtaskId)
    if (targetIndex < 0) throw new Error('没有这个子任务:' + rawSubtaskId)
    const mergedLine = subtasks[targetIndex].line + NOTE_SEPARATOR + text
    if (byteLength(mergedLine) > MAX_TEXT_BYTES) throw new Error('子任务说明太长(合并后 ' + byteLength(mergedLine) + ' 字节,上限 ' + MAX_TEXT_BYTES + ')')
    subtask = { ...subtasks[targetIndex], line: mergedLine }
    subtasks[targetIndex] = subtask
  } else {
    if (subtasks.length >= MAX_SUBTASKS) throw new Error('子任务最多 ' + MAX_SUBTASKS + ' 条,先收掉一些')
    subtask = { id: nextSubtaskId({ subtasks }, at), status: 'doing', line: text }
    subtasks.push(subtask)
    created = true
  }
  // 用户又动手了:任务一律回到 doing,挂起理由随之作废(不挂起的条目不该留着 suspend)
  const task = stripSuspend({ ...previous, subtasks, status: 'doing', updatedAt: at })
  const tasks = [...current.tasks]
  tasks[index] = task
  return { board: { tasks }, task, subtask, created, previousStatus: previous.status, reopened: previous.status !== 'doing' }
}

/**
 * 一条待决策项被定下来后,把"挂起理由指着它"的条目放回 doing 并清掉理由(第九轮抽成公用函数)。
 *
 * 页面作答(`resolveDecision`)和模型标作废(`mergeDecisions` 的 dismiss)都会让旧理由失效:
 * 再挂着就会出现"等一条已定项"的僵尸理由 —— 它既不进收口提醒,也没人知道其实可以继续了。
 * 换 kind 会撒谎,所以统一选"恢复"。
 *
 * @param {object} task 已合并过决策项的任务。
 * @param {string[]} decisionIds 本次被定下的待决策项 id。
 * @param {{keepTaskSuspended?: boolean, keepSubtaskSuspended?: Set<string>}} [options]
 *   keepTaskSuspended / keepSubtaskSuspended:本次写入**显式要求挂起**的条目不动(交给挂起理由校验,
 *   指着已定项会被拒,而不是被这里悄悄改回 doing)。
 * @returns {{task: object, reopened: boolean}} 新任务与是否真的放回了条目(没有变化时返回同一引用)。
 */
export function reopenSuspendedByDecisions(task, decisionIds, options) {
  if (task === null || typeof task !== 'object') return { task, reopened: false }
  const ids = new Set((Array.isArray(decisionIds) ? decisionIds : []).filter((id) => typeof id === 'string' && id.length > 0))
  if (ids.size === 0) return { task, reopened: false }
  const keepTask = options !== null && options !== undefined && options.keepTaskSuspended === true
  const keepSubtasks = options !== null && options !== undefined && options.keepSubtaskSuspended instanceof Set
    ? options.keepSubtaskSuspended
    : new Set()
  const reasonGone = (suspend) => suspend !== undefined && suspend !== null
    && suspend.kind === 'decision' && ids.has(suspend.decisionId)
  let reopened = false
  let next = task
  if (keepTask !== true && next.status === 'suspended' && reasonGone(next.suspend)) {
    next = stripSuspend({ ...next, status: 'doing' })
    reopened = true
  }
  let subtaskChanged = false
  const subtasks = (Array.isArray(next.subtasks) ? next.subtasks : []).map((subtask) => {
    if (keepSubtasks.has(subtask.id)) return subtask
    if (subtask.status !== 'suspended' || !reasonGone(subtask.suspend)) return subtask
    subtaskChanged = true
    reopened = true
    return stripSuspend({ ...subtask, status: 'doing' })
  })
  if (subtaskChanged) next = { ...next, subtasks }
  return { task: next, reopened }
}

/**
 * 把某条待决策项定下来(页面作答这条路;模型侧只有一个 dismiss 标作废的口子,走 upsert)。
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {object} patch 变更:taskId / decisionId / status? / conclusion? / optionValue? / at。
 * @returns {{board: object, task: object, decision: object, reopened: boolean}} 新板、任务、被改的条目与"是否被退回进行中"。
 * @throws {Error} 任务/条目不存在,或状态非法。
 */
export function resolveDecision(board, patch) {
  const current = normalizeBoard(board)
  const taskIndex = current.tasks.findIndex((task) => task.id === patch?.taskId)
  if (taskIndex < 0) throw new Error('没有这个任务:' + String(patch?.taskId))
  const task = current.tasks[taskIndex]
  const decisionIndex = task.decisions.findIndex((item) => item.id === patch?.decisionId)
  if (decisionIndex < 0) throw new Error('没有这个待决策项:' + String(patch?.decisionId))
  const status = patch?.status === undefined ? 'settled' : patch.status
  if (!DECISION_STATUSES.includes(status)) throw new Error('待决策项状态必须是 open / settled')
  const at = Number.isSafeInteger(patch?.at) ? patch.at : 0
  let conclusion = typeof patch?.conclusion === 'string' ? patch.conclusion.trim() : task.decisions[decisionIndex].conclusion
  const optionValue = typeof patch?.optionValue === 'string' ? patch.optionValue.trim() : ''
  if (conclusion.length === 0 && optionValue.length > 0) {
    const chosen = task.decisions[decisionIndex].options.find((item) => item.value === optionValue || item.label === optionValue)
    conclusion = chosen === undefined ? optionValue : chosen.label
  }
  // 第九轮:页面作答记 settledBy:'user';把状态改回 open 时清掉来源(旧记录本来就是 '')
  const settledBy = status === 'settled' ? 'user' : ''
  const decision = { ...task.decisions[decisionIndex], status, conclusion, settledBy, updatedAt: at }
  const decisions = [...task.decisions]
  decisions[decisionIndex] = decision
  let nextTask = { ...task, decisions, updatedAt: at }
  // 同一套不变量:已完成的任务不能被退回「未答」;退回时任务也跟着回到进行中(否则板上出现"已完成还有未答")
  let reopened = false
  if (nextTask.status === 'done' && status === 'open') {
    nextTask.status = 'doing'
    reopened = true
  }
  // 2026-12-17:把已完成任务退回进行中同样是净增一条活跃任务,满额时拒绝(与新增 / 页面追加同一额度口径)
  if (!isActiveTask(task) && isActiveTask(nextTask) && activeTaskCountOf(current) >= MAX_TASKS) {
    throw new Error(activeQuotaFullMessage(current, '再把它退回进行中'))
  }
  // 第六轮:挂起理由指着的那条被答掉 ⇒ 理由失效,条目回到 doing(第九轮抽成 reopenSuspendedByDecisions)
  if (status === 'settled') {
    const revived = reopenSuspendedByDecisions(nextTask, [decision.id])
    nextTask = revived.task
    reopened = reopened || revived.reopened
  }
  const tasks = [...current.tasks]
  tasks[taskIndex] = nextTask
  return { board: { tasks }, task: nextTask, decision, reopened }
}

/** 人侧「归档 / 删除」被拒(目标不存在 / 完成闸门未过且没带 force)的结构化错误:code 供路由区分。 */
export class TaskboardTaskActionError extends Error {
  /**
   * @param {string} code 机器可读错误码(TASKBOARD_TASK_MISSING / TASKBOARD_TASK_NOT_COMPLETABLE)。
   * @param {string} message 给人看的中文原因。
   * @param {object} [detail] 结构化细节(任务 / 未完成子任务 / 未决项)。
   */
  constructor(code, message, detail) {
    super(message)
    this.name = 'TaskboardTaskActionError'
    this.code = code
    this.detail = detail ?? {}
  }
}

/** 人侧挂起被拒(没写理由 / 理由太短 / 目标不是 doing)的结构化错误:code 供路由区分。 */
export class TaskboardShelveError extends Error {
  /**
   * @param {string} code 机器可读错误码(TASKBOARD_SHELVE_REASON_REQUIRED / _NOT_ALLOWED / _TARGET_MISSING / _REASON_TOO_LONG / _BAD_REQUEST)。
   * @param {string} message 给人看的中文原因。
   * @param {object} [detail] 结构化细节(哪个任务 / 哪个子任务 / 当前状态)。
   */
  constructor(code, message, detail) {
    super(message)
    this.name = 'TaskboardShelveError'
    this.code = code
    this.detail = detail ?? {}
  }
}

/**
 * 校验人侧挂起的理由(第七轮):去空白后不可为空,且至少 SHELVE_REASON_MIN_CHARS 个字符。
 *
 * 为什么按**字符**不按字节:中文一个字 3 字节,按字节算"4 字节"只要两个字,门槛会名存实亡。
 * 上限沿用 MAX_TEXT_BYTES(理由会进会话日志,太长没意义)。
 *
 * @param {unknown} raw 页面输入的理由。
 * @returns {string} 去空白后的理由。
 * @throws {TaskboardShelveError} 空 / 太短 / 太长。
 */
export function requireShelveReason(raw) {
  const reason = typeof raw === 'string' ? raw.trim() : ''
  if (reason.length === 0) {
    throw new TaskboardShelveError('TASKBOARD_SHELVE_REASON_REQUIRED',
      '挂起必须给理由:先写一句为什么挂起(不可为空,至少 ' + SHELVE_REASON_MIN_CHARS + ' 个字符)')
  }
  const chars = [...reason].length
  if (chars < SHELVE_REASON_MIN_CHARS) {
    throw new TaskboardShelveError('TASKBOARD_SHELVE_REASON_REQUIRED',
      '挂起理由太短(' + chars + ' 个字符):至少写 ' + SHELVE_REASON_MIN_CHARS + ' 个字,让人看得出为什么挂起')
  }
  const bytes = byteLength(reason)
  if (bytes > MAX_TEXT_BYTES) {
    throw new TaskboardShelveError('TASKBOARD_SHELVE_REASON_TOO_LONG',
      '挂起理由太长(' + bytes + ' 字节,上限 ' + MAX_TEXT_BYTES + ')')
  }
  return reason
}

/**
 * 人侧挂起(第七轮的唯一入口,/api 的 op:'shelve' 调它)。
 *
 * 只开"往下的出口":能把 **doing** 的任务或子任务置 suspended,并写
 * `suspend:{kind:'infeasible', reason}`;不能改回 doing、也不能改 done(那两条仍只由模型 / 闸门决定)。
 * 与模型侧同一条不变式:**status === 'suspended' ⇔ suspend 非空**。
 *
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {{taskId: string, subtaskId?: string, reason: string, at?: number}} patch 目标与理由。
 * @returns {{board: object, task: object, subtask: object|undefined, kind: 'task'|'subtask', reason: string, previousStatus: string}} 新板与结果。
 * @throws {TaskboardShelveError} 目标不存在 / 不是 doing / 理由不合格。
 */
export function shelveByUser(board, patch) {
  const current = normalizeBoard(board)
  const taskId = typeof patch?.taskId === 'string' ? patch.taskId.trim() : ''
  const subtaskId = typeof patch?.subtaskId === 'string' ? patch.subtaskId.trim() : ''
  const at = Number.isSafeInteger(patch?.at) ? patch.at : 0
  const taskIndex = current.tasks.findIndex((task) => task.id === taskId)
  if (taskIndex < 0) {
    throw new TaskboardShelveError('TASKBOARD_SHELVE_TARGET_MISSING', '没有这个任务:' + (taskId.length > 0 ? taskId : '(空)'), { taskId })
  }
  const previous = current.tasks[taskIndex]
  const reason = requireShelveReason(patch?.reason)
  const suspend = { kind: 'infeasible', reason, decisionId: '', at }
  if (subtaskId.length === 0) {
    if (previous.status !== 'doing') {
      throw new TaskboardShelveError('TASKBOARD_SHELVE_NOT_ALLOWED',
        '页面上只能挂起「进行中」的条目:「' + previous.title + '」现在是' + STATUS_LABELS[previous.status]
        + ';挂起/完成要改状态只能由模型处理', { taskId, status: previous.status })
    }
    const task = { ...previous, status: 'suspended', suspend, updatedAt: at }
    const tasks = [...current.tasks]
    tasks[taskIndex] = task
    return { board: { tasks }, task, subtask: undefined, kind: 'task', reason, previousStatus: previous.status }
  }
  const subtaskIndex = previous.subtasks.findIndex((item) => item.id === subtaskId)
  if (subtaskIndex < 0) {
    throw new TaskboardShelveError('TASKBOARD_SHELVE_TARGET_MISSING', '没有这个子任务:' + subtaskId, { taskId, subtaskId })
  }
  const before = previous.subtasks[subtaskIndex]
  if (before.status !== 'doing') {
    throw new TaskboardShelveError('TASKBOARD_SHELVE_NOT_ALLOWED',
      '页面上只能挂起「进行中」的子任务:「' + before.line + '」现在是' + STATUS_LABELS[before.status]
      + ';状态要改只能由模型处理', { taskId, subtaskId, status: before.status })
  }
  const subtask = { ...before, status: 'suspended', suspend }
  const subtasks = [...previous.subtasks]
  subtasks[subtaskIndex] = subtask
  const task = { ...previous, subtasks, updatedAt: at }
  const tasks = [...current.tasks]
  tasks[taskIndex] = task
  return { board: { tasks }, task, subtask, kind: 'subtask', reason, previousStatus: previous.status }
}

/**
 * 人侧「归档」(页面展开态的任务操作;2026-11-30 由「标完成」改名)。
 *
 * 默认仍走现有完成闸门:所有子任务都 done、所有决策项都已定;未过闸门直接拒绝并返回结构化原因
 * (模型侧调 taskboard_upsert 置 done 走的是同一条闸门,见 assertCompletable)。
 *
 * 2026-11-30 起人侧多一条**强制旁路** `force: true`:页面上还有未完成子任务 / 未定决策项时,
 * 前端先弹一次确认(照「删除」那套),用户确认后才带 force 重发 ⇒ 这里跳过闸门直接置 done。
 * 这条旁路**只为人侧按钮开**:模型工具路径没有 force 入参,闸门照旧。
 *
 * 目标已是 done 时幂等返回 changed=false。挂起理由失效的挂起任务按现有口径不算"没完成"
 * (completionBlocker 已处理),所以状态机不变 —— done 仍是三档状态之一,没有新增 archived。
 *
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {{taskId: string, at?: number, force?: boolean}} patch 目标、时间戳与"越过闸门"标志。
 * @returns {{board: object, task: object, changed: boolean, forced: boolean, blocker: object|undefined}} 新板与结果。
 * @throws {TaskboardTaskActionError} 任务不存在 / 完成闸门未过(且没有 force)。
 */
export function completeTaskByUser(board, patch) {
  const current = normalizeBoard(board)
  const taskId = typeof patch?.taskId === 'string' ? patch.taskId.trim() : ''
  const at = Number.isSafeInteger(patch?.at) ? patch.at : 0
  const taskIndex = current.tasks.findIndex((task) => task.id === taskId)
  if (taskIndex < 0) {
    throw new TaskboardTaskActionError('TASKBOARD_TASK_MISSING', '没有这个任务:' + (taskId.length > 0 ? taskId : '(空)'), { taskId })
  }
  const previous = current.tasks[taskIndex]
  if (previous.status === 'done') return { board: current, task: previous, changed: false, forced: false, blocker: undefined }
  const blocker = completionBlocker(previous)
  // force 只跳过"闸门拒绝",不改任何数据:置 done 仍是同一行,子任务/决策项状态一个字节都不动
  const force = patch?.force === true
  if (blocker !== undefined && !force) {
    throw new TaskboardTaskActionError('TASKBOARD_TASK_NOT_COMPLETABLE', blocker.message, { taskId, blocker })
  }
  const task = stripSuspend({ ...previous, status: 'done', updatedAt: at })
  const tasks = [...current.tasks]
  tasks[taskIndex] = task
  return { board: { tasks }, task, changed: true, forced: blocker !== undefined, blocker }
}

/**
 * 人侧「删除」(页面展开态的任务操作)。
 *
 * 删的是会话记录里的整份看板快照:commit 新板后投影与刷新都不会再出现这条任务;
 * 不删附件对象(与宿主 attachments 的"只增不减"口径一致,见 README 的已知代价)。
 *
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {{taskId: string}} patch 目标。
 * @returns {{board: object, task: object}} 新板与被删任务。
 * @throws {TaskboardTaskActionError} 任务不存在。
 */
export function deleteTaskByUser(board, patch) {
  const current = normalizeBoard(board)
  const taskId = typeof patch?.taskId === 'string' ? patch.taskId.trim() : ''
  const taskIndex = current.tasks.findIndex((task) => task.id === taskId)
  if (taskIndex < 0) {
    throw new TaskboardTaskActionError('TASKBOARD_TASK_MISSING', '没有这个任务:' + (taskId.length > 0 ? taskId : '(空)'), { taskId })
  }
  const task = current.tasks[taskIndex]
  const tasks = current.tasks.filter((_, index) => index !== taskIndex)
  return { board: { tasks }, task }
}

/**
 * 统计看板各状态条数与未决项总数。
 * @param {{tasks: Array<object>}} board 任意板。
 * @returns {{total: number, doing: number, suspended: number, done: number, subtasks: number, activeSubtasks: number, openDecisions: number}} 计数。
 */
export function summarize(board) {
  const counts = { total: 0, doing: 0, suspended: 0, done: 0, subtasks: 0, activeSubtasks: 0, openDecisions: 0 }
  for (const task of normalizeBoard(board).tasks) {
    counts.total += 1
    counts[task.status] += 1
    counts.subtasks += task.subtasks.length
    counts.activeSubtasks += activeSubtasksOf(task).length
    counts.openDecisions += openDecisionsOf(task).length
  }
  return counts
}

/**
 * 当前占看板额度的任务数(第二十九轮):只数活跃任务(doing / suspended),done(已完成 / 已归档)不占。
 * @param {{tasks: Array<object>}} board 任意板。
 * @returns {number} 计入 MAX_TASKS 的条数(规范板里最多 MAX_TASKS;脏数据超出的部分在 board.overflow.tasks)。
 */
export function activeTaskCountOf(board) {
  return normalizeBoard(board).tasks.filter(isActiveTask).length
}

/**
 * 额度已满时的报错正文(第二十九轮,新增活跃任务 / 把已完成任务退回活跃共用一份口径)。
 * 为什么点名进行中 / 挂起条数与"已完成不占额度":让调用方知道该收掉的是哪类任务,别再去归档已完成的历史。
 * @param {{tasks: Array<object>}} board 规范化的当前板。
 * @param {string} nextStep 腾出额度后要做什么(如「再新增任务」)。
 * @returns {string} 带「看板已满」前缀的可读错误信息。
 */
function activeQuotaFullMessage(board, nextStep) {
  let doing = 0
  let suspended = 0
  for (const task of board.tasks) {
    if (task.status === 'doing') doing += 1
    else if (task.status === 'suspended') suspended += 1
  }
  return '看板已满:未完成任务已达上限 ' + MAX_TASKS + ' 条(进行中 ' + doing + ' / 挂起 ' + suspended
    + ';只统计未完成任务,已完成/已归档不占额度);先完成或删除一些未完成任务,' + nextStep
}

/**
 * 一条**任务**的 waiter(第七轮):只对 doing 的任务有值,看它身上有没有没答的待决策项。
 *
 * 为什么任务级要算"全部未答项":决策项都挂在这条任务的子任务上,对任务而言"有人在等这个任务
 * 里的某个答案"就是 user;子任务级的是各自那份(见 {@link waiterOfSubtask})。
 *
 * @param {object} task 规范任务。
 * @returns {'user'|'model'|''} user = 有未答项;model = 没有未答项且仍 doing;'' = 不是 doing。
 */
export function waiterOfTask(task) {
  if (task === null || typeof task !== 'object' || task.status !== 'doing') return ''
  return openDecisionsOf(task).length > 0 ? 'user' : 'model'
}

/**
 * 一条**子任务**的 waiter(第七轮):只对 doing 的子任务有值,看它自己身上有没有没答的待决策项。
 * @param {object} task 所属任务的规范任务(取决策项归属)。
 * @param {object} subtask 规范子任务。
 * @returns {'user'|'model'|''} 同上。
 */
export function waiterOfSubtask(task, subtask) {
  if (subtask === null || typeof subtask !== 'object' || subtask.status !== 'doing') return ''
  return openDecisionsOfSubtask(task, subtask.id).length > 0 ? 'user' : 'model'
}

/**
 * 一条任务里"进行中"的条目(第六轮:收口提醒的判定入口;第七轮每条带 waiter)。
 *
 * 任务本身 doing → 一条 task 级条目;每一条 doing 子任务 → 一条 subtask 级条目。
 * 条目身上的"未答"就是它自己的未答项:任务级 = 任务的全部未答项,子任务级 = 挂在这条子任务上的;
 * `waiter` 由未答项数派生(有 = user,没有 = model)。
 *
 * @param {object} task 规范任务。
 * @returns {Array<{kind: 'task'|'subtask', subtaskId: string, line: string, open: Array<object>, waiter: 'user'|'model'}>} 进行中的条目(可能为空)。
 */
export function doingEntriesOf(task) {
  if (task === null || typeof task !== 'object') return []
  const entries = []
  if (task.status === 'doing') {
    const open = openDecisionsOf(task)
    entries.push({ kind: 'task', subtaskId: '', line: task.title, open, waiter: open.length > 0 ? 'user' : 'model' })
  }
  for (const subtask of Array.isArray(task.subtasks) ? task.subtasks : []) {
    if (subtask.status !== 'doing') continue
    const open = openDecisionsOfSubtask(task, subtask.id)
    entries.push({ kind: 'subtask', subtaskId: subtask.id, line: subtask.line, open, waiter: open.length > 0 ? 'user' : 'model' })
  }
  return entries
}

/**
 * 整块板按 waiter 分组的 doing 条目数(第七轮;提醒正文与页头计数共用口径)。
 * @param {{tasks: Array<object>}} board 任意板。
 * @returns {{user: number, model: number}} 两档条数(没有 doing 时都是 0)。
 */
export function waiterCountsOf(board) {
  const counts = { user: 0, model: 0 }
  for (const task of normalizeBoard(board).tasks) {
    for (const entry of doingEntriesOf(task)) counts[entry.waiter] += 1
  }
  return counts
}

/**
 * 整块板里还在"进行中"的条目总数(任务级 + 子任务级)。
 * @param {{tasks: Array<object>}} board 任意板。
 * @returns {number} 条数(0 = 可以停)。
 */
export function doingCountOf(board) {
  return normalizeBoard(board).tasks.reduce((sum, task) => sum + doingEntriesOf(task).length, 0)
}

/**
 * 收口提醒的**当前快照**(纯函数,2026-11-25 起是主入口;不再有轮次账本)。
 *
 * **判定条件(与提醒何时推送完全解耦)**:
 *   · due = 存在 waiter=model 的 doing 条目 —— 即"状态不是 suspended/done,且身上没有 open 待决策项"
 *     (口径与 waiterOfTask / waiterOfSubtask 一致);
 *   · waiting = 全板 waiter=user 的条目,只用于正文一行汇总,不触发推送。
 * 全部 suspended / done,或全部卡在等用户时,due 为空。
 *
 * 为什么去掉轮次:旧实现靠 agent/pre-step 的 step===1 数"轮",只能搭用户下一条消息的车;
 * 现在由宿主在"主会话停下 + 没有活动子代理"时主动推送(followup 唤醒),一直推到条件不成立。
 * 端口期保留 reviewBoard(previous, board, round) 的兼容签名,内部直接委托本函数。
 *
 * @param {{tasks: Array<object>}} board 当前板。
 * @returns {{due: Array<object>, waiting: Array<object>}} due 只装"有等模型条目"的任务(doing 只含 waiter=model);
 *   waiting 是全板的 waiter=user 条目。
 */
export function reviewNow(board) {
  const due = []
  const waiting = []
  const tasks = normalizeBoard(board).tasks
  for (const task of tasks) {
    const entries = doingEntriesOf(task)
    for (const entry of entries) {
      if (entry.waiter !== 'user') continue
      waiting.push({ taskId: task.id, title: task.title, status: task.status, kind: entry.kind, subtaskId: entry.subtaskId, line: entry.line })
    }
    const model = entries.filter((entry) => entry.waiter === 'model')
    if (model.length === 0) continue
    const doneSubtasks = (Array.isArray(task.subtasks) ? task.subtasks : []).filter((item) => item.status === 'done').length
    due.push({
      taskId: task.id,
      title: task.title,
      status: task.status,
      doing: model,
      subtaskProgress: { done: doneSubtasks, total: Array.isArray(task.subtasks) ? task.subtasks.length : 0 },
    })
  }
  return { due, waiting }
}

/**
 * 旧签名(兼容保留):`reviewBoard(previous, board, round)` → `{state, due, waiting}`。
 *
 * 第十五轮以后没有人真的需要轮次账本了(推送时机改由宿主判"空闲+无活动子代理"),
 * 但单测、工具与旧调用点还在用这个签名,所以保留:state.round 原样回显,state.emittedRound 记
 * "这次有没有 due"(仅作排障读数,不再抑制重复提醒 —— 抑制交给 host 的队列判据)。
 *
 * @param {{round?: number, emittedRound?: number}} previous 上次的账本(可为空)。
 * @param {{tasks: Array<object>}} board 当前板。
 * @param {number} round 传入的轮次(原样回显,不参与判定)。
 * @returns {{state: {round: number, emittedRound: number}, due: Array<object>, waiting: Array<object>}} 见上。
 */
export function reviewBoard(previous, board, round) {
  const currentRound = Number.isSafeInteger(round) ? round : 0
  const prev = previous !== null && previous !== undefined && typeof previous === 'object' ? previous : {}
  const emittedRound = Number.isSafeInteger(prev.emittedRound) ? prev.emittedRound : -1
  const { due, waiting } = reviewNow(board)
  return { state: { round: currentRound, emittedRound: due.length > 0 ? currentRound : emittedRound }, due, waiting }
}

/**
 * 一条未答项的一行展示:问题 + 选项 + id(工具回执 / 排障复用;第七轮起收口提醒不再列未答项,
 * 因为"等模型"的条目按定义没有未答项)。
 * @param {object} decision 规范待决策项。
 * @returns {string} 形如「「放哪一页?」选项:第四页 / 第五页  [id: d-1-0001]」。
 */
export function decisionLine(decision) {
  const options = Array.isArray(decision?.options) ? decision.options : []
  const optionText = options.length > 0
    ? '选项:' + options.map((option) => option.label).join(' / ')
    : '无选项(页面输入框作答)'
  return '「' + String(decision?.text ?? '') + '」' + optionText + '  [id: ' + String(decision?.id ?? '') + ']'
}

/**
 * 收口提醒里的三条出口(文案与工具报错、页面口径一致;单测逐条断言)。
 *
 * 2026-11-25:这三条**就是循环的唯一终止方式** —— 提醒不再"每轮一条"地跟着轮次走,
 * 而是在"主会话停下 + 没有活动子代理 + 还有等模型的条目"时主动推送,一直推到条件不成立为止。
 * 所以出口要写成"这是停工方式",不能让人干耗。
 *
 * 2026-12-16:①的标题与主句改成真实动作「挂待决策项(交回用户拍板)」——模型用 addDecisions
 * 把待决策项挂到卡住的子任务上,条目就从「等模型」转为「等用户/等决策」、不再计入到期条目;
 * 「只能用户作答、模型不能代填」只是边界说明。作废(dismissDecisions)是旧项过时时的补充,放③后。
 */
export const REVIEW_EXITS = [
  '① 挂待决策项(交回用户拍板):用 taskboard_upsert 的 addDecisions:[{title, subtaskId, options}] 把一条或多条待决策项挂到卡住的子任务上(任务级条目挂到它名下一条未 done 的子任务),选项要具体;该条目有未答项就从「等模型」转为「等用户/等决策」,不再计入到期条目催你(全在等用户时不再推收口提醒),等用户在「任务」页作答。待决策项只能由用户作答,模型不能代填。',
  '② 改挂起:必须给理由 —— 一条待决策项(suspend:{kind:"decision", decisionId})或一段不可行原因(suspend:{kind:"infeasible", reason});没有理由会被拒。',
  '③ 标完成:所有子任务都 done 且决策项全定(有未答项或挂起子任务会被闸门拒;挂起理由已失效——决策已答/已作废——的按完成算)。这条闸门约束的是模型侧:用户能在页面上点「归档」越过它,你不能。已挂出的未答项若选项已不适用/过时,用 dismissDecisions:[{id, reason}] 标作废(记「模型作废」,不算替用户作答;指向它的挂起理由随之失效,被挂起的条目放回进行中)。',
]

/**
 * 收口提醒的正文(独立成段,与用户改动的 notice 合成同一条消息发送)。
 *
 * 第七轮按「谁在等谁」分两组:
 *   · 等模型的:逐条列(这些才需要模型动手推进);
 *   · 等用户的:只给一行汇总(用户还没答,催模型没有意义;人称一律第三人称"用户")。
 * `due` 为空(全在等用户)时返回空串 —— 调用方据此**不注入**这条 notice。
 *
 * 行序:总述 → 三行出口 → 等用户的汇总 → 等模型的条目。出口与汇总放在**前面**:notice 超过
 * NOTICE_MAX_LINES 会裁尾,最该被看见的不能是第一个被裁掉的;等模型的条目还有 MAX_REMINDER_ENTRIES 上限。
 *
 * @param {Array<object>} due reviewBoard 的 due(只含 waiter=model 的条目)。
 * @param {Array<object>} [waiting] reviewBoard 的 waiting(waiter=user 的条目,只用于汇总一行)。
 * @param {{overflow?: object}} [board] 当前整块板(只用来把"溢出未显示"的条数一并报出来)。
 * @returns {string} 多行文本;没有等模型的条目时返回空串。
 */
export function reviewReminderText(due, waiting, board) {
  const list = Array.isArray(due) ? due : []
  const waitingList = Array.isArray(waiting) ? waiting : []
  let total = 0
  for (const item of list) total += Array.isArray(item.doing) ? item.doing.length : 0
  if (total === 0) return ''
  // 2026-11-25:「每一轮」的旧话术作废;2026-12-15 起**按条目出**:
  // 入参 due 已由闸门按条目筛过(只含名下子代理全停或本来就没有子代理的到期条目),
  // 这里只列这些已到期条目,列表里不会出现「还在等子代理」的条目。
  // 数字与条目每次都是现算的,不会发陈旧文本。
  const lines = ['[任务看板 · 收口提醒] 你这一轮已经结束,下面 ' + total + ' 处「等模型」的进行中已到期'
    + '(名下没有还在跑的子代理,条目也还没完成)。'
    + '这不是定时催办:只要它们还没走完三条出口之一、主会话又停下来,这条提醒就会再推一条 —— '
    + '所以别干耗,现在就选一个出口把它推下去。',
  '出口(三选一,这就是停工方式):']
  lines.push(...REVIEW_EXITS)
  if (waitingList.length > 0) {
    lines.push('等用户的(只汇总):' + waitingList.length + ' 处 —— 用户在「任务」页答完,这些条目会自动进到下面这组。')
  }
  lines.push('已到期的条目(逐条列,需要你推进):')
  let shown = 0
  for (const item of list) {
    for (const entry of Array.isArray(item.doing) ? item.doing : []) {
      if (shown >= MAX_REMINDER_ENTRIES) continue
      shown += 1
      if (entry.kind === 'task') {
        const progress = item.subtaskProgress !== undefined && item.subtaskProgress !== null ? item.subtaskProgress : undefined
        const suffix = progress === undefined ? '' : '(子任务 ' + progress.done + '/' + progress.total + ' 已完成)'
        lines.push('- 任务「' + item.title + '」[' + item.taskId + '] ' + STATUS_LABELS[item.status] + suffix)
      } else {
        lines.push('- 子任务「' + entry.line + '」[' + entry.subtaskId + '](任务「' + item.title + '」' + STATUS_LABELS[item.status] + ')进行中')
      }
    }
  }
  if (total > shown) lines.push('- …还有 ' + (total - shown) + ' 处等模型(taskboard_list 看全量)')
  // 溢出一条:上限挡下的条目也算"还没收口的活",必须能被看见(2026-11-25 消除静默截断)
  const overflowed = overflowText(board)
  if (overflowed.length > 0) lines.push('- ' + overflowed)
  return lines.join('\n')
}

/**
 * 板的内容签名(判断"自上次通知后有没有变")。
 * @param {{tasks: Array<object>}} board 任意板。
 * @returns {string} 稳定字符串(顺序无关)。
 */
export function signature(board) {
  return normalizeBoard(board).tasks.map((task) => [
    task.id,
    task.status,
    task.title,
    suspendSignature(task),
    imagesSignature(task),
    // 第三十轮:指派名单也算任务内容 —— 变了要能被签名看出来(排障用)
    normalizeAssignedAgents(task.assignedAgents).join('~'),
    task.subtasks.map((item) => [item.id, item.status, item.line, suspendSignature(item), artifactsSignature(item)].join('=')).join('\u001f'),
    task.decisions.map((item) => [item.id, item.subtaskId, item.status, item.conclusion, item.settledBy, item.options.map((option) => option.value).join('~'), item.detail === undefined ? '' : item.detail].join('=')).join('\u001e'),
  ].join('\u001d')).sort().join('\u001c')
}

/**
 * 一条子任务的一行展示文本(状态 + 一句话解释)。
 * @param {object} subtask 规范子任务。
 * @returns {string} 形如「进行中 · 写迁移函数」。
 */
export function subtaskLine(subtask) {
  if (subtask === null || typeof subtask !== 'object') return ''
  return (STATUS_LABELS[subtask.status] || STATUS_LABELS.doing) + ' · ' + subtask.line
}

/**
 * 一条任务的一行摘要(列表行用):优先取「进行中」的第一条子任务,没有就取第一条。
 * @param {object} task 规范任务。
 * @returns {string} 一行摘要(没有子任务时给空串)。
 */
export function taskSummaryLine(task) {
  const subtasks = Array.isArray(task?.subtasks) ? task.subtasks : []
  if (subtasks.length === 0) return ''
  const active = subtasks.find((item) => item.status === 'doing') ?? subtasks[0]
  const text = subtaskLine(active)
  return text.length > 80 ? text.slice(0, 80) + '…' : text
}

/**
 * 渲染一条任务的模型可读单行(notice / 列表用)。
 * @param {object} task 规范任务。
 * @returns {string} 形如「进行中 [t-1-4821] 重做任务看板(子任务 2,未决 1)」。
 */
export function renderTaskLine(task) {
  const open = openDecisionsOf(task).length
  return STATUS_LABELS[task.status] + ' [' + task.id + '] ' + task.title + '(子任务 ' + task.subtasks.length + ',未决 ' + open + ')'
}

/**
 * 一条任务的多行明细:子任务(状态 + 一句话 + 子任务 id)、挂在上面的未定问题、以及它登记的产物。
 *
 * 这是"人读摘要"的唯一口径(工具回执、taskboard_list 都按它说),
 * 保证模型能一眼看出**哪个子任务处于什么状态、卡在什么问题上、产出过什么文件**。
 *
 * 第二十一轮起,子任务行的**顺序**是显示顺序(orderSubtasks):待回答 → 进行中 → 挂起 → 完成,
 * 组内新的在上。这里只改行序,行内容与 [id: …] 一个字节没变。
 *
 * 第二十三轮起,子任务行尾的待决策项也是显示顺序(orderDecisions):**未定在前、已定在后**,组内原序。
 * 两种尾巴要能一眼分开:未定的是「← 卡住:「问句」(选项:…)」,已定的是「← 已定:「问句」→ 结论」;
 * 两条都带 [id: …](decisionId 的唯一来源)。末尾仍留一行"已定 N 项"的合计,方便扫一眼用量。
 *
 * @param {object} task 规范任务。
 * @returns {string[]} 多行文本(不含结尾空行)。
 */
export function describeTaskLines(task) {
  if (task === null || typeof task !== 'object') return []
  const open = openDecisionsOf(task)
  const settled = task.decisions.filter((item) => item.status === 'settled')
  let head = '- 「' + task.title + '」[' + task.id + '] ' + STATUS_LABELS[task.status]
    + ' · 子任务 ' + task.subtasks.length + ' · 未决 ' + open.length
  const assigned = normalizeAssignedAgents(task.assignedAgents)
  if (assigned.length > 0) head += ' · 指派代理:' + assigned.join('、')
  if (task.status === 'suspended' && task.suspend !== undefined) head += ' · 挂起原因:' + suspendText(task.suspend, task)
  const lines = [head]
  // 第十八轮:正文(全文)在 list 里给出,模型才能读到用户到底写了什么(标题只是摘要)。
  // 折行缩进 4 空格,一眼能看出这是正文块而不是子任务。
  if (typeof task.detail === 'string' && task.detail.length > 0) {
    for (const line of task.detail.split(/\r?\n/u)) lines.push(DETAIL_LINE_PREFIX + line)
  }
  // 第二十一轮:列出顺序 = 显示顺序(待回答 → 进行中 → 挂起 → 完成,组内新的在上),与页面一致。
  for (const subtask of orderSubtasks(task)) {
    // 第二十三轮:这条子任务身上的待决策项按显示顺序排(未定 → 已定,组内原序),与页面同一口径。
    // 只取挂在本子任务上的:任务级孤儿项由 normalizeTask 归位过,这里不该再有。
    const attached = orderDecisions(task.decisions.filter((item) => item.subtaskId === subtask.id))
    // 第六轮:挂起条目把理由写在行尾(没有理由的挂起不该存在;旧数据补的默认理由也照此显示)
    // 子任务 id 只在这一处拼:subtaskLine() 别动 —— taskSummaryLine() 按 80 字截断,搬进去会被切掉。
    let line = '  · ' + subtaskLine(subtask) + ' [id: ' + subtask.id + ']'
    if (subtask.status === 'suspended' && subtask.suspend !== undefined) {
      line += ' ← 挂起原因:' + suspendText(subtask.suspend, task)
    }
    for (const decision of attached) {
      if (decision.status === 'settled') {
        // 第二十三轮:已定项排在未定项后面,并且**逐条列出**(原来是任务级一行"已定 N 项")——
        // 只报数时工具输出里根本看不出顺序,页面与工具两边就会永远不同步。
        const conclusion = typeof decision.conclusion === 'string' ? decision.conclusion : ''
        line += ' ← 已定:「' + decision.text + '」→ ' + (conclusion.length > 0 ? conclusion : '(未填结论)') + ' [id: ' + decision.id + ']'
        continue
      }
      const optionText = decision.options.length > 0 ? '(选项:' + decision.options.map((option) => option.label).join(' / ') + ')' : ''
      line += ' ← 卡住:「' + decision.text + '」' + optionText + ' [id: ' + decision.id + ']'
    }
    lines.push(line)
    // 第七轮:产物清单跟着子任务走(模型据此知道自己登记过哪些文件,不会重复登记)
    for (const artifact of Array.isArray(subtask.artifacts) ? subtask.artifacts : []) {
      lines.push('      · 产物:' + artifact.path + (artifact.note.length > 0 ? '(' + artifact.note + ')' : ''))
    }
  }
  // 第五轮:决策项一律挂子任务(normalizeTask 已归位),这里不再有"任务级未决"的兜底块
  if (settled.length > 0) {
    const obsolete = settled.filter((item) => item.settledBy === 'model').length
    lines.push('  · 已定 ' + settled.length + ' 项' + (obsolete > 0 ? '(其中模型作废 ' + obsolete + ' 项)' : ''))
  }
  return lines
}

/** 变动行前缀(第二十五轮):回执里**只有**带它的行才是本次真正改了什么。 */
export const CHANGE_LINE_PREFIX = '  ✎ '

/**
 * 一行里最多显示多少个字(超了补省略号)。
 *
 * 只用于"读给人看"的片段(子任务一句话、产物备注),不参与任何校验或落库:
 * 写进去的内容一个字节都不改,回执只是把它裁短一点。
 *
 * @param {string} text 任意文本(非字符串按空串)。
 * @param {number} max 字符上限(正整数;非法值按 60)。
 * @returns {string} 截断后的文本。
 */
function clipChangeText(text, max) {
  const value = typeof text === 'string' ? text : ''
  const limit = Number.isSafeInteger(max) && max > 0 ? max : 60
  return value.length > limit ? value.slice(0, limit) + '…' : value
}

/**
 * 状态 → 中文标签(未知状态原样转字符串,不吞内容)。
 * @param {string} status 状态值。
 * @returns {string} 标签。
 */
function statusText(status) {
  return STATUS_LABELS[status] || String(status ?? '')
}

/**
 * 去掉"空理由"的挂起对象(kind 为空 = 没在挂起)。
 *
 * 记录里子任务/任务的 suspend 常常是一个 kind:'' 的零值对象(settleSubtaskSuspend 的口径);
 * 比对"这次是否真的动了挂起理由"前先折成 undefined,免得把"零值对象 ↔ 没有这个键"当成一次改动。
 *
 * @param {object|undefined} suspend 规范挂起理由。
 * @returns {object|undefined} 有真实理由时原样返回,否则 undefined。
 */
function meaningfulSuspend(suspend) {
  if (suspend === null || suspend === undefined || typeof suspend !== 'object') return undefined
  return suspend.kind === '' ? undefined : suspend
}

/**
 * 一条任务的**度量段**(upsert 回执抬头的一部分)。
 *
 * 第二十五轮:更新回执从"整条明细"改成"抬头一行 + 本次变动",抬头就是它 ——
 * 标题与 id 由调用方拼(命中提示要插在中间),这里只管状态、子任务完成数、未决数。
 *
 * @param {object} task 规范任务。
 * @returns {string} 形如「 · 进行中 · 子任务 48/49 · 未决 1」。
 */
export function taskMetricsText(task) {
  if (task === null || typeof task !== 'object') return ''
  const subtasks = Array.isArray(task.subtasks) ? task.subtasks : []
  const done = subtasks.filter((item) => item.status === 'done').length
  const open = openDecisionsOf(task).length
  // 未决数即使为 0 也给:回执的形状要稳定(调用方一眼看到"这条没欠账"),不必判断字段在不在
  let text = ' · ' + statusText(task.status) + ' · 子任务 ' + done + '/' + subtasks.length + ' · 未决 ' + open
  if (task.status === 'suspended' && task.suspend !== undefined) text += ' · 挂起:' + suspendText(task.suspend, task)
  return text
}

/**
 * 一条产物的短写法:路径 + 备注(备注解释"这是什么文件",不能省)。
 * @param {{path: string, note: string}} artifact 规范产物。
 * @returns {string} 形如「C:\work\a.md(报告)」。
 */
function artifactTextOf(artifact) {
  const path = typeof artifact?.path === 'string' ? artifact.path : ''
  const note = typeof artifact?.note === 'string' ? artifact.note : ''
  return note.length > 0 ? path + '(' + clipChangeText(note, 40) + ')' : path
}

/**
 * 一条产物的比对键(path + note;清单是整份替换,顺序变化不算改动)。
 * @param {{path: string, note: string}} artifact 规范产物。
 * @returns {string} 稳定键。
 */
function artifactKeyOf(artifact) {
  return (typeof artifact?.path === 'string' ? artifact.path : '') + '\u0000'
    + (typeof artifact?.note === 'string' ? artifact.note : '')
}

/**
 * 两份产物清单的增与删(按 path + note 比)。
 * @param {Array<object>|undefined} before 变更前。
 * @param {Array<object>|undefined} after 变更后。
 * @returns {{added: Array<object>, removed: Array<object>}} 新增与移除的条目。
 */
function artifactsChanged(before, after) {
  const beforeList = Array.isArray(before) ? before : []
  const afterList = Array.isArray(after) ? after : []
  const beforeKeys = new Set(beforeList.map(artifactKeyOf))
  const afterKeys = new Set(afterList.map(artifactKeyOf))
  return {
    added: afterList.filter((item) => !beforeKeys.has(artifactKeyOf(item))),
    removed: beforeList.filter((item) => !afterKeys.has(artifactKeyOf(item))),
  }
}

/**
 * 一条待决策项的选项文本(完整、不截断 —— 那是要用户拍的板)。
 * @param {object} decision 规范待决策项。
 * @returns {string} 形如「保留 / 丢弃」(没有选项时是空串)。
 */
function optionLabelsOf(decision) {
  const options = Array.isArray(decision?.options) ? decision.options : []
  return options.map((option) => (typeof option?.label === 'string' ? option.label : '')).join(' / ')
}

/**
 * 一次写入**实际变了什么**(第二十五轮):只列变动的子任务 / 待决策项 / 任务级字段。
 *
 * 为什么要有它:一次只改一个子任务的产物,回执却把整条任务的 49 条子任务全列出来 ——
 * 真正改动的那一条被淹没,用户以为"任务板串了",上下文也白烧。所以回执只报差异,
 * 每条差异说清"变的是什么"(状态从什么到什么、产物加了哪个、新增了哪条)。
 *
 * 口径:比的是**落库后的前后两条任务**(不是调用方传的参数)—— 幂等重放、被引擎顺手
 * 清掉的旧挂起、闸门放行的条目,都会如实反映成"实际发生了什么"。
 *
 * 没变的东西一个都不出现;决策项的 id 与选项文本一律给全(后续调用要靠它们当凭据)。
 *
 * @param {object} previous 变更前的任务(写之前那块板上按 id 取到的那条)。
 * @param {object} next 变更后的任务(upsertTask 的 result.task)。
 * @returns {string[]} 多行文本,每行以 {@link CHANGE_LINE_PREFIX} 开头;没有变动时是空数组。
 */
export function describeTaskChanges(previous, next) {
  if (previous === null || typeof previous !== 'object' || next === null || typeof next !== 'object') return []
  const lines = []
  const push = (text) => lines.push(CHANGE_LINE_PREFIX + text)

  if (previous.title !== next.title) {
    push('标题:「' + String(previous.title ?? '') + '」→「' + String(next.title ?? '') + '」')
  }
  const afterSuspend = meaningfulSuspend(next.suspend)
  if (previous.status !== next.status) {
    const reason = next.status === 'suspended' && afterSuspend !== undefined ? '(' + suspendText(afterSuspend, next) + ')' : ''
    push('任务状态:' + statusText(previous.status) + ' → ' + statusText(next.status) + reason)
  } else if (!sameSuspend(meaningfulSuspend(previous.suspend), afterSuspend)) {
    push(afterSuspend === undefined
      ? '任务挂起原因已清除'
      : '任务挂起原因:' + suspendText(afterSuspend, next))
  }
  const beforeDetail = typeof previous.detail === 'string' ? previous.detail : ''
  const afterDetail = typeof next.detail === 'string' ? next.detail : ''
  if (beforeDetail !== afterDetail) {
    push(afterDetail.length === 0 ? '正文已清空' : '正文:已更新(' + beforeDetail.length + ' → ' + afterDetail.length + ' 字)')
  }
  const beforeImages = Array.isArray(previous.images) ? previous.images.length : 0
  const afterImages = Array.isArray(next.images) ? next.images.length : 0
  if (afterImages > beforeImages) push('图片 +' + (afterImages - beforeImages))
  else if (afterImages < beforeImages) push('图片 -' + (beforeImages - afterImages))

  // 子任务:新增 / 状态 / 一句话 / 挂起理由 / 产物,按落库顺序逐个比
  const beforeSubtasks = new Map((Array.isArray(previous.subtasks) ? previous.subtasks : []).map((item) => [item.id, item]))
  for (const subtask of Array.isArray(next.subtasks) ? next.subtasks : []) {
    const before = beforeSubtasks.get(subtask.id)
    if (before === undefined) {
      const parts = ['新增子任务 ' + subtask.id + ':' + statusText(subtask.status) + ' · ' + clipChangeText(subtask.line, 60)]
      const artifacts = Array.isArray(subtask.artifacts) ? subtask.artifacts : []
      if (artifacts.length > 0) parts.push('产物 ' + artifacts.length + ':' + artifacts.map(artifactTextOf).join('、'))
      push(parts.join('; '))
      continue
    }
    beforeSubtasks.delete(subtask.id)
    const aspects = []
    const subtaskSuspend = meaningfulSuspend(subtask.suspend)
    if (before.status !== subtask.status) {
      const reason = subtask.status === 'suspended' && subtaskSuspend !== undefined ? '(' + suspendText(subtaskSuspend, next) + ')' : ''
      aspects.push(statusText(before.status) + ' → ' + statusText(subtask.status) + reason)
    } else if (!sameSuspend(meaningfulSuspend(before.suspend), subtaskSuspend)) {
      aspects.push(subtaskSuspend === undefined
        ? '挂起原因已清除'
        : '挂起原因:' + suspendText(subtaskSuspend, next))
    }
    if (before.line !== subtask.line) aspects.push('文本改为「' + clipChangeText(subtask.line, 60) + '」')
    const changed = artifactsChanged(before.artifacts, subtask.artifacts)
    if (changed.added.length > 0) aspects.push('产物 +' + changed.added.length + '(' + changed.added.map(artifactTextOf).join('、') + ')')
    if (changed.removed.length > 0) aspects.push('产物 -' + changed.removed.length + '(' + changed.removed.map(artifactTextOf).join('、') + ')')
    if (aspects.length === 0) continue
    // 一句话没变时补一个短引子,读的人不用回查这条 id 是哪件事(变了就不重复,aspects 里已经有新文本)
    const context = before.line === subtask.line && typeof subtask.line === 'string' && subtask.line.length > 0
      ? '（' + clipChangeText(subtask.line, 40) + '）'
      : ''
    push('子任务 ' + subtask.id + context + ':' + aspects.join('; '))
  }
  for (const id of beforeSubtasks.keys()) push('删除子任务 ' + id)

  // 待决策项:新增(选项文本给全)/ 已定 / 已作废 / 问题或选项被改
  const beforeDecisions = new Map((Array.isArray(previous.decisions) ? previous.decisions : []).map((item) => [item.id, item]))
  for (const decision of Array.isArray(next.decisions) ? next.decisions : []) {
    const before = beforeDecisions.get(decision.id)
    const text = String(decision.text ?? '')
    if (before === undefined) {
      const parts = ['新增待决策项 ' + decision.id + ':「' + text + '」']
      const labels = optionLabelsOf(decision)
      if (labels.length > 0) parts.push('选项:' + labels)
      if (decision.status === 'open') parts.push('等用户拍板')
      push(parts.join('; '))
      continue
    }
    beforeDecisions.delete(decision.id)
    const aspects = []
    if (before.text !== decision.text) aspects.push('问题改为「' + text + '」')
    if (optionLabelsOf(before) !== optionLabelsOf(decision)) {
      const labels = optionLabelsOf(decision)
      aspects.push(labels.length > 0 ? '选项改为:' + labels : '选项已清空')
    }
    if ((before.detail ?? '') !== (decision.detail ?? '')) aspects.push('背景已更新')
    if (before.status !== decision.status) {
      if (decision.status === 'settled') {
        const conclusion = typeof decision.conclusion === 'string' ? decision.conclusion : ''
        const settled = decision.settledBy === 'model' ? '已作废' : '已定'
        // 模型作废的结论里前缀是"已作废：",显示时去掉(前面已经写了「已作废」);用户自答的原文照给
        const tail = decision.settledBy === 'model' ? conclusion.replace(OBSOLETE_CONCLUSION_PREFIX, '') : conclusion
        aspects.push(settled + ':「' + text + '」' + (tail.length > 0 ? '→ ' + tail : ''))
      } else {
        aspects.push('重新打开(等用户拍板):「' + text + '」')
      }
    } else if (decision.status === 'settled' && before.conclusion !== decision.conclusion) {
      aspects.push('结论改为:' + String(decision.conclusion ?? ''))
    }
    if (aspects.length === 0) continue
    push('待决策项 ' + decision.id + ' ' + aspects.join('; '))
  }
  for (const id of beforeDecisions.keys()) push('删除待决策项 ' + id)

  return lines
}

/**
 * 一条任务的**摘要 + 未决项**(第二十五轮:taskboard_list({taskId, verbose:false}) 那一档)。
 *
 * 为什么加这一档:只读一条任务的明细时,49 条子任务会糊成一篇;调用方常常只想知道
 * "这条现在卡在哪、还剩哪几个板没拍"。这里给一行摘要 + 每条未决项(完整选项文本 +
 * decisionId + 挂在哪条子任务上),要子任务明细再显式 verbose:true。
 *
 * @param {object} task 规范任务。
 * @returns {string[]} 多行文本:一行摘要 + 每条未决项。
 */
export function describeTaskBriefLines(task) {
  if (task === null || typeof task !== 'object') return []
  const open = orderDecisions(openDecisionsOf(task))
  const lines = [summarizeTaskLine(task)]
  if (open.length === 0) {
    lines.push('  · 没有未决项(要子任务明细 / 产物 / 正文再加 verbose:true)。')
    return lines
  }
  for (const decision of open) {
    const labels = optionLabelsOf(decision)
    lines.push('  ← 未决:「' + String(decision.text ?? '') + '」' + (labels.length > 0 ? '(选项:' + labels + ')' : '')
      + ' [id: ' + decision.id + '](挂在 ' + decision.subtaskId + ')')
  }
  lines.push('  · 要子任务明细 / 产物 / 正文再加 verbose:true。')
  return lines
}

/**
 * 历史里的排序:**新的在前**(第二十二轮)。
 *
 * 用 **createdAt 倒序**,不用「完成时间」倒序,理由:
 *   · 人翻历史是"我什么时候接的那条活",按创建时间回忆最可靠;
 *   · 记录里**没有完成时间字段**,能代表"完成"的只有 updatedAt —— 而 updatedAt 会被
 *     "补一句话 / 改子任务 / 页面追加"不断刷新,同一条旧任务每动一次就跳到最前,顺序不稳定;
 *   · createdAt 写入后不再变,同一块板永远给同一个顺序(可复现);
 *   · done 任务被页面追加一句话会退回 doing,那时它根本不进历史,也就谈不上"完成序"了。
 * 并列时用**数组下标倒序**(记录里的数组按创建序追加,下标大 = 更晚),旧数据缺 createdAt 也能排。
 *
 * @param {Array<object>} tasks 候选任务。
 * @returns {Array<object>} 新的在前的新数组(不改入参)。
 */
export function orderTasksNewestFirst(tasks) {
  const list = Array.isArray(tasks) ? tasks : []
  return list
    .map((task, index) => ({ task, index }))
    .sort((a, b) => {
      const at = Number.isSafeInteger(a.task?.createdAt) ? a.task.createdAt : 0
      const bt = Number.isSafeInteger(b.task?.createdAt) ? b.task.createdAt : 0
      if (at !== bt) return bt - at
      return b.index - a.index
    })
    .map((entry) => entry.task)
}

/**
 * taskboard_list 的**唯一选中口径**(第二十二轮):先按 scope 选,再按 limit 截断。
 *
 * 为什么默认不返回 done:看板是"在飞事项"的板,已完成的任务只增不减(用户每天在页面上点「归档」),
 * 混在一起就把真正要办的事挤出显示上限 —— 实测 17 条里 9 条已完成,新任务直接被挤掉看不见。
 * 历史仍查得到(scope:'history'),按新的在前 + 条数上限。
 *
 * @param {{tasks: Array<object>}} board 任意板。
 * @param {{scope?: string, limit?: number}} [options] scope 三档(缺省 active);limit 缺省 DEFAULT_LIST_LIMIT。
 * @returns {{scope: string, limit: number, tasks: Array<object>, matched: number, hidden: number,
 *   total: number, doing: number, suspended: number, done: number}} 选中结果与**全板**分档计数。
 */
export function selectListTasks(board, options = {}) {
  const scope = LIST_SCOPES.includes(options?.scope) ? options.scope : 'active'
  const wanted = Number.isSafeInteger(options?.limit) && options.limit > 0 ? options.limit : DEFAULT_LIST_LIMIT
  const limit = Math.min(wanted, MAX_LIST_LIMIT)
  const all = normalizeBoard(board).tasks
  const matched = all.filter((task) => {
    if (scope === 'all') return true
    if (scope === 'history') return task.status === 'done'
    return ACTIVE_TASK_STATUSES.includes(task.status)
  })
  const ordered = scope === 'history' ? orderTasksNewestFirst(matched) : matched
  const tasks = ordered.slice(0, limit)
  const counts = { doing: 0, suspended: 0, done: 0 }
  for (const task of all) counts[task.status] += 1
  return {
    scope,
    limit,
    tasks,
    matched: ordered.length,
    hidden: ordered.length - tasks.length,
    total: all.length,
    doing: counts.doing,
    suspended: counts.suspended,
    done: counts.done,
  }
}

/**
 * 一条任务的**精简行**(第二十二轮第二批,2026-12-05):默认列表每任务只占一行。
 *
 * 为什么要有它:17 条任务、107 条子任务时,一次全量明细要几千 token,而调用方常常只想"看一眼板上有哪些事"。
 * 精简行保留决策要用的入口 —— **任务 id**;标题、状态、子任务完成数(3/6)、未决数、产物数、有无正文。
 * 子任务明细、决策项问句、产物路径一律不在这里给:要那些就 `verbose:true` 或 `taskId` 精确读。
 *
 * @param {object} task 规范任务。
 * @returns {string} 形如「- 「标题」[t-1-4821] 进行中 · 子任务 3/6 · 未决 1 · 产物 2」。
 */
export function summarizeTaskLine(task) {
  const subtasks = Array.isArray(task?.subtasks) ? task.subtasks : []
  const done = subtasks.filter((item) => item.status === 'done').length
  const open = openDecisionsOf(task).length
  let artifacts = 0
  for (const subtask of subtasks) artifacts += Array.isArray(subtask.artifacts) ? subtask.artifacts.length : 0
  let line = '- 「' + task.title + '」[' + task.id + '] ' + (STATUS_LABELS[task.status] || task.status)
    + ' · 子任务 ' + done + '/' + subtasks.length
  if (open > 0) line += ' · 未决 ' + open
  if (artifacts > 0) line += ' · 产物 ' + artifacts
  if (typeof task.detail === 'string' && task.detail.length > 0) line += ' · 有正文'
  const assigned = normalizeAssignedAgents(task?.assignedAgents)
  if (assigned.length > 0) line += ' · 指派代理:' + assigned.join('、')
  if (task.status === 'suspended' && task.suspend !== undefined) {
    const reason = suspendText(task.suspend, task)
    line += ' · 挂起:' + (reason.length > 40 ? reason.slice(0, 40) + '…' : reason)
  }
  return line
}

/**
 * 一次 taskboard_list 的正文:范围一句话 + 任务明细 + 被 limit 挡下的条数。
 *
 * 三段都在**同一处**渲染,是为了让"返回了哪些 / 为什么没返回"永远一起出现:
 * 默认只给活跃任务时,调用方一眼能看到"已完成 N 条在历史里",不会误以为板只有这些。
 *
 * @param {object} selection {@link selectListTasks} 的返回值。
 * @param {{verbose?: boolean}} [options] verbose=true 给逐条明细(子任务 / 决策项 / 产物 / 正文);默认只给一行摘要。
 * @returns {string[]} 多行文本。
 */
export function describeListLines(selection, options = {}) {
  const verbose = options?.verbose === true;
  const tasks = Array.isArray(selection?.tasks) ? selection.tasks : []
  const scope = LIST_SCOPES.includes(selection?.scope) ? selection.scope : 'active'
  const total = Number.isSafeInteger(selection?.total) ? selection.total : tasks.length
  const matched = Number.isSafeInteger(selection?.matched) ? selection.matched : tasks.length
  const doing = Number.isSafeInteger(selection?.doing) ? selection.doing : 0
  const suspended = Number.isSafeInteger(selection?.suspended) ? selection.suspended : 0
  const done = Number.isSafeInteger(selection?.done) ? selection.done : 0
  if (total === 0) return ['看板是空的:一条任务都没有(这是空结果,不是出错)。']
  const lines = []
  if (scope === 'active') {
    if (matched === 0) {
      lines.push('本次只列活跃任务:没有活跃任务(看板共 ' + total + ' 条,全是已完成);查已完成的用 scope:"history"。')
    } else {
      lines.push('本次只列活跃任务(进行中 ' + doing + ' / 挂起 ' + suspended + '),共 ' + matched + ' 条;'
        + '已完成 ' + done + ' 条默认不返回' + (done > 0 ? '(查历史用 scope:"history")' : '') + '。')
    }
  } else if (scope === 'history') {
    lines.push(matched === 0
      ? '历史里没有已完成任务(看板共 ' + total + ' 条,都还在进行中 / 挂起)。'
      : '历史只含已完成任务:共 ' + matched + ' 条,新的在前(按创建时间倒序),本次列 ' + tasks.length + ' 条。')
  } else {
    lines.push('scope:"all" 返回全部 ' + total + ' 条(进行中 ' + doing + ' / 挂起 ' + suspended + ' / 完成 ' + done
      + '),按创建序,本次列 ' + tasks.length + ' 条。')
  }
  // 第二十二轮第二批:默认每条任务一行摘要(省 token);verbose:true 才给逐条子任务明细。
  if (verbose) for (const task of tasks) lines.push(...describeTaskLines(task))
  else for (const task of tasks) lines.push(summarizeTaskLine(task))
  const hidden = Number.isSafeInteger(selection?.hidden) ? selection.hidden : 0
  if (hidden > 0) {
    lines.push('…(还有 ' + hidden + ' 条没显示:调大 limit(上限 ' + MAX_LIST_LIMIT + ')再看,或用 taskId 精确读一条)')
  }
  return lines
}

/**
 * 一堆任务的人读明细(最多 limit 条,避免一次回执过长)。
 *
 * 第二十二轮:多了可选的第三参 —— 调用方先经 {@link selectListTasks} 选好任务再传进来,
 * 这样"返回哪些任务"的口径只有一份,渲染只管排版。不传就仍是"整块板按创建序,前 limit 条"。
 *
 * @param {{tasks: Array<object>}} board 任意板。
 * @param {number} [limit] 最多几条任务(缺省 DEFAULT_LIST_LIMIT = 20)。
 * @param {Array<object>} [tasks] 已选好的任务(给就不再从 board 里取)。
 * @returns {string[]} 多行文本。
 */
export function describeBoardLines(board, limit, tasks) {
  const source = Array.isArray(tasks) ? tasks : normalizeBoard(board).tasks
  const max = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, MAX_LIST_LIMIT) : DEFAULT_LIST_LIMIT
  const shown = source.slice(0, max)
  const lines = []
  for (const task of shown) lines.push(...describeTaskLines(task))
  if (source.length > shown.length) {
    lines.push('…(还有 ' + (source.length - shown.length) + ' 个任务没显示,调大 limit 或用 taskId 读一条)')
  }
  return lines
}

/**
 * notice 消息的一句话摘要(前端折叠行显示这句)。
 * @param {Array<object>} changes 本次用户改动。
 * @param {Array<object>} [due] 本轮收口提醒的条目(reviewBoard 的 due,已只含等模型的)。
 * @param {Array<object>} [waiting] 本轮等用户答的条目(reviewBoard 的 waiting)。
 * @returns {string} 形如「任务看板:用户答了 1 项待决策、1 个任务等模型收口」。
 */
export function noticeSummary(changes, due, waiting) {
  const list = Array.isArray(changes) ? changes : []
  const reviews = Array.isArray(due) ? due : []
  const waitingList = Array.isArray(waiting) ? waiting : []
  const settled = list.filter((change) => change.kind === 'decision').length
  const created = list.filter((change) => change.kind === 'task-created').length
  const updated = list.filter((change) => change.kind === 'task-updated').length
  const subtask = list.filter((change) => change.kind === 'subtask-added').length
  const note = list.filter((change) => change.kind === 'subtask-note').length
  const shelved = list.filter((change) => change.kind === 'shelve').length
  const completed = list.filter((change) => change.kind === 'task-completed').length
  const deleted = list.filter((change) => change.kind === 'task-deleted').length
  // 第二十四轮:折叠行也要看得出"这次带了图" —— 正文里写了哪几张,折叠摘要给一个总数
  let imageCount = 0
  for (const change of list) imageCount += noticeImageRefs(change).length
  const parts = []
  if (settled > 0) parts.push('用户答了 ' + settled + ' 项待决策')
  if (created > 0) parts.push('用户新建了 ' + created + ' 个任务')
  if (updated > 0) parts.push('用户补了 ' + updated + ' 个任务')
  if (subtask > 0) parts.push('用户追加了 ' + subtask + ' 条子任务')
  if (note > 0) parts.push('用户给 ' + note + ' 条子任务补了说明')
  if (shelved > 0) parts.push('用户挂起了 ' + shelved + ' 项')
  if (completed > 0) parts.push('用户归档 ' + completed + ' 个任务')
  if (deleted > 0) parts.push('用户删除 ' + deleted + ' 个任务')
  if (imageCount > 0) parts.push('带图 ' + imageCount + ' 张')
  if (reviews.length > 0) parts.push(reviews.length + ' 个任务等模型收口')
  if (waitingList.length > 0) parts.push(waitingList.length + ' 处等用户拍板')
  return '任务看板:' + (parts.length === 0 ? '有更新' : parts.join('、'))
}

/**
 * 把用户正文(detail)渲染成 notice 里的明细行(第二十二轮,2026-12-05)。
 *
 * **为什么要有这个函数**:创建任务的转发原先只带 title —— 而 title 是"从原文截出来的临时标题"
 * (首个非空行,最多 180 字节),实测 1808 字符的项目说明转发到主会话只剩「新任务:「'## 项目说明」」,
 * 正文、表格、末尾那句指令全丢。数据一直在 task.detail 里,丢的是"转发"这一环。
 *
 * **上限与可见性**:整段转发,只受 MAX_NOTICE_DETAIL_CHARS(20000 字符)约束;
 * 超限时只发前 N 字符,并**明确写出剩余多少字符** + 从哪读全文(taskboard_list 的 taskId)——
 * 静默截断不许再出现。
 *
 * @param {unknown} detail 用户正文。
 * @param {string} [taskId] 任务 id(截断说明里用来指路)。
 * @returns {string[]} 行数组:正文行带 DETAIL_LINE_PREFIX;截断说明行不带前缀(它是对模型的旁白)。
 */
export function noticeDetailLines(detail, taskId) {
  const text = typeof detail === 'string' ? detail : ''
  if (text.length === 0) return []
  const clipped = text.length > MAX_NOTICE_DETAIL_CHARS
  const body = clipped ? text.slice(0, MAX_NOTICE_DETAIL_CHARS) : text
  const lines = body.split(/\r?\n/u).map((line) => DETAIL_LINE_PREFIX + line)
  if (clipped) {
    lines.push('  …(正文共 ' + text.length + ' 字符,这里只转发前 ' + MAX_NOTICE_DETAIL_CHARS + ' 字符,剩余 '
      + (text.length - MAX_NOTICE_DETAIL_CHARS) + ' 字符没转发;完整正文用 taskboard_list 指定 taskId'
      + (typeof taskId === 'string' && taskId.length > 0 ? '("' + taskId + '")' : '') + ' 读)')
  }
  return lines
}

/**
 * 折一条用户改动里带的图片引用(第二十四轮,2026-12-08)。
 *
 * 只认宿主的 ImageAttachmentRef 形状({@link normalizeImageRef}),按粘贴顺序、按 attachmentId 去重 ——
 * 与任务记录里那批引用是同一个来源,所以这里拿到什么就能原样交给宿主当 image 内容块。
 *
 * @param {object} change 一条用户改动({kind, title, taskId, images?, imagesSkipped?, …})。
 * @returns {Array<object>} 规范图片引用(可能为空)。
 */
export function noticeImageRefs(change) {
  const raw = change !== null && typeof change === 'object' && Array.isArray(change.images) ? change.images : []
  return normalizeImages(raw)
}

/**
 * 一张图在 notice 文本里的标签(序号 + 名字 + 宽×高)。
 *
 * 为什么带宽高:模型要能回话对上号("你圈的是 1920×1080 那张"),只给序号不够。
 * @param {{name?: string, width?: number, height?: number}} ref 规范图片引用。
 * @param {number} index 从 0 开始的序号。
 * @returns {string} 形如「1) image.png 1920×1080」。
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
 * 一条用户改动的"图片转发"明细行(第二十四轮,2026-12-08)。
 *
 * 背景:用户原话「创建任务的时候应该是完整转发」。第二十二轮把**文字**整段转发了,
 * 但图片那一路根本没进 notice —— 任务卡片里贴了图,主会话只收到文字,模型于是答"我没看到红圈"。
 * 图片字节本身已经在宿主 attachments store 里(任务记录只存引用),所以转发要做的事就是:
 * 把同一批引用挂到那条 notice 消息上(**原图,不是缩略图**),并在正文里说清"带了哪几张"。
 *
 * 没转发出去的那些({@link change.imagesSkipped})也在这里**逐张写明**,绝不静默丢。
 *
 * @param {object} change 一条用户改动。
 * @returns {string[]} 行数组(没有图也没有跳过的图时是空数组)。
 */
export function noticeImageLines(change) {
  const refs = noticeImageRefs(change)
  const skippedRaw = change !== null && typeof change === 'object' && Array.isArray(change.imagesSkipped) ? change.imagesSkipped : []
  const skipped = skippedRaw.filter((item) => typeof item === 'string' && item.trim().length > 0)
  const lines = []
  const taskId = typeof change?.taskId === 'string' && change.taskId.length > 0 ? change.taskId : ''
  if (refs.length > 0) {
    lines.push('- 这条消息附带 ' + refs.length + ' 张图(原图,按粘贴顺序:'
      + refs.map((ref, index) => noticeImageLabel(ref, index)).join(';') + ');'
      + '它们就是任务' + (taskId.length > 0 ? '[' + taskId + ']' : '') + '上的那 ' + refs.length + ' 张,不用再问用户要。')
  }
  if (skipped.length > 0) {
    lines.push('- 另有 ' + skipped.length + ' 张图没能转发(不静默丢弃):' + skipped.join(';') + '。')
  }
  return lines
}

/**
 * 拼给模型的 notice 正文:只列**用户刚做的事** + **等模型收口的条目**,不重建整块板。
 *
 * 模型需要的是"用户刚才定了什么"和"哪条该我推进";要看看板它会调 taskboard_list(默认只给活跃任务)。
 * 每轮把整块板塞进上下文既费 token 又会让它误以为板刚变过。
 *
 * 第七轮:提醒部分只列等模型的条目;如果既没有用户改动、也没有等模型的条目(全在等用户),
 * 整条 notice 返回空串 —— 调用方据此不注入(这是"不刷屏"的实现点)。
 *
 * @param {Array<object>} changes 本次用户改动(由 HTTP 写通道累积)。
 * @param {{tasks: Array<object>}} board 变更后的整块板(用于报"还差什么")。
 * @param {Array<object>} [due] 收口提醒的条目(reviewBoard 的 due,只含等模型的)。
 * @param {Array<object>} [waiting] 等用户答的条目(reviewBoard 的 waiting,只用于汇总一行)。
 * @returns {string} 多行文本;没有改动也没有等模型条目时返回空串。
 */
export function noticeText(changes, board, due, waiting) {
  const list = Array.isArray(changes) ? changes : []
  const reviews = Array.isArray(due) ? due : []
  const waitingList = Array.isArray(waiting) ? waiting : []
  const reminder = reviewReminderText(reviews, waitingList)
  if (list.length === 0 && reminder.length === 0) return ''
  const counts = summarize(board)
  const waiters = waiterCountsOf(board)
  const lines = []
  if (list.length > 0) {
    lines.push('[任务看板] 用户刚在「任务」页里动了这些,以下即当前事实,不要重问、也不要自己再推导一遍:')
    for (const change of list) {
      if (change.kind === 'decision') {
        lines.push('- 已定:「' + change.text + '」→ ' + (change.conclusion.length > 0 ? change.conclusion : '(未填结论)')
          + '(任务:' + change.title + ')')
        continue
      }
      if (change.kind === 'task-created') {
        // 第二十二轮:标题只是"从原文截出来的临时标题",正文必须整段转发 —— 见 noticeDetailLines。
        const taskId = typeof change.taskId === 'string' ? change.taskId : ''
        const detail = typeof change.detail === 'string' ? change.detail : ''
        lines.push('- 新任务:「' + change.title + '」' + (taskId.length > 0 ? '[' + taskId + ']' : '')
          + (detail.length > 0 ? ',用户原文如下(共 ' + detail.length + ' 字符):' : ''))
        lines.push(...noticeDetailLines(detail, taskId))
        // 第二十四轮:图片与文字一起转发 —— 正文之后明确告诉模型"这条消息里带了哪几张图"
        lines.push(...noticeImageLines(change))
        continue
      }
      if (change.kind === 'task-updated') {
        const detail = typeof change.detail === 'string' ? change.detail : ''
        lines.push('- 补充:「' + change.title + '」+ ' + (Array.isArray(change.fields) ? change.fields.join(' / ') : '内容')
          + (detail.length > 0 ? ',用户这次提交的原文(共 ' + detail.length + ' 字符):' : ''))
        lines.push(...noticeDetailLines(detail, typeof change.taskId === 'string' ? change.taskId : ''))
        // 同标题再贴图走这里:只转发这次新加的那几张(见 plugin.js 的 forwardImagesOf)
        lines.push(...noticeImageLines(change))
        continue
      }
      if (change.kind === 'subtask-added') {
        lines.push('- 新子任务:「' + change.line + '」(任务「' + change.title + '」,状态已回到进行中)')
        continue
      }
      if (change.kind === 'subtask-note') {
        lines.push('- 子任务说明:「' + change.subtaskLine + '」← 用户补:' + change.note + '(任务「' + change.title + '」)')
        continue
      }
      if (change.kind === 'shelve') {
        // 第七轮:用户自己挂起的条目 —— 模型知道"这是用户挂的,别自己改回进行中"
        lines.push('- 用户挂起:' + (change.scope === 'subtask'
          ? '子任务「' + change.subtaskLine + '」(任务「' + change.title + '」)'
          : '任务「' + change.title + '」') + ';理由:' + change.reason + '(状态已由用户改成挂起,不要自己改回)')
        continue
      }
      if (change.kind === 'task-completed') {
        // 2026-11-30 页面按钮改名「归档」;强制归档时提示模型"这条是被人工越过闸门收掉的",别据此推断子任务都做完了
        lines.push('- 用户归档:「' + change.title + '」(任务状态已置 done,不要再改回'
          + (change.forced === true ? ';他是越过完成闸门强制归档的,里面可能还有没做完的子任务 / 没定的决策项' : '') + ')')
        continue
      }
      if (change.kind === 'task-deleted') {
        lines.push('- 用户删除:「' + change.title + '」(已从看板移除,不可恢复;不要再把它加回来)')
      }
    }
  }
  if (reminder.length > 0) lines.push(reminder)
  // 2026-11-25:溢出条数在 reminder 之外也报一次(用户改动那一路的 notice 没有 reminder 时同样要看得见)
  else {
    const overflowed = overflowText(board)
    if (overflowed.length > 0) lines.push(overflowed)
  }
  lines.push('看板现状:' + counts.total + ' 个任务(进行中 ' + counts.doing + ' / 挂起 ' + counts.suspended
    + ' / 完成 ' + counts.done + '),子任务 ' + counts.subtasks + '(进行中 ' + counts.activeSubtasks + '),未决 ' + counts.openDecisions + ' 项,'
    + '等模型 ' + waiters.model + ' 处 / 等用户 ' + waiters.user + ' 处;' + taskQuotaText(counts) + '。')
  // 第二十七轮(2026-12-13):收尾这两句必须说同一件事 —— 用户把这一项交给模型时,再写
  // 「待决策项只能由用户在页面上作答,不要代答」就与「这一项由你拍板」当场打架(模型会据此退回去问人)。
  // 所以「交给模型」这一路只保留"**其它**待决策项仍要用户答"的限定版;其余路径一个字不改。
  const delegatedDecisions = list.filter((change) => change?.kind === 'decision' && isModelDecidesAnswer(change)).length
  const decisionsTail = delegatedDecisions === 0
    ? '待决策项只能由用户在页面上作答,不要代答。'
    : '其它待决策项仍只能由用户在页面上作答(交给你的'
      + (delegatedDecisions === 1 ? '那一项' : '那 ' + delegatedDecisions + ' 项') + '你不用等页面)。'
  lines.push(noticeNextStep(list)
    + '要改看板用 taskboard_upsert,要读任务用 taskboard_list(默认只给活跃任务)。' + decisionsTail)
  return lines.join('\n')
}

/**
 * notice 收尾那句「接下来干什么」——**按变更类型分叉**(第二十轮,2026-12-01)。
 *
 * ## 修的是什么:一句话自相矛盾
 * 旧文案在开头说「用户刚在任务页里动了这些,以下即当前事实,不要重问」(board.js:2951),
 * 收尾却说「接着用户**当前请求**继续」。对 `task-created` 这一种变更,两句话的意思正好相反:
 * 前者承认这是新的用户输入,后者把它降级成背景 —— 模型据此可以合法地"继续画原来的图"。
 * 2026-12-01 的事故正是这个形状:推理里写了"there's also a new user task… I should handle it",
 * 然后按"接着当前请求继续"去画图了。
 *
 * ## 为什么按 kind 分叉而不是统一改
 * 各类变更对模型的要求本来就不一样:
 *   · `task-created` —— 用户**新建了一条待办**,它就是当前要处理的事,必须正面处理或明确说清为什么延后;
 *   · `decision` —— 用户刚拍完板,要求是"按这个结论推进",不是"再问一遍";
 *   · 其余(补充/子任务/挂起/归档/删除)—— 是对既有工作的修正,「接着当前请求继续」是相称的。
 *
 * ## 第二十七轮(2026-12-13):`decision` 再分一层 —— 用户把这一项交给模型定
 * 页面在未定决策项的选项行末尾有固定项「由模型决定」,点了等于把决定权交给模型。原来这一路
 * 也收尾「按用户刚定的结论推进」,与同一行的「待决策项只能由用户在页面上作答,不要代答」直接打架:
 * 用户刚定的**就是**「这一项你定」,模型读到后者就会把球又踢回去。所以这里再分一层:
 *   · 全部决策项都是交出来的 ⇒「这一项由你决定,你自己拍板」;
 *   · 只有一部分是 ⇒ 交出来的自己拍板,其余仍按用户结论推进;
 *   · 一条都没交(用户自己选了某个选项 / 自己写了结论)⇒ 原样。
 *
 * 识别口径见 {@link isModelDecidesAnswer}:先认哨兵 `__model_decides__`,再认结论里的固定说法。
 *
 * @param {Array<object>} changes 本次用户改动(noticeText 已过滤成数组)。
 * @returns {string} 一句收尾前缀(以 ';' 结束,后面接工具指引)。
 */
export function noticeNextStep(changes) {
  const list = Array.isArray(changes) ? changes : []
  const kinds = new Set(list.map((change) => change?.kind))
  // 新建任务优先:同一次里既有新建又有别的,先办新建的那条
  if (kinds.has('task-created')) return '看板新增了一条待办,先处理它,或明确说明为什么延后;'
  if (kinds.has('decision')) {
    const decisions = list.filter((change) => change?.kind === 'decision')
    const delegated = decisions.filter((change) => isModelDecidesAnswer(change)).length
    if (delegated > 0 && delegated === decisions.length) {
      return (delegated === 1 ? '这一项' : '这几项')
        + '由你决定,你自己拍板:直接给结论并按它推进,不要再把这个问题交回用户;'
    }
    if (delegated > 0) return '有 ' + delegated + ' 项已交给你定,你自己拍板;其余按用户刚定的结论推进,不要再问一遍;'
    return '按用户刚定的结论推进,不要再问一遍;'
  }
  return '接着用户当前请求继续;'
}

/**
 * 「由模型决定」固定项的哨兵值(第二十七轮,2026-12-13)。
 *
 * 页面(dsh-client-ui-taskboard-page)在未定决策项的选项行末尾追加固定项「由模型决定」,
 * 用户点它作答时 `optionValue` 发的就是这串。它**机器可读**,页面改文案也不失效 ⇒ 收尾分叉优先认它。
 * 宿主只在这一次 notice 的 change 里用它(见 plugin.js 的 op:'answer-decision'),不落库。
 */
export const MODEL_DECIDES_VALUE = '__model_decides__'

/**
 * 「交给模型定」在结论文本里的兜底标记(第二十七轮)。
 *
 * 哨兵缺失时(旧页面 / 用户手输结论)才用:页面填的整句以「由模型决定」开头,正文里有「让模型定这一项」。
 * 只认这两段、不整句照抄 —— 页面措辞改了(例如换掉「由模型自行拍板」)仍能命中。
 */
const MODEL_DECIDES_TEXT_START = '由模型决定'
const MODEL_DECIDES_TEXT_INNER = '让模型定这一项'

/**
 * 这条已定决策项是不是「用户把决定权交给模型」那一路(第二十七轮)。
 *
 * 顺序是**先哨兵、后文本**:哨兵稳定(页面改文案不失效),文本只作兜底(旧页面 / 手输结论)。
 *
 * @param {object} change 一条 notice 里的用户改动(conclusion 必有;optionValue 可选)。
 * @returns {boolean} true = 这一项由模型自己拍板。
 */
export function isModelDecidesAnswer(change) {
  if (change === null || typeof change !== 'object') return false
  const optionValue = typeof change.optionValue === 'string' ? change.optionValue.trim() : ''
  if (optionValue === MODEL_DECIDES_VALUE) return true
  const conclusion = typeof change.conclusion === 'string' ? change.conclusion.trim() : ''
  if (conclusion.length === 0) return false
  return conclusion.startsWith(MODEL_DECIDES_TEXT_START) || conclusion.includes(MODEL_DECIDES_TEXT_INNER)
}

/**
 * 回执 / 提醒里的额度口径一句话(第二十九轮):总条数仍如实报存储总量,额度另报未完成任务占比。
 * 为什么单列:57 完成 + 3 未完成时「共 60 个」仍是真的,但只计未完成才解释得清为什么还能新建。
 * @param {{doing: number, suspended: number}} counts summarize() 的分档计数。
 * @returns {string} 形如「未完成任务 3/60(只计进行中 / 挂起;已完成 / 已归档不占额度)」。
 */
function taskQuotaText(counts) {
  return '未完成任务 ' + (counts.doing + counts.suspended) + '/' + MAX_TASKS
    + '(只计进行中 / 挂起;已完成 / 已归档不占额度)'
}

/**
 * 诊断用:板的一行摘要(工具回执 / HTTP 响应用)。
 * @param {{tasks: Array<object>}} board 任意板。
 * @returns {string} 形如「任务看板:共 3 个(进行中 1 / 挂起 1 / 完成 1),子任务 5,未决 2 项;未完成任务 2/60(只计进行中 / 挂起;已完成 / 已归档不占额度)」。
 */
export function describeBoard(board) {
  const counts = summarize(board)
  const overflowed = overflowText(board)
  const suffix = overflowed.length > 0 ? ';' + overflowed : ''
  if (counts.total === 0) return '任务看板:空' + suffix
  return '任务看板:共 ' + counts.total + ' 个(进行中 ' + counts.doing + ' / 挂起 ' + counts.suspended
    + ' / 完成 ' + counts.done + '),子任务 ' + counts.subtasks + ',未决 ' + counts.openDecisions + ' 项;'
    + taskQuotaText(counts) + suffix
}
