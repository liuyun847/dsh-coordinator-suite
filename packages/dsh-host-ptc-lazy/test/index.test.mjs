/**
 * 钉住签名取数口径，以及 `run_code` 过滤只是防御性冗余这件事。
 *
 * 0.2.2 的 `ctx.tools.schemas(scope, toolSet)` 实现是
 * `definitions(scope, toolSet).map((definition) => projectToolSchema(definition, true))`，
 * 每项形状 `{ name, description, parameters, deferLoading? }`（`output` 只有旧的 `sdkSchemas` 才带）；
 * 而注册名 `run_code` 在注册表里会被直接拒绝 —— 它由执行器（`dsh-tool-executor-ptc` 的
 * `describe()`）提供，因此 `schemas()` 的结果里**不会**出现它。
 * 所以下面第一个用例改用合成输入单独钉住「剔除同名条目」这层纯函数行为，不再用违反真实契约的
 * 假数据来假装「宿主的 schemas 会返回 run_code」。
 *
 * 只 import 本文件的纯函数，不碰宿主包（插件本身零宿主依赖）。
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

import { visibleSchemas } from '../lib/index.js'

/** 假造一个只有 `tools.schemas()` 的作用域上下文。 */
const fakeCtx = (schemas) => ({ tools: { schemas: (scope) => (scope === 'the-scope' ? schemas : []) } })

test('visibleSchemas 剔除名为 run_code 的条目（现实中 schemas() 不会给出它）', () => {
  // 合成输入：注册表拒绝注册 run_code，真实 schemas() 结果里没有这一项；
  // 这条只为钉住过滤本身的纯函数行为（防御性写法），不代表宿主会返回它。
  const schemas = [
    { name: 'run_code', description: '由执行器提供，不在注册表里', parameters: {} },
    { name: 'pwsh', description: 'shell', parameters: {} },
    { name: 'load_godot_tools', description: 'loader', parameters: {} },
  ]
  const picked = visibleSchemas(fakeCtx(schemas), 'the-scope')
  assert.deepEqual(picked.map((schema) => schema.name), ['pwsh', 'load_godot_tools'])
  assert.equal(picked.length, 2)
})

test('projectToolSchema 形状（只有 name/description/parameters）原样透传', () => {
  // schemas() 的每项就是这三项（可另有 deferLoading），不含 output；本插件只消费这三项。
  const schemas = [
    {
      name: 'read',
      description: '读文件',
      parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    },
    { name: 'pwsh', description: '跑命令', parameters: { type: 'object', properties: {} } },
  ]
  const picked = visibleSchemas(fakeCtx(schemas), 'the-scope')
  assert.deepEqual(picked, schemas)
  assert.deepEqual(Object.keys(picked[0]), ['name', 'description', 'parameters'])
  assert.equal(Object.hasOwn(picked[0], 'output'), false)
})

test('0.3 宿主：优先走 tools.getAll(scope)（schemas 已移除）', () => {
  // dsh 0.3.0-rc.1 移除了 ctx.tools.schemas：只剩 getAll(scope)，返回工具定义。
  // 这里钉住“优先 getAll、并且仍然投影成三字段、仍然剔除 run_code”。
  const definitions = [
    { name: 'run_code', description: '执行器提供', parameters: {} },
    { name: 'mcp__godot_use__run_project', description: '跑项目', parameters: { type: 'object' }, execute: () => {} },
  ]
  const ctx = { tools: { getAll: (scope) => (scope === 'the-scope' ? definitions : []) } }
  const picked = visibleSchemas(ctx, 'the-scope')
  assert.deepEqual(picked, [{ name: 'mcp__godot_use__run_project', description: '跑项目', parameters: { type: 'object' } }])
})

test('0.3 宿主：visible(scope) 优先（PTC 根只把 run_code 当入口，getAll 拿不全）', () => {
  // 0.3 的 PTC 根 getAll() = [run_code]；全量绑定要从 ToolsService.visible(scope) 的 Map 里取。
  // 钉住三点：Map 会被摊平、投影仍是三字段、优先于 getAll（getAll 一旦被调用就报错，证明没走它）。
  const visible = new Map([
    ['run_code', { name: 'run_code', description: '执行器提供', parameters: {} }],
    ['demo__click', { name: 'demo__click', description: '点一下', parameters: { type: 'object' } }],
    ['mcp__godot_use__run_project', { name: 'mcp__godot_use__run_project', description: '跑项目', parameters: { type: 'object' }, execute: () => {} }],
  ])
  const ctx = {
    tools: {
      visible: (scope) => (scope === 'the-scope' ? visible : new Map()),
      getAll: () => { throw new Error('不该走 getAll') },
    },
  }
  const picked = visibleSchemas(ctx, 'the-scope')
  assert.deepEqual(picked.map((schema) => schema.name), ['demo__click', 'mcp__godot_use__run_project'])
  assert.deepEqual(Object.keys(picked[0]), ['name', 'description', 'parameters'])
})

test('PTC 回退链：getAll 只回 run_code 时继续用 names/registered 兜底', () => {
  // 线上故障：把 schemas 换成 getAll 后，四组签名全空（getAll 在 PTC 只回 run_code）。
  // 这条钉住"非空才算数"：过滤后为空要接着试下一个口径。
  const definitions = {
    run_code: { name: 'run_code', description: '执行器提供', parameters: {} },
    'mcp__jacobian__math_find': { name: 'mcp__jacobian__math_find', description: '找操作', parameters: { type: 'object' } },
  }
  const ctx = {
    tools: {
      getAll: () => [definitions.run_code],
      names: () => ({ known: new Set(Object.keys(definitions)), restrictable: new Set(Object.keys(definitions)) }),
      registered: (name) => definitions[name],
    },
  }
  const picked = visibleSchemas(ctx, 'the-scope')
  assert.deepEqual(picked, [{ name: 'mcp__jacobian__math_find', description: '找操作', parameters: { type: 'object' } }])
})
test('getAll 读取失败时退化为空表，不抛给系统提示词装配', () => {
  const ctx = { tools: { getAll: () => { throw new Error('no selected root') } } }
  assert.deepEqual(visibleSchemas(ctx, 'the-scope'), [])
})
test('visibleSchemas 原样转交作用域（不缓存、不改入参）', () => {
  const schemas = [{ name: 'read', parameters: {} }]
  const picked = visibleSchemas(fakeCtx(schemas), 'the-scope')
  assert.deepEqual(picked, schemas)
  assert.equal(schemas.length, 1)
})
