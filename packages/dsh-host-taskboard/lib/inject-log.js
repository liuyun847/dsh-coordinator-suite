/**
 * 看板消息**投递日志**(第二十轮,2026-12-01):把每一次「插件想往会话里塞一条看板消息」的
 * 结果写进一个可以直接打开的文件。
 *
 * ## 为什么要单开这个文件
 * 2026-12-01 的事故:用户在「任务」页新建任务,模型收到了注入却没处理。
 * 反解会话日志能看到 splice 与消费记录,但**看不到插件侧发生了什么** —— 投递到底发没发、
 * 走的哪条通道、被哪道闸拦下的、还是发出去被静默丢弃,全都没有痕迹。
 * 宿主 logger 在本机**不落盘**(与 title-log 同一结论),只发 logger 等于没有证据。
 *
 * ## 与 title-log.js 的关系
 * 写法、路径推算、轮转、失败吞掉,全部照搬 lib/title-log.js —— 两个文件的差异只有
 * 文件名、环境变量名与字段口径。**不 import 任何宿主包**,纯 node 可直接单测。
 *
 * ## 口径
 *   · 每次投递记一条 JSON:at / kind / delivered / through / reason / messageId;
 *   · **只追加**,每行一个 JSON;单文件 256 KB 上限,超了整体改名成 .1(只留一代);
 *   · **任何失败都吞掉**:日志坏掉绝不能影响投递(本插件的底线);
 *   · 路径 <profile>/logs/taskboard-inject.log;环境变量 DSH_TASKBOARD_INJECT_LOG 可覆盖
 *     (单测靠它写进临时目录,避免把测试噪音灌进生产日志)。
 */

import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/** 日志文件大小上限(字节)。超过就轮转成 .1,只留一代。 */
export const INJECT_LOG_MAX_BYTES = 256 * 1024

/** 单条日志里保留的字符串字段上限(字符),防止一条超长原因把文件撑爆。 */
export const INJECT_LOG_TEXT_LIMIT = 400

/** 覆盖日志路径的环境变量名(单测与排障用)。 */
export const INJECT_LOG_ENV = 'DSH_TASKBOARD_INJECT_LOG'

/**
 * 推算本机 profile 目录。
 *
 * 与 title-log.js 的 resolveProfileDir 同一口径:只有能从环境变量推出路径时才用,
 * 否则返回 undefined(调用方退到 tmpdir)。不猜、不扫盘 —— 猜错会把日志写到别人的目录里。
 *
 * @param {Record<string, string|undefined>} [env] 环境变量(默认 process.env,单测可注入)。
 * @returns {string|undefined} 绝对路径;推不出来时 undefined。
 */
export function resolveInjectProfileDir(env) {
  const source = env ?? {}
  const userProfile = typeof source.USERPROFILE === 'string' && source.USERPROFILE.length > 0 ? source.USERPROFILE : undefined
  const dshHome = typeof source.DSH_HOME === 'string' && source.DSH_HOME.length > 0
    ? source.DSH_HOME
    : (userProfile === undefined ? undefined : join(userProfile, '.dsh'))
  if (dshHome === undefined) return undefined
  const profile = typeof source.DSH_PROFILE === 'string' && source.DSH_PROFILE.length > 0 ? source.DSH_PROFILE : 'desktop'
  return join(dshHome, 'profiles', profile)
}

/**
 * 投递日志文件的绝对路径。
 *
 * @param {Record<string, string|undefined>} [env] 环境变量(单测可注入)。
 * @returns {string} 日志文件绝对路径。
 */
export function injectLogPath(env) {
  const profileDir = resolveInjectProfileDir(env)
  if (profileDir !== undefined) return join(profileDir, 'logs', 'taskboard-inject.log')
  return join(tmpdir(), 'dsh-taskboard-inject.log')
}

/** 路径只算一次(宿主进程里环境不会变)。 */
let cachedPath

