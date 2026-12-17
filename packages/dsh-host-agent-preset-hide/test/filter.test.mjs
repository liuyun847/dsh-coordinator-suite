import assert from 'node:assert/strict'
import test from 'node:test'

import { filterRoster, resolveConfig } from '../lib/filter.js'
import { resolveConfig as resolveFromIndex } from '../lib/index.js'

const roster = () => ({
  presets: [
    { id: 'standard', order: 1, isDefault: false },
    { id: 'coordinator', name: '项目协调者', order: 2, isDefault: false },
    { id: 'executor', name: '执行子代理', order: 9, isDefault: false },
  ],
})

test('filterRoster 摘掉命中的 id，其余项与顺序原样保留', () => {
  const input = roster()
  const out = filterRoster(input, new Set(['executor']))
  assert.deepEqual(out.presets.map((p) => p.id), ['standard', 'coordinator'])
  assert.equal(out.presets[1].name, '项目协调者')
  assert.equal(out.presets[0].isDefault, false)
  assert.notEqual(out, input, '改过就应该是新对象')
})

test('未命中任何项时返回入参引用（identity 不变）', () => {
  const input = roster()
  assert.equal(filterRoster(input, new Set(['nope'])), input)
})

test('空集合 / 缺省 / 形状不认一律 no-op 且不抛错', () => {
  const input = roster()
  assert.equal(filterRoster(input, new Set()), input)
  assert.equal(filterRoster(input, undefined), input)
  assert.equal(filterRoster(input, null), input)
  assert.equal(filterRoster(input, { size: 0 }), input)
  assert.equal(filterRoster(null, new Set(['x'])), null)
  assert.equal(filterRoster('nope', new Set(['x'])), 'nope')
  assert.equal(filterRoster({ presets: 'nope' }, new Set(['x'])).presets, 'nope')
})

test('没有 id 字段的行照常保留', () => {
  const input = { presets: [{}, { id: 'executor' }] }
  assert.deepEqual(filterRoster(input, new Set(['executor'])).presets, [{}])
})

test('全被隐藏时返回空 presets 数组（不是 undefined）', () => {
  const out = filterRoster({ presets: [{ id: 'executor' }] }, new Set(['executor']))
  assert.deepEqual(out.presets, [])
})

test('resolveConfig 接受合法配置并去重 / 去空白', () => {
  assert.deepEqual(resolveConfig(undefined), { ok: true, hidden: [] })
  assert.deepEqual(resolveConfig({}), { ok: true, hidden: [] })
  assert.deepEqual(resolveConfig({ hidden: ['executor', ' executor ', 'other'] }), { ok: true, hidden: ['executor', 'other'] })
})

test('resolveConfig 拒绝非法配置但不抛错', () => {
  for (const bad of [42, 'x', [], { hidden: 'executor' }, { hidden: [1] }, { hidden: [''] }, { extra: 1 }]) {
    const result = resolveConfig(bad)
    assert.equal(result.ok, false, JSON.stringify(bad))
    assert.equal(typeof result.reason, 'string')
  }
})

test('index.js 复用同一份配置校验（避免两处规则漂移）', () => {
  assert.deepEqual(resolveFromIndex({ hidden: ['executor'] }), { ok: true, hidden: ['executor'] })
  assert.equal(resolveFromIndex({ nope: true }).ok, false)
})
