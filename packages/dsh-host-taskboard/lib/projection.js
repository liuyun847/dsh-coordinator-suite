/**
 * `taskboard` 会话投影单元。
 *
 * 形态抄 dsh-tool-todo 的 `todos`:日志里每条 `plugin:taskboard/board` 记录都带**整份看板**,
 * 折叠 = 最后一条赢;`wire` 块把状态原样交给客户端,`summary: false` 让它不进会话列表摘要
 *(列表行不需要给每个会话各带一块看板)。
 *
 * 两个 schema 是**鸭子类型的** `{ parse }`:投影注册表只调用 `.parse()` 拿规范值
 *(见 @deepseek-ai/dsh-session-projection 的 acquire / 读取路径),不校验它是不是 zod 实例。
 * 这样本包不必依赖 zod —— 外部插件在 profile 里拿不到宿主的 zod 版本。
 */

// 缓存键透传(第十四轮):带上加载本模块时的 ?v=(根因见 index.js / plugin.js 顶部注释)。
const { RECORD_TYPE, normalizeBoard } = await import(new URL('./board.js' + new URL(import.meta.url).search, import.meta.url).href)

/** 投影 key(客户端 useProjection('taskboard') 读的就是它)。 */
export const PROJECTION_KEY = 'taskboard'

/** 原样返回的 schema:投影状态由 {@link normalizeBoard} 规范化,这里不再做第二套校验。 */
const passthroughSchema = {
  /**
   * @param {unknown} value 任意投影值。
   * @returns {unknown} 同一个引用(不克隆 —— 注册表靠 `Object.is` 判断视图有没有变)。
   */
  parse(value) {
    return value
  },
}

/**
 * 造一个全新的投影定义(每次注册都要一份新对象:注册表按 key 共享单元)。
 * @returns {object} `ProjectionDefinition`。
 */
export function createTaskboardProjection() {
  return {
    key: PROJECTION_KEY,
    stateSchema: passthroughSchema,
    stateVersion: 1,
    /**
     * fork 时继承到哪由注册表给,这里不需要区分:记录带的是整份看板,
     * 从继承来的记录折叠出来的板就是对的。
     * @returns {{tasks: Array<object>}} 空板。
     */
    init() {
      return { tasks: [] }
    },
    /**
     * 同步折叠:与看板无关的事件必须返回**同一个引用**(注册表用它跳过下游工作)。
     * @param {{tasks: Array<object>}} state 当前状态。
     * @param {object} event 已提交的会话事件。
     * @returns {{tasks: Array<object>}} 新状态或原状态。
     */
    apply(state, event) {
      if (event === null || typeof event !== 'object') return state
      if (event.ignorable !== true || event.type !== RECORD_TYPE) return state
      return normalizeBoard(event.data)
    },
    wire: {
      viewSchema: passthroughSchema,
      /**
       * @param {{tasks: Array<object>}} state 宿主状态(已规范化且不可变)。
       * @returns {{tasks: Array<object>}} 客户端视图(同一引用,避免无谓的帧)。
       */
      view(state) {
        return state
      },
      summary: false,
    },
  }
}