/**
 * 取日志路径(带缓存)。环境变量 {@link INJECT_LOG_ENV} 优先。
 * @param {Record<string, string|undefined>} [env] 环境变量(单测可注入)。
 * @returns {string} 日志文件绝对路径。
 */
export function currentInjectLogPath(env) {
  const source = env ?? process.env
  const override = typeof source[INJECT_LOG_ENV] === 'string' ? source[INJECT_LOG_ENV].trim() : ''
  if (override.length > 0) return override
  if (env !== undefined) return injectLogPath(env)
  if (cachedPath === undefined) cachedPath = injectLogPath(process.env)
  return cachedPath
}

/**
 * 超过上限就把当前文件轮转成 .1(覆盖上一代)。
 *
 * @param {string} file 日志文件路径。
 * @returns {void}
 */
function rotateIfNeeded(file) {
  let size
  try {
    size = statSync(file).size
  } catch {
    return
  }
  if (size < INJECT_LOG_MAX_BYTES) return
  try {
    renameSync(file, file + '.1')
  } catch {
    // 轮转失败(被占用等)不致命:继续追加,只是文件会更大一点
  }
}

/**
 * 截断过长的字符串字段,并丢掉 undefined/null(让每行都短、都可读)。
 *
 * @param {object|undefined} fields 原始字段。
 * @returns {object} 可安全序列化的字段。
 */
function trimInjectFields(fields) {
  const out = {}
  if (fields === null || typeof fields !== 'object') return out
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue
    if (value instanceof Error) {
      out[key] = String(value.message ?? value)
    } else if (typeof value === 'string') {
      out[key] = value.length > INJECT_LOG_TEXT_LIMIT ? value.slice(0, INJECT_LOG_TEXT_LIMIT) + '…(' + value.length + ' 字符)' : value
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value
    } else {
      try {
        out[key] = JSON.parse(JSON.stringify(value))
      } catch {
        out[key] = String(value)
      }
    }
  }
  return out
}

/**
 * 把一条投递记录追加到日志。**永远不抛**。
 *
 * 字段口径(验收要求的就是这六个):
 *   · kind      —— taskboard | taskboard-review | decision;
 *   · delivered —— true / false;
 *   · through   —— steer | followup | queue | pre-step | none;
 *   · reason    —— 失败或抑制原因(成功时是 'ok');
 *   · messageId —— 那条消息的 id(拿不到就不写这个键)。
 *
 * @param {object} record 记录字段({kind, delivered, through, reason, messageId, …})。
 * @param {{path?: string}} [options] 覆盖路径(单测用)。
 * @returns {string|undefined} 写入的整行(便于单测断言);写失败时 undefined。
 */
export function logInject(record, options) {
  try {
    const file = typeof options?.path === 'string' && options.path.length > 0 ? options.path : currentInjectLogPath()
    const line = JSON.stringify({ at: new Date().toISOString(), ...trimInjectFields(record) })
    mkdirSync(dirname(file), { recursive: true })
    rotateIfNeeded(file)
    appendFileSync(file, line + '\n', 'utf8')
    return line
  } catch {
    return undefined
  }
}

/**
 * 读回最近 N 行日志(排障/自检用)。
 *
 * @param {number} [limit] 最多读几行(默认 20)。
 * @param {{path?: string}} [options] 覆盖路径(单测用)。
 * @returns {string[]} 日志行(最旧在前);文件不存在时是空数组。
 */
export function readInjectLogTail(limit, options) {
  try {
    const file = typeof options?.path === 'string' && options.path.length > 0 ? options.path : currentInjectLogPath()
    const text = readFileSync(file, 'utf8')
    const lines = text.split(/\r?\n/u).filter((line) => line.trim().length > 0)
    const count = Number.isSafeInteger(limit) && limit > 0 ? limit : 20
    return lines.slice(-count)
  } catch {
    return []
  }
}
