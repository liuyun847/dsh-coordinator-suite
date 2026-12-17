// 浏览器端插件主体:会话视图顶部的「信箱」页(插槽 conversation.view,id 'mailbox',order 3)。
//
// 形态**像邮件**:一棵树上挂着一串串会话(thread),每串有主题 / 状态 / 消息列表 / 时间;
// 定位**像询问型任务板**:用户在信箱里发问题/讨论,主会话用 mailbox_reply 往指定串里回。
//
// 位置证据(源码):dsh-cordis-client-runner/lib/client.js:4580 的插槽目录条目
//   key: "conversation.view" / kind: "list" / scope: "session"
//   summary: "Registered Conversation target Views, rendered one at a time."
//   registerOptions.order: "Position among the entries, ascending (default 0)."
// 同插槽的其它条目:chat 0 / taskboard 5 / trajectory 10 / stats 40 ⇒ 3 = 页签从左到右第三个。
//
// 契约(照 DSH 客户端插件格式):
//   · window.__ModuleLoader__.load({ id, factory }),id 必须等于包名;
//   · factory 里 require('react')(React 由浏览器模块表提供,不重复安装);
//   · 导出 apply(ctx) 与 inject(服务名列表)。
// 纪律:不 import 任何宿主/客户端包,只用模块表给的 react;样式只用 --dsh-* / --dsw-* 主题令牌(带兜底值)。
//
// 数据从哪来:
//   · 读:插槽注入的 props.useProjection('mailbox') —— 宿主投影帧一到就重渲染,不用轮询、不用刷新;
//   · 写:POST /api/mailbox/write(带 x-mailbox-client 头,宿主只认页面请求);
//   · 图:POST/GET /api/mailbox/attachment(原始字节进宿主 attachments 内容寻址库,记录里只存引用)。
//
// 复用说明:排序 / 搜索 / 未回复判定与宿主 lib/mailbox.js 是**同一套口径**,但客户端拿不到那个模块
// (宿主半身不进浏览器),所以这里各写一份纯函数;两边的测试用同一批用例钉住(见 test/client.test.mjs)。
// 页面侧的结构、灯箱、粘贴图片、写通道包装、草稿记忆一律照 dsh-client-ui-taskboard-page/lib/client.js
// 的做法抄(函数级对照表见 README)。
//
// 2026-12-09(用户两批改动):
//   ① **隐藏外壳底部输入框**:本页挂载时把会话外壳的 composer seat 藏起来(COMPOSER_HIDE_CSS),
//      只 display:none、不卸载 ⇒ 外壳输入框里的草稿还在;切走本页根一卸载,输入框自动回来。
//      官方没有按页签隐藏的注册项,详见那段注释。
//   ② **布局改版**(用户:「右上角那些挪到左边,左边作为目录栏,右边全留给正文;输入框和发送放底部一行,
//      新增展开按钮,可以向上展开输入框到整个右半边」):
//      · 左栏 = 目录栏:标题 + 计数 → 搜索框 → 三档筛选 → 写新串(表单) → 串列表;
//      · 右栏 = 只剩正文:串标题 + 标为已结 / 消息列表 / 底部一行 [输入框][展开][发送];
//      · 「展开」把输入框向上长满右半边(消息列表压到 38% 以内),再点收回;文字与已贴的图都在 state 里;
//      · 换串自动收起展开态;窄屏仍是单栏 + 「‹ 返回」。
//   ③ **图片草稿**:新串表单与回复框的图片都进模块级内存缓存(draftImageCache),切页签不丢;
//      回复图片按「会话 + 串」分桶,顺手修掉「换串后上一串贴的图还挂着」。
//
// 2026-12-10(用户两处布局):
//   ① **写新串表单搬进右栏**(用户:「写新串的输入页放右边」):左栏只留标题+计数 / 搜索 / 三档筛选 /
//      「写新串」按钮 / 串列表(表单不再长在 340px 的目录栏里),表单整块渲染在**右栏**、替换掉
//      「从左边选一条串…」那块空状态;正文框最小 8 行、随窗口拉长。
//      收尾的边:提交成功 / 收起 / 丢弃草稿之后右栏回到新串详情或空状态;左栏点串时自动收掉表单(草稿不丢);
//      窄屏单栏模式下表单单独占一屏,顶部带「‹ 返回」。
//   ② **回复框的「展开」改成铺满右栏**(用户:「展开现在是半屏,改成全屏」;后续口径:只占满右栏):
//      点展开后消息区压到 0 高、composer 用 flex:1 吃掉右栏标题行以下全部高度,输入框再 flex:1 撑满,
//      发送/收起固定在底部一行;Esc 收起;**左栏一点不动**(它跟右栏是 body 里并排的两个 flex 子项)。
//      文字与已贴的图都在同一个 state 里,展开/收起一个字节不动。
//
// 2026-12-13(用户:「左边的目录分成一天内,七天内,更久之前,三组,后两组默认折叠」):
//   · 左栏串列表从平铺改成**三组**:一天内 / 七天内 / 更久之前;每组一个可点的标题(组名 + 条数),
//     后两组默认折叠,「一天内」默认展开;空组不渲染。
//   · 分组看**最后一条消息的时间**(没有消息时间退回创建时间)—— 与列表「按活跃度从新到旧」同一根轴,
//     不会出现「排在第一却落进更久之前」。
//   · 折叠状态按会话记在 localStorage(键 dsh.mailbox.groups:<sid>);搜索时三组强制展开,清空搜索后
//     回到用户记住的状态(搜索期间的折叠操作不写记忆,避免把临时展开记成默认)。
//   · 三档筛选先过滤再分组,两者叠加;窄屏单栏与宽屏用同一套默认值与同一份记忆。
//
// 2026-12-14(用户:「改信箱插件,把未读的单独一组置顶,不参与时间排序」):
//   · 左栏最上面固定一个「未读」组:有未读的串(含手动「标为未读」的强制未读)全进这一组,
//     **不再出现在三个时间组里**。分流只有 groupThreadEntries 一处判定:一条串只进一个桶,不重不漏。
//   · 组内仍按最后一条消息从新到旧(分组只分流、不重排);默认展开,折叠状态与三个时间组共用
//     同一个 localStorage 键(多了个 unread 分支);没有未读时整组不渲染。
//   · 读完(点开 = 记已读)未读清零,下一次渲染它自然回到该在的时间组;搜索时与其它组一样强制展开。
//
// 2026-12-13(用户:「改信箱插件,加上未读消息提醒和.md渲染」):
//   · **未读提醒**:串行上加未读数徽标、组标题上带未读总数、三档筛选旁边一条「N 条未读」;
//     已读位置按会话记在 localStorage(键 dsh.mailbox.read:<sid>),不写宿主记录。
//     语义:未读 = 这条串里 model 写的、排在「最后已读消息」之后的消息条数;用户自己发的不算。
//     宿主没有串级已读能力(详见 readMarkKeyOf 上方那段),没得复用;会话级那套读不进串里。
//   · **Markdown 正文**:消息卡里的正文按 Markdown 渲染(标题 / 列表 / 粗斜体 / 行内代码 /
//     代码块 / 引用 / 链接 / 表格)。宿主没给客户端包暴露现成的 Markdown 组件,这里自带一个
//     **零依赖、只产出 React 元素**的小渲染器:从不拼 HTML 字符串、从不碰 innerHTML,
//     正文一律当文本节点交给 React 转义 —— `<script>` / `<img onerror=…>` 只会显示成字面量。
//
// 2026-12-15(用户:「给信箱加记忆 —— 切到别的页再切回来,显示上次打开的东西」):
//   · 宿主 ui-conversation 的 DefaultConversationViews 只 renderSlot 当前 conversation.view,
//     切页签 = 本组件卸载,useState 里的选中串 / 筛选 / 搜索 / 滚动位置全丢。新增 localStorage 视图记忆
//     (键 dsh.mailbox.view:<sid>,按会话隔离):选中串、筛选(未结 / 全部 / 已结)、搜索词、消息区与左栏
//     目录的滚动位置;切回来按记忆恢复。模块折叠状态沿用已有的 dsh.mailbox.groups:<sid>,未读表沿用
//     dsh.mailbox.read:<sid>,都不复制。
//   · 恢复选中 ≠ 重新点开:只建立已读基线,不写已读表(切走前手动标的未读不会被冲掉);用户再点那条串
//     才照常记已读并重新定位。记忆里的串不在投影里 → 右栏回默认提示,列表照常能点。
window.__ModuleLoader__.load({
  id: 'dsh-client-ui-mailbox-page',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    var react = require('react')
    var h = react.createElement

    /** 插槽与行坐标:order 升序 = 页签从左到右,3 落在 chat(0) 之后、taskboard(5) 之前。 */
    var SLOT = 'conversation.view'
    var SLOT_ID = 'mailbox'
    var SLOT_ORDER = 3
    var SLOT_LABEL = '信箱'

    /** 投影 key(宿主 lib/projection.js 的 PROJECTION_KEY,写错就永远收不到帧)。 */
    var PROJECTION_KEY = 'mailbox'

    /** 页面写通道与标记头(与宿主 lib/plugin.js 的 ROUTE_PATH / PAGE_CLIENT_HEADER 逐字对应)。 */
    var ROUTE = '/api/mailbox/write'
    var UPLOAD_ROUTE = '/api/mailbox/attachment'
    var PAGE_HEADER = 'x-mailbox-client'
    var PAGE_MARKER = 'page'

    /** 一页最多显示几条串(与宿主默认 limit 同口径);超出的用搜索/筛选收窄。 */
    var LIST_LIMIT = 40

    /** 贴图:张数与单张字节上限(与宿主 lib/mailbox.js 的 MAX_IMAGES / MAX_IMAGE_BYTES 一致)。 */
    var MAX_IMAGES = 6
    var MAX_IMAGE_BYTES = 8 * 1024 * 1024
    var IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

    /** 窄屏阈值:窄于这个宽度就退化成单栏(列表 ↔ 详情二选一)。 */
    var NARROW_BREAKPOINT = 900

    /** 搜索框防抖(毫秒):边打边搜,但不要每个键都重算一遍全部消息。 */
    var SEARCH_DEBOUNCE_MS = 220

    // ── 2026-12-17:引用文本(在消息正文里划选一段 → 浮出「引用文本」→ 以 Markdown 引用块追加到回复框) ──
    // 交互与格式对齐主会话里 @michengai/dsh-btw / 官方 message-quotes 的「引用文本」:
    //   · 只接管当前串的消息正文选区;按钮是 fixed 定位的单个胶囊按钮,不抢选区、不碰原消息的点击;
    //   · 引用块就是标准 Markdown blockquote:规范化换行、去掉首尾空白后,**每一行**都加 `> ` 前缀
    //     (btw lib/client.js 的 formatAsBlockquote 与本插件官方兜底都是这么写的);btw 不写作者 / 时间,这里也不写;
    //   · 已有草稿保留,引用块与草稿之间隔一个空行、块尾也留一个空行,光标落到末行后面可以直接接着打字;
    //     btw 在没有宿主 insertQuote 通道时的 setDraft 分支就是这个拼法(trimEnd + 两个换行 + 引用块 + 两个换行)。
    // 尺寸是固定的(80×30):定位要按按钮宽高决定「放选区上方还是下方」并夹在视口里,固定尺寸最稳,窄屏也不会跑出屏。
    var QUOTE_BUTTON_LABEL = '引用文本'
    var QUOTE_MENU_WIDTH = 80
    var QUOTE_MENU_HEIGHT = 30
    var QUOTE_MENU_GAP = 8
    var QUOTE_MENU_MARGIN = 8

    /** 新串草稿与回复草稿的 localStorage 前缀(按会话 + 串隔离,切会话不会串味)。 */
    var DRAFT_KEY_PREFIX = 'dsh.mailbox.draft:'
    var REPLY_KEY_PREFIX = 'dsh.mailbox.reply:'
    /** 2026-12-13:左栏各组(未读 + 三个时间组)的折叠记忆,按会话隔离。 */
    var GROUP_KEY_PREFIX = 'dsh.mailbox.groups:'
    /** 2026-12-13:已读位置表(按会话隔离;串 id → 最后已读消息的 {id, at})。 */
    var READ_KEY_PREFIX = 'dsh.mailbox.read:'
    /**
     * 2026-12-15:上次留在信箱页的视图(选中的串 / 三档筛选 / 搜索词 / 滚动位置),按会话隔离。
     * 存在 localStorage,切页签卸载后仍能读回来;坏数据一律退回默认值。
     */
    var VIEW_KEY_PREFIX = 'dsh.mailbox.view:'

    /**
     * 2026-12-14:打开一条串时的初始视口(用户:「点开未读的时候,初始视口在回复开始的地方」)。
     * 有未读 → 第一条未读的**顶部**对齐视口顶部,再留 SCROLL_TOP_MARGIN 的呼吸位(别贴死在边框上);
     * 没有未读 → 滚到底部(邮件客户端的老直觉,行为不变)。
     */
    var SCROLL_TOP_MARGIN = 12

    /**
     * 消息区「还贴着底部」的容差(px)。
     * 只在这个范围内才跟着新内容滚:刚被定位到未读开头的人不该被拽回底部。
     */
    var BOTTOM_SLACK_PX = 48

    /**
     * 打开串之后允许「布局变了再校一次」的窗口(毫秒)。
     * 图片 / 代码块这类后加载内容会撑开高度,在这段时间里补位;过时就收手,免得打断用户滚动。
     */
    var SCROLL_SETTLE_MS = 1500

    /** 三档筛选(与宿主 LIST_SCOPES 同口径)。 */
    var SCOPES = [
      { key: 'open', label: '未结' },
      { key: 'all', label: '全部' },
      { key: 'closed', label: '已结' },
    ]

    /**
     * 2026-12-13:左栏串列表的三个**时间组**(按最后一条消息的时间);2026-12-14 起这三个组上面
     * 还固定一个「未读」组(见下面的 UNREAD_GROUP / LIST_GROUPS)。
     *
     * 边界按**时长**算,不按日历天(不踩时区 / 夏令时):
     *   age < 24h → day;24h ≤ age < 7d → week;age ≥ 7d(或没有时间)→ old。
     * 恰好 24 小时落进「七天内」(标签写的是「1 到 7 天」,24h 是它的起点)。
     * collapsedByDefault 是**没有本地记忆**时的默认值:后两组折叠。
     */
    var DAY_MS = 24 * 60 * 60 * 1000
    var WEEK_MS = 7 * DAY_MS
    var THREAD_GROUPS = [
      { key: 'day', label: '一天内', maxAgeMs: DAY_MS, collapsedByDefault: false },
      { key: 'week', label: '七天内', maxAgeMs: WEEK_MS, collapsedByDefault: true },
      { key: 'old', label: '更久之前', maxAgeMs: Infinity, collapsedByDefault: true },
    ]

    /**
     * 2026-12-14:置顶的「未读」组(用户:「把未读的单独一组置顶,不参与时间排序」)。
     *
     * 它不按时间分段,而是按「这条串有没有未读」抢在最前面;组内顺序与其它组同源
     * (filterThreads 已按最后一条消息从新到旧排好,分组只分流不重排)。默认展开。
     */
    var UNREAD_GROUP = { key: 'unread', label: '未读', collapsedByDefault: false }

    /**
     * 渲染顺序 = 未读组在前,三个时间组在后。
     * 折叠记忆 / 组标题遍历 / toggleGroup 都走这张表,以后加组只改这里一处。
     */
    var LIST_GROUPS = [UNREAD_GROUP].concat(THREAD_GROUPS)

    // ── 纯函数:与宿主 lib/mailbox.js 同一套口径 ──────────────────────────

    /**
     * 按"字符"截断(不切半个代理对)。只用于摘要,不用来改用户内容。
     * @param {unknown} value 任意值(非字符串按空串)。
     * @param {number} maxChars 字符上限。
     * @returns {string} 截断后的文本。
     */
    function clipChars(value, maxChars) {
      var text = typeof value === 'string' ? value : ''
      var limit = typeof maxChars === 'number' && maxChars > 0 ? Math.floor(maxChars) : 0
      if (limit === 0) return ''
      var chars = Array.from(text)
      if (chars.length <= limit) return text
      return chars.slice(0, limit).join('') + '…'
    }

    /**
     * 文本第一行非空内容(摘要用)。
     * @param {unknown} value 任意文本。
     * @param {number} [maxChars] 长度上限(缺省 80)。
     * @returns {string} 摘要;空文本给空串。
     */
    function firstLineOf(value, maxChars) {
      var text = typeof value === 'string' ? value : ''
      var lines = text.split(/\r?\n/u)
      for (var index = 0; index < lines.length; index += 1) {
        var trimmed = lines[index].trim()
        if (trimmed.length > 0) return clipChars(trimmed, maxChars === undefined ? 80 : maxChars)
      }
      return ''
    }

    /**
     * 时间戳 → 本地时间字符串。
     * @param {unknown} at 毫秒时间戳。
     * @returns {string} 形如 2026-12-09 14:33;非法值给空串。
     */
    function formatTime(at) {
      if (!Number.isSafeInteger(at) || at <= 0) return ''
      var date = new Date(at)
      if (Number.isNaN(date.getTime())) return ''
      var pad = function (value) { return value < 10 ? '0' + String(value) : String(value) }
      return String(date.getFullYear()) + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
        + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
    }

    /**
     * 一条串的最后一条消息。
     * @param {object} thread 串。
     * @returns {object|undefined} 消息;空串给 undefined。
     */
    function lastMessageOf(thread) {
      var messages = thread !== null && thread !== undefined && Array.isArray(thread.messages) ? thread.messages : []
      return messages.length === 0 ? undefined : messages[messages.length - 1]
    }

    // ── 2026-12-14:短标题(与宿主 lib/mailbox.js 的 displayTitleOf 同一口径) ──────

    /**
     * 一条串**显示用**的标题:有生成/兜底标题就用它,否则退回用户填的主题。
     *
     * 宿主在"用户没填主题的新串"上会异步生成一句短标题(thread.title),
     * 用户手填的 subject 是最高优先级 —— 那种串根本没有 title 键,这里自然退回 subject。
     * 列表行 / 详情标题 / 搜索命中都用这一处,免得四处各写一遍 `title || subject`。
     * @param {object} thread 串(可脏:非对象按空串)。
     * @returns {string} 显示标题;两样都没有时给占位文案。
     */
    function displayTitleOf(thread) {
      var title = thread !== null && thread !== undefined && typeof thread.title === 'string' ? thread.title.trim() : ''
      if (title.length > 0) return title
      var subject = thread !== null && thread !== undefined && typeof thread.subject === 'string' ? thread.subject.trim() : ''
      return subject.length > 0 ? subject : '(无主题)'
    }

    /**
     * 2026-12-17:这条串是不是主会话用 mailbox_create_thread 归档进来的。
     * 来源写在 thread.metadata.source(宿主按白名单规范化过);只认这一个值,老串没有 metadata 一律 false。
     * @param {object} thread 串。
     * @returns {boolean} true = 主会话归档。
     */
    function isMainArchivedThread(thread) {
      return thread !== null && thread !== undefined && typeof thread === 'object'
        && thread.metadata !== null && thread.metadata !== undefined && typeof thread.metadata === 'object'
        && thread.metadata.source === 'main-session-archive'
    }

    /**
     * 生成标题的附加状态(页面只读它决定要不要挂角标 / 提示)。
     *
     * 为什么不在渲染里直接读 thread.titleSource:三种"没有正常标题"的情形(生成中 / 生成失败 /
     * 用户手填主题)在界面上要长得不一样,集中判一次比在 JSX 里到处写三目清楚。
     * @param {object} thread 串。
     * @returns {'none'|'pending'|'fallback'} none = 没有生成标题(手填主题 / 老串 / 已生成),其余两种要提示。
     */
    function titleStateOf(thread) {
      if (thread === null || thread === undefined) return 'none'
      if (thread.titleSource === 'pending') return 'pending'
      if (thread.titleSource === 'fallback') return 'fallback'
      return 'none'
    }


    /**
     * 这条串是不是**在等模型回复**(派生态,不落库)。
     *
     * 判据与宿主完全一致:串还开着(open)**且**最后一条消息是用户写的。
     * 用户刚发完 → true;模型 mailbox_reply 回一条 → false;用户再追加 → 又 true。
     * @param {object} thread 串。
     * @returns {boolean} true = 未回复。
     */
    function isUnreplied(thread) {
      if (thread === null || thread === undefined || typeof thread !== 'object') return false
      if (thread.status !== 'open') return false
      var last = lastMessageOf(thread)
      return last !== undefined && last.role === 'user'
    }

    /**
     * 串的显示顺序:**最后消息时间从新到旧**(有新消息的串浮顶)。
     *
     * 与宿主 orderThreads 同一算法:updatedAt 降序,并列时用**数组下标倒序**兜底
     * (记录里的 threads 只追加,下标大 = 更晚,旧数据缺时间戳也排得出来)。
     * 只排序、不改入参。
     * @param {Array<object>} threads 候选串。
     * @returns {Array<object>} 新的在前的新数组。
     */
    function orderThreads(threads) {
      var list = Array.isArray(threads) ? threads : []
      var indexed = list.map(function (thread, index) { return { thread: thread, index: index } })
      indexed.sort(function (left, right) {
        var at = left.thread !== null && left.thread !== undefined && Number.isSafeInteger(left.thread.updatedAt)
          ? left.thread.updatedAt
          : 0
        var bt = right.thread !== null && right.thread !== undefined && Number.isSafeInteger(right.thread.updatedAt)
          ? right.thread.updatedAt
          : 0
        if (at !== bt) return bt - at
        return right.index - left.index
      })
      return indexed.map(function (entry) { return entry.thread })
    }

    /**
     * 搜索词拆成词元(空格分词、全小写)。
     * @param {unknown} query 搜索词。
     * @returns {Array<string>} 词元(空数组 = 不过滤)。
     */
    function matchTerms(query) {
      var text = typeof query === 'string' ? query : ''
      return text.toLowerCase().split(/\s+/u).filter(function (term) { return term.length > 0 })
    }

    /**
     * 一段文本是否命中**全部**词元(大小写无关)。
     * @param {unknown} text 被搜的文本。
     * @param {Array<string>} terms 词元。
     * @returns {boolean} true = 命中。
     */
    function textMatches(text, terms) {
      var list = Array.isArray(terms) ? terms : []
      if (list.length === 0) return false
      var haystack = (typeof text === 'string' ? text : '').toLowerCase()
      for (var index = 0; index < list.length; index += 1) {
        if (haystack.indexOf(list[index]) < 0) return false
      }
      return true
    }

    /**
     * 一条串的命中位置:主题命中与否 + 命中的消息 id。
     * @param {object} thread 串。
     * @param {Array<string>} terms 词元。
     * @returns {{subject: boolean, messageIds: Array<string>}} 命中情况。
     */
    function threadHits(thread, terms) {
      var list = Array.isArray(terms) ? terms : []
      // "标题"这一路同时搜**显示标题**(生成的短标题优先)+ 主题本身 —— 与宿主 threadHits 同一口径
      var subjectText = thread === null || thread === undefined ? '' : String(thread.subject)
      var heading = displayTitleOf(thread) + '\n' + subjectText
      var subject = list.length > 0 && textMatches(heading, list)
      var messageIds = []
      var messages = thread !== null && thread !== undefined && Array.isArray(thread.messages) ? thread.messages : []
      for (var index = 0; index < messages.length; index += 1) {
        if (list.length > 0 && textMatches(messages[index].text, list)) messageIds.push(String(messages[index].id))
      }
      return { subject: subject, messageIds: messageIds }
    }

    /**
     * 一条串的一句话摘要:优先用**命中词元的那条消息**首行,否则用最后一条消息首行。
     * @param {object} thread 串。
     * @param {Array<string>} terms 词元。
     * @returns {string} 摘要。
     */
    function snippetOf(thread, terms) {
      var list = Array.isArray(terms) ? terms : []
      var messages = thread !== null && thread !== undefined && Array.isArray(thread.messages) ? thread.messages : []
      for (var index = 0; index < messages.length; index += 1) {
        if (list.length > 0 && textMatches(messages[index].text, list)) return firstLineOf(messages[index].text)
      }
      var last = lastMessageOf(thread)
      return last === undefined ? '' : firstLineOf(last.text)
    }

    /**
     * 筛 + 搜(页面与宿主 searchThreads 同一套规则,结果仍从新到旧)。
     *
     * 命中 = 主题或任一条消息里出现**全部**词元;先按状态过滤,再按词元过滤。
     * @param {Array<object>} threads 串数组(未排序也行)。
     * @param {{query?: string, scope?: string, limit?: number}} [options] 条件。
     * @returns {{entries: Array<object>, matched: number, hidden: number, terms: Array<string>}} 结果。
     */
    function filterThreads(threads, options) {
      var source = options === null || options === undefined ? {} : options
      var scope = source.scope === 'all' || source.scope === 'closed' ? source.scope : 'open'
      var terms = matchTerms(source.query)
      var limit = Number.isSafeInteger(source.limit) && source.limit > 0 ? source.limit : LIST_LIMIT
      var ordered = orderThreads(threads).filter(function (thread) {
        if (thread === null || thread === undefined) return false
        return scope === 'all' ? true : thread.status === scope
      })
      var entries = []
      var matched = 0
      for (var index = 0; index < ordered.length; index += 1) {
        var thread = ordered[index]
        var hits = threadHits(thread, terms)
        if (terms.length > 0 && hits.subject !== true && hits.messageIds.length === 0) continue
        matched += 1
        if (entries.length >= limit) continue
        entries.push({ thread: thread, hits: hits, snippet: snippetOf(thread, terms) })
      }
      return { entries: entries, matched: matched, hidden: Math.max(0, matched - entries.length), terms: terms }
    }

    // ── 2026-12-13:分组(纯函数,组件只负责折叠状态;2026-12-14 起多了置顶的「未读」组) ────────

    /**
     * 一条串的「活动时间」= 分组用的那一根轴。
     *
     * **最后一条消息的 at 优先,没有就退回 createdAt**。
     * 为什么不按 createdAt:左栏本来就是按活跃度从新到旧排(orderThreads 用 updatedAt),
     * 一个两周前建、今天刚聊的串会排在最前面;按创建时间分组它会掉进「更久之前」,
     * 排序与分组打架。消息时间才和排序同一根轴。
     * @param {object} thread 串。
     * @returns {number} 毫秒时间戳;消息与创建时间都没有就给 0(交给分组函数算「更久之前」)。
     */
    function threadActivityAt(thread) {
      var last = lastMessageOf(thread)
      if (last !== undefined && last !== null && Number.isSafeInteger(last.at) && last.at > 0) return last.at
      if (thread !== null && thread !== undefined && Number.isSafeInteger(thread.createdAt) && thread.createdAt > 0) {
        return thread.createdAt
      }
      return 0
    }

    /**
     * 一条串落在哪一组。
     * @param {object} thread 串。
     * @param {number} [now] 当前时间(毫秒);缺省用 Date.now()(单测传固定值才可复现)。
     * @returns {'day'|'week'|'old'} 组键。
     */
    function groupKeyOf(thread, now) {
      var current = Number.isSafeInteger(now) && now > 0 ? now : Date.now()
      var at = threadActivityAt(thread)
      // 没有时间的串(脏数据 / 刚建还没写消息):算最旧,别假装它是新的
      if (!Number.isSafeInteger(at) || at <= 0) return 'old'
      var age = current - at
      // age 为负(时钟偏移 / 未来时间)按「一天内」处理,不能因为时差把刚发生的串藏进折叠组
      if (age < DAY_MS) return 'day'
      if (age < WEEK_MS) return 'week'
      return 'old'
    }

    /**
     * 把 **已经筛过、排过序** 的条目分流成「未读组 + 三个时间组」(空组不产出)。
     *
     * 入参是 filterThreads 的 entries,所以「筛选 / 搜索」在前、「分组」在后,两者天然叠加;
     * 每组内部保持入参顺序(仍是最后消息从新到旧),组顺序固定为 未读 → 一天内 → 七天内 → 更久之前。
     *
     * 2026-12-14:**一条串只落一个桶** —— 有未读(含手动「标为未读」的强制未读,判定同
     * threadUnreadCount)的进 unread,其余才按时间进 day / week / old。所以未读串不会再出现在
     * 时间组里,时间组也不需要二次去重;读完(已读坐标追到最新)后计数变 0,下一次渲染它自然
     * 回到该在的时间组 —— 不丢、不重,靠的都是这一处判定。
     * @param {Array<{thread: object}>} entries filterThreads 的条目。
     * @param {{now?: number, unreadByThread?: Object<string, number>}} [options]
     *   now = 判定用的当前时间(毫秒);unreadByThread = 串 id → 未读条数(缺省 / 坏数据 = 全都当已读)。
     * @returns {Array<{key: string, label: string, count: number, collapsedByDefault: boolean, entries: Array<object>}>}
     *   非空组,未读组在最前。
     */
    function groupThreadEntries(entries, options) {
      var source = options === null || options === undefined ? {} : options
      var now = Number.isSafeInteger(source.now) && source.now > 0 ? source.now : Date.now()
      var unreadTable = source.unreadByThread !== null && source.unreadByThread !== undefined
        && typeof source.unreadByThread === 'object' ? source.unreadByThread : {}
      var list = Array.isArray(entries) ? entries : []
      var buckets = { unread: [], day: [], week: [], old: [] }
      for (var index = 0; index < list.length; index += 1) {
        var entry = list[index]
        if (entry === null || entry === undefined || entry.thread === null || entry.thread === undefined) continue
        var unreadCount = unreadTable[String(entry.thread.id)]
        if (Number.isSafeInteger(unreadCount) && unreadCount > 0) buckets.unread.push(entry)
        else buckets[groupKeyOf(entry.thread, now)].push(entry)
      }
      var groups = []
      for (var cursor = 0; cursor < LIST_GROUPS.length; cursor += 1) {
        var definition = LIST_GROUPS[cursor]
        var bucket = buckets[definition.key]
        if (bucket.length === 0) continue
        groups.push({
          key: definition.key,
          label: definition.label,
          count: bucket.length,
          collapsedByDefault: definition.collapsedByDefault === true,
          entries: bucket,
        })
      }
      return groups
    }

    /**
     * 四组的默认折叠状态(没有本地记忆时用)。
     * @returns {{unread: boolean, day: boolean, week: boolean, old: boolean}} 组键 → 是否折叠。
     */
    function defaultGroupCollapse() {
      var out = {}
      for (var index = 0; index < LIST_GROUPS.length; index += 1) {
        out[LIST_GROUPS[index].key] = LIST_GROUPS[index].collapsedByDefault === true
      }
      return out
    }

    // ── 2026-12-13:未读消息(已读位置记在前端,不写宿主记录) ────────────────
    //
    // 已读 = 用户最后一次**打开看**这条串时,串里最后一条消息的坐标 {id, at};
    // 未读 = 这条串里 **model 写的、排在已读坐标之后**的消息条数(用户自己写的不算)。
    //
    // 为什么不用宿主那套「会话已读未读」:宿主确实有阅读状态(侧栏的已读/未读、completionUnread、
    // 快捷键 session.toggleRead),但它是**会话级**的一个位 —— 一条会话一个「读没读」,
    // 表达不了「这条会话里哪条串有新回复」。信箱的未读是**串级**的,宿主投影里也没有串级已读字段
    // (lib/mailbox.js 的 normalizeThread 只有 id/subject/status/createdAt/updatedAt/messages)。
    // 要在投影里加字段,得动宿主记录结构 + 旧记录迁移,为一个纯展示状态不值当。
    // 所以照草稿 / 折叠记忆的做法记 localStorage:换浏览器会丢(同一档待遇),
    // 但不动宿主数据、坏了只影响一个徽标。

    /**
     * 已读位置的 localStorage 键(按会话隔离)。
     * @param {string} sessionId 会话 id。
     * @returns {string} 键。
     */
    function readMarkKeyOf(sessionId) {
      return READ_KEY_PREFIX + (typeof sessionId === 'string' ? sessionId : '')
    }

    /**
     * 一条消息的坐标(已读位置与未读判定都用它)。
     * @param {object} message 消息。
     * @returns {{id: string, at: number}|undefined} 坐标;id 与时间都没有时给 undefined。
     */
    function messageMarkOf(message) {
      if (message === null || message === undefined || typeof message !== 'object') return undefined
      var id = typeof message.id === 'string' ? message.id : ''
      var at = Number.isSafeInteger(message.at) && message.at > 0 ? message.at : 0
      if (id.length === 0 && at === 0) return undefined
      return { id: id, at: at }
    }

    /**
     * 一条串的已读坐标(= 最后一条消息)。
     * @param {object} thread 串。
     * @returns {{id: string, at: number}|undefined} 坐标;空串给 undefined。
     */
    function threadMarkOf(thread) {
      return messageMarkOf(lastMessageOf(thread))
    }

    /**
     * 「标为未读」用的强制标记(锚点 = 最后一条消息;空串给空锚点)。
     *
     * 与普通已读坐标的区别只在 forced 这一位:点开串写的是普通坐标(forced 消失 = 已读),
     * 按按钮写的是强制标记(forced = true = 至少亮 1 条未读)。
     * @param {object} thread 串。
     * @returns {{id: string, at: number, forced: true}} 强制未读标记。
     */
    function forcedMarkOf(thread) {
      var mark = threadMarkOf(thread)
      if (mark === undefined) return { id: '', at: 0, forced: true }
      return { id: mark.id, at: mark.at, forced: true }
    }

    /**
     * 规整一条坐标(坏数据给 undefined)。
     * @param {unknown} raw 存下来的值。
     * @returns {{id: string, at: number}|undefined} 坐标。
     */
    function normalizeMark(raw) {
      if (raw === null || raw === undefined || typeof raw !== 'object') return undefined
      var id = typeof raw.id === 'string' ? raw.id : ''
      var at = Number.isSafeInteger(raw.at) && raw.at > 0 ? raw.at : 0
      var forced = raw.forced === true
      // 强制未读允许没有锚点(空串没有消息,「标为未读」仍要能亮)
      if (id.length === 0 && at === 0 && forced !== true) return undefined
      var out = { id: id, at: at }
      if (forced) out.forced = true
      return out
    }

    /**
     * 两个坐标是不是同一个位置(消息 id 优先,都没 id 时比时间)。
     * @param {object|undefined} left 坐标。
     * @param {object|undefined} right 坐标。
     * @returns {boolean} true = 同一个位置。
     */
    function sameMark(left, right) {
      if (left === undefined || left === null || right === undefined || right === null) return left === right
      // 强制未读与普通已读不是同一个状态:点开时要能把它清掉
      if ((left.forced === true) !== (right.forced === true)) return false
      if (left.id.length > 0 || right.id.length > 0) return left.id === right.id && left.at === right.at
      return left.at === right.at
    }

    /**
     * 读一个会话的已读位置表(坏数据当空表,不让页面崩)。
     * @param {string} sessionId 会话 id。
     * @returns {Object<string, {id: string, at: number}>} 串 id → 已读坐标。
     */
    function readReadMarks(sessionId) {
      var raw = readStore(readMarkKeyOf(sessionId))
      if (raw.length === 0) return {}
      var parsed
      try {
        parsed = JSON.parse(raw)
      } catch (error) {
        return {}
      }
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
      var out = {}
      for (var key in parsed) {
        if (Object.prototype.hasOwnProperty.call(parsed, key) !== true) continue
        var mark = normalizeMark(parsed[key])
        if (mark !== undefined) out[key] = mark
      }
      return out
    }

    /**
     * 写一个会话的已读位置表(失败静默:未读只是便利标记,存不下也不该拦着用)。
     * @param {string} sessionId 会话 id。
     * @param {Object<string, object>} marks 串 id → 已读坐标。
     * @returns {void}
     */
    function writeReadMarks(sessionId, marks) {
      var source = marks !== null && marks !== undefined && typeof marks === 'object' ? marks : {}
      var out = {}
      for (var key in source) {
        if (Object.prototype.hasOwnProperty.call(source, key) !== true) continue
        var mark = normalizeMark(source[key])
        if (mark !== undefined) out[key] = mark
      }
      try {
        var text = JSON.stringify(out)
        writeStore(readMarkKeyOf(sessionId), text === '{}' ? '' : text)
      } catch (error) {
        // 序列化失败就丢记忆,不影响页面
      }
    }

    /**
     * 未读扫描的锚点:已读坐标那条消息在数组里的下标(-1 = 没找到,退回按时间比)。
     * @param {Array<object>} messages 消息数组。
     * @param {object|undefined} mark 已读坐标。
     * @returns {number} 下标;-1 = 找不到。
     */
    function unreadAnchorIndexOf(messages, mark) {
      if (mark === undefined || mark === null || typeof mark.id !== 'string' || mark.id.length === 0) return -1
      for (var seek = messages.length - 1; seek >= 0; seek -= 1) {
        if (messages[seek] !== null && messages[seek] !== undefined && String(messages[seek].id) === mark.id) return seek
      }
      return -1
    }

    /**
     * 第 index 条消息算不算未读 —— threadUnreadCount 与 firstUnreadIndexOf **共用这一处规则**,
     * 所以「有几条未读」与「从哪条开始」永远不会打架。
     *
     * 只数 model 的消息;已读坐标之后才算未读;坐标在数组里找不到(旧记录 / 消息被裁掉)时退回按时间比。
     * @param {object} message 消息。
     * @param {number} index 下标。
     * @param {number} anchor 已读坐标的下标(-1 = 没找到)。
     * @param {object|undefined} mark 已读坐标。
     * @returns {boolean} true = 未读。
     */
    function isUnreadMessage(message, index, anchor, mark) {
      if (message === null || message === undefined || message.role !== 'model') return false
      if (mark === undefined || mark === null) return true
      if (anchor >= 0) return index > anchor
      return Number.isSafeInteger(message.at) && message.at > mark.at
    }

    /**
     * 一条串的未读条数。
     *
     * 有已读坐标时:先按消息 id 找位置,找不到再退回时间比较(旧记录 / 消息被裁掉时)。
     * **只数 model 的消息**;串已结也照数 —— 已结串后来又来了消息(用户回一句自动重开、模型再答),
     * 那就是新的未读,不能因为 status 是 closed 就吞掉。
     * @param {object} thread 串。
     * @param {{id: string, at: number}} mark 已读坐标(undefined = 没有记录)。
     * @returns {number} 未读条数(非负整数)。
     */
    function threadUnreadCount(thread, mark) {
      if (thread === null || thread === undefined || typeof thread !== 'object') return 0
      var messages = Array.isArray(thread.messages) ? thread.messages : []
      var anchor = unreadAnchorIndexOf(messages, mark)
      var count = 0
      for (var index = 0; index < messages.length; index += 1) {
        if (isUnreadMessage(messages[index], index, anchor, mark) === true) count += 1
      }
      // 2026-12-13:手动「标为未读」= 强制标记。自己刚发过消息(user 最后一条)、甚至空串,
      // 也至少显示 1 条未读;有新的 model 回复时按真实条数算。
      if (mark !== undefined && mark !== null && mark.forced === true && count < 1) return 1
      return count
    }

    /**
     * 一条串里 **第一条未读消息** 的下标。
     *
     * 与 threadUnreadCount 同源(都走 isUnreadMessage):徽标写「3 条未读」时,定位一定停在这 3 条里
     * **最早那条**的开头。没有真正的未读消息时给 -1(强制未读的兜底见 openAnchorOf)。
     * @param {object} thread 串。
     * @param {{id: string, at: number, forced?: boolean}} mark 已读坐标(undefined = 没有记录)。
     * @returns {number} 下标;-1 = 没有未读消息。
     */
    function firstUnreadIndexOf(thread, mark) {
      if (thread === null || thread === undefined || typeof thread !== 'object') return -1
      var messages = Array.isArray(thread.messages) ? thread.messages : []
      var anchor = unreadAnchorIndexOf(messages, mark)
      for (var index = 0; index < messages.length; index += 1) {
        if (isUnreadMessage(messages[index], index, anchor, mark) === true) return index
      }
      return -1
    }

    /**
     * 一条串里**最后一条模型消息**的下标(没有模型消息给 -1)。
     *
     * 「标为未读」的兜底定位要用它:用户按下这个按钮的意思是「这条回复我还没读进去,让我再看一遍」,
     * 那就该从**这条回复的开头**看起,而不是他刚刚看完的末尾。
     * @param {object} thread 串。
     * @returns {number} 下标;-1 = 这条串里没有模型消息。
     */
    function lastModelMessageIndexOf(thread) {
      if (thread === null || thread === undefined || typeof thread !== 'object') return -1
      var messages = Array.isArray(thread.messages) ? thread.messages : []
      for (var index = messages.length - 1; index >= 0; index -= 1) {
        if (messages[index] !== null && messages[index] !== undefined && messages[index].role === 'model') return index
      }
      return -1
    }

    /**
     * 打开一条串时,视口该停在哪条消息的开头(三条路径,优先级从上到下)。
     *
     * ① 有**真正的未读** → 第一条未读(多条未读取最早那条);
     * ② 没有真未读、但被手动**标为未读**(forced) → **最后一条模型回复**的开头 ——
     *    按这个按钮的意图就是「我要再看一遍这条回复」,把他按到底部等于反着做(2026-12-14 用户实测反馈);
     * ③ 两者都没有 → -1,调用方滚到底部(邮件客户端的老直觉)。
     * @param {object} thread 串。
     * @param {{id: string, at: number, forced?: boolean}} mark 已读坐标(undefined = 没有记录)。
     * @returns {{index: number, mode: 'unread'|'forced'|'bottom'}} 定位下标(-1 = 没有)与判据。
     */
    function openAnchorOf(thread, mark) {
      var unread = firstUnreadIndexOf(thread, mark)
      if (unread >= 0) return { index: unread, mode: 'unread' }
      if (mark !== null && mark !== undefined && mark.forced === true) {
        var lastReply = lastModelMessageIndexOf(thread)
        if (lastReply >= 0) return { index: lastReply, mode: 'forced' }
      }
      return { index: -1, mode: 'bottom' }
    }

    // ── 2026-12-14:打开串时的初始视口(纯函数,单测直接喂几何) ────────────────

    /**
     * 打开一条串时,消息区应该滚到哪个位置。
     *
     * 规则(用户口径):有未读 → 把**第一条未读的顶部**对齐到视口顶部,留 margin 的呼吸位;
     * 没有未读 → 滚到底部(邮件客户端的默认直觉,行为不变)。
     * 目标一律夹进 [0, scrollHeight - clientHeight]:窗口很矮、未读那条贴在末尾、内容比视口还短时
     * 都不会滚出内容区(滚出去只会露出一块空白)。
     * @param {{anchorTop?: number, scrollHeight?: number, clientHeight?: number, margin?: number}} input
     *   anchorTop = 第一条未读相对内容顶部的偏移(px);-1 / 缺省 / 非数字 = 没有未读。
     * @returns {{top: number, mode: 'unread'|'bottom'}} 目标 scrollTop 与定位方式。
     */
    function scrollTargetOf(input) {
      var source = input === null || input === undefined ? {} : input
      var height = Number(source.scrollHeight)
      var viewport = Number(source.clientHeight)
      var anchorTop = Number(source.anchorTop)
      var margin = Number(source.margin)
      var max = Math.max(0, (isFinite(height) ? height : 0) - (isFinite(viewport) ? viewport : 0))
      if (!isFinite(anchorTop) || anchorTop < 0) return { top: max, mode: 'bottom' }
      var want = anchorTop - (isFinite(margin) && margin > 0 ? margin : 0)
      if (want < 0) want = 0
      if (want > max) want = max
      return { top: want, mode: 'unread' }
    }

    /**
     * 视口是不是还贴着底部(容差 slack px)。
     *
     * 只有贴底时才跟着新内容滚:刚被定位到「第一条未读开头」的人不该被拽回底部。
     * @param {{scrollTop?: number, scrollHeight?: number, clientHeight?: number, slack?: number}} input 几何。
     * @returns {boolean} true = 贴底。
     */
    function nearBottomOf(input) {
      var source = input === null || input === undefined ? {} : input
      var height = Number(source.scrollHeight)
      var viewport = Number(source.clientHeight)
      var top = Number(source.scrollTop)
      var slack = Number(source.slack)
      var gap = (isFinite(height) ? height : 0) - (isFinite(top) ? top : 0) - (isFinite(viewport) ? viewport : 0)
      return gap <= (isFinite(slack) && slack >= 0 ? slack : BOTTOM_SLACK_PX)
    }

    /**
     * 整块信箱的未读表与总数。
     * @param {Array<object>} threads 串数组。
     * @param {Object<string, object>} marks 已读位置表。
     * @returns {{byThread: Object<string, number>, total: number}} 串 id → 条数,以及总数。
     */
    function unreadOfThreads(threads, marks) {
      var list = Array.isArray(threads) ? threads : []
      var table = marks !== null && marks !== undefined && typeof marks === 'object' ? marks : {}
      var byThread = {}
      var total = 0
      for (var index = 0; index < list.length; index += 1) {
        var thread = list[index]
        if (thread === null || thread === undefined) continue
        var count = threadUnreadCount(thread, normalizeMark(table[String(thread.id)]))
        byThread[String(thread.id)] = count
        total += count
      }
      return { byThread: byThread, total: total }
    }

    /**
     * 一个组的未读总数(传 groupThreadEntries 的条目)。
     * @param {object} group 组。
     * @param {Object<string, number>} byThread 串 id → 未读条数。
     * @returns {number} 组内未读总数。
     */
    function groupUnreadOf(group, byThread) {
      var entries = group !== null && group !== undefined && Array.isArray(group.entries) ? group.entries : []
      var table = byThread !== null && byThread !== undefined && typeof byThread === 'object' ? byThread : {}
      var total = 0
      for (var index = 0; index < entries.length; index += 1) {
        var entry = entries[index]
        if (entry === null || entry === undefined || entry.thread === null || entry.thread === undefined) continue
        var count = table[String(entry.thread.id)]
        if (Number.isSafeInteger(count) && count > 0) total += count
      }
      return total
    }

    /**
     * 给「第一次见到的串」补一条已读坐标(= 此刻的最后一条消息)。
     *
     * 为什么要补:本功能上线前就存在的串没有已读记录。不补的话第一次打开信箱,
     * 所有带模型回复的旧串会一起亮成未读,用户会以为一下子来了几十条新消息。
     * 补的时候以此刻的最后一条为界,之后模型再回才计未读 —— 代价是升级那一刻已经在等读的回复
     * 不计未读(宁可少报一次,也不要满屏假未读)。只补缺的条目,已有记录一个字节不动。
     * @param {Array<object>} threads 串数组。
     * @param {Object<string, object>} marks 现有已读位置表。
     * @returns {{marks: Object<string, object>, changed: boolean, seeded: number}} 补完的表 / 有没有变 / 补了几条。
     */
    function seedReadMarks(threads, marks) {
      var list = Array.isArray(threads) ? threads : []
      var base2 = marks !== null && marks !== undefined && typeof marks === 'object' ? marks : {}
      var out = {}
      for (var key in base2) {
        if (Object.prototype.hasOwnProperty.call(base2, key) === true) out[key] = base2[key]
      }
      var changed = false
      var seeded = 0
      for (var index = 0; index < list.length; index += 1) {
        var thread = list[index]
        if (thread === null || thread === undefined || typeof thread.id !== 'string') continue
        if (Object.prototype.hasOwnProperty.call(out, thread.id) === true) continue
        var mark = threadMarkOf(thread)
        if (mark === undefined) continue
        out[thread.id] = mark
        changed = true
        seeded += 1
      }
      return { marks: out, changed: changed, seeded: seeded }
    }

    /**
     * 整块信箱的分档计数(页头用;与宿主 summarize 同口径)。
     * @param {Array<object>} threads 串数组。
     * @returns {{threads: number, open: number, closed: number, unreplied: number, messages: number, images: number}} 计数。
     */
    function summarizeThreads(threads) {
      var list = Array.isArray(threads) ? threads : []
      var counts = { threads: list.length, open: 0, closed: 0, unreplied: 0, messages: 0, images: 0 }
      for (var index = 0; index < list.length; index += 1) {
        var thread = list[index]
        if (thread === null || thread === undefined) continue
        if (thread.status === 'closed') counts.closed += 1
        else counts.open += 1
        var messages = Array.isArray(thread.messages) ? thread.messages : []
        counts.messages += messages.length
        for (var cursor = 0; cursor < messages.length; cursor += 1) {
          counts.images += Array.isArray(messages[cursor].images) ? messages[cursor].images.length : 0
        }
        if (isUnreplied(thread)) counts.unreplied += 1
      }
      return counts
    }

    /**
     * 一块信箱的**变化指纹**(判断宿主投影帧有没有真的变过,决定什么时候丢掉本地乐观回执)。
     * @param {Array<object>} threads 串数组。
     * @returns {string} 稳定字符串。
     */
    function signatureOf(threads) {
      var list = Array.isArray(threads) ? threads : []
      var parts = list.map(function (thread) {
        if (thread === null || thread === undefined) return ''
        var messages = Array.isArray(thread.messages) ? thread.messages : []
        var tail = messages.length === 0 ? '' : String(messages[messages.length - 1].id) + ':' + String(messages.length)
        // 2026-12-14:标题也算内容 —— 生成标题是与建串**分开的**一次宿主 commit,
        // 不含它的话新帧指纹不变,本地乐观回执会一直压着,用户永远看不到生成出来的标题。
        var titlePart = displayTitleOf(thread) + '|' + titleStateOf(thread) + '|' + String(thread.titleError || '')
        return String(thread.id) + '|' + String(thread.status) + '|' + String(thread.updatedAt) + '|' + tail + '|' + titlePart
      })
      return parts.join(';')
    }

    /**
     * 把一张图的引用拼成取图地址(宿主逐项核对这些字段)。
     * @param {object} image 引用(attachmentId / mediaType / bytes / width / height)。
     * @returns {string} 同源 URL。
     */
    function imageUrlOf(image) {
      var ref = image === null || image === undefined ? {} : image
      return UPLOAD_ROUTE
        + '?attachmentId=' + encodeURIComponent(String(ref.attachmentId || ''))
        + '&mediaType=' + encodeURIComponent(String(ref.mediaType || ''))
        + '&bytes=' + String(ref.bytes || 0)
        + '&width=' + String(ref.width || 0)
        + '&height=' + String(ref.height || 0)
    }

    /**
     * 给一个 File 造 objectURL(用于提交前的本地缩略图)。
     *
     * 为什么要 try:有的环境里存在 URL.createObjectURL 但只接受 Blob(拿到普通对象会抛),
     * 那样一次粘贴就会把整页打挂。缩略图只是便利 —— 拿不到就退回空串,不影响发送。
     * @param {object} file 粘贴上来的文件。
     * @returns {string} objectURL;造不出来给空串。
     */
    function objectUrlOf(file) {
      if (typeof URL === 'undefined' || URL === null || typeof URL.createObjectURL !== 'function') return ''
      try {
        return String(URL.createObjectURL(file))
      } catch (error) {
        return ''
      }
    }

    /**
     * 字节数 → 人读的字符串。
     * @param {number} size 字节数。
     * @returns {string} 形如 1.2 MB。
     */
    function formatBytes(size) {
      var value = Number(size)
      if (!Number.isFinite(value) || value <= 0) return '0 B'
      if (value < 1024) return String(Math.round(value)) + ' B'
      if (value < 1048576) return String(Math.round(value / 1024)) + ' KB'
      return (Math.round(value / 104857.6) / 10) + ' MB'
    }

    /**
     * 取图的显示名(没名字就按格式给一个)。
     * @param {object} image 引用。
     * @returns {string} 文件名。
     */
    function imageNameOf(image) {
      var ref = image === null || image === undefined ? {} : image
      if (typeof ref.name === 'string' && ref.name.trim().length > 0) return ref.name.trim()
      var mediaType = String(ref.mediaType || '')
      if (mediaType === 'image/jpeg') return '图片.jpg'
      if (mediaType === 'image/webp') return '图片.webp'
      if (mediaType === 'image/gif') return '图片.gif'
      return '图片.png'
    }

    /**
     * 合并两份样式(后者覆盖前者;都不改)。
     * @param {object} base 基础样式。
     * @param {object} extra 覆盖项。
     * @returns {object} 新样式对象。
     */
    function mergeStyle(base, extra) {
      var out = {}
      var key
      for (key in base) if (Object.prototype.hasOwnProperty.call(base, key)) out[key] = base[key]
      for (key in extra) if (Object.prototype.hasOwnProperty.call(extra, key)) out[key] = extra[key]
      return out
    }

    /**
     * 视口是否窄到单栏(取不到 innerWidth 时按宽屏处理)。
     * @returns {boolean} true = 单栏。
     */
    function isNarrowViewport() {
      if (typeof window === 'undefined' || window === null) return false
      var width = Number(window.innerWidth)
      if (!Number.isFinite(width) || width <= 0) return false
      return width < NARROW_BREAKPOINT
    }

    // ── 本地存储(草稿;不可用就静默跳过,不能让页面崩) ─────────────────────

    /**
     * 读一段 localStorage。
     * @param {string} key 键。
     * @returns {string} 值;取不到给空串。
     */
    function readStore(key) {
      if (typeof window === 'undefined' || window === null || window.localStorage === undefined) return ''
      try {
        var value = window.localStorage.getItem(key)
        return typeof value === 'string' ? value : ''
      } catch (error) {
        return ''
      }
    }

    /**
     * 写一段 localStorage。
     * @param {string} key 键。
     * @param {string} value 值(空串 = 删除)。
     * @returns {void}
     */
    function writeStore(key, value) {
      if (typeof window === 'undefined' || window === null || window.localStorage === undefined) return
      try {
        if (typeof value !== 'string' || value.length === 0) window.localStorage.removeItem(key)
        else window.localStorage.setItem(key, value)
      } catch (error) {
        // 存不下就算了(隐私模式 / 配额满):草稿只是便利,不是数据
      }
    }

    /**
     * 新串草稿的键。
     * @param {string} sessionId 会话 id。
     * @returns {string} 键。
     */
    function draftKeyOf(sessionId) {
      return DRAFT_KEY_PREFIX + (typeof sessionId === 'string' ? sessionId : '')
    }

    /**
     * 回复草稿的键(按会话 + 串隔离)。
     * @param {string} sessionId 会话 id。
     * @param {string} threadId 串 id。
     * @returns {string} 键。
     */
    // ── 2026-12-09:草稿里的图片(切页签不丢) ──────────────────────────────
    /**
     * 草稿图片的**内存**缓存:bucket → [{key, file, mediaType, size, url, name}]。
     *
     * 为什么不写 localStorage / 不先传服务端:
     *   · 图片几十 KB 到 8 MB,base64 进 localStorage 会撑爆 5 MB 配额;
     *   · URL.createObjectURL 造的地址在**同一个文档**里一直有效(只有 revoke 才失效)——
     *     切页签只是组件卸载,文档没变,条目连 URL 一起留着,回来照样显示;
     *   · 整页刷新时模块销毁,图片草稿丢失(文字草稿仍由 localStorage 保留)。跨刷新就得先把字节传进
     *     宿主 attachments store,而那条路由有「每会话 10 张 / 分钟」的闸,每贴一张就上传会让"删了重贴"
     *     很容易撞限流,所以故意不做。
     * 缓存里的 URL 不主动 revoke:生命周期跟着缓存,用户移除 / 丢弃 / 提交成功时才撤。
     */
    var draftImageCache = Object.create(null)

    /**
     * 新串表单图片的桶键(按会话隔离)。
     * @param {string} sessionId 会话 id。
     * @returns {string} 桶键。
     */
    function formImagesKeyOf(sessionId) {
      return 'mailbox:form:' + (typeof sessionId === 'string' ? sessionId : '')
    }

    /**
     * 某条串的回复图片桶键(按会话 + 串隔离,换串不会串味)。
     * @param {string} sessionId 会话 id。
     * @param {string} threadId 串 id。
     * @returns {string} 桶键。
     */
    function replyImagesKeyOf(sessionId, threadId) {
      return 'mailbox:reply:' + (typeof sessionId === 'string' ? sessionId : '')
        + ':' + (typeof threadId === 'string' ? threadId : '')
    }

    /**
     * 读某桶的图片草稿(返回副本)。
     * @param {string} bucket 桶键。
     * @returns {Array<object>} 图片条目。
     */
    function readDraftImages(bucket) {
      var list = draftImageCache[bucket]
      return Array.isArray(list) ? list.slice() : []
    }

    /**
     * 写某桶的图片草稿;空数组时删掉这个桶。
     * @param {string} bucket 桶键。
     * @param {Array<object>} list 图片条目。
     * @returns {void}
     */
    function writeDraftImages(bucket, list) {
      if (!Array.isArray(list) || list.length === 0) {
        delete draftImageCache[bucket]
        return
      }
      draftImageCache[bucket] = list.slice()
    }

    /**
     * 清空全部图片草稿(只给单测做用例隔离用;页面不调用)。
     * @returns {void}
     */
    function clearDraftImages() {
      draftImageCache = Object.create(null)
    }

    function replyKeyOf(sessionId, threadId) {
      return REPLY_KEY_PREFIX + (typeof sessionId === 'string' ? sessionId : '') + ':' + (typeof threadId === 'string' ? threadId : '')
    }

    /**
     * 四组折叠记忆的 localStorage 键(按会话隔离:不同会话看到的是不同的一批串)。
     * @param {string} sessionId 会话 id。
     * @returns {string} 键。
     */
    function groupCollapseKeyOf(sessionId) {
      return GROUP_KEY_PREFIX + (typeof sessionId === 'string' ? sessionId : '')
    }

    /**
     * 读四组的折叠记忆(坏数据 / 缺失一律回默认值,不能让页面崩)。
     *
     * 存的是**完整四组**的布尔表(不是"只存改过的"),所以默认值以后调整时,
     * 老用户只在真的点过标题的组上保留自己的选择;没点过的组跟着新默认走。
     * @param {string} sessionId 会话 id。
     * @returns {{unread: boolean, day: boolean, week: boolean, old: boolean}} 组键 → 是否折叠。
     */
    function readGroupCollapse(sessionId) {
      var out = defaultGroupCollapse()
      var raw = readStore(groupCollapseKeyOf(sessionId))
      if (raw.length === 0) return out
      var parsed
      try {
        parsed = JSON.parse(raw)
      } catch (error) {
        return out
      }
      if (parsed === null || typeof parsed !== 'object') return out
      for (var index = 0; index < LIST_GROUPS.length; index += 1) {
        var key = LIST_GROUPS[index].key
        if (typeof parsed[key] === 'boolean') out[key] = parsed[key]
      }
      return out
    }

    /**
     * 写四组的折叠记忆(只写四组布尔值,不塞别的)。
     * @param {string} sessionId 会话 id。
     * @param {object} collapsed 组键 → 是否折叠。
     * @returns {void}
     */
    function writeGroupCollapse(sessionId, collapsed) {
      var out = defaultGroupCollapse()
      var source = collapsed === null || collapsed === undefined ? {} : collapsed
      for (var index = 0; index < LIST_GROUPS.length; index += 1) {
        var key = LIST_GROUPS[index].key
        if (typeof source[key] === 'boolean') out[key] = source[key]
      }
      try {
        writeStore(groupCollapseKeyOf(sessionId), JSON.stringify(out))
      } catch (error) {
        // 序列化不该失败(对象只有布尔值);真失败也只是丢记忆,不影响列表
      }
    }

    // ── 2026-12-15:视图记忆(选中串 / 筛选 / 搜索 / 滚动位置) ───────────────

    /**
     * 视图记忆的 localStorage 键(按会话隔离:每个会话的串列表 / 上次看的东西互不影响)。
     * @param {string} sessionId 会话 id。
     * @returns {string} 键,形如 dsh.mailbox.view:<sessionId>。
     */
    function viewMemoryKeyOf(sessionId) {
      return VIEW_KEY_PREFIX + (typeof sessionId === 'string' ? sessionId : '')
    }

    /**
     * 没有本地记忆时的视图默认值(与改前初始 state 相同:未结筛选、无搜索、不选串、无滚动记忆)。
     * scrollTop 的 -1 = 没有可恢复的消息区位置,按正常「打开」定位(未读开头 / 底部)。
     * @returns {{scope: string, query: string, threadId: string, scrollTop: number, listScrollTop: number}} 视图记忆。
     */
    function defaultViewMemory() {
      return { scope: 'open', query: '', threadId: '', scrollTop: -1, listScrollTop: 0 }
    }

    /**
     * 把筛选值收敛到已知三档之一(未知值退回 open,不让脏数据把列表筛成空白)。
     * @param {unknown} value 待检查的筛选值。
     * @returns {string} open / all / closed 之一。
     */
    function normalizeViewScope(value) {
      for (var index = 0; index < SCOPES.length; index += 1) {
        if (SCOPES[index].key === value) return value
      }
      return 'open'
    }

    /**
     * 规整一份视图记忆:字段类型不对就回默认值,数字只收非负有限值。
     * @param {unknown} raw 读到的或待写的对象。
     * @returns {{scope: string, query: string, threadId: string, scrollTop: number, listScrollTop: number}} 新对象。
     */
    function normalizeViewMemory(raw) {
      var out = defaultViewMemory()
      if (raw === null || raw === undefined || typeof raw !== 'object' || Array.isArray(raw)) return out
      out.scope = normalizeViewScope(raw.scope)
      out.query = typeof raw.query === 'string' ? raw.query : ''
      out.threadId = typeof raw.threadId === 'string' ? raw.threadId : ''
      out.scrollTop = typeof raw.scrollTop === 'number' && Number.isFinite(raw.scrollTop) && raw.scrollTop >= 0
        ? raw.scrollTop : -1
      out.listScrollTop = typeof raw.listScrollTop === 'number' && Number.isFinite(raw.listScrollTop) && raw.listScrollTop >= 0
        ? raw.listScrollTop : 0
      return out
    }

    /**
     * 读一个会话的视图记忆;没有 / JSON 坏了 / 字段脏都退回默认值,不让页面崩。
     * @param {string} sessionId 会话 id。
     * @returns {{scope: string, query: string, threadId: string, scrollTop: number, listScrollTop: number}} 规整后的视图记忆。
     */
    function readViewMemory(sessionId) {
      var raw = readStore(viewMemoryKeyOf(sessionId))
      if (raw.length === 0) return defaultViewMemory()
      var parsed
      try {
        parsed = JSON.parse(raw)
      } catch (error) {
        return defaultViewMemory()
      }
      return normalizeViewMemory(parsed)
    }

    /**
     * 写一份视图记忆(先规整;localStorage 写不进时静默,不影响当前页面状态)。
     * @param {string} sessionId 会话 id。
     * @param {object} view 视图记忆。
     * @returns {void}
     */
    function writeViewMemory(sessionId, view) {
      try {
        writeStore(viewMemoryKeyOf(sessionId), JSON.stringify(normalizeViewMemory(view)))
      } catch (error) {
        // 序列化 / 存储失败只丢记忆,不影响页面
      }
    }

    /**
     * 按补丁改一份视图记忆并立刻落盘(current 来自 localStorage,未提到的字段保持原样)。
     * @param {string} sessionId 会话 id。
     * @param {object} patch 只含要改的字段(scope / query / threadId / scrollTop / listScrollTop)。
     * @returns {{scope: string, query: string, threadId: string, scrollTop: number, listScrollTop: number}} 写入的完整记忆。
     */
    function patchViewMemory(sessionId, patch) {
      var current = readViewMemory(sessionId)
      var source = patch !== null && patch !== undefined && typeof patch === 'object' ? patch : {}
      var has = function (key) { return Object.prototype.hasOwnProperty.call(source, key) === true }
      var next = normalizeViewMemory({
        scope: has('scope') ? source.scope : current.scope,
        query: has('query') ? source.query : current.query,
        threadId: has('threadId') ? source.threadId : current.threadId,
        scrollTop: has('scrollTop') ? source.scrollTop : current.scrollTop,
        listScrollTop: has('listScrollTop') ? source.listScrollTop : current.listScrollTop,
      })
      writeViewMemory(sessionId, next)
      return next
    }

    /**
     * 记消息区滚动位置:只在记忆里的当前打开串就是 threadId 时写(旧串的迟到事件不污染新串)。
     * @param {string} sessionId 会话 id。
     * @param {string} threadId 当前选中的串 id。
     * @param {number} top 消息区 scrollTop(px)。
     * @returns {void}
     */
    function rememberThreadScroll(sessionId, threadId, top) {
      var value = Number(top)
      if (!Number.isFinite(value) || value < 0) return
      var current = readViewMemory(sessionId)
      if (current.threadId !== threadId) return
      current.scrollTop = value
      writeViewMemory(sessionId, current)
    }

    /**
     * 记左栏目录的滚动位置(与选中串无关;不传就用 0)。
     * @param {string} sessionId 会话 id。
     * @param {number} top 目录容器 scrollTop(px)。
     * @returns {void}
     */
    function rememberListScroll(sessionId, top) {
      var value = Number(top)
      if (!Number.isFinite(value) || value < 0) value = 0
      patchViewMemory(sessionId, { listScrollTop: value })
    }

    // ── 样式(内联;主题令牌取不到时用兜底色) ─────────────────────────────

    var TOKENS = {
      border: 'var(--dsw-alias-border-secondary, rgba(127,127,127,0.28))',
      borderStrong: 'var(--dsw-alias-border-tertiary, rgba(127,127,127,0.42))',
      // 2026-12-09(用户:「给模型的回复的卡片加一圈灰白色的描边」):
      // 上面那两个 border* 是**旧名**,宿主当前主题里给边框的令牌只有 --dsw-alias-border-l1..l4
      // (l1 最淡 → l4 最实)。灰白描边用 l4:亮色 rgba(0,0,0,0.16)(卡片淡灰底上合成 ≈ #cfcfcf),
      // 暗色 rgba(255,255,255,0.20)(深底上合成 ≈ #4b4b4d)—— 两头都是灰白,既不是纯白也不是纯黑。
      // 兜底取中性半透明灰(亮暗底上都看得见),不写死白色。
      cardBorder: 'var(--dsw-alias-border-l4, rgba(127,127,127,0.35))',
      label: 'var(--dsw-alias-label-secondary, #7a7a7a)',
      labelPrimary: 'var(--dsw-alias-label-primary, #1f1f1f)',
      ok: 'var(--dsw-alias-state-success-primary, #2f8f4e)',
      warn: 'var(--dsw-alias-state-warn-primary, #c07a00)',
      danger: 'var(--dsw-alias-state-error-primary, #c0392b)',
      surface: 'var(--dsw-alias-bg-secondary, rgba(127,127,127,0.06))',
      surfaceStrong: 'var(--dsw-alias-bg-tertiary, rgba(127,127,127,0.12))',
      // 注意:宿主**没有** --dsw-alias-brand-primary 这个"填充色",它叫 brand 但其实是**品牌墨色**
      // (亮色主题 #0f1115 / 暗色主题 #f9fafb,与 --dsw-alias-label-primary 同值)。当底色用会翻车:
      // 暗色主题下它是近白,再配写死的白字就是白底白字。要实心主按钮请用成对的
      // --dsw-alias-button-primary-fill + --dsw-alias-label-primary-foreground,或照任务板用淡底 + 主文字色。
    }

    var FONT = 'var(--dsh-content-font-size, 14px)'
    var FONT_SMALL = 'var(--dsh-content-font-size-secondary, 13px)'

    var S = {
      // 整页**不滚动**:根是定高 flex,头部固定、左右两栏各自滚自己的区域。
      // data-conversation-composer-overlay 让底部浮层输入框 absolute 浮上来,
      // 所以 padding-bottom 按 --dsh-composer-height 给它让位(与任务页同一套口径)。
      root: {
        width: '100%',
        height: '100%',
        minHeight: 0,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        padding: '16px 20px calc(var(--dsh-composer-height, 152px) + 8px) 20px',
        color: TOKENS.labelPrimary,
        fontFamily: 'var(--dsh-font-family-text, inherit)',
        fontSize: FONT,
        lineHeight: 'calc(20px + var(--dsh-content-font-delta, 0px))',
      },
      header: {
        flex: '0 0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        paddingBottom: '10px',
        borderBottom: '1px solid ' + TOKENS.border,
      },
      headerTop: {
        display: 'flex',
        alignItems: 'center',
        gap: '10px',
        flexWrap: 'wrap',
      },
      title: {
        margin: 0,
        fontSize: 'calc(' + FONT + ' + 2px)',
        fontWeight: 600,
        lineHeight: 'calc(24px + var(--dsh-content-font-delta, 0px))',
      },
      counts: {
        color: TOKENS.label,
        fontSize: FONT_SMALL,
        whiteSpace: 'nowrap',
      },
      spacer: { flex: '1 1 auto' },
      button: {
        appearance: 'none',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.labelPrimary,
        fontFamily: 'inherit',
        fontSize: FONT_SMALL,
        lineHeight: '18px',
        padding: '5px 10px',
        borderRadius: '6px',
        cursor: 'pointer',
      },
      // 主按钮(「写新串」/「发送」/「发到信箱」)。
      // 2026-12-09 修「白底白字」:原来写 background: var(--dsw-alias-brand-primary) + color: '#fff',
      // 而 brand-primary 是**墨色**不是填充色 —— 暗色主题下它等于 #f9fafb,配白字整颗按钮糊成白方块。
      // 现在照任务板 S.primary(页头右上「新建任务」/ 表单里的「创建」)的写法:淡底 + 主文字色,
      // 两个令牌随主题成对翻转(亮色浅灰底 + 深字 / 暗色深灰底 + 浅字),任何主题下都不会同色。
      // 几何(padding / border 宽度 / 行高)与改前一致,按钮高度与位置不变。
      buttonPrimary: {
        appearance: 'none',
        border: '1px solid ' + TOKENS.border,
        background: TOKENS.surfaceStrong,
        color: TOKENS.labelPrimary,
        fontFamily: 'inherit',
        fontSize: FONT_SMALL,
        lineHeight: '18px',
        padding: '5px 12px',
        borderRadius: '6px',
        cursor: 'pointer',
      },
      buttonQuiet: {
        appearance: 'none',
        border: '1px solid transparent',
        background: 'transparent',
        color: TOKENS.label,
        fontFamily: 'inherit',
        fontSize: FONT_SMALL,
        lineHeight: '18px',
        padding: '4px 8px',
        borderRadius: '6px',
        cursor: 'pointer',
      },
      // 2026-12-13:次要按钮的禁用态(「标为未读」已经未读时压一档,不改几何避免行高跳动)
      buttonDisabled: {
        opacity: 0.5,
        cursor: 'default',
      },
      search: {
        flex: '1 1 200px',
        minWidth: '140px',
      },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        appearance: 'none',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.labelPrimary,
        fontFamily: 'inherit',
        fontSize: FONT_SMALL,
        lineHeight: '18px',
        padding: '6px 10px',
        borderRadius: '6px',
      },
      textarea: {
        width: '100%',
        boxSizing: 'border-box',
        appearance: 'none',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.labelPrimary,
        fontFamily: 'inherit',
        fontSize: FONT,
        lineHeight: 'calc(20px + var(--dsh-content-font-delta, 0px))',
        padding: '8px 10px',
        borderRadius: '6px',
        resize: 'vertical',
        minHeight: '64px',
      },
      scopeGroup: {
        display: 'inline-flex',
        border: '1px solid ' + TOKENS.border,
        borderRadius: '6px',
        overflow: 'hidden',
      },
      scopeButton: {
        appearance: 'none',
        border: 'none',
        background: 'transparent',
        color: TOKENS.label,
        fontFamily: 'inherit',
        fontSize: FONT_SMALL,
        lineHeight: '18px',
        padding: '5px 10px',
        cursor: 'pointer',
      },
      scopeButtonActive: {
        background: TOKENS.surfaceStrong,
        color: TOKENS.labelPrimary,
        fontWeight: 600,
      },
      body: {
        flex: '1 1 auto',
        minHeight: 0,
        display: 'flex',
        gap: '12px',
        paddingTop: '10px',
      },
      listPane: {
        // 2026-12-09:搜索框 / 三档筛选 / 写新串都收进左栏,320px 放不下,加到 340px
        // (右栏在 1280 宽下还有 ~880px,正文阅读宽度不受影响)。
        flex: '0 0 340px',
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        borderRight: '1px solid ' + TOKENS.border,
        paddingRight: '10px',
      },
      // 窄屏(<900px)退化成单栏:目录栏必须吃满整宽,不能还留着 340px 的固定宽
      listPaneNarrow: {
        flex: '1 1 auto',
        width: '100%',
        borderRight: 'none',
        paddingRight: 0,
      },
      listScroll: {
        flex: '1 1 auto',
        minHeight: 0,
        overflowY: 'auto',
        overflowX: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
      },
      listRow: {
        appearance: 'none',
        width: '100%',
        boxSizing: 'border-box',
        textAlign: 'left',
        // 2026-12-16:四边都写物理边框简写(borderTop/Right/Bottom/Left),**不能**写 `border` 简写再让
        // listRowActive 叠 `borderColor`。React 取消选中时只把 borderColor 置空,又因 border 值没变而跳过重设,
        // 浏览器会留下 1px solid currentColor 的黑描边(点开过的每条都带);同层四边各自变值才回得干净。
        borderTop: '1px solid transparent',
        borderRight: '1px solid transparent',
        borderBottom: '1px solid transparent',
        borderLeft: '1px solid transparent',
        borderRadius: '8px',
        background: 'transparent',
        color: TOKENS.labelPrimary,
        fontFamily: 'inherit',
        fontSize: FONT,
        padding: '8px 10px',
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: '3px',
      },
      listRowActive: {
        background: TOKENS.surfaceStrong,
        // 四边逐一盖成描边色(与基础样式同层,不用 borderColor 简写),取消选中时每边都变回 transparent。
        borderTop: '1px solid ' + TOKENS.border,
        borderRight: '1px solid ' + TOKENS.border,
        borderBottom: '1px solid ' + TOKENS.border,
        borderLeft: '1px solid ' + TOKENS.border,
      },
      listRowUnreplied: {
        // 只覆盖左边这一边(3px 警示色),其余三边继续跟 listRow / listRowActive。
        borderLeft: '3px solid ' + TOKENS.warn,
      },
      listSubject: {
        fontWeight: 600,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      listSnippet: {
        color: TOKENS.label,
        fontSize: FONT_SMALL,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      listMeta: {
        color: TOKENS.label,
        fontSize: FONT_SMALL,
        display: 'flex',
        gap: '8px',
        alignItems: 'center',
        // 2026-12-13:未读徽标加进来之后一行可能放不下(未读 + 待回复 + 已结 + 条数 + 时间),允许换行
        flexWrap: 'wrap',
      },
      // 2026-12-13:各组的分节容器。组与组之间靠 paddingBottom + listScroll 的 gap 留出 ~12px,
      // 不画分隔线(线会把目录栏切碎,标题本身已经够分组)。
      groupSection: {
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
        paddingBottom: '8px',
      },
      // 组标题:比串列表项**弱一档** —— 小字号(FONT_SMALL 对串行的 FONT)、次要色、常规字重,
      // 无边框无底色(它不是按钮,只是可折叠的标题),不抢串行的注意力。
      groupHead: {
        appearance: 'none',
        border: 'none',
        background: 'transparent',
        color: TOKENS.label,
        fontFamily: 'inherit',
        fontSize: FONT_SMALL,
        fontWeight: 400,
        lineHeight: '18px',
        padding: '2px 4px',
        borderRadius: '6px',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        textAlign: 'left',
        width: '100%',
        boxSizing: 'border-box',
      },
      // 搜索期间各组强制展开,标题只作分组标签(点了也不折叠):光标给默认,别让人以为坏了
      groupHeadLocked: {
        cursor: 'default',
      },
      groupCaret: {
        flex: '0 0 auto',
        width: '10px',
        fontSize: '10px',
        lineHeight: '18px',
        color: TOKENS.label,
      },
      groupLabel: {
        flex: '0 0 auto',
      },
      groupCount: {
        flex: '1 1 auto',
        color: TOKENS.label,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      badge: {
        display: 'inline-block',
        border: '1px solid ' + TOKENS.border,
        borderRadius: '999px',
        padding: '0 7px',
        fontSize: FONT_SMALL,
        lineHeight: '18px',
        whiteSpace: 'nowrap',
      },
      badgeWarn: {
        borderColor: TOKENS.warn,
        color: TOKENS.warn,
      },
      // 2026-12-14:短标题状态的角标。都用 badge 的骨架,只换颜色:
      // 「生成中」只是"还在路上",用次要色(别拿告警色吓人);「标题失败」用 badgeWarn(与「待回复」同色)。
      badgeMuted: {
        color: TOKENS.label,
      },
      detailPane: {
        flex: '1 1 auto',
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
      },
      detailHead: {
        flex: '0 0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '4px',
        paddingBottom: '8px',
        borderBottom: '1px solid ' + TOKENS.border,
      },
      detailTitleRow: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
      },
      detailSubject: {
        margin: 0,
        fontSize: 'calc(' + FONT + ' + 1px)',
        fontWeight: 600,
        // 2026-12-14:标题可能是一句 300 字节的生成标题 —— 必须能在自己的行里折行/收缩,
        // 否则它会把「标为未读 / 标为已结」那些按钮挤出右栏(minWidth:0 才允许 flex 子项收缩)。
        minWidth: 0,
        maxWidth: '100%',
        overflowWrap: 'anywhere',
      },
      detailMeta: {
        color: TOKENS.label,
        fontSize: FONT_SMALL,
      },
      messages: {
        flex: '1 1 auto',
        minHeight: 0,
        overflowY: 'auto',
        overflowX: 'hidden',
        display: 'flex',
        flexDirection: 'column',
        gap: '10px',
        padding: '10px 2px',
      },
      // 2026-12-09(用户:「给模型的回复的卡片加一圈灰白色的描边」):
      // 只给主会话(model)的卡片上描边。用户自己那张保留 1px **透明**边框:边框盒宽度一样,
      // 两张卡片的宽高 / 内边距 / 圆角都不动,加描边不会让卡片变胖或位移。
      message: {
        border: '1px solid transparent',
        borderRadius: '8px',
        padding: '8px 10px',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      },
      // 主会话的回复:淡底 + 1px 灰白描边(颜色取自 TOKENS.cardBorder)
      messageModel: {
        background: TOKENS.surface,
        border: '1px solid ' + TOKENS.cardBorder,
      },
      messageHead: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        color: TOKENS.label,
        fontSize: FONT_SMALL,
      },
      messageAuthor: {
        fontWeight: 600,
        color: TOKENS.labelPrimary,
      },
      thumbs: {
        display: 'flex',
        gap: '6px',
        flexWrap: 'wrap',
      },
      thumbButton: {
        appearance: 'none',
        border: '1px solid ' + TOKENS.border,
        borderRadius: '6px',
        padding: 0,
        background: 'transparent',
        cursor: 'zoom-in',
        lineHeight: 0,
        overflow: 'hidden',
      },
      thumb: {
        display: 'block',
        width: '72px',
        height: '72px',
        objectFit: 'cover',
      },
      // 收起态:自己只占一行高;展开态见下面的 composerExpanded
      composer: {
        flex: '0 0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        paddingTop: '8px',
        borderTop: '1px solid ' + TOKENS.border,
      },
      composerRow: {
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
      },
      // 收起态底部那一行:[输入框][展开][发送];按钮贴底对齐(展开态换成 replyFooter 那条底行)
      replyRow: {
        display: 'flex',
        alignItems: 'flex-end',
        gap: '8px',
        flex: '0 0 auto',
        minHeight: 0,
      },
      // 收起态一行高(38px ≈ 行高 20 + 上下内边距 16 + 边框 2)
      replyInput: {
        flex: '1 1 auto',
        minWidth: 0,
        minHeight: '38px',
        height: '38px',
        resize: 'none',
        overflowY: 'auto',
      },
      replyAction: {
        flex: '0 0 auto',
      },
      // 2026-12-17:划选正文后浮在选区旁边的「引用文本」胶囊。
      // 对齐 btw 选区条 / 宿主原生悬浮按钮的观感:圆角胶囊 + 浮层底色令牌 + 主文字色 + 浮层投影。
      // 底色与文字色都是成对的主题令牌(亮色浅底深字 / 暗色深底浅字),不写死颜色;悬停与键盘聚焦由 quoteButtonHot 叠一层。
      quoteButton: {
        position: 'fixed',
        zIndex: 3500,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxSizing: 'border-box',
        width: QUOTE_MENU_WIDTH + 'px',
        height: QUOTE_MENU_HEIGHT + 'px',
        maxWidth: 'calc(100vw - 16px)',
        padding: 0,
        margin: 0,
        appearance: 'none',
        border: '1px solid var(--dsw-alias-border-l3, rgba(127,127,127,0.28))',
        borderRadius: '999px',
        background: 'var(--dsw-alias-button-floating-fill, var(--dsw-alias-bg-layer-2, #ffffff))',
        color: TOKENS.labelPrimary,
        fontFamily: 'var(--dsh-font-family-text, inherit)',
        fontSize: FONT_SMALL,
        fontWeight: 400,
        lineHeight: '18px',
        whiteSpace: 'nowrap',
        cursor: 'pointer',
        userSelect: 'none',
        boxShadow: 'var(--dsw-elevation-panel, 0 4px 16px rgba(0,0,0,0.18))',
        outline: 'none',
        transition: 'background-color 120ms ease',
      },
      quoteButtonHot: {
        background: 'var(--dsw-alias-button-floating-hover, var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,0.16)))',
        outline: '2px solid var(--dsw-alias-state-business-primary, currentColor)',
        outlineOffset: '1px',
      },
      // 左栏(目录栏)里从上到下的四段:标题+计数 / 搜索 / 筛选 / 「写新串」按钮
      // (2026-12-10:第五段「表单」已经搬到右栏,这里不再长表单)
      listHeader: {
        flex: '0 0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        paddingBottom: '8px',
        marginBottom: '8px',
        borderBottom: '1px solid ' + TOKENS.border,
      },
      listTitle: {
        display: 'flex',
        alignItems: 'baseline',
        gap: '8px',
        flexWrap: 'wrap',
      },
      // 三档筛选:左栏里均分一行,不挤成一团
      scopeGroupFull: {
        display: 'flex',
        width: '100%',
        boxSizing: 'border-box',
        border: '1px solid ' + TOKENS.border,
        borderRadius: '6px',
        overflow: 'hidden',
      },
      scopeButtonFull: {
        flex: '1 1 0',
        textAlign: 'center',
      },
      newThreadButton: {
        width: '100%',
        boxSizing: 'border-box',
      },
      // 2026-12-10(用户:「写新串的输入页放右边」):表单整块搬进右栏,占满右栏宽度与剩余高度。
      // 面板 = 顶部一行(标题 + 提示 + 窄屏「‹ 返回」)+ 表单卡片(主题 / 正文 / 图片 / 操作行)。
      formPane: {
        flex: '1 1 auto',
        minWidth: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
      },
      formHead: {
        flex: '0 0 auto',
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
        paddingBottom: '8px',
        borderBottom: '1px solid ' + TOKENS.border,
      },
      // 表单卡片:S.form 的底板 + 吃掉面板剩余高度(正文框才有地方长)
      formCard: {
        flex: '1 1 auto',
        minHeight: 0,
        gap: '8px',
      },
      // 正文框:最小 8 行(行高 20px + 上下内边距 16px + 边框 2px),再多的空间由 flex 拉长
      formText: {
        flex: '1 1 auto',
        minHeight: 'calc(8 * (20px + var(--dsh-content-font-delta, 0px)) + 18px)',
        resize: 'none',
      },
      formActions: {
        flex: '0 0 auto',
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
      },
      // 2026-12-10(用户:「回复的输入框的展开现在是半屏,改成全屏」;口径:只占满**右栏**,左栏照旧):
      // 展开态 = 右栏(详情栏)从标题行以下整块交给编辑器 ——
      //   · 消息列表压到 0 高(只留 data 属性,收起时滚动位置与内容原样回来,不卸载);
      //   · composer 用 flex:1 吃掉剩下的全部高度,输入框再用 flex:1 吃掉 composer 的全部高度;
      //   · 发送 / 收起固定在底部那一行,不随输入框长短跑。
      // 左栏一点不动(它跟右栏是 body 里并排的两个 flex 子项),所以宽度与可见性都不变。
      composerExpanded: {
        flex: '1 1 auto',
        minHeight: 0,
      },
      // 展开态把消息区压成 0:不是 display:none,子节点都还在 DOM 里(滚动位置不丢)
      messagesCompressed: {
        flex: '0 0 0px',
        maxHeight: '0px',
        minHeight: 0,
        padding: '0',
        // 2026-12-15 修「展开→收起后正文溢到输入区」:这里不能用 overflow 简写。S.messages 用的是
        // overflowY / overflowX 两个长写;React 在切回收起态、移除简写 overflow 时不会把两个长写改回
        // auto / hidden(控制台警告 conflicting property),messages 就变成 overflow:visible,正文画到
        // composer 上。两边用同一对长写,来回切完才是同一份样式(见 test 的样式冲突回归用例)。
        overflowY: 'hidden',
        overflowX: 'hidden',
        borderWidth: 0,
      },
      // 展开态的输入框:吃掉 composer 减去底部那一行之后的全部高度
      replyEditorInput: {
        flex: '1 1 auto',
        minHeight: 0,
        height: 'auto',
        resize: 'none',
        overflowY: 'auto',
      },
      // 编辑器底部那一行:提示在左,「收起」「发送」贴右边,位置固定
      replyFooter: {
        flex: '0 0 auto',
        display: 'flex',
        alignItems: 'center',
        gap: '8px',
        flexWrap: 'wrap',
        // 2026-12-15:窄屏放不下会换行(加「创建任务」后更常见)。换行后的按钮组也要贴右,
        // 不然会出现「收起」在右、「创建任务 / 发送」跑到下一行最左的错位。宽屏下有 spacer,不受影响。
        justifyContent: 'flex-end',
      },
      composerHint: {
        color: TOKENS.label,
        fontSize: FONT_SMALL,
      },
      form: {
        flex: '0 0 auto',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        padding: '8px',
        border: '1px solid ' + TOKENS.border,
        borderRadius: '8px',
        background: TOKENS.surface,
      },
      empty: {
        color: TOKENS.label,
        fontSize: FONT_SMALL,
        padding: '16px 4px',
        lineHeight: '20px',
      },
      error: {
        color: TOKENS.danger,
        fontSize: FONT_SMALL,
        padding: '4px 0',
      },
      flash: {
        color: TOKENS.ok,
        fontSize: FONT_SMALL,
        padding: '2px 0',
      },
      backButton: {
        appearance: 'none',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.labelPrimary,
        fontFamily: 'inherit',
        fontSize: FONT_SMALL,
        padding: '4px 10px',
        borderRadius: '6px',
        cursor: 'pointer',
      },
      // 图片灯箱:全屏遮罩 + 居中大图(照任务页同一套:Esc / 遮罩 / × 关闭,←→ 切换)
      lightboxMask: {
        position: 'fixed',
        inset: 0,
        zIndex: 4000,
        background: 'rgba(0,0,0,0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
      },
      lightboxFigure: {
        margin: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        alignItems: 'center',
      },
      lightboxImage: {
        display: 'block',
        maxWidth: 'calc(100vw - 96px)',
        maxHeight: 'calc(100vh - 120px)',
        objectFit: 'contain',
        background: '#000',
        borderRadius: '6px',
      },
      lightboxCaption: {
        color: '#fff',
        fontSize: FONT_SMALL,
      },
      lightboxClose: {
        position: 'absolute',
        top: '16px',
        right: '20px',
        appearance: 'none',
        border: 'none',
        background: 'transparent',
        color: '#fff',
        fontSize: '28px',
        lineHeight: '28px',
        cursor: 'pointer',
      },
      lightboxNav: {
        position: 'absolute',
        top: '50%',
        transform: 'translateY(-50%)',
        appearance: 'none',
        border: 'none',
        background: 'rgba(0,0,0,0.35)',
        color: '#fff',
        fontSize: '32px',
        lineHeight: '40px',
        width: '40px',
        height: '56px',
        cursor: 'pointer',
        borderRadius: '6px',
      },

      // ── 2026-12-13:未读徽标 / 组与筛选上的未读总数 ─────────────────────
      // 未读用「淡底 + 主文字色 + 加粗」,不复用「待回复」的警示色:两者可以同时出现
      // (一条串既在等回复、又有上一条未读),颜色撞在一起会分不清。
      badgeUnread: {
        borderColor: TOKENS.border,
        background: TOKENS.surfaceStrong,
        color: TOKENS.labelPrimary,
        fontWeight: 600,
      },
      // 三档筛选下面那一条「N 条未读」:次要色、小字号,像一句注脚
      unreadFilter: {
        color: TOKENS.labelPrimary,
        fontSize: FONT_SMALL,
        fontWeight: 600,
        padding: '0 2px',
      },

      // ── 2026-12-13:Markdown 正文排版 ──────────────────────────────────
      // 消息卡里的正文容器:纵向排块,minWidth:0 + maxWidth:100% 让长代码块能自己横向滚动,
      // 而不是把整张卡片撑宽。
      markdown: {
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        minWidth: 0,
        maxWidth: '100%',
      },
      // 段落保留软换行(信箱里的消息多为手写多行文本,按 Markdown 折叠成一行反而不像原文)
      mdParagraph: {
        margin: 0,
        whiteSpace: 'pre-wrap',
        overflowWrap: 'anywhere',
      },
      mdHeading: {
        margin: 0,
        fontWeight: 600,
        lineHeight: '1.4',
        overflowWrap: 'anywhere',
      },
      mdList: {
        margin: 0,
        paddingLeft: '22px',
        whiteSpace: 'normal',
      },
      mdListItem: {
        margin: '2px 0',
      },
      mdQuote: {
        margin: 0,
        padding: '2px 0 2px 10px',
        borderLeft: '3px solid ' + TOKENS.border,
        color: TOKENS.label,
      },
      mdInlineCode: {
        fontFamily: 'var(--dsw-font-markdown-code-block, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)',
        fontSize: '0.92em',
        padding: '0 4px',
        borderRadius: '4px',
        background: TOKENS.surfaceStrong,
      },
      // 代码块:等宽字体 + 底色 + **横向滚动**(whiteSpace:'pre' 不换行,overflowX:'auto' 内部滚,
      // maxWidth:'100%' 保证不撑破卡片 —— 长代码在窄屏上也不会把消息卡顶宽)
      mdCodeBlock: {
        margin: 0,
        padding: '10px 12px',
        border: '1px solid ' + TOKENS.border,
        borderRadius: '6px',
        background: 'var(--dsw-alias-markdown-code-block, ' + TOKENS.surface + ')',
        overflowX: 'auto',
        overflowY: 'hidden',
        maxWidth: '100%',
        boxSizing: 'border-box',
      },
      mdCodeText: {
        display: 'block',
        fontFamily: 'var(--dsw-font-markdown-code-block, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)',
        fontSize: FONT_SMALL,
        lineHeight: '1.55',
        whiteSpace: 'pre',
        color: TOKENS.labelPrimary,
      },
      // 表格:外面套一层可横向滚动的壳,列多也不会撑破卡片
      mdTableWrap: {
        maxWidth: '100%',
        overflowX: 'auto',
      },
      mdTable: {
        borderCollapse: 'collapse',
        fontSize: FONT_SMALL,
      },
      mdTh: {
        border: '1px solid ' + TOKENS.border,
        padding: '4px 8px',
        textAlign: 'left',
        fontWeight: 600,
        background: TOKENS.surface,
        whiteSpace: 'nowrap',
      },
      mdTd: {
        border: '1px solid ' + TOKENS.border,
        padding: '4px 8px',
        textAlign: 'left',
        verticalAlign: 'top',
      },
      mdLink: {
        color: TOKENS.labelPrimary,
        textDecoration: 'underline',
        textUnderlineOffset: '2px',
      },
      mdHr: {
        border: 'none',
        borderTop: '1px solid ' + TOKENS.border,
        margin: '2px 0',
      },
      mdStrong: { fontWeight: 700 },
      mdEm: { fontStyle: 'italic' },
      mdDel: { textDecoration: 'line-through' },
    }

    // ── 写通道:永远不 reject,失败折成 { ok:false, error } ──────────────────

    /**
     * 把一次用户操作发给宿主(带页面标记头:宿主只接受页面请求)。
     * @param {{sessionId: string, op: string}} payload 请求体。
     * @returns {Promise<object>} 归一化结果 {ok, view?, threadId?, delivered?, error?}。
     */
    function postWrite(payload) {
      return fetch(ROUTE, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          [PAGE_HEADER]: PAGE_MARKER,
        },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      }).then(function (response) {
        if (response.status === 404) return { ok: false, status: 404, error: '宿主没挂上 ' + ROUTE + '(插件未启用?)' }
        return response.json().then(function (body) {
          if (body !== null && typeof body === 'object' && body.ok === true) {
            return {
              ok: true,
              view: body.view,
              threadId: body.threadId,
              thread: body.thread,
              changed: body.changed !== false,
              delivered: body.delivered === true,
            }
          }
          var message = body !== null && typeof body === 'object' && typeof body.error === 'string'
            ? body.error
            : 'HTTP ' + response.status
          return { ok: false, status: response.status, error: message }
        }, function () {
          return { ok: false, status: response.status, error: 'HTTP ' + response.status + ':响应不是 JSON' }
        })
      }, function (cause) {
        return { ok: false, status: 0, error: '请求失败:' + String((cause && cause.message) || cause) }
      })
    }

    /**
     * 把一张图传到宿主(原始字节)。宿主那边按文件头认格式、按内容寻址存原图。
     * @param {{file: object, mediaType: string, name: string}} item 待传的图。
     * @param {string} sessionId 会话 id(宿主按它做每分钟限流桶)。
     * @returns {Promise<object>} {ok, attachment?, error?}。
     */
    function uploadOneImage(item, sessionId) {
      var query = '?mediaType=' + encodeURIComponent(item.mediaType) + '&name=' + encodeURIComponent(item.name || '')
      if (typeof sessionId === 'string' && sessionId.length > 0) query += '&sessionId=' + encodeURIComponent(sessionId)
      return fetch(UPLOAD_ROUTE + query, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/octet-stream',
          [PAGE_HEADER]: PAGE_MARKER,
        },
        credentials: 'same-origin',
        body: item.file,
      }).then(function (response) {
        return response.json().then(function (body) {
          if (body !== null && typeof body === 'object' && body.ok === true && body.attachment !== undefined) {
            return { ok: true, attachment: body.attachment }
          }
          var message = body !== null && typeof body === 'object' && typeof body.error === 'string'
            ? body.error
            : 'HTTP ' + response.status
          return { ok: false, status: response.status, error: message }
        }, function () {
          return {
            ok: false,
            status: response.status,
            error: response.status === 413 ? '图片超过宿主上限' : 'HTTP ' + response.status + ':响应不是 JSON',
          }
        })
      }, function (cause) {
        return { ok: false, status: 0, error: '上传失败:' + String((cause && cause.message) || cause) }
      })
    }

    /**
     * 依次上传一组图(串行:宿主那边的规范化是 CPU 活儿,并行没好处)。
     * @param {Array<object>} list 待传的图。
     * @param {string} sessionId 会话 id。
     * @returns {Promise<object>} {ok, attachments?, error?}。
     */
    function uploadImages(list, sessionId) {
      var refs = []
      var step = function (index) {
        if (index >= list.length) return Promise.resolve(true)
        return uploadOneImage(list[index], sessionId).then(function (result) {
          if (result.ok !== true) throw new Error(result.error || '上传图片失败')
          refs.push(result.attachment)
          return step(index + 1)
        })
      }
      return step(0).then(function () {
        return { ok: true, attachments: refs }
      }, function (cause) {
        return { ok: false, error: String((cause && cause.message) || cause) }
      })
    }

    // ── 页面本体 ──────────────────────────────────────────────────────────

    /**
     * 「信箱」页本体。
     * @param {{useProjection?: Function, sessionId?: string}} props 插槽注入的标准 props。
     * @returns {object} React 元素。
     */

    // ── 2026-12-13:Markdown 渲染(零依赖,只产出 React 元素) ────────────────
    //
    // 为什么自己写:宿主对话页的 Markdown 在 @deepseek-ai/dsh-client-ui-primitives 的 MarkdownText 里,
    // 但客户端插件的模块表只保证给 react(见文件头「不 import 任何宿主/客户端包」的纪律),拿不到它;
    // 就算 require 得到,也是跨包耦合宿主内部组件,宿主一升级就碎。本包产物直接进浏览器,
    // 也不值得为「够用的排版」拉一个 Markdown 库。
    //
    // 安全:**整条链路只产出 React 元素与字符串**,没有一次 innerHTML / dangerouslySetInnerHTML。
    // Markdown 里的 HTML(含 script / img onerror 这类标签)不认,一律当**文本**交给 React 转义;
    // 链接地址先过协议白名单(http / https / mailto 与同源相对地址),javascript: / data: 不生成 a 标签。

    /** 允许出现在链接里的协议。 */
    var SAFE_LINK_PROTOCOLS = ['http:', 'https:', 'mailto:']

    /**
     * 链接地址的白名单过滤。
     * @param {unknown} raw Markdown 里的地址。
     * @returns {string} 能安全放进 href 的地址;不安全给空串(调用方降级成纯文本)。
     */
    function safeHrefOf(raw) {
      var text = typeof raw === 'string' ? raw.trim() : ''
      if (text.length === 0) return ''
      // 用尖括号包起来的写法(<https://…>):去掉尖括号
      if (text.charAt(0) === '<' && text.charAt(text.length - 1) === '>') text = text.slice(1, -1).trim()
      if (text.length === 0) return ''
      // 相对地址(/x、#anchor、?q)按同源相对地址处理
      if (text.charAt(0) === '/' || text.charAt(0) === '#' || text.charAt(0) === '?') return text
      var match = /^([a-zA-Z][a-zA-Z0-9+.-]*):/u.exec(text)
      if (match === null) return text
      if (SAFE_LINK_PROTOCOLS.indexOf(match[1].toLowerCase() + ':') < 0) return ''
      return text
    }

    /**
     * 行内 Markdown → React 子节点数组。
     *
     * 支持:行内代码、粗体、斜体、删除线、链接、自动链接、反斜杠转义。
     * 不认识的语法(HTML 标签、脚注…)原样当文本 —— 这样最安全。
     * @param {unknown} text 一段行内文本。
     * @param {string} keyPrefix React key 前缀。
     * @returns {Array<string|object>} 子节点(字符串就是文本节点)。
     */
    function inlineNodes(text, keyPrefix) {
      var source = typeof text === 'string' ? text : ''
      var prefix = typeof keyPrefix === 'string' ? keyPrefix : 'md'
      var out = []
      var buffer = ''
      var seq = 0
      var index = 0
      /** 把攒着的纯文本推出去(合并成一段,少几个节点)。 */
      function flush() {
        if (buffer.length === 0) return
        out.push(buffer)
        buffer = ''
      }
      /**
       * 发一个元素:先把攒着的文本推出去,再给元素补 key。
       * @param {string} type 标签名。
       * @param {object} props 属性。
       * @param {*} children 子节点。
       * @returns {void}
       */
      function emit(type, props, children) {
        flush()
        var next = mergeStyle({}, props)
        next.key = prefix + '-i' + String(seq)
        seq += 1
        out.push(h(type, next, children))
      }
      while (index < source.length) {
        var rest = source.slice(index)
        var ch = rest.charAt(0)
        if (ch === '\\' && rest.length > 1) {
          buffer += rest.charAt(1)
          index += 2
          continue
        }
        var code = /^(`{1,})([\s\S]*?)\1/u.exec(rest)
        if (code !== null) {
          if (code[2].length > 0) emit('code', { style: S.mdInlineCode }, code[2])
          index += code[0].length
          continue
        }
        // 图片只留 alt 文本:不加载远端图(避免 tracking pixel / 坏链),也不生成 img 标签
        var image = /^!\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/u.exec(rest)
        if (image !== null) {
          if (image[1].length > 0) buffer += image[1]
          index += image[0].length
          continue
        }
        var link = /^\[([^\]]*)\]\(([^)\s]*)(?:\s+"[^"]*")?\)/u.exec(rest)
        if (link !== null) {
          var href = safeHrefOf(link[2])
          if (href.length === 0) {
            // 不安全协议:只留链接文字,不生成 a 标签(javascript: / data: 到不了 DOM)
            if (link[1].length > 0) buffer += link[1]
          } else {
            emit('a', {
              href: href,
              target: '_blank',
              rel: 'noopener noreferrer',
              style: S.mdLink,
            }, inlineNodes(link[1], prefix + '-l' + String(seq)))
          }
          index += link[0].length
          continue
        }
        var auto = /^<((?:https?|mailto):[^>\s]+)>/u.exec(rest)
        if (auto !== null) {
          emit('a', {
            href: auto[1],
            target: '_blank',
            rel: 'noopener noreferrer',
            style: S.mdLink,
          }, auto[1])
          index += auto[0].length
          continue
        }
        var strong = /^(\*\*|__)(?=\S)([\s\S]*?\S)\1/u.exec(rest)
        if (strong !== null) {
          emit('strong', { style: S.mdStrong }, inlineNodes(strong[2], prefix + '-s' + String(seq)))
          index += strong[0].length
          continue
        }
        var strike = /^~~(?=\S)([\s\S]*?\S)~~/u.exec(rest)
        if (strike !== null) {
          emit('del', { style: S.mdDel }, inlineNodes(strike[1], prefix + '-d' + String(seq)))
          index += strike[0].length
          continue
        }
        var em = /^(\*|_)(?=\S)([\s\S]*?\S)\1/u.exec(rest)
        if (em !== null) {
          var wordy = /[A-Za-z0-9\u4e00-\u9fa5]/u.test(index > 0 ? source.charAt(index - 1) : '')
          // 下划线夹在词中间(snake_case)不当斜体,与主流 Markdown 一致
          if (!(em[1] === '_' && wordy)) {
            emit('em', { style: S.mdEm }, inlineNodes(em[2], prefix + '-e' + String(seq)))
            index += em[0].length
            continue
          }
        }
        buffer += ch
        index += 1
      }
      flush()
      return out
    }

    /**
     * 拆一行表格单元格(去首尾竖线、逐格 trim)。
     * @param {string} line 表格行。
     * @returns {Array<string>} 单元格。
     */
    function splitTableRow(line) {
      var text = String(line).trim()
      if (text.indexOf('|') < 0) return []
      if (text.charAt(0) === '|') text = text.slice(1)
      if (text.charAt(text.length - 1) === '|') text = text.slice(0, -1)
      return text.split('|').map(function (cell) { return cell.trim() })
    }

    /**
     * 一行是不是表格分隔行(| --- | :--: |)。
     * @param {string} line 行。
     * @returns {boolean} true = 分隔行。
     */
    function isTableDivider(line) {
      var cells = splitTableRow(line)
      if (cells.length === 0) return false
      for (var index = 0; index < cells.length; index += 1) {
        if (/^:?-{1,}:?$/u.test(cells[index]) !== true) return false
      }
      return true
    }

    /**
     * 这一行会不会开启一个新块(段落遇到它就停)。
     * @param {string} line 当前行。
     * @param {string} [next] 下一行(表格要看)。
     * @returns {boolean} true = 新块起点。
     */
    function startsBlock(line, next) {
      if (/^\s*$/u.test(line)) return true
      if (/^\s*(`{3,}|~{3,})/u.test(line)) return true
      if (/^\s{0,3}#{1,6}\s+/u.test(line)) return true
      if (/^\s{0,3}>/u.test(line)) return true
      if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/u.test(line)) return true
      if (/^\s*(?:[-*+]|\d+[.)])\s+/u.test(line)) return true
      if (line.indexOf('|') >= 0 && next !== undefined && isTableDivider(next) === true) return true
      return false
    }

    /**
     * 解析一段列表(支持一层缩进嵌套与续行)。
     * @param {Array<string>} lines 全部行。
     * @param {number} start 起始行号。
     * @param {number} baseIndent 这一层的缩进空格数。
     * @returns {{block: object, next: number}} 列表块与下一行号。
     */
    function parseListBlock(lines, start, baseIndent) {
      var items = []
      var index = start
      var ordered = false
      while (index < lines.length) {
        var match = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/u.exec(lines[index])
        if (match === null) break
        var indent = match[1].length
        if (indent < baseIndent) break
        var isOrdered = /\d+[.)]/u.test(match[2])
        if (indent > baseIndent) {
          if (items.length === 0) break
          var nested = parseListBlock(lines, index, indent)
          items[items.length - 1].children.push(nested.block)
          index = nested.next
          continue
        }
        if (items.length > 0 && isOrdered !== ordered) break
        if (items.length === 0) ordered = isOrdered
        var item = { text: [match[3]], children: [] }
        items.push(item)
        index += 1
        // 续行:比本级缩进深、又不是新列表项 → 并进上一项正文
        while (index < lines.length) {
          var next = lines[index]
          if (/^\s*$/u.test(next)) break
          if (/^(\s*)([-*+]|\d+[.)])\s+/u.test(next)) break
          if (/^\s*/u.exec(next)[0].length <= baseIndent) break
          item.text.push(next.trim())
          index += 1
        }
      }
      return { block: { type: 'list', ordered: ordered, items: items }, next: index }
    }

    /**
     * Markdown 正文 → 块数组(段落 / 标题 / 列表 / 代码块 / 引用 / 表格 / 分隔线)。
     * @param {string} text 正文。
     * @returns {Array<object>} 块。
     */
    function parseMarkdownBlocks(text) {
      var lines = (typeof text === 'string' ? text : '').replace(/\r\n?/gu, '\n').split('\n')
      var blocks = []
      var index = 0
      while (index < lines.length) {
        var line = lines[index]
        if (/^\s*$/u.test(line)) {
          index += 1
          continue
        }
        var fence = /^\s*(`{3,}|~{3,})\s*([^\s`]*)\s*$/u.exec(line)
        if (fence !== null) {
          var marker = fence[1].charAt(0) === '~' ? '~' : '`'
          var closePattern = new RegExp('^\\s*' + marker + '{' + fence[1].length + ',}\\s*$', 'u')
          var body = []
          index += 1
          while (index < lines.length) {
            if (closePattern.test(lines[index]) === true) {
              index += 1
              break
            }
            body.push(lines[index])
            index += 1
          }
          blocks.push({ type: 'code', lang: fence[2] || '', text: body.join('\n') })
          continue
        }
        var heading = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/u.exec(line)
        if (heading !== null) {
          blocks.push({ type: 'heading', level: heading[1].length, text: heading[2] })
          index += 1
          continue
        }
        if (/^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/u.test(line)) {
          blocks.push({ type: 'hr' })
          index += 1
          continue
        }
        if (/^\s{0,3}>/u.test(line)) {
          var quoted = []
          while (index < lines.length && /^\s{0,3}>/u.test(lines[index])) {
            quoted.push(lines[index].replace(/^\s{0,3}>\s?/u, ''))
            index += 1
          }
          blocks.push({ type: 'quote', blocks: parseMarkdownBlocks(quoted.join('\n')) })
          continue
        }
        if (line.indexOf('|') >= 0 && index + 1 < lines.length && isTableDivider(lines[index + 1]) === true) {
          var header = splitTableRow(line)
          index += 2
          var rows = []
          while (index < lines.length && lines[index].indexOf('|') >= 0 && /^\s*$/u.test(lines[index]) !== true) {
            rows.push(splitTableRow(lines[index]))
            index += 1
          }
          blocks.push({ type: 'table', header: header, rows: rows })
          continue
        }
        if (/^\s*(?:[-*+]|\d+[.)])\s+/u.test(line)) {
          var indent = /^\s*/u.exec(line)[0].length
          var parsed = parseListBlock(lines, index, indent)
          blocks.push(parsed.block)
          index = parsed.next
          continue
        }
        var paragraph = [line]
        index += 1
        while (index < lines.length && startsBlock(lines[index], lines[index + 1]) !== true) {
          paragraph.push(lines[index])
          index += 1
        }
        blocks.push({ type: 'paragraph', text: paragraph.join('\n') })
      }
      return blocks
    }

    /**
     * 一块 Markdown → React 元素。
     * @param {object} block 块。
     * @param {string} key React key。
     * @returns {object|null} 元素。
     */
    function renderMarkdownBlock(block, key) {
      if (block === null || block === undefined) return null
      if (block.type === 'code') {
        return h('pre', {
          key: key,
          style: S.mdCodeBlock,
          'data-md-block': 'code',
          'data-md-lang': block.lang.length > 0 ? block.lang : undefined,
        }, h('code', { key: 'code', style: S.mdCodeText }, block.text))
      }
      if (block.type === 'heading') {
        var level = block.level
        return h('h' + String(level), {
          key: key,
          style: mergeStyle(S.mdHeading, { fontSize: 'calc(' + FONT + ' + ' + String(7 - level) + 'px)' }),
          'data-md-block': 'heading',
        }, inlineNodes(block.text, key))
      }
      if (block.type === 'hr') return h('hr', { key: key, style: S.mdHr, 'data-md-block': 'hr' })
      if (block.type === 'quote') {
        return h('blockquote', { key: key, style: S.mdQuote, 'data-md-block': 'quote' },
          renderMarkdownBlocks(block.blocks, key + '-q'))
      }
      if (block.type === 'list') {
        return h(block.ordered ? 'ol' : 'ul', { key: key, style: S.mdList, 'data-md-block': 'list' },
          block.items.map(function (item, itemIndex) {
            var itemKey = key + '-li' + String(itemIndex)
            var children = inlineNodes(item.text.join('\n'), itemKey + '-t')
            for (var childIndex = 0; childIndex < item.children.length; childIndex += 1) {
              var child = renderMarkdownBlock(item.children[childIndex], itemKey + '-c' + String(childIndex))
              if (child !== null) children.push(child)
            }
            return h('li', { key: itemKey, style: S.mdListItem }, children)
          }))
      }
      if (block.type === 'table') {
        return h('div', { key: key, style: S.mdTableWrap, 'data-md-block': 'table' },
          h('table', { key: 'table', style: S.mdTable }, [
            h('thead', { key: 'thead' }, h('tr', { key: 'tr' }, block.header.map(function (cell, cellIndex) {
              var cellKey = key + '-th' + String(cellIndex)
              return h('th', { key: cellKey, style: S.mdTh }, inlineNodes(cell, cellKey))
            }))),
            h('tbody', { key: 'tbody' }, block.rows.map(function (row, rowIndex) {
              return h('tr', { key: key + '-tr' + String(rowIndex) }, row.map(function (cell, cellIndex) {
                var cellKey = key + '-td' + String(rowIndex) + '-' + String(cellIndex)
                return h('td', { key: cellKey, style: S.mdTd }, inlineNodes(cell, cellKey))
              }))
            })),
          ]))
      }
      return h('p', { key: key, style: S.mdParagraph, 'data-md-block': 'paragraph' }, inlineNodes(block.text, key))
    }

    /**
     * 一串块 → 元素数组。
     * @param {Array<object>} blocks 块。
     * @param {string} keyPrefix key 前缀。
     * @returns {Array<object>} 元素。
     */
    function renderMarkdownBlocks(blocks, keyPrefix) {
      var list = Array.isArray(blocks) ? blocks : []
      var out = []
      for (var index = 0; index < list.length; index += 1) {
        var node = renderMarkdownBlock(list[index], keyPrefix + '-b' + String(index))
        if (node !== null) out.push(node)
      }
      return out
    }

    /**
     * 已渲染节点的缓存:消息 id → { text, nodes }。
     *
     * 为什么要缓存:回复框每敲一个字都会重渲染整条串的消息列表,六十条消息每条都重新解析
     * Markdown 会明显卡顿。这里按消息 id 存一份,**正文变了(text 不同)就重解析**,
     * 同一个 id 的同一段正文直接复用上次的元素(React 允许复用元素对象,key 也不变)。
     */
    var markdownCache = Object.create(null)

    /** 缓存条目上限(超了整表清空:信箱一条串最多 60 条消息,清空代价很低)。 */
    var MARKDOWN_CACHE_LIMIT = 400

    /**
     * Markdown 正文 → React 元素数组(消息卡直接拿去当 children)。
     * @param {unknown} text 正文。
     * @param {string} [keyPrefix] React key 前缀。
     * @param {string} [cacheKey] 缓存键(消息 id);不传就不缓存。
     * @returns {Array<object>} 元素数组。
     */
    function renderMarkdown(text, keyPrefix, cacheKey) {
      var prefix = typeof keyPrefix === 'string' && keyPrefix.length > 0 ? keyPrefix : 'md'
      var source = typeof text === 'string' ? text : ''
      if (source.length === 0) return []
      if (typeof cacheKey === 'string' && cacheKey.length > 0) {
        var cached = markdownCache[cacheKey]
        if (cached !== undefined && cached.text === source) return cached.nodes
        var nodes = renderMarkdownBlocks(parseMarkdownBlocks(source), prefix)
        if (Object.keys(markdownCache).length >= MARKDOWN_CACHE_LIMIT) markdownCache = Object.create(null)
        markdownCache[cacheKey] = { text: source, nodes: nodes }
        return nodes
      }
      return renderMarkdownBlocks(parseMarkdownBlocks(source), prefix)
    }

    // ── 2026-12-14:消息区的 DOM 小工具(只在浏览器里有真节点;单测用假节点照样能跑) ──

    /**
     * 消息区里第 index 条消息的节点(renderMessage 会在每张消息卡上打 data-mailbox-message=序号)。
     * @param {object} node 消息区节点。
     * @param {number} index 下标。
     * @returns {object|null} 节点;没有真 DOM / 找不到都给 null。
     */
    function messageNodeOf(node, index) {
      if (node === null || node === undefined || typeof node.querySelector !== 'function') return null
      try {
        return node.querySelector('[data-mailbox-message="' + String(index) + '"]')
      } catch (error) {
        return null
      }
    }

    /**
     * 一个子元素相对**滚动内容顶部**的偏移(px)。
     *
     * 用 rect 差值 + scrollTop,不依赖 offsetParent 链(消息卡外面还套着几层 div);
     * 环境没有 rect(单测的假节点)时退回 offsetTop。
     * @param {object} node 滚动容器。
     * @param {object|null} element 子元素。
     * @returns {number} 偏移;拿不到几何给 -1。
     */
    function offsetInContent(node, element) {
      if (node === null || node === undefined || element === null || element === undefined) return -1
      if (typeof element.getBoundingClientRect === 'function' && typeof node.getBoundingClientRect === 'function') {
        var box = element.getBoundingClientRect()
        var frame = node.getBoundingClientRect()
        if (box !== null && box !== undefined && frame !== null && frame !== undefined) {
          var top = Number(box.top) - Number(frame.top) + Number(node.scrollTop)
          if (isFinite(top)) return top
        }
      }
      var fallback = Number(element.offsetTop)
      return isFinite(fallback) ? fallback : -1
    }

    // ── 2026-12-17:引用文本的纯函数(选区读取 / 引用块格式 / 浮层定位;单测直接喂数据与几何) ──

    /**
     * 把一段选中文本格式化成像 btw 那样的 Markdown 引用块:每行都加 `> ` 前缀(空行也保留成 `> `)。
     * 先统一 CRLF / CR → LF 并去掉整段首尾空白;正文内部的缩进、行尾空格与空行原样保留。
     * @param {string} text 选中的原文。
     * @returns {string} 引用块;空白输入给空串。
     */
    function formatQuoteBlock(text) {
      var raw = typeof text === 'string' ? text : ''
      var normalized = raw.replace(/\r\n?/gu, '\n').trim()
      if (normalized.length === 0) return ''
      return normalized.split('\n').map(function (line) { return '> ' + line }).join('\n')
    }

    /**
     * 把选中文本的引用块追加到回复草稿末尾(不覆盖已有文字,不自动发送)。
     * 语义照 btw 的草稿合并分支:已有非空草稿 → 去掉草稿尾部空白,隔一个空行接引用块,块尾再留一个空行;
     * 草稿为空/纯空白 → 引用块独占开头,块尾仍留一个空行,光标跟到最后一行后面可以直接继续写。
     * @param {string} draft 现有草稿。
     * @param {string} text 选中的原文。
     * @returns {string} 合并后的草稿;选中的是空白时原样返回草稿。
     */
    function appendQuoteToDraft(draft, text) {
      var current = typeof draft === 'string' ? draft : ''
      var block = formatQuoteBlock(text)
      if (block.length === 0) return current
      var kept = current.trimEnd()
      if (kept.length === 0) return block + '\n\n'
      return kept + '\n\n' + block + '\n\n'
    }

    /**
     * 从 Range 端点的容器节点找到它所在的元素(Text 节点取父元素)。
     * @param {Node|object|null} node 端点容器。
     * @returns {Element|object|null} 元素节点;拿不到给 null。
     */
    function quoteElementOf(node) {
      if (node === null || node === undefined || typeof node !== 'object') return null
      if (node.nodeType === 1) return node
      var parent = node.parentElement
      if (parent === null || parent === undefined) parent = node.parentNode
      return parent !== null && parent !== undefined && parent.nodeType === 1 ? parent : null
    }

    /**
     * 读当前浏览器选区里、属于**同一条消息正文**的一段非空文本与它的视口矩形。
     * 只认消息卡正文容器 `[data-mailbox-message-text]`(用户 / 模型消息的 Markdown 正文):
     *   · 起点与终点必须在同一个正文容器里(跨消息、从标题拖进来、在回复框或搜索框里选区都不算);
     *   · 该容器必须在当前串的消息滚动容器里(别的页签 / 表单 / 列表里的文字一律不接管);
     *   · 文本用浏览器选区自己的 toString(),只去掉首尾空白;交给 formatQuoteBlock 时再统一换行。
     * @param {object|null} messagesNode 当前串的消息滚动容器(带 contains)。
     * @param {object} [docOverride] 仅单测注入假 document;浏览器里不传,用全局 document。
     * @returns {{text: string, rect: {left: number, top: number, right: number, bottom: number, width: number, height: number}}|null} 选区;不合规给 null。
     */
    function readMessageQuoteSelection(messagesNode, docOverride) {
      if (messagesNode === null || messagesNode === undefined) return null
      var doc = docOverride !== undefined && docOverride !== null
        ? docOverride
        : (typeof document !== 'undefined' ? document : null)
      if (doc === null || doc === undefined) return null
      var selection = null
      try { selection = typeof doc.getSelection === 'function' ? doc.getSelection() : null } catch (error) { selection = null }
      if ((selection === null || selection === undefined) && typeof window !== 'undefined' && window !== null && typeof window.getSelection === 'function') {
        try { selection = window.getSelection() } catch (error) { selection = null }
      }
      if (selection === null || selection === undefined) return null
      if (selection.isCollapsed === true || selection.rangeCount !== 1) return null
      var range = null
      try { range = typeof selection.getRangeAt === 'function' ? selection.getRangeAt(0) : null } catch (error) { range = null }
      if (range === null || range === undefined) return null
      var startHost = quoteElementOf(range.startContainer)
      var endHost = quoteElementOf(range.endContainer)
      var nearestText = function (element) {
        return element !== null && element !== undefined && typeof element.closest === 'function'
          ? element.closest('[data-mailbox-message-text]')
          : null
      }
      var startBox = nearestText(startHost)
      var endBox = nearestText(endHost)
      if (startBox === null || startBox === undefined || endBox === null || endBox === undefined || startBox !== endBox) return null
      if (typeof messagesNode.contains !== 'function' || messagesNode.contains(startBox) !== true) return null
      var raw = ''
      try { raw = String(selection.toString()) } catch (error) { raw = '' }
      var text = raw.trim()
      if (text.length === 0) return null
      var box = null
      try { box = typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null } catch (error) { box = null }
      if (box === null || box === undefined) return null
      var pick = function (value) { var num = Number(value); return isFinite(num) ? num : 0 }
      var left = pick(box.left)
      var top = pick(box.top)
      var width = pick(box.width)
      var height = pick(box.height)
      var rightRaw = Number(box.right)
      var bottomRaw = Number(box.bottom)
      var right = isFinite(rightRaw) ? rightRaw : left + width
      var bottom = isFinite(bottomRaw) ? bottomRaw : top + height
      return {
        text: text,
        rect: { left: left, top: top, right: right, bottom: bottom, width: isFinite(Number(box.width)) ? width : Math.max(0, right - left), height: isFinite(Number(box.height)) ? height : Math.max(0, bottom - top) },
      }
    }

    /**
     * 算「引用文本」按钮的 fixed 视口坐标:水平对选区居中;优先在选区上方,上方放不下翻到下方;
     * 四边都夹在视口内(留 margin),所以窄窗口 / 贴近屏幕边缘都不会跑出屏,也不压住选中的那几行。
     * @param {{left: number, top: number, right: number, bottom: number}} rect 选区在视口里的矩形(Range.getBoundingClientRect)。
     * @param {{width: number, height: number}} viewport 视口宽高(window.innerWidth / innerHeight)。
     * @param {{width?: number, height?: number, gap?: number, margin?: number}} [options] 按钮宽高 / 与选区的间距 / 视口留白。
     * @returns {{left: number, top: number, placement: string}} 建议坐标(px,取整)与在上方还是下方。
     */
    function quoteMenuPosition(rect, viewport, options) {
      var size = options !== null && options !== undefined ? options : {}
      var pickSize = function (value, fallback) { var num = Number(value); return isFinite(num) && num > 0 ? num : fallback }
      var width = pickSize(size.width, QUOTE_MENU_WIDTH)
      var height = pickSize(size.height, QUOTE_MENU_HEIGHT)
      var gap = pickSize(size.gap, QUOTE_MENU_GAP)
      var margin = pickSize(size.margin, QUOTE_MENU_MARGIN)
      var box = rect !== null && rect !== undefined ? rect : {}
      var num = function (value) { var n = Number(value); return isFinite(n) ? n : 0 }
      var rLeft = num(box.left)
      var rTop = num(box.top)
      var rRight = isFinite(Number(box.right)) ? Number(box.right) : rLeft + Math.max(0, num(box.width))
      var rBottom = isFinite(Number(box.bottom)) ? Number(box.bottom) : rTop + Math.max(0, num(box.height))
      var view = viewport !== null && viewport !== undefined ? viewport : {}
      var vw = Number(view.width)
      var vh = Number(view.height)
      if (!isFinite(vw) || vw <= 0) vw = width + margin * 2
      if (!isFinite(vh) || vh <= 0) vh = height + margin * 2
      var maxLeft = Math.max(margin, vw - width - margin)
      var maxTop = Math.max(margin, vh - height - margin)
      var centered = rLeft + (rRight - rLeft) / 2 - width / 2
      var left = Math.min(Math.max(centered, margin), maxLeft)
      var aboveTop = rTop - gap - height
      var belowTop = rBottom + gap
      var placement = 'above'
      var top = aboveTop
      if (aboveTop < margin) {
        if (belowTop <= maxTop) {
          placement = 'below'
          top = belowTop
        } else {
          // 上下都放不下一整颗按钮(超高选区 / 极矮视口):选空间更大的一侧,再夹进视口留白里
          var spaceAbove = rTop - gap - margin
          var spaceBelow = vh - margin - gap - rBottom
          if (spaceBelow > spaceAbove) { placement = 'below'; top = belowTop } else { placement = 'above'; top = aboveTop }
        }
      }
      top = Math.min(Math.max(top, margin), maxTop)
      return { left: Math.round(left), top: Math.round(top), placement: placement }
    }

    function MailboxPage(props) {
      var view = typeof props.useProjection === 'function' ? props.useProjection(PROJECTION_KEY) : undefined
      var sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      var projectionThreads = view !== null && view !== undefined && Array.isArray(view.threads) ? view.threads : []
      var projectionSig = signatureOf(projectionThreads)
      // 2026-12-15:视图记忆只在首次挂载读一次(localStorage);之后每次用户动作顺手写回。
      // state 仍拆成校验 / 防抖 / 筛选 / 选中各自的老格子,初始值来自同一份记忆。
      var bootViewState = react.useState(function () { return readViewMemory(sessionId) })
      var bootView = bootViewState[0]

      // Hooks 必须无条件、按固定顺序调用(早返回放在所有 hook 之后,否则投影一变就破坏 hook 顺序)。
      var narrowState = react.useState(isNarrowViewport)
      var narrow = narrowState[0]
      var setNarrow = narrowState[1]

      var queryState = react.useState(function () { return bootView.query })
      var query = queryState[0]
      var setQuery = queryState[1]
      var debouncedState = react.useState(function () { return bootView.query })
      var debouncedQuery = debouncedState[0]
      var setDebouncedQuery = debouncedState[1]

      var scopeState = react.useState(function () { return bootView.scope })
      var scope = scopeState[0]
      var setScope = scopeState[1]

      // 2026-12-13:左栏各组的折叠状态(未读组 / 一天内默认展开,七天内 / 更久之前默认折叠)。
      // state 里带 sessionId:切会话时下面那段逻辑换成新会话的记忆;没记忆就回默认值。
      var groupState = react.useState(function () {
        return { sessionId: sessionId, collapsed: readGroupCollapse(sessionId) }
      })
      var storedGroupState = groupState[0]
      var setGroupState = groupState[1]
      var groupCollapsed = storedGroupState !== null && storedGroupState !== undefined && storedGroupState.sessionId === sessionId
        ? storedGroupState.collapsed
        : readGroupCollapse(sessionId)

      // 2026-12-13:未读 —— 已读位置表按会话记在 localStorage;state 里带 sessionId,切会话跟着换。
      var readState = react.useState(function () {
        return { sessionId: sessionId, marks: readReadMarks(sessionId) }
      })
      var storedRead = readState[0]
      var setReadState = readState[1]
      var readMarks = storedRead !== null && storedRead !== undefined && storedRead.sessionId === sessionId
        ? storedRead.marks
        : readReadMarks(sessionId)

      var selectedState = react.useState(function () { return bootView.threadId })
      var selectedId = selectedState[0]
      var setSelectedId = selectedState[1]
      // 2026-12-14(用户实测反馈:「点标为未读,切到别的页面再回来,点开还是末尾」):
      // 「打开」要能被**再点一次同一行**触发。只认 selectedId 变化的话,宿主若把本页留在内存里
      // (切页签没卸载),再点同一行 setSelectedId 是同一个值 → 不重渲染 → 定位 effect 根本不跑。
      // 每点一行就把这个计数 +1,并进定位 effect 的依赖:点一次 = 一次明确的「打开」。
      var openTickState = react.useState(0)
      var openTick = openTickState[0]
      var setOpenTick = openTickState[1]

      // 本地乐观回执:写完立刻显示,等宿主投影帧真的变了再让位给投影。
      // { baseSig, threads } —— baseSig 是写之前那一刻的投影指纹;指纹一变就丢弃这份回执。
      var optimisticState = react.useState(null)
      var optimistic = optimisticState[0]
      var setOptimistic = optimisticState[1]

      var formState = react.useState(function () { return readDraft(sessionId) })
      var formStored = formState[0]
      var setFormState = formState[1]
      var form = formStored !== null && formStored !== undefined && formStored.sessionId === sessionId
        ? formStored
        : emptyDraft(sessionId)

      var replyState = react.useState({ threadId: '', text: '' })
      var reply = replyState[0]
      var setReply = replyState[1]

      // 2026-12-17:「引用文本」浮层。null = 没显示;显示时带 { sessionId, threadId, text, left, top, placement }。
      // text 在 mouseup 那一刻就从选区固定下来(之后点按钮时即使拖选高亮没了,引用内容也不会丢)。
      // quoteHot 只是按钮的悬停 / 键盘聚焦反馈(内联样式写不了 :hover,用两个布尔状态切换底色与描边)。
      var quoteMenuState = react.useState(null)
      var quoteMenu = quoteMenuState[0]
      var setQuoteMenu = quoteMenuState[1]
      var quoteHotState = react.useState(false)
      var quoteHot = quoteHotState[0]
      var setQuoteHot = quoteHotState[1]

      // 2026-12-09:图片草稿 —— state 里带上桶键,并同步写模块级缓存;切页签(组件卸载)回来还在。
      // 回复图片按「会话 + 串」分桶:以前只有一份 state,换串后上一串贴的图会跟着跑到新串里。
      var formImagesState = react.useState(function () {
        return { key: formImagesKeyOf(sessionId), list: readDraftImages(formImagesKeyOf(sessionId)) }
      })
      var storedFormImages = formImagesState[0]
      var formImages = storedFormImages !== null && storedFormImages !== undefined
        && storedFormImages.key === formImagesKeyOf(sessionId)
        ? storedFormImages.list
        : readDraftImages(formImagesKeyOf(sessionId))
      /**
       * 改新串表单的图片:先落缓存再 setState(两处同源)。
       * @param {Array<object>} list 新图片清单。
       * @returns {void}
       */
      var setFormImages = function (list) {
        var next = Array.isArray(list) ? list : []
        writeDraftImages(formImagesKeyOf(sessionId), next)
        formImagesState[1]({ key: formImagesKeyOf(sessionId), list: next })
      }

      var replyImagesState = react.useState(function () {
        return { key: replyImagesKeyOf(sessionId, selectedId), list: readDraftImages(replyImagesKeyOf(sessionId, selectedId)) }
      })
      var storedReplyImages = replyImagesState[0]
      var replyImagesBucket = replyImagesKeyOf(sessionId, selectedId)
      var replyImages = storedReplyImages !== null && storedReplyImages !== undefined && storedReplyImages.key === replyImagesBucket
        ? storedReplyImages.list
        : readDraftImages(replyImagesBucket)
      /**
       * 改当前串的回复图片(按会话 + 串落缓存,换串 / 切页签都不会串)。
       * @param {Array<object>} list 新图片清单。
       * @returns {void}
       */
      var setReplyImages = function (list) {
        var next = Array.isArray(list) ? list : []
        writeDraftImages(replyImagesBucket, next)
        replyImagesState[1]({ key: replyImagesBucket, list: next })
      }

      // 2026-12-09:回复框「展开」—— 输入框向上长满右半边,消息列表被压缩。
      // 状态里带 threadId:换一条串自动回收起态(不需要额外的复位 effect)。
      var replyExpandedState = react.useState({ threadId: '', open: false })
      var replyExpandedStored = replyExpandedState[0]
      var setReplyExpandedState = replyExpandedState[1]
      var replyExpanded = replyExpandedStored !== null && replyExpandedStored !== undefined
        && replyExpandedStored.threadId === selectedId && replyExpandedStored.open === true

      var lightboxState = react.useState(null)
      var lightbox = lightboxState[0]
      var setLightbox = lightboxState[1]

      var statusState = react.useState({ error: '', flash: '' })
      var status = statusState[0]
      var setStatus = statusState[1]

      var busyState = react.useState(false)
      var busy = busyState[0]
      var setBusy = busyState[1]

      var messagesRef = react.useRef === undefined ? { current: null } : react.useRef(null)
      // 2026-12-17:回复输入框的 DOM 引用(收起态与展开态是两颗 textarea,但任一时刻只挂载其中一颗;两边都挂这个 ref)。
      // 初值用 0 而不是 null / undefined:既有单测按「唯一 null / undefined 初值的 ref」认消息区与左栏目录,不能混进去。
      var replyInputRef = react.useRef === undefined ? { current: 0 } : react.useRef(0)
      // 2026-12-17:插入引用后待落的光标位置。{ active, end, threadId, sessionId }。
      // 受控 textarea 的 value 要等这一轮 state 提交后才变长,所以先在 click 里立刻 focus,提交后的 effect 再把光标放到末尾。
      var quoteCaretRef = react.useRef === undefined
        ? { current: { active: false, end: 0, threadId: '', sessionId: '' } }
        : react.useRef({ active: false, end: 0, threadId: '', sessionId: '' })
      // 2026-12-13:当前打开串「已经看到哪条消息」。只在这个坐标变化(真来了新消息)时才自动记已读,
      // 别的投影帧不能把用户手动按下的「标为未读」冲掉。
      var seenRef = react.useRef === undefined ? { current: '' } : react.useRef('')
      // 2026-12-14:消息区**此刻是不是贴着底部**(打开串时定一次,之后由 onScroll 维护)。
      // 投影更新只在贴底时跟随到底;否则保持用户的位置(刚定位到未读开头的人不该被拽走)。
      var atBottomRef = react.useRef === undefined ? { current: true } : react.useRef(true)
      // 2026-12-14:打开某条串那一刻算出的「第一条未读」下标。
      // 必须在**点击那一刻**记下来:点串会立刻把它标已读(renderRow → markThreadRead),
      // 等重渲染时未读已经清零,再算就永远是 -1 了。初值刻意不是 null(单测按「唯一 null 引用」认消息区)。
      var openAnchorRef = react.useRef === undefined
        ? { current: { threadId: '', index: -1 } }
        : react.useRef({ threadId: '', index: -1 })

      // 2026-12-15:视图记忆带回来的选中不是「用户点开」:只立已读基线,不写已读表。
      // 用户真的再点那条串(或发新串自动选中)时置空,之后按原逻辑记已读。
      var restoredOpenRef = react.useRef === undefined
        ? { current: bootView.threadId }
        : react.useRef(bootView.threadId)
      // 滚动恢复的待办:current 先给 undefined 再补对象 —— 不能给 null 初值(单测按 null 初值认消息区 ref)。
      var restoreScrollRef = react.useRef === undefined ? { current: undefined } : react.useRef(undefined)
      var listRestoreRef = react.useRef === undefined ? { current: undefined } : react.useRef(undefined)
      var listRef = react.useRef === undefined ? { current: undefined } : react.useRef(undefined)
      if (restoreScrollRef.current === undefined) {
        restoreScrollRef.current = {
          sessionId: sessionId,
          threadId: bootView.threadId,
          scrollTop: bootView.scrollTop,
          pending: bootView.threadId.length > 0 && bootView.scrollTop >= 0,
          applied: false,
          suppressSig: null,
        }
      }
      if (listRestoreRef.current === undefined) {
        listRestoreRef.current = { sessionId: sessionId, top: bootView.listScrollTop, pending: true }
      }

      // 窄屏跟随窗口宽度
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          if (typeof window === 'undefined' || window === null || typeof window.addEventListener !== 'function') return undefined
          var onResize = function () { setNarrow(isNarrowViewport()) }
          window.addEventListener('resize', onResize)
          return function () { window.removeEventListener('resize', onResize) }
        }, [])
      }

      // 搜索防抖
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          if (typeof window === 'undefined' || window === null || typeof window.setTimeout !== 'function') {
            setDebouncedQuery(query)
            return undefined
          }
          var timer = window.setTimeout(function () { setDebouncedQuery(query) }, SEARCH_DEBOUNCE_MS)
          return function () { window.clearTimeout(timer) }
        }, [query])
      }

      // 收到新消息时把消息区滚到底(最新一条在底部,邮件客户端同一直觉)—— 但**只在原本就贴着底部**时跟。
      // 2026-12-14(用户:「用户已经在串里、来了新消息:不要跳走」):刚被定位到「第一条未读开头」的人,
      // 或者正往上翻旧消息的人,不该被这一帧投影拽回底部。
      // 「打开串」的首次定位不归这里管(见下面那个只认 selectedId 的 effect),这里只认投影变化。
      // 2026-12-15:切回来自本地视图记忆的滚动位置(消息区 + 左栏目录)。不写依赖数组:
      // 只在 pending 的那一次动手;ref 由 React 在渲染后填上,晚到的节点 / 晚到的投影也能补上。
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          var restore = restoreScrollRef.current
          if (restore !== null && restore !== undefined && restore.pending === true
            && restore.sessionId === sessionId && restore.threadId === selectedId && detail !== null) {
            var restoredNode = messagesRef.current
            if (restoredNode !== null && restoredNode !== undefined) {
              restoredNode.scrollTop = restore.scrollTop
              var restoredTop = Number(restoredNode.scrollTop)
              if (!Number.isFinite(restoredTop)) restoredTop = restore.scrollTop
              restore.pending = false
              restore.applied = true
              // 这一次投影帧由恢复位置接管,不跟底部;之后的投影再按 atBottomRef 走老逻辑。
              restore.suppressSig = projectionSig
              atBottomRef.current = nearBottomOf({
                scrollTop: restoredTop,
                scrollHeight: Number(restoredNode.scrollHeight) || 0,
                clientHeight: Number(restoredNode.clientHeight) || 0,
              })
            }
          }
          var pendingList = listRestoreRef.current
          if (pendingList !== null && pendingList !== undefined && pendingList.pending === true
            && pendingList.sessionId === sessionId) {
            var listNode = listRef.current
            if (listNode !== null && listNode !== undefined) {
              // 0 也要写:换会话时 DOM 可能还是同一棵,必须把上个会话的滚动位置清回 0。
              listNode.scrollTop = pendingList.top
              pendingList.pending = false
            }
          }
        })
      }

      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          if (selectedId.length === 0) return
          // 从记忆恢复的那一帧不把用户按原位置放好的视口拽到底;之后的投影变化按下面的老逻辑走。
          var restore = restoreScrollRef.current
          if (restore !== null && restore !== undefined && restore.applied === true
            && restore.sessionId === sessionId && restore.threadId === selectedId) {
            if (restore.suppressSig === projectionSig) {
              restore.suppressSig = null
              return
            }
            restore.suppressSig = null
          }
          if (atBottomRef.current !== true) return
          var node = messagesRef.current
          if (node === null || node === undefined) return
          node.scrollTop = node.scrollHeight
          // 跟随到底之后把新位置也记下来:下次切回来仍贴底,新消息继续跟。
          rememberThreadScroll(sessionId, selectedId, node.scrollTop)
        }, [projectionSig])
      }

      // 切会话:换草稿、换到新会话自己的视图记忆、清回执
      var lastSessionRef = react.useRef === undefined ? { current: sessionId } : react.useRef(sessionId)
      if (lastSessionRef.current !== sessionId) {
        lastSessionRef.current = sessionId
        var switchedView = readViewMemory(sessionId)
        setFormState(readDraft(sessionId))
        setReply({ threadId: '', text: '' })
        setSelectedId(switchedView.threadId)
        setScope(switchedView.scope)
        setQuery(switchedView.query)
        setDebouncedQuery(switchedView.query)
        setOptimistic(null)
        setStatus({ error: '', flash: '' })
        // 2026-12-13:换会话 = 换一批串,折叠记忆也跟着换(不同会话互不影响)
        setGroupState({ sessionId: sessionId, collapsed: readGroupCollapse(sessionId) })
        // 2026-12-13:未读也按会话隔离
        setReadState({ sessionId: sessionId, marks: readReadMarks(sessionId) })
        // 2026-12-15:视图记忆 / 滚动恢复 / 已读基线也按会话隔离
        seenRef.current = ''
        atBottomRef.current = true
        restoredOpenRef.current = switchedView.threadId
        restoreScrollRef.current = {
          sessionId: sessionId,
          threadId: switchedView.threadId,
          scrollTop: switchedView.scrollTop,
          pending: switchedView.threadId.length > 0 && switchedView.scrollTop >= 0,
          applied: false,
          suppressSig: null,
        }
        listRestoreRef.current = { sessionId: sessionId, top: switchedView.listScrollTop, pending: true }
      }

      var threads = optimistic !== null && optimistic.baseSig === projectionSig ? optimistic.threads : projectionThreads
      var counts = summarizeThreads(threads)
      var found = filterThreads(threads, { query: debouncedQuery, scope: scope })
      // 2026-12-13:未读表。第一次见到的串先按「此刻的最后一条消息」补成已读(见 seedReadMarks),
      // 之后模型再回才算未读 —— 这样升级后不会整页爆红。
      // 2026-12-14:未读表必须**先算**:分组要按「这条串有没有未读」把它分流进置顶的未读组。
      var seeded = seedReadMarks(threads, readMarks)
      var unread = unreadOfThreads(threads, seeded.marks)
      // 2026-12-13:先按状态 / 搜索词过滤,再分组(空组由 groupThreadEntries 丢掉)。
      // 2026-12-14:置顶的「未读」组排在最前,进了未读组的串**不再出现在三个时间组里**。
      // searching 期间各组一律展开:命中藏在折叠组里,用户会以为没搜到。
      var searching = debouncedQuery.trim().length > 0
      var groups = groupThreadEntries(found.entries, { now: Date.now(), unreadByThread: unread.byThread })
      var selected = null
      for (var index = 0; index < threads.length; index += 1) {
        if (threads[index] !== null && threads[index] !== undefined && threads[index].id === selectedId) {
          selected = threads[index]
          break
        }
      }
      // 选中的串被筛掉了 / 不存在了:宽屏仍然显示它(用户刚点的),但没有就不显示
      var detail = selected

      // 2026-12-14(用户:「改信箱插件,点开未读的时候,初始视口在回复开始的地方」):
      // **打开**一条串时定一次位 —— 有未读就停在第一条未读的开头(顶部对齐,留 SCROLL_TOP_MARGIN),
      // 没有未读就滚到底部(原行为)。只在 selectedId 变的那一帧跑:之后每来一帧投影(新消息)
      // 都不重新定位,免得把正在读的人拽走;「跟着底部」交给上面那个只认投影的 effect。
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          if (selectedId.length === 0) return undefined
          // 2026-12-15:选中的串是上次留下的、正等着恢复滚动位置 → 这一次「打开」定位让位给恢复 effect。
          var restore = restoreScrollRef.current
          if (restore !== null && restore !== undefined && restore.sessionId === sessionId
            && restore.threadId === selectedId && (restore.pending === true || restore.applied === true)) {
            return undefined
          }
          var node = messagesRef.current
          // 没有真节点(单测环境 / 还没挂载):跳过。定位算法本身是纯函数 scrollTargetOf,另有单测。
          if (node === null || node === undefined) return undefined
          var recorded = openAnchorRef.current
          // 不是点左栏那一行打开的(比如刚建完新串自动选中):退回按当前已读坐标现算
          var index = recorded !== null && recorded !== undefined && recorded.threadId === selectedId
            ? recorded.index
            : openAnchorOf(detail, normalizeMark(seeded.marks[String(selectedId)])).index
          var anchor = index < 0 ? null : messageNodeOf(node, index)
          var win = typeof window === 'undefined' ? null : window
          var alive = true
          var applied = -1
          var watched = []
          var timer = null
          /**
           * 按**当前布局**算一次目标位置并写进 scrollTop。
           * 算出来与上次写进去的一样就什么都不做 —— 说明布局没变(或者用户自己滚过),不去打断。
           * @returns {void}
           */
          var settle = function () {
            if (alive !== true) return
            // 上一次写完之后用户自己滚过(位置对不上)→ 立刻收手,后面的校正一个都别再抢
            if (applied >= 0 && Math.abs(Number(node.scrollTop) - applied) > 2) {
              alive = false
              return
            }
            var plan = scrollTargetOf({
              anchorTop: anchor === null ? -1 : offsetInContent(node, anchor),
              scrollHeight: node.scrollHeight,
              clientHeight: node.clientHeight,
              margin: SCROLL_TOP_MARGIN,
            })
            if (applied >= 0 && Math.abs(plan.top - applied) < 1) return
            node.scrollTop = plan.top
            applied = plan.top
            // 定位结果也是「上次停在哪」:切页签回来照着它恢复(不会退回顶部 / 底部)。
            rememberThreadScroll(sessionId, selectedId, plan.top)
            atBottomRef.current = nearBottomOf({
              scrollTop: plan.top,
              scrollHeight: node.scrollHeight,
              clientHeight: node.clientHeight,
            })
          }
          settle()
          // 消息列表是**同一帧先渲染再量高度**的:这一帧可能还没量完(字体 / 布局),下一帧再校一次。
          if (win !== null && typeof win.requestAnimationFrame === 'function') {
            win.requestAnimationFrame(function () { settle() })
          } else if (win !== null && typeof win.setTimeout === 'function') {
            win.setTimeout(function () { settle() }, 0)
          }
          // 图片这类**后加载**内容会把上面的高度撑开(代码块的高度在 React 渲染时就已经定了,不在此列):
          // 听着它们的 load 再校一次;SCROLL_SETTLE_MS 之后收手,免得用户已经开始读还被扯动。
          if (typeof node.querySelectorAll === 'function') {
            var images = node.querySelectorAll('img')
            for (var cursor = 0; cursor < (images === null || images === undefined ? 0 : images.length); cursor += 1) {
              var image = images[cursor]
              if (image === null || image === undefined || image.complete === true) continue
              if (typeof image.addEventListener !== 'function') continue
              image.addEventListener('load', settle)
              watched.push(image)
            }
          }
          if (win !== null && typeof win.setTimeout === 'function') {
            timer = win.setTimeout(function () {
              alive = false
              for (var at2 = 0; at2 < watched.length; at2 += 1) {
                if (typeof watched[at2].removeEventListener === 'function') watched[at2].removeEventListener('load', settle)
              }
            }, SCROLL_SETTLE_MS)
          }
          return function () {
            alive = false
            if (timer !== null && win !== null && typeof win.clearTimeout === 'function') win.clearTimeout(timer)
            for (var at3 = 0; at3 < watched.length; at3 += 1) {
              if (typeof watched[at3].removeEventListener === 'function') watched[at3].removeEventListener('load', settle)
            }
          }
        }, [selectedId, openTick, sessionId])
      }

      // 2026-12-13:补出来的已读位置落盘(写不进 localStorage 也不影响本页显示)。
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          if (seeded.changed !== true) return
          writeReadMarks(sessionId, seeded.marks)
          setReadState({ sessionId: sessionId, marks: seeded.marks })
        }, [projectionSig, sessionId])
      }

      // 2026-12-13:用户**真打开**一条串 → 把它的最后一条消息记为已读。
      // 只在「选中的串换了」或「这条串的最后一条消息变了」时动手 —— 别的投影帧不能把
      // 用户刚按下的「标为未读」冲掉。切页签(组件卸载)不会走到这里,所以未读数不会清零。
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          if (selectedId.length === 0) return
          var opened = null
          for (var cursor = 0; cursor < threads.length; cursor += 1) {
            if (threads[cursor] !== null && threads[cursor] !== undefined && threads[cursor].id === selectedId) {
              opened = threads[cursor]
              break
            }
          }
          if (opened === null) return
          var last = lastMessageOf(opened)
          var seenKey = String(selectedId) + '|' + (last === undefined ? '' : String(last.id))
          if (seenRef.current === seenKey) return
          // 2026-12-15:从本地记忆恢复出来的选中不是一次新的「打开」:只把当前看到的最后一条
          // 记为基线(之后来新消息仍照常自动已读),不调用 markThreadRead —— 否则切走前手动按下的
          // 「标为未读」会在切回来的一瞬间被冲掉,未读数凭空少掉。
          if (restoredOpenRef.current === selectedId) {
            restoredOpenRef.current = ''
            seenRef.current = seenKey
            return
          }
          seenRef.current = seenKey
          markThreadRead(opened)
        }, [selectedId, projectionSig, sessionId])
      }

      // 2026-12-10:「写新串」的表单住在右栏。表单开着就优先占右栏 —— 用户刚点了「写新串」,
      // 要看的就是它;提交成功 / 左栏入口收起 / 丢弃草稿之后自动让位给串详情或空状态。
      var formOpen = form.open === true
      // 窄屏:表单也当成一屏,单栏时和「列表 / 详情」三选一
      var showList = narrow ? detail === null && formOpen !== true : true
      var showDetail = narrow ? detail !== null || formOpen : true

      // ── 2026-12-17:引用文本 —— 选区监听、浮层定位、插入后的聚焦与光标 ─────────────────────────
      var quoteThreadId = detail === null || detail === undefined ? '' : String(detail.id)

      // 插入引用后的收尾:等这一轮受控 textarea 的 value 提交到 DOM 之后(focus 已先做过一次),
      // 再把光标放到末尾并滚到可见处,用户可以紧接着在引用块下面的空行打字。
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          var pending = quoteCaretRef.current
          if (pending === null || pending === undefined || pending.active !== true) return
          if (pending.sessionId !== sessionId || pending.threadId !== selectedId) { pending.active = false; return }
          var node = replyInputRef.current
          if (node === null || node === undefined || typeof node !== 'object') return
          pending.active = false
          if (typeof node.focus === 'function') {
            try { node.focus({ preventScroll: true }) } catch (error) { try { node.focus() } catch (ignored) { /* 聚焦失败不影响草稿已写入 */ } }
          }
          var length = typeof node.value === 'string' ? node.value.length : Number(pending.end)
          if (!isFinite(length) || length < 0) length = 0
          var end = Math.min(Number(pending.end) >= 0 ? Number(pending.end) : length, length)
          if (typeof node.setSelectionRange === 'function') {
            try { node.setSelectionRange(end, end) } catch (error) { /* 某些输入类型不支持选区,忽略 */ }
          }
          if (typeof node.scrollHeight === 'number') node.scrollTop = node.scrollHeight
        }, [reply.threadId, reply.text, selectedId, replyExpanded])
      }

      // 选区监听只在这一页真的有打开着的串、且没开新串表单 / 没在发送 / 没展开成全屏编辑器时挂钩。
      // 依赖里任何一项变了都先清掉旧浮层(换串、点发送、点展开、切会话之后旧选区一律作废);
      // 监听全是 document / window 级的被动观察:不 preventDefault、不 stopPropagation,原消息里的链接、
      // 缩略图、串行点击照常收到事件。只有浮层按钮自己才拦 mousedown / click(见 renderDetailPane 末尾)。
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          setQuoteMenu(null)
          setQuoteHot(false)
          if (detail === null || detail === undefined || formOpen === true || busy === true || replyExpanded === true) return undefined
          var doc = typeof document === 'undefined' ? null : document
          var win = typeof window === 'undefined' ? null : window
          if (doc === null || typeof doc.addEventListener !== 'function') return undefined
          var hide = function () { setQuoteMenu(null); setQuoteHot(false) }
          var place = function (picked) {
            var width = win !== null && win !== undefined ? Number(win.innerWidth) : NaN
            var height = win !== null && win !== undefined ? Number(win.innerHeight) : NaN
            if (!isFinite(width) || width <= 0 || !isFinite(height) || height <= 0) return null
            return quoteMenuPosition(picked.rect, { width: width, height: height })
          }
          var sync = function () {
            var picked = readMessageQuoteSelection(messagesRef.current)
            if (picked === null) { hide(); return }
            var spot = place(picked)
            if (spot === null) { hide(); return }
            setQuoteHot(false)
            setQuoteMenu({ sessionId: sessionId, threadId: quoteThreadId, text: picked.text, left: spot.left, top: spot.top, placement: spot.placement })
          }
          var isMenuTarget = function (target) {
            if (target === null || target === undefined) return false
            var el = target.nodeType === 1 ? target : (target.parentElement || null)
            return el !== null && el !== undefined && typeof el.closest === 'function' && el.closest('[data-mailbox-quote-button]') !== null
          }
          // 鼠标按下时记一笔「这次手势从哪开始」(只认按在当前串消息正文里的左键):
          //   · 松开时只有真的在划选(移动过 / 双击·三击 / Shift 扩选)才重新浮出按钮;
          //   · 单击任何地方 —— 包括消息里的链接、缩略图、串行、展开 / 发送、回复框 —— 都只收起、绝不把旧选区再翻出来。
          // 这样选区按钮不会干扰原消息上的其它点击,点别处之后按钮一定消失。
          var pressOrigin = null
          // 鼠标左键松开 / 触摸抬手:此刻选区已定型,读一次并浮出按钮。点在浮层按钮自己身上时不动(交给 click)。
          var onMouseUp = function (event) {
            if (event !== null && event !== undefined && typeof event.button === 'number' && event.button !== 0) return
            if (event !== null && event !== undefined && isMenuTarget(event.target)) return
            var origin = pressOrigin
            pressOrigin = null
            if (origin === null || origin === undefined) return
            if (origin.sessionId !== sessionId || origin.threadId !== quoteThreadId) return
            var dx = Math.abs(Number(event !== null && event !== undefined ? event.clientX : NaN) - origin.x)
            var dy = Math.abs(Number(event !== null && event !== undefined ? event.clientY : NaN) - origin.y)
            var dragged = (dx > 3 || dy > 3)
            var multi = event !== null && event !== undefined && Number(event.detail) >= 2
            if (dragged !== true && multi !== true && origin.shift !== true) return
            sync()
          }
          var onTouchEnd = function (event) {
            if (event !== null && event !== undefined && isMenuTarget(event.target)) return
            sync()
          }
          // 键盘扩选(Shift+方向 / Shift+Home·End / Ctrl+A)也认;但焦点在输入框里时不抢 ——
          // 回复框里按 Shift+方向键是在选输入框自己的字,不能把旧的正文选区翻出来。
          var onKeyUp = function (event) {
            if (event === null || event === undefined) return
            var key = String(event.key || '')
            var selecting = event.shiftKey === true || key === 'Shift' || (event.ctrlKey === true && (key === 'a' || key === 'A'))
            if (selecting !== true) return
            var target = event.target
            if (target !== null && target !== undefined) {
              var el = target.nodeType === 1 ? target : (target.parentElement || null)
              if (el !== null && el !== undefined && typeof el.closest === 'function' && el.closest('textarea, input, [contenteditable="true"], [contenteditable=""]') !== null) { hide(); return }
            }
            var active = doc.activeElement
            if (active !== null && active !== undefined && typeof active.closest === 'function' && active.closest('textarea, input, [contenteditable="true"], [contenteditable=""]') !== null) { hide(); return }
            sync()
          }
          // 选区被浏览器清掉 / 不再是同一条消息正文 → 立刻收起。仍然合法时只刷新已显示的浮层(触屏拖把手会用到),
          // 不在这里负责「从无到有」:拖选过程中反复 selectionchange 不该让按钮追着鼠标跑,浮出只认 mouseup / touchend / keyup。
          var onSelectionChange = function () {
            var picked = readMessageQuoteSelection(messagesRef.current)
            if (picked === null) { hide(); return }
            var spot = place(picked)
            if (spot === null) { hide(); return }
            setQuoteMenu(function (previous) {
              if (previous === null || previous === undefined) return previous
              if (previous.sessionId !== sessionId || previous.threadId !== quoteThreadId) return previous
              if (previous.text === picked.text && previous.left === spot.left && previous.top === spot.top) return previous
              return { sessionId: sessionId, threadId: quoteThreadId, text: picked.text, left: spot.left, top: spot.top, placement: spot.placement }
            })
          }
          // 点到浮层以外的任何地方 / 列表或页面滚动 / 改窗口大小 / 失焦 / 隐藏页签 / Esc:收起。
          // 这些监听都不拦默认行为 —— 点串行、点链接、点缩略图、点输入框全都照常生效。
          var onMouseDown = function (event) {
            pressOrigin = null
            if (event !== null && event !== undefined && isMenuTarget(event.target)) return
            hide()
            if (event === null || event === undefined) return
            if (typeof event.button === 'number' && event.button !== 0) return
            var target = event.target
            if (target === null || target === undefined || typeof target.closest !== 'function') return
            var textBox = target.closest('[data-mailbox-message-text]')
            var messages = messagesRef.current
            if (textBox === null || messages === null || messages === undefined || typeof messages.contains !== 'function' || messages.contains(textBox) !== true) return
            var startX = Number(event.clientX)
            var startY = Number(event.clientY)
            pressOrigin = { x: isFinite(startX) ? startX : 0, y: isFinite(startY) ? startY : 0, shift: event.shiftKey === true, sessionId: sessionId, threadId: quoteThreadId }
          }
          var onScroll = function (event) {
            if (event !== null && event !== undefined && isMenuTarget(event.target)) return
            hide()
          }
          var onResize = function () { hide() }
          var onWindowBlur = function () { hide() }
          var onKeyDown = function (event) {
            if (event !== null && event !== undefined && event.key === 'Escape') hide()
          }
          var onVisibility = function () { if (doc.hidden === true || doc.visibilityState === 'hidden') hide() }
          doc.addEventListener('mouseup', onMouseUp, true)
          doc.addEventListener('touchend', onTouchEnd, true)
          doc.addEventListener('keyup', onKeyUp, true)
          doc.addEventListener('selectionchange', onSelectionChange)
          doc.addEventListener('mousedown', onMouseDown, true)
          doc.addEventListener('scroll', onScroll, true)
          doc.addEventListener('keydown', onKeyDown)
          doc.addEventListener('visibilitychange', onVisibility)
          if (win !== null && win !== undefined && typeof win.addEventListener === 'function') {
            win.addEventListener('resize', onResize)
            win.addEventListener('blur', onWindowBlur)
          }
          return function () {
            doc.removeEventListener('mouseup', onMouseUp, true)
            doc.removeEventListener('touchend', onTouchEnd, true)
            doc.removeEventListener('keyup', onKeyUp, true)
            doc.removeEventListener('selectionchange', onSelectionChange)
            doc.removeEventListener('mousedown', onMouseDown, true)
            doc.removeEventListener('scroll', onScroll, true)
            doc.removeEventListener('keydown', onKeyDown)
            doc.removeEventListener('visibilitychange', onVisibility)
            if (win !== null && win !== undefined && typeof win.removeEventListener === 'function') {
              win.removeEventListener('resize', onResize)
              win.removeEventListener('blur', onWindowBlur)
            }
          }
        }, [sessionId, selectedId, quoteThreadId, formOpen, busy, replyExpanded])
      }

      /**
       * 把宿主的回执收成乐观视图(下单后立刻看到自己发的那条,不等投影帧)。
       * @param {object} result postWrite 的回执。
       * @returns {void}
       */
      function absorb(result) {
        if (result !== null && result !== undefined && result.ok === true && result.view !== undefined) {
          setOptimistic({ baseSig: projectionSig, threads: result.view.threads })
        }
      }

      /**
       * 设一条错误 / 成功提示(两者互斥,避免同时挂着两条)。
       * @param {'error'|'flash'} kind 类型。
       * @param {string} text 文案。
       * @returns {void}
       */
      function note(kind, text) {
        setStatus({ error: kind === 'error' ? text : '', flash: kind === 'flash' ? text : '' })
      }

      /**
       * 打开灯箱(照任务页 openLightbox:记住是谁打开的,关闭时把焦点还回去)。
       * @param {Array<{url: string, name?: string}>} items 图片清单。
       * @param {number} index 点的是第几张。
       * @returns {void}
       */
      function openLightbox(items, index) {
        if (!Array.isArray(items) || items.length === 0) return
        var safe = Number(index)
        if (!isFinite(safe) || safe < 0) safe = 0
        if (safe >= items.length) safe = items.length - 1
        setLightbox({ items: items, index: safe, opener: typeof document !== 'undefined' && document !== null ? document.activeElement : null })
      }

      /**
       * 关闭灯箱并把焦点还给打开它的那张缩略图。
       * @returns {void}
       */
      function closeLightbox() {
        var opener = lightbox === null || lightbox === undefined ? null : lightbox.opener
        setLightbox(null)
        if (opener !== null && opener !== undefined && typeof opener.focus === 'function') {
          try {
            opener.focus()
          } catch (error) {
            // 缩略图可能已经被移除(比如刚提交完),焦点留在原地就行
          }
        }
      }

      /**
       * 灯箱左右切换(循环)。
       * @param {number} delta 位移(-1 上一张 / +1 下一张)。
       * @returns {void}
       */
      function stepLightbox(delta) {
        if (lightbox === null || lightbox === undefined || !Array.isArray(lightbox.items)) return
        var size = lightbox.items.length
        if (size < 2) return
        var next = (lightbox.index + delta + size) % size
        setLightbox({ items: lightbox.items, index: next, opener: lightbox.opener })
      }

      /**
       * 打开一条串里某张图的灯箱(整条图片条都进清单,能左右翻)。
       * @param {Array<object>} images 图片引用数组。
       * @param {number} index 点的是第几张。
       * @returns {void}
       */
      function openThreadLightbox(images, index) {
        if (!Array.isArray(images) || images.length === 0) return
        var items = images.map(function (image) {
          return { url: imageUrlOf(image), name: imageNameOf(image) }
        })
        openLightbox(items, index)
      }

      /**
       * 把一批粘贴上来的 File 收进某个图片列表:格式 / 体积 / 张数先挡一次并给人话原因
       * (宿主那边还有一道 attachments 校验,两边都过不去才叫失败)。
       * @param {Array<object>} files 候选文件。
       * @param {Array<object>} current 当前列表。
       * @returns {{next: Array<object>, problem: string}} 新列表与提示。
       */
      function acceptImages(files, current) {
        var next = Array.isArray(current) ? current.slice() : []
        var problem = ''
        for (var cursor = 0; cursor < files.length; cursor += 1) {
          var file = files[cursor]
          var mediaType = String((file && file.type) || '').toLowerCase()
          if (IMAGE_MEDIA_TYPES.indexOf(mediaType) < 0) {
            problem = '不支持这种图片格式' + (mediaType.length > 0 ? '(' + mediaType + ')' : '') + ',只收 PNG / JPEG / WebP / GIF'
            continue
          }
          var size = Number(file.size)
          if (isFinite(size) && size > MAX_IMAGE_BYTES) {
            problem = '这张图 ' + formatBytes(size) + ',超过 ' + (MAX_IMAGE_BYTES / 1048576) + ' MB 上限'
            continue
          }
          if (next.length >= MAX_IMAGES) {
            problem = '一条消息最多 ' + MAX_IMAGES + ' 张图'
            break
          }
          next.push({
            key: 'img-' + String(Date.now()) + '-' + String(cursor),
            file: file,
            mediaType: mediaType,
            size: isFinite(size) ? size : 0,
            url: objectUrlOf(file),
            name: String((file && file.name) || '图片'),
          })
        }
        return { next: next, problem: problem }
      }

      /**
       * 释放缩略图 URL(移除 / 提交后调用,避免一直占着内存)。
       * @param {Array<object>} list 图片列表。
       * @returns {void}
       */
      function releaseImages(list) {
        if (typeof URL === 'undefined' || URL === null || typeof URL.revokeObjectURL !== 'function') return
        for (var cursor = 0; cursor < (Array.isArray(list) ? list.length : 0); cursor += 1) {
          var url = list[cursor].url
          if (typeof url === 'string' && url.length > 0) {
            try {
              URL.revokeObjectURL(url)
            } catch (error) {
              // 忽略:释放失败不影响功能
            }
          }
        }
      }

      /**
       * 从一个 paste 事件里挑出图片文件(没有图片就**不拦**默认粘贴,纯文本照旧进输入框)。
       * @param {object} event React 的 paste 事件。
       * @param {'form'|'reply'} target 收进哪个列表。
       * @returns {void}
       */
      function onPaste(event, target) {
        var clipboard = event !== null && event !== undefined
          ? event.clipboardData || (event.nativeEvent !== undefined && event.nativeEvent !== null ? event.nativeEvent.clipboardData : undefined)
          : undefined
        if (clipboard === null || clipboard === undefined) return
        var files = []
        var items = clipboard.items
        if (items !== null && items !== undefined && items.length > 0) {
          for (var cursor = 0; cursor < items.length; cursor += 1) {
            var item = items[cursor]
            if (item === null || item === undefined || item.kind !== 'file') continue
            if (String(item.type || '').toLowerCase().indexOf('image/') !== 0) continue
            var file = typeof item.getAsFile === 'function' ? item.getAsFile() : null
            if (file !== null && file !== undefined) files.push(file)
          }
        }
        if (files.length === 0) return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        if (target === 'form') {
          var nextForm = acceptImages(files, formImages)
          setFormImages(nextForm.next)
          if (nextForm.problem.length > 0) note('error', nextForm.problem)
          return
        }
        var nextReply = acceptImages(files, replyImages)
        setReplyImages(nextReply.next)
        if (nextReply.problem.length > 0) note('error', nextReply.problem)
      }

      /**
       * 提交新串:先传图,再写通道 create-thread(正文**整段**给宿主,不截断)。
       * @returns {void}
       */
      function submitThread() {
        if (busy) return
        if (sessionId.length === 0) {
          note('error', '拿不到会话 id:这条会话还没就绪,稍后再试')
          return
        }
        var text = String(form.text || '')
        if (text.trim().length === 0) {
          note('error', '正文是空的:写点内容再发')
          return
        }
        setBusy(true)
        note('flash', '')
        uploadImages(formImages, sessionId).then(function (uploaded) {
          if (uploaded.ok !== true) throw new Error(uploaded.error || '上传图片失败')
          return postWrite({
            sessionId: sessionId,
            op: 'create-thread',
            subject: String(form.subject || ''),
            text: text,
            images: uploaded.attachments,
          })
        }).then(function (result) {
          setBusy(false)
          if (result.ok !== true) {
            note('error', result.error || '发送失败')
            return
          }
          releaseImages(formImages)
          setFormImages([])
          writeStore(draftKeyOf(sessionId), '')
          setFormState(emptyDraft(sessionId))
          var createdId = typeof result.threadId === 'string' ? result.threadId : ''
          // 2026-12-15:新串是用户发的 → 算真打开(记已读照旧);同时写视图记忆。
          restoredOpenRef.current = ''
          restoreScrollRef.current = null
          openAnchorRef.current = { threadId: '', index: -1 }
          patchViewMemory(sessionId, { threadId: createdId, scrollTop: -1 })
          setSelectedId(createdId)
          absorb(result)
          note('flash', result.delivered === true ? '已发到信箱,主会话收到了' : '已发到信箱,等主会话下一轮读到')
        }, function (cause) {
          setBusy(false)
          note('error', String((cause && cause.message) || cause))
        })
      }

      /**
       * 提交回复:往当前串追加一条用户消息(同样整段转发)。
       * @param {boolean} [createTask] true = 点的是「创建任务」:消息照常发,并要求主会话把它建成任务板任务
       *   (请求体带 createTask:true;普通「发送」不带这个键,行为一个字节不变)。
       * @returns {void}
       */
      function submitReply(createTask) {
        if (busy || detail === null) return
        var text = String(reply.threadId === detail.id ? reply.text : '')
        if (text.trim().length === 0) {
          note('error', '回复是空的')
          return
        }
        setBusy(true)
        note('flash', '')
        uploadImages(replyImages, sessionId).then(function (uploaded) {
          if (uploaded.ok !== true) throw new Error(uploaded.error || '上传图片失败')
          var payload = {
            sessionId: sessionId,
            op: 'append-message',
            threadId: detail.id,
            text: text,
            images: uploaded.attachments,
          }
          if (createTask === true) payload.createTask = true
          return postWrite(payload)
        }).then(function (result) {
          setBusy(false)
          if (result.ok !== true) {
            note('error', result.error || '发送失败')
            return
          }
          releaseImages(replyImages)
          setReplyImages([])
          writeStore(replyKeyOf(sessionId, detail.id), '')
          setReply({ threadId: detail.id, text: '' })
          // 2026-12-10:从全屏浮层里发出去之后收起浮层,让用户直接看到刚发的那条
          setReplyExpandedState({ threadId: detail.id, open: false })
          absorb(result)
          note('flash', createTask === true
            ? (result.delivered === true ? '已回复,主会话收到了;已请主会话把这条消息建成任务' : '已回复,等主会话下一轮读到;已请主会话把这条消息建成任务')
            : (result.delivered === true ? '已回复,主会话收到了' : '已回复,等主会话下一轮读到'))
        }, function (cause) {
          setBusy(false)
          note('error', String((cause && cause.message) || cause))
        })
      }

      /**
       * 结掉 / 重新打开一条串(只有用户能做:这是「不再提醒」的出口)。
       * @param {string} status 目标状态 open / closed。
       * @returns {void}
       */
      function setStatusOfThread(status) {
        if (busy || detail === null) return
        setBusy(true)
        postWrite({ sessionId: sessionId, op: status === 'closed' ? 'close-thread' : 'reopen-thread', threadId: detail.id })
          .then(function (result) {
            setBusy(false)
            if (result.ok !== true) {
              note('error', result.error || '操作失败')
              return
            }
            absorb(result)
            note('flash', status === 'closed' ? '已标为已结,不会再提醒' : '已重新打开,又变成待回复')
          }, function (cause) {
            setBusy(false)
            note('error', String((cause && cause.message) || cause))
          })
      }

      /**
       * 改新串表单的一个字段(并落本地草稿)。
       * @param {string} patch 字段名。
       * @param {string} value 值。
       * @returns {void}
       */
      function patchForm(patch, value) {
        var next = mergeStyle(form, {})
        next[patch] = value
        next.sessionId = sessionId
        setFormState(next)
        writeStore(draftKeyOf(sessionId), JSON.stringify({ subject: next.subject, text: next.text, open: next.open }))
      }

      /**
       * 改当前串的回复草稿(按会话 + 串存,切走再回来还在)。
       * @param {string} value 正文。
       * @returns {void}
       */
      function patchReply(value) {
        var currentId = detail === null ? '' : detail.id
        setReply({ threadId: currentId, text: value })
        if (currentId.length > 0) writeStore(replyKeyOf(sessionId, currentId), value)
      }

      /**
       * 某条串的回复正文:输入过就用 state,没输入过就用本地草稿。
       * 收起态的输入框与展开后的浮层都读这一处,展开/收起因此一个字节都不会丢。
       * @param {object|null} thread 串。
       * @returns {string} 正文。
       */
      function replyTextOf(thread) {
        if (thread === null || thread === undefined) return ''
        return reply.threadId === thread.id ? reply.text : readStore(replyKeyOf(sessionId, thread.id))
      }

      /**
       * 2026-12-17:点「引用文本」—— 把浮层里固定的选段以 Markdown 引用块追加到当前串回复草稿并聚焦输入框。
       * 只在当前打开串仍是浮层那条串时动手;已有草稿一个字不丢(只去掉草稿末尾空白,再用一个空行隔开引用块),
       * 草稿照常经 patchReply 写 state + localStorage(切页签 / 切串回来还在),不自动发送、不改图片草稿。
       * 副作用:关浮层、清掉浏览器选区、登记待落光标(提交后由 effect 把光标放到末尾)。
       * @returns {void}
       */
      function insertQuoteToReply() {
        if (busy === true || detail === null || detail === undefined) return
        var picked = quoteMenu
        if (picked === null || picked === undefined) return
        if (picked.sessionId !== sessionId || picked.threadId !== detail.id) return
        var current = replyTextOf(detail)
        var next = appendQuoteToDraft(current, picked.text)
        if (next === current) { setQuoteMenu(null); return }
        patchReply(next)
        setQuoteMenu(null)
        setQuoteHot(false)
        // 选完了就把浏览器的蓝色高亮收掉,免得留在消息上;文案已经固定在 draft 里了。
        var doc = typeof document === 'undefined' ? null : document
        if (doc !== null && typeof doc.getSelection === 'function') {
          try {
            var selection = doc.getSelection()
            if (selection !== null && selection !== undefined && typeof selection.removeAllRanges === 'function') selection.removeAllRanges()
          } catch (error) { /* 清选区失败不影响已追加的草稿 */ }
        }
        var pending = quoteCaretRef.current
        if (pending !== null && pending !== undefined && typeof pending === 'object') {
          pending.active = true
          pending.end = next.length
          pending.threadId = detail.id
          pending.sessionId = sessionId
        }
        // 先同步把键盘焦点交回输入框(点击手势里立刻生效);光标位置等受控 value 提交后由 effect 落到末尾。
        var node = replyInputRef.current
        if (node !== null && node !== undefined && typeof node.focus === 'function') {
          try { node.focus({ preventScroll: true }) } catch (error) { try { node.focus() } catch (ignored) { /* 聚焦失败不影响草稿 */ } }
        }
      }

      /**
       * 把一条串标成已读:写「已读到哪条消息」的普通坐标(强制未读标记在这里被清掉)。
       * @param {object|null} thread 串。
       * @returns {void}
       */
      function markThreadRead(thread) {
        if (thread === null || thread === undefined || typeof thread.id !== 'string') return
        var mark = threadMarkOf(thread)
        var current = readReadMarks(sessionId)
        var existing = normalizeMark(current[thread.id])
        var next = {}
        for (var key in current) {
          if (Object.prototype.hasOwnProperty.call(current, key) === true) next[key] = current[key]
        }
        if (mark === undefined) {
          // 空串没有消息:已读 = 没有记录;残留的强制未读要能清掉
          if (existing === undefined) return
          delete next[thread.id]
        } else {
          if (sameMark(existing, mark) === true) return
          next[thread.id] = mark
        }
        writeReadMarks(sessionId, next)
        setReadState({ sessionId: sessionId, marks: next })
        seenRef.current = String(thread.id) + '|' + (mark === undefined ? '' : mark.id)
      }

      /**
       * 「标为未读」:写一条 **强制未读** 标记(锚点仍是最后一条消息)。
       *
       * 与自动判定的区别:自动只看 model 消息;强制标记让「自己刚发过消息的串」甚至空串也至少亮 1 条,
       * 点开这条串时由 markThreadRead 写回普通坐标,标记自然消失。
       * @param {object|null} thread 串。
       * @returns {void}
       */
      function markThreadUnread(thread) {
        if (busy || thread === null || thread === undefined || typeof thread.id !== 'string') return
        var current = readReadMarks(sessionId)
        var next = {}
        for (var key in current) {
          if (Object.prototype.hasOwnProperty.call(current, key) === true) next[key] = current[key]
        }
        next[thread.id] = forcedMarkOf(thread)
        writeReadMarks(sessionId, next)
        setReadState({ sessionId: sessionId, marks: next })
        note('flash', '已标为未读,点开这条串后恢复已读')
      }

      // ── 渲染 ────────────────────────────────────────────────────────────

      /**
       * 图片条(缩略图;点开站内灯箱,不跳新标签页)。
       * @param {Array<object>} images 图片引用。
       * @returns {object|null} 元素。
       */
      function renderImages(images) {
        if (!Array.isArray(images) || images.length === 0) return null
        return h('div', { style: S.thumbs, 'data-mailbox-images': String(images.length) }, images.map(function (image, at) {
          return h('button', {
            key: String(image.attachmentId || at),
            type: 'button',
            style: S.thumbButton,
            title: imageNameOf(image),
            'aria-label': '查看图片 ' + imageNameOf(image),
            'data-mailbox-thumb': String(at),
            onClick: function () { openThreadLightbox(images, at) },
          }, h('img', { src: imageUrlOf(image), alt: imageNameOf(image), style: S.thumb, loading: 'lazy' }))
        }))
      }

      /**
       * 待提交的图片(本地 objectURL;带移除按钮)。
       * @param {Array<object>} list 本地图片。
       * @param {string} scopeName 'form' | 'reply'(决定移除时改哪个列表)。
       * @returns {object|null} 元素。
       */
      function renderPendingImages(list, scopeName) {
        if (!Array.isArray(list) || list.length === 0) return null
        return h('div', { style: S.thumbs, 'data-mailbox-pending-images': String(list.length) }, list.map(function (image, at) {
          return h('span', { key: image.key, style: S.thumbs }, [
            h('img', {
              key: 'thumb',
              src: image.url,
              alt: image.name,
              title: image.name + ' · ' + formatBytes(image.size),
              style: S.thumb,
            }),
            h('button', {
              key: 'remove',
              type: 'button',
              style: S.buttonQuiet,
              title: '移除这张',
              'aria-label': '移除 ' + image.name,
              onClick: function () {
                releaseImages([image])
                var next = list.filter(function (entry) { return entry.key !== image.key })
                if (scopeName === 'form') setFormImages(next)
                else setReplyImages(next)
              },
            }, '×'),
          ])
        }))
      }

      /**
       * 一条消息(作者 + 时间 + 正文 + 图片)。
       * @param {object} message 消息。
       * @param {number} at 序号。
       * @returns {object} 元素。
       */
      function renderMessage(message, at) {
        var isModel = message.role === 'model'
        return h('div', {
          key: String(message.id || at),
          style: isModel ? mergeStyle(S.message, S.messageModel) : S.message,
          'data-mailbox-message': String(at),
          'data-mailbox-message-role': String(message.role || 'user'),
        }, [
          h('div', { key: 'head', style: S.messageHead }, [
            h('span', { key: 'author', style: S.messageAuthor }, isModel ? '主会话' : '我'),
            h('span', { key: 'time' }, formatTime(message.at)),
          ]),
          // 2026-12-13:正文按 Markdown 渲染(标题 / 列表 / 代码块 / 表格 / 链接…)。
          // 渲染器只吐 React 元素,正文一律当文本节点,HTML 标签不会变成真的 DOM 节点。
          h('div', {
            key: 'text',
            style: S.markdown,
            'data-mailbox-markdown': '',
            'data-mailbox-message-text': String(message.id || at),
          }, renderMarkdown(String(message.text || ''), 'md-' + String(message.id || at), String(message.id || at))),
          renderImages(message.images),
        ])
      }

      /**
       * 「标题失败」角标上那句话:说清现在显示的是什么、为什么、去哪看完整原因。
       * @param {object} thread 串。
       * @returns {string} tooltip 文本。
       */
      function titleErrorTooltipOf(thread) {
        var reason = thread !== null && thread !== undefined && typeof thread.titleError === 'string' ? thread.titleError.trim() : ''
        var head = '短标题没生成出来,现在显示的是正文首行'
        if (reason.length === 0) return head
        return head + '(原因:' + clipChars(reason, 120) + ');完整记录在 <profile>/logs/mailbox-title.log'
      }

      /**
       * 短标题的状态角标:生成中 / 标题失败(正常时返回 null,不占位置)。
       *
       * 为什么要给角标而不是静默:标题生成是一次网络调用,失败率不是 0;用户看到的若是
       * "正文首行",他至少该知道这是兜底、以及为什么 —— 否则看起来就像功能坏了。
       * @param {object} thread 串。
       * @returns {object|null} 元素。
       */
      function renderTitleBadge(thread) {
        var state = titleStateOf(thread)
        if (state === 'pending') {
          return h('span', {
            key: 'title-pending',
            style: mergeStyle(S.badge, S.badgeMuted),
            'data-mailbox-title-pending': '',
            title: '正在生成短标题(一次独立的模型调用,不占对话轮次);现在先显示正文首行',
          }, '生成中')
        }
        if (state === 'fallback') {
          return h('span', {
            key: 'title-failed',
            style: mergeStyle(S.badge, S.badgeWarn),
            'data-mailbox-title-failed': '',
            title: titleErrorTooltipOf(thread),
          }, '标题失败')
        }
        return null
      }

      /**
       * 列表里的一行。
       * @param {object} entry filterThreads 的条目。
       * @returns {object} 元素。
       */
      function renderRow(entry) {
        var thread = entry.thread
        var unreplied = isUnreplied(thread)
        var unreadCount = Number.isSafeInteger(unread.byThread[String(thread.id)]) ? unread.byThread[String(thread.id)] : 0
        var style = S.listRow
        if (thread.id === selectedId) style = mergeStyle(style, S.listRowActive)
        if (unreplied) style = mergeStyle(style, S.listRowUnreplied)
        return h('button', {
          key: String(thread.id),
          type: 'button',
          style: style,
          'data-mailbox-thread': String(thread.id),
          'data-mailbox-thread-status': String(thread.status),
          'data-mailbox-thread-unreplied': unreplied ? '1' : '0',
          // 2026-12-13:未读条数(0 = 没有未读;排障与单测直接读它)
          'data-mailbox-thread-unread': String(unreadCount),
          'aria-current': thread.id === selectedId ? 'true' : undefined,
          // 2026-12-10:点串就把右栏的表单收掉(草稿留在 state 与 localStorage 里,
          // 再点「写新串」原样回来)—— 否则点了串右栏没反应,像坏了。
          onClick: function () {
            // 2026-12-14:先把定位锚点记下来再标已读 —— 标完就已读清零,等重渲染就算不出来了。
            // openAnchorOf:真未读 → 第一条未读;手动标为未读但没真未读 → 最后一条模型回复;都没有 → 底部。
            // 搜索目前只是筛列表(没有「点搜索结果跳到某条消息」),所以不存在和搜索跳转抢优先级的问题;
            // 将来真加了搜索跳转,在这里写更高优先级的坐标即可(挑一个具名字段,别再隐式覆盖)。
            openAnchorRef.current = {
              threadId: String(thread.id),
              index: openAnchorOf(thread, normalizeMark(seeded.marks[String(thread.id)])).index,
            }
            // 2026-12-15:这次是用户手动点开(不是记忆恢复):清掉恢复待办,写回新的选中串,滚动位置重置等待定位。
            restoredOpenRef.current = ''
            restoreScrollRef.current = null
            patchViewMemory(sessionId, { threadId: String(thread.id), scrollTop: -1 })
            setSelectedId(String(thread.id))
            // 再点一次同一行也算「打开」(宿主若把本页留在内存里,selectedId 不变也要能重新定位)
            setOpenTick(openTick + 1)
            // 2026-12-13:点这一行就是「打开看」——直接记已读(包括刚手动标了未读的同一条串,
            // 再点一次也能恢复,不需要先切走)
            markThreadRead(thread)
            if (formOpen === true) patchForm('open', false)
          },
        }, [
          // 2026-12-14:显示**短标题**(生成的优先,没有就用用户填的主题;两者都没有给占位)
          h('span', {
            key: 'subject',
            style: S.listSubject,
            // 悬停能看到完整标题(长标题在列表里被省略号截断,这是唯一的"看全"入口)
            title: displayTitleOf(thread),
            'data-mailbox-thread-title-state': titleStateOf(thread),
          }, displayTitleOf(thread)),
          h('span', { key: 'snippet', style: S.listSnippet }, entry.snippet || '(空)'),
          h('span', { key: 'meta', style: S.listMeta }, [
            // 短标题的"生成中 / 失败"角标:失败**不静默**(角标 + tooltip 里写原因),
            // 角标放在 meta 行而不是标题行 —— 标题行只留文字,长标题不会把角标挤出去。
            renderTitleBadge(thread),
            // 2026-12-17:主会话归档串的来源标注(中性色小徽标,不抢未读/待回复的告警色)。
            isMainArchivedThread(thread)
              ? h('span', {
                key: 'archived',
                style: mergeStyle(S.badge, S.badgeMuted),
                'data-mailbox-thread-archived': '1',
                title: '从主会话对话归档的原问答(不是信箱新来信);可照常打开、阅读或回复',
              }, '主会话归档')
              : null,
            // 2026-12-13:未读徽标(带条数)。有未读时主题也加粗(S.listSubject 本来就 600,
            // 这里再补一层视觉差:徽标本身足够显眼,不再改字号避免行高跳动)
            unreadCount > 0
              ? h('span', {
                key: 'unread',
                style: mergeStyle(S.badge, S.badgeUnread),
                'data-mailbox-thread-unread-badge': String(unreadCount),
                title: '有 ' + String(unreadCount) + ' 条新回复未读',
              }, '未读 ' + String(unreadCount))
              : null,
            unreplied
              ? h('span', { key: 'unreplied', style: mergeStyle(S.badge, S.badgeWarn) }, '待回复')
              : null,
            thread.status === 'closed'
              ? h('span', { key: 'status', style: S.badge }, '已结')
              : null,
            h('span', { key: 'count' }, String(Array.isArray(thread.messages) ? thread.messages.length : 0) + ' 条'),
            h('span', { key: 'time' }, formatTime(thread.updatedAt)),
          ]),
        ])
      }

      /**
       * 折叠 / 展开一个组,并把这个选择写进当前会话的记忆。
       *
       * 搜索期间直接返回:所有组都是**强制展开**的,此时点标题既不折叠也不写记忆 ——
       * 否则「搜一下顺手收个组」会把临时状态记成默认,清空搜索后就回不到原样了。
       * @param {string} key 组键(unread / day / week / old)。
       * @returns {void}
       */
      function toggleGroup(key) {
        if (searching === true) return
        var next = {}
        for (var index = 0; index < LIST_GROUPS.length; index += 1) {
          var groupKey = LIST_GROUPS[index].key
          next[groupKey] = groupCollapsed[groupKey] === true
        }
        if (Object.prototype.hasOwnProperty.call(next, key) !== true) return
        next[key] = next[key] !== true
        writeGroupCollapse(sessionId, next)
        setGroupState({ sessionId: sessionId, collapsed: next })
      }

      /**
       * 左栏里的一个组:可点的标题(箭头 + 组名 + 条数)+ 展开时的串行。
       *
       * 折叠时只收起串行,标题与条数照旧显示;搜索期间强制展开且标题不可折叠。
       * 未读组与三个时间组走同一套渲染与折叠记忆,唯一区别是标题右侧的徽标(见下面 showUnreadBadge)。
       * @param {object} group groupThreadEntries 的条目。
       * @returns {object} 元素。
       */
      function renderGroup(group) {
        var collapsed = searching !== true && groupCollapsed[group.key] === true
        // 2026-12-13:组标题上的未读总数(用的是**这一组里**的串,与组条数同一口径)
        var groupUnread = groupUnreadOf(group, unread.byThread)
        // 2026-12-14:未读组的条数就是串数(与其它组同口径);它的未读消息总数可能更多
        // (一条串里积了好几条回复),只有那时才值得再挂一个徽标 —— 两个数字一样时纯属噪音。
        // 三个时间组里已经没有未读串了(全被未读组接走),这个徽标只在「还没读的组」上出现。
        var showUnreadBadge = group.key === 'unread' ? groupUnread > group.count : groupUnread > 0
        var children = [h('button', {
          key: 'head',
          type: 'button',
          style: searching === true ? mergeStyle(S.groupHead, S.groupHeadLocked) : S.groupHead,
          'data-mailbox-group-toggle': group.key,
          'data-mailbox-group-collapsed': collapsed ? '1' : '0',
          'data-mailbox-group-count': String(group.count),
          // 这一组的未读消息总数(括号里是串数;有这个属性就不必依赖徽标是否渲染)
          'data-mailbox-group-unread-total': String(groupUnread),
          'aria-expanded': collapsed ? 'false' : 'true',
          'aria-disabled': searching === true ? 'true' : undefined,
          onClick: function () { toggleGroup(group.key) },
        }, [
          h('span', { key: 'caret', style: S.groupCaret, 'aria-hidden': 'true' }, collapsed ? '▸' : '▾'),
          h('span', { key: 'label', style: S.groupLabel }, group.label),
          h('span', { key: 'count', style: S.groupCount }, '（' + String(group.count) + '）'),
          showUnreadBadge
            ? h('span', {
              key: 'unread',
              style: mergeStyle(S.badge, S.badgeUnread),
              'data-mailbox-group-unread': String(groupUnread),
              title: '这一组有 ' + String(groupUnread) + ' 条新回复未读',
            }, group.key === 'unread' ? '共 ' + String(groupUnread) + ' 条' : '未读 ' + String(groupUnread))
            : null,
        ])]
        if (collapsed !== true) {
          for (var index = 0; index < group.entries.length; index += 1) children.push(renderRow(group.entries[index]))
        }
        return h('div', {
          key: group.key,
          style: S.groupSection,
          'data-mailbox-group': group.key,
        }, children)
      }

      /**
       * 左栏:搜索 + 筛选 + 串列表(置顶的未读组 + 三个时间组)。
       * @returns {object} 元素。
       */
      function renderListPane() {
        var body
        if (groups.length > 0) body = groups.map(renderGroup)
        else if (counts.threads === 0) body = h('div', { key: 'empty', style: S.empty, 'data-mailbox-empty': 'none' }, '信箱还是空的。点右上角「写新串」问一个问题,主会话会在这里回你。')
        else if (debouncedQuery.trim().length > 0) body = h('div', { key: 'empty', style: S.empty, 'data-mailbox-empty': 'search' }, '没有命中「' + debouncedQuery.trim() + '」的串。搜索会同时看主题和每一条消息。')
        else body = h('div', { key: 'empty', style: S.empty, 'data-mailbox-empty': 'scope' }, scope === 'closed' ? '还没有已结的串。' : '没有未结的串 —— 都聊完了。')
        return h('div', {
          style: narrow ? mergeStyle(S.listPane, S.listPaneNarrow) : S.listPane,
          'data-mailbox-list-pane': '',
          'data-mailbox-narrow': narrow ? '1' : '0',
        }, [
          // 2026-12-09(用户:「右上角那些挪到左边,左边作为目录栏」):标题+计数、搜索框、
          // 三档筛选、写新串全部收进左栏,从右栏顶上撤走;从左到右的顺序就是想要的阅读顺序。
          h('div', { key: 'tools', style: S.listHeader, 'data-mailbox-header': '' }, [
            h('div', { key: 'title', style: S.listTitle }, [
              h('h2', { key: 'name', style: S.title }, '信箱'),
              h('span', { key: 'counts', style: S.counts, 'data-mailbox-counts': '' }, countText),
            ]),
            h('input', {
              key: 'search',
              style: S.input,
              type: 'search',
              placeholder: '搜索:标题 + 全部消息',
              value: query,
              'data-mailbox-search': '',
              'aria-label': '搜索信箱',
              onChange: function (event) {
                var nextQuery = String(event.target.value)
                setQuery(nextQuery)
                // 2026-12-15:搜索词也属于「上次看的那一版」:切走回来搜索框 / 过滤结果原样。
                patchViewMemory(sessionId, { query: nextQuery })
              },
            }),
            h('div', { key: 'scope', style: S.scopeGroupFull, role: 'group', 'aria-label': '筛选串状态' }, SCOPES.map(function (item) {
              return h('button', {
                key: item.key,
                type: 'button',
                style: mergeStyle(mergeStyle(S.scopeButton, S.scopeButtonFull), item.key === scope ? S.scopeButtonActive : {}),
                'data-mailbox-scope-button': item.key,
                'aria-pressed': item.key === scope ? 'true' : 'false',
                onClick: function () {
                  setScope(item.key)
                  // 2026-12-15:三档筛选按会话记住。
                  patchViewMemory(sessionId, { scope: item.key })
                },
              }, item.label)
            })),
            // 2026-12-13:三档筛选旁边一条「N 条未读」—— 不占筛选按钮的位置,也不随切页签清零
            unread.total > 0
              ? h('div', {
                key: 'unread',
                style: S.unreadFilter,
                'data-mailbox-unread-total': String(unread.total),
              }, String(unread.total) + ' 条未读')
              : null,
            // 2026-12-10:这个按钮是**入口**,留在左栏;表单本体已搬到右栏(见 renderFormPane)。
            h('button', {
              key: 'new',
              type: 'button',
              style: mergeStyle(formOpen === true ? S.button : S.buttonPrimary, S.newThreadButton),
              disabled: busy,
              'data-mailbox-new': '',
              onClick: function () { patchForm('open', formOpen !== true) },
            }, formOpen === true ? '收起' : '写新串'),
          ]),
          h('div', {
            key: 'scroll',
            ref: listRef,
            style: S.listScroll,
            'data-mailbox-list': String(found.entries.length),
            // 渲染出来几个组(空组不渲染,排障时一眼能看出"是没串还是被折叠藏了")
            'data-mailbox-groups': String(groups.length),
            // 2026-12-15:左栏目录的滚动位置也记(切走回来列表停在原处)。
            onScroll: function () {
              var listNode = listRef.current
              if (listNode === null || listNode === undefined) return
              rememberListScroll(sessionId, listNode.scrollTop)
            },
          }, body),
          found.hidden > 0
            ? h('div', { key: 'hidden', style: S.composerHint }, '还有 ' + String(found.hidden) + ' 条没显示,用搜索或筛选收窄')
            : null,
        ])
      }

      /**
       * 右栏:详情(主题 / 状态 / 消息流 / 回复框)。
       * @returns {object} 元素。
       */
      function renderDetailPane() {
        // 2026-12-10:表单开着就占右栏(替换掉「从左边选一条串…」那块空状态)
        if (formOpen === true) return renderFormPane()
        if (detail === null) {
          return h('div', { style: mergeStyle(S.detailPane, { justifyContent: 'center' }), 'data-mailbox-detail-empty': '', 'data-mailbox-detail-pane': '' }, [
            h('div', { key: 'hint', style: S.empty }, '从左边选一条串,或点左边「写新串」开一个新话题。'),
          ])
        }
        var messages = Array.isArray(detail.messages) ? detail.messages : []
        var unreplied = isUnreplied(detail)
        var replyText = replyTextOf(detail)
        // 2026-12-17:「引用文本」浮层只在还是当前这一串、不在发送中、不在展开态(消息区被压成 0 高)时渲染;
        // text 是 mouseup 那一刻固定的选段;left / top 已按按钮尺寸夹进视口。
        var activeQuote = quoteMenu !== null && quoteMenu !== undefined
          && quoteMenu.sessionId === sessionId && quoteMenu.threadId === detail.id
          && busy !== true && replyExpanded !== true
          && typeof quoteMenu.text === 'string' && quoteMenu.text.length > 0
          ? quoteMenu : null
        // 2026-12-13:这条串当前的未读数(含手动强制未读),决定「标为未读」按钮是不是已经点过
        var detailUnread = Number.isSafeInteger(unread.byThread[String(detail.id)]) ? unread.byThread[String(detail.id)] : 0
        return h('div', { style: S.detailPane, 'data-mailbox-detail': String(detail.id), 'data-mailbox-detail-pane': '' }, [
          h('div', { key: 'head', style: S.detailHead }, [
            h('div', { key: 'row', style: S.detailTitleRow }, [
              narrow
                ? h('button', {
                  key: 'back',
                  type: 'button',
                  style: S.backButton,
                  'data-mailbox-back': '',
                  onClick: function () {
                    // 2026-12-15:返回列表 = 当前不选串,视图记忆同步清掉。
                    restoredOpenRef.current = ''
                    restoreScrollRef.current = null
                    patchViewMemory(sessionId, { threadId: '', scrollTop: -1 })
                    setSelectedId('')
                  },
                }, '‹ 返回')
                : null,
              // 2026-12-14:详情标题同样用显示标题;悬停看完整标题。
              // @see renderTitleBadge —— 生成中 / 失败 的角标紧跟在标题后面。
              h('h3', {
                key: 'subject',
                style: S.detailSubject,
                title: displayTitleOf(detail),
                'data-mailbox-detail-title-state': titleStateOf(detail),
              }, displayTitleOf(detail)),
              renderTitleBadge(detail),
              isMainArchivedThread(detail)
                ? h('span', {
                  key: 'archived',
                  style: mergeStyle(S.badge, S.badgeMuted),
                  'data-mailbox-detail-archived': '1',
                  title: '从主会话对话归档的原问答(不是信箱新来信);可照常阅读或回复',
                }, '主会话归档')
                : null,
              unreplied ? h('span', { key: 'unreplied', style: mergeStyle(S.badge, S.badgeWarn) }, '待回复') : null,
              detail.status === 'closed' ? h('span', { key: 'closed', style: S.badge }, '已结') : null,
              h('span', { key: 'spacer', style: S.spacer }),
              // 2026-12-13(用户:「加一个标为未读按钮,放标为已结左边」):
              // 未读状态的**写入口**。和「标为已结 / 重新打开」同一档次的次要按钮、同一行、同样间距;
              // 已经是未读时置灰(再点没有意义),点这一行就恢复已读。
              h('button', {
                key: 'mark-unread',
                type: 'button',
                style: detailUnread > 0 ? mergeStyle(S.buttonQuiet, S.buttonDisabled) : S.buttonQuiet,
                disabled: busy || detailUnread > 0,
                title: detailUnread > 0
                  ? '这条串已经是未读;点这一行(或再选一次)即可恢复已读'
                  : '把这条串标为未读(点开后恢复已读)',
                'data-mailbox-mark-unread': '',
                onClick: function () { markThreadUnread(detail) },
              }, '标为未读'),
              detail.status === 'closed'
                ? h('button', {
                  key: 'reopen',
                  type: 'button',
                  style: S.buttonQuiet,
                  disabled: busy,
                  'data-mailbox-reopen': '',
                  onClick: function () { setStatusOfThread('open') },
                }, '重新打开')
                : h('button', {
                  key: 'close',
                  type: 'button',
                  style: S.buttonQuiet,
                  disabled: busy,
                  'data-mailbox-close': '',
                  onClick: function () { setStatusOfThread('closed') },
                }, '标为已结'),
            ]),
            h('div', { key: 'meta', style: S.detailMeta },
              'sid ' + String(detail.id) + ' · ' + String(messages.length) + ' 条消息 · 最后 ' + formatTime(detail.updatedAt)),
          ]),
          h('div', {
            key: 'messages',
            // 2026-12-10:展开态把消息列表压到 0 高(不是 display:none —— 子节点留在 DOM 里,
            // 收起时滚动位置与内容原样回来),把右栏剩下的高度整块让给编辑器。
            style: replyExpanded ? mergeStyle(S.messages, S.messagesCompressed) : S.messages,
            ref: messagesRef,
            // 2026-12-14:随手记下「还贴不贴底」,决定新消息到达时跟不跟(见上面只认投影的那个 effect)。
            // 程序化写 scrollTop 也会触发这个事件,但那只是把 atBottomRef 记成真实值,不会引起额外滚动。
            onScroll: function () {
              var node = messagesRef.current
              if (node === null || node === undefined) return
              atBottomRef.current = nearBottomOf({
                scrollTop: node.scrollTop,
                scrollHeight: node.scrollHeight,
                clientHeight: node.clientHeight,
              })
              // 2026-12-15:记下这一串的阅读位置(只认当前选中串,旧串迟到的事件不写)。
              rememberThreadScroll(sessionId, selectedId, node.scrollTop)
            },
            'data-mailbox-messages': String(messages.length),
            'data-mailbox-messages-compressed': replyExpanded ? '1' : '0',
          },
            messages.length === 0
              ? [h('div', { key: 'empty', style: S.empty }, '这条串里还没有消息。')]
              : messages.map(renderMessage)),
          // 2026-12-09(用户:「输入框和发送放底部一行,新增展开按钮,[输入框-展开]-发送」):
          // 收起态 = 底部一行三件 —— 输入框、展开、发送,顺序固定。
          // 2026-12-10(用户:「回复的输入框的展开现在是半屏,改成全屏」,口径 = 只占满右栏):
          // 展开态 = 右栏标题行以下整块交给编辑器:消息区压到 0(见上面的 messagesCompressed),
          // composer 用 flex:1 吃掉剩下的高度,输入框再 flex:1 吃掉 composer 的高度,发送 / 收起固定在底部一行。
          // 两种形态共用同一个 state(replyText / replyImages),所以展开/收起一个字都不丢;
          // 收起(Esc / 收起按钮)把状态置回 {open:false},换串由 threadId 不匹配自动收起。
          h('div', {
            key: 'composer',
            style: replyExpanded ? mergeStyle(S.composer, S.composerExpanded) : S.composer,
            'data-mailbox-composer': '',
            'data-mailbox-reply-expanded': replyExpanded ? '1' : '0',
            // Esc 收起:keydown 从 textarea 冒泡上来,所以光标在输入框里也收得掉
            onKeyDown: function (event) {
              if (replyExpanded !== true) return
              if (event === null || event === undefined) return
              if (event.key !== 'Escape') return
              if (typeof event.preventDefault === 'function') event.preventDefault()
              setReplyExpandedState({ threadId: selectedId, open: false })
            },
          }, [
            renderPendingImages(replyImages, 'reply'),
            replyExpanded
              ? h('textarea', {
                key: 'input',
                style: mergeStyle(mergeStyle(S.textarea, S.replyInput), S.replyEditorInput),
                rows: 16,
                placeholder: detail.status === 'closed' ? '这条串已结 —— 再说一句会自动重新打开' : '接着说…(Ctrl+V 可直接贴图)',
                value: replyText,
                disabled: busy,
                autoFocus: true,
                ref: replyInputRef,
                'data-mailbox-reply-input': '',
                onChange: function (event) { patchReply(String(event.target.value)) },
                onPaste: function (event) { onPaste(event, 'reply') },
              })
              : h('div', { key: 'row', style: S.replyRow }, [
                h('textarea', {
                  key: 'input',
                  style: mergeStyle(S.textarea, S.replyInput),
                  rows: 1,
                  placeholder: detail.status === 'closed' ? '这条串已结 —— 再说一句会自动重新打开' : '接着说…(Ctrl+V 可直接贴图)',
                  value: replyText,
                  disabled: busy,
                  ref: replyInputRef,
                  'data-mailbox-reply-input': '',
                  onChange: function (event) { patchReply(String(event.target.value)) },
                  onPaste: function (event) { onPaste(event, 'reply') },
                }),
                h('button', {
                  key: 'expand',
                  type: 'button',
                  style: mergeStyle(S.buttonQuiet, S.replyAction),
                  title: '展开输入框(铺满右栏,Esc 收起)',
                  'aria-pressed': 'false',
                  'data-mailbox-reply-expand': '',
                  onClick: function () { setReplyExpandedState({ threadId: selectedId, open: true }) },
                }, '展开'),
                // 2026-12-15(用户:「给信箱的发送按钮旁边加一个创建任务按钮,在转发给主会话的时候加上创建任务板的指令」):
                // 次一级按钮(同高同字号、描边无填充,不抢「发送」的主按钮权重),点它照常发这条消息,
                // 只是请求体多带 createTask:true → 宿主 notice 里多一段 taskboard_upsert 指令。
                h('button', {
                  key: 'create-task',
                  type: 'button',
                  style: mergeStyle(S.button, S.replyAction),
                  disabled: busy,
                  title: '发送这条消息,并请主会话把它建成任务板上的一个任务(不会自动提交)',
                  'data-mailbox-reply-create-task': '',
                  onClick: function () { submitReply(true) },
                }, '创建任务'),
                h('button', {
                  key: 'send',
                  type: 'button',
                  style: mergeStyle(S.buttonPrimary, S.replyAction),
                  disabled: busy,
                  'data-mailbox-reply-send': '',
                  onClick: function () { submitReply() },
                }, busy ? '发送中…' : '发送'),
              ]),
            // 底部那一行:位置固定(展开态贴右栏底边),提示在左,「收起」「发送」在右
            h('div', { key: 'footer', style: S.replyFooter }, [
              h('span', { key: 'hint', style: S.composerHint }, '消息会整段转给主会话,图片一起带走' + (replyExpanded ? ' · Esc 收起' : '')),
              h('span', { key: 'spacer', style: S.spacer }),
              // 展开态:「收起」「发送」都落在这条底行上(收起态这两个在输入框右边那行里,
              // 所以两种形态各自恰好一颗,不会重复)
              replyExpanded
                ? h('button', {
                  key: 'collapse',
                  type: 'button',
                  style: mergeStyle(S.buttonQuiet, S.replyAction),
                  title: '收起输入框(Esc)',
                  'data-mailbox-reply-collapse': '',
                  onClick: function () { setReplyExpandedState({ threadId: selectedId, open: false }) },
                }, '收起')
                : null,
              // 展开态同样在「发送」旁边(顺序:收起 → 创建任务 → 发送),与收起态共用 submitReply
              replyExpanded
                ? h('button', {
                  key: 'create-task',
                  type: 'button',
                  style: mergeStyle(S.button, S.replyAction),
                  disabled: busy,
                  title: '发送这条消息,并请主会话把它建成任务板上的一个任务(不会自动提交)',
                  'data-mailbox-reply-create-task': '',
                  onClick: function () { submitReply(true) },
                }, '创建任务')
                : null,
              replyExpanded
                ? h('button', {
                  key: 'send',
                  type: 'button',
                  style: mergeStyle(S.buttonPrimary, S.replyAction),
                  disabled: busy,
                  'data-mailbox-reply-send': '',
                  onClick: function () { submitReply() },
                }, busy ? '发送中…' : '发送')
                : null,
            ]),
          ]),
          // 2026-12-17:划选消息正文后浮在选区旁的唯一一颗「引用文本」胶囊(位置 fixed,不在消息卡片里面,不参与消息的点击链)。
          // mousedown 的 preventDefault 很关键:按在按钮上时浏览器不会清掉选区 / 不把焦点从页面挪走;
          // stopPropagation 保证按浮层不会冒泡到任何原控件的点击处理;click 只做「追加到回复框 + 聚焦」,不自动发送。
          // 悬停 / 键盘聚焦时叠 quoteButtonHot(底色令牌换成浮层悬停底色 + 主题色描边),移开 / 失焦还原。
          activeQuote === null ? null : h('button', {
            key: 'quote',
            type: 'button',
            // 基础胶囊样式 + 悬停 / 聚焦热态(若有) + 本次选区算出的 fixed 视口坐标 left / top。
            style: mergeStyle(mergeStyle(S.quoteButton, quoteHot ? S.quoteButtonHot : {}), { left: String(activeQuote.left) + 'px', top: String(activeQuote.top) + 'px' }),
            'data-mailbox-quote-button': '',
            'data-mailbox-quote-placement': activeQuote.placement,
            title: '引用这段文字,追加到回复框',
            'aria-label': QUOTE_BUTTON_LABEL + ':把选中的文字追加到回复框',
            onMouseDown: function (event) {
              if (event === null || event === undefined) return
              if (typeof event.preventDefault === 'function') event.preventDefault()
              if (typeof event.stopPropagation === 'function') event.stopPropagation()
            },
            onPointerDown: function (event) {
              if (event === null || event === undefined) return
              if (typeof event.preventDefault === 'function') event.preventDefault()
              if (typeof event.stopPropagation === 'function') event.stopPropagation()
            },
            onClick: function (event) {
              if (event !== null && event !== undefined) {
                if (typeof event.preventDefault === 'function') event.preventDefault()
                if (typeof event.stopPropagation === 'function') event.stopPropagation()
              }
              insertQuoteToReply()
            },
            onMouseEnter: function () { setQuoteHot(true) },
            onMouseLeave: function () { setQuoteHot(false) },
            onFocus: function () { setQuoteHot(true) },
            onBlur: function () { setQuoteHot(false) },
          }, QUOTE_BUTTON_LABEL),
        ])
      }

      /**
       * 新串表单 —— 2026-12-10 起整块住在**右栏**(左栏只留「写新串」按钮当入口)。
       * 占满右栏宽度与剩余高度:顶部一行(标题 + 提示 + 窄屏「‹ 返回」)、主题一行、
       * 正文最小 8 行随窗口拉长、底部一行「发到信箱 / 丢弃草稿」+ 提示
       * (2026-12-15 起原「收起」按钮不再渲染,见 actions 里的说明)。
       * 草稿仍由 patchForm 写 localStorage,切页签 / 左栏入口收起 / 点串都不丢。
       * @returns {object|null} 元素(表单未开时给 null)。
       */
      function renderFormPane() {
        if (formOpen !== true) return null
        return h('div', {
          style: mergeStyle(S.detailPane, S.formPane),
          'data-mailbox-form-pane': '',
          'data-mailbox-detail-pane': '',
        }, [
          h('div', { key: 'head', style: S.formHead }, [
            h('h3', { key: 'title', style: S.detailSubject }, '写新串'),
            h('span', { key: 'hint', style: S.composerHint }, '整段转给主会话,不截断'),
            h('span', { key: 'spacer', style: S.spacer }),
            // 窄屏单栏:表单自己占一屏,得有路回列表
            narrow
              ? h('button', {
                key: 'back',
                type: 'button',
                style: S.backButton,
                'data-mailbox-back': '',
                onClick: function () { patchForm('open', false) },
              }, '‹ 返回')
              : null,
          ]),
          h('div', { key: 'form', style: mergeStyle(S.form, S.formCard), 'data-mailbox-form': '' }, [
            h('input', {
              key: 'subject',
              style: S.input,
              type: 'text',
              placeholder: '主题(可留空,默认取正文第一行)',
              value: String(form.subject || ''),
              disabled: busy,
              'data-mailbox-form-subject': '',
              onChange: function (event) { patchForm('subject', String(event.target.value)) },
            }),
            h('textarea', {
              key: 'text',
              style: mergeStyle(S.textarea, S.formText),
              rows: 8,
              placeholder: '想问什么 / 想讨论什么?整段发给主会话,不截断。Ctrl+V 可贴图。',
              value: String(form.text || ''),
              disabled: busy,
              autoFocus: true,
              'data-mailbox-form-text': '',
              onChange: function (event) { patchForm('text', String(event.target.value)) },
              onPaste: function (event) { onPaste(event, 'form') },
            }),
            renderPendingImages(formImages, 'form'),
            h('div', { key: 'actions', style: S.formActions }, [
              h('button', {
                key: 'send',
                type: 'button',
                style: S.buttonPrimary,
                disabled: busy,
                'data-mailbox-form-send': '',
                onClick: submitThread,
              }, busy ? '发送中…' : '发到信箱'),
              // 2026-12-15(用户:「信箱-写新串-收起按钮的行为有问题,会直接关闭卡片,给它隐藏了」):
              // 原「收起」按钮(`data-mailbox-form-cancel`,onClick 里 `patchForm('open', false)`)
              // 点下去会把整张写新串卡片关掉。按要求**不再渲染**这颗按钮(不是 display:none 留空位);
              // 表单状态与其它关闭入口(左栏「写新串/收起」开关、窄屏「‹ 返回」、点串、提交成功、
              // 丢弃草稿)全部原样不动。
              h('button', {
                key: 'discard',
                type: 'button',
                style: S.buttonQuiet,
                disabled: busy,
                'data-mailbox-form-discard': '',
                onClick: function () {
                  releaseImages(formImages)
                  setFormImages([])
                  writeStore(draftKeyOf(sessionId), '')
                  setFormState(emptyDraft(sessionId))
                  note('flash', '已丢弃草稿')
                },
              }, '丢弃草稿'),
              h('span', { key: 'hint', style: S.composerHint }, '留空主题也能发;正文上限 20000 字符'),
            ]),
            ]),
        ])
      }

      /**
       * 图片灯箱(照任务页:遮罩 / × / Esc 关闭,←→ 循环)。
       * @returns {object|null} 元素。
       */
      function renderLightbox() {
        if (lightbox === null || lightbox === undefined || !Array.isArray(lightbox.items) || lightbox.items.length === 0) return null
        var index = lightbox.index
        if (!Number.isSafeInteger(index) || index < 0 || index >= lightbox.items.length) index = 0
        var item = lightbox.items[index]
        var stop = function (event) {
          if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation()
        }
        var caption = (item.name ? item.name + ' · ' : '') + String(index + 1) + ' / ' + String(lightbox.items.length)
        return h('div', {
          key: 'lightbox',
          style: S.lightboxMask,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '图片预览',
          tabIndex: -1,
          'data-mailbox-lightbox': '',
          'data-lightbox-index': String(index),
          onClick: function () { closeLightbox() },
          onKeyDown: function (event) {
            if (event === null || event === undefined) return
            if (event.key === 'Escape') {
              if (typeof event.preventDefault === 'function') event.preventDefault()
              closeLightbox()
              return
            }
            if (lightbox.items.length < 2) return
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              if (typeof event.preventDefault === 'function') event.preventDefault()
              stepLightbox(event.key === 'ArrowLeft' ? -1 : 1)
            }
          },
        }, [
          h('button', {
            key: 'close',
            type: 'button',
            style: S.lightboxClose,
            title: '关闭(Esc)',
            'aria-label': '关闭图片预览',
            autoFocus: true,
            'data-lightbox-close': '',
            onClick: function (event) { stop(event); closeLightbox() },
          }, '×'),
          h('figure', { key: 'figure', style: S.lightboxFigure, onClick: stop }, [
            h('img', { key: 'image', src: item.url, alt: item.name || '图片预览', style: S.lightboxImage, 'data-lightbox-image': '' }),
            h('figcaption', { key: 'caption', style: S.lightboxCaption, 'data-lightbox-caption': '' }, caption),
          ]),
          lightbox.items.length > 1
            ? h('button', {
              key: 'prev',
              type: 'button',
              style: mergeStyle(S.lightboxNav, { left: '12px' }),
              title: '上一张(←)',
              'aria-label': '上一张',
              'data-lightbox-prev': '',
              onClick: function (event) { stop(event); stepLightbox(-1) },
            }, '‹')
            : null,
          lightbox.items.length > 1
            ? h('button', {
              key: 'next',
              type: 'button',
              style: mergeStyle(S.lightboxNav, { right: '12px' }),
              title: '下一张(→)',
              'aria-label': '下一张',
              'data-lightbox-next': '',
              onClick: function (event) { stop(event); stepLightbox(1) },
            }, '›')
            : null,
        ])
      }

      var countText = counts.threads === 0
        ? '还没有串'
        : String(counts.threads) + ' 个串(未结 ' + String(counts.open) + ' / 已结 ' + String(counts.closed)
          + (counts.unreplied > 0 ? ',待回复 ' + String(counts.unreplied) : '')
          + (unread.total > 0 ? ',未读 ' + String(unread.total) : '') + ')'

      return h('div', {
        style: S.root,
        'data-mailbox-page': '',
        'data-conversation-composer-overlay': '',
        'data-mailbox-scope': scope,
        // 表单是否开着(它在右栏,页面级信号放根上,测试与排障都不用猜)
        'data-mailbox-form-open': formOpen ? '1' : '0',
      }, [
        // 2026-12-09:顶部那一整行横跨左右两栏的控件(标题/计数/搜索/筛选/写新串)已经搬进左栏目录栏,
        // 这里只留错误与回执两条细提示(整宽,不占布局高度以外的东西)。
        status.error.length > 0 ? h('div', { key: 'error', style: S.error, 'data-mailbox-error': '' }, status.error) : null,
        status.flash.length > 0 ? h('div', { key: 'flash', style: S.flash, 'data-mailbox-flash': '' }, status.flash) : null,
        h('div', { key: 'body', style: S.body }, [
          showList ? renderListPane() : null,
          showDetail ? renderDetailPane() : null,
          narrow && detail === null && formOpen !== true && counts.threads === 0
            ? h('div', { key: 'narrow-empty', style: S.empty }, '还没有任何串。')
            : null,
        ]),
        renderLightbox(),
      ])
    }

    // ── 草稿 ──────────────────────────────────────────────────────────────

    /**
     * 空草稿。
     * @param {string} sessionId 会话 id。
     * @returns {{sessionId: string, open: boolean, subject: string, text: string}} 草稿。
     */
    function emptyDraft(sessionId) {
      return { sessionId: typeof sessionId === 'string' ? sessionId : '', open: false, subject: '', text: '' }
    }

    /**
     * 从 localStorage 读新串草稿(坏的当空草稿,不让页面崩)。
     * @param {string} sessionId 会话 id。
     * @returns {{sessionId: string, open: boolean, subject: string, text: string}} 草稿。
     */
    function readDraft(sessionId) {
      // 2026-12-09:只有图片、没有文字的草稿也算"有草稿",卡片要自动展开
      var imagesPending = readDraftImages(formImagesKeyOf(sessionId)).length > 0
      var raw = readStore(draftKeyOf(sessionId))
      if (raw.length === 0) return imagesPending ? mergeStyle(emptyDraft(sessionId), { open: true }) : emptyDraft(sessionId)
      var parsed
      try {
        parsed = JSON.parse(raw)
      } catch (error) {
        return emptyDraft(sessionId)
      }
      if (parsed === null || typeof parsed !== 'object') return emptyDraft(sessionId)
      return {
        sessionId: typeof sessionId === 'string' ? sessionId : '',
        // 有草稿内容就自动展开表单(与任务页同一直觉)
        open: parsed.open === true || imagesPending
          || String(parsed.text || '').length > 0 || String(parsed.subject || '').length > 0,
        subject: typeof parsed.subject === 'string' ? parsed.subject : '',
        text: typeof parsed.text === 'string' ? parsed.text : '',
      }
    }

    // ── 页面级样式注入 ──────────────────────────────────────────────────
    /**
     * 2026-12-09(用户:「改信箱和任务板的界面,隐藏底部输入框」):
     * 底部那个对话输入框由**会话外壳**(ui-conversation 的 composer seat)渲染,不属于本页;
     * 官方没有"按页签隐藏输入框"的注册选项(conversation.view 的 registerOptions 只有 id / order / label;
     * conversation.composer 那条 chain 的选择器只拿到 sessionId / session / pendingInteraction,拿不到当前页签)。
     *
     * 于是用 CSS:外壳的 seat 带 data-composer-seat,会话内容根带 data-conversation-content,两者是同一条
     * scrollBody 里的兄弟。只在"内容根里挂着本页根(带 data-mailbox-page)"时把 seat **display:none**:
     *   · 切走 → 本页根卸载 → 选择器立刻不匹配 → 输入框原样回来;
     *   · **只隐藏不卸载** —— React 树不动,外壳输入框里打了一半的字和贴的图都还在;
     *   · seat 量出的 --dsh-composer-height 变 0,本页 padding-bottom 自动收回,不留空白条。
     * :has() 与宿主 ConversationRoot.module.css 用的 .scrollBody:has(...) 同款。
     */
    var COMPOSER_HIDE_STYLE_ID = 'dsh-mailbox-hide-composer'
    var COMPOSER_HIDE_CSS = [
      '[data-conversation-content]:has([data-mailbox-page]) [data-composer-seat]{display:none!important}',
    ].join('\n')

    /**
     * 幂等注入一段页面级样式(已有同 id 的 <style> 就直接返回;宿主没 document(单测)时整段跳过)。
     * @param {string} id <style> 的 id。
     * @param {string} css 样式正文。
     * @returns {void}
     */
    function ensureStyleElement(id, css) {
      if (typeof document === 'undefined' || document === null) return
      var head = document.head
      if (head === null || head === undefined) return
      if (typeof document.getElementById === 'function' && document.getElementById(id) !== null) return
      if (typeof document.createElement !== 'function') return
      var style = document.createElement('style')
      style.id = id
      style.textContent = css
      head.appendChild(style)
    }

    /**
     * 幂等注入「隐藏外壳输入框」的样式(同 id 只插一次;样式本身靠 :has(本页根) 自我限域)。
     * @returns {void}
     */
    function ensureHideComposerStyle() {
      ensureStyleElement(COMPOSER_HIDE_STYLE_ID, COMPOSER_HIDE_CSS)
    }

    // ── 注册 ────────────────────────────────────────────────────────────

    var inject = ['slots']

    /**
     * 等 conversation.view 插槽就绪后注册本页。
     * @param {object} ctx 客户端插件上下文。
     * @returns {void}
     */
    function apply(ctx) {
      // 2026-12-09:进「信箱」页时把外壳底部输入框藏起来(只隐藏不卸载,草稿自然还在)
      ensureHideComposerStyle()
      var slots = ctx.get('slots')
      if (slots === undefined) return
      slots.inject(SLOT, function () {
        return slots.register(
          { name: SLOT, id: SLOT_ID, order: SLOT_ORDER, label: SLOT_LABEL },
          MailboxPage,
        )
      })
    }

    exports.apply = apply
    exports.inject = inject
    // 排障/单测用(宿主不消费):插槽坐标、纯函数、组件本体与样式表。
    exports.__internals = {
      SLOT: SLOT,
      SLOT_ID: SLOT_ID,
      SLOT_ORDER: SLOT_ORDER,
      SLOT_LABEL: SLOT_LABEL,
      PROJECTION_KEY: PROJECTION_KEY,
      ROUTE: ROUTE,
      UPLOAD_ROUTE: UPLOAD_ROUTE,
      PAGE_HEADER: PAGE_HEADER,
      PAGE_MARKER: PAGE_MARKER,
      DRAFT_KEY_PREFIX: DRAFT_KEY_PREFIX,
      REPLY_KEY_PREFIX: REPLY_KEY_PREFIX,
      // 2026-12-13:时间组的时间窗 + 各组的折叠记忆(单测直接调这些纯函数)
      GROUP_KEY_PREFIX: GROUP_KEY_PREFIX,
      // 2026-12-14:置顶的未读组 + 四组的渲染顺序(未读在前;折叠记忆与渲染都遍历它)
      UNREAD_GROUP: UNREAD_GROUP,
      LIST_GROUPS: LIST_GROUPS,
      // 2026-12-13:未读位置表(单测直接调这些纯函数 / 存储函数)
      READ_KEY_PREFIX: READ_KEY_PREFIX,
      // 2026-12-15:视图记忆(选中串 / 筛选 / 搜索 / 滚动位置)的键名 + 纯函数 / 存储函数,单测直接调
      VIEW_KEY_PREFIX: VIEW_KEY_PREFIX,
      viewMemoryKeyOf: viewMemoryKeyOf,
      defaultViewMemory: defaultViewMemory,
      normalizeViewScope: normalizeViewScope,
      normalizeViewMemory: normalizeViewMemory,
      readViewMemory: readViewMemory,
      writeViewMemory: writeViewMemory,
      patchViewMemory: patchViewMemory,
      rememberThreadScroll: rememberThreadScroll,
      rememberListScroll: rememberListScroll,
      readMarkKeyOf: readMarkKeyOf,
      messageMarkOf: messageMarkOf,
      threadMarkOf: threadMarkOf,
      normalizeMark: normalizeMark,
      sameMark: sameMark,
      readReadMarks: readReadMarks,
      writeReadMarks: writeReadMarks,
      threadUnreadCount: threadUnreadCount,
      unreadOfThreads: unreadOfThreads,
      // 2026-12-14:打开串时的初始视口(未读起点 + 目标位置都是纯函数,单测直接喂数据/几何)
      unreadAnchorIndexOf: unreadAnchorIndexOf,
      isUnreadMessage: isUnreadMessage,
      firstUnreadIndexOf: firstUnreadIndexOf,
      lastModelMessageIndexOf: lastModelMessageIndexOf,
      openAnchorOf: openAnchorOf,
      scrollTargetOf: scrollTargetOf,
      nearBottomOf: nearBottomOf,
      messageNodeOf: messageNodeOf,
      offsetInContent: offsetInContent,
      SCROLL_TOP_MARGIN: SCROLL_TOP_MARGIN,
      BOTTOM_SLACK_PX: BOTTOM_SLACK_PX,
      SCROLL_SETTLE_MS: SCROLL_SETTLE_MS,
      groupUnreadOf: groupUnreadOf,
      seedReadMarks: seedReadMarks,
      forcedMarkOf: forcedMarkOf,
      THREAD_GROUPS: THREAD_GROUPS,
      DAY_MS: DAY_MS,
      WEEK_MS: WEEK_MS,
      groupCollapseKeyOf: groupCollapseKeyOf,
      readGroupCollapse: readGroupCollapse,
      writeGroupCollapse: writeGroupCollapse,
      defaultGroupCollapse: defaultGroupCollapse,
      threadActivityAt: threadActivityAt,
      groupKeyOf: groupKeyOf,
      groupThreadEntries: groupThreadEntries,
      // 2026-12-09:草稿图片的内存缓存(切页签不丢)
      formImagesKeyOf: formImagesKeyOf,
      replyImagesKeyOf: replyImagesKeyOf,
      readDraftImages: readDraftImages,
      writeDraftImages: writeDraftImages,
      clearDraftImages: clearDraftImages,
      NARROW_BREAKPOINT: NARROW_BREAKPOINT,
      MAX_IMAGES: MAX_IMAGES,
      MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
      IMAGE_MEDIA_TYPES: IMAGE_MEDIA_TYPES,
      SCOPES: SCOPES,
      COMPOSER_HIDE_STYLE_ID: COMPOSER_HIDE_STYLE_ID,
      COMPOSER_HIDE_CSS: COMPOSER_HIDE_CSS,
      ensureHideComposerStyle: ensureHideComposerStyle,
      MailboxPage: MailboxPage,
      styles: S,
      tokens: TOKENS,
      clipChars: clipChars,
      firstLineOf: firstLineOf,
      formatTime: formatTime,
      lastMessageOf: lastMessageOf,
      isUnreplied: isUnreplied,
      // 2026-12-14:短标题(单测直接喂数据调这两个纯函数)
      displayTitleOf: displayTitleOf,
      isMainArchivedThread: isMainArchivedThread,
      titleStateOf: titleStateOf,
      orderThreads: orderThreads,
      matchTerms: matchTerms,
      textMatches: textMatches,
      threadHits: threadHits,
      snippetOf: snippetOf,
      filterThreads: filterThreads,
      summarizeThreads: summarizeThreads,
      signatureOf: signatureOf,
      imageUrlOf: imageUrlOf,
      imageNameOf: imageNameOf,
      formatBytes: formatBytes,
      objectUrlOf: objectUrlOf,
      mergeStyle: mergeStyle,
      isNarrowViewport: isNarrowViewport,
      emptyDraft: emptyDraft,
      readDraft: readDraft,
      draftKeyOf: draftKeyOf,
      replyKeyOf: replyKeyOf,
      postWrite: postWrite,
      uploadOneImage: uploadOneImage,
      uploadImages: uploadImages,
      // 2026-12-13:Markdown 渲染(零依赖)
      SAFE_LINK_PROTOCOLS: SAFE_LINK_PROTOCOLS,
      safeHrefOf: safeHrefOf,
      inlineNodes: inlineNodes,
      parseMarkdownBlocks: parseMarkdownBlocks,
      renderMarkdown: renderMarkdown,
      // 2026-12-17:引用文本(选区读取 / 引用块格式 / 浮层定位纯函数与按钮尺寸常量,单测直接喂数据与几何)
      QUOTE_BUTTON_LABEL: QUOTE_BUTTON_LABEL,
      QUOTE_MENU_WIDTH: QUOTE_MENU_WIDTH,
      QUOTE_MENU_HEIGHT: QUOTE_MENU_HEIGHT,
      QUOTE_MENU_GAP: QUOTE_MENU_GAP,
      QUOTE_MENU_MARGIN: QUOTE_MENU_MARGIN,
      formatQuoteBlock: formatQuoteBlock,
      appendQuoteToDraft: appendQuoteToDraft,
      readMessageQuoteSelection: readMessageQuoteSelection,
      quoteMenuPosition: quoteMenuPosition,
    }
    return module.exports
  },
})
