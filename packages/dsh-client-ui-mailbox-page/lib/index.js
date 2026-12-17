/**
 * 入口(Cordis 模块插件:导出 name / inject / apply)—— 本包是**双半身**:
 *   · lib/client.js:浏览器端「信箱」页(conversation.view 插槽,id mailbox / order 3);
 *   · lib/index.js:**宿主半身**(本文件):信箱投影 + 四个工具(含主会话归档 mailbox_create_thread)+ 两条 /api 路由 + 输入转发 + 未回复提醒。
 *
 * **宿主依赖只有两个**:@deepseek-ai/dsh-session-store 的 appendPluginRecord(写 plugin record 只能走它 ——
 * Session 的 #appendRecord 是私有的,而 session.append() 会按"未知事件类型"拒收)与
 * @deepseek-ai/dsh-llm 的 createUserMessage(造 notice / 提醒那条用户消息;action-cards 同款)。
 *
 * 2026-12-14 起还要 @deepseek-ai/dsh-llm 的 **BlockAssembler**(短标题生成的流装配器,可选:拿不到只是
 * 标题退回正文首行);生成逻辑在 lib/title.js,装配在这里做(plugin.js 不 import 任何宿主包)。
 * 两者都在 apply 里**懒加载**,不是顶层静态 import,理由有两条:
 *   1. 本包在 profile 里是 file: 依赖,纯 node 下解析不到 @deepseek-ai/*(那些包在 app.asar 里);
 *      顶层静态 import 会让"离线加载入口 / 单测 / 语法检查"全部 ERR_MODULE_NOT_FOUND。
 *   2. 宿主进程里(profile 的 node_modules 有宿主加载器的解析兜底)它能正常解析 —— 同包的
 *      dsh-host-taskboard 就是这么干的。这里只是把它推迟到真正要用它的那一刻,失败会以一条
 *      明确的错误抛出(而不是静默降级)。
 *
 * 真正的逻辑在 lib/plugin.js:那里不 import 任何宿主包,单测用 mock ctx + mock appendPluginRecord
 * 就能把工具名 / 路由 / 投影 key / notice / 提醒全都断言一遍。
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * **缓存键透传**:宿主的挂载点是本文件(可能带 ?v=),而那个 ?v= 只给本文件破缓存 ——
 * ESM 按解析出来的 URL 缓存,静态 import './plugin.js' 会命中进程里原有的那一份,于是
 * "改了 plugin.js / mailbox.js、重组合后行为没变"。所以这里把挂载 URL 的查询串**原样带到下层**。
 * 纯 node 单测/自检直接 import 本入口(没有 ?v)时,下层加载的就是 './plugin.js' 本身。
 */
const CACHE_QUERY = new URL(import.meta.url).search

/** plugin.js 的实际加载 URL(排障用:与宿主日志里的挂载 ?v= 对一下就知透传有没有生效)。 */
export const PLUGIN_MODULE_HREF = new URL('./plugin.js' + CACHE_QUERY, import.meta.url).href

const plugin = await import(PLUGIN_MODULE_HREF)
const { createMailbox } = plugin

export const inject = plugin.inject
export const name = plugin.name

/** 缓存宿主模块(app 生命周期内只解析一次)。 */
let hostModules

/** 需要从宿主树里取的包(不含 @deepseek-ai/ 前缀)。 */
const HOST_PACKAGES = { session: 'dsh-session-store', llm: 'dsh-llm' }

/**
 * 取一个宿主包:先按裸说明符 import(宿主加载器有 profile 解析兜底),失败再退回安装目录里的 asar 绝对路径。
 *
 * 为什么要兜底:profile 的 node_modules 里并没有 @deepseek-ai/dsh-session-store 这些包(它们在 app.asar 内)。
 * 兜底路径 <resources>/app.asar/dsh/node_modules/@deepseek-ai/<pkg>/lib/index.js 在 Electron 的 asar
 * fs 层是可 import 的(任务板插件在本机实测可用,同一套写法)。
 *
 * @param {string} shortName dsh-session / dsh-llm。
 * @returns {Promise<object>} 模块命名空间。
 * @throws {Error} 三条路都失败(错误里逐条列出原因,便于按行排障)。
 */
async function importHostPackage(shortName) {
  const attempts = ['@deepseek-ai/' + shortName]
  const resources = typeof process.resourcesPath === 'string' ? process.resourcesPath : undefined
  if (resources !== undefined) {
    for (const root of ['app.asar', 'app.asar.unpacked']) {
      attempts.push(pathToFileURL(join(resources, root, 'dsh', 'node_modules', '@deepseek-ai', shortName, 'lib', 'index.js')).href)
    }
  }
  const failures = []
  for (const specifier of attempts) {
    try {
      return await import(specifier)
    } catch (error) {
      failures.push(specifier + ' → ' + String(error?.message ?? error))
    }
  }
  throw new Error('[mailbox] 解析 @deepseek-ai/' + shortName + ' 失败,三条路都不通:'
    + '\n  - ' + failures.join('\n  - '))
}

/**
 * 取宿主依赖模块(一次解析,之后复用)。
 * @returns {Promise<{appendPluginRecord: Function, createUserMessage: Function}>} 两个函数。
 * @throws {Error} 模块解析失败或缺导出(带可操作的中文提示)。
 */
