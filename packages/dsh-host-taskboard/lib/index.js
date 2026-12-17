/**
 * dsh-host-taskboard 的入口(Cordis 模块插件:导出 name / inject / apply)。
 *
 * **宿主依赖只有两个**:@deepseek-ai/dsh-session-store 的 appendPluginRecord(写 plugin record 只能走它 ——
 * Session 的 #appendRecord 是私有的,而 session.append() 会按"未知事件类型"拒收)与
 * @deepseek-ai/dsh-llm 的 createUserMessage(造 pre-step notice 那条用户消息;action-cards 同款)。
 * 两者都在 apply 里**懒加载**,不是顶层静态 import,理由有两条:
 *   1. 本包在 profile 里是 file: 依赖,纯 node 下解析不到 @deepseek-ai/*(那些包在 app.asar 里);
 *      顶层静态 import 会让"离线加载入口 / 单测 / 语法检查"全部 ERR_MODULE_NOT_FOUND。
 *   2. 宿主进程里(宿主加载器对 @deepseek-ai/* 有解析兜底)它能正常解析。这里只是把它推迟到真正
 *      要用它的那一刻,失败会以一条明确的错误抛出(而不是静默降级)。
 *
 * 真正的逻辑在 lib/plugin.js:那里不 import 任何宿主包,单测用 mock ctx + mock appendPluginRecord
 * (第四轮起模型侧只有写/改与读,作答只在页面;第九轮起写/改可把已作废项标完成,
 *  见 lib/plugin.js 的 checkPageRequest / decisions[].dismiss)
 * 就能把工具名 / 路由 / 投影 key / notice 全都断言一遍。
 *
 * **第十八轮(2026-11-26)新增第三样宿主依赖**:@deepseek-ai/dsh-llm 的 BlockAssembler,
 * 以及 lib/title.js 的 generateTitle —— 用来把用户输入的**全文**转成一句短标题。
 * 它走 `ctx.llm.prepareCall()` 的一次性调用(不经 Agent、不占主会话轮次、不阻塞页面回执);
 * 装配失败只是"标题退回本地截取",**不影响**本插件其余能力(所以那一段是尽力装配,不抛)。
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/**
 * **缓存键透传(第十四轮)**:宿主的挂载点是 `lib/index.js?v=N`,而那个 `?v=` 只给 index.js 破缓存 ——
 * ESM 按解析出来的 URL 缓存,静态 `import './plugin.js'` 会命中进程里原有的那一份,于是
 * "改了 plugin.js / board.js、重组合后行为没变"(`taskboard_list` 仍输出旧文案就是这么来的)。
 * 所以这里把挂载 URL 的查询串**原样带到下层**。纯 node 单测/自检直接 import 本入口(没有 ?v)时,
 * 下层加载的就是 `./plugin.js` 本身,与测试里的静态 import 是同一个模块实例。
 */
const CACHE_QUERY = new URL(import.meta.url).search

/** plugin.js 的实际加载 URL(排障用:与宿主日志里的挂载 ?v= 对一下就知透传有没有生效)。 */
export const PLUGIN_MODULE_HREF = new URL('./plugin.js' + CACHE_QUERY, import.meta.url).href

const plugin = await import(PLUGIN_MODULE_HREF)
const { createTaskboard } = plugin

export const inject = plugin.inject
export const name = plugin.name

/** 缓存宿主模块(app 生命周期内只解析一次)。 */
let hostModules

/** 需要从宿主树里取的包(不含 `@deepseek-ai/` 前缀)。 */
const HOST_PACKAGES = { session: 'dsh-session-store', llm: 'dsh-llm' }

/**
 * 取一个宿主包:先按裸说明符 import(宿主加载器有解析兜底),失败再退回安装目录里的 asar 绝对路径。
 *
 * 为什么要兜底:本插件挂在**协调者预设**里,预设树的解析基准是 profile 目录,而 profile 的
 * node_modules 里并没有 @deepseek-ai/dsh-session-store 这些包(它们在 app.asar 内)。兜底路径
 * `<resources>/app.asar/dsh/node_modules/@deepseek-ai/<pkg>/lib/index.js` 在 Electron 的 asar
 * fs 层是可 import 的(本机 Electron 运行时已实测可用)。
 *
 * @param {string} shortName `dsh-session` / `dsh-llm`。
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
  throw new Error('[taskboard] 解析 @deepseek-ai/' + shortName + ' 失败,三条路都不通:'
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
      throw new Error('[taskboard] 加载 @deepseek-ai/dsh-session-store 失败。本插件必须在 DSH 宿主进程里运行。\n'
        + String(error?.message ?? error))
    }
    try {
      llmModule = await importHostPackage(HOST_PACKAGES.llm)
    } catch (error) {
      throw new Error('[taskboard] 加载 @deepseek-ai/dsh-llm 失败(pre-step 通知要用它的 createUserMessage)。\n'
        + String(error?.message ?? error))
    }
    const appendPluginRecord = sessionModule?.appendPluginRecord
    if (typeof appendPluginRecord !== 'function') {
      throw new Error('[taskboard] @deepseek-ai/dsh-session-store 没有导出 appendPluginRecord,看板写不进会话日志')
    }
    const createUserMessage = llmModule?.createUserMessage
    if (typeof createUserMessage !== 'function') {
      throw new Error('[taskboard] @deepseek-ai/dsh-llm 没有导出 createUserMessage,pre-step 通知造不出来')
    }
    // 第十八轮:短标题生成要的流装配器。**装配失败不抛**:没有它只是"标题退回本地截取",
    // 看板其余能力照常 —— 一个可选能力不该让整份依赖加载失败。
    const BlockAssembler = llmModule?.BlockAssembler
    hostModules = { appendPluginRecord, createUserMessage, BlockAssembler }
  }
  return hostModules
}

/**
 * 把宿主 dsh-llm 的装配器与 title.js 的生成器拼成 plugin.js 认的 `titleDeps`(2026-11-30 抽出)。
 *
 * **为什么要单独成函数**:这里到 plugin.js 之间是一个纯字面量的契约(`generate` 这个名字),
 * 拼错了不会抛任何错 —— plugin.js 只是 `return false` 然后悄悄退回"原文截取"。上一版正是把
 * 键名写成 `generateTitle` 而没人发现。抽出来才能被单测直接断言(见 test/plugin.test.mjs 的
 * 「第十八轮⑨」),让这个接缝有回归防线。
 *
 * @param {{BlockAssembler?: Function, generateTitle?: Function}} parts 两半依赖(缺一即不成)。
 * @returns {{BlockAssembler: Function, generate: Function}|undefined} 装配好的引擎;缺件时 undefined。
 */
