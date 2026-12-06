import assert from 'node:assert/strict'
import test from 'node:test'
import { auditNumericClaims, supportsNumericClaim } from '../src/numeric-claims.js'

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


test('期限区间和证据短编号只是上下文', () => {
  assert.equal(supportsNumericClaim('在1—4周价格判断中，观察波动和成交量（T1、M2）。', []), true)
  assert.equal(supportsNumericClaim('未来1–3个月价格可达 999 美元。', market), false)
})

test('财务数字须匹配期间、指标与单位', () => {
  const same = [
    { ...market[0]!, id: 'revenue-current', type: 'reported_financial',
      value: { metric: 'revenue', period: 'CY2026Q3', scope: 'quarter', value: 96_221_000_000 } },
    { ...market[0]!, id: 'net-income', type: 'reported_financial',
      value: { metric: 'net_income', period: 'CY2026Q3', scope: 'quarter', value: 30_000_000_000 } },
    { ...market[0]!, id: 'revenue-prior', type: 'reported_financial',
      value: { metric: 'revenue', period: 'CY2025Q3', scope: 'quarter', value: 46_743_000_000 } },
    { ...market[0]!, id: 'gross-margin', type: 'derived_financial_metric',
      value: { metric: 'gross_margin', period: 'CY2026Q3', scope: 'quarter', value: 0.75 } },
  ]
  assert.equal(supportsNumericClaim('营收从CY2025Q3的467.43亿美元升至CY2026Q3的962.21亿美元。', same), true)
  assert.equal(supportsNumericClaim('营收从CY2025Q3的962.21亿美元升至CY2026Q3的467.43亿美元。', same), false)
  assert.equal(supportsNumericClaim('CY2026Q3 净利润为 962.21 亿美元。', same), false)
  assert.equal(supportsNumericClaim('CY2026Q3 净利润为 300%。', same), false)
  assert.equal(supportsNumericClaim('CY2026Q3 毛利率约 75%。', same), true)
})


test('数字审计只移除不支持的独立分句，保留同句其他内容', () => {
  const audit = auditNumericClaims('价格从 195.86 至 124.31 美元，区间最大回撤为 -47.46%，继续观察成交量。', market)
  assert.equal(audit.text, '价格从 195.86 至 124.31 美元，继续观察成交量。')
  assert.deepEqual(audit.rejected, ['区间最大回撤为 -47.46%'])
  assert.deepEqual(auditNumericClaims('如果价格跌破 999 美元，则预期转弱。继续观察成交量。', market), {
    text: '继续观察成交量。',
    rejected: ['如果价格跌破 999 美元，则预期转弱'],
  })
})

test('行情不会挪用技术低点当成现价', () => {
  const quote = { ...market[0]!, type: 'quote', id: 'quote', value: 151.7 }
  assert.equal(supportsNumericClaim('现价为 151.70 美元。', [...market, quote]), true)
  assert.equal(supportsNumericClaim('现价为 124.31 美元。', [...market, quote]), false)
})


test('已披露的估值敏感性区间按倍数种类核验完整上下界', () => {
  const valuations = [
    { ...market[0]!, id: 'valuation-ps', type: 'valuation_multiple',
      value: { method: 'ps', multiple: 11.0633, financialPeriod: 'CY2026Q3', sensitivityRange: [8.8506, 13.276] } },
    { ...market[0]!, id: 'valuation-ev-to-revenue', type: 'valuation_multiple',
      value: { method: 'evToRevenue', multiple: 11.0994, financialPeriod: 'CY2026Q3', sensitivityRange: [8.8795, 13.3193] } },
  ]
  assert.equal(supportsNumericClaim('市销率约11.06倍（敏感性8.85至13.28倍），企业价值/营收约11.10倍（8.88至13.32倍）。', valuations), true)
  assert.equal(supportsNumericClaim('市销率约11.06倍（敏感性8.88至13.32倍）。', valuations), false)
  assert.equal(supportsNumericClaim('市销率约11.06倍（敏感性8.85至18.28倍）。', valuations), false)
  assert.equal(supportsNumericClaim('市销率现为8.85倍。', valuations), false)
  const trailing = [{ ...valuations[0]!, value: { ...valuations[0]!.value, formula: 'market_cap_usd / ttm_revenue_usd' } }]
  assert.equal(supportsNumericClaim('CY2026Q3 的 TTM 市销率11.06倍（敏感性区间8.85至13.28倍）', trailing), true)
  assert.equal(supportsNumericClaim('CY2026Q2 的 TTM 市销率11.06倍', trailing), false)
  assert.equal(supportsNumericClaim('TTM 市销率11.06倍（敏感性区间8.85至13.38倍）', trailing), false)
  assert.equal(supportsNumericClaim('TTM 市销率11.06倍', valuations), false)
  assert.equal(supportsNumericClaim('TTM 市销率8.85至13.28倍', valuations), false)
})