async function hostDeps() {
  if (hostModules === undefined) {
    let sessionModule
    let llmModule
    try {
      sessionModule = await importHostPackage(HOST_PACKAGES.session)
    } catch (error) {
      throw new Error('[mailbox] 加载 @deepseek-ai/dsh-session-store 失败。本插件必须在 DSH 宿主进程里运行。\n'
        + String(error?.message ?? error))
    }
    try {
      llmModule = await importHostPackage(HOST_PACKAGES.llm)
    } catch (error) {
      throw new Error('[mailbox] 加载 @deepseek-ai/dsh-llm 失败(notice 要用它的 createUserMessage)。\n'
        + String(error?.message ?? error))
    }
    const appendPluginRecord = sessionModule?.appendPluginRecord
    if (typeof appendPluginRecord !== 'function') {
      throw new Error('[mailbox] @deepseek-ai/dsh-session-store 没有导出 appendPluginRecord,信箱写不进会话日志')
    }
    const createUserMessage = llmModule?.createUserMessage
    if (typeof createUserMessage !== 'function') {
      throw new Error('[mailbox] @deepseek-ai/dsh-llm 没有导出 createUserMessage,notice 造不出来')
    }
    // 2026-12-14:短标题生成要的流装配器。**装配失败不抛**:没有它只是"标题退回正文首行",
    // 信箱其余能力照常 —— 一个可选能力不该让整份依赖加载失败(任务板同款口径)。
    const BlockAssembler = llmModule?.BlockAssembler
    hostModules = { appendPluginRecord, createUserMessage, BlockAssembler }
  }
  return hostModules
}

/**
 * 把宿主 dsh-llm 的装配器与 lib/title.js 的生成器拼成 plugin.js 认的**引擎**(2026-12-14)。
 *
 * **为什么单独成函数并导出**:这里到 plugin.js 的 buildTitleRuntime 之间是纯字面量契约
 * (`generate` 这个名字),拼错了不抛错、只是悄悄退回"正文首行截取"。任务板 2026-11-30 的键名
 * bug(generateTitle ≠ generate)让**每个任务**都静默退化了一整天,所以这条接缝必须有单测钉住。
 *
 * @param {{BlockAssembler?: Function, generateTitle?: Function}} parts 两半依赖(缺一即不成)。
 * @returns {{BlockAssembler: Function, generate: Function}|undefined} 装配好的引擎;缺件时 undefined。
 */
export function buildTitleDeps(parts) {
  const BlockAssembler = parts?.BlockAssembler
  const generateTitle = parts?.generateTitle
  if (typeof BlockAssembler !== 'function' || typeof generateTitle !== 'function') return undefined
  // ⚠ 键名 generate 是 plugin.js 的硬契约,改名等于关闭整个功能(见上面的注释)
  return { BlockAssembler, generate: generateTitle }
}

/**
 * 装上本插件(async:要等宿主模块解析 —— Cordis 会 await apply 返回的 thenable)。
 *
 * **失败不抛出**:本包以组合包(bundle)形式挂在 profile 根层,apply 抛错会让整条挂载行失败,
 * 而它同时承载浏览器端的「信箱」页。所以依赖解析失败时只写 stderr 并返回 ——
 * 页面照旧打开(只是没有数据),排障看启动日志里的 [mailbox] 行。
 *
 * @param {object} ctx Cordis 上下文。
 * @param {object} [config] 本插件没有配置项。
 * @returns {Promise<void>} 装完(或安全降级)即 resolve。
 */
export async function apply(ctx, config) {
  let deps
  try {
    deps = await hostDeps()
  } catch (error) {
    console.error('[mailbox] 依赖加载失败,宿主半身不注册任何能力(浏览器端页面不受影响):\n'
      + String(error?.message ?? error))
    return
  }
  try {
    // 2026-12-14:短标题生成引擎(尽力装配)。dsh-llm 的 BlockAssembler + lib/title.js 的 generateTitle,
    // 缺任何一个 → 引擎 undefined → plugin.js 的 requestTitle 返回 {started:false} → 标题停在"正文首行 / 180 字节"。
    let titleDeps
    try {
      const titleModule = await import(new URL('./title.js' + CACHE_QUERY, import.meta.url).href)
      titleDeps = buildTitleDeps({ BlockAssembler: deps.BlockAssembler, generateTitle: titleModule.generateTitle })
    } catch (error) {
      console.error('[mailbox] 短标题生成模块加载失败,新串会用正文首行当标题:\n' + String(error?.message ?? error))
    }
    createMailbox({ ...deps, titleDeps }).apply(ctx, config)
  } catch (error) {
    console.error('[mailbox] apply 失败,宿主半身不注册任何能力:\n' + String(error?.stack ?? error))
    return
  }
  console.log('[mailbox] apply: 投影 mailbox + 工具 mailbox_list / mailbox_read / mailbox_reply / mailbox_create_thread(仅主会话归档) / mailbox_assign_agents(指派代理名单,与旧 label 取并集)'
    + ' + 路由 /api/mailbox/write(仅页面)与 /api/mailbox/attachment(贴图)'
    + ' + 输入整段转发(followup 送达;pre-step 兜底)'
    + ' + 未回复提醒(会话停下且有串待回复时 followup;按 [mailbox=串id] 标签 ∪ 串的 assignedAgents 里 running 的代理,逐串判定是否还有人在做)'
    + ' + 回复幂等(相邻重复的 model 回复不重复落盘)与挂载时清理历史重复'
    + ' + 短标题(用户没填主题的新串:一次独立模型调用生成;失败退回正文首行 180 字节并记 titleError)')
}