export function buildTitleDeps(parts) {
  const BlockAssembler = parts?.BlockAssembler
  const generateTitle = parts?.generateTitle
  if (typeof BlockAssembler !== 'function' || typeof generateTitle !== 'function') return undefined
  // ⚠ 键名 generate 是 plugin.js requestTitle 的硬契约,改名等于关闭整个功能(见上面的注释)
  return { BlockAssembler, generate: generateTitle }
}

/**
 * 装上本插件(async:要等宿主模块解析 —— Cordis 会 await apply 返回的 thenable)。
 *
 * **失败不抛出**:本插件挂在协调者预设里,而 `mountPreset` 对 failed 行是整份预设拒挂
 * (`dsh-agent-preset-registry/lib/index.js:228-230`)。所以依赖解析失败时只写 stderr 并返回,
 * 让预设其余部分照常可用;排障看启动日志里的 `[taskboard]` 行。
 *
 * @param {object} ctx Cordis 上下文。
 * @param {object} [config] 本插件没有配置项(留参数是为了与宿主插件签名一致)。
 * @returns {Promise<void>} 装完(或安全降级)即 resolve。
 */
export async function apply(ctx, config) {
  let deps
  try {
    deps = await hostDeps()
  } catch (error) {
    console.error('[taskboard] 依赖加载失败,本插件不注册任何能力(协调者预设其余部分不受影响):\n'
      + String(error?.message ?? error))
    return
  }
  try {
    // 第十八轮:标题生成引擎(尽力装配)。dsh-llm 的 BlockAssembler + lib/title.js 的 generateTitle,
    // 缺任何一个 → title.js 那段就不装,plugin.js 见 titleDeps 为空即走本地截取兜底。
    //
    // ⚠ 键名必须是 `generate`(2026-11-30 修):plugin.js 的 requestTitle 只认
    // `typeof engine.generate === 'function'`,拿不到就 return false → 直接走截取兜底。
    // 这里原先写成 `generateTitle`(title.js 的导出名),于是**每一任务都静默退化为自动截取**,
    // 而且因为 requestTitle 提前 return,连一条 warn 都不会有(没有 llm 调用、没有错误)。
    // 别把键名改回 `generateTitle`:那正是本 bug。title.js 的导出名保持不动(单测按它 import)。
    let titleDeps
    try {
      const titleModule = await import(new URL('./title.js' + CACHE_QUERY, import.meta.url).href)
      titleDeps = buildTitleDeps({ BlockAssembler: deps.BlockAssembler, generateTitle: titleModule.generateTitle })
    } catch (error) {
      console.error('[taskboard] 短标题生成模块加载失败,新建任务会用原文截取当标题:\n'
        + String(error?.message ?? error))
    }
    createTaskboard({ ...deps, titleDeps }).apply(ctx, config)
  } catch (error) {
    console.error('[taskboard] apply 失败,本插件不注册任何能力(协调者预设其余部分不受影响):\n'
      + String(error?.stack ?? error))
    return
  }
  console.log('[taskboard] apply: 投影 taskboard + 工具 taskboard_upsert / taskboard_list(模型不能作答,只能标作废) / taskboard_assign_agents(指派代理名单,与旧 label 取并集)'
    + ' + 路由 /api/taskboard/write(仅页面:answer-decision / append-subtask / shelve)'
    + ' + 直接 steer notice(插话;pre-step 兜底)'
    + ' + 收口提醒(只在有「等模型」条目时每轮一条,全在等用户就停)'
    + ' + 挂起必须给理由(一条待决策项或一段不可行原因;旧数据读时补默认原因)'
    + ' + 人侧挂起(op:shelve,理由必填 ≥4 字,只能往下)'
    + ' + 子任务产物清单 artifacts(≤8 条,整份替换)'
    + ' + 决策项必须挂子任务(旧数据读时挂到子任务/补「待定事项」)+ 子任务闸门(有未答项不许 done)'
    + ' + 模型可把已作废/过时的决策项用 decisions[].dismiss 标完成(settledBy=model,与用户作答区分)'
    + ' + 新建任务的全文进 detail,短标题由一次独立模型调用生成(旁路,不占主会话轮次;失败退回原文截取)')
}
