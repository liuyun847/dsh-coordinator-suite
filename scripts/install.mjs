#!/usr/bin/env node
/**
 * 把 dsh-coordinator-suite 安装进指定的 DSH profile。
 *
 * 做四件事：
 *   1. 以 link: 依赖把本仓库 packages/ 下的 8 个包写进 profile/package.json；
 *   2. 把 6 个组合包加入 dsh.profile.bundles，并确保 taskboard / ptc-lazy 不在全局 bundles；
 *   3. 仅当 profile 的 cordis.patch.yml 还没有 agent-default-model 行时，追加默认模型 auto/auto；
 *   4. 调用 DSH 的插件安装入口（等价于在该 profile 目录执行 pnpm install）。
 *
 * 默认幂等：第二次运行没有元数据变更、不建新备份。修改前把将要写入的文件备份到
 * <profile>/.dsh-suite-backup/<时间戳>/。绝不整文件覆盖 cordis.patch.yml 的其它配置。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PACKAGES, PROFILE_BUNDLES, DEPENDENCY_ONLY, SUITE_VERSION } from './suite-manifest.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..')
const IS_WIN = process.platform === 'win32'
const DEFAULT_MODEL_ID = 'agent-default-model'

function usage() {
  console.log(`dsh-coordinator-suite 安装器 v${SUITE_VERSION}

用法：
  node scripts/install.mjs --profile <名字> [选项]
  node scripts/install.mjs --profile-dir <目录> [选项]

目标 profile：
  --profile <名字>       必填（或用 --profile-dir）。不会从环境变量 DSH_PROFILE 自动取目标。
  --dsh-home <目录>      DSH_HOME；缺省取环境变量 DSH_HOME，否则 ~/.dsh
  --profile-dir <目录>   直接指定 profile 目录（绕过 DSH_HOME/profiles/<名字> 布局）
  --allow-desktop        显式允许目标为 desktop 的 profile（默认拒绝；不建议改现役 profile）

选项：
  --create-from <模板>   仅当目标 profile 不存在时，用该内置模板创建（默认 web）
  --dry-run              只打印将要做出的改动，不写文件、不装依赖
  --skip-install         只写 package.json / cordis.patch.yml，不执行依赖安装
  --replace-existing     同名依赖已指向别的来源时，允许改指本仓库（默认拒绝）
  -h, --help             显示本帮助

护栏：
  · 无参运行时即使环境带有 DSH_PROFILE=desktop 也不会采用它，直接拒绝且不写文件。
  · 目标解析为 desktop（--profile desktop 或目录名/路径为 desktop）默认拒绝，必须显式加 --allow-desktop。
  · 所有拒绝都发生在创建 profile、备份与写入之前；--dry-run 同样先过护栏。

示例：
  node scripts/install.mjs --profile suite --dry-run
  node scripts/install.mjs --profile suite
  node scripts/install.mjs --profile suite --dsh-home D:\\dsh-data
  node scripts/install.mjs --profile desktop --allow-desktop --dry-run
`)
}

function fail(message, code = 1) {
  console.error('安装失败：' + message)
  process.exit(code)
}

function parseArgs(argv) {
  const opts = {
    profile: undefined,
    profileExplicit: false,
    envProfile: process.env.DSH_PROFILE || undefined,
    dshHome: process.env.DSH_HOME || undefined,
    dshHomeExplicit: Boolean(process.env.DSH_HOME),
    profileDir: undefined,
    createFrom: 'web',
    dryRun: false,
    skipInstall: false,
    replaceExisting: false,
    allowDesktop: false,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    let arg = argv[i]
    let inline
    if (arg.startsWith('--') && arg.includes('=')) {
      const at = arg.indexOf('=')
      inline = arg.slice(at + 1)
      arg = arg.slice(0, at)
    }
    const take = () => {
      if (inline !== undefined) return inline
      i += 1
      if (i >= argv.length) fail('选项 ' + arg + ' 缺少参数')
      return argv[i]
    }
    switch (arg) {
      case '--profile': opts.profile = take(); opts.profileExplicit = true; break
      case '--dsh-home': opts.dshHome = take(); opts.dshHomeExplicit = true; break
      case '--profile-dir': opts.profileDir = take(); break
      case '--create-from': opts.createFrom = take(); break
      case '--dry-run': opts.dryRun = true; break
      case '--skip-install': opts.skipInstall = true; break
      case '--replace-existing': opts.replaceExisting = true; break
      case '--allow-desktop': opts.allowDesktop = true; break
      case '-h': case '--help': opts.help = true; break
      default: fail('未知选项 ' + arg + '（用 --help 查看用法）')
    }
  }
  return opts
}

/** 运行外部命令；Windows 下经 shell 解析 dsh.cmd / pnpm.cmd。 */
function run(command, args, { cwd, env, timeout = 180000 } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    shell: IS_WIN,
    timeout,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  })
  if (result.error) return { ok: false, status: -1, stdout: result.stdout ?? '', stderr: String(result.error.message ?? result.error) }
  return { ok: result.status === 0, status: result.status ?? -1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

function tail(text, lines = 12) {
  return String(text ?? '').trimEnd().split(/\r?\n/).slice(-lines).join('\n')
}

/** 把默认模型覆盖块追加到 profile 的 cordis.patch.yml；已有该 id 或已有自定义默认模型时不动。 */
function planDefaultModelPatch(text) {
  const lines = String(text ?? '').split(/\r?\n/)
  const content = lines.filter((line) => {
    const t = line.trim()
    return t !== '' && !t.startsWith('#')
  })
  const alreadyHasModelRow = content.some((line) => /^-\s+id:\s*['"]?agent-default-model['"]?\s*(?:#.*)?$/.test(line.trimEnd()))
  if (alreadyHasModelRow) return { changed: false, reason: 'profile 已声明 agent-default-model，保留现有默认模型' }

  const block = [
    '# dsh-coordinator-suite：新会话默认模型指向 llm-auto 的 auto；只在此前没有 agent-default-model 行时追加。',
    '- id: agent-default-model',
    "  name: '@deepseek-ai/dsh-agent-default-model'",
    '  config:',
    '    provider: auto',
    '    model: auto',
    '    reasoningEffort: max',
  ]
  const isEmptyArray = content.length === 0 || (content.length === 1 && content[0].trim() === '[]')
  let next
  if (isEmptyArray) {
    const kept = []
    let removed = false
    for (const line of lines) {
      if (!removed && line.trim() === '[]') { removed = true; continue }
      kept.push(line)
    }
    while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop()
    if (kept.length > 0) kept.push('')
    next = [...kept, ...block].join('\n') + '\n'
  } else {
    next = String(text ?? '').replace(/\s*$/, '') + '\n\n' + block.join('\n') + '\n'
  }
  return { changed: true, text: next, reason: '追加默认模型 override：auto / auto / reasoningEffort max' }
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-')
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.help) { usage(); return }

  const targetExplicit = opts.profileExplicit || opts.profileDir !== undefined
  if (!targetExplicit) {
    const hint = opts.envProfile
      ? '检测到环境变量 DSH_PROFILE=' + opts.envProfile + '，但环境变量不会自动作为安装目标'
      : '未指定目标 profile'
    fail(hint + '。请显式传 --profile <名字> 或 --profile-dir <目录>；本脚本不会采用 DSH_PROFILE，也不会默认改 desktop。\n用 --help 查看用法。')
  }
  const validName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
  if (opts.profileExplicit && !validName.test(opts.profile)) fail('profile 名只允许字母、数字、点、下划线、连字符：' + opts.profile)
  if (!validName.test(opts.createFrom)) fail('模板名不合法：' + opts.createFrom)

  let dshHome = opts.dshHome ? path.resolve(opts.dshHome) : path.join(os.homedir(), '.dsh')
  let profileName = opts.profile
  let profileDir
  let cliTarget = !opts.profileDir
  if (opts.profileDir) {
    profileDir = path.resolve(opts.profileDir)
    profileName = profileName || path.basename(profileDir)
    const parent = path.dirname(profileDir)
    if (!opts.dshHomeExplicit && path.basename(parent) === 'profiles') {
      dshHome = path.dirname(parent)
      cliTarget = true
    } else if (!opts.dshHomeExplicit) {
      cliTarget = false
    }
  } else {
    profileDir = path.join(dshHome, 'profiles', profileName)
  }

  const desktopProfileDir = path.resolve(dshHome, 'profiles', 'desktop')
  const targetIsDesktop = profileName.toLowerCase() === 'desktop'
    || path.basename(profileDir).toLowerCase() === 'desktop'
    || path.resolve(profileDir) === desktopProfileDir
  if (targetIsDesktop && !opts.allowDesktop) {
    fail('目标解析为 desktop（' + profileDir + '）。为避免误改正在使用的现役 profile，默认拒绝写入。请改用独立 profile（如 --profile suite）；如果确实要操作 desktop，请显式同时传入 --allow-desktop，并先备份、退出 DSH。')
  }
  if (targetIsDesktop && opts.allowDesktop) {
    console.log('警告：已通过 --allow-desktop 显式允许 desktop 目标：' + profileDir)
  }

  console.log('=== dsh-coordinator-suite 安装器 v' + SUITE_VERSION + ' ===')
  console.log('仓库：' + REPO_ROOT)
  console.log('目标 profile：' + profileDir)
  if (opts.dryRun) console.log('模式：dry-run（只打印计划，不写入、不安装）')

  // 1) 目标不存在则从内置模板创建
  if (!fs.existsSync(profileDir)) {
    if (opts.dryRun) {
      console.log('[计划] 目标 profile 不存在：将用内置模板 "' + opts.createFrom + '" 创建，然后写入依赖与 bundles。')
      console.log('[计划] 依赖：' + PACKAGES.map((p) => p.name).join('、'))
      console.log('[计划] 追加 bundles：' + PROFILE_BUNDLES.join('、'))
      console.log('[计划] 追加默认模型 override：auto / auto / reasoningEffort max')
      return
    }
    if (!cliTarget) fail('目标目录不存在，且不在 DSH_HOME/profiles/<名字> 布局下，无法自动创建：' + profileDir)
    console.log('目标 profile 不存在，用内置模板 "' + opts.createFrom + '" 创建…')
    const created = run('dsh', [profileName, '--from-default-profile', opts.createFrom, '--dump-config'], {
      env: { DSH_HOME: dshHome, DSH_NO_UPDATE_CHECK: '1' },
    })
    if (!created.ok || !fs.existsSync(path.join(profileDir, 'package.json'))) {
      fail('创建 profile 失败（dsh 是否在 PATH 中？模板名是否正确？）。\n' + tail(created.stdout + '\n' + created.stderr, 20))
    }
    console.log('已创建：' + profileDir)
  } else if (!fs.existsSync(path.join(profileDir, 'package.json'))) {
    fail('目标目录存在但不是 DSH profile（缺 package.json）：' + profileDir)
  }

  const pkgPath = path.join(profileDir, 'package.json')
  const patchPath = path.join(profileDir, 'cordis.patch.yml')
  const lockPath = path.join(profileDir, 'pnpm-lock.yaml')
  const originalPkgText = fs.readFileSync(pkgPath, 'utf8')
  const originalPatchText = fs.existsSync(patchPath) ? fs.readFileSync(patchPath, 'utf8') : ''
  let pkg
  try { pkg = JSON.parse(originalPkgText) } catch (error) { fail('profile package.json 不是合法 JSON：' + error.message) }
  if (typeof pkg !== 'object' || pkg === null || Array.isArray(pkg)) fail('profile package.json 顶层不是对象')

  // 2) 依赖与 bundles 计划
  const conflicts = []
  const addedDeps = []
  const updatedDeps = []
  if (pkg.dependencies === undefined) pkg.dependencies = {}
  if (typeof pkg.dependencies !== 'object' || pkg.dependencies === null || Array.isArray(pkg.dependencies)) fail('profile package.json 的 dependencies 不是对象')
  for (const item of PACKAGES) {
    const pkgDir = path.join(REPO_ROOT, 'packages', item.name)
    if (!fs.existsSync(path.join(pkgDir, 'package.json'))) fail('仓库缺少包：' + pkgDir)
    const spec = 'link:' + pkgDir.replaceAll('\\', '/')
    const previous = pkg.dependencies[item.name]
    if (previous === undefined) {
      pkg.dependencies[item.name] = spec
      addedDeps.push(item.name)
    } else if (previous !== spec) {
      if (!opts.replaceExisting) conflicts.push(item.name + ' 现为 ' + previous)
      else {
        pkg.dependencies[item.name] = spec
        updatedDeps.push(item.name + '：' + previous + ' → ' + spec)
      }
    }
  }
  if (conflicts.length > 0) {
    fail('以下依赖已存在且来源不同，未做任何修改（确认要改用本仓库时加 --replace-existing）：\n  - ' + conflicts.join('\n  - '))
  }

  if (pkg.dsh === undefined) pkg.dsh = {}
  if (typeof pkg.dsh !== 'object' || pkg.dsh === null || Array.isArray(pkg.dsh)) fail('profile package.json 的 dsh 字段不是对象')
  if (pkg.dsh.profile === undefined) pkg.dsh.profile = {}
  if (typeof pkg.dsh.profile !== 'object' || pkg.dsh.profile === null || Array.isArray(pkg.dsh.profile)) fail('profile package.json 的 dsh.profile 字段不是对象')
  const beforeBundles = Array.isArray(pkg.dsh.profile.bundles) ? [...pkg.dsh.profile.bundles] : []
  const bundles = [...beforeBundles]
  const removedBundles = []
  for (const name of DEPENDENCY_ONLY) {
    if (bundles.includes(name)) {
      removedBundles.push(name)
      bundles.splice(bundles.indexOf(name), 1)
    }
  }
  const addedBundles = []
  for (const name of PROFILE_BUNDLES) {
    if (!bundles.includes(name)) { bundles.push(name); addedBundles.push(name) }
  }
  pkg.dsh.profile.bundles = bundles

  const pkgChanged = JSON.stringify(JSON.parse(originalPkgText)) !== JSON.stringify(pkg)
  const newPkgText = JSON.stringify(pkg, null, 2) + '\n'

  // 3) 默认模型仅补缺省
  const patchPlan = planDefaultModelPatch(originalPatchText)
  const patchChanged = patchPlan.changed && patchPlan.text !== originalPatchText

  console.log('依赖新增：' + (addedDeps.length ? addedDeps.join('、') : '（无）'))
  if (updatedDeps.length) console.log('依赖改指：' + updatedDeps.join('；'))
  console.log('bundles 追加：' + (addedBundles.length ? addedBundles.join('、') : '（无）'))
  if (removedBundles.length) console.log('bundles 移除（只应由预设挂载/引用的包）：' + removedBundles.join('、'))
  console.log('默认模型：' + patchPlan.reason)
  console.log('只装依赖、不进全局 bundles：' + DEPENDENCY_ONLY.join('、'))

  if (!pkgChanged && !patchChanged) {
    console.log('profile 元数据已是最新，无需备份或改写。')
  }

  if (opts.dryRun) {
    console.log('[dry-run] 结束：未写入任何文件，未安装依赖。')
    return
  }

  // 4) 备份并写入
  let backupDir
  if (pkgChanged || patchChanged) {
    backupDir = path.join(profileDir, '.dsh-suite-backup', stamp())
    fs.mkdirSync(backupDir, { recursive: true })
    const backedUp = []
    const backup = (file) => {
      if (!fs.existsSync(file)) return
      const target = path.join(backupDir, path.basename(file))
      fs.copyFileSync(file, target)
      backedUp.push(path.basename(file))
    }
    if (pkgChanged) backup(pkgPath)
    if (patchChanged) backup(patchPath)
    if (fs.existsSync(lockPath)) backup(lockPath)
    fs.writeFileSync(path.join(backupDir, 'manifest.json'), JSON.stringify({
      suite: 'dsh-coordinator-suite', version: SUITE_VERSION, createdAt: new Date().toISOString(), profile: profileDir,
      changed: { packageJson: pkgChanged, cordisPatch: patchChanged }, backedUp,
    }, null, 2) + '\n', 'utf8')
    console.log('已备份：' + backedUp.map((name) => path.join(backupDir, name)).join('、'))
  }
  if (pkgChanged) fs.writeFileSync(pkgPath, newPkgText, 'utf8')
  if (patchChanged) fs.writeFileSync(patchPath, patchPlan.text, 'utf8')
  if (pkgChanged) console.log('已写入：' + pkgPath)
  if (patchChanged) console.log('已写入：' + patchPath)

  // 5) 安装依赖
  if (opts.skipInstall) {
    console.log('按 --skip-install 跳过依赖安装；之后请在 profile 目录执行 dsh plugin --profile ' + profileName + ' install。')
    return
  }
  console.log('安装依赖（link: 本地包，不走注册表下载）…')
  const install = cliTarget
    ? run('dsh', ['plugin', '--profile', profileName, 'install'], {
        env: { DSH_HOME: dshHome, DSH_NO_UPDATE_CHECK: '1' },
        timeout: Number(process.env.DSH_SUITE_INSTALL_TIMEOUT_MS ?? 240000),
      })
    : run('pnpm', ['install'], { cwd: profileDir, timeout: Number(process.env.DSH_SUITE_INSTALL_TIMEOUT_MS ?? 240000) })
  if (!install.ok) {
    console.error(tail(install.stdout + '\n' + install.stderr, 25))
    fail('依赖安装失败。元数据已写入' + (backupDir ? '，原文件备份在 ' + backupDir : '') + '；修复原因后可重新运行本脚本。')
  }
  console.log(tail(install.stdout || install.stderr, 6))
  console.log('=== 安装完成 ===')
  console.log('下一步：')
  console.log('  1. 需要模型凭据：DeepSeek 官方账号/API Key（DEEPSEEK_API_KEY），或可选订阅通道 CMD_API_KEY / OPENCODE_API_KEY（还需 provider 配置，见 README）。')
  console.log('  2. 启动或重启对应 profile 后验证：dsh --profile ' + profileName + (cliTarget ? '' : '（profile 目录：' + profileDir + '）'))
  console.log('  3. 若该 profile 的 DSH 正在运行，先重启再验证；健康启动日志不应出现 skipping profile bundle。')
}

main()
