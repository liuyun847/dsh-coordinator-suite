/**
 * 子代理 ↔ 关联条目的 label 协议(taskId 任务板条目 / mailboxThreadId 信箱串)。
 *
 * 宿主的 SubagentStartRequest 没有 metadata 位;可持久、又能被 subagents.listDescendants
 * 读回来的自由字段只有 label(父会话 subagent/catalog 的 label = subagent 工具的 description)。
 * 协调者预设的 coordinator-subagent-tool.mjs 用本模块编码;任务板与信箱再从 durable label 解析。
 *
 * 落盘格式(字段按下列顺序,仅出现实际传入的字段):
 *   `[taskId=<t-id>] [mailbox=<m-id>] <description>`
 *   `[taskId=<t-id>] <description>`
 *   `[mailbox=<m-id>] <description>`
 *   没传任何关联字段时就是原 description。
 * 这样单传 taskId 与旧版逐字一致;信箱单独传时也保持与内置工具一致的 description 可读性。
 */

/** 任务板任务 id 的标签前缀。 */
export const TASK_ID_LABEL_PREFIX = '[taskId='

/** 信箱串 id 的标签前缀。 */
export const MAILBOX_THREAD_ID_LABEL_PREFIX = '[mailbox='

const TASK_ID_PATTERN = /^t-[A-Za-z0-9_-]+$/u
const MAILBOX_THREAD_ID_PATTERN = /^m-[A-Za-z0-9_-]+$/u
const TASK_ID_LABEL_TOKEN = /^\[taskId=([^\]\s]+)\]\s?/u
const MAILBOX_THREAD_ID_LABEL_TOKEN = /^\[mailbox=([^\]\s]+)\]\s?/u

/**
 * 校验一个要编码进 label 的 id。
 * @param {unknown} value 候选值。
 * @param {string} field 字段名(报错用)。
 * @param {RegExp} pattern 该字段的完整形状。
 * @returns {string} 原样返回的合法 id。
 * @throws {TypeError} 不是字符串或不匹配形状。
 */
function requireLinkId(value, field, pattern) {
  if (typeof value !== 'string' || pattern.test(value) !== true) {
    throw new TypeError(field + ' must be a string matching ' + String(pattern))
  }
  return value
}

/**
 * 给子代理 label 打上关联标记(taskId 与 mailboxThreadId 可单独也可同时给)。
 * @param {string} description 模型给的显示用描述(原样保留在后面)。
 * @param {{taskId?: string|null, mailboxThreadId?: string|null}} [links] 关联字段;未传/null/空串视为没有。
 * @returns {string} 落进 subagent/catalog 的 label;两个字段都没给时原样返回 description。
 * @throws {TypeError} description 不是字符串,或给了字段但形状不合法。
 */
export function subagentLabelForLinks(description, links = {}) {
  if (typeof description !== 'string') throw new TypeError('subagent label description must be a string')
  const taskId = links?.taskId
  const mailboxThreadId = links?.mailboxThreadId
  const prefixes = []
  if (taskId !== undefined && taskId !== null && taskId !== '') {
    prefixes.push(TASK_ID_LABEL_PREFIX + requireLinkId(taskId, 'taskId', TASK_ID_PATTERN) + ']')
  }
  if (mailboxThreadId !== undefined && mailboxThreadId !== null && mailboxThreadId !== '') {
    prefixes.push(MAILBOX_THREAD_ID_LABEL_PREFIX + requireLinkId(mailboxThreadId, 'mailboxThreadId', MAILBOX_THREAD_ID_PATTERN) + ']')
  }
  return prefixes.length === 0 ? description : prefixes.join(' ') + ' ' + description
}

/**
 * 给子代理 label 打上任务板条目的关联标记(向后兼容的 taskId-only 入口)。
 * @param {string} description 模型给的显示用描述(原样保留在后面)。
 * @param {string|undefined} taskId 任务板任务 id(如 t-3-4821);未提供时原样返回 description。
 * @returns {string} 落进 subagent/catalog 的 label。
 * @throws {TypeError} description 不是字符串,或 taskId 含空白 / 方括号 / 形状不符。
 */
export function subagentLabelForTask(description, taskId) {
  return subagentLabelForLinks(description, { taskId })
}

/**
 * 从子代理 label 最开头解析所有关联字段(只认 durable catalog 的标签前缀,不搜正文)。
 * 规范顺序为 `[taskId=…] [mailbox=…]`;也兼容两个前缀以任一顺序单独/相邻出现。
 * @param {unknown} label subagent/catalog 行的 label。
 * @returns {{taskId?: string, mailboxThreadId?: string}|undefined} 至少识别出一个字段时返回对象,否则 undefined。
 */
export function subagentLinksFromLabel(label) {
  if (typeof label !== 'string') return undefined
  let rest = label
  let taskId
  let mailboxThreadId
  for (let index = 0; index < 2; index += 1) {
    if (taskId === undefined && rest.startsWith(TASK_ID_LABEL_PREFIX)) {
      const match = TASK_ID_LABEL_TOKEN.exec(rest)
      if (match === null || TASK_ID_PATTERN.test(match[1]) !== true) break
      taskId = match[1]
      rest = rest.slice(match[0].length)
      continue
    }
    if (mailboxThreadId === undefined && rest.startsWith(MAILBOX_THREAD_ID_LABEL_PREFIX)) {
      const match = MAILBOX_THREAD_ID_LABEL_TOKEN.exec(rest)
      if (match === null || MAILBOX_THREAD_ID_PATTERN.test(match[1]) !== true) break
      mailboxThreadId = match[1]
      rest = rest.slice(match[0].length)
      continue
    }
    break
  }
  if (taskId === undefined && mailboxThreadId === undefined) return undefined
  return { ...(taskId === undefined ? {} : { taskId }), ...(mailboxThreadId === undefined ? {} : { mailboxThreadId }) }
}

/**
 * 从子代理 label 解析关联的 taskId。
 * 只认 label 开头的关联标签;没打标 / 格式不符 ⇒ undefined(未归属桶:不压任何条目)。
 * @param {unknown} label subagent/catalog 行的 label。
 * @returns {string|undefined} taskId,或 undefined。
 */
export function taskIdFromSubagentLabel(label) {
  return subagentLinksFromLabel(label)?.taskId
}

/**
 * 从子代理 label 解析关联的信箱串 id。
 * 没打标 / 格式不符 ⇒ undefined(不压任何串)。
 * @param {unknown} label subagent/catalog 行的 label。
 * @returns {string|undefined} mailboxThreadId,或 undefined。
 */
export function mailboxThreadIdFromSubagentLabel(label) {
  return subagentLinksFromLabel(label)?.mailboxThreadId
}
