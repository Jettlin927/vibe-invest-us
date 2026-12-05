import assert from 'node:assert/strict'
import test from 'node:test'
import { supportsNumericClaim } from '../src/numeric-claims.js'

const market = [{ id: 'technical-test', type: 'technical_evidence',
  value: { high: 195.86, low: 124.31, maxDrawdown: -0.4746, quote: 151.7, ttmEps: 7.91 },
  source: 'fixture', sourceReference: 'https://example.com', observedAt: '2026-12-03', fetchedAt: '2026-12-03' }]

test('数字审计接受可回算的百分比、倍数、区间和无数字主张', () => {
  assert.equal(supportsNumericClaim('11/05 高点 195.86 至 11/20 低点 124.31，区间回撤 -36.53%', market), true)
  assert.equal(supportsNumericClaim('市盈率 19.18x = 151.7/7.91', market), true)
  assert.equal(supportsNumericClaim('价格区间 124.31–195.86 美元', market), true)
  assert.equal(supportsNumericClaim('趋势仍需等待确认', []), true)
})

test('可查到各数字仍不能把全窗口回撤套到其他高低点', () => {
  assert.equal(supportsNumericClaim('11/05 高点 195.86 至 11/20 低点 124.31，最大回撤 -47.46%', market), false)
  assert.equal(supportsNumericClaim('未获支撑的收入同比上涨 45.12%', market), false)
})

test('季度和财年标签不会被当作待核验的营收数值', () => {
  const facts = [
    { ...market[0]!, id: 'revenue-prior', type: 'reported_financial', value: { value: 46_743_000_000 } },
    { ...market[0]!, id: 'revenue-current', type: 'reported_financial', value: { value: 96_221_000_000 } },
  ]
  assert.equal(supportsNumericClaim('营收增长动能仍强：季度营收从CY2025Q3的467.43亿到CY2026Q3的962.21亿，一年实现翻倍以上', facts), true)
  assert.equal(supportsNumericClaim('FY2026 Q3 营收 467.43 亿；FY2027 营收 962.21 亿。', facts), true)
  assert.equal(supportsNumericClaim('CY2026Q3 的季度营收为 996.21 亿。', facts), false)
})
