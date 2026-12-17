// 浏览器端插件主体:会话视图顶部的「任务」页(插槽 conversation.view, id 'taskboard', order 5)。
//
// 位置证据(源码):dsh-cordis-client-runner/lib/client.js:4580 的插槽目录条目
//   key: "conversation.view" / kind: "list" / scope: "session"
//   summary: "Registered Conversation target Views, rendered one at a time."
//   registerOptions.order: "Position among the entries, ascending (default 0)."
// 占位者:dsh-client-ui-chat id 'chat' order 0 / dsh-client-ui-mailbox-page id 'mailbox' order 3 /
//   dsh-client-ui-trajectory id 'trajectory' order 10 / dsh-experimental-client-ui-stats id 'stats' order 40
//   (分别见各包 lib/client.js 的 slots.register)。
// 于是 5 = 对话 / 信箱之后的第三页,轨迹(10)、统计(40)排在其后;标签用 '任务'。
//
// 数据来源是宿主半身(dsh-host-taskboard)注册的会话投影 taskboard:
//   · 投影由宿主的 plugin record 折叠而来,客户端不重放日志、不自己算状态;
//   · 变更经 session/projection 帧推过来,已打开的页面即时更新,不需要刷新。
// 用户新建任务 / 回答待决策项 / 给已完成卡片追加一句 → POST /api/taskboard/write(宿主那条同源路由),
// 宿主 appendPluginRecord 一条新记录 → 投影变 → 本页重渲染;下一次请求前面还会多一条 notice。
//
// 第四轮的页面口径(对应设计说明 §14):
//   1. 进行中卡片**默认展开**;用户手动收起后按任务 id 记在浏览器 localStorage,刷新/切页签后保持。
//      (第十七轮起:已完成 / 已归档卡片默认折叠,展开状态只记在本页内存里,刷新回默认。)
//   2. 页面**没有任何改状态的控件**(状态只由模型经 taskboard_upsert 设置);状态只作为只读文字出现。
//   3. 两列:**左 = 进行中 + 挂起(权重 3)**,**右 = 已完成(权重 2)**;列内按 updatedAt 倒序,
//      列头给计数;窄屏(<900px)退化为单列。(第十一轮改成 左 = 进行中 / 右 = 已完成 · 已归档,见下)
//   4. 「已完成」每张卡片底部有输入框:输入一句话即新增一条「进行中」子任务(任务自动退回进行中);
//      先点一条子任务当目标,同一输入框就变成"给这条子任务补一句说明"。
//   5. 子任务 = 状态 + 一句话解释;挂在子任务上的待决策项显示在该子任务下面。
//
// 第五轮(对应设计说明 §15)的两条页面口径:
//   1. **决策项挂在子任务上**:子任务行下面缩进渲染它自己的未答/已答决策项(含选项与状态);
//      任务头部只显示汇总计数(未决 N · 已定 M),详情里不再单列决策项、也没有"任务级"那一块。
//   2. **新建表单可以指定归属**:待决策项每行 "#n 问题 | 选项…" 挂到第 n 条子任务;
//      不写 #n 时宿主把它挂到一条「待定事项」子任务上(不再有任务级决策项)。
//
// 第六轮(对应设计说明 §16)只加一处可见变化:**挂起条目显示挂起原因**
//   · 挂起的任务:行上一个「挂起:…」徽标(有理由才有),详情里一行完整原因;
//   · 挂起的子任务:子任务行下一行「挂起原因:…」;
//   · kind = decision 时显示它指向的那条待决策项原文(指向已答的会带"已答:结论");
//   · kind = infeasible 时显示那段原因;旧数据补的默认原因也会照实显示。
//   页面**仍然不提供**改状态的入口(状态只由模型经 taskboard_upsert 设置),所以"挂起必须给理由"
//   这条约束只落在模型侧的工具校验里。
//
// 第七轮(对应设计说明 §17)四处可见变化:
//   ① **「等你 / 等模型」徽标**:宿主派生 waiter(有未答项 = 等你,没未答项且 doing = 等模型),
//      页面在任务行与子任务行上各标一个;只显示状态,不改任何数据;
//   ③ **子任务产物清单**:子任务行下一块「产物」,路径等宽字体、可点即复制(不做行级 diff);
//   ④ **人侧挂起入口**:每个 doing 的任务/子任务有「挂起」按钮,点了弹一层输入框,**理由必填 ≥4 字**,
//      确认后 POST /api/taskboard/write op:'shelve';仍**没有**改回进行中 / 改完成的按钮;
//   ⑤ **页头三档筛选**:全部 / 等我 / 等模型(各带计数,默认全部,按会话记在 localStorage)。
//
// 第八轮(对应设计说明 §18)只加一枚**会话头右侧的只读小胶囊「任务看板-待决策-N」**
//   (插槽 conversation.session.header.actions,id 'taskboard-waiting',order 30):
//   · N = 本会话 tasks[].decisions[].status === 'open' 的条数,与宿主 summarize().openDecisions 同口径
//     (第十四轮起改成只数进行中任务,页头仍是整板口径,见文件末尾第十四轮);
//   · N=0 时整个胶囊不渲染;座位不注入 selectView,所以不可点击,只靠 title 指路「任务」页签;
//   · 数据仍走 useProjection('taskboard'):投影帧一到就重渲染,答完一项数字当场变小,不用刷新。
//
// 第十轮(2026-11-15,用户四条改动)五处可见变化:
//   ① **新建任务草稿**:任务/子任务每次输入写 localStorage(dsh.taskboard.draft:<sessionId>),
//      重开页面自动恢复;「收起」保留草稿,「丢弃草稿」清空,提交成功才清;
//   ② **整页不滚**:根固定高 flex、overflow:hidden,并带 data-conversation-composer-overlay
//      (与上游 trajectory/stats 同款:ConversationRoot 让 .viewArea 定高、.scrollBody 不再滚,输入框浮在底部,
//      根用 --dsh-composer-height 给它让位);头部/筛选/表单固定,只有 [data-taskboard-scroll] 内部滚
//      (移动端同样);新建表单壳子限高、字段区自己滚、操作行固定(第十七轮改成按内容自动增高,见下);
//   ③ **字号跟 DSH 设置**:不再写死 px,读 body 上的 --dsh-content-font-size /
//      --dsh-content-font-size-secondary / --dsh-content-font-delta / --dsh-font-family-*(行高用 calc 跟 delta);
//   ④ **模型作废项**:已定项按 settledBy 显示「已定 / 模型作废」,卡片与页头单列作废计数。
//
// 第十一轮(2026-11-16,用户两条显示问题)两处可见变化:
//   ① **标题完整显示**:卡片头拆成两行 —— 首行「状态徽标 + 标题」,标题吃满剩余宽度、不限行数、
//      不加省略号(长单词/长路径靠 overflow-wrap:anywhere 断开);次行才是副标题/决策项计数/
//      挂起理由/等你-等模型/挂起/收起,它们自己换行,不会被多行标题挤成"完…"这种一两个字的宽度;
//   ② **挂起归入右栏**:左 = 进行中,右 = 已完成 · 已归档(done + suspended);列头与页头计数同步,
//      筛选(全部/等我/等模型)仍在分栏**之前**生效,口径不变。
//
// 第十二轮(2026-11-16,用户点选)一处可见变化:**会话头胶囊可以点,点了切到「任务」页签**
//   ① 官方没给这个座位跳转能力:slot 目录里 conversation.session.header.actions 的 ownerProps 是空的
//      (没有 selectView / openView),页签选中态存在 ui-conversation 声明的会话 store 里(字段 view,
//      持久化键 dsh.conversation.<sessionId>);页签栏点一下 = activateView(target) + store.actions.setView(id);
//   ② 所以本包从 slots 注册表读那条 store 句柄(conversation.session.header 注册项的 options.store),
//      填进自己的 register 选项 ⇒ 渲染器给组件 useStore + actions,与页签栏**同一个实例**;点击只调
//      actions.setView('taskboard')(等价官方 selectView 的后半段),不改 DOM、不碰其它页签;
//   ③ 句柄拿不到(ui-conversation 缺席/改版)时退回原来的只读 span,不抛错;
//   ④ 交互:原生 <button type="button">(Enter/Space 浏览器自带)、cursor:pointer、title「查看任务看板」、
//      可点区域 ≥32×32px;文案/计数/投影订阅口径不变,点完数字不跳变。
//
// 第十三轮(2026-11-16,决策项背景说明)一处可见变化:**决策卡片显示宿主给的可选 detail(背景)**
//   ① 数据:decisions[].detail(可选;宿主读旧记录时不会凭空造这个键,页面按空串兜底 —— 没有就不渲染);
//   ② 版面:背景整块独占问句下面一行(flex-basis 100% + order:1),不参与选项/作答行的收缩,
//      所以长背景只会把卡片往下撑,不会把选项按钮挤成一条缝;
//   ③ 长文:默认折叠 —— 未答 3 行 / 已答 2 行(答完只需回看大意);超过 90 字或含换行时给
//      「展开背景 / 收起背景」,折叠态 title 挂全文(桌面悬停可读);
//   ④ 已答项**也显示**背景(常要回看当初为什么问),但更短更淡;展开状态只在本页生命周期内。
//
// 第十四轮(2026-11-16,归档栏只看到一条 + 徽标口径)两处变化:
//   ① **每列自己滚**:两栏模式下 columns 被限制在内容区高度里,每列的表头固定、卡片列表
//      ([data-taskboard-column-scroll])自己 overflow-y:auto,并带 8px 可见滚动条(宿主默认是
//      看不见的 overlay scrollbar,长列表看起来像"只有一张卡");窄屏仍是单列 + 内容区整体滚。
//      根 padding-bottom 继续用 --dsh-composer-height 给输入框让位,列表再留 16px 底距。
//      表单壳子补 minHeight:132px —— 以前它和 8000px 高的列表按内容高度分摊 flex 收缩,
//      720p 下会被压成 19px 的一条"标题"(用户截图里那条细缝);
//   ② **会话头徽标只数进行中的未决项**:胶囊 N = 各 doing 任务的 open 决策项之和
//      (openDecisionTotalOfDoing);页头的「未决 N」仍是整板口径(openDecisionTotal,含已归档),
//      两者**故意不同**,不要合并。
//
// 第十七轮(2026-11-20,用户两批改动):
//   ① **创建任务 UI**:移除「图片」「待决策项」两个字段;「标题」改名「任务」并换成多行 textarea,
//      随内容自动增高(不出现内部滚动条),上方一行提示「可直接把图片粘贴进来」;
//      图片改为粘进任务框,贴后只在框下出现一行缩略图(可点 × 移除),不再是独立字段;
//      新建表单壳子按内容自动增高(去掉 60vh/520px 上限与 flex 收缩),字段区不再默认滚;
//      卡片 li 明确 flex:0 0 auto,长标题 / 详情不被压扁;
//   ② **自动折叠**:已完成 / 已归档(done + suspended)任务卡片默认折叠,点行展开;
//      进行中任务的详情里,状态为「完成」的子任务与模型标「作废」的决策项默认折叠,
//      各给「展开 / 收起」文字按钮。折叠相关的展开状态只存页面内存(不写 localStorage),刷新回默认;
//      进行中任务原有的收起记忆(按任务 id 存 localStorage)保持不变。
//
// 第二十一轮(2026-12-04,用户:「修改任务板插件子任务的排序,从上到下,待回答->进行中->挂起->完成,块内新的在上」):
//   ① **子任务列表按状态分组显示**:详情里的子任务行(以及卡片底部的"给哪条补说明"chip)顺序固定为
//      「待回答 → 进行中 → 挂起 → 完成」,每组内部**新的在上**(数组下标倒序 = 创建序倒序);
//   ② **「待回答」是派生的组**:判据是这条子任务身上挂着 status==='open' 的待决策项(不是第四档状态);
//      挂起但仍等某个答案的也归这一组 —— 答案一到宿主会把它放回进行中,它本来就该排前面;
//   ③ 只排**渲染清单**:task.subtasks 原顺序不动,折叠状态(按任务 id + 子任务 id 记)、决策项归属、
//      宿主投影与工具入参全部照旧;纯函数 orderSubtasks / subtaskGroupOf 与宿主 board.js 同口径。
//
// 第二十二轮(2026-12-05,用户:「创建任务卡片的任务描述输入框自动拉长不设上限,始终能显示所有输入文字」):
//  ① **输入框真的不封顶**:任务 textarea 本身没有 maxHeight,高度由 autoGrowTextarea 按 scrollHeight 写;
//     但字段区是 flex 列,默认 flex-shrink:1 会在卡片变矮时把它**压回去**(实测 100 行:内联高 2210px、
//     实际只渲染 577px,剩下 1600 多像素既看不见也滚不到),再用 overflow:hidden 一裁就彻底没了。
//     所以 style 上补 flexShrink:0(不许压)+ overflowWrap:anywhere(超长单行在框内换行,不靠横向滚动);
//  ② **卡片不再用写死的视口百分比封顶**:原 maxHeight:calc(100vh - 120px) 没扣页头 / 分页 / 筛选(实测约 118px),
//     也没扣 root 底部给浮层输入框留的 padding(composer 高 + 8px)⇒ 900px 高的窗口里卡片底边落在 916px、
//     「创建 / 收起」压在浮层输入框下面点不到。改成:表单与内容区一起装进一层「剩余高度框」styles.content
//     (flex:1 1 auto + min-height:0),表单 maxHeight:100% 就是这层壳的高度 —— 由布局引擎自己算,
//     没有常量可写错,composer 高度变化也跟着变;
//  ③ 字段区(formBody)继续在卡片内部滚,操作行(formActions)常驻卡片底边 ⇒ 任何输入长度下按钮都点得到,
//     不采用「整张卡片一起滚」(那样按钮要被滚出来,而且半透明主题底色做不了不透明的吸底操作行)。
//     与 dsh-todo-panel 的 panelBox 的取舍:那边卡片是 position:fixed 脱离文档流,只能 JS 读 rect 算上限;
//     这边卡片是普通 flex 子项,直接把「剩余高度」交给 flex 表达更稳(不会因为字号 / 缩放 / 键盘弹出而算错)。
//
// 第二十三轮(2026-12-07,用户:「子任务带多条待决策项的时候把未定项放已定项上面」):
//   ① **一条子任务下的待决策项按「未定 → 已定」显示**:子任务行下面那块 ul 先列 status==='open' 的,
//      再列已答 / 已作废的;组内保持记录原序(创建序 = 模型提问序),不倒序、不按 id 或时间重排;
//   ② **只排渲染清单**:task.decisions 原顺序、折叠状态(按 decisionId 记)、作答输入框与宿主投影一律照旧;
//      纯函数 orderDecisions / decisionGroupOf 与宿主 board.js 同口径 —— 工具输出(taskboard_list)里也是这个顺序。
//
//
// 2026-12-08(用户:「新建任务卡片里粘贴图片后显示的缩略图可以点开查看原图,和对话里的一样」):
//   ① **任务卡片上的图改成站内灯箱**:原来图片条渲染成 <a target="_blank">(点一下跳新标签页),
//      现在是原生 button → 站内灯箱看原图;Enter / Space 由浏览器给出,不自己拦键(不写 onKeyDown);
//   ② **不造第二套交互**:把创建表单那套灯箱(2026-11-22)抽成通用 openLightbox(items, index),
//      表单缩略图与卡片图片共用同一个 lightboxOverlay —— 状态 / Esc / 遮罩 / × / ←→ 一行没重写;
//   ③ **取的是原图**:灯箱 img.src 与卡片缩略图是同一个取图地址(宿主按 sha256 存原图,没有缩略图变体);
//   ④ 可访问性补齐:关闭按钮 autoFocus、关闭后焦点还给缩略图、开着时 Tab 锁在关闭按钮上、Esc 不吃宿主快捷键。
//
// 第十九轮(2026-11-30,用户:「'标完成'按钮改成'归档',不设条件,有未完成的从拒绝改为增加一次确认,像'删除'按钮那样」):
//   ① 任务级按钮**改名「归档」**(原「标完成」),点击仍走宿主 op:'complete-task';
//   ② **取消完成闸门拒绝**:点下去时若还有未完成子任务 / 未定决策项,不再弹宿主错误,
//      而是像「删除」那样就地展开一段确认(「还有 N 项未定、M 条子任务没完成,仍要归档吗?」+「仍要归档 / 取消」),
//      确认后带 force:true 重发,宿主跳过闸门照样置 done;没有 blocker 时仍是一键直接归档,不多弹一次;
//   ③ **状态机没变**:归档 = 任务 status 置 'done',仍只有 doing / suspended / done 三档,
//      **没有 archived 状态**;「归档」只是按钮文案(页面历史列本来就叫「已完成 · 已归档」)。
//
// 2026-12-09(用户三批改动):
//   ① **隐藏外壳底部输入框**:本页挂载时把会话外壳的 composer seat 藏起来(见 COMPOSER_HIDE_CSS)。
//      官方没有按页签隐藏的注册项(conversation.view 只收 id/order/label;conversation.composer 那条 chain
//      的选择器拿不到当前页签),所以用一条**只匹配本页根**的 CSS:display:none,不卸载 ⇒
//      外壳输入框里打了一半的字 / 贴的图原样留着;切走本页根一卸载,选择器立刻失效,输入框自动回来。
//      seat 量出的 --dsh-composer-height 跟着变 0,本页 padding-bottom 自动收到 8px,不留空白条。
//   ② **图片草稿跨页签**(见 draftImageCache):以前只有文字进 localStorage,图片活在组件 state 里,
//      切页签(组件卸载)就没了。现在 state 之外多一层模块级内存缓存,objectURL 不 revoke,
//      「切回来」能拿到同一批图;只有图片的草稿也会自动把卡片打开。刷新整页仍只保文字(理由见那段注释)。
//   ③ **筛选计数与列表同源**(见 waiterSetOfTask):「等你 / 等模型」只数未归档(doing + suspended),
//      已归档任务上挂着的未答项不再算进去 —— 芯片上的数字永远等于点进去看到的条数。
//
// 2026-12-13(用户:「给任务板插件的生成待决策项那块加一个'由模型决定'的附加选项,固定显示在最后,
//   是除了建立时填的哪些条目的额外选项」):
//   ① **渲染时多一个按钮**:未定决策项的选项行在数据里的 options 之后追加固定项「由模型决定」,永远排最后;
//      数据里**没有**这一项(建卡时填什么就是什么,不往里塞),已答 / 已作废的卡片不显示它;
//      卡片自己就填了同名选项时不重复渲染(见 hasModelDecidesOption);
//   ② **点了 = 用户选了「让模型定」这一项**(与 A / B 同级的选择,不是放弃/跳过的退让):复用 op:'answer-decision' 那条链路(结论文本见
//      MODEL_DECIDES_CONCLUSION)。宿主把 conclusion 原样存进 decision.conclusion,也原样写进发给模型的
//      notice(宿主 board.js 的 noticeText 写的是『已定:「<问句>」→ <conclusion>』),所以模型看到的是
//      「由模型决定:用户选择让模型定这一项,由模型自行拍板」,**不是**一个叫「由模型决定」的普通选项;
//   ③ **与数据选项视觉区分**:虚线边框 + 透明底 + 次级文字色(不弱到看不见),一眼看出不是用户给的候选。
//
// 契约(照 DSH 客户端插件模块格式):
//   · window.__ModuleLoader__.load({ id, factory }),id 必须等于包名;
//   · factory 里 require('react')(React 由浏览器模块表提供,不重复安装);
//   · 导出 apply(ctx) 与 inject(服务名列表)。
// 纪律:不 import 任何宿主/客户端包,只用模块表给的 react;样式只用 --dsw-* 主题令牌(带兜底值)。
window.__ModuleLoader__.load({
  id: 'dsh-client-ui-taskboard-page',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports
    Object.defineProperty(exports, Symbol.toStringTag, { value: 'Module' })

    var react = require('react')
    var h = react.createElement

    /** 宿主路由(必须与宿主包 lib/plugin.js 的 ROUTE_PATH 一致)。 */
    var ROUTE = '/api/taskboard/write'
    /** 投影 key(必须与宿主包 lib/projection.js 的 PROJECTION_KEY 一致)。 */
    var PROJECTION_KEY = 'taskboard'
    /** 插槽与行 id(order 5 落在 chat(0) / mailbox(3) 之后,trajectory(10) / stats(40) 之前)。 */
    var SLOT = 'conversation.view'
    var SLOT_ID = 'taskboard'
    var SLOT_ORDER = 5
    var SLOT_LABEL = '任务'
    /** 会话头右侧的只读计数胶囊(第八轮;list 座位,标准 props 带 useProjection)。 */
    var HEADER_SLOT = 'conversation.session.header.actions'
    var HEADER_SLOT_ID = 'taskboard-waiting'
    /** order 30 排在既有条目(agent-team -20 / agent-preset -10 / subagent-catalog 10 / job-list 20)之后。 */
    var HEADER_SLOT_ORDER = 30
    /**
     * 页签选中态(`view`)所在的会话 store 由 ui-conversation 声明;这两条注册项都带同一个句柄,
     * 本包只从 slots 注册表读它,既不 import 那个包,也不猜它内部结构。
     */
    var CONVERSATION_STORE_SLOTS = ['conversation.session.header', 'conversation.session']
    /** 页面请求标记头(必须与宿主包 lib/plugin.js 的 PAGE_CLIENT_HEADER / MARKER 一致;宿主据此只认页面)。 */
    var PAGE_HEADER = 'x-taskboard-client'
    var PAGE_MARKER = 'page'

    // ──「添加到任务描述」:与 dsh-todo-panel 的跨插件契约(两侧常量必须逐字一致) ──────
    // 两个包互不 import、也不共享 ctx 服务,所以只约定页面级的两条通道:
    //   ① 状态:body 上的 data-taskboard-form-open="1" —— 「新建任务」卡片开着时才有;
    //      页面刷新/组件卸载都会自然清掉,没有任何持久化残留。
    //   ② 动作:window 的 CustomEvent('dsh:taskboard-describe', { detail:{ text } }) ——
    //      TODO 点击时派发;本页收到后把 text **追加**进描述草稿(走 setState + 写草稿,
    //      受控 textarea 随即重渲染),再回 'dsh:taskboard-describe-result' { ok, reason }。
    // 本页没挂载(不在「任务」页签)/卡片没开时:不监听 → TODO 侧收不到回执 → 它自己退回原模式。
    var TASK_STATE_ATTR = 'data-taskboard-form-open'
    var TASK_STATE_EVENT = 'dsh:taskboard-form-state'
    var TASK_DESCRIBE_EVENT = 'dsh:taskboard-describe'
    var TASK_RESULT_EVENT = 'dsh:taskboard-describe-result'
    /** 多条待办连续送入时的分隔(空行;与 TODO 侧"整条 = 主行 + 缩进子项"的块状文本对齐)。 */
    var TASK_DESCRIBE_SEPARATOR = '\n\n'

    /**
     * 贴图通道(必须与宿主包 lib/plugin.js 的 ATTACHMENT_PATH 一致):POST 存图 / GET 取图。
     * 图片字节存在宿主 @deepseek-ai/dsh-attachment 的内容寻址 store 里,任务记录只带引用。
     */
    var UPLOAD_ROUTE = '/api/taskboard/attachment'

    /** 一条任务最多几张图 / 单张多少字节(必须与宿主 board.js 的 MAX_IMAGES / MAX_IMAGE_BYTES 一致)。 */
    var MAX_IMAGES = 6
    var MAX_IMAGE_BYTES = 8 * 1024 * 1024
    /** 能贴的图片格式(宿主 attachments.imageLimits.mediaTypes 是最终裁决,这里先挡一次给人话)。 */
    var IMAGE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

    /**
     * 侧栏收起时的左内边距口径(第九轮)。
     * 判断"收没收起"只用 ui-layout 写在 frame 上的官方标记 data-sidebar-collapsed;
     * 让出多少**不猜窗口宽度**,而是量当前左侧索引条(.sr-frame,由 dsh-client-ui-session-rail 渲染)
     * 的右边界,再留 RAIL_GAP 呼吸位;索引条不在时退回它的轨道默认宽(56px)。
     */
    var RAIL_GAP = 12
    var RAIL_FALLBACK_TRACK = 56
    var BASE_PAD_LEFT = 20
    /** 页面左内边距走 CSS 变量:内联样式只读变量,改内边距不惊动 React 的 style diff。 */
    var PAD_LEFT_VAR = '--taskboard-page-pad-left'

    /**
     * 第十四轮:每列列表的可见滚动条(宿主全局把 overlay scrollbar 画成 0 宽,长列表看不出能滚)。
     * 伪元素没法写在内联 style 里,所以注入一段只作用于 [data-taskboard-column-scroll="1"] 的样式,
     * 页面卸载/重渲染都不需要撤 —— 同一 id 只插一次。宿主没 document(单测)时整段跳过。
     */
    var COLUMN_SCROLLBAR_STYLE_ID = 'dsh-taskboard-column-scrollbar'
    var COLUMN_SCROLLBAR_CSS = [
      '[data-taskboard-column-scroll="1"]{scrollbar-width:thin;scrollbar-color:rgba(127,127,127,.55) transparent}',
      '[data-taskboard-column-scroll="1"]::-webkit-scrollbar{width:8px;height:8px}',
      '[data-taskboard-column-scroll="1"]::-webkit-scrollbar-thumb{background:rgba(127,127,127,.45);border-radius:4px}',
      '[data-taskboard-column-scroll="1"]::-webkit-scrollbar-thumb:hover{background:rgba(127,127,127,.7)}',
      '[data-taskboard-column-scroll="1"]::-webkit-scrollbar-track{background:transparent}',
    ].join('\n')

    /**
     * 2026-12-08:缩略图「能点」的视觉暗示。伪类(:hover / :focus-visible / :active)写不进内联 style,
     * 所以仍然走注入样式;只作用于带 data-taskboard-thumb-affordance 的那层壳(卡片图片与表单缩略图)。
     * 描边用 insets 阴影/内缩 outline —— 外壳有 overflow:hidden,向外画会被裁掉。
     */
    var THUMB_STYLE_ID = 'dsh-taskboard-thumb-affordance'
    var THUMB_CSS = [
      '[data-taskboard-thumb-affordance]{cursor:zoom-in}',
      '[data-taskboard-thumb-affordance]:hover{box-shadow:inset 0 0 0 2px var(--dsw-alias-state-business-primary, #4d6bfe)}',
      '[data-taskboard-thumb-affordance]:hover img{filter:brightness(1.08)}',
      '[data-taskboard-thumb-affordance]:focus-visible{outline:2px solid var(--dsw-alias-state-business-primary, #4d6bfe);outline-offset:-2px}',
      '[data-taskboard-thumb-affordance]:active img{transform:scale(.96)}',
    ].join('\n')

    /**
     * 2026-12-09(用户:「改信箱和任务板的界面,隐藏底部输入框」):
     * 底部那个对话输入框是**会话外壳**(ui-conversation 的 composer seat)渲染的,不属于本页;
     * 官方只给了「视图可声明 composer overlay」这一条(本页根上的 data-conversation-composer-overlay),
     * 没有「按页签隐藏输入框」的注册选项(conversation.view 的 registerOptions 只有 id / order / label,
     * conversation.composer 那条 chain 只按 session 路由、拿不到当前页签)。
     *
     * 所以走 CSS:宿主的 seat 带 data-composer-seat、会话内容根带 data-conversation-content,
     * 两者是同一条 scrollBody 里的兄弟。这里只在"会话内容里挂着本页根(带 data-taskboard-page)"时
     * 把 seat **display:none**:
     *   · 切到别的页签,本页根一卸载,选择器立刻不匹配,输入框原样回来;
     *   · **只隐藏、不卸载** —— React 树没动,外壳输入框里已输入的文字 / 已贴的图都还在(DOM 与 state 一起留着);
     *   · seat 高度变 0 后,宿主测出的 --dsh-composer-height 跟着变 0,本页 padding-bottom 自动收到 8px,
     *     不留空白条,也不改其它布局。
     * :has() 不是新要求:宿主自己的 ConversationRoot.module.css 就用
     * .scrollBody:has([data-conversation-composer-overlay]) 判定棋局,同款能力。
     */
    var COMPOSER_HIDE_STYLE_ID = 'dsh-taskboard-hide-composer'
    var COMPOSER_HIDE_CSS = [
      '[data-conversation-content]:has([data-taskboard-page]) [data-composer-seat]{display:none!important}',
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
     * 幂等注入滚动条样式(每次渲染调用都行:已有同 id 的 <style> 就直接返回)。
     * @returns {void}
     */
    function ensureColumnScrollbarStyle() {
      ensureStyleElement(COLUMN_SCROLLBAR_STYLE_ID, COLUMN_SCROLLBAR_CSS)
    }

    /**
     * 幂等注入缩略图可点样式(同 id 只插一次)。
     * @returns {void}
     */
    function ensureThumbAffordanceStyle() {
      ensureStyleElement(THUMB_STYLE_ID, THUMB_CSS)
    }

    /**
     * 幂等注入「隐藏外壳输入框」的样式(同 id 只插一次;样式本身靠 :has(本页根) 自我限域)。
     * @returns {void}
     */
    function ensureHideComposerStyle() {
      ensureStyleElement(COMPOSER_HIDE_STYLE_ID, COMPOSER_HIDE_CSS)
    }

    /** 协调者预设的 id(与该预设 patch 里的 config.id 一致)。 */
    var COORDINATOR_PRESET = 'coordinator'

    /** 三档状态(第四轮:todo / blocked / shelved 已取消)。 */
    var STATUS_LABELS = { doing: '进行中', suspended: '挂起', done: '完成' }
    var DECISION_LABELS = { open: '未定', settled: '已定', modelSettled: '模型作废' }

    /**
     * 固定追加在选项行末尾的「由模型决定」(2026-12-13)。
     *
     * **这一项是用户的选项之一**,与建卡时填的 A / B 同级(用户选了它 = 主动让模型来定这一项,
     * 不是答不出来、也不是放弃):区别只在**谁提供** —— A / B 由建卡方填,这一项由页面固定追加,
     * 所以不进数据。塞进数据会被当成建卡方给的普通候选,出现在工具回执(taskboard_list)与宿主计数里,
     * 还会让用户以为卡片本来就有这一条。
     *
     * 为什么复用作答链路:宿主 op:'answer-decision' 收 conclusion + optionValue,
     * 把 conclusion **原样**存进 decision.conclusion,再**原样**写进发给模型的 notice
     * (宿主 board.js 的 noticeText:『- 已定:「<问句>」→ <conclusion>(任务:<标题>)』)。
     * 所以「交给模型」这层意思必须落在 conclusion 文本里 —— 那样模型读到的是
     * 「由模型决定:用户选择让模型定这一项,由模型自行拍板」,不会误当成一个被选中的普通选项。
     * 好处是不用动宿主(宿主在预设里挂载,改动要重启 DSH),页面侧独立生效。
     */
    var MODEL_DECIDES_VALUE = '__model_decides__'
    var MODEL_DECIDES_LABEL = '由模型决定'
    /** 作答时写进 conclusion 的原句(宿主原样存、原样发给模型,勿改措辞以免模型看不懂)。 */
    var MODEL_DECIDES_CONCLUSION = MODEL_DECIDES_LABEL + ':用户选择让模型定这一项,由模型自行拍板'

    /**
     * 一条已定结论是不是「由模型决定」这条固定选项答出来的。
     * @param {unknown} text 决策项的 conclusion。
     * @returns {boolean} true = 这一项是用户交给模型定的(结论以「由模型决定」开头)。
     */
    function isModelDecidesConclusion(text) {
      return typeof text === 'string' && text.indexOf(MODEL_DECIDES_LABEL) === 0
    }

    /**
     * 数据里的选项是否已经自带一个「由模型决定」(避免固定项与卡片的同名选项重复显示)。
     *
     * 三种写法都算重复:label 就是「由模型决定」、value 是那个中文标签、value 是我们发的哨兵值。
     * 命中时**不追加**固定项 —— 卡片作者自己填的那条照原样渲染(它本来就是数据,不能被藏掉)。
     *
     * @param {Array<object>|unknown} options 待决策项的 options。
     * @returns {boolean} true = 已有同名项,不再追加。
     */
    function hasModelDecidesOption(options) {
      var list = Array.isArray(options) ? options : []
      for (var index = 0; index < list.length; index += 1) {
        var option = list[index]
        if (option === null || option === undefined) continue
        var label = typeof option.label === 'string' ? option.label : ''
        var value = typeof option.value === 'string' ? option.value : ''
        if (label === MODEL_DECIDES_LABEL || value === MODEL_DECIDES_LABEL || value === MODEL_DECIDES_VALUE) return true
      }
      return false
    }

    /**
     * 两列布局(第十一轮):**左 = 进行中**(权重 3),**右 = 已完成 · 已归档**(权重 2);
     * 窄屏(<900px)退化为单列。
     *
     * 挂起(含"作废 / 不可行"理由)算**归档**:任务不往下做了,和已完成一起放右栏;
     * 左栏只留还在做的。卡片本身的能力(展开/收起、挂起原因、人侧挂起)不随分栏变化。
     */
    var NARROW_BREAKPOINT = 900
    var COLUMNS = [
      // 2026-11-21:主面板 = doing + 理由仍有效的挂起(待处理);历史 = done + 理由已失效的挂起。
      // 理由已失效 = kind:'decision' 指向的决策项已答/已作废/不存在(与宿主 voidedSuspendReason 同口径);
      // kind:'infeasible' 永远算有效(宿主明确说它没有"会被解决"的语义)。
      { key: 'active', label: '进行中 · 待处理挂起', statuses: ['doing', 'suspended'], weight: 3 },
      { key: 'archived', label: '已完成 · 已归档', statuses: ['done'], weight: 2 },
    ]

    /**
     * 2026-11-21:主面板 / 历史分页。主面板 = doing + 理由仍有效的 suspended(待处理);
     * 历史 = done + 理由已失效的 suspended(decision 已答/已作废)。两页只是前端分组
     * (两列都留在 DOM 里,用 display 切换),切换不重新拉投影、不改存储。
     */
    var PANEL_TABS = [
      { key: 'active', column: 'active', label: COLUMNS[0].label },
      { key: 'history', column: 'archived', label: COLUMNS[1].label },
    ]

    /**
     * 一条挂起任务的**理由是否已失效**(与宿主 board.js 的 voidedSuspendReason 同口径):
     * 只有 kind:'decision' 且指向的决策项已不是 open(已答 / 模型作废 / 旧数据里不存在)才算;
     * kind:'infeasible' 没有"会被解决"的语义,永远算有效。
     * @param {object} task 任务视图。
     * @returns {boolean} true = 理由已失效,应归入历史。
     */
    function isVoidedSuspendTask(task) {
      if (task === null || task === undefined || task.status !== 'suspended') return false
      return voidedSuspendReasonOf(task, task).voided
    }

    /**
     * 任意一条(任务或子任务)的挂起理由是否已失效 —— 与宿主 board.js 的 voidedSuspendReason 同口径。
     * 任务级由 {@link isVoidedSuspendTask} 包一层;归档确认计数要看**子任务级**,所以单独抽出来。
     * @param {object} task 所属任务视图(取它的 decisions 判)。
     * @param {object} entry 任务或子任务(要有 status 与可选的 suspend)。
     * @returns {{voided: boolean, decisionId: string}} 是否失效 + 指向的决策项 id(没有时为空串)。
     */
    function voidedSuspendReasonOf(task, entry) {
      var suspend = entry !== null && entry !== undefined ? entry.suspend : undefined
      if (suspend === null || suspend === undefined || typeof suspend !== 'object' || suspend.kind !== 'decision') {
        return { voided: false, decisionId: '' }
      }
      var decisionId = typeof suspend.decisionId === 'string' ? suspend.decisionId : ''
      var decision = task !== null && task !== undefined ? findDecisionOf(task, decisionId) : undefined
      return { voided: decision === undefined || decision.status !== 'open', decisionId: decisionId }
    }

    /**
     * 一条任务属于哪个分页列:历史 = done 或理由已失效的挂起;主面板 = doing / 理由仍有效的挂起。
     * @param {object} task 任务视图。
     * @returns {'active'|'archived'|''} 列 key(未知状态返回空串,不渲染成任何分页)。
     */
    function columnKeyOfTask(task) {
      var status = task !== null && task !== undefined ? task.status : ''
      if (status === 'done') return 'archived'
      if (status === 'suspended') return isVoidedSuspendTask(task) ? 'archived' : 'active'
      if (status === 'doing') return 'active'
      return ''
    }

    /**
     * 是否属于历史分页的「已完成 / 已归档」卡片(默认折叠)。
     * 2026-11-21:done + 理由已失效的挂起;理由仍有效的挂起留在主面板,默认展开。
     * @param {object} task 任务视图。
     * @returns {boolean} true = 历史卡片。
     */
    function isArchivedTask(task) {
      return columnKeyOfTask(task) === 'archived'
    }

    /** 收起状态在 localStorage 里的键前缀(按会话分开,值是任务 id 的 JSON 数组)。 */
    var COLLAPSED_KEY_PREFIX = 'dsh.taskboard.collapsed:'

    /** 挂起条目拿不到理由时的兜底文案(第六轮;宿主正常会给 kind + reason/decisionId)。 */
    var SUSPEND_FALLBACK = '（未填原因）'

    /**
     * 第七轮:派生「谁在等谁」(与宿主 board.js 的 waiterOfTask / waiterOfSubtask 同一口径)。
     * user = 有未答项(等人答);model = 没有未答项且仍 doing(等模型做);'' = 不是 doing。
     */
    var WAITER_LABELS = { user: '等你', model: '等模型' }

    /** 页头三档筛选(默认全部);选择按会话记在浏览器本地。 */
    var FILTERS = [
      { key: 'all', label: '全部' },
      { key: 'user', label: '等我' },
      { key: 'model', label: '等模型' },
    ]
    var DEFAULT_FILTER = 'all'
    var FILTER_KEY_PREFIX = 'dsh.taskboard.filter:'

    /** 人侧挂起的理由最少几个字符(与宿主 board.js 的 SHELVE_REASON_MIN_CHARS 必须一致)。 */
    var SHELVE_MIN_CHARS = 4

    /**
     * 「新建任务」草稿在浏览器本地的键前缀(按会话隔离;第十轮)。
     * 只存文本字段(任务 / 子任务),图片是 File 对象、无法安全序列化,重开需重新粘贴。
     */
    var DRAFT_KEY_PREFIX = 'dsh.taskboard.draft:'

    /**
     * 字号一律读 DSH 主题层写在 body 上的内联 CSS 变量(第十轮:对齐 DSH 设置里的字号)。
     *
     * 依据(@deepseek-ai/dsh-client-ui-theme 的 theme-settings.ts + dsh-client-ui-layout 的 theme-presenter.ts):
     *   · --dsh-content-font-size  正文 px(设置项 ui-theme.fontSize,默认 14,范围 10–22);
     *   · --dsh-content-font-size-secondary  次级正文(设置值 −1/ −2,默认 13);
     *   · --dsh-content-font-delta  正文相对 14px 的增量,行高用 calc(基准 + delta) 跟着长;
     *   · --dsh-font-family-text / --dsh-font-family-code  用户自定义字体列表。
     * 取不到变量时退回原设计值(14/13/11),所以脱离 DSH 壳单独打开也不会变形。
     */
    var FONT_SIZE = 'var(--dsh-content-font-size, 14px)'
    var FONT_SIZE_SECONDARY = 'var(--dsh-content-font-size-secondary, 13px)'
    var FONT_SIZE_SMALL = 'calc(var(--dsh-content-font-size-secondary, 13px) - 2px)'
    var FONT_DELTA = 'var(--dsh-content-font-delta, 0px)'

    /**
     * 行高跟着 DSH 字号增量走(与官方包写法一致:calc(24px + var(--dsh-content-font-delta, 0px)))。
     * @param {number} basePx 默认字号下的基准行高(px)。
     * @returns {string} CSS line-height。
     */
    function lineHeightOf(basePx) {
      return 'calc(' + String(basePx) + 'px + ' + FONT_DELTA + ')'
    }

    /**
     * 让一个多行 textarea 按内容自动增高(先重置为 auto 再读 scrollHeight,内容变少时也能缩回去)。
     * **不设任何高度上限**:写的就是内容的全高,不封顶、不截断(能不能一眼看全由外层滚动容器决定;
     * 第二十二轮起卡片内部按剩余高度滚,输入框本身永远保持全高 —— 前提是 CSS 里 flexShrink:0,
     * 否则字段区的 flex 列会把它重新压回去)。
     * 环境没有 DOM / 节点不支持 style 时静默返回。
     * @param {object|null|undefined} node textarea 节点。
     * @returns {void}
     */
    function autoGrowTextarea(node) {
      if (node === null || node === undefined || node.style === undefined || node.style === null) return
      node.style.height = 'auto'
      var scrollHeight = Number(node.scrollHeight)
      if (!isFinite(scrollHeight) || scrollHeight <= 0) return
      // +2 补左右 1px 边框:scrollHeight 含 padding 不含 border,而 height 按 border-box 计
      node.style.height = String(Math.ceil(scrollHeight) + 2) + 'px'
    }

    // ── 样式(内联;主题令牌取不到时用兜底色) ─────────────────────────────
    var TOKENS = {
      border: 'var(--dsw-alias-border-secondary, rgba(127,127,127,0.28))',
      label: 'var(--dsw-alias-label-secondary, #7a7a7a)',
      labelPrimary: 'var(--dsw-alias-label-primary, #1f1f1f)',
      warn: 'var(--dsw-alias-state-warn-primary, #c07a00)',
      ok: 'var(--dsw-alias-state-success-primary, #2f8f4e)',
      surface: 'var(--dsw-alias-bg-secondary, rgba(127,127,127,0.06))',
      surfaceStrong: 'var(--dsw-alias-bg-tertiary, rgba(127,127,127,0.12))',
    }
    var S = {
      // 整页**不滚动**(第十轮):根是定高 flex 列,头部/筛选/表单固定,只有下面的 scroll 区内部滚。
      // 这样任务再多页面也不会整体往下拉,头部与「新建任务」永远在手边;移动端同样只滚内容区。
      root: {
        width: '100%',
        height: '100%',
        minHeight: 0,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        // 左侧内边距读变量:侧栏收起时由 syncRailInset() 把它抬到索引条右边界之外(见 PAD_LEFT_VAR)
        // 底部给浮层输入框让位:页面根带 data-conversation-composer-overlay 后,输入框会 absolute 浮在
        // scrollBody 底部(与上游 trajectory/stats 同一套 CSS);ConversationRoot 把它的实时高度写在
        // --dsh-composer-height 上,这里原样预留,内容区就不会被输入框压住。
        padding: '16px 20px calc(var(--dsh-composer-height, 152px) + 8px) var(' + PAD_LEFT_VAR + ', 20px)',
        color: TOKENS.labelPrimary,
        fontFamily: 'var(--dsh-font-family-text, inherit)',
        fontSize: FONT_SIZE,
        lineHeight: lineHeightOf(20),
      },
      // 内容区滚动容器:flex 剩余高度 + minHeight:0(否则 flex 子项撑破根、页面又整体滚起来)。
      // 第十四轮起它同时是两栏面板的"定高框":display:flex + 列方向,让 columns 吃到确定高度,
      // 各列列表才能在自己的高度里滚;窄屏时列是 flex:0 0 auto,仍由这里整体滚。
      scroll: {
        flex: '1 1 auto',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflowY: 'auto',
        overflowX: 'hidden',
        overscrollBehavior: 'contain',
        WebkitOverflowScrolling: 'touch',
        paddingBottom: '16px',
      },
      header: { display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', rowGap: '6px', columnGap: '10px', flex: 'none', marginBottom: '12px' },
      heading: { fontSize: 'calc(' + FONT_SIZE + ' + 1px)', fontWeight: 600, margin: 0 },
      counts: { color: TOKENS.label, fontSize: FONT_SIZE_SECONDARY },
      grow: { flex: 1 },
      button: {
        font: 'inherit',
        fontSize: FONT_SIZE_SECONDARY,
        lineHeight: lineHeightOf(22),
        padding: '0 10px',
        borderRadius: '6px',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.labelPrimary,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      },
      primary: {
        font: 'inherit',
        fontSize: FONT_SIZE_SECONDARY,
        lineHeight: lineHeightOf(22),
        padding: '0 10px',
        borderRadius: '6px',
        border: '1px solid ' + TOKENS.border,
        background: TOKENS.surfaceStrong,
        color: TOKENS.labelPrimary,
        cursor: 'pointer',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      },
      // 第二十二轮:页头 / 分页 / 筛选之后剩下来的那块高度框(表单 + 任务列表都住在里面)。
      // 为什么非要这层壳:表单的 maxHeight 必须以上方固定区**之后剩下的空间**为基准;直接当 root 的子项时,
      // 百分比会算成整个内容区(连页头那 118px 一起算给卡片),卡片底边就又压到底部浮层输入框上。
      // 这层 flex:1 1 auto + minHeight:0 正好吃掉剩余高度;overflow:visible 让展开表单时超高的任务列表
      // 照旧由 root 整体滚(与改前一致:root 才是滚动容器,见 rootStyle 里的 'hidden auto')。
      content: {
        flex: '1 1 auto',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'visible',
      },
      // 新建表单固定在上方(不随内容区滚走),按内容自动增高,上限 = 上面那层「剩余高度框」的 100%:
      // 卡片永远装得进视口(底部给浮层输入框留的 padding 也算在内),不再出现「按钮被推到屏幕外」。
      // 字段区(formBody)在卡片内部滚,操作行(formActions)常驻卡片底边,任何输入长度下都点得到。
      form: {
        border: '1px solid ' + TOKENS.border,
        borderRadius: '10px',
        marginBottom: '14px',
        background: TOKENS.surface,
        display: 'flex',
        flexDirection: 'column',
        flex: '0 0 auto',
        // 第二十二轮:去掉第十四轮加的 minHeight:132px 下限 —— flex:0 0 auto 已经保证表单不参与收缩,
        // 当年「被 8000px 的长列表按比例压成 19px 一条缝」不会再发生;留着下限反而在超矮窗口
        // (可用高度 < 132px)里让卡片比「剩余高度框」还高,又踩回"按钮掉出视口"。
        minHeight: 0,
        maxHeight: '100%',
        overflow: 'hidden',
      },
      formBody: {
        // 正常按内容长(flex-basis auto);只有表单撞到 maxHeight 时才收缩并回退成内部滚动。
        // 第二十二轮:这是卡片里**唯一**的滚动容器 —— 任务输入框按全高排(不参与收缩),文字再多也是这里滚,
        // 操作行在外面常驻。所以「输入框拉满 + 文字看得全 + 按钮点得到」三件事同时成立。
        // 第十七轮补充:overscroll 用 auto —— 表单展开时整页是滚动容器,滚到字段区边界要能把滚轮传上去。
        flex: '1 1 auto',
        minHeight: 0,
        overflowY: 'auto',
        overscrollBehavior: 'auto',
        WebkitOverflowScrolling: 'touch',
        padding: '10px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
      },
      formActions: {
        flex: 'none',
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '8px',
        padding: '8px 12px',
        borderTop: '1px solid ' + TOKENS.border,
      },
      draftHint: { color: TOKENS.label, fontSize: FONT_SIZE_SMALL, lineHeight: lineHeightOf(18), flex: '1 1 220px' },
      fieldLabel: { fontSize: FONT_SIZE_SECONDARY, color: TOKENS.label },
      // 任务输入框上方的「可粘贴图片」提示(用户要求显示在输入框上方)
      fieldHint: { fontSize: FONT_SIZE_SMALL, color: TOKENS.label, lineHeight: lineHeightOf(18) },
      // 贴图提示文字(第十七轮起没有独立贴图区,只用于任务框下方的缩略图行)
      pasteHint: { color: TOKENS.label, fontSize: FONT_SIZE_SECONDARY, lineHeight: '18px' },
      thumbList: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', margin: 0, padding: 0, listStyle: 'none' },
      thumbBox: { position: 'relative', width: '64px', height: '64px', borderRadius: '6px', overflow: 'hidden', border: '1px solid ' + TOKENS.border, background: TOKENS.surfaceStrong },
      thumbOpen: {
        display: 'block',
        width: '100%',
        height: '100%',
        padding: 0,
        border: 0,
        background: 'transparent',
        cursor: 'zoom-in',
        lineHeight: 0,
      },
      thumb: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
      thumbRemove: {
        position: 'absolute',
        top: '2px',
        right: '2px',
        width: '18px',
        height: '18px',
        lineHeight: '16px',
        padding: 0,
        borderRadius: '9px',
        border: '1px solid rgba(0,0,0,0.35)',
        background: 'rgba(0,0,0,0.55)',
        color: '#fff',
        fontSize: FONT_SIZE_SECONDARY,
        cursor: 'pointer',
      },
      // 卡片上的图片条:小缩略图,点开原图(2026-12-08 起走站内灯箱,不再跳新标签页)
      cardImages: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', padding: '2px 12px 6px' },
      // 可点缩略图的壳:内边距归零(不然 56px 会被撑大),cursor 给手型/放大镜暗示
      cardImageOpen: {
        display: 'block',
        width: '56px',
        height: '56px',
        padding: 0,
        border: '1px solid ' + TOKENS.border,
        borderRadius: '6px',
        overflow: 'hidden',
        background: 'transparent',
        cursor: 'zoom-in',
        lineHeight: 0,
      },
      cardImage: { width: '100%', height: '100%', objectFit: 'cover', display: 'block' },
      input: {
        font: 'inherit',
        fontSize: FONT_SIZE,
        lineHeight: lineHeightOf(22),
        padding: '2px 8px',
        borderRadius: '6px',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.labelPrimary,
        width: '100%',
        boxSizing: 'border-box',
      },
      textarea: {
        font: 'inherit',
        fontSize: FONT_SIZE,
        lineHeight: lineHeightOf(20),
        padding: '4px 8px',
        borderRadius: '6px',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.labelPrimary,
        width: '100%',
        boxSizing: 'border-box',
        minHeight: '52px',
        resize: 'vertical',
      },
      // 任务输入框(原「标题」input):多行 textarea,随内容自动增高(高度由 autoGrowTextarea 写在节点上);
      // 高度**不设上限**(没有 maxHeight、没有 rows 上限),输入多少行就是多少行,不出现内部滚动条。
      // 第二十二轮补的两条,缺一个「长文整段可见」就还是假的:
      //   · flexShrink:0 —— 字段区是 flex 列,默认 flex-shrink:1 会把长高的输入框重新压回卡片高度,
      //     多出来的文字再被 overflow:hidden 裁掉(实测 100 行:内联高 2210px,实际只渲染 577px,
      //     剩下 1600 多像素既看不见也滚不到);
      //   · overflowWrap:anywhere —— 超长单行(长路径、无空格长串)在框内强制换行,不靠横向滚动
      //     (横向滚动条会被 overflow:hidden 藏掉,行尾就再也看不到)。
      titleInput: {
        font: 'inherit',
        fontSize: FONT_SIZE,
        lineHeight: lineHeightOf(22),
        padding: '4px 8px',
        borderRadius: '6px',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.labelPrimary,
        width: '100%',
        boxSizing: 'border-box',
        minHeight: '52px',
        resize: 'none',
        overflow: 'hidden',
        flexShrink: 0,
        overflowWrap: 'anywhere',
      },
      // 粘贴进任务输入框的图片:只在有图时出现的一行缩略图(不是独立字段,没有标签/虚线框)
      taskThumbs: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' },
      // 第十四轮:两栏 = 两个各自滚动的面板。columns 吃满 scroll 的剩余高度(必须 minHeight:0,
      // 否则套在 flex 父项里又被内容撑开);每列表头固定,只有列表滚。
      columns: { display: 'flex', alignItems: 'stretch', gap: '14px', flex: '1 1 auto', minHeight: 0 },
      // 窄屏(<900px)保持"整块内容区滚":列按内容高度排,不再各自滚(否则手机上两层滚动很难用)
      columnsNarrow: { display: 'flex', flexDirection: 'column', alignItems: 'stretch', gap: '14px', flex: '0 0 auto' },
      column: { minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: '8px' },
      columnHead: {
        display: 'flex',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: '8px',
        margin: '2px 0 2px',
        flex: 'none',
        fontSize: FONT_SIZE_SECONDARY,
        fontWeight: 600,
        color: TOKENS.label,
      },
      columnCount: { fontWeight: 600, color: TOKENS.labelPrimary },
      // 窄屏单列用的普通列表(不自己滚,随内容区整体滚)
      list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' },
      // 两栏模式下的列表:列内的唯一滚动容器,底距 16px 保证最后一张卡不贴边、不被输入框压住。
      // 右侧留 6px 给可见滚动条(伪元素样式见 COLUMN_SCROLLBAR_CSS)。
      columnList: {
        listStyle: 'none',
        margin: 0,
        padding: '0 6px 16px 0',
        display: 'flex',
        flexDirection: 'column',
        gap: '8px',
        flex: '1 1 auto',
        minHeight: 0,
        overflowY: 'auto',
        overflowX: 'hidden',
        overscrollBehavior: 'contain',
        scrollbarGutter: 'stable',
        WebkitOverflowScrolling: 'touch',
      },
      task: {
        border: '1px solid ' + TOKENS.border,
        borderRadius: '10px',
        background: TOKENS.surface,
        // 卡片按内容自动拉伸(不被列内 flex 压扁;长标题/详情整段可见)
        flex: '0 0 auto',
        alignSelf: 'stretch',
      },
      // 第十一轮:卡片头改成**两行** —— 首行只有「状态徽标 + 标题」,次行才是状态/口径/按钮。
      // 这样长标题能吃满卡片宽度自己换行,不再和副标题、徽标抢同一条基线,下面的状态行也不会被挤乱。
      row: {
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'stretch',
        gap: '4px',
        padding: '8px 12px',
        cursor: 'pointer',
        userSelect: 'none',
      },
      // 首行:状态徽标 + 标题(标题 flex:1 吃满剩余宽度;整卡点击仍然负责收起/展开)
      cardHead: { display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' },
      // 次行:副标题 / 决策项计数 / 挂起理由 / 等你-等模型 / 挂起 / 收起,自己按需换行
      cardMeta: { display: 'flex', alignItems: 'baseline', gap: '8px', rowGap: '4px', flexWrap: 'wrap' },
      pill: {
        flex: 'none',
        whiteSpace: 'nowrap',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(18),
        padding: '0 7px',
        borderRadius: '9px',
        border: '1px solid ' + TOKENS.border,
        color: TOKENS.label,
      },
      // 第八轮:会话头「任务看板-待决策-N」胶囊 —— 与页面上的 pill 同一套尺寸/边框,只补一点底色和不可点击光标
      // (第十二轮起只在拿不到会话 store 时用这个只读版本;能跳转时用下面的 waitingButton)
      waiting: {
        flex: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(18),
        padding: '0 7px',
        borderRadius: '9px',
        border: '1px solid ' + TOKENS.border,
        background: TOKENS.surface,
        color: TOKENS.label,
        whiteSpace: 'nowrap',
        cursor: 'default',
      },
      // 第十二轮:同一枚胶囊的**可点**版本 —— 原生 button(Enter/Space 浏览器自带)、手型光标、可点区域 ≥32×32
      waitingButton: {
        flex: 'none',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        boxSizing: 'border-box',
        minWidth: '32px',
        minHeight: '32px',
        margin: 0,
        font: 'inherit',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(18),
        padding: '0 8px',
        borderRadius: '9px',
        border: '1px solid ' + TOKENS.border,
        background: TOKENS.surface,
        color: TOKENS.label,
        whiteSpace: 'nowrap',
        cursor: 'pointer',
      },
      // 第十一轮:标题**完整显示** —— 不限行数、不加省略号;长单词/长路径也允许断开,不会把卡片撑宽
      title: {
        fontWeight: 600,
        whiteSpace: 'normal',
        wordBreak: 'break-word',
        overflowWrap: 'anywhere',
        minWidth: 0,
        flex: '1 1 auto',
      },
      // 第十一轮:副标题留在状态行 —— 剩余宽度不足 240px 时自己换到下一行,不再被挤成"完…"这种一个字的宽度
      subtaskSummary: {
        color: TOKENS.label,
        fontSize: FONT_SIZE_SECONDARY,
        flex: '1 1 240px',
        minWidth: 0,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      // 窄屏:摘要独占一行(否则标题被挤成三行;移动端卡片会变得很高)
      subtaskSummaryNarrow: { flex: '1 1 100%', whiteSpace: 'normal', overflow: 'visible', textOverflow: 'clip' },
      badge: {
        flex: 'none',
        whiteSpace: 'nowrap',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(18),
        padding: '0 6px',
        borderRadius: '9px',
        color: '#fff',
        background: TOKENS.warn,
      },
      empty: { color: TOKENS.label, padding: '24px 0' },
      columnEmpty: { color: TOKENS.label, fontSize: FONT_SIZE_SECONDARY, padding: '10px 0' },
      detail: { padding: '0 12px 10px', display: 'flex', flexDirection: 'column', gap: '6px' },
      taskActions: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', flex: 'none', marginTop: '2px' },
      sectionLabel: { fontSize: FONT_SIZE_SMALL, color: TOKENS.label, marginTop: '2px' },
      subtasks: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' },
      subtaskBlock: { display: 'flex', flexDirection: 'column', gap: '4px' },
      subtaskRow: { display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap' },
      subtaskLine: { flex: '1 1 240px', wordBreak: 'break-word' },
      // 第五轮:子任务行下面缩进显示它自己的决策项(左缩进 + 竖线,一眼看出归属)
      subtaskDecisions: {
        listStyle: 'none',
        margin: '2px 0 2px 18px',
        padding: '0 0 0 10px',
        borderLeft: '2px solid ' + TOKENS.border,
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      },
      decision: { display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap' },
      decisionText: { flex: '1 1 260px', wordBreak: 'break-word' },
      conclusion: { color: TOKENS.ok },
      // 第九轮:模型标作废与用户作答分开显示(橙色 + 文案「模型作废」),一眼能看出不是用户答的
      conclusionModel: { color: TOKENS.warn, fontWeight: 600 },
      answerBox: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', flex: '1 1 320px' },
      optionRow: { display: 'flex', flexWrap: 'wrap', gap: '6px', flex: '1 1 100%' },
      option: {
        font: 'inherit',
        fontSize: FONT_SIZE_SECONDARY,
        lineHeight: lineHeightOf(22),
        padding: '0 10px',
        borderRadius: '11px',
        border: '1px solid ' + TOKENS.border,
        background: TOKENS.surfaceStrong,
        color: TOKENS.labelPrimary,
        cursor: 'pointer',
      },
      // 2026-12-13:固定追加的「由模型决定」—— 它**不是**用户给的候选,所以要一眼看出区别:
      // 虚线边框 + 透明底 + 次级文字色。刻意不用 brand-primary(那是墨色,深色底上会撞成看不见),
      // 也不用更淡的禁用色:它要能点、也要看得清,只是不抢普通选项的视觉权重。
      optionModel: {
        font: 'inherit',
        fontSize: FONT_SIZE_SECONDARY,
        lineHeight: lineHeightOf(22),
        padding: '0 10px',
        borderRadius: '11px',
        border: '1px dashed ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.label,
        cursor: 'pointer',
      },
      // 第十三轮:待决策项的背景说明(detail)。整块独占一行(order + flex-basis 100%),
      // 不参与上面那行的 flex 收缩 —— 长背景只把卡片往下撑,不挤压选项按钮与作答输入框。
      decisionDetail: {
        flex: '1 1 100%',
        order: 1,
        marginLeft: '8px',
        paddingLeft: '8px',
        borderLeft: '2px solid ' + TOKENS.border,
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(18),
        color: TOKENS.label,
        overflowWrap: 'anywhere',
      },
      // 折叠:未答 3 行 / 已答 2 行;行数靠 -webkit-line-clamp(Chromium/WebView 都支持)
      decisionDetailClamp: { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 3, overflow: 'hidden' },
      decisionDetailClampSettled: { display: '-webkit-box', WebkitBoxOrient: 'vertical', WebkitLineClamp: 2, overflow: 'hidden' },
      decisionDetailToggle: {
        font: 'inherit',
        fontSize: FONT_SIZE_SMALL,
        color: TOKENS.label,
        background: 'transparent',
        border: 'none',
        padding: 0,
        marginLeft: '6px',
        cursor: 'pointer',
        textDecoration: 'underline',
      },
      // 第十七轮:子任务 / 作废决策项的「展开 / 收起」文字按钮(与背景展开同款,不抢行内空间)
      decisionToggle: {
        font: 'inherit',
        fontSize: FONT_SIZE_SMALL,
        color: TOKENS.label,
        background: 'transparent',
        border: 'none',
        padding: 0,
        marginLeft: '2px',
        cursor: 'pointer',
        textDecoration: 'underline',
        flex: 'none',
      },
      muted: { color: TOKENS.label },
      // 第六轮:挂起条目的理由(徽标放在行上,完整原因放在详情里)
      suspendBadge: {
        flex: 'none',
        whiteSpace: 'nowrap',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(18),
        padding: '0 6px',
        borderRadius: '9px',
        border: '1px solid ' + TOKENS.border,
        color: TOKENS.warn,
        maxWidth: '260px',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      // 第十八轮:标题来源角标(pending / fallback)与卡片里的「原文」块。
      // 为什么用虚线边框而不是实心:它是"临时状态",标题回来后就不在了,不该抢过状态徽标的视觉权重。
      titlePending: {
        flex: 'none',
        whiteSpace: 'nowrap',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(18),
        padding: '0 6px',
        borderRadius: '9px',
        border: '1px dashed ' + TOKENS.border,
        color: TOKENS.label,
      },
      titleFallback: {
        flex: 'none',
        whiteSpace: 'nowrap',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(18),
        padding: '0 6px',
        borderRadius: '9px',
        border: '1px dashed ' + TOKENS.warn,
        color: TOKENS.warn,
      },
      // 用户写的全文:与卡片正文同样的字号,靠左侧竖线标出"这是一整段原文"
      taskDetail: {
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        borderLeft: '2px solid ' + TOKENS.border,
        paddingLeft: '8px',
        marginLeft: '8px',
        color: TOKENS.labelPrimary,
      },
      suspendLine: {
        fontSize: FONT_SIZE_SECONDARY,
        color: TOKENS.warn,
        borderLeft: '2px solid ' + TOKENS.border,
        paddingLeft: '8px',
        marginLeft: '8px',
        wordBreak: 'break-word',
      },
      // 第七轮①:「等你 / 等模型」徽标(只标记,不改数据;等你优先显示)
      waiterBadge: {
        flex: 'none',
        whiteSpace: 'nowrap',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(18),
        padding: '0 6px',
        borderRadius: '9px',
        border: '1px solid ' + TOKENS.border,
        maxWidth: '180px',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      waiterBadgeUser: { color: TOKENS.warn, borderColor: TOKENS.warn },
      waiterBadgeModel: { color: TOKENS.label },
      // 第七轮⑤:页头三档筛选片
      filters: { display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '12px', flexWrap: 'wrap', flex: 'none' },
      filterLabel: { fontSize: FONT_SIZE_SECONDARY, color: TOKENS.label },
      filterChip: {
        font: 'inherit',
        fontSize: FONT_SIZE_SECONDARY,
        lineHeight: lineHeightOf(22),
        padding: '0 10px',
        borderRadius: '11px',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.label,
        cursor: 'pointer',
      },
      filterChipActive: {
        font: 'inherit',
        fontSize: FONT_SIZE_SECONDARY,
        lineHeight: lineHeightOf(22),
        padding: '0 10px',
        borderRadius: '11px',
        border: '1px solid ' + TOKENS.border,
        background: TOKENS.surfaceStrong,
        color: TOKENS.labelPrimary,
        cursor: 'pointer',
        fontWeight: 600,
      },
      filterCount: { color: TOKENS.label, fontSize: FONT_SIZE_SMALL, marginLeft: '4px' },
      // 2026-11-21:分页标签(进行中 / 已完成 · 已归档);两页都留在 DOM 里,切换只改 display。
      panelTabs: {
        display: 'flex',
        alignItems: 'stretch',
        gap: '2px',
        flexWrap: 'wrap',
        marginBottom: '10px',
        flex: 'none',
        borderBottom: '1px solid ' + TOKENS.border,
      },
      panelTab: {
        font: 'inherit',
        fontSize: FONT_SIZE,
        lineHeight: lineHeightOf(24),
        padding: '4px 12px',
        border: 'none',
        borderBottom: '2px solid transparent',
        background: 'transparent',
        color: TOKENS.label,
        cursor: 'pointer',
        marginBottom: '-1px',
      },
      panelTabActive: {
        font: 'inherit',
        fontSize: FONT_SIZE,
        lineHeight: lineHeightOf(24),
        padding: '4px 12px',
        border: 'none',
        borderBottom: '2px solid ' + TOKENS.labelPrimary,
        background: 'transparent',
        color: TOKENS.labelPrimary,
        cursor: 'pointer',
        marginBottom: '-1px',
        fontWeight: 600,
      },
      panelTabCount: { color: TOKENS.label, fontSize: FONT_SIZE_SMALL, marginLeft: '6px' },
      // 第七轮③:子任务产物清单(路径等宽 + 可点即复制;不做行级 diff)
      artifacts: { display: 'flex', flexDirection: 'column', gap: '2px', margin: '0 0 2px 18px' },
      artifactsLabel: { fontSize: FONT_SIZE_SMALL, color: TOKENS.label },
      artifactList: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '2px' },
      artifactItem: { display: 'flex', alignItems: 'baseline', gap: '6px', flexWrap: 'wrap' },
      artifactPath: {
        fontFamily: 'var(--dsh-font-family-code, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace)',
        fontSize: FONT_SIZE_SECONDARY,
        wordBreak: 'break-all',
        cursor: 'pointer',
        textDecoration: 'underline dotted',
      },
      artifactNote: { fontSize: FONT_SIZE_SMALL, color: TOKENS.label },
      artifactCopy: {
        font: 'inherit',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(18),
        padding: '0 6px',
        borderRadius: '9px',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.label,
        cursor: 'pointer',
      },
      // 第七轮④:人侧挂起的输入层(理由必填)
      shelveBox: {
        border: '1px solid ' + TOKENS.border,
        borderRadius: '8px',
        padding: '8px 10px',
        margin: '4px 0 2px 18px',
        background: TOKENS.surface,
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      },
      shelveTitle: { fontSize: FONT_SIZE_SECONDARY, color: TOKENS.label },
      shelveActions: { display: 'flex', gap: '8px', alignItems: 'center' },
      shelveError: { color: TOKENS.warn, fontSize: FONT_SIZE_SECONDARY, whiteSpace: 'pre-wrap' },
      appendBar: {
        borderTop: '1px dashed ' + TOKENS.border,
        padding: '8px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
      },
      appendTargets: { display: 'flex', flexWrap: 'wrap', gap: '6px' },
      chip: {
        font: 'inherit',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(20),
        padding: '0 8px',
        borderRadius: '10px',
        border: '1px dashed ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.label,
        cursor: 'pointer',
        maxWidth: '220px',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      chipActive: {
        font: 'inherit',
        fontSize: FONT_SIZE_SMALL,
        lineHeight: lineHeightOf(20),
        padding: '0 8px',
        borderRadius: '10px',
        border: '1px solid ' + TOKENS.border,
        background: TOKENS.surfaceStrong,
        color: TOKENS.labelPrimary,
        cursor: 'pointer',
        maxWidth: '220px',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
      },
      appendEntry: { display: 'flex', alignItems: 'flex-end', gap: '6px' },
      // 追加输入框:与「任务」框同一套自动增高(textarea,无内部滚动条);Enter 换行,Shift+Enter 提交
      appendTextarea: {
        font: 'inherit',
        fontSize: FONT_SIZE,
        lineHeight: lineHeightOf(22),
        padding: '2px 8px',
        borderRadius: '6px',
        border: '1px solid ' + TOKENS.border,
        background: 'transparent',
        color: TOKENS.labelPrimary,
        width: '100%',
        boxSizing: 'border-box',
        minHeight: '0',
        resize: 'none',
        overflow: 'hidden',
      },
      // 图片灯箱:全屏遮罩 + 居中大图;图片按视口宽度/高度收缩,移动端至少能看全宽
      lightboxMask: {
        position: 'fixed',
        inset: 0,
        zIndex: 2147483000,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '24px',
        boxSizing: 'border-box',
        // 2026-12-08:遮罩底色/模糊用对话里那套主题令牌(拿不到令牌时退回原来的半透明黑)
        background: 'var(--dsw-alias-bg-mask-1, rgba(0,0,0,0.82))',
        backdropFilter: 'var(--dsw-mask-blur, none)',
        cursor: 'zoom-out',
        touchAction: 'pinch-zoom',
      },
      lightboxFigure: {
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '10px',
        maxWidth: '100%',
        maxHeight: '100%',
        margin: 0,
      },
      lightboxImage: {
        display: 'block',
        maxWidth: '92vw',
        maxHeight: '82vh',
        width: 'auto',
        height: 'auto',
        objectFit: 'contain',
        borderRadius: '6px',
        background: '#000',
        boxShadow: '0 12px 48px rgba(0,0,0,0.5)',
        touchAction: 'pinch-zoom',
        cursor: 'default',
      },
      lightboxCaption: {
        maxWidth: '86vw',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        color: 'rgba(255,255,255,0.88)',
        fontSize: FONT_SIZE_SECONDARY,
      },
      lightboxClose: {
        position: 'fixed',
        top: '12px',
        right: '12px',
        width: '38px',
        height: '38px',
        padding: 0,
        borderRadius: '19px',
        border: '1px solid rgba(255,255,255,0.35)',
        background: 'rgba(0,0,0,0.45)',
        color: '#fff',
        cursor: 'pointer',
        fontSize: 'calc(' + FONT_SIZE + ' + 6px)',
        lineHeight: '36px',
        zIndex: 2,
      },
      lightboxNav: {
        position: 'fixed',
        top: '50%',
        transform: 'translateY(-50%)',
        width: '40px',
        height: '40px',
        padding: 0,
        borderRadius: '20px',
        border: '1px solid rgba(255,255,255,0.35)',
        background: 'rgba(0,0,0,0.45)',
        color: '#fff',
        cursor: 'pointer',
        fontSize: 'calc(' + FONT_SIZE + ' + 8px)',
        lineHeight: '38px',
        zIndex: 2,
      },
      flash: { color: TOKENS.ok, fontSize: FONT_SIZE_SECONDARY, marginTop: '8px' },
      error: { color: TOKENS.warn, marginTop: '8px', whiteSpace: 'pre-wrap' },
      notice: {
        color: TOKENS.label,
        border: '1px dashed ' + TOKENS.border,
        borderRadius: '10px',
        padding: '14px 16px',
        marginTop: '4px',
      },
    }

    /**
     * 合并两份内联样式(后者覆盖前者;不就地改任何一份)。
     * @param {object} base 基础样式。
     * @param {object} extra 覆盖项。
     * @returns {object} 新样式对象。
     */
    function mergeStyle(base, extra) {
      var out = {}
      var key
      for (key in base) {
        if (Object.prototype.hasOwnProperty.call(base, key)) out[key] = base[key]
      }
      for (key in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, key)) out[key] = extra[key]
      }
      return out
    }

    // ── 收起状态持久化(浏览器本地,按任务 id) ──────────────────────────
    /**
     * 取 localStorage(浏览器里取不到就返回 undefined,页面照常渲染、只是不记忆)。
     * @returns {Storage|undefined} 存储对象。
     */
    function storageOf() {
      try {
        if (typeof window !== 'undefined' && window !== null && window.localStorage) return window.localStorage
      } catch (error) {
        return undefined
      }
      return undefined
    }

    /**
     * 读某会话被用户收起的任务 id。
     * @param {string} sessionId 会话 id。
     * @returns {Object<string, boolean>} id → true 的映射(读不到/坏数据 = 空对象 = 全部展开)。
     */
    function readCollapsed(sessionId) {
      var store = storageOf()
      if (store === undefined) return {}
      var key = COLLAPSED_KEY_PREFIX + (typeof sessionId === 'string' ? sessionId : '')
      var out = {}
      try {
        var raw = store.getItem(key)
        if (typeof raw !== 'string' || raw.length === 0) return out
        var parsed = JSON.parse(raw)
        if (!Array.isArray(parsed)) return out
        for (var index = 0; index < parsed.length; index += 1) {
          if (typeof parsed[index] === 'string' && parsed[index].length > 0) out[parsed[index]] = true
        }
      } catch (error) {
        return {}
      }
      return out
    }

    /**
     * 写某会话被收起的任务 id(空集也写,表示"全部展开")。
     * @param {string} sessionId 会话 id。
     * @param {Object<string, boolean>} collapsed id → true 的映射。
     * @returns {void}
     */
    function writeCollapsed(sessionId, collapsed) {
      var store = storageOf()
      if (store === undefined) return
      var key = COLLAPSED_KEY_PREFIX + (typeof sessionId === 'string' ? sessionId : '')
      var ids = []
      if (collapsed !== null && collapsed !== undefined) {
        for (var id in collapsed) {
          if (Object.prototype.hasOwnProperty.call(collapsed, id) && collapsed[id] === true) ids.push(id)
        }
      }
      try {
        store.setItem(key, JSON.stringify(ids))
      } catch (error) {
        // 隐私模式 / 配额满:静默失败,页面照常可用
      }
    }

    /**
     * 从 state 里取出"本会话"的收起映射:state 里记的是别的会话时,重新从本地存储读本会话那一份。
     * @param {string} sessionId 当前会话 id。
     * @param {{sessionId: string, map: object}|undefined} stored state 里的值。
     * @returns {Object<string, boolean>} 本会话的收起映射。
     */
    function collapsedMapFor(sessionId, stored) {
      if (stored !== null && stored !== undefined && stored.sessionId === sessionId
        && stored.map !== null && stored.map !== undefined) {
        return stored.map
      }
      return readCollapsed(sessionId)
    }

    /**
     * 翻转一条任务的展开状态(纯函数,返回新映射)。
     * @param {Object<string, boolean>} collapsed 当前映射。
     * @param {string} taskId 任务 id。
     * @returns {Object<string, boolean>} 新映射。
     */
    function toggleCollapsed(collapsed, taskId) {
      var next = {}
      if (collapsed !== null && collapsed !== undefined) {
        for (var id in collapsed) {
          if (Object.prototype.hasOwnProperty.call(collapsed, id) && collapsed[id] === true) next[id] = true
        }
      }
      if (typeof taskId === 'string' && taskId.length > 0) {
        if (next[taskId] === true) delete next[taskId]
        else next[taskId] = true
      }
      return next
    }

    // ── 第七轮:三档筛选(全部 / 等我 / 等模型)与 waiter 派生 ──────────────
    /**
     * 把一个筛选值折成三档之一(坏值/空值一律当「全部」)。
     * @param {unknown} value 任意值。
     * @returns {string} 'all' / 'user' / 'model'。
     */
    function normalizeFilter(value) {
      var key = typeof value === 'string' ? value : ''
      for (var index = 0; index < FILTERS.length; index += 1) {
        if (FILTERS[index].key === key) return key
      }
      return DEFAULT_FILTER
    }

    /**
     * 读某会话记住的筛选档(读不到 / 坏值 = 全部)。
     * @param {string} sessionId 会话 id。
     * @returns {string} 'all' / 'user' / 'model'。
     */
    function readFilter(sessionId) {
      var store = storageOf()
      if (store === undefined) return DEFAULT_FILTER
      try {
        return normalizeFilter(store.getItem(FILTER_KEY_PREFIX + (typeof sessionId === 'string' ? sessionId : '')))
      } catch (error) {
        return DEFAULT_FILTER
      }
    }

    /**
     * 记下某会话选的筛选档(隐私模式 / 配额满时静默失败,页面照常可用)。
     * @param {string} sessionId 会话 id。
     * @param {string} key 三档之一。
     * @returns {void}
     */
    function writeFilter(sessionId, key) {
      var store = storageOf()
      if (store === undefined) return
      try {
        store.setItem(FILTER_KEY_PREFIX + (typeof sessionId === 'string' ? sessionId : ''), normalizeFilter(key))
      } catch (error) {
        // 静默失败:筛选只是视图偏好
      }
    }

    // ── 第十轮:新建任务草稿(浏览器本地,按会话隔离) ─────────────────────
    /** 某会话的草稿键(会话 id 直接拼进去,不同会话互不串)。 */
    function draftKeyOf(sessionId) {
      return DRAFT_KEY_PREFIX + (typeof sessionId === 'string' ? sessionId : '')
    }

    /** 空草稿(只含会持久化的两个文本字段;待决策项字段第十七轮已从表单移除)。 */
    function emptyDraft() {
      return { title: '', subtasks: '' }
    }

    /**
     * 把存储里读出来的值折成规范草稿(坏数据一律当空,不抛错)。
     * 旧草稿里的 decisions 字段直接忽略:表单已经没有这个字段,不能被不可见的内容带进新任务。
     * @param {unknown} raw JSON.parse 的结果。
     * @returns {{title: string, subtasks: string}} 规范草稿。
     */
    function normalizeDraft(raw) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return emptyDraft()
      return {
        title: typeof raw.title === 'string' ? raw.title : '',
        subtasks: typeof raw.subtasks === 'string' ? raw.subtasks : '',
      }
    }

    /**
     * 草稿是否为空(全空白也算空:不因为多敲了几个空格就冒出一个"已恢复草稿")。
     * @param {{title?: string, subtasks?: string}|undefined} draft 草稿。
     * @returns {boolean} true = 没有可恢复内容。
     */
    function draftIsEmpty(draft) {
      if (draft === null || draft === undefined || typeof draft !== 'object') return true
      const fields = ['title', 'subtasks']
      for (let index = 0; index < fields.length; index += 1) {
        const value = draft[fields[index]]
        if (typeof value === 'string' && value.trim().length > 0) return false
      }
      return true
    }

    /**
     * 读某会话的草稿(读不到 / 坏 JSON = 空草稿)。
     * @param {string} sessionId 会话 id。
     * @returns {{title: string, subtasks: string}} 草稿。
     */
    function readDraft(sessionId) {
      const store = storageOf()
      if (store === undefined) return emptyDraft()
      try {
        const raw = store.getItem(draftKeyOf(sessionId))
        if (typeof raw !== 'string' || raw.length === 0) return emptyDraft()
        return normalizeDraft(JSON.parse(raw))
      } catch (error) {
        return emptyDraft()
      }
    }

    /**
     * 写某会话的草稿;三个字段都空白时删掉键(不在存储里留一条空草稿)。
     * @param {string} sessionId 会话 id。
     * @param {{title?: string, subtasks?: string}} draft 当前表单内容。
     * @returns {void}
     */
    function writeDraft(sessionId, draft) {
      const store = storageOf()
      if (store === undefined) return
      const normalized = normalizeDraft(draft)
      try {
        if (draftIsEmpty(normalized)) store.removeItem(draftKeyOf(sessionId))
        else store.setItem(draftKeyOf(sessionId), JSON.stringify(normalized))
      } catch (error) {
        // 隐私模式 / 配额满:静默失败,表单照常可用(只是不记忆)
      }
    }

    /**
     * 清掉某会话的草稿(提交成功 / 用户点「丢弃草稿」)。
     * @param {string} sessionId 会话 id。
     * @returns {void}
     */
    function clearDraft(sessionId) {
      const store = storageOf()
      if (store === undefined) return
      try {
        store.removeItem(draftKeyOf(sessionId))
      } catch (error) {
        // 静默失败:最坏情况是下次还提示恢复
      }
    }

    /**
     * 组件表单状态:首次挂载 / 切会话时从草稿恢复。有草稿就自动打开表单,
     * 让"填一半关掉页面、再回来"直接看到内容。
     * @param {string} sessionId 会话 id。
     * @returns {{sessionId: string, open: boolean, title: string, subtasks: string, restored: boolean}} 表单状态。
     */
    function formFromDraft(sessionId) {
      const draft = readDraft(sessionId)
      // 2026-12-09:只有图片、没有文字的草稿也要把卡片打开(否则切页签回来图还在缓存里却看不见)
      const pending = draftIsEmpty(draft) !== true || readDraftImages(draftImagesKeyOf(sessionId)).length > 0
      return {
        sessionId: sessionId,
        open: pending,
        title: draft.title,
        subtasks: draft.subtasks,
        restored: pending,
      }
    }

    /**
     * 空表单状态(提交成功 / 丢弃草稿后)。
     * @param {string} sessionId 会话 id。
     * @returns {{sessionId: string, open: boolean, title: string, subtasks: string, restored: boolean}} 表单状态。
     */
    function emptyForm(sessionId) {
      return { sessionId: sessionId, open: false, title: '', subtasks: '', restored: false }
    }

    // ── 2026-12-09:草稿里的图片(切页签不丢) ──────────────────────────────
    /**
     * 草稿图片的**内存**缓存:scopeKey → [{key, file, mediaType, size, url, name}]。
     *
     * 为什么存在内存里、而不是 localStorage / 服务端:
     *   · 图片从几十 KB 到 8 MB,base64 塞 localStorage 会撑爆 5 MB 配额(还会让每次输入都序列化几 MB);
     *   · URL.createObjectURL 造出来的地址在**同一个文档**里一直有效,只有主动 revoke 才失效 ——
     *     切页签只是 React 组件卸载,文档没变,所以把条目连同 URL 一起留在这里,回到「任务」页照样显示;
     *   · 整页刷新时模块销毁,图片草稿丢失(文字草稿仍由 localStorage 保留)。要跨刷新就得把字节先传到
     *     宿主的 attachments store,而那条路由有「每会话 10 张 / 分钟」的闸(宿主 plugin.js 的廉价闸),
     *     每贴一张就上传会让"删了重贴"很容易撞限流,所以故意不做。
     * 缓存里的 URL **不主动 revoke**:生命周期跟着缓存走,只有用户移除 / 丢弃草稿 / 提交成功时才撤。
     */
    var draftImageCache = Object.create(null)

    /**
     * 图片草稿的桶键(按会话隔离,不同会话互不串)。
     * @param {string} sessionId 会话 id。
     * @returns {string} 桶键。
     */
    function draftImagesKeyOf(sessionId) {
      return 'taskboard:' + (typeof sessionId === 'string' ? sessionId : '')
    }

    /**
     * 读某桶的图片草稿(返回副本,调用方改数组不会污染缓存)。
     * @param {string} scopeKey 桶键。
     * @returns {Array<object>} 图片条目。
     */
    function readDraftImages(scopeKey) {
      var list = draftImageCache[scopeKey]
      return Array.isArray(list) ? list.slice() : []
    }

    /**
     * 写某桶的图片草稿;空数组时删掉这个桶(不在内存里留空壳)。
     * @param {string} scopeKey 桶键。
     * @param {Array<object>} list 图片条目。
     * @returns {void}
     */
    function writeDraftImages(scopeKey, list) {
      if (!Array.isArray(list) || list.length === 0) {
        delete draftImageCache[scopeKey]
        return
      }
      draftImageCache[scopeKey] = list.slice()
    }

    /**
     * 清空全部图片草稿(只给单测做用例隔离用;页面不调用 —— 真实场景里缓存就该按会话一直留着)。
     * @returns {void}
     */
    function clearDraftImages() {
      draftImageCache = Object.create(null)
    }

    /**
     * 是否要把「新建任务」卡片的开态发布到 body 上给 TODO 插件看。
     * 只看两条:表单开着 + 是协调者会话(非协调者根本没有这个表单,不该点亮 TODO 的按钮)。
     * @param {boolean} isCoordinator 当前会话是否协调者预设。
     * @param {boolean} formOpen 表单是否展开。
     * @returns {boolean} true = 发布(属性='1')。
     */
    function shouldPublishFormOpen(isCoordinator, formOpen) {
      return isCoordinator === true && formOpen === true
    }

    /**
     * 把「新建任务」卡片开态写到 body 属性(唯一的状态通道,TODO 插件只读这一个属性)。
     * 没有 body(单测/无 document)时静默跳过;关闭或卸载时删属性,不留残留。
     * @param {boolean} open 是否打开。
     * @returns {void}
     */
    function publishFormOpen(open) {
      if (typeof document === 'undefined' || document === null) return
      var body = document.body
      if (body === null || body === undefined || typeof body.setAttribute !== 'function') return
      try {
        if (open === true) body.setAttribute(TASK_STATE_ATTR, '1')
        else if (typeof body.removeAttribute === 'function') body.removeAttribute(TASK_STATE_ATTR)
        else body.setAttribute(TASK_STATE_ATTR, '0')
      } catch (error) {
        // DOM 被拆掉 / 属性被锁:不影响页面本身
      }
      // 属性变化不是事件,顺手广播一声让 TODO 侧立刻跟上(它另有轮询兜底)。
      if (typeof window === 'undefined' || window === null) return
      if (typeof window.dispatchEvent !== 'function' || typeof window.CustomEvent !== 'function') return
      try {
        window.dispatchEvent(new window.CustomEvent(TASK_STATE_EVENT, { detail: { open: open === true } }))
      } catch (error) {
        // 广播失败只是慢一个轮询周期
      }
    }

    /**
     * 把一条待办文本**追加**进描述草稿(空草稿直接等于它,非空先空行分隔)。
     * 纯函数:不改入参,谁调谁去 setState + 写草稿。
     * @param {string} current 现有描述。
     * @param {string} incoming 本次送入的文本。
     * @returns {string} 合并后的描述。
     */
    function appendDescribe(current, incoming) {
      var base = typeof current === 'string' ? current : ''
      var addition = typeof incoming === 'string' ? incoming : ''
      if (addition === '') return base
      if (base.trim() === '') return addition
      return base.replace(/\s+$/, '') + TASK_DESCRIBE_SEPARATOR + addition
    }

    /**
     * 一条任务的未答项(与宿主 board.js 的 openDecisionsOf 同一口径)。
     * @param {object} task 任务视图。
     * @returns {Array<object>} status === 'open' 的待决策项。
     */
    function openDecisionsOf(task) {
      var list = task !== null && task !== undefined && Array.isArray(task.decisions) ? task.decisions : []
      var out = []
      for (var index = 0; index < list.length; index += 1) {
        if (list[index] !== null && list[index] !== undefined && list[index].status === 'open') out.push(list[index])
      }
      return out
    }

    /**
     * 子任务列表的分组顺序(第二十一轮,与宿主 board.js 的 SUBTASK_GROUP_ORDER 同一口径):
     * 从上到下「待回答 → 进行中 → 挂起 → 完成」。
     */
    var SUBTASK_GROUP_ORDER = ['waiting', 'doing', 'suspended', 'done']

    /**
     * 一条子任务该落在哪个显示组(第二十一轮;与宿主 board.js 的 subtaskGroupOf 同一口径)。
     *
     * 先看它身上有没有 **open** 的待决策项(有 = 'waiting' 待回答,不管它自己是 doing / suspended / done),
     * 没有才按自己的状态分组。"挂起 + 有未答项"也归待回答:球在用户那边,答完宿主会把它放回进行中。
     *
     * @param {object} task 任务视图(取它的 decisions 判归属)。
     * @param {object} subtask 子任务视图。
     * @returns {string} 'waiting' / 'doing' / 'suspended' / 'done'(非法输入按 doing 兜底)。
     */
    function subtaskGroupOf(task, subtask) {
      if (subtask === null || subtask === undefined) return 'doing'
      var id = String(subtask.id === undefined || subtask.id === null ? '' : subtask.id)
      if (id.length > 0) {
        var open = openDecisionsOf(task)
        for (var index = 0; index < open.length; index += 1) {
          if (String(open[index] && open[index].subtaskId !== undefined ? open[index].subtaskId : '') === id) return 'waiting'
        }
      }
      if (subtask.status === 'suspended') return 'suspended'
      if (subtask.status === 'done') return 'done'
      return 'doing'
    }

    /**
     * 按显示顺序排一份子任务列表(第二十一轮;纯函数,不改入参)。
     *
     * 组内"新的在上"用**数组下标倒序**判定:宿主 task.subtasks 只追加不插入,下标就是创建序;
     * id 里的数字(s-1-9027 的中段是"第一个空位"、末段是时间戳后四位)都不单调,不能当创建序。
     *
     * @param {object} task 任务视图。
     * @returns {Array<object>} 排好序的新数组(输入为空 / 非法时给空数组)。
     */
    function orderSubtasks(task) {
      var list = task !== null && task !== undefined && Array.isArray(task.subtasks) ? task.subtasks : []
      var decorated = []
      for (var index = 0; index < list.length; index += 1) {
        decorated.push({ subtask: list[index], index: index, group: SUBTASK_GROUP_ORDER.indexOf(subtaskGroupOf(task, list[index])) })
      }
      decorated.sort(function (left, right) {
        return (left.group - right.group) || (right.index - left.index)
      })
      var out = []
      for (var position = 0; position < decorated.length; position += 1) out.push(decorated[position].subtask)
      return out
    }

    /**
     * 待决策项分组的显示顺序(第二十三轮,与宿主 board.js 的 DECISION_GROUP_ORDER 同一口径):
     * 从上到下「未定 → 已定」。
     */
    var DECISION_GROUP_ORDER = ['open', 'settled']

    /**
     * 一条待决策项该落在哪个显示组(第二十三轮;与宿主 decisionGroupOf 同一口径)。
     *
     * 只认两档:status === 'settled' → 'settled';其它(含缺字段 / 脏数据)一律按 'open' ——
     * 与 decisionItem 的兜底一致:宁可把怪数据当成"未定"摆在上面,也不要让它藏进已定组。
     * 'user'(用户已答)与 'model'(模型作废)只是已定组内的来源标记,不参与分组。
     *
     * @param {object} decision 待决策项(可为脏数据)。
     * @returns {string} 'open' / 'settled'。
     */
    function decisionGroupOf(decision) {
      if (decision === null || decision === undefined || typeof decision !== 'object') return 'open'
      return decision.status === 'settled' ? 'settled' : 'open'
    }

    /**
     * 按显示顺序排一份待决策项列表(第二十三轮;纯函数,不改入参)。
     *
     * 排序键 = (组顺序, 原下标):**组内保持原序**,下标兜底因此不依赖运行时的排序稳定性;
     * 记录的 decisions 只追加(创建序),这里就是照它排 —— 不按 id、时间或"谁定的"重排。
     * 与 orderSubtasks 的方向差异:子任务组内是"新的在上"(下标倒序),这里是"原序不动"(下标正序),
     * 因为这一串是模型**提问的顺序**,用户正照着它逐条读。
     *
     * @param {Array<object>} list 待决策项(可含脏数据)。
     * @returns {Array<object>} 排好序的新数组(输入为空 / 非法时给空数组)。
     */
    function orderDecisions(list) {
      var items = Array.isArray(list) ? list : []
      var decorated = []
      for (var index = 0; index < items.length; index += 1) {
        decorated.push({ decision: items[index], index: index, group: DECISION_GROUP_ORDER.indexOf(decisionGroupOf(items[index])) })
      }
      decorated.sort(function (left, right) {
        return (left.group - right.group) || (left.index - right.index)
      })
      var out = []
      for (var position = 0; position < decorated.length; position += 1) out.push(decorated[position].decision)
      return out
    }

    /**
     * 一条任务"还有多少东西没完成"(2026-11-30 归档按钮的确认文案用)。
     *
     * 与宿主 board.js 的 completionBlocker 同一口径:未答项 = decisions[].status === 'open';
     * 没完成的子任务 = status !== 'done'。挂起理由已失效的挂起子任务**不算**(宿主按完成算),
     * 所以这里也要排掉,否则确认框会报一个其实拦不住的数。
     *
     * @param {object} task 任务视图。
     * @returns {{open: number, unfinished: number, total: number}} 三档计数(total = open + unfinished)。
     */
    function archiveBlockerOf(task) {
      var open = openDecisionsOf(task).length
      var subtasks = task !== null && task !== undefined && Array.isArray(task.subtasks) ? task.subtasks : []
      var unfinished = 0
      for (var index = 0; index < subtasks.length; index += 1) {
        var item = subtasks[index]
        if (item === null || item === undefined || item.status === 'done') continue
        if (item.status === 'suspended' && voidedSuspendReasonOf(task, item).voided) continue
        unfinished += 1
      }
      return { open: open, unfinished: unfinished, total: open + unfinished }
    }

    /**
     * 一条**任务级** doing 条目的 waiter(有未答项 = 等你,否则 = 等模型)。
     * @param {object} task 任务视图。
     * @returns {string} 'user' / 'model' / ''。
     */
    function waiterOfTaskEntry(task) {
      if (task === null || task === undefined || task.status !== 'doing') return ''
      return openDecisionsOf(task).length > 0 ? 'user' : 'model'
    }

    /**
     * 一条**子任务**的 waiter(只看挂在这条子任务上的未答项)。
     * @param {object} task 所属任务视图。
     * @param {object} subtask 子任务视图。
     * @returns {string} 'user' / 'model' / ''。
     */
    function waiterOfSubtask(task, subtask) {
      if (subtask === null || subtask === undefined || subtask.status !== 'doing') return ''
      var open = openDecisionsOf(task)
      var id = String(subtask.id === undefined ? '' : subtask.id)
      for (var index = 0; index < open.length; index += 1) {
        if (open[index] && String(open[index].subtaskId === undefined ? '' : open[index].subtaskId) === id) return 'user'
      }
      return 'model'
    }

    /**
     * 一条任务卡片落在哪些筛选档里(任务级条目 + 每条 doing 子任务各算一次;
     * 混合的任务会同时落进两档 —— 两张筛选片各自都要能找到它)。
     *
     * 2026-12-09(**口径修正**,用户截图:筛选片写「等我 1」,列表却一条「等我」都点不到):
     * 「等你 / 等模型」是**当前待办**的筛选,只看**未归档**(doing + suspended)。已归档(done)的任务
     * 哪怕还挂着 doing 子任务,也不再进这两档 —— 它属于「已完成 · 已归档」那一栏,不该被筛选片算进数字、
     * 也不该在筛选后被翻出来。
     * 为什么这个判断放在**这里**:filterCounts 与 filterTasks 都只调本函数 ⇒ 计数与列表天然同源,
     * 不会出现"数字算一套、列表算另一套"。(「全部」仍按任务总数,语义不变。)
     * @param {object} task 任务视图。
     * @returns {{user: boolean, model: boolean}} 两档命中情况(已归档任务恒为 false/false)。
     */
    function waiterSetOfTask(task) {
      var set = { user: false, model: false }
      if (task === null || task === undefined || task.status === 'done') return set
      var own = waiterOfTaskEntry(task)
      if (own.length > 0) set[own] = true
      var subtasks = Array.isArray(task.subtasks) ? task.subtasks : []
      for (var index = 0; index < subtasks.length; index += 1) {
        var waiter = waiterOfSubtask(task, subtasks[index])
        if (waiter.length > 0) set[waiter] = true
      }
      return set
    }

    /**
     * 按筛选档过滤任务(纯函数;'all' 原样返回一份新数组)。
     * @param {Array<object>} tasks 任务数组。
     * @param {string} filter 'all' / 'user' / 'model'。
     * @returns {Array<object>} 过滤后的任务。
     */
    function filterTasks(tasks, filter) {
      var list = Array.isArray(tasks) ? tasks : []
      var key = normalizeFilter(filter)
      if (key === 'all') return list.slice()
      var out = []
      for (var index = 0; index < list.length; index += 1) {
        var set = waiterSetOfTask(list[index])
        if (set[key] === true) out.push(list[index])
      }
      return out
    }

    /**
     * 页头三个筛选片各自的计数(= 每档下有几张卡片;全部 = 任务总数)。
     * @param {Array<object>} tasks 任务数组。
     * @returns {{all: number, user: number, model: number}} 计数。
     */
    function filterCounts(tasks) {
      var list = Array.isArray(tasks) ? tasks : []
      var counts = { all: list.length, user: 0, model: 0 }
      for (var index = 0; index < list.length; index += 1) {
        var set = waiterSetOfTask(list[index])
        if (set.user === true) counts.user += 1
        if (set.model === true) counts.model += 1
      }
      return counts
    }

    /**
     * 一条子任务登记的产物(宿主没给 / 不是数组时当空)。
     * @param {object} subtask 子任务视图。
     * @returns {Array<{path: string, note: string}>} 产物清单。
     */
    function artifactListOf(subtask) {
      var raw = subtask !== null && subtask !== undefined && Array.isArray(subtask.artifacts) ? subtask.artifacts : []
      var out = []
      var seen = {}
      for (var index = 0; index < raw.length; index += 1) {
        var entry = raw[index]
        if (entry === null || entry === undefined || typeof entry !== 'object') continue
        var path = typeof entry.path === 'string' ? entry.path.trim() : ''
        if (path.length === 0 || seen[path] === true) continue
        seen[path] = true
        out.push({ path: path, note: typeof entry.note === 'string' ? entry.note.trim() : '' })
      }
      return out
    }

    /**
     * 人侧挂起的本地预检(与服务端同一文案口径;4 个**字符**起,不按字节)。
     * @param {unknown} reason 输入框里的理由。
     * @returns {string} 空串 = 合格;否则是给用户看的错误。
     */
    function shelveReasonProblem(reason) {
      var text = typeof reason === 'string' ? reason.trim() : ''
      if (text.length === 0) return '挂起必须给理由:先写一句为什么挂起(至少 ' + SHELVE_MIN_CHARS + ' 个字)'
      var chars = Array.from(text).length
      if (chars < SHELVE_MIN_CHARS) return '理由太短(' + chars + ' 个字):至少写 ' + SHELVE_MIN_CHARS + ' 个字'
      return ''
    }

    /**
     * 人侧挂起一条任务或子任务(op:'shelve';理由必填,宿主会再校验一次)。
     * @param {string} sessionId 会话 id。
     * @param {{taskId: string, subtaskId?: string, reason: string}} input 目标与理由。
     * @returns {Promise<{ok: boolean, kind?: string, view?: object, delivered?: boolean, error?: string}>} 宿主结果。
     */
    function shelveEntry(sessionId, input) {
      var source = input === null || input === undefined ? {} : input
      var payload = {
        sessionId: sessionId,
        op: 'shelve',
        taskId: typeof source.taskId === 'string' ? source.taskId : '',
        reason: typeof source.reason === 'string' ? source.reason : '',
      }
      if (typeof source.subtaskId === 'string' && source.subtaskId.length > 0) payload.subtaskId = source.subtaskId
      return postWrite(payload)
    }

    /**
     * 复制一段文本到剪贴板;取不到 clipboard API 时返回 false(页面把路径留给用户手选)。
     * @param {string} text 要复制的文本。
     * @returns {Promise<boolean>} 是否复制成功。
     */
    function copyText(text) {
      var value = typeof text === 'string' ? text : ''
      try {
        if (typeof navigator !== 'undefined' && navigator !== null && navigator.clipboard
          && typeof navigator.clipboard.writeText === 'function') {
          return navigator.clipboard.writeText(value).then(
            function () { return true },
            function () { return false },
          )
        }
      } catch (error) {
        return Promise.resolve(false)
      }
      return Promise.resolve(false)
    }

    // ── 布局 ────────────────────────────────────────────────────────────
    /**
     * 视口是否窄到单列(窄屏阈值 900px;取不到 innerWidth 时按宽屏处理)。
     * @returns {boolean} true = 单列。
     */
    function isNarrowViewport() {
      if (typeof window === 'undefined' || window === null) return false
      var width = Number(window.innerWidth)
      if (!Number.isFinite(width) || width <= 0) return false
      return width < NARROW_BREAKPOINT
    }

    /**
     * 一条任务的更新时间(缺省 0,旧数据也不炸)。
     * @param {object} task 任务视图。
     * @returns {number} 毫秒时间戳。
     */
    function updatedAtOf(task) {
      var value = task === null || task === undefined ? 0 : Number(task.updatedAt)
      return Number.isFinite(value) ? value : 0
    }

    /**
     * 按两列切分任务(第十一轮):左列进行中,右列已完成 + 挂起(归档);列内按 updatedAt 倒序(同时间保持原顺序)。
     * @param {Array<object>} tasks 任务数组。
     * @returns {Array<{key: string, label: string, weight: number, statuses: string[], tasks: Array<object>, counts: object, total: number}>} 两列(空列也在)。
     */
    function columnPlan(tasks) {
      var list = Array.isArray(tasks) ? tasks : []
      return COLUMNS.map(function (spec) {
        var members = []
        for (var index = 0; index < list.length; index += 1) {
          var task = list[index]
          if (task !== null && task !== undefined && columnKeyOfTask(task) === spec.key) {
            members.push({ task: task, index: index })
          }
        }
        members.sort(function (left, right) {
          var delta = updatedAtOf(right.task) - updatedAtOf(left.task)
          return delta !== 0 ? delta : left.index - right.index
        })
        var counts = { doing: 0, suspended: 0, done: 0 }
        for (var cursor = 0; cursor < members.length; cursor += 1) {
          var status = members[cursor].task.status
          if (counts[status] !== undefined) counts[status] += 1
        }
        return {
          key: spec.key,
          label: spec.label,
          weight: spec.weight,
          statuses: spec.statuses.slice(),
          tasks: members.map(function (entry) { return entry.task }),
          counts: counts,
          total: members.length,
        }
      })
    }

    // ── 写通道:永远不 reject,失败折成 { ok:false, error } ────────────────
    /**
     * 把一次用户操作发给宿主(带页面标记头:宿主只接受页面请求)。
     * @param {{sessionId: string, op: string, [key: string]: unknown}} payload 请求体。
     * @returns {Promise<{ok: boolean, view?: object, forced?: boolean, delivered?: boolean, immediate?: boolean, duplicate?: boolean, error?: string, status?: number}>} 归一化结果。
     */
    function postWrite(payload) {
      return fetch(ROUTE, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'x-taskboard-client': PAGE_MARKER,
        },
        credentials: 'same-origin',
        body: JSON.stringify(payload),
      }).then(
        function (response) {
          if (response.status === 404) return { ok: false, status: 404, error: '宿主没挂上 ' + ROUTE + '(插件未启用?)' }
          return response.json().then(
            function (body) {
              if (body !== null && typeof body === 'object' && body.ok === true) {
                return {
                  ok: true,
                  view: body.view,
                  action: body.action,
                  created: body.created,
                  reopened: body.reopened,
                  changed: body.changed !== false,
                  // 2026-11-30:归档走 force:true 时宿主回 forced:true —— 提示文案要如实说"越过了闸门"
                  forced: body.forced === true,
                  delivered: body.delivered === true,
                  immediate: body.immediate === true,
                  duplicate: body.duplicate === true,
                  // 第十八轮:新建任务的回执要带这两样 ——
                  // task 用来显示宿主算出来的标题(可能是生成的短标题,也可能是自动截取),
                  // titlePending 用来告诉用户"标题还在生成中"(POST 回执里就有,不必等投影帧)。
                  task: body.task,
                  titlePending: body.titlePending === true,
                }
              }
              var message = body !== null && typeof body === 'object' && typeof body.error === 'string' ? body.error : 'HTTP ' + response.status
              return { ok: false, status: response.status, error: message }
            },
            function () {
              return { ok: false, status: response.status, error: 'HTTP ' + response.status + ':响应不是 JSON' }
            },
          )
        },
        function (cause) {
          return { ok: false, status: 0, error: '请求失败:' + String((cause && cause.message) || cause) }
        },
      )
    }

    /**
     * 新建一条任务(页面上「新建任务」表单的提交口)。
     *
     * 第十八轮:输入框里的内容不再直接当标题 —— 它作为 **detail(全文,不限长度)** 提交,
     * 标题由宿主侧的那次独立模型调用生成(期间先用原文截取的临时标题顶上)。
     * 没有 detail 时退回旧行为(title 直传),模型工具与旧页面那条路不受影响。
     *
     * @param {string} sessionId 会话 id。
     * @param {{title?: string, detail?: string, subtasks?: string|string[], decisions?: string|string[], images?: Array<object>}} input 表单内容。
     * @returns {Promise<{ok: boolean, view?: object, delivered?: boolean, error?: string}>} 宿主结果。
     */
    function createTask(sessionId, input) {
      var source = input === null || input === undefined ? {} : input
      var detail = typeof source.detail === 'string' ? source.detail : ''
      var payload = {
        sessionId: sessionId,
        op: 'create-task',
        // 有全文就只发全文,不发 title:标题归宿主那次独立调用生成(客户端不猜、不截断)
        title: typeof source.title === 'string' ? source.title : '',
        subtasks: normalizeLines(source.subtasks),
        decisions: parseDecisionLines(source.decisions),
      }
      if (detail.trim().length > 0) payload.detail = detail
      // 第八轮:图片先经 UPLOAD_ROUTE 存进宿主 attachments store,这里只带引用(每张 ≈120 字节)
      if (Array.isArray(source.images) && source.images.length > 0) payload.images = source.images
      return postWrite(payload)
    }

    /**
     * 把一张图传到宿主(原始字节)。宿主那边的 CJK 报错文案会原样回给页面。
     * @param {{file: object, mediaType: string, name: string}} item 待传的图。
     * @param {string} [sessionId] 会话 id(宿主按它做每分钟 ≤10 张的限流桶)。
     * @returns {Promise<{ok: boolean, attachment?: object, error?: string}>} 结果。
     */
    function uploadOneImage(item, sessionId) {
      var query = '?mediaType=' + encodeURIComponent(item.mediaType) + '&name=' + encodeURIComponent(item.name || '')
      if (typeof sessionId === 'string' && sessionId.length > 0) query += '&sessionId=' + encodeURIComponent(sessionId)
      return fetch(UPLOAD_ROUTE + query, {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/octet-stream',
          'x-taskboard-client': PAGE_MARKER,
        },
        credentials: 'same-origin',
        body: item.file,
      }).then(
        function (response) {
          return response.json().then(
            function (body) {
              if (body !== null && typeof body === 'object' && body.ok === true && body.attachment !== undefined) {
                return { ok: true, attachment: body.attachment }
              }
              var message = body !== null && typeof body === 'object' && typeof body.error === 'string' ? body.error : 'HTTP ' + response.status
              return { ok: false, status: response.status, error: message }
            },
            function () {
              return { ok: false, status: response.status, error: response.status === 413 ? '图片超过宿主上限' : 'HTTP ' + response.status + ':响应不是 JSON' }
            },
          )
        },
        function (cause) {
          return { ok: false, status: 0, error: '上传失败:' + String((cause && cause.message) || cause) }
        },
      )
    }

    /**
     * 依次上传一组图(串行:宿主那边的规范化是 CPU 活儿,并行没好处还容易顶满内存)。
     * @param {Array<{file: object, mediaType: string, name: string}>} list 待传的图。
     * @param {string} [sessionId] 会话 id(限流桶)。
     * @returns {Promise<{ok: boolean, attachments?: Array<object>, error?: string}>} 结果。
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
      return step(0).then(
        function () { return { ok: true, attachments: refs } },
        function (cause) { return { ok: false, error: String((cause && cause.message) || cause) } },
      )
    }

    /**
     * 一张图的取图地址(反向拼出宿主要求的引用字段,宿主会逐项核对)。
     * @param {object} image 引用(attachmentId / mediaType / bytes / width / height / name)。
     * @returns {string} 同源 URL。
     */
    function imageUrlOf(image) {
      var ref = image === null || image === undefined ? {} : image
      var url = UPLOAD_ROUTE
        + '?attachmentId=' + encodeURIComponent(String(ref.attachmentId || ''))
        + '&mediaType=' + encodeURIComponent(String(ref.mediaType || ''))
        + '&bytes=' + String(ref.bytes || 0)
        + '&width=' + String(ref.width || 0)
        + '&height=' + String(ref.height || 0)
      if (typeof ref.name === 'string' && ref.name.length > 0) url += '&name=' + encodeURIComponent(ref.name)
      return url
    }

    /**
     * 字节数 → 人话。
     * @param {number} bytes 字节。
     * @returns {string} 形如 "1.2 MB"。
     */
    function formatBytes(bytes) {
      var value = Number(bytes)
      if (!isFinite(value) || value <= 0) return '0 B'
      if (value < 1024) return value + ' B'
      if (value < 1048576) return (value / 1024).toFixed(1) + ' KB'
      return (value / 1048576).toFixed(1) + ' MB'
    }

    /**
     * 粘上来的 File 没有文件名时按格式补一个(宿主会拿它当显示名)。
     * @param {string} mediaType 图片 MIME。
     * @returns {string} 形如 "粘贴图片.png"。
     */
    function defaultImageName(mediaType) {
      var map = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }
      return '粘贴图片.' + (map[mediaType] || 'png')
    }

    // ── 侧栏收起:让出左侧索引条(第九轮) ────────────────────────────────
    /** 是否已经装过全局监听(模块级只装一次)。 */
    var railWatchInstalled = false
    /** 上一次写进 CSS 变量的内边距(避免每次 DOM 变动都写样式)。 */
    var railPadApplied = -1
    /** rAF 链是否已排队(高频 DOM 变动时合并成一次量测)。 */
    var railMeasureQueued = false

    /**
     * ui-layout 的官方收起标记:frame 元素上有没有 data-sidebar-collapsed。
     * @returns {boolean} true = 侧边栏收起。
     */
    function sidebarCollapsedNow() {
      if (typeof document === 'undefined' || document === null) return false
      return document.querySelector('[data-sidebar-collapsed]') !== null
    }

    /**
     * 左侧索引条(session-rail 的 .sr-frame)当前占到的右边界(px);量不到返回 0。
     * @returns {number} 右边界。
     */
    function railRightEdge() {
      if (typeof document === 'undefined' || document === null) return 0
      var rail = document.querySelector('.sr-frame')
      if (rail === null || rail === undefined || typeof rail.getBoundingClientRect !== 'function') return 0
      var rect = rail.getBoundingClientRect()
      return rect !== null && rect !== undefined && rect.width > 0 && rect.right > 0 ? rect.right : 0
    }

    /**
     * 算出页面该用的左内边距:展开时 20;收起时 = 索引条右边界 + RAIL_GAP(量不到就按 56px 轨道算)。
     * @returns {number} 像素。
     */
    function computePagePadLeft() {
      if (!sidebarCollapsedNow()) return BASE_PAD_LEFT
      var right = railRightEdge() || RAIL_FALLBACK_TRACK
      // 页面自己不一定贴在窗口左边缘:浏览器(56px 轨道)形态下内容列本来就从 56 起,那时只需补 12;
      // 桌面标题栏形态(收起宽 0)内容列从 0 起,才需要整整 68。减掉页面自身左边界,两种形态都对。
      var left = pageRootLeft()
      return Math.max(BASE_PAD_LEFT, Math.ceil(right + RAIL_GAP - left))
    }

    /**
     * 任务页根节点当前的左边界(px);量不到返回 0。
     * @returns {number} 左边界。
     */
    function pageRootLeft() {
      if (typeof document === 'undefined' || document === null) return 0
      var root = document.querySelector('[data-taskboard-page]')
      if (root === null || root === undefined || typeof root.getBoundingClientRect !== 'function') return 0
      var rect = root.getBoundingClientRect()
      return rect !== null && rect !== undefined ? Math.max(0, rect.left) : 0
    }

    /**
     * 把左内边距写进 CSS 变量(值没变就不写),并留两个 data 属性给现场量测/单测看。
     * @returns {number} 这次算出来的内边距。
     */
    function syncRailInset() {
      if (typeof document === 'undefined' || document === null) return BASE_PAD_LEFT
      var value = computePagePadLeft()
      var root = document.documentElement
      if (root === null || root === undefined || root.style === undefined || typeof root.style.setProperty !== 'function') return value
      var collapsed = sidebarCollapsedNow()
      if (root.getAttribute('data-taskboard-page-rail') !== (collapsed ? 'collapsed' : 'expanded')) {
        root.setAttribute('data-taskboard-page-rail', collapsed ? 'collapsed' : 'expanded')
      }
      if (value !== railPadApplied) {
        railPadApplied = value
        root.style.setProperty(PAD_LEFT_VAR, value + 'px')
        root.setAttribute('data-taskboard-page-pad', String(value))
      }
      ensurePageSizeWatch()
      return value
    }

    /** 正在观察尺寸的页面根节点(页面重建时换一个)。 */
    var watchedPage = null
    /** 页面根节点的尺寸观察器(补上"过渡期间宽高一直在变"的那段)。 */
    var pageSizeObserver = null

    /**
     * 让页面根节点的 ResizeObserver 跟着当前 DOM 走(只在换元素时重建)。
     * 收起/展开时内容列宽度是连续变化的,尺寸一变就重量一次 —— 比只靠定时器稳。
     * @returns {void}
     */
    function ensurePageSizeWatch() {
      if (typeof ResizeObserver !== 'function' || typeof document === 'undefined' || document === null) return
      var page = document.querySelector('[data-taskboard-page]')
      if (page === watchedPage) return
      if (pageSizeObserver !== null && typeof pageSizeObserver.disconnect === 'function') pageSizeObserver.disconnect()
      watchedPage = page
      if (page === null || page === undefined) return
      pageSizeObserver = new ResizeObserver(function () { syncRailInset() })
      pageSizeObserver.observe(page)
    }

    /**
     * 合并高频触发:下一帧量一次(再补一帧与一次 150ms 复查,等索引条自己挂上/布局稳定)。
     * @returns {void}
     */
    function scheduleRailInset() {
      if (railMeasureQueued) return
      railMeasureQueued = true
      var run = function () {
        railMeasureQueued = false
        syncRailInset()
      }
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(function () { requestAnimationFrame(run) })
      } else {
        setTimeout(run, 0)
      }
      // ui-layout 的 grid-template-columns 是**带过渡**的(duration slow):过渡期间页面的左边界
      // 还在旧值上,当场量会算回旧内边距 ⇒ 按几个时间点补量(值稳定后不再写样式)。
      if (typeof setTimeout === 'function') {
        var delays = [120, 260, 420, 700]
        for (var index = 0; index < delays.length; index += 1) setTimeout(run, delays[index])
      }
    }

    /**
     * 装全局监听(只装一次):窗口尺寸变化 + frame 上 data-sidebar-collapsed 的变化。
     * 为什么只听这一个属性:它是 ui-layout 唯一的官方收起标记;索引条的出现/消失跟着它走。
     * @returns {void}
     */
    function watchRailInset() {
      syncRailInset()
      if (railWatchInstalled) return
      railWatchInstalled = true
      if (typeof window !== 'undefined' && window !== null && typeof window.addEventListener === 'function') {
        window.addEventListener('resize', scheduleRailInset)
      }
      if (typeof MutationObserver !== 'function' || typeof document === 'undefined' || document === null) return
      try {
        var observer = new MutationObserver(function () { scheduleRailInset() })
        observer.observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: ['data-sidebar-collapsed'] })
      } catch (error) {
        // 观察失败不影响页面本身:至少首帧与窗口 resize 时还会量一次
      }
    }

    /**
     * 回答一条待决策项(页面上每条未定项旁边的「定了」)。作答只走页面这条路。
     * @param {string} sessionId 会话 id。
     * @param {{taskId: string, decisionId: string, conclusion: string, optionValue?: string}} input 作答内容。
     * @returns {Promise<{ok: boolean, view?: object, delivered?: boolean, duplicate?: boolean, error?: string}>} 宿主结果。
     */
    function answerDecision(sessionId, input) {
      var source = input === null || input === undefined ? {} : input
      var payload = {
        sessionId: sessionId,
        op: 'answer-decision',
        taskId: typeof source.taskId === 'string' ? source.taskId : '',
        decisionId: typeof source.decisionId === 'string' ? source.decisionId : '',
        conclusion: typeof source.conclusion === 'string' ? source.conclusion : '',
      }
      if (typeof source.optionValue === 'string' && source.optionValue.length > 0) payload.optionValue = source.optionValue
      return postWrite(payload)
    }

    /**
     * 「进行中 / 已完成」卡片底部的输入框:追加一句话(新增子任务)或给已有子任务补一句说明。
     * @param {string} sessionId 会话 id。
     * @param {{taskId: string, text: string, subtaskId?: string}} input 内容。
     * @returns {Promise<{ok: boolean, created?: boolean, reopened?: boolean, view?: object, error?: string}>} 宿主结果。
     */
    function appendLine(sessionId, input) {
      var source = input === null || input === undefined ? {} : input
      var payload = {
        sessionId: sessionId,
        op: 'append-subtask',
        taskId: typeof source.taskId === 'string' ? source.taskId : '',
        text: typeof source.text === 'string' ? source.text : '',
      }
      if (typeof source.subtaskId === 'string' && source.subtaskId.length > 0) payload.subtaskId = source.subtaskId
      return postWrite(payload)
    }

    /**
     * 页面「归档」(2026-11-30 由「标完成」改名):默认交给宿主完成闸门;失败(未完成子任务 / 未决项)
     * 原样回错误,不改本地状态。带 force 时是**人侧旁路** —— 前端已弹过一次确认,宿主跳过闸门置 done。
     * @param {string} sessionId 会话 id。
     * @param {string} taskId 任务 id。
     * @param {boolean} [force] 是否越过完成闸门(只在用户点过确认后传 true)。
     * @returns {Promise<object>} 宿主结果。
     */
    function completeTask(sessionId, taskId, force) {
      var payload = { sessionId: sessionId, op: 'complete-task', taskId: taskId }
      if (force === true) payload.force = true
      return postWrite(payload)
    }

    /**
     * 页面「删除」:宿主从看板快照移除并 commit;刷新后不回来。
     * @param {string} sessionId 会话 id。
     * @param {string} taskId 任务 id。
     * @returns {Promise<object>} 宿主结果。
     */
    function deleteTask(sessionId, taskId) {
      return postWrite({ sessionId: sessionId, op: 'delete-task', taskId: taskId })
    }

    /**
     * 把"每行一条"的输入折成字符串数组(去空白、去空行)。
     * @param {unknown} value 字符串、字符串数组或 undefined。
     * @returns {string[]} 非空行数组。
     */
    function normalizeLines(value) {
      var raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split('\n') : []
      var out = []
      for (var index = 0; index < raw.length; index += 1) {
        var line = typeof raw[index] === 'string' ? raw[index].trim() : ''
        if (line.length > 0) out.push(line)
      }
      return out
    }

    /**
     * 把新建表单里"每行一条"的待决策项折成宿主可存的形状。
     *
     * 一行 = [ #n ] 问题 | 选项1 | 选项2:
     *   · 不写 #n → 不带 subtaskIndex,宿主把它挂到「待定事项」子任务上(页面表单的默认归属);
     *   · 写 #2 → subtaskIndex = 1(第 2 条子任务,与页面上的 #n 编号一致),精确挂到那条子任务;
     *   · 没有竖线时只有问题部分(选项为空)。
     *
     * @param {unknown} value 字符串、字符串数组或 undefined。
     * @returns {Array<{text: string, options: Array<{label: string, value: string}>, subtaskIndex?: number}>} 待决策项数组。
     */
    function parseDecisionLines(value) {
      var raw = Array.isArray(value) ? value : typeof value === 'string' ? value.split('\n') : []
      var out = []
      for (var index = 0; index < raw.length; index += 1) {
        var line = typeof raw[index] === 'string' ? raw[index].trim() : ''
        if (line.length === 0) continue
        var target = null
        var head = /^#([1-9]\d*)\s+(.*)$/.exec(line)
        if (head !== null) {
          var ordinal = parseInt(head[1], 10)
          line = head[2].trim()
          if (line.length === 0) continue
          if (ordinal >= 1) target = ordinal - 1
        }
        var parts = line.split(/[|｜]/)
          .map(function (part) { return part.trim() })
          .filter(function (part) { return part.length > 0 })
        var entry = { text: parts[0] }
        if (parts.length > 1) {
          var seen = {}
          var options = []
          for (var p = 1; p < parts.length; p += 1) {
            if (seen[parts[p]] === true) continue
            seen[parts[p]] = true
            options.push({ label: parts[p], value: parts[p] })
          }
          entry.options = options
        }
        if (target !== null) entry.subtaskIndex = target
        out.push(entry)
      }
      return out
    }

    /**
     * 在任务的决策项里按 id 找一条(挂起理由指向它时用)。
     * @param {object} task 任务视图。
     * @param {string} decisionId 决策项 id。
     * @returns {object|undefined} 找到的决策项。
     */
    function findDecisionOf(task, decisionId) {
      var list = task !== null && task !== undefined && Array.isArray(task.decisions) ? task.decisions : []
      var id = typeof decisionId === 'string' ? decisionId : ''
      for (var index = 0; index < list.length; index += 1) {
        if (list[index] !== null && list[index] !== undefined && String(list[index].id === undefined ? '' : list[index].id) === id) {
          return list[index]
        }
      }
      return undefined
    }

    /**
     * 一条挂起理由的人话(页面唯一口径):decision 类翻成指向的那条待决策项,其它显示原因原文。
     *
     * 旧数据(第五轮以前挂起、没填原因)读时已被宿主补成 kind='infeasible' + 默认原因,这里照实显示;
     * 万一拿到没有 suspend 的挂起条目,给一句"未填原因"兜底,不白屏。
     *
     * @param {object} task 所属任务视图(用来把 decisionId 翻成问题原文)。
     * @param {object|undefined} suspend 挂起理由。
     * @returns {string} 空串 = 不在挂起 / 没有理由可说。
     */
    function suspendTextOf(task, suspend) {
      if (suspend === null || suspend === undefined || typeof suspend !== 'object') return ''
      var kind = typeof suspend.kind === 'string' ? suspend.kind : ''
      if (kind === 'decision') {
        var decision = findDecisionOf(task, suspend.decisionId)
        if (decision === undefined) return '等一条待决策项(已不在板上)'
        var text = String(decision.text === undefined ? '' : decision.text)
        if (decision.status === 'settled') {
          return '等「' + text + '」(已答:' + String(decision.conclusion === undefined || decision.conclusion === '' ? '没填结论' : decision.conclusion) + ')'
        }
        return '等「' + text + '」(待你拍板)'
      }
      var reason = typeof suspend.reason === 'string' ? suspend.reason.trim() : ''
      return reason.length > 0 ? reason : '（未填原因）'
    }

    /**
     * 挂起理由的类型('decision' / 'infeasible' / 空串),页面用 data 属性标出来给排障看。
     * @param {object|undefined} suspend 挂起理由。
     * @returns {string} 类型。
     */
    function suspendKindOf(suspend) {
      return suspend !== null && suspend !== undefined && typeof suspend === 'object' && typeof suspend.kind === 'string'
        ? suspend.kind
        : ''
    }

    /**
     * 一条挂起理由的短版(行上徽标用;完整版在详情里)。
     * @param {string} text suspendTextOf 的返回值。
     * @param {number} [limit] 最多几个字(默认 24)。
     * @returns {string} 短版。
     */
    function shortSuspendText(text, limit) {
      var source = typeof text === 'string' ? text : ''
      var max = typeof limit === 'number' && limit > 0 ? limit : 24
      return source.length > max ? source.slice(0, max) + '…' : source
    }

    /**
     * 一条任务里某档状态的待决策项数。
     * @param {object} task 任务视图。
     * @param {string} status 'open' / 'settled'。
     * @returns {number} 该状态的待决策项条数。
     */
    function decisionCountOf(task, status) {
      var decisions = Array.isArray(task && task.decisions) ? task.decisions : []
      var count = 0
      for (var index = 0; index < decisions.length; index += 1) {
        if (decisions[index] && decisions[index].status === status) count += 1
      }
      return count
    }

    /**
     * 一条任务的未答项数。
     * @param {object} task 任务视图。
     * @returns {number} status === open 的待决策项条数。
     */
    function openCountOf(task) {
      return decisionCountOf(task, 'open')
    }

    /**
     * **整板**未答项总数(第八轮;与宿主 board.js 的 summarize().openDecisions 同一口径)。
     * 逐条任务复用 {@link openCountOf},不另写一套判定。
     * 第十四轮起它只给页头的「未决 N」用(统计所有状态);会话头胶囊改用
     * {@link openDecisionTotalOfDoing},两者口径不同是刻意的。
     * @param {Array<object>} tasks 任务数组(投影缺失 / 不是数组时按空板)。
     * @returns {number} status === 'open' 的待决策项总条数(含已归档任务)。
     */
    function openDecisionTotal(tasks) {
      var list = Array.isArray(tasks) ? tasks : []
      var total = 0
      for (var index = 0; index < list.length; index += 1) total += openCountOf(list[index])
      return total
    }

    /**
     * **只数进行中任务**的未答项总数(第十四轮;会话头「任务看板-待决策-N」胶囊的口径)。
     *
     * 与 {@link openDecisionTotal} 的差别只有一个:**跳过 status !== 'doing' 的任务**
     * (done / suspended 属于「已完成 · 已归档」右栏)。子任务状态、筛选、卡片展示都不影响这里。
     * 例:1 个进行中任务带 2 条未决 + 1 个挂起任务带 1 条未决 ⇒ 这里 = 2,整板 = 3。
     *
     * @param {Array<object>} tasks 任务数组(投影缺失 / 不是数组时按空板)。
     * @returns {number} 进行中任务里 status === 'open' 的待决策项条数。
     */
    function openDecisionTotalOfDoing(tasks) {
      var list = Array.isArray(tasks) ? tasks : []
      var total = 0
      for (var index = 0; index < list.length; index += 1) {
        var task = list[index]
        if (task !== null && task !== undefined && task.status === 'doing') total += openCountOf(task)
      }
      return total
    }

    /**
     * 一条任务的已答项数(任务头部只显示这两个计数,不列具体决策项)。
     * @param {object} task 任务视图。
     * @returns {number} status === settled 的待决策项条数。
     */
    function settledCountOf(task) {
      return decisionCountOf(task, 'settled')
    }

    /**
     * 一条任务里由**模型标作废**的决策项数(第九轮;与用户作答区分开,页头与卡片头部据此多显示一段)。
     * @param {object} task 任务视图。
     * @returns {number} settledBy === 'model' 的条数。
     */
    function obsoleteCountOf(task) {
      var list = task !== null && task !== undefined && Array.isArray(task.decisions) ? task.decisions : []
      var count = 0
      for (var index = 0; index < list.length; index += 1) {
        if (isObsoleteDecision(list[index])) count += 1
      }
      return count
    }

    /**
     * 待决策项是否由模型标为「作废」(第九轮口径:settled + settledBy='model')。
     * 第十七轮:进行中任务里这类子条默认折叠。
     * @param {object} decision 待决策项。
     * @returns {boolean} true = 模型作废。
     */
    function isObsoleteDecision(decision) {
      return decision !== null && decision !== undefined
        && decision.status === 'settled' && decision.settledBy === 'model'
    }

    /**
     * 一条任务的行摘要:标题 / 状态 / 一行子任务(状态 · 一句话)/ 决策项汇总计数。
     * @param {object} task 任务视图。
     * @returns {{title: string, status: string, statusLabel: string, subtask: string, open: number, settled: number, obsolete: number, subtaskCount: number}} 展示数据。
     */
    function summarizeTask(task) {
      var subtasks = Array.isArray(task && task.subtasks) ? task.subtasks : []
      var pick = null
      for (var index = 0; index < subtasks.length; index += 1) {
        if (subtasks[index] && subtasks[index].status === 'doing') {
          pick = subtasks[index]
          break
        }
      }
      if (pick === null && subtasks.length > 0) pick = subtasks[0]
      var line = ''
      if (pick !== null && pick !== undefined) {
        line = (STATUS_LABELS[pick.status] || STATUS_LABELS.doing) + ' · ' + String(pick.line === undefined ? '' : pick.line)
      }
      return {
        title: String(task && task.title ? task.title : ''),
        status: String(task && task.status ? task.status : 'doing'),
        statusLabel: STATUS_LABELS[task && task.status] || STATUS_LABELS.doing,
        subtask: line.length > 80 ? line.slice(0, 80) + '…' : line,
        open: openCountOf(task),
        settled: settledCountOf(task),
        obsolete: obsoleteCountOf(task),
        subtaskCount: subtasks.length,
        // 第十八轮:标题来源与全文(卡片上标「生成标题中…」/「自动截取」,展开后能看原文)
        titleSource: String(task && task.titleSource ? task.titleSource : 'provided'),
        detail: String(task && typeof task.detail === 'string' ? task.detail : ''),
      }
    }

    /**
     * 从 slots 注册表读出 ui-conversation 的**会话 store 句柄**(页签选中态 `view` 就存在里面)。
     *
     * 为什么只能这么拿:官方 slot 目录里 conversation.session.header.actions 的 ownerProps 是空的
     * (没有 selectView / openView),页签选中态由 ui-conversation 自己的 store 决定;而 store 是
     * **注册项声明出来的对象**,slots.entries(slot) 是公开 API,能读到那条注册项自身的 store 句柄。
     * 把同一个句柄填进本座位的 register 选项,渲染器就按「一个句柄一份实例」给组件 useStore + actions,
     * 于是和页签栏拿到的是同一个 store(见 ui-renderer 的 _acquire/resolveStore:句柄相同即实例相同)。
     *
     * @param {object|undefined} slots 槽位服务。
     * @returns {object|undefined} store 句柄(带 create 的定义对象),找不到就 undefined。
     */
    function conversationStoreHandle(slots) {
      if (slots === null || slots === undefined || typeof slots.entries !== 'function') return undefined
      for (var slotIndex = 0; slotIndex < CONVERSATION_STORE_SLOTS.length; slotIndex += 1) {
        var list
        try {
          list = slots.entries(CONVERSATION_STORE_SLOTS[slotIndex])
        } catch (error) {
          list = undefined
        }
        if (!Array.isArray(list)) continue
        for (var entryIndex = list.length - 1; entryIndex >= 0; entryIndex -= 1) {
          var entry = list[entryIndex]
          if (entry === null || entry === undefined) continue
          // 注册项把 store 挂在 entry 顶层(渲染器 storeOf 读的也是 entry.store);
          // options.store 只是某些版本的兼容位置,一起看,免得 DSH 改结构就静默退回只读。
          var store = entry.store
          if ((store === null || store === undefined) && entry.options !== null && entry.options !== undefined) {
            store = entry.options.store
          }
          if (store !== null && store !== undefined && typeof store.create === 'function') return store
        }
      }
      return undefined
    }

    /**
     * 会话头右侧的「任务看板-待决策-N」小胶囊(第八轮;第十二轮起可点,点了切「任务」页签)。
     *
     * N(第十四轮口径)只数**进行中(doing)**任务身上的未决项:已归档(已完成 / 挂起)任务里的
     * open 决策项不计入 —— 那些卡要回「任务」页才处理,不该让会话头长期闪着红色计数。
     * 页头的「未决 N」仍是整板口径(openDecisionTotal,含已归档),两者**故意不同**;宿主
     * summarize().openDecisions 也是整板口径,所以这里不再与宿主同数。
     * N=0 时返回 null(整个胶囊不渲染);投影缺失也按 0 处理,不占位。
     *
     * 跳转:写会话 store 的 `view` 字段(actions.setView),与页签栏点「任务」是同一个值 ——
     * 只换选中页签,不读写看板数据,所以点完 N 不跳变;其它页签的渲染/数据一律不碰。
     * 键盘:渲染成原生 button(type=button),Enter / Space 由浏览器给出,不自己拦键(拦了会重复触发)。
     * 回落:拿不到 store actions(ui-conversation 缺席或改版)时退回第八轮的只读 span,不抛错。
     *
     * @param {{useProjection?: Function, actions?: object, sessionId?: string}} props 座位标准 props,
     *   外加注册项 store 派生的 actions(与页签栏同一个实例)。
     * @returns {object|null} 胶囊元素,或 null。
     */
    function WaitingCapsule(props) {
      // Hook 必须先无条件调用:早返回放在它之后(否则投影一变就会破坏 hook 顺序)。
      var view = typeof props.useProjection === 'function' ? props.useProjection(PROJECTION_KEY) : undefined
      var tasks = view !== null && view !== undefined && Array.isArray(view.tasks) ? view.tasks : []
      // 第十四轮:胶囊只数**进行中**任务的未决项;页头「未决 N」仍是整板口径(见 openDecisionTotal)。
      var open = openDecisionTotalOfDoing(tasks)
      if (open <= 0) return null
      var label = '任务看板-待决策-' + open
      var actions = props.actions
      var jumpable = actions !== null && actions !== undefined && typeof actions.setView === 'function'
      if (!jumpable) {
        return h('span', {
          style: S.waiting,
          role: 'status',
          title: '进行中的任务有 ' + open + ' 项待你拍板，切到「任务」页签作答',
          'aria-label': label,
          'data-taskboard-waiting': String(open),
        }, label)
      }
      return h('button', {
        type: 'button',
        style: S.waitingButton,
        title: '查看任务看板（进行中的任务有 ' + open + ' 项待你拍板）',
        'aria-label': label + '，打开「任务」页签',
        'data-taskboard-waiting': String(open),
        'data-taskboard-waiting-jump': '',
        onClick: function () { actions.setView(SLOT_ID) },
      }, label)
    }

    /**
     * 「任务」页本体。
     * @param {{useProjection?: Function, useSessions?: Function, sessionId?: string}} props 插槽注入的标准 props。
     * @returns {object} React 元素。
     */
    function TaskboardPage(props) {
      // 第十四轮:每列列表的可见滚动条样式(幂等;同 id 的 <style> 已存在就直接返回)。
      // 单测里没有 document,函数自己跳过。
      ensureColumnScrollbarStyle()
      // ⚠ Hooks 必须无条件、按固定顺序调用 —— 早返回要在所有 hook 之后。
      var view = typeof props.useProjection === 'function' ? props.useProjection(PROJECTION_KEY) : undefined
      var sessionId = typeof props.sessionId === 'string' ? props.sessionId : ''
      var tasks = view !== null && view !== undefined && Array.isArray(view.tasks) ? view.tasks : []

      // 本会话用哪个预设:先读会话列表快照(官方 AgentPresetLabel 的读法),缺席再退回本会话投影。
      var preset = typeof props.useSessions === 'function'
        ? props.useSessions(function (state) {
          var entry = state !== null && state !== undefined && state.byId !== undefined ? state.byId[sessionId] : undefined
          var value = entry !== null && entry !== undefined && entry.projectionValues !== undefined
            ? entry.projectionValues.agentPreset
            : undefined
          return typeof value === 'string' ? value : ''
        })
        : ''
      var wirePreset = typeof props.useProjection === 'function' ? props.useProjection('agentPreset') : undefined
      if (typeof preset !== 'string' || preset.length === 0) preset = typeof wirePreset === 'string' ? wirePreset : ''
      var isCoordinator = preset.length === 0 || preset === COORDINATOR_PRESET

      // 窄屏(<900px)退化为单列;窗口尺寸变化时跟随(没有 useEffect 的环境下只按首帧判断)。
      var narrowState = react.useState(isNarrowViewport)
      var narrow = narrowState[0]
      var setNarrow = narrowState[1]
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          if (typeof window === 'undefined' || window === null || typeof window.addEventListener !== 'function') return undefined
          function onResize() {
            setNarrow(isNarrowViewport())
          }
          window.addEventListener('resize', onResize)
          return function () {
            window.removeEventListener('resize', onResize)
          }
        }, [])
      }

      // 第九轮:侧栏收起时把页面左内边距抬到左侧索引条之外。
      // 状态判定只用 ui-layout 的官方标记 data-sidebar-collapsed;让出多少靠量 .sr-frame 的右边界。
      // 首帧先同步量一次(挂载时可能已经是收起态),之后由 watchRailInset() 装监听跟随变化。
      syncRailInset()
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          watchRailInset()
          return undefined
        }, [])
      }

      // 收起状态(进行中任务):默认展开,只有用户手动收起的（按任务 id 存浏览器本地）才折叠。
      // 收起状态:{ sessionId, map } —— 把会话一起存进 state,切换会话时不会把上一个会话的记忆带过来
      var collapsedState = react.useState(function () { return { sessionId: sessionId, map: readCollapsed(sessionId) } })
      var collapsedStored = collapsedState[0]
      var setCollapsed = collapsedState[1]
      var collapsed = collapsedMapFor(sessionId, collapsedStored)

      // 第十七轮:自动折叠的**展开覆盖**(只在本页生命周期内,不落盘;刷新回默认)。
      //   task:<任务id>          = 已归档(完成 / 挂起)卡片被用户点开
      //   sub:<任务id>/<子任务id> = 进行中任务里「完成」子任务被用户点开
      //   dec:<决策项id>         = 进行中任务里「模型作废」决策项被用户点开
      var openState = react.useState({})
      var openOverrides = openState[0] === undefined || openState[0] === null ? {} : openState[0]
      var setOpenOverrides = openState[1]

      // 第十轮:表单状态合成一份(任务/子任务 + 是否打开 + 是否是从草稿恢复的)。
      // 切会话时按 sessionId 重新读草稿,不会把上一个会话的内容带过来;有草稿就自动打开。
      var formState = react.useState(function () { return formFromDraft(sessionId) })
      var storedForm = formState[0]
      var setFormState = formState[1]
      var form = storedForm !== null && storedForm !== undefined && storedForm.sessionId === sessionId
        ? storedForm
        : formFromDraft(sessionId)
      var formOpen = form.open
      var formTitle = form.title
      var formSubtasks = form.subtasks
      // 2026-12-09:有图也算"有草稿"(以前只认文字,只有图时连「丢弃草稿」都不出现)。
      // 这里直接读草稿缓存而不是 formImages:图片的 useState 在本行之后才声明(var 提升 ⇒ 那时还是 undefined)。
      var draftPending = draftIsEmpty({ title: formTitle, subtasks: formSubtasks }) !== true
        || readDraftImages(draftImagesKeyOf(sessionId)).length > 0
      var draftHint = draftPending
        ? (form.restored
          ? '已恢复上次未提交的草稿(文字切页签 / 关掉页面都在;图片切页签不丢,刷新后要重贴)'
          : '草稿已自动保存,切页签 / 关掉页面再回来还在')
        : ''
      // 「添加到任务描述」(与 dsh-todo-panel 的契约,见文件头常量):
      //   ① 把卡片开态发布到 body 属性 —— TODO 按钮据此在「添加到对话 / 添加到任务描述」间切换;
      //   ② 监听 TODO 派发的 dsh:taskboard-describe,把文本追加进描述草稿(受控输入 ⇒ setState,
      //      React 随即重渲染 textarea;不是只改 DOM value 那种假同步)。
      // 卸载时两样都撤:属性删掉、监听移除,所以卡片关闭/切页签后 TODO 按钮立刻恢复原样。
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          publishFormOpen(shouldPublishFormOpen(isCoordinator, formOpen))
          return function () { publishFormOpen(false) }
        }, [isCoordinator, formOpen])
      }
      // 监听只注册一次(deps 空):每敲一个字就重订阅会留出"一条也收不到"的窗口,
      // 所以把最新状态放在一个跨渲染的盒子里,回调里读它。
      var describeBox = typeof react.useRef === 'function' ? react.useRef(null) : { current: null }
      describeBox.current = {
        accepted: shouldPublishFormOpen(isCoordinator, formOpen),
        title: formTitle,
        append: function (text) { setFormField('title', appendDescribe(describeBox.current.title, text)) },
      }
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          if (typeof window === 'undefined' || window === null) return undefined
          if (typeof window.addEventListener !== 'function') return undefined
          function onDescribe(event) {
            var box = describeBox.current
            var detail = event !== null && event !== undefined ? event.detail : undefined
            var text = detail !== null && detail !== undefined && typeof detail.text === 'string' ? detail.text : ''
            var accepted = box !== null && box !== undefined && box.accepted === true && text !== ''
            if (accepted) box.append(text)
            try {
              window.dispatchEvent(new window.CustomEvent(TASK_RESULT_EVENT, {
                detail: { ok: accepted, reason: accepted ? 'appended' : 'form-closed' },
              }))
            } catch (error) {
              // 回执发不出去最坏是 TODO 侧超时后自己退回,不影响这边已经写进去的内容
            }
          }
          window.addEventListener(TASK_DESCRIBE_EVENT, onDescribe)
          return function () { window.removeEventListener(TASK_DESCRIBE_EVENT, onDescribe) }
        }, [])
      }

      // 第十七轮:任务输入框(multiline textarea)随内容自动增高;草稿恢复 / 表单重新打开时也量一次。
      // 单测用的假 react 没有 useRef/useEffect,这里按能力判断,不硬依赖。
      var titleInputRef = typeof react.useRef === 'function' ? react.useRef(null) : { current: null }
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          autoGrowTextarea(titleInputRef.current)
        }, [formTitle, formOpen])
      }
      // 第八轮:贴图表单里待提交的图([{key, file, mediaType, size, url, name}])
      // 2026-12-09:state 里带上会话 id,并**同时写进模块级草稿缓存** —— 切到别的页签时本页整体卸载,
      // 只是 state 会没;缓存里的条目(objectURL 仍有效)让"切回来"还能看到同一批图。
      var imageState = react.useState(function () {
        return { sessionId: sessionId, list: readDraftImages(draftImagesKeyOf(sessionId)) }
      })
      var storedImages = imageState[0]
      var formImages = storedImages !== null && storedImages !== undefined && storedImages.sessionId === sessionId
        ? storedImages.list
        : readDraftImages(draftImagesKeyOf(sessionId))
      /**
       * 改表单图片:先落模块级草稿缓存,再 setState(两处始终同源)。
       * @param {Array<object>} list 新的图片清单。
       * @returns {void}
       */
      var setFormImages = function (list) {
        var next = Array.isArray(list) ? list : []
        writeDraftImages(draftImagesKeyOf(sessionId), next)
        imageState[1]({ sessionId: sessionId, list: next })
      }
      // 2026-11-22:创建表单缩略图的灯箱状态 {items:[{url,name}], index};null = 关闭
      var lightboxState = react.useState(null)
      var lightbox = lightboxState[0]
      var setLightbox = lightboxState[1]
      // 每张追加输入框的 DOM 节点(按任务 id;只有真实 React 的 useRef 能跨渲染保留)
      var appendRefs = typeof react.useRef === 'function' ? react.useRef({}) : { current: {} }
      // 灯箱的焦点记忆点(2026-12-08):{opener: 打开它的那个节点, close: 灯箱里的关闭按钮}。
      // 必须放在 useState 的初值里而不是普通 var —— 组件每次重渲染都重跑函数体,普通变量会被清掉,
      // 焦点就还不回去了(第一版就是这么错的,单测里当场暴露)。
      var focusMemory = react.useState(function () { return { opener: null, close: null } })[0]
      if (typeof react.useEffect === 'function') {
        react.useEffect(function () {
          if (lightbox === null || typeof document === 'undefined' || document === null) return undefined
          var onKey = function (event) {
            if (event === null || event === undefined) return
            if (event.key === 'Escape') {
              if (typeof event.preventDefault === 'function') event.preventDefault()
              if (typeof event.stopPropagation === 'function') event.stopPropagation()
              closeLightbox()
              return
            }
            // 焦点锁在灯箱里(与对话里的灯箱一致):开着时按 Tab 不跑到背后那张卡片/表单上
            if (event.key === 'Tab') {
              if (typeof event.preventDefault === 'function') event.preventDefault()
              if (focusMemory.close !== null && focusMemory.close !== undefined && typeof focusMemory.close.focus === 'function') {
                try {
                  focusMemory.close.focus()
                } catch (error) {
                  // 忽略:节点还没挂上,焦点留在原处
                }
              }
              return
            }
            if (lightbox.items.length < 2) return
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
              if (typeof event.preventDefault === 'function') event.preventDefault()
              var step = event.key === 'ArrowLeft' ? -1 : 1
              var nextIndex = (lightbox.index + step + lightbox.items.length) % lightbox.items.length
              setLightbox({ items: lightbox.items, index: nextIndex })
            }
          }
          document.addEventListener('keydown', onKey)
          return function () { document.removeEventListener('keydown', onKey) }
        }, [lightbox])
      }
      var drafts = react.useState({})
      var answers = drafts[0]
      var setAnswers = drafts[1]
      // 第十三轮:待决策项背景说明的展开状态(键 detail:<decisionId>;只在本页生命周期内,不落盘)
      var detailState = react.useState({})
      var expandedDetails = detailState[0]
      var setExpandedDetails = detailState[1]
      var appends = react.useState({})
      var appendDrafts = appends[0]
      var setAppendDrafts = appends[1]
      var targets = react.useState({})
      var appendTargets = targets[0]
      var setAppendTargets = targets[1]
      // 2026-11-21:删除的二次确认(同一时间只确认一条;空串 = 没有确认中的任务)
      var deleteConfirmState = react.useState('')
      var deleteConfirm = deleteConfirmState[0]
      var setDeleteConfirm = deleteConfirmState[1]
      // 2026-11-30:归档的确认态(照删除那套;只对"还有未完成项"的任务弹,空串 = 没有确认中的任务)
      var archiveConfirmState = react.useState('')
      var archiveConfirm = archiveConfirmState[0]
      var setArchiveConfirm = archiveConfirmState[1]
      var busy = react.useState(false)
      var pending = busy[0]
      var setPending = busy[1]
      var failure = react.useState('')
      var error = failure[0]
      var setError = failure[1]
      var notice = react.useState('')
      var flash = notice[0]
      var setFlash = notice[1]

      // 第七轮⑤:三档筛选(默认全部;选择按会话记在浏览器本地,切会话不会串)
      var filterState = react.useState(function () { return { sessionId: sessionId, key: readFilter(sessionId) } })
      var filterStored = filterState[0]
      var setFilterState = filterState[1]
      var filter = filterStored !== null && filterStored !== undefined && filterStored.sessionId === sessionId
        ? normalizeFilter(filterStored.key)
        : readFilter(sessionId)

      // 2026-11-21:分页(不落盘,刷新回主面板;切会话也回主面板,不会把上个会话的分页带过来)。
      // 两列都留在 DOM 里,切换只改 display;列表的 scrollTop 由浏览器保留,所以两页各自记滚动位置。
      var panelState = react.useState(function () { return { sessionId: sessionId, key: 'active' } })
      var panelStored = panelState[0]
      var setPanelState = panelState[1]
      var panel = panelStored !== null && panelStored !== undefined && panelStored.sessionId === sessionId
        ? (panelStored.key === 'history' ? 'history' : 'active')
        : 'active'

      // 第七轮④:人侧挂起的输入层(同时只开一层)+ 草稿 + 本地错误
      var shelveOpenState = react.useState('')
      var shelveOpen = shelveOpenState[0]
      var setShelveOpen = shelveOpenState[1]
      var shelveDraftState = react.useState({})
      var shelveDrafts = shelveDraftState[0]
      var setShelveDrafts = shelveDraftState[1]
      var shelveErrorState = react.useState('')
      var shelveError = shelveErrorState[0]
      var setShelveError = shelveErrorState[1]

      /**
       * 造一个缩略图 objectURL(环境不支持时返回空串,页面退回占位框)。
       * @param {object} file 粘贴得到的 File。
       * @returns {string} URL。
       */
      function makeImageUrl(file) {
        if (typeof URL === 'undefined' || URL === null || typeof URL.createObjectURL !== 'function') return ''
        try {
          return URL.createObjectURL(file)
        } catch (error) {
          return ''
        }
      }

      /**
       * 释放缩略图 URL(移除/提交后调用,避免一直占着内存)。
       * @param {string} url 之前的 objectURL。
       * @returns {void}
       */
      function releaseImageUrl(url) {
        if (typeof url !== 'string' || url.length === 0) return
        if (typeof URL === 'undefined' || URL === null || typeof URL.revokeObjectURL !== 'function') return
        try {
          URL.revokeObjectURL(url)
        } catch (error) {
          // 忽略:释放失败不影响功能
        }
      }

      /**
       * 把一批粘贴上来的 File 收进表单:格式/体积/张数在这里先挡一次并给出人话原因
       * (宿主那边还有一道 attachments 的校验,两边都过不去才叫失败)。
       * @param {Array<object>} files 候选文件。
       * @returns {void}
       */
      function addFormImages(files) {
        var next = formImages.slice()
        var problem = ''
        for (var index = 0; index < files.length; index += 1) {
          var file = files[index]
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
            problem = '一条任务最多 ' + MAX_IMAGES + ' 张图'
            break
          }
          next.push({
            key: 'img-' + String(Date.now()) + '-' + String(index),
            file: file,
            mediaType: mediaType,
            size: isFinite(size) ? size : 0,
            url: makeImageUrl(file),
            name: String((file && file.name) || defaultImageName(mediaType)),
          })
        }
        setFormImages(next)
        if (problem.length > 0) setError(problem)
        return next
      }

      /**
       * 打开灯箱(2026-12-08:从「只给创建表单用」改成通用入口,任务卡片上的图也走这一条)。
       * 图片 URL 原样使用,objectURL / data URL / 普通 URL 都能显示;**不缩放、不转码**:
       * 卡片上那张小图和大图是同一份原图数据(宿主按 sha256 内容寻址存原图,没有独立的缩略图文件)。
       * 顺手记住「是谁打开的」,关闭时把焦点还回去(键盘用户按完 Esc 不会掉到 body 上)。
       * @param {Array<{url: string, name?: string}>} items 可切换的图片清单。
       * @param {number} index 点的是第几张(从 0 开始;越界夹到合法范围)。
       * @returns {void}
       */
      function openLightbox(items, index) {
        if (!Array.isArray(items) || items.length === 0) return
        var safeIndex = Number(index)
        if (!isFinite(safeIndex) || safeIndex < 0) safeIndex = 0
        if (safeIndex >= items.length) safeIndex = items.length - 1
        focusMemory.opener = typeof document !== 'undefined' && document !== null && document.activeElement !== undefined
          ? document.activeElement
          : null
        setLightbox({ items: items, index: safeIndex })
      }

      /**
       * 打开创建表单缩略图的灯箱(2026-11-22):把表单里待提交的图摊成灯箱清单。
       * @param {number} index 点的是第几张(从 0 开始)。
       * @returns {void}
       */
      function openFormLightbox(index) {
        var items = []
        for (var cursor = 0; cursor < formImages.length; cursor += 1) {
          items.push({ url: formImages[cursor].url, name: formImages[cursor].name })
        }
        openLightbox(items, index)
      }

      /**
       * 打开任务卡片上某张图的灯箱(2026-12-08):整条图片条都进清单(能左右翻),
       * 大图地址就是卡片缩略图的同一个原图地址 —— 不是放大后的缩略图,也没有缩略图变体。
       * @param {Array<object>} images 卡片的图片引用数组(attachmentId / mediaType / bytes / width / height / name)。
       * @param {number} index 点的是第几张(从 0 开始)。
       * @returns {void}
       */
      function openCardLightbox(images, index) {
        if (!Array.isArray(images) || images.length === 0) return
        var items = []
        for (var cursor = 0; cursor < images.length; cursor += 1) {
          var image = images[cursor]
          items.push({ url: imageUrlOf(image), name: String((image && image.name) || '图片') })
        }
        openLightbox(items, index)
      }

      /**
       * 关闭灯箱:清状态,并把焦点还给打开它的那张缩略图(与对话里的灯箱同一套做法)。
       * @returns {void}
       */
      function closeLightbox() {
        setLightbox(null)
        var target = focusMemory.opener
        focusMemory.opener = null
        if (target !== null && target !== undefined && typeof target.focus === 'function') {
          try {
            target.focus()
          } catch (error) {
            // 忽略:缩略图已经被移除(比如刚提交完表单),焦点就留在原地
          }
        }
      }

      /**
       * 灯箱左右切换(循环;只有一张时不动)。
       * @param {number} step -1 = 上一张,1 = 下一张。
       * @returns {void}
       */
      function stepLightbox(step) {
        if (lightbox === null || lightbox.items.length < 2) return
        var nextIndex = (lightbox.index + step + lightbox.items.length) % lightbox.items.length
        setLightbox({ items: lightbox.items, index: nextIndex })
      }

      /**
       * 追加输入框提交成功后把高度复位(值由 React 清空,这里同步把 DOM 高度收回最小)。
       * @param {string} taskId 任务 id。
       * @returns {void}
       */
      function resetAppendInput(taskId) {
        var node = appendRefs.current !== undefined && appendRefs.current !== null ? appendRefs.current[taskId] : undefined
        if (node === null || node === undefined) return
        node.value = ''
        node.style.height = 'auto'
        autoGrowTextarea(node)
      }

      /**
       * 从表单里移除一张图(顺手释放缩略图 URL)。
       * @param {string} key 图在表单里的 key。
       * @returns {void}
       */
      function removeFormImage(key) {
        var next = []
        for (var index = 0; index < formImages.length; index += 1) {
          var item = formImages[index]
          if (String(item.key) === String(key)) {
            releaseImageUrl(item.url)
            continue
          }
          next.push(item)
        }
        setFormImages(next)
        setLightbox(null)
      }

      /**
       * 改表单里的一个字段:顺手写进草稿(每次输入都保存,退出 / 刷新不丢)。
       * @param {'title'|'subtasks'} field 字段名。
       * @param {string} value 新值。
       * @returns {void}
       */
      function setFormField(field, value) {
        var next = mergeStyle(form, { sessionId: sessionId, open: true })
        next[field] = value
        writeDraft(sessionId, next)
        setFormState(next)
      }

      /**
       * 打开 / 收起新建表单(收起**不清**草稿,再点「新建任务」原样回来)。
       * @returns {void}
       */
      function toggleForm() {
        setFormState(mergeStyle(form, { sessionId: sessionId, open: formOpen !== true }))
      }

      /**
       * 收起表单:草稿保留(与「丢弃草稿」区分),顺手清掉上次的错误提示。
       * @returns {void}
       */
      function cancelForm() {
        setFormState(mergeStyle(form, { sessionId: sessionId, open: false }))
        setError('')
      }

      /**
       * 丢弃草稿:删本地存储、释放缩略图、清空表单并收起。
       * @returns {void}
       */
      function discardDraft() {
        for (var index = 0; index < formImages.length; index += 1) releaseImageUrl(formImages[index].url)
        setFormImages([])
        setLightbox(null)
        clearDraft(sessionId)
        setFormState(emptyForm(sessionId))
        setError('')
        setFlash('已丢弃草稿')
      }

      /**
       * 表单上的 Ctrl+V:只挑图片项;没有图片时**不拦**默认粘贴(纯文本照旧粘进输入框)。
       * @param {object} event React 的 paste 事件。
       * @returns {void}
       */
      function onFormPaste(event) {
        var clipboard = event !== null && event !== undefined
          ? event.clipboardData || (event.nativeEvent !== undefined && event.nativeEvent !== null ? event.nativeEvent.clipboardData : undefined)
          : undefined
        if (clipboard === null || clipboard === undefined) return
        var files = []
        var items = clipboard.items
        if (items !== null && items !== undefined && items.length > 0) {
          for (var index = 0; index < items.length; index += 1) {
            var item = items[index]
            if (item === null || item === undefined || item.kind !== 'file') continue
            if (String(item.type || '').toLowerCase().indexOf('image/') !== 0) continue
            var file = typeof item.getAsFile === 'function' ? item.getAsFile() : null
            if (file !== null && file !== undefined) files.push(file)
          }
        }
        if (files.length === 0) return
        if (typeof event.preventDefault === 'function') event.preventDefault()
        addFormImages(files)
      }

      /**
       * 翻转一条任务的收起状态。
       * · 主面板(进行中 / 挂起):沿用原来的 localStorage 记忆(刷新/切页签后保持);
       * · 历史(完成)任务:默认折叠,点开只记在本页内存里,刷新回默认。
       * @param {object} task 任务视图。
       * @returns {void}
       */
      function toggleTask(task) {
        var taskId = task === null || task === undefined ? '' : String(task.id === undefined ? '' : task.id)
        if (isArchivedTask(task)) {
          setOpenOverrides(withEntry(openOverrides, 'task:' + taskId, openOverrides['task:' + taskId] !== true))
          return
        }
        var next = toggleCollapsed(collapsed, taskId)
        writeCollapsed(sessionId, next)
        setCollapsed({ sessionId: sessionId, map: next })
      }

      /**
       * 一条任务当前是否展开:
       * · 历史(完成)默认折叠,只有本页点开过才展开;
       * · 主面板(进行中 / 挂起)默认展开,除非它在本会话的收起记忆里。
       * @param {object} task 任务视图。
       * @returns {boolean} true = 展开。
       */
      function isExpanded(task) {
        var id = task === null || task === undefined ? '' : String(task.id === undefined ? '' : task.id)
        if (isArchivedTask(task)) return openOverrides['task:' + id] === true
        return collapsed === null || collapsed === undefined || collapsed[id] !== true
      }

      /**
       * 进行中任务里,状态为「完成」的子任务默认折叠(点开后显示产物 / 决策项 / 挂起原因)。
       * 归档任务整张卡默认折叠,展开后不再二次折叠子任务。
       * @param {object} task 所属任务。
       * @param {object} subtask 子任务。
       * @returns {boolean} true = 折叠。
       */
      function isSubtaskCollapsed(task, subtask) {
        if (task === null || task === undefined || task.status !== 'doing') return false
        if (subtask === null || subtask === undefined || subtask.status !== 'done') return false
        var key = 'sub:' + String(task.id || '') + '/' + String(subtask.id || '')
        return openOverrides[key] !== true
      }

      /**
       * 进行中任务里,模型标「作废」的决策项默认折叠(点开后显示结论 / 背景)。
       * @param {object} task 所属任务。
       * @param {object} decision 待决策项。
       * @returns {boolean} true = 折叠。
       */
      function isDecisionCollapsed(task, decision) {
        if (task === null || task === undefined || task.status !== 'doing') return false
        if (isObsoleteDecision(decision) !== true) return false
        return openOverrides['dec:' + String(decision.id || '')] !== true
      }

      /**
       * 翻转一个本地展开覆盖键(自动折叠项用;不写 localStorage)。
       * @param {string} key 'task:<id>' / 'sub:<taskId>/<subtaskId>' / 'dec:<decisionId>'。
       * @returns {void}
       */
      function toggleOpen(key) {
        setOpenOverrides(withEntry(openOverrides, key, openOverrides[key] !== true))
      }

      /**
       * 改一份按任务 id 索引的表(不就地修改 state 对象)。
       * @param {object} table 旧表。
       * @param {string} key 键。
       * @param {unknown} value 新值。
       * @returns {object} 新表。
       */
      function withEntry(table, key, value) {
        var next = {}
        if (table !== null && table !== undefined) {
          for (var entryKey in table) {
            if (Object.prototype.hasOwnProperty.call(table, entryKey)) next[entryKey] = table[entryKey]
          }
        }
        next[key] = value
        return next
      }

      /**
       * 展开 / 收起一条待决策项的背景说明(第十三轮;键 = detail:<decisionId>)。
       * @param {string} key 带前缀的键。
       * @returns {void} 只改本地 state,不改看板数据。
       */
      function toggleDetail(key) {
        setExpandedDetails(withEntry(expandedDetails, key, expandedDetails[key] !== true))
      }

      /**
       * 删一份按任务 id 索引的表里的一格。
       * @param {object} table 旧表。
       * @param {string} key 键。
       * @returns {object} 新表。
       */
      function withoutEntry(table, key) {
        var next = {}
        if (table !== null && table !== undefined) {
          for (var entryKey in table) {
            if (Object.prototype.hasOwnProperty.call(table, entryKey) && entryKey !== key) next[entryKey] = table[entryKey]
          }
        }
        return next
      }

      /**
       * 提交新建表单:成功后清空表单并收起。
       * @returns {void}
       */
      function submitCreate() {
        if (pending === true) return
        // 第十八轮:输入框里的是**全文**(不限长度),不再是标题。
        // 空值仍要拦(否则会建出一条没有任何内容的空任务)。
        var detail = typeof formTitle === 'string' ? formTitle.trim() : ''
        if (detail.length === 0) {
          setError('先写点内容再创建(标题会由模型根据这段内容生成)')
          return
        }
        setPending(true)
        setError('')
        // 第八轮:先把图逐张传进宿主 attachments store,拿到引用后再写任务;
        // 任何一张失败就整体不提交(表单与缩略图都留着,人不用重贴)。
        var pendingImages = formImages.slice()
        uploadImages(pendingImages, sessionId).then(function (uploaded) {
          if (uploaded.ok !== true) {
            setPending(false)
            setError(uploaded.error || '上传图片失败')
            return null
          }
          return createTask(sessionId, { detail: detail, subtasks: form.subtasks, images: uploaded.attachments }).then(function (result) {
            setPending(false)
            if (result.ok !== true) {
              setError(result.error || '写入失败')
              return
            }
            // 旧宿主半身会静默丢掉 images —— 贴了图却没回来,必须说清楚而不是当成功
            if (pendingImages.length > 0 && result.task !== undefined && result.task !== null
              && (!Array.isArray(result.task.images) || result.task.images.length < pendingImages.length)) {
              setError('图片没存进任务:宿主半身可能还是旧版本(改完要重启 DSH 才生效),任务本身已写入')
            }
            // 第十八轮:回执用宿主回来的标题(本地截取或已生成的短标题都可能),不再回显用户的输入全文
            var shownTitle = result.task !== undefined && result.task !== null && typeof result.task.title === 'string'
              ? result.task.title
              : ''
            if (result.duplicate === true) setFlash('内容没变,没有新建')
            else if (result.action === 'updated') setFlash('同一件事,已补进已有任务「' + shownTitle + '」')
            else if (result.titlePending === true) {
              setFlash('已新建任务,标题生成中…' + (pendingImages.length > 0 ? '(带 ' + pendingImages.length + ' 张图)' : ''))
            } else setFlash('已新建任务「' + shownTitle + '」' + (pendingImages.length > 0 ? '(带 ' + pendingImages.length + ' 张图)' : ''))
            for (var index = 0; index < pendingImages.length; index += 1) releaseImageUrl(pendingImages[index].url)
            setFormImages([])
            setLightbox(null)
            // 提交成功(含重复/补进已有任务)就清草稿:下次打开是干净的新建表单
            clearDraft(sessionId)
            setFormState(emptyForm(sessionId))
            // 新任务是 doing,切回主面板,否则在历史分页里看不到刚建的任务
            choosePanel('active')
          })
        })
      }

      /**
       * 提交一条待决策项的回答:点选项时 conclusion=选项 label、optionValue=选项 value;否则用输入框。
       *
       * 2026-12-13:选项行的末尾那个固定项「由模型决定」也走这里 —— 它的 option.value 是哨兵
       * MODEL_DECIDES_VALUE,label 是「由模型决定」;但 conclusion 不是这个 label,而是
       * MODEL_DECIDES_CONCLUSION(整句说明「用户选择让模型定这一项,由模型自行拍板」),
       * 因为宿主原样把 conclusion 存进数据、原样写进发给模型的 notice —— 模型必须一眼看出这是交给它定。
       * 哨兵值只作为 machine-readable 标记一起发出(宿主当前不分支,改了也不影响结论的落地方式)。
       *
       * @param {object} task 所属任务。
       * @param {object} decision 待决策项。
       * @param {{label: string, value: string}} [option] 用户点的选项(含固定项「由模型决定」)。
       * @returns {void}
       */
      function submitAnswer(task, decision, option) {
        if (pending === true) return
        var key = String(decision && decision.id ? decision.id : '')
        var chosen = option !== null && option !== undefined && typeof option.label === 'string' ? option : undefined
        // 点的是那个固定项 ⇒ 结论换成整句说明(不是「由模型决定」四个字),模型才读得懂
        var delegated = chosen !== undefined && typeof chosen.value === 'string' && chosen.value === MODEL_DECIDES_VALUE
        var typed = answers && typeof answers[key] === 'string' ? answers[key].trim() : ''
        var conclusion = delegated ? MODEL_DECIDES_CONCLUSION : (chosen !== undefined ? chosen.label : typed)
        if (conclusion.length === 0) {
          setError('先写下结论,或点一个选项')
          return
        }
        setPending(true)
        setError('')
        setFlash('')
        var input = { taskId: task.id, decisionId: decision.id, conclusion: conclusion }
        if (chosen !== undefined && typeof chosen.value === 'string') input.optionValue = chosen.value
        answerDecision(sessionId, input).then(function (result) {
          setPending(false)
          if (result.ok !== true) {
            setError(result.error || '写入失败')
            return
          }
          if (result.duplicate === true) {
            setFlash('这条已经答过了,没有重复发送')
          } else if (delegated === true) {
            // 交给模型这一路有自己的回执:别让用户以为他刚选了一个叫「由模型决定」的选项
            // 措辞按「用户主动选了让模型定」来写(不是退让/放弃):先说你选的那一项,再说模型接下来干什么
            setFlash(result.delivered === true
              ? (result.immediate === true
                ? '已按你的选择交给模型:下一轮它自己拍板这一项'
                : '已按你的选择交给模型;当前这轮结束后它接着定')
              : '已按你的选择交给模型;会话没有活跃模型,下一次对话时它会看到')
          } else if (result.delivered === true) {
            setFlash(result.immediate === true
              ? '已发送到对话,模型会立刻接着处理'
              : '已直接发到对话;当前这轮结束后模型接着处理')
          } else {
            setFlash('已记下;会话没有活跃模型,下一次对话时会看到')
          }
          setAnswers(withoutEntry(answers, key))
        })
      }

      /**
       * 提交「进行中 / 已完成」卡片底部输入框:新子任务,或给选中的子任务补一句说明。
       * 宿主 appendUserLine 对任意状态任务都支持:新建一条 doing 子任务;任务本来就 doing 时状态不变。
       * @param {object} task 任务视图。
       * @returns {void}
       */
      function submitAppend(task) {
        if (pending === true) return
        var taskId = String(task && task.id ? task.id : '')
        var text = appendDrafts && typeof appendDrafts[taskId] === 'string' ? appendDrafts[taskId].trim() : ''
        if (text.length === 0) {
          setError('先写一句话')
          return
        }
        var target = appendTargets && typeof appendTargets[taskId] === 'string' ? appendTargets[taskId] : ''
        setPending(true)
        setError('')
        setFlash('')
        appendLine(sessionId, { taskId: taskId, text: text, subtaskId: target }).then(function (result) {
          setPending(false)
          if (result.ok !== true) {
            setError(result.error || '写入失败')
            return
          }
          // 旧宿主可能没有 reopened:用提交前的任务状态兜底,避免 doing 任务也被说成"回到进行中"
          var reopened = result.reopened === undefined
            ? task !== null && task !== undefined && task.status !== 'doing'
            : result.reopened === true
          var reopenText = reopened ? ',任务回到进行中' : ''
          setFlash((result.created === true
            ? '已追加一条「进行中」子任务'
            : '已给这条子任务补了一句说明') + reopenText)
          setAppendDrafts(withoutEntry(appendDrafts, taskId))
          setAppendTargets(withoutEntry(appendTargets, taskId))
          resetAppendInput(taskId)
          // 历史分页里追加已完成任务:宿主会把它推回 doing,自动切回主面板让用户看到它
          if (reopened) choosePanel('active')
        })
      }

      /**
       * 页面「归档」第一步(2026-11-30;原名「标完成」)。
       *
       * 两条路:
       *   · 没有 blocker(子任务全 done、决策项全定)→ 一键直接归档,不多弹一次确认;
       *   · 有 blocker → 只进确认态(发 0 个请求,照「删除」那套),用户点「仍要归档」才走 submitArchive(true)。
       * 判据与宿主 completionBlocker 同口径(见 archiveBlockerOf) —— 页面先拦一道,只为省一次被拒的往返。
       * @param {object} task 任务视图。
       * @returns {void}
       */
      function submitComplete(task) {
        if (pending === true) return
        var taskId = String(task && task.id ? task.id : '')
        if (taskId.length === 0) return
        if (archiveBlockerOf(task).total > 0) {
          setArchiveConfirm(taskId)
          return
        }
        submitArchive(task, false)
      }

      /**
       * 页面「归档」第二步(真正的写):force = 用户已确认越过完成闸门。
       * 失败时显示宿主原因,不改本地状态;成功才收起确认态。
       * @param {object} task 任务视图。
       * @param {boolean} force 是否带 force:true(只在用户点过确认后为 true)。
       * @returns {void}
       */
      function submitArchive(task, force) {
        if (pending === true) return
        var taskId = String(task && task.id ? task.id : '')
        if (taskId.length === 0) return
        setPending(true)
        setError('')
        setFlash('')
        completeTask(sessionId, taskId, force === true).then(function (result) {
          setPending(false)
          if (result.ok !== true) {
            setError(result.error || '归档失败')
            return
          }
          setArchiveConfirm('')
          setFlash((result.forced === true ? '已归档(越过完成闸门)「' : '已归档「') + String(task.title || '') + '」')
        })
      }

      /**
       * 页面「删除」的第二步:宿主移除任务并 commit;成功才收起确认态。
       * @param {object} task 任务视图。
       * @returns {void}
       */
      function submitDelete(task) {
        if (pending === true) return
        var taskId = String(task && task.id ? task.id : '')
        if (taskId.length === 0) return
        setPending(true)
        setError('')
        setFlash('')
        deleteTask(sessionId, taskId).then(function (result) {
          setPending(false)
          if (result.ok !== true) {
            setError(result.error || '删除失败')
            return
          }
          setDeleteConfirm('')
          setFlash('已删除任务「' + String(task.title || '') + '」')
        })
      }

      /**
       * 切一档筛选并写回浏览器本地(刷新/切页签后保持)。
       * @param {string} key 'all' / 'user' / 'model'。
       * @returns {void}
       */
      function chooseFilter(key) {
        var next = normalizeFilter(key)
        writeFilter(sessionId, next)
        setFilterState({ sessionId: sessionId, key: next })
      }

      /**
       * 切主面板 / 历史分页。只改前端 display,不发请求、不写 localStorage。
       * @param {string} key 'active' 或 'history'。
       * @returns {void}
       */
      function choosePanel(key) {
        var next = key === 'history' ? 'history' : 'active'
        if (next === panel) return
        setPanelState({ sessionId: sessionId, key: next })
      }

      /**
       * 一条任务/子任务的挂起层键(任务级 't:<id>',子任务级 't:<id>/s:<id>')。
       * @param {object} task 任务视图。
       * @param {object} [subtask] 子任务视图(不给 = 任务级)。
       * @returns {string} 键。
       */
      function shelveKeyOf(task, subtask) {
        var taskId = String(task && task.id ? task.id : '')
        if (subtask === null || subtask === undefined) return 't:' + taskId
        return 't:' + taskId + '/s:' + String(subtask.id === undefined ? '' : subtask.id)
      }

      /**
       * 开/关挂起输入层(同时只开一层;换目标时把上一条的本地错误清掉)。
       * @param {object} task 任务视图。
       * @param {object} [subtask] 子任务视图(不给 = 任务级)。
       * @returns {void}
       */
      function openShelve(task, subtask) {
        var key = shelveKeyOf(task, subtask)
        setShelveError('')
        setShelveOpen(shelveOpen === key ? '' : key)
      }

      /**
       * 提交人侧挂起:理由必填(本地先按同一口径挡一次),成功后清草稿并收起输入层。
       * @param {object} task 任务视图。
       * @param {object} [subtask] 子任务视图(不给 = 任务级)。
       * @returns {void}
       */
      function submitShelve(task, subtask) {
        if (pending === true) return
        var key = shelveKeyOf(task, subtask)
        var draft = shelveDrafts && typeof shelveDrafts[key] === 'string' ? shelveDrafts[key] : ''
        var problem = shelveReasonProblem(draft)
        if (problem.length > 0) {
          setShelveError(problem)
          return
        }
        setPending(true)
        setError('')
        setFlash('')
        setShelveError('')
        var input = { taskId: String(task && task.id ? task.id : ''), reason: draft.trim() }
        if (subtask !== null && subtask !== undefined) input.subtaskId = String(subtask.id === undefined ? '' : subtask.id)
        shelveEntry(sessionId, input).then(function (result) {
          setPending(false)
          if (result.ok !== true) {
            setShelveError(result.error || '挂起失败')
            return
          }
          setFlash(result.kind === 'subtask' ? '已挂起这条子任务,理由已记录' : '已挂起这个任务,理由已记录')
          setShelveOpen('')
          setShelveDrafts(withoutEntry(shelveDrafts, key))
        })
      }

      /**
       * 复制一条产物路径(剪贴板不可用时提示手选,不报错)。
       * @param {string} path 路径。
       * @returns {void}
       */
      function copyArtifact(path) {
        copyText(path).then(function (ok) {
          setFlash(ok === true ? '已复制路径:' + path : '复制失败(浏览器没给剪贴板权限):路径可直接选中复制')
        })
      }

      /**
       * 一条待决策项(已定显示结论;未定给选项按钮 + 输入框 + 「定了」)。
       *
       * 第十三轮:决策项带可选 detail(背景)时,在问句下面多渲染一整行背景 + 展开按钮;
       * 这块自带 flex-basis 100%,与选项/作答行分开换行,互不挤压。没有 detail 时结构不变。
       *
       * @param {object} task 所属任务。
       * @param {object} decision 待决策项(可带 detail)。
       * @returns {object} React 元素。
       */
      function decisionItem(task, decision) {
        var key = String(decision && decision.id ? decision.id : '')
        var settled = decision !== null && decision !== undefined && decision.status === 'settled'
        // 第九轮:已定项区分来源 —— 用户作答 = 「已定」;模型判定已作废 = 「模型作废」(橙色,结论里也带前缀)
        var settledBy = decision !== null && decision !== undefined && decision.settledBy === 'model'
          ? 'model'
          : decision !== null && decision !== undefined && decision.settledBy === 'user' ? 'user' : ''
        var modelSettled = settledBy === 'model'
        var markText = modelSettled ? DECISION_LABELS.modelSettled : (DECISION_LABELS[decision && decision.status] || DECISION_LABELS.open)
        var settledStyle = modelSettled ? S.conclusionModel : S.conclusion
        var options = decision !== null && decision !== undefined && Array.isArray(decision.options) ? decision.options : []
        // 第十三轮:背景说明(宿主可选字段;旧记录没有 → 空串 → 整块不渲染,卡片与以前一模一样)
        var detail = decision !== null && decision !== undefined && typeof decision.detail === 'string' ? decision.detail : ''
        var detailKey = 'detail:' + key
        var detailOpen = expandedDetails !== null && expandedDetails !== undefined && expandedDetails[detailKey] === true
        // 折叠阈值按字符数(90 字 ≈ 3 行);含换行的(模型自己分了段)一律给展开按钮
        var detailFoldable = detail.length > 90 || detail.indexOf('\n') >= 0
        // 第十七轮:进行中任务里「模型作废」的决策项默认折叠成一行(标记 + 问句);
        // 点「展开」才显示结论 / 背景,避免一串作废项把卡片撑得很长。
        var collapsed = isDecisionCollapsed(task, decision)
        var foldToggle = modelSettled
          ? h('button', {
            key: 'fold',
            type: 'button',
            style: S.decisionToggle,
            'data-decision-toggle': collapsed ? 'expand' : 'collapse',
            onClick: function () { toggleOpen('dec:' + key) },
          }, collapsed ? '展开' : '收起')
          : null
        var detailBlock = detail.length === 0 ? null : h('div', {
          key: 'detail',
          style: S.decisionDetail,
          'data-decision-detail': key,
          'data-decision-detail-open': detailOpen ? 'true' : 'false',
        }, [
          h('span', {
            key: 'detail-text',
            style: detailOpen ? null : (settled ? S.decisionDetailClampSettled : S.decisionDetailClamp),
            title: detailOpen ? undefined : detail,
          }, detail),
          detailFoldable === true
            ? h('button', {
              key: 'detail-toggle',
              type: 'button',
              style: S.decisionDetailToggle,
              'data-decision-detail-toggle': detailOpen ? 'collapse' : 'expand',
              onClick: function () { toggleDetail(detailKey) },
            }, detailOpen ? '收起背景' : '展开背景')
            : null,
        ])
        // 2026-12-13:选项行 = 数据里的选项(**原样、不追加进数据**)+ 末尾那个固定的「由模型决定」。
        // 只有未定项会走到这里(已定 / 已作废走下面 settled 那条分支,不渲染选项),所以不用另判状态。
        // 末尾固定项用独立属性 data-decision-option-model 标出(它不属于数据里的选项),并永远 push 在最后。
        var optionNodes = options.map(function (option, optionIndex) {
          var label = String(option && option.label ? option.label : '')
          var value = String(option && option.value !== undefined ? option.value : label)
          return h('button', {
            key: 'option-' + optionIndex,
            type: 'button',
            style: S.option,
            disabled: pending === true,
            'data-decision-option': value,
            onClick: function () { submitAnswer(task, decision, option) },
          }, label)
        })
        if (hasModelDecidesOption(options) !== true) {
          optionNodes.push(h('button', {
            key: 'option-model-decides',
            type: 'button',
            style: S.optionModel,
            disabled: pending === true,
            title: '选这一项 = 让模型来定:作答成「由模型决定」,下一轮由模型自己拍板',
            'data-decision-option-model': MODEL_DECIDES_VALUE,
            onClick: function () {
              submitAnswer(task, decision, { label: MODEL_DECIDES_LABEL, value: MODEL_DECIDES_VALUE })
            },
          }, MODEL_DECIDES_LABEL))
        }
        var optionButtons = h('span', { key: 'options', style: S.optionRow }, optionNodes)
        var collapsedChildren = [
          h('span', { key: 'mark', style: settled ? settledStyle : S.muted, 'data-decision-mark': settledBy || 'open' }, markText),
          h('span', { key: 'text', style: S.decisionText }, String(decision && decision.text ? decision.text : '')),
          foldToggle,
        ]
        if (collapsed) {
          // 折叠态:只留「模型作废 + 问句 + 展开」,结论与背景都收起来
          return h('li', {
            key: 'dec-' + key,
            style: S.decision,
            'data-decision-id': key,
            'data-decision-status': settled ? 'settled' : 'open',
            'data-decision-settled-by': settledBy,
            'data-decision-expanded': '0',
          }, collapsedChildren)
        }
        return h('li', {
          key: 'dec-' + key,
          style: S.decision,
          'data-decision-id': key,
          'data-decision-status': settled ? 'settled' : 'open',
          // settledBy 仍按数据来(user = 用户作答;这是用户点「由模型决定」答出来的,不是模型作废)
          'data-decision-settled-by': settledBy,
          // 2026-12-13:另标一个「这条是交给模型定的」,排障与单测据此区分两种已定,不改上面的口径
          'data-decision-delegated': isModelDecidesConclusion(decision && decision.conclusion) ? '1' : undefined,
          'data-decision-expanded': modelSettled ? '1' : undefined,
        }, [
          h('span', { key: 'mark', style: settled ? settledStyle : S.muted, 'data-decision-mark': settledBy || 'open' }, markText),
          h('span', { key: 'text', style: S.decisionText }, String(decision && decision.text ? decision.text : '')),
          settled
            ? h('span', { key: 'conclusion', style: settledStyle, 'data-decision-conclusion': settledBy || 'legacy' }, '→ ' + String(decision.conclusion || '(未填结论)'))
            : h('span', { key: 'answer', style: S.answerBox }, [
              optionButtons,
              h('input', {
                key: 'input',
                style: S.input,
                placeholder: options.length > 0 ? '或自己写结论…' : '写下结论…',
                value: answers && typeof answers[key] === 'string' ? answers[key] : '',
                onChange: function (event) {
                  setAnswers(withEntry(answers, key, event && event.target ? event.target.value : ''))
                },
              }),
              h('button', {
                key: 'settle',
                type: 'button',
                style: S.primary,
                disabled: pending === true,
                onClick: function () { submitAnswer(task, decision) },
              }, '定了'),
            ]),
          detailBlock,
          foldToggle,
        ])
      }

      /**
       * 「等你 / 等模型」徽标(第七轮①):任务行给整张卡的并集,子任务行给它自己那档。
       * 只显示、不改任何数据;等你优先排在前面。
       * @param {'task'|'subtask'} scope 行类型(决定 data 属性名)。
       * @param {object} task 任务视图。
       * @param {object} [subtask] 子任务视图(scope='subtask' 时给)。
       * @returns {Array<object>} 徽标元素(可能为空)。
       */
      function waiterBadges(scope, task, subtask) {
        var set
        if (scope === 'subtask') {
          var own = waiterOfSubtask(task, subtask)
          set = { user: own === 'user', model: own === 'model' }
        } else {
          set = waiterSetOfTask(task)
        }
        var attr = scope === 'subtask' ? 'data-subtask-waiter' : 'data-task-waiter'
        var nodes = []
        if (set.user === true) {
          var userProps = { key: 'waiter-user', style: mergeStyle(S.waiterBadge, S.waiterBadgeUser), title: '有未答的待决策项,在等你拍板' }
          userProps[attr] = 'user'
          nodes.push(h('span', userProps, WAITER_LABELS.user))
        }
        if (set.model === true) {
          var modelProps = { key: 'waiter-model', style: mergeStyle(S.waiterBadge, S.waiterBadgeModel), title: '没有未答项,等模型继续做' }
          modelProps[attr] = 'model'
          nodes.push(h('span', modelProps, WAITER_LABELS.model))
        }
        return nodes
      }

      /**
       * 一条 doing 任务/子任务上的「挂起」按钮(第七轮④;非 doing 不渲染)。
       * @param {'task'|'subtask'} scope 行类型。
       * @param {object} task 任务视图。
       * @param {object} [subtask] 子任务视图。
       * @returns {object|null} 按钮元素或 null。
       */
      function shelveButton(scope, task, subtask) {
        var status = scope === 'subtask'
          ? (subtask !== null && subtask !== undefined ? subtask.status : '')
          : (task !== null && task !== undefined ? task.status : '')
        if (status !== 'doing') return null
        var key = shelveKeyOf(task, subtask)
        var props = {
          key: 'shelve',
          type: 'button',
          style: S.button,
          disabled: pending === true,
          title: '挂起这条(必须给理由);页面只能挂起,不能改回进行中或改完成',
          onClick: function (event) {
            if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation()
            openShelve(task, subtask)
          },
        }
        props[scope === 'subtask' ? 'data-subtask-shelve' : 'data-task-shelve'] = scope === 'subtask'
          ? String(subtask.id === undefined ? '' : subtask.id)
          : String(task.id === undefined ? '' : task.id)
        return h('button', props, shelveOpen === key ? '取消挂起' : '挂起')
      }

      /**
       * 人侧挂起的输入层(第七轮④):理由必填、至少 4 个字符;确认后 POST op:'shelve'。
       * @param {object} task 任务视图。
       * @param {object} [subtask] 子任务视图(不给 = 任务级)。
       * @returns {object|null} 输入层或 null(没打开时)。
       */
      function shelvePanel(task, subtask) {
        var key = shelveKeyOf(task, subtask)
        if (shelveOpen !== key) return null
        var draft = shelveDrafts && typeof shelveDrafts[key] === 'string' ? shelveDrafts[key] : ''
        var target = subtask === null || subtask === undefined
          ? '任务「' + String(task && task.title ? task.title : '') + '」'
          : '子任务「' + String(subtask.line === undefined ? '' : subtask.line) + '」'
        return h('div', { key: 'shelve-box', style: S.shelveBox, 'data-shelve-form': key }, [
          h('span', { key: 'title', style: S.shelveTitle }, '挂起 ' + target + ' —— 理由必填,至少 ' + SHELVE_MIN_CHARS + ' 个字'),
          h('textarea', {
            key: 'input',
            style: S.textarea,
            'data-shelve-input': key,
            placeholder: '为什么挂起?例:依赖的上游功能未发布',
            value: draft,
            onChange: function (event) {
              setShelveDrafts(withEntry(shelveDrafts, key, event && event.target ? event.target.value : ''))
            },
          }),
          shelveError.length > 0
            ? h('span', { key: 'error', style: S.shelveError, 'data-shelve-error': key }, shelveError)
            : null,
          h('div', { key: 'actions', style: S.shelveActions }, [
            h('button', {
              key: 'confirm',
              type: 'button',
              style: S.primary,
              disabled: pending === true,
              'data-shelve-confirm': key,
              onClick: function () { submitShelve(task, subtask) },
            }, '确认挂起'),
            h('button', {
              key: 'cancel',
              type: 'button',
              style: S.button,
              'data-shelve-cancel': key,
              onClick: function () {
                setShelveError('')
                setShelveOpen('')
              },
            }, '取消'),
          ]),
        ])
      }

      /**
       * 一条子任务的「产物」清单(第七轮③):路径等宽字体、点一下即复制;不做行级 diff。
       * @param {object} subtask 子任务视图。
       * @returns {object|null} 清单块或 null(没有产物时)。
       */
      function artifactsBlock(subtask) {
        var list = artifactListOf(subtask)
        if (list.length === 0) return null
        var subtaskId = String(subtask.id === undefined ? '' : subtask.id)
        return h('div', { key: 'artifacts', style: S.artifacts, 'data-subtask-artifacts': subtaskId }, [
          h('span', { key: 'label', style: S.artifactsLabel }, '产物'),
          h('ul', { key: 'list', style: S.artifactList }, list.map(function (artifact, position) {
            return h('li', { key: 'artifact-' + position, style: S.artifactItem }, [
              h('span', {
                key: 'path',
                style: S.artifactPath,
                title: '点一下复制路径:' + artifact.path,
                role: 'button',
                tabIndex: 0,
                'data-artifact-path': artifact.path,
                onClick: function () { copyArtifact(artifact.path) },
              }, artifact.path),
              artifact.note.length > 0
                ? h('span', { key: 'note', style: S.artifactNote }, artifact.note)
                : null,
              h('button', {
                key: 'copy',
                type: 'button',
                style: S.artifactCopy,
                'data-artifact-copy': artifact.path,
                onClick: function () { copyArtifact(artifact.path) },
              }, '复制'),
            ])
          })),
        ])
      }

      /**
       * 一条任务的详情块:逐条子任务(状态 + 一句话),**在它下面缩进**显示它自己的待决策项
       * (未答给选项按钮 + 输入框,已答显示结论)。状态只读显示,**没有任何改状态的按钮**。
       *
       * 第五轮:任务头部只给汇总计数,详情里不再单列决策项(也没有"任务级"那一块);万一遇到没挂子任务的
       * 脏数据(老 bundle 写进来的),单独一行灰字兜底,不丢内容。
       *
       * @param {object} task 任务视图。
       * @returns {object} React 元素。
       */
      function detailOf(task) {
        // 第二十一轮:渲染顺序 = 显示顺序(待回答 → 进行中 → 挂起 → 完成,组内新的在上);
        // 只排这一份渲染清单,不动 task.subtasks —— 下面的 #n 编号、决策项归属与索引都还按原顺序。
        var subtasks = Array.isArray(task.subtasks) ? orderSubtasks(task) : []
        // 第十八轮:新建任务时写的全文(模型建的任务没有这段,为空串)
        var detailText = task !== null && task !== undefined && typeof task.detail === 'string' ? task.detail : ''
        var decisions = Array.isArray(task.decisions) ? task.decisions : []
        // 第六轮:挂起条目把理由显示出来(decision 类翻成它指向的那条待决策项原文);
        // 拿不到理由(旧 bundle / 脏数据)也要显示一行"未填原因",不能让挂起条目看起来毫无理由
        var taskSuspend = task !== null && task !== undefined && task.status === 'suspended'
          ? suspendTextOf(task, task.suspend) || SUSPEND_FALLBACK
          : ''
        var known = {}
        for (var knownIndex = 0; knownIndex < subtasks.length; knownIndex += 1) {
          known[String(subtasks[knownIndex] && subtasks[knownIndex].id ? subtasks[knownIndex].id : '')] = true
        }
        var bySubtask = {}
        var orphan = []
        for (var index = 0; index < decisions.length; index += 1) {
          var decision = decisions[index]
          var owner = decision && typeof decision.subtaskId === 'string' ? decision.subtaskId : ''
          if (owner.length > 0 && known[owner] === true) {
            if (bySubtask[owner] === undefined) bySubtask[owner] = []
            bySubtask[owner].push(decision)
          } else {
            orphan.push(decision)
          }
        }
        // 第二十三轮:没挂上已知子任务的脏数据也按同一套显示顺序排(未定在前、已定在后,组内原序)
        orphan = orderDecisions(orphan)
        var subtaskItems = subtasks.map(function (subtask, position) {
          var subtaskId = String(subtask && subtask.id ? subtask.id : 'st-' + position)
          // 第二十三轮:这条子任务下的待决策项按显示顺序 = 未定 → 已定(组内原序),
          // 与宿主 board.js 的 orderDecisions 同一口径(工具输出 taskboard_list 也是这个顺序)
          var attached = orderDecisions(bySubtask[subtaskId] || [])
          var subtaskSuspend = subtask !== null && subtask !== undefined && subtask.status === 'suspended'
            ? suspendTextOf(task, subtask.suspend) || SUSPEND_FALLBACK
            : ''
          // 第十七轮:进行中任务里「完成」子任务默认折叠;点「展开」才显示产物 / 决策项 / 挂起原因。
          // 归档任务整张卡默认折叠,展开后不再二次折叠子任务(否则点开也看不到内容)。
          var foldable = task !== null && task !== undefined && task.status === 'doing'
            && subtask !== null && subtask !== undefined && subtask.status === 'done'
          var folded = isSubtaskCollapsed(task, subtask)
          var rowToggle = foldable
            ? h('button', {
              key: 'fold',
              type: 'button',
              style: S.decisionToggle,
              'data-subtask-toggle': subtaskId,
              onClick: function () { toggleOpen('sub:' + String(task.id || '') + '/' + subtaskId) },
            }, folded ? '展开' : '收起')
            : null
          var hiddenHint = folded && attached.length > 0
            ? h('span', { key: 'hidden-count', style: S.muted }, '含 ' + attached.length + ' 项待决策')
            : null
          return h('li', {
            key: 'st-' + subtaskId,
            style: S.subtaskBlock,
            'data-subtask-id': subtaskId,
            'data-subtask-status': String(subtask && subtask.status ? subtask.status : 'doing'),
            'data-subtask-expanded': foldable ? (folded ? '0' : '1') : undefined,
          }, [
            h('div', { key: 'row', style: S.subtaskRow }, [
              h('span', { key: 'pill', style: S.pill }, STATUS_LABELS[subtask && subtask.status] || STATUS_LABELS.doing),
              h('span', { key: 'line', style: S.subtaskLine }, String(subtask && subtask.line ? subtask.line : '')),
            ].concat(waiterBadges('subtask', task, subtask)).concat([shelveButton('subtask', task, subtask)]).concat(rowToggle === null ? [] : [rowToggle]).concat(hiddenHint === null ? [] : [hiddenHint])),
            folded
              ? null
              : subtaskSuspend.length > 0
                ? h('div', {
                  key: 'suspend',
                  style: S.suspendLine,
                  'data-subtask-suspend-reason': subtaskId,
                  'data-subtask-suspend-kind': suspendKindOf(subtask.suspend),
                }, '挂起原因:' + subtaskSuspend)
                : null,
            folded ? null : artifactsBlock(subtask),
            folded ? null : shelvePanel(task, subtask),
            folded || attached.length === 0
              ? null
              : h('ul', {
                key: 'decisions',
                style: S.subtaskDecisions,
                'data-subtask-decisions': subtaskId,
              }, attached.map(function (item) { return decisionItem(task, item) })),
          ])
        })
        var actionTaskId = String(task.id || '')
        var deleteArmed = deleteConfirm === actionTaskId
        // 2026-11-30:归档确认态 —— 只在"还有未完成项"时进入,文案照实报数(未答项 / 没完成的子任务)
        var archiveArmed = archiveConfirm === actionTaskId
        var archiveBlocker = archiveBlockerOf(task)
        var archiveArmedText = '还有 '
          + (archiveBlocker.open > 0 ? archiveBlocker.open + ' 项未定'
            + (archiveBlocker.unfinished > 0 ? '、' + archiveBlocker.unfinished + ' 条子任务没完成' : '')
            : archiveBlocker.unfinished + ' 条子任务没完成')
          + ',仍要归档吗?'
        var actions = h('div', { key: 'actions', style: S.taskActions, 'data-task-actions': actionTaskId }, [
          task.status !== 'done' && archiveArmed
            ? h('span', {
              key: 'archive-confirm-text',
              style: mergeStyle(S.muted, { color: TOKENS.warn }),
              'data-task-archive-confirm-text': actionTaskId,
            }, archiveArmedText)
            : null,
          task.status !== 'done' && archiveArmed
            ? h('button', {
              key: 'archive-confirm',
              type: 'button',
              style: mergeStyle(S.button, { color: TOKENS.warn, borderColor: TOKENS.warn }),
              disabled: pending === true,
              title: '越过完成闸门,把这条任务直接置为 done(未完成项保持原状)',
              'data-task-archive-confirm': actionTaskId,
              onClick: function () { submitArchive(task, true) },
            }, '仍要归档')
            : null,
          task.status !== 'done' && archiveArmed
            ? h('button', {
              key: 'archive-cancel',
              type: 'button',
              style: S.button,
              disabled: pending === true,
              'data-task-archive-cancel': actionTaskId,
              onClick: function () { setArchiveConfirm('') },
            }, '取消')
            : null,
          task.status !== 'done' && !archiveArmed
            ? h('button', {
              key: 'complete',
              type: 'button',
              style: S.button,
              disabled: pending === true,
              title: '把这条任务收进历史(置为 done);还有未完成项时会先问一次,确认后照样归档',
              'data-task-complete': actionTaskId,
              onClick: function () { submitComplete(task) },
            }, '归档')
            : null,
          deleteArmed
            ? h('span', { key: 'confirm-text', style: mergeStyle(S.muted, { color: TOKENS.warn }) }, '删除后不可恢复,确定?')
            : null,
          deleteArmed
            ? h('button', {
              key: 'delete-confirm',
              type: 'button',
              style: mergeStyle(S.button, { color: TOKENS.warn, borderColor: TOKENS.warn }),
              disabled: pending === true,
              'data-task-delete-confirm': actionTaskId,
              onClick: function () { submitDelete(task) },
            }, '确定删除')
            : h('button', {
              key: 'delete',
              type: 'button',
              style: mergeStyle(S.button, { color: TOKENS.warn, borderColor: TOKENS.warn }),
              disabled: pending === true,
              title: '从看板和存储里删除这条任务(不可恢复)',
              'data-task-delete': actionTaskId,
              onClick: function () { setDeleteConfirm(actionTaskId) },
            }, '删除'),
          deleteArmed
            ? h('button', {
              key: 'delete-cancel',
              type: 'button',
              style: S.button,
              disabled: pending === true,
              'data-task-delete-cancel': actionTaskId,
              onClick: function () { setDeleteConfirm('') },
            }, '取消')
            : null,
        ])
        return h('div', { style: S.detail, 'data-task-detail': String(task.id) }, [
          h('div', { key: 'status-label', style: S.sectionLabel, 'data-task-state-readonly': String(task.id) },
            '状态:' + (STATUS_LABELS[task.status] || STATUS_LABELS.doing) + ' · 页面上叫「归档」'
            + (isVoidedSuspendTask(task) ? ' · 挂起理由已失效(归入历史)' : '') + '(由模型设置)'),
          actions,
          taskSuspend.length > 0
            ? h('div', {
              key: 'suspend',
              style: S.suspendLine,
              'data-task-suspend-reason': String(task.id),
              'data-task-suspend-kind': suspendKindOf(task.suspend),
            }, '挂起原因:' + taskSuspend)
            : null,
          // 第十八轮:展开后能看到用户写的**全文**(标题只是模型起的短名字,原文在这里)。
          // 默认展开、不折叠:长度不设限,靠 break-word 换行;卡片本来就可以很长。
          detailText.length > 0
            ? h('div', { key: 'detail-label', style: S.sectionLabel }, '原文(新建时写的全文)')
            : null,
          detailText.length > 0
            ? h('div', {
              key: 'detail-text',
              style: S.taskDetail,
              'data-task-detail-text': String(task.id),
            }, detailText)
            : null,
          h('div', { key: 'subtasks-label', style: S.sectionLabel }, '子任务(待决策项挂在它下面)'),
          subtasks.length > 0
            ? h('ul', { key: 'subtasks', style: S.subtasks }, subtaskItems)
            : h('div', { key: 'subtasks-empty', style: S.muted }, '还没有子任务'),
          orphan.length > 0
            ? h('div', { key: 'orphan-label', style: S.sectionLabel }, '未挂子任务的待决策项(数据异常,下次写入会归位)')
            : null,
          orphan.length > 0
            ? h('ul', { key: 'orphan', style: S.subtaskDecisions, 'data-task-decisions-orphan': String(task.id) },
              orphan.map(function (item) { return decisionItem(task, item) }))
            : null,
        ])
      }

      /**
       * 「进行中 / 已完成」卡片底部的输入框:默认新增一条子任务;点一条子任务当目标就改成给它补说明。
       * 进行中任务只是新增一条 doing 子任务(状态不变);已完成任务由宿主顺带把任务回到进行中。
       * @param {object} task 任务视图。
       * @returns {object} React 元素。
       */
      function appendBar(task) {
        var taskId = String(task && task.id ? task.id : '')
        var taskDoing = task !== null && task !== undefined && task.status === 'doing'
        var target = appendTargets && typeof appendTargets[taskId] === 'string' ? appendTargets[taskId] : ''
        var text = appendDrafts && typeof appendDrafts[taskId] === 'string' ? appendDrafts[taskId] : ''
        // 第二十一轮:目标 chip 也按显示顺序排(与上面详情里的子任务行同序),#n 用显示位次 ——
        // 这里的 #n 只是让人"照着卡片点",没有宿主侧语义(新建表单里的 #n 另有含义,见 parseDecisionLines)。
        var subtasks = Array.isArray(task.subtasks) ? orderSubtasks(task) : []
        var chips = [h('button', {
          key: 'target-new',
          type: 'button',
          style: target === '' ? S.chipActive : S.chip,
          'data-append-target': '',
          'data-append-target-active': target === '' ? '1' : '0',
          onClick: function () { setAppendTargets(withEntry(appendTargets, taskId, '')) },
        }, '新子任务')]
        for (var index = 0; index < subtasks.length; index += 1) {
          var subtask = subtasks[index]
          var subtaskId = String(subtask && subtask.id ? subtask.id : '')
          var label = '#' + (index + 1) + ' ' + String(subtask && subtask.line ? subtask.line : '')
          chips.push(h('button', {
            key: 'target-' + subtaskId,
            type: 'button',
            style: target === subtaskId ? S.chipActive : S.chip,
            'data-append-target': subtaskId,
            'data-append-target-active': target === subtaskId ? '1' : '0',
            title: '给这条子任务补一句说明',
            onClick: function () { setAppendTargets(withEntry(appendTargets, taskId, subtaskId)) },
          }, label.length > 24 ? label.slice(0, 24) + '…' : label))
        }
        return h('div', { key: 'append', style: S.appendBar, 'data-task-append': taskId }, [
          h('div', { key: 'targets', style: S.appendTargets }, chips),
          h('div', { key: 'entry', style: S.appendEntry }, [
            h('textarea', {
              key: 'input',
              rows: 1,
              style: S.appendTextarea,
              'data-append-input': taskId,
              placeholder: target === ''
                ? (taskDoing ? '追加一句话:新增一条「进行中」子任务(Enter 换行,Shift+Enter 提交)' : '追加一句话:变成一条「进行中」子任务,任务回到进行中(Enter 换行,Shift+Enter 提交)')
                : (taskDoing ? '给选中的子任务补一句说明(Enter 换行,Shift+Enter 提交)' : '给选中的子任务补一句说明(任务回到进行中;Enter 换行,Shift+Enter 提交)'),
              value: text,
              ref: function (node) {
                if (node === null || node === undefined) {
                  delete appendRefs.current[taskId]
                  return
                }
                appendRefs.current[taskId] = node
                autoGrowTextarea(node)
              },
              onChange: function (event) {
                var targetNode = event && event.target ? event.target : null
                setAppendDrafts(withEntry(appendDrafts, taskId, targetNode ? targetNode.value : ''))
                autoGrowTextarea(targetNode)
              },
              onKeyDown: function (event) {
                if (event !== null && event !== undefined && event.key === 'Enter' && event.shiftKey === true) {
                  if (typeof event.preventDefault === 'function') event.preventDefault()
                  submitAppend(task)
                }
              },
            }),
            h('button', {
              key: 'submit',
              type: 'button',
              style: S.primary,
              disabled: pending === true,
              'data-append-submit': taskId,
              onClick: function () { submitAppend(task) },
            }, '追加'),
          ]),
        ])
      }

      /**
       * 一张卡片上的图片条(第八轮):缩略图点开看原图;没有图返回 null(不占位)。
       * @param {object} task 任务视图。
       * @returns {object|null} React 元素或 null。
       */
      function taskImages(task) {
        var list = task !== null && task !== undefined && Array.isArray(task.images) ? task.images : []
        if (list.length === 0) return null
        return h('div', {
          key: 'images',
          style: S.cardImages,
          'data-task-images': String(task.id || ''),
          'data-task-image-count': String(list.length),
        }, list.map(function (image, index) {
          var url = imageUrlOf(image)
          // 2026-12-08:卡片缩略图从「跳新标签页」改成「站内灯箱看原图」,与创建表单的缩略图
          // 共用同一个灯箱(openCardLightbox → openLightbox → lightboxOverlay),不再各写一套。
          // 用原生 button:Enter / Space 由浏览器给出,不自己拦键;原图地址与缩略图是同一个 URL。
          return h('button', {
            key: 'image-' + index + '-' + String(image.attachmentId || ''),
            type: 'button',
            style: S.cardImageOpen,
            title: (image.name || '图片') + ' · ' + formatBytes(image.bytes) + ' · ' + String(image.width) + '×' + String(image.height) + ' · 点开看原图',
            'aria-label': '查看原图 ' + (image.name || '图片'),
            'data-task-image': String(image.attachmentId || ''),
            'data-task-image-open': String(index),
            'data-taskboard-thumb-affordance': '',
            onClick: function () { openCardLightbox(list, index) },
          }, h('img', {
            key: 'img',
            src: url,
            alt: image.name || '图片',
            loading: 'lazy',
            style: S.cardImage,
            'data-task-image-thumb': String(image.attachmentId || ''),
          }))
        }))
      }

      /**
       * 一条任务卡片:行 + 可展开的详情 + 已完成卡片底部的输入框。
       * 第十七轮:进行中默认展开;已完成 / 已归档默认折叠(点行展开,只在本页内存里记)。
       * @param {object} task 任务视图。
       * @param {number} index 序号。
       * @returns {object} React 元素。
       */
      function taskCard(task, index) {
        var summary = summarizeTask(task)
        var open = isExpanded(task)
        var foldedByDefault = isArchivedTask(task)
        var voidedSuspend = isVoidedSuspendTask(task)
        var done = task !== null && task !== undefined && task.status === 'done'
        // 第六轮:挂起任务在行上带一个理由徽标(完整原因在详情里)
        var taskSuspend = task !== null && task !== undefined && task.status === 'suspended'
          ? suspendTextOf(task, task.suspend) || SUSPEND_FALLBACK
          : ''
        // 2026-12-14:标题生成失败的原因(titleError)以前只进任务记录、页面不渲染,排障只能翻日志。
        // 这里在 fallback 角标上带出来:截 40 字,来源是任务字段 titleError(宿主 taskView 一直带到这里)。
        var titleError = task !== null && task !== undefined && typeof task.titleError === 'string'
          ? task.titleError.slice(0, 40)
          : ''
        return h('li', {
          key: 'task-' + String(task.id || index),
          style: S.task,
          'data-task-id': String(task.id || ''),
          'data-task-state': String(task.status || ''),
          'data-task-expanded': open ? '1' : '0',
          'data-task-voided-suspend': voidedSuspend ? '1' : undefined,
        }, [
          h('div', {
            key: 'row',
            style: S.row,
            role: 'button',
            tabIndex: 0,
            'aria-expanded': open,
            onClick: function () { toggleTask(task) },
            onKeyDown: function (event) {
              if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault()
                toggleTask(task)
              }
            },
          }, [
            // 第十一轮·首行:状态徽标 + 标题。标题独占整卡宽度、完整换行(不截断),卡片高度随标题自适应
            h('div', { key: 'head', style: S.cardHead }, [
              h('span', { key: 'status', style: S.pill }, summary.statusLabel),
              h('span', { key: 'title', style: S.title }, summary.title),
              // 第十八轮:标题来源角标 —— pending = 正在生成(pending 时标题是本地截取的临时值);
              // fallback = 生成本身失败,标题是本地截取(用户在页面上要能看出来这不是模型起的名字)。
              summary.titleSource === 'pending'
                ? h('span', {
                  key: 'title-pending',
                  style: S.titlePending,
                  title: '标题由模型按你写的全文生成,通常几秒内回来;期间先用原文开头顶上',
                  'data-task-title-source': 'pending',
                  'data-task-title-pending': String(task.id || ''),
                }, '生成标题中…')
                : null,
              summary.titleSource === 'fallback'
                ? h('span', {
                  key: 'title-fallback',
                  style: S.titleFallback,
                  title: '模型没能在时限内给出标题,当前标题是从你写的原文里自动截取的前一段'
                    + (titleError.length > 0 ? '(失败原因:' + titleError + ')' : ''),
                  'data-task-title-source': 'fallback',
                  'data-task-title-fallback': String(task.id || ''),
                  'data-task-title-error': titleError,
                }, titleError.length > 0 ? '自动截取 · ' + titleError : '自动截取')
                : null,
            ]),
            // 第十一轮·次行:状态口径与按钮。它们各占自己的位置、按需换行,不会被多行标题挤乱
            h('div', { key: 'meta', style: S.cardMeta }, [
              h('span', {
                key: 'subtask',
                style: narrow === true ? mergeStyle(S.subtaskSummary, S.subtaskSummaryNarrow) : S.subtaskSummary,
              }, summary.subtask),
              // 任务头部只给汇总计数(未决 / 已定);具体决策项在下面各子任务行下缩进显示
              summary.open > 0 || summary.settled > 0
                ? h('span', {
                  key: 'decision-counts',
                  style: summary.open > 0 ? S.badge : S.muted,
                  title: '待决策项:未决 ' + summary.open + ' · 已定 ' + summary.settled
                    + (summary.obsolete > 0 ? '(其中模型作废 ' + summary.obsolete + ' 项)' : '') + '(在子任务行下)',
                  'data-task-open-badge': String(summary.open),
                  'data-task-decision-counts': summary.open + '/' + summary.settled,
                  'data-task-obsolete-count': String(summary.obsolete),
                }, summary.open > 0
                  ? '未决 ' + summary.open + ' · 已定 ' + summary.settled
                  : '已定 ' + summary.settled + (summary.obsolete > 0 ? ' · 作废 ' + summary.obsolete : ''))
                : null,
              taskSuspend.length > 0
                ? h('span', {
                  key: 'suspend',
                  style: S.suspendBadge,
                  title: '挂起原因:' + taskSuspend,
                  'data-task-suspend-badge': String(task.id || ''),
                  'data-task-suspend-kind': suspendKindOf(task.suspend),
                }, '挂起:' + shortSuspendText(taskSuspend))
                : null,
              voidedSuspend
                ? h('span', {
                  key: 'voided',
                  style: mergeStyle(S.muted, { color: TOKENS.warn }),
                  title: '挂起理由指向的待决策项已答/已作废(或已不存在);按宿主语义归入历史',
                  'data-task-voided-badge': String(task.id || ''),
                }, '理由已失效')
                : null,
            ].concat(waiterBadges('task', task, undefined)).concat([
              shelveButton('task', task, undefined),
              h('span', { key: 'toggle', style: mergeStyle(S.muted, { flex: 'none', whiteSpace: 'nowrap' }) }, open ? '收起' : '展开'),
            ])),
          ]),
          // 第八轮:贴图缩略图。进行中卡片收起时也看得见(原来就有);默认折叠的卡片收起时只留标题行 + 关键状态。
          foldedByDefault && open === false ? null : taskImages(task),
          // 第七轮④:挂起输入层放在行下面(进行中卡片收起时也能看见,不会"点了没反应")
          foldedByDefault && open === false ? null : shelvePanel(task, undefined),
          open ? detailOf(task) : null,
          // 进行中 / 已完成卡片展开时显示底部追加输入框;折叠或挂起归档时不显示
          open && (task.status === 'doing' || done) ? appendBar(task) : null,
        ])
      }

      // 第七轮⑤:先按三档筛选过滤,再切两列(列内排序与计数口径不变)
      var filterChips = filterCounts(tasks)
      var visibleTasks = filterTasks(tasks, filter)
      var plan = columnPlan(visibleTasks)
      // 分页与列的对应:主面板 = active(doing + suspended),历史 = archived(done)
      var activeColumnKey = panel === 'history' ? 'archived' : 'active'
      var panelCounts = {}
      for (var panelIndex = 0; panelIndex < plan.length; panelIndex += 1) panelCounts[plan[panelIndex].key] = plan[panelIndex].total
      // 页头「未决 N」= 整板口径(所有状态,含已归档);会话头胶囊只数 doing(openDecisionTotalOfDoing)。
      // 两者故意不同:归档任务里的未决项不该让会话头一直闪,但页头仍要能看全板还有多少没答。
      var counts = { total: tasks.length, doing: 0, suspended: 0, done: 0, open: openDecisionTotal(tasks), settled: 0, obsolete: 0 }
      for (var index = 0; index < tasks.length; index += 1) {
        var task = tasks[index]
        if (task && counts[task.status] !== undefined) counts[task.status] += 1
        counts.settled += settledCountOf(task)
        counts.obsolete += obsoleteCountOf(task)
      }

      /**
       * 一列的表头文案(第十一轮:左「进行中」/ 右「已完成 · 已归档」,挂起在右栏归档)。
       * @param {object} column columnPlan 的一列。
       * @returns {string} 形如「进行中」/「已完成 · 已归档（挂起 2）」;总数由列头右侧的计数给。
       */
      function columnHeadText(column) {
        // 总数由列头右侧的粗体计数给,这里只说"这一栏是什么";右栏把归档的挂起数单独点出来
        if (column.key === 'active') return column.label
        return column.counts.suspended > 0
          ? column.label + '（挂起 ' + column.counts.suspended + '）'
          : column.label
      }

      /**
       * 空列文案(第七轮⑤:筛选后空列也要说清是"没有符合筛选的",不是"板上没有")。
       * @param {object} column columnPlan 的一列。
       * @returns {string} 空态文案。
       */
      function columnEmptyText(column) {
        if (filter === DEFAULT_FILTER) return column.key === 'archived' ? '还没有已完成或已归档的任务' : '没有进行中或待处理的挂起'
        var label = filter === 'user' ? '等我' : '等模型'
        return column.key === 'archived' ? '「' + label + '」筛选下没有已完成或已归档的任务' : '没有「' + label + '」的任务'
      }

      // 收起表单时(默认):整页不滚,头部/筛选固定,内容区内部滚;两栏各自滚自己的列表。
      // 展开表单时:表单 + 列表是兄弟,滚轮落在表单上永远滚不到列表,而且表单占高后列表只剩几十像素。
      // 所以只在表单展开时把 root 切成整页滚动容器,scroll/列/列表都按内容自然高度排(列表不再自己滚);
      // 收起后立即回到原来的两栏独立滚动。移动端同样走 root 的触摸滚动。
      var formOpenScroll = isCoordinator && formOpen
      var rootStyle = formOpenScroll
        ? mergeStyle(S.root, {
          overflow: 'hidden auto',
          overscrollBehavior: 'contain',
          WebkitOverflowScrolling: 'touch',
        })
        : S.root
      // 收起态的 overflow 要显式写回:展开时用的是 overflow:visible 简写,切回收起态如果只
      // 换回 S.scroll / S.columnList(里面只有 overflowY/overflowX),浏览器可能保留旧简写,
      // 列表就再也滚不动了(2026-11-21 实测:收起后列表 overflow 仍是 visible)。这里显式
      // 写 overflow:'hidden auto',保证展开↔收起多次切换都回到两栏独立滚动。
      var closedScrollStyle = mergeStyle(S.scroll, { flex: '1 1 auto', overflow: 'hidden auto' })
      var closedListStyle = mergeStyle(S.columnList, {
        flex: '1 1 auto',
        minHeight: 0,
        overflow: 'hidden auto',
        scrollbarGutter: 'stable',
      })
      var scrollStyle = formOpenScroll
        ? mergeStyle(S.scroll, { flex: '0 0 auto', overflow: 'visible' })
        : closedScrollStyle
      var columnsStyle = formOpenScroll
        ? mergeStyle(narrow === true ? S.columnsNarrow : S.columns, { flex: '0 0 auto' })
        : (narrow === true ? S.columnsNarrow : S.columns)
      var listStyle = narrow === true
        ? S.list
        : formOpenScroll
          ? mergeStyle(S.columnList, {
            flex: '0 0 auto',
            minHeight: 0,
            overflow: 'visible',
            scrollbarGutter: 'auto',
          })
          : closedListStyle

      /**
       * 图片灯箱(2026-11-22):全屏遮罩 + 居中大图;点遮罩 / × / Esc 关闭,左右按钮循环切换。
       * 图片 URL 不限制来源(objectURL / data URL / 普通 URL 都直接给 img.src)。
       * @returns {object|null} React 元素或 null。
       */
      function lightboxOverlay() {
        if (lightbox === null || !Array.isArray(lightbox.items) || lightbox.items.length === 0) return null
        var index = lightbox.index
        if (!Number.isSafeInteger(index) || index < 0 || index >= lightbox.items.length) index = 0
        var item = lightbox.items[index]
        var stop = function (event) {
          if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation()
        }
        var onOverlayKey = function (event) {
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
        }
        var caption = (item.name ? item.name + ' · ' : '') + String(index + 1) + ' / ' + String(lightbox.items.length)
        return h('div', {
          key: 'lightbox',
          style: S.lightboxMask,
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '图片预览',
          tabIndex: -1,
          'data-taskboard-lightbox': '',
          'data-lightbox-index': String(index),
          'data-lightbox-count': String(lightbox.items.length),
          onClick: function () { closeLightbox() },
          onKeyDown: onOverlayKey,
        }, [
          h('button', {
            key: 'close',
            type: 'button',
            style: S.lightboxClose,
            title: '关闭(Esc)',
            'aria-label': '关闭图片预览',
            // 2026-12-08 可访问性:打开就把焦点放到关闭按钮上,关闭后由 closeLightbox 还给缩略图;
            // 开着灯箱时 keydown 里的 Tab 分支把焦点锁在这个按钮上(与对话里的灯箱一致)。
            autoFocus: true,
            ref: function (node) { focusMemory.close = node },
            'data-lightbox-close': '',
            onClick: function (event) { stop(event); closeLightbox() },
          }, '×'),
          h('figure', { key: 'figure', style: S.lightboxFigure, onClick: stop }, [
            h('img', {
              key: 'image',
              src: item.url,
              alt: item.name || '图片预览',
              style: S.lightboxImage,
              'data-lightbox-image': '',
            }),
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

      return h('div', {
        style: rootStyle,
        'data-taskboard-page': '',
        'data-taskboard-panel': panel,
        'data-taskboard-viewport': 'fixed',
        'data-conversation-composer-overlay': '',
      }, [
        h('div', { key: 'header', style: S.header }, [
          h('h2', { key: 'heading', style: S.heading }, '任务'),
          h('span', { key: 'counts', style: S.counts }, counts.total === 0
            ? '这个会话还没有任务'
            : '共 ' + counts.total + ' 个 · 进行中 ' + counts.doing + ' · 挂起 ' + counts.suspended
              + ' · 已完成 ' + counts.done
              + ' · 未决 ' + counts.open + ' · 已定 ' + counts.settled
              + (counts.obsolete > 0 ? '(作废 ' + counts.obsolete + ')' : '')
              + ' · 等你 ' + filterChips.user + ' · 等模型 ' + filterChips.model),
          h('span', { key: 'grow', style: S.grow }),
          isCoordinator ? h('button', {
            key: 'new',
            type: 'button',
            style: S.primary,
            onClick: function () { toggleForm() },
          }, formOpen ? '收起表单' : '新建任务') : null,
        ]),
        isCoordinator
          ? h('div', {
            key: 'panel-tabs',
            style: S.panelTabs,
            role: 'tablist',
            'aria-label': '任务分页',
            'data-taskboard-panel-tabs': '',
            'data-taskboard-panel': panel,
          }, PANEL_TABS.map(function (tab) {
            var active = panel === tab.key
            return h('button', {
              key: 'panel-' + tab.key,
              type: 'button',
              role: 'tab',
              style: active ? S.panelTabActive : S.panelTab,
              'aria-selected': active,
              'data-taskboard-panel-tab': tab.key,
              'data-taskboard-panel-active': active ? '1' : '0',
              onClick: function () { choosePanel(tab.key) },
            }, [
              h('span', { key: 'label' }, tab.label),
              h('span', {
                key: 'count',
                style: S.panelTabCount,
                'data-taskboard-panel-count': tab.key,
              }, String(panelCounts[tab.column] === undefined ? 0 : panelCounts[tab.column])),
            ])
          }))
          : null,
        isCoordinator
          ? h('div', { key: 'filters', style: S.filters, 'data-taskboard-filters': '', 'data-taskboard-filter': filter }, [
            h('span', { key: 'label', style: S.filterLabel }, '筛选'),
          ].concat(FILTERS.map(function (spec) {
            var active = filter === spec.key
            return h('button', {
              key: 'filter-' + spec.key,
              type: 'button',
              style: active ? S.filterChipActive : S.filterChip,
              'data-taskboard-filter-chip': spec.key,
              'data-taskboard-filter-active': active ? '1' : '0',
              'aria-pressed': active,
              title: spec.key === 'user' ? '有未答项、等你拍板的卡片' : spec.key === 'model' ? '没有未答项、等模型继续做的卡片' : '全部卡片',
              onClick: function () { chooseFilter(spec.key) },
            }, [
              h('span', { key: 'label' }, spec.label),
              h('span', { key: 'count', style: S.filterCount, 'data-taskboard-filter-count': spec.key }, String(filterChips[spec.key])),
            ])
          })))
          : null,
        // 第二十二轮:表单与内容区一起装进「剩余高度框」(见 styles.content 的说明)。
        // 卡片 maxHeight:100% 因此等于「页头 / 分页 / 筛选之后剩下的高度」,永远装得进视口;
        // 展开表单时任务列表超出这层壳,overflow:visible 让它照旧由 root 整体滚。
        h('div', { key: 'content', style: S.content, 'data-taskboard-content': '' }, [
          isCoordinator && formOpen ? h('div', {
            key: 'form',
            style: S.form,
            onPaste: onFormPaste,
            'data-taskboard-form': '',
            'data-taskboard-form-images': String(formImages.length),
            'data-taskboard-draft': draftPending ? 'pending' : 'empty',
            'data-taskboard-draft-restored': form.restored ? '1' : '0',
          }, [
            // 字段区按内容自动增高(表单壳子跟着一起长,不再固定 60vh/520px 自己滚)
            h('div', { key: 'body', style: S.formBody, 'data-taskboard-form-body': '' }, [
              // 第十七轮:图片字段已移除 —— 图片直接粘进「任务」输入框;提示放在输入框上方
              h('span', {
                key: 'paste-hint',
                style: S.fieldHint,
                'data-taskboard-form-paste-hint': '',
              }, '可直接把图片粘贴进来:Ctrl+V(最多 ' + MAX_IMAGES + ' 张,单张 ≤ ' + (MAX_IMAGE_BYTES / 1048576) + ' MB)'),
              // 第十八轮:标签说明"这是全文,不是标题" —— 标题由模型生成,用户不需要自己起名
              h('label', { key: 'title-label', style: S.fieldLabel }, '任务(写多长都行;标题由模型按内容生成)'),
              h('textarea', {
                key: 'title',
                ref: function (node) {
                  titleInputRef.current = node
                  if (node !== null && node !== undefined) autoGrowTextarea(node)
                },
                rows: 2,
                style: S.titleInput,
                'data-taskboard-form-title': '',
                // 第十八轮:**没有任何 maxLength** —— 输入不限长度,全文原样送给宿主(→ task.detail),
                // 只有存储上的硬上限(宿主 20000 字节)会在超限时报错而不是静默截断。
                placeholder: '这件事要做什么(可换行,不限长度;标题会由模型按内容生成)',
                value: formTitle,
                onChange: function (event) { setFormField('title', event && event.target ? event.target.value : '') },
              }),
              // 粘进输入框的图:只在有图时出现一行缩略图(不是独立字段,没有标签 / 虚线框;点 × 可移除)
              formImages.length > 0
                ? h('div', { key: 'images', style: S.taskThumbs, 'data-taskboard-form-thumbnails': '' }, [
                  h('span', { key: 'hint', style: S.pasteHint, 'data-taskboard-form-hint': '' }, '已粘贴 ' + formImages.length + ' 张:'),
                  h('ul', { key: 'thumbs', style: S.thumbList, 'data-taskboard-form-image-list': '' }, formImages.map(function (item, thumbIndex) {
                    return h('li', { key: item.key, style: S.thumbBox, 'data-taskboard-form-image': String(item.key) }, [
                      h('button', {
                        key: 'open',
                        type: 'button',
                        style: S.thumbOpen,
                        title: '点开看大图',
                        'aria-label': '查看大图 ' + item.name,
                        'data-taskboard-form-thumb-open': String(thumbIndex),
                        onClick: function () { openFormLightbox(thumbIndex) },
                      }, h('img', {
                        key: 'img',
                        src: item.url,
                        alt: item.name,
                        style: S.thumb,
                        'data-taskboard-form-thumb': String(item.key),
                      })),
                      h('button', {
                        key: 'remove',
                        type: 'button',
                        style: S.thumbRemove,
                        title: '移除这张图',
                        'aria-label': '移除图片 ' + item.name,
                        'data-taskboard-form-image-remove': String(item.key),
                        onClick: function (event) {
                          if (event !== null && event !== undefined && typeof event.preventDefault === 'function') event.preventDefault()
                          if (event !== null && event !== undefined && typeof event.stopPropagation === 'function') event.stopPropagation()
                          removeFormImage(item.key)
                        },
                      }, '×'),
                    ])
                  })),
                ])
                : null,
              h('label', { key: 'subtasks-label', style: S.fieldLabel }, '子任务(每行一条:一句话解释;新子任务默认进行中,可留空)'),
              h('textarea', {
                key: 'subtasks',
                style: S.textarea,
                'data-taskboard-form-subtasks': '',
                placeholder: '先做哪一步\n再做哪一步',
                value: formSubtasks,
                onChange: function (event) { setFormField('subtasks', event && event.target ? event.target.value : '') },
              }),
            ]),
            h('div', { key: 'actions', style: S.formActions, 'data-taskboard-form-actions': '' }, [
              draftHint.length > 0
                ? h('span', { key: 'draft', style: S.draftHint, 'data-taskboard-draft-hint': '' }, draftHint)
                : null,
              h('span', { key: 'grow', style: S.grow }),
              h('button', { key: 'submit', type: 'button', style: S.primary, disabled: pending === true, onClick: submitCreate }, '创建'),
              h('button', {
                key: 'cancel',
                type: 'button',
                style: S.button,
                title: '收起表单,草稿保留;再点「新建任务」原样回来',
                'data-taskboard-form-cancel': '',
                onClick: function () { cancelForm() },
              }, '收起'),
              draftPending
                ? h('button', {
                  key: 'discard',
                  type: 'button',
                  style: mergeStyle(S.button, { color: TOKENS.warn }),
                  title: '清掉这份草稿(内容不可恢复)',
                  'data-taskboard-draft-discard': '',
                  onClick: function () { discardDraft() },
                }, '丢弃草稿')
                : null,
            ]),
          ]) : null,
          h('div', {
            key: 'scroll',
            style: scrollStyle,
            'data-taskboard-scroll': '',
            'data-taskboard-scroll-area': '',
          }, [
            isCoordinator
              ? h('div', {
                key: 'columns',
                style: columnsStyle,
                'data-taskboard-columns': '',
                'data-taskboard-layout': narrow === true ? 'single' : 'tabbed',
                'data-taskboard-panel': panel,
              }, plan.map(function (column) {
              // 第十四轮:两栏时列吃满内容区高度(表头固定 + 列表自己滚);窄屏或表单展开时列按内容高排。
              // 2026-11-21:两列都渲染,但只有当前分页那列可见(display:none 的另一列保留自己的 scrollTop)。
              var panelVisible = column.key === activeColumnKey
              var baseStyle = narrow === true || formOpenScroll
                ? mergeStyle(S.column, { flex: '0 0 auto' })
                : mergeStyle(S.column, { flex: column.weight + ' 1 0' })
              // 可见时保留 S.column 自己的 display:flex;写成 display:'' 会把 flex 布局清掉,
              // 列表就撑到内容高度、收起态再也滚不动(2026-11-21 实测)。
              var style = panelVisible ? baseStyle : mergeStyle(baseStyle, { display: 'none' })
              return h('section', {
                key: 'column-' + column.key,
                style: style,
                'data-task-column': column.key,
                'data-task-column-weight': String(column.weight),
                'data-task-column-total': String(column.total),
                'data-taskboard-panel': column.key === 'active' ? 'active' : 'history',
                'data-taskboard-panel-visible': panelVisible ? '1' : '0',
                'aria-hidden': panelVisible ? 'false' : 'true',
              }, [
                h('h3', { key: 'head', style: S.columnHead }, [
                  h('span', { key: 'label' }, columnHeadText(column)),
                  h('span', { key: 'count', style: S.columnCount, 'data-task-column-count': column.key }, String(column.total)),
                ]),
                column.total > 0
                  ? h('ul', {
                    key: 'list',
                    style: listStyle,
                    'data-taskboard-column-list': column.key,
                    // 1 = 这一列的列表自己是滚动容器(两栏收起表单);0 = 随内容区整体滚(窄屏 / 表单展开)
                    'data-taskboard-column-scroll': narrow === true || formOpenScroll ? '0' : '1',
                  }, column.tasks.map(taskCard))
                  : h('div', { key: 'empty', style: S.columnEmpty, 'data-task-column-empty': column.key }, columnEmptyText(column)),
              ])
            }))
            : h('div', { key: 'preset-hint', style: S.notice, 'data-taskboard-preset-hint': String(preset) },
              '本会话未使用协调者预设;任务看板只在协调者会话里由模型维护。'),
            isCoordinator && tasks.length === 0
              ? h('div', { key: 'empty-hint', style: S.empty }, '还没有任务。点右上角「新建任务」加一条,或让我在对话里用 taskboard_upsert 记一条。')
              : null,
            flash ? h('div', { key: 'flash', style: S.flash, 'data-taskboard-flash': '' }, flash) : null,
            error ? h('div', { key: 'error', style: S.error }, error) : null,
          ]),
        ]),
        // 图片灯箱:fixed 覆盖层,放在页面根最后,不受列/表单滚动容器裁剪
        lightboxOverlay(),
      ])
    }

    // ── 注册 ────────────────────────────────────────────────────────────
    var inject = ['slots']

    /**
     * @param {object} ctx 客户端插件上下文。
     * @returns {void}
     */
    function apply(ctx) {
      ensureColumnScrollbarStyle()
      ensureThumbAffordanceStyle()
      // 2026-12-09:进「任务」页时把外壳底部输入框藏起来(只隐藏不卸载,草稿自然还在)
      ensureHideComposerStyle()
      var slots = ctx.get('slots')
      if (slots === undefined) return
      slots.inject(SLOT, function () {
        return slots.register(
          { name: SLOT, id: SLOT_ID, order: SLOT_ORDER, label: SLOT_LABEL },
          TaskboardPage,
        )
      })
      // 第八轮/第十二轮:会话头右侧的计数胶囊。
      // 挂到页签栏同一个会话 store 上(句柄从注册表读),组件因此拿到 actions.setView,点了能跳「任务」;
      // 读不到句柄就不带 store 注册,组件自己退回只读 span。
      slots.inject(HEADER_SLOT, function () {
        var store = conversationStoreHandle(slots)
        var options = { name: HEADER_SLOT, id: HEADER_SLOT_ID, order: HEADER_SLOT_ORDER }
        if (store !== undefined) options.store = store
        return slots.register(options, WaitingCapsule)
      })
    }

    exports.apply = apply
    exports.inject = inject
    // 排障/单测用(宿主不消费):路由、插槽坐标、组件本体、写入口、布局与收起状态的纯函数。
    exports.__internals = {
      ROUTE: ROUTE,
      PROJECTION_KEY: PROJECTION_KEY,
      SLOT: SLOT,
      SLOT_ID: SLOT_ID,
      SLOT_ORDER: SLOT_ORDER,
      SLOT_LABEL: SLOT_LABEL,
      HEADER_SLOT: HEADER_SLOT,
      HEADER_SLOT_ID: HEADER_SLOT_ID,
      HEADER_SLOT_ORDER: HEADER_SLOT_ORDER,
      CONVERSATION_STORE_SLOTS: CONVERSATION_STORE_SLOTS,
      conversationStoreHandle: conversationStoreHandle,
      COORDINATOR_PRESET: COORDINATOR_PRESET,
      PAGE_HEADER: PAGE_HEADER,
      PAGE_MARKER: PAGE_MARKER,
      COLLAPSED_KEY_PREFIX: COLLAPSED_KEY_PREFIX,
      NARROW_BREAKPOINT: NARROW_BREAKPOINT,
      COLUMNS: COLUMNS,
      FILTERS: FILTERS,
      FILTER_KEY_PREFIX: FILTER_KEY_PREFIX,
      DEFAULT_FILTER: DEFAULT_FILTER,
      // 第十轮:草稿(按会话隔离)与 DSH 字号变量
      DRAFT_KEY_PREFIX: DRAFT_KEY_PREFIX,
      // 2026-12-09:草稿图片的内存缓存(切页签不丢)
      draftImagesKeyOf: draftImagesKeyOf,
      readDraftImages: readDraftImages,
      writeDraftImages: writeDraftImages,
      clearDraftImages: clearDraftImages,
      // 「添加到任务描述」跨插件契约(常量/纯函数,便于单测与排障)
      TASK_STATE_ATTR: TASK_STATE_ATTR,
      TASK_STATE_EVENT: TASK_STATE_EVENT,
      TASK_DESCRIBE_EVENT: TASK_DESCRIBE_EVENT,
      TASK_RESULT_EVENT: TASK_RESULT_EVENT,
      TASK_DESCRIBE_SEPARATOR: TASK_DESCRIBE_SEPARATOR,
      appendDescribe: appendDescribe,
      shouldPublishFormOpen: shouldPublishFormOpen,
      publishFormOpen: publishFormOpen,
      emptyDraft: emptyDraft,
      normalizeDraft: normalizeDraft,
      draftIsEmpty: draftIsEmpty,
      draftKeyOf: draftKeyOf,
      readDraft: readDraft,
      writeDraft: writeDraft,
      clearDraft: clearDraft,
      formFromDraft: formFromDraft,
      emptyForm: emptyForm,
      FONT_SIZE: FONT_SIZE,
      FONT_SIZE_SECONDARY: FONT_SIZE_SECONDARY,
      FONT_SIZE_SMALL: FONT_SIZE_SMALL,
      FONT_DELTA: FONT_DELTA,
      lineHeightOf: lineHeightOf,
      autoGrowTextarea: autoGrowTextarea,
      isArchivedTask: isArchivedTask,
      isVoidedSuspendTask: isVoidedSuspendTask,
      columnKeyOfTask: columnKeyOfTask,
      isObsoleteDecision: isObsoleteDecision,
      styles: S,
      WAITER_LABELS: WAITER_LABELS,
      SHELVE_MIN_CHARS: SHELVE_MIN_CHARS,
      TaskboardPage: TaskboardPage,
      WaitingCapsule: WaitingCapsule,
      openDecisionTotal: openDecisionTotal,
      openDecisionTotalOfDoing: openDecisionTotalOfDoing,
      COLUMN_SCROLLBAR_STYLE_ID: COLUMN_SCROLLBAR_STYLE_ID,
      COLUMN_SCROLLBAR_CSS: COLUMN_SCROLLBAR_CSS,
      ensureColumnScrollbarStyle: ensureColumnScrollbarStyle,
      // 2026-12-08:缩略图「能点」的悬停/聚焦样式(伪类只能注入)
      THUMB_STYLE_ID: THUMB_STYLE_ID,
      THUMB_CSS: THUMB_CSS,
      ensureThumbAffordanceStyle: ensureThumbAffordanceStyle,
      // 2026-12-09:隐藏外壳底部输入框的样式(任务页挂载时生效)
      COMPOSER_HIDE_STYLE_ID: COMPOSER_HIDE_STYLE_ID,
      COMPOSER_HIDE_CSS: COMPOSER_HIDE_CSS,
      ensureHideComposerStyle: ensureHideComposerStyle,
      postWrite: postWrite,
      createTask: createTask,
      completeTask: completeTask,
      deleteTask: deleteTask,
      answerDecision: answerDecision,
      appendLine: appendLine,
      readCollapsed: readCollapsed,
      writeCollapsed: writeCollapsed,
      readFilter: readFilter,
      writeFilter: writeFilter,
      normalizeFilter: normalizeFilter,
      filterTasks: filterTasks,
      filterCounts: filterCounts,
      waiterOfTaskEntry: waiterOfTaskEntry,
      waiterOfSubtask: waiterOfSubtask,
      waiterSetOfTask: waiterSetOfTask,
      openDecisionsOf: openDecisionsOf,
      archiveBlockerOf: archiveBlockerOf,
      voidedSuspendReasonOf: voidedSuspendReasonOf,
      artifactListOf: artifactListOf,
      shelveReasonProblem: shelveReasonProblem,
      shelveEntry: shelveEntry,
      copyText: copyText,
      toggleCollapsed: toggleCollapsed,
      collapsedMapFor: collapsedMapFor,
      isNarrowViewport: isNarrowViewport,
      columnPlan: columnPlan,
      openCountOf: openCountOf,
      settledCountOf: settledCountOf,
      obsoleteCountOf: obsoleteCountOf,
      decisionCountOf: decisionCountOf,
      normalizeLines: normalizeLines,
      parseDecisionLines: parseDecisionLines,
      // 第二十一轮:子任务显示顺序(待回答 → 进行中 → 挂起 → 完成;组内新的在上)
      SUBTASK_GROUP_ORDER: SUBTASK_GROUP_ORDER,
      subtaskGroupOf: subtaskGroupOf,
      orderSubtasks: orderSubtasks,
      // 第二十三轮:待决策项显示顺序(未定 → 已定;组内原序)
      DECISION_GROUP_ORDER: DECISION_GROUP_ORDER,
      decisionGroupOf: decisionGroupOf,
      orderDecisions: orderDecisions,
      summarizeTask: summarizeTask,
      suspendTextOf: suspendTextOf,
      shortSuspendText: shortSuspendText,
      suspendKindOf: suspendKindOf,
      findDecisionOf: findDecisionOf,
      STATUS_LABELS: STATUS_LABELS,
      DECISION_LABELS: DECISION_LABELS,
      // 2026-12-13:选项行末尾那个固定的「由模型决定」(只在渲染时追加,数据里没有)
      MODEL_DECIDES_VALUE: MODEL_DECIDES_VALUE,
      MODEL_DECIDES_LABEL: MODEL_DECIDES_LABEL,
      MODEL_DECIDES_CONCLUSION: MODEL_DECIDES_CONCLUSION,
      isModelDecidesConclusion: isModelDecidesConclusion,
      hasModelDecidesOption: hasModelDecidesOption,
      // 第八轮:贴图通道、上限、取图地址与上传
      UPLOAD_ROUTE: UPLOAD_ROUTE,
      MAX_IMAGES: MAX_IMAGES,
      MAX_IMAGE_BYTES: MAX_IMAGE_BYTES,
      IMAGE_MEDIA_TYPES: IMAGE_MEDIA_TYPES,
      uploadOneImage: uploadOneImage,
      uploadImages: uploadImages,
      imageUrlOf: imageUrlOf,
      formatBytes: formatBytes,
      defaultImageName: defaultImageName,
      // 第九轮:侧栏收起时的左内边距口径(纯函数 + 写变量)
      RAIL_GAP: RAIL_GAP,
      RAIL_FALLBACK_TRACK: RAIL_FALLBACK_TRACK,
      BASE_PAD_LEFT: BASE_PAD_LEFT,
      PAD_LEFT_VAR: PAD_LEFT_VAR,
      computePagePadLeft: computePagePadLeft,
      syncRailInset: syncRailInset,
      sidebarCollapsedNow: sidebarCollapsedNow,
      railRightEdge: railRightEdge,
      pageRootLeft: pageRootLeft,
    }
    return module.exports
  },
})