test('补充财务数字只在注明 8-K 或未审计口径的主张中使用', () => {
  const facts = [
    { ...market[0]!, id: 'formal', type: 'reported_financial',
      value: { metric: 'revenue', value: 96_221_000_000, period: 'CY2026Q3', scope: 'quarter' } },
    { ...market[0]!, id: 'supplement', type: 'supplemental_financial',
      value: { period: 'FY2027Q3', metrics: [{ metric: 'revenue', value: 115_844_000_000 },
        { metric: 'eps_diluted', value: 2.7 }] } },
  ]
  assert.equal(supportsNumericClaim('8-K 未审计 FY2027Q3 营收 1,158.44 亿美元。', facts), true)
  assert.equal(supportsNumericClaim('8-K 补充披露 FY2027Q3 摊薄EPS为 2.70 美元。', facts), true)
  assert.equal(supportsNumericClaim('8‑K FY2027Q3 营收 1,158.44 亿美元。', facts), true)
  assert.equal(supportsNumericClaim('正式 10-Q 营收 1,158.44 亿美元。', facts), false)
  assert.equal(supportsNumericClaim('8-K FY2027Q3 营收 962.21 亿美元。', facts), false)
  assert.equal(supportsNumericClaim('8-K FY2027Q2 营收 1,158.44 亿美元。', facts), false)
  assert.equal(supportsNumericClaim('8-K 过去四个季度营收 1,158.44 亿美元。', facts), false)
})


test('量比目标只在明确的情景条件中免除观测值绑定', () => {
  const evidence = [{ ...market[0]!, value: { ...market[0]!.value, volumePrice: { volumeRatio5To20: 0.4391 } } }]
  const trigger = '若价格站稳151.7美元，且5日/20日量比回升至1以上'
  assert.equal(supportsNumericClaim(trigger, evidence, true), true)
  assert.equal(supportsNumericClaim(trigger, evidence), false)
  assert.equal(supportsNumericClaim('当前5日/20日量比回升至1以上', evidence, true), false)
  assert.equal(supportsNumericClaim('当前5日/20日量比为0.4391倍', evidence), true)
  assert.equal(supportsNumericClaim('同时5日与20日量比回升至1.0以上（此处量比阈值1.0为假设条件，非事实）', evidence, true), true)
  assert.equal(supportsNumericClaim('均线（当前151.7）并连续三个交易日站稳且5日与20日量比回升至1.0以上', evidence, true), true)
  assert.equal(supportsNumericClaim('量比已经超过1.0', evidence, true), false)
  assert.equal(supportsNumericClaim('5日与20日量比为1.0', evidence, true), false)
})

test('正常收盘与盘后成交按各自的证据核验', () => {
  const evidence = [
    { ...market[0]!, type: 'regular_close', value: 138.81, marketSession: 'regular_close' as const },
    { ...market[0]!, type: 'quote', value: 136.52, marketSession: 'after_hours' as const },
  ]
  assert.equal(supportsNumericClaim('12月4日正常收盘138.81美元，盘后成交136.52美元。', evidence), true)
  assert.equal(supportsNumericClaim('12月4日正常收盘136.52美元，盘后成交138.81美元。', evidence), false)
})
