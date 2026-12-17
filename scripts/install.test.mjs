import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const INSTALL = path.join(HERE, 'install.mjs')

function sandbox() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-suite-install-guard-'))
  const home = path.join(root, 'dsh-home') // 故意不创建：dry-run/拒绝路径不应产生任何目录
  return { root, home, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) }
}

function runInstall(args, envOverrides = {}) {
  const env = { ...process.env, DSH_NO_UPDATE_CHECK: '1' }
  delete env.DSH_PROFILE
  delete env.DSH_HOME
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) delete env[key]
    else env[key] = value
  }
  return spawnSync(process.execPath, [INSTALL, ...args], {
    encoding: 'utf8', env, timeout: 15000, windowsHide: true, cwd: HERE,
  })
}

test('安全护栏：只继承 DSH_PROFILE=desktop 且无参运行 → 拒绝、提示、不写任何文件', () => {
  const box = sandbox()
  try {
    const r = runInstall([], { DSH_PROFILE: 'desktop', DSH_HOME: box.home })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /DSH_PROFILE=desktop/)
    assert.match(r.stderr, /环境变量不会自动作为安装目标/)
    assert.equal(fs.existsSync(box.home), false, '拒绝时连 DSH_HOME 目录都不应创建')
  } finally { box.cleanup() }
})

test('安全护栏：显式 --profile desktop（无 opt-in）→ 拒绝、不创建 profile、不改 home', () => {
  const box = sandbox()
  try {
    const r = runInstall(['--profile', 'desktop', '--dsh-home', box.home, '--dry-run'])
    assert.equal(r.status, 1)
    assert.match(r.stderr, /目标解析为 desktop/)
    assert.match(r.stderr, /allow-desktop/)
    assert.equal(fs.existsSync(box.home), false)
  } finally { box.cleanup() }
})

test('安全护栏：--profile-dir 指向名为 desktop 的目录同样默认拒绝', () => {
  const box = sandbox()
  try {
    const desktopDir = path.join(box.home, 'profiles', 'desktop')
    const r = runInstall(['--profile-dir', desktopDir, '--dry-run'])
    assert.equal(r.status, 1)
    assert.match(r.stderr, /目标解析为 desktop/)
    assert.equal(fs.existsSync(box.home), false)
    assert.equal(fs.existsSync(path.join(box.root, 'dsh-suite-backup')), false)
  } finally { box.cleanup() }
})

test('opt-in：显式 --profile desktop --allow-desktop --dry-run 才允许规划，且仍不落盘', () => {
  const box = sandbox()
  try {
    const r = runInstall(['--profile', 'desktop', '--allow-desktop', '--dry-run', '--dsh-home', box.home])
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /警告：已通过 --allow-desktop/)
    assert.match(r.stdout, /\[计划\] 目标 profile 不存在/)
    assert.equal(fs.existsSync(box.home), false, 'dry-run 不创建 profile 或 home')
  } finally { box.cleanup() }
})

test('显式安全目标优先于环境：DSH_PROFILE=desktop 但显式 --profile 自定义名 --dry-run 正常规划且不落盘', () => {
  const box = sandbox()
  try {
    const r = runInstall(['--profile', 'suite-guard', '--dsh-home', box.home, '--dry-run'], { DSH_PROFILE: 'desktop' })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stdout, /suite-guard/)
    assert.match(r.stdout, /dry-run/)
    assert.equal(fs.existsSync(box.home), false)
  } finally { box.cleanup() }
})

test('无效 profile 名在写入前拒绝', () => {
  const box = sandbox()
  try {
    const r = runInstall(['--profile', '../desktop', '--dsh-home', box.home])
    assert.equal(r.status, 1)
    assert.match(r.stderr, /profile 名只允许/)
    assert.equal(fs.existsSync(box.home), false)
  } finally { box.cleanup() }
})
