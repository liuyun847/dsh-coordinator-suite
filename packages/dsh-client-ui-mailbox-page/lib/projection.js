/**
 * mailbox 会话投影单元。
 *
 * 形态照抄 dsh-tool-todo 的 todos 与 dsh-host-taskboard 的 taskboard:日志里每条
 * plugin:mailbox/threads 记录都带**整块信箱**,折叠 = 最后一条赢;wire 块把状态原样交给客户端,
 * summary: false 让它不进会话列表摘要(列表行不需要给每个会话各带一块信箱)。
 *
 * 两个 schema 是**鸭子类型的** { parse }:投影注册表只调用 .parse() 拿规范值,不校验它是不是 zod 实例 ——
 * 这样本包不必依赖 zod(外部插件在 profile 里拿不到宿主的 zod 版本)。
 */

const { RECORD_TYPE, normalizeBoard } = await import(new URL('./mailbox.js' + new URL(import.meta.url).search, import.meta.url).href)

/** 投影 key(客户端 useProjection('mailbox') 读的就是它)。 */
export const PROJECTION_KEY = 'mailbox'

/** 原样返回的 schema:投影状态由 normalizeBoard 规范化,这里不再做第二套校验。 */
const passthroughSchema = {
  /**
   * @param {unknown} value 任意投影值。
   * @returns {unknown} 同一个引用(不克隆 —— 注册表靠 Object.is 判断视图有没有变)。
   */
  parse(value) {
    return value
  },
}

/**
 * 造一个全新的投影定义(每次注册都要一份新对象:注册表按 key 共享单元)。
 * @returns {object} ProjectionDefinition。
 */
export function createMailboxProjection() {
  return {
    key: PROJECTION_KEY,
    stateSchema: passthroughSchema,
    stateVersion: 1,
    /**
     * fork 时继承到哪由注册表给,这里不需要区分:记录带的是整块信箱,
     * 从继承来的记录折叠出来的信箱就是对的。
     * @returns {{threads: Array<object>}} 空信箱。
     */
    init() {
      return { threads: [] }
    },
    /**
     * 同步折叠:与信箱无关的事件必须返回**同一个引用**(注册表用它跳过下游工作)。
     * @param {{threads: Array<object>}} state 当前状态。
     * @param {object} event 已提交的会话事件。
     * @returns {{threads: Array<object>}} 新状态或原状态。
     */
    apply(state, event) {
      if (event === null || typeof event !== 'object') return state
      if (event.ignorable !== true || event.type !== RECORD_TYPE) return state
      return normalizeBoard(event.data)
    },
    wire: {
      viewSchema: passthroughSchema,
      /**
       * @param {{threads: Array<object>}} state 宿主状态(已规范化且不可变)。
       * @returns {{threads: Array<object>}} 客户端视图(同一引用,避免无谓的帧)。
       */
      view(state) {
        return state
      },
      summary: false,
    },
  }
}
