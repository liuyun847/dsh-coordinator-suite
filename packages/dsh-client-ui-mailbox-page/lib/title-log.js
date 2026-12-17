/**
 * 信箱短标题生成的**落盘日志**(照 dsh-host-taskboard 的 lib/title-log.js,2026-12-14)。
 *
 * ## 为什么要单开一个文件(而不是只发 ctx.logger)
 * 宿主 logger 在本机**不落盘** —— 启动日志里找不到 [mailbox] 的 warn 行,于是
 * "标题为什么失败(max-tokens / empty-title / no-route / error:…)"在重启之后就不可观测了。
 * 失败原因另有一份跟着串走(thread.titleError,页面上直接看得到);这里是**跨重启**的那一份。
 *
 * ## 为什么落在 profile 目录而不是 stateDir
 * process.cwd() 在宿主里是启动目录,不可靠;<DSH_HOME>/profiles/<name>/ 才是插件日志的合适落点。
 * 这里取 <profile>/logs/mailbox-title.log;
 * profile 从 DSH_HOME / USERPROFILE 推算,推算不出来就退到 os.tmpdir()(有总比没有强)。
 *
 * ## 口径
 *   · **只追加**,每行 "<ISO 时间> <JSON>",JSON 里含 event / reason / 路由 / 耗时 / 文本摘要;
 *   · **单文件 256 KB 上限**:超了就整体改名成 .1(只留一代),不会无限长;
 *   · **任何失败都吞掉**:日志坏掉绝不能影响建串(本插件的底线);
 *   · 本文件**不 import 任何宿主包**,纯 node 可直接单测。
 */

import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/** 日志文件大小上限(字节)。超过就轮转成 .1,只留一代。 */
export const TITLE_LOG_MAX_BYTES = 256 * 1024

/** 单条日志里保留的模型输出/错误文本上限(字符),防止一条超长错误把文件撑爆。 */
export const TITLE_LOG_TEXT_LIMIT = 600

/**
 * 推算本机 profile 目录。
 *
 * 保守做法:只有能从环境变量推出路径时才用,否则返回 undefined(调用方退到 tmpdir)。
 * 不猜、不扫盘 —— 猜错会把日志写到别人的目录里。
 *
 * @param {Record<string, string|undefined>} [env] 环境变量(默认 process.env,单测可注入)。
 * @returns {string|undefined} 绝对路径;推不出来时 undefined。
 */
export function resolveProfileDir(env) {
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
 * 标题日志文件的绝对路径。
 *
 * @param {Record<string, string|undefined>} [env] 环境变量(单测可注入)。
 * @returns {string} 日志文件绝对路径。
 */
export function titleLogPath(env) {
  const profileDir = resolveProfileDir(env)
  if (profileDir !== undefined) return join(profileDir, 'logs', 'mailbox-title.log')
  return join(tmpdir(), 'dsh-mailbox-title.log')
}

/** 路径只算一次(宿主进程里环境不会变)。 */
let cachedPath

/**
 * 覆盖日志路径的环境变量名。
 *
 * 排障时可以指到别处;**单测靠它把日志写进临时目录**,避免把测试噪音灌进生产日志
 * (任务板那边发生过:跑一遍 node --test 就在生产日志里留下几十条假记录)。
 */
export const TITLE_LOG_ENV = 'DSH_MAILBOX_TITLE_LOG'

/**
 * 取日志路径(带缓存)。环境变量 {@link TITLE_LOG_ENV} 优先。
 * @param {Record<string, string|undefined>} [env] 环境变量(单测可注入)。
 * @returns {string} 日志文件绝对路径。
 */
export function currentTitleLogPath(env) {
  const source = env ?? process.env
  const override = typeof source[TITLE_LOG_ENV] === 'string' ? source[TITLE_LOG_ENV].trim() : ''
  if (override.length > 0) return override
  if (env !== undefined) return titleLogPath(env)
  if (cachedPath === undefined) cachedPath = titleLogPath(process.env)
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
  if (size < TITLE_LOG_MAX_BYTES) return
  try {
    renameSync(file, file + '.1')
  } catch {
    // 轮转失败(被占用等)不致命:继续追加,只是文件会更大一点
  }
}

/**
 * 把一条标题生成事件追加到日志文件。**永远不抛**。
 *
 * @param {string} event 事件名:start / ok / fail / skip / fallback。
 * @param {object} fields 事件字段(reason / provider / model / ms / title / text / error …)。
 * @param {{path?: string}} [options] 覆盖路径(单测用)。
 * @returns {string|undefined} 写入的整行(便于单测断言);写失败时 undefined。
 */
export function logTitleEvent(event, fields, options) {
  try {
    const file = typeof options?.path === 'string' && options.path.length > 0 ? options.path : currentTitleLogPath()
    const record = { at: new Date().toISOString(), event, ...trimFields(fields) }
    const line = JSON.stringify(record)
    mkdirSync(dirname(file), { recursive: true })
    rotateIfNeeded(file)
    appendFileSync(file, line + '\n', 'utf8')
    return line
  } catch {
    return undefined
  }
}

/**
 * 截断过长的字符串字段,并丢掉 undefined/null(让每行都短、都可读)。
 *
 * @param {object|undefined} fields 原始字段。
 * @returns {object} 可安全序列化的字段。
 */
function trimFields(fields) {
  const out = {}
  if (fields === null || typeof fields !== 'object') return out
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue
    if (value instanceof Error) {
      out[key] = String(value.message ?? value)
    } else if (typeof value === 'string') {
      out[key] = value.length > TITLE_LOG_TEXT_LIMIT ? value.slice(0, TITLE_LOG_TEXT_LIMIT) + '…(' + value.length + ' 字符)' : value
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      out[key] = value
    } else if (Array.isArray(value)) {
      // 数组(如 blockTypes)原样保留,让每行都是合法 JSON、读回来还是数组
      out[key] = value.slice(0, 20).map((item) => (typeof item === 'string' || typeof item === 'number' ? item : String(item)))
    } else {
      // 普通对象(如 usage:{in,out})原样保留,不做二次字符串化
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
 * 读回最近 N 行日志(排障/自检用)。
 *
 * @param {number} [limit] 最多读几行(默认 20)。
 * @param {{path?: string}} [options] 覆盖路径(单测用)。
 * @returns {string[]} 日志行(最旧在前);文件不存在时是空数组。
 */
export function readTitleLogTail(limit, options) {
  try {
    const file = typeof options?.path === 'string' && options.path.length > 0 ? options.path : currentTitleLogPath()
    const text = readFileSync(file, 'utf8')
    const lines = text.split(/\r?\n/u).filter((line) => line.trim().length > 0)
    const count = Number.isSafeInteger(limit) && limit > 0 ? limit : 20
    return lines.slice(-count)
  } catch {
    return []
  }
}
