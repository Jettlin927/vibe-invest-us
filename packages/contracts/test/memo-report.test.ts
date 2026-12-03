import assert from 'node:assert/strict'
import test from 'node:test'

import {
  focusPromptMaxLength, isAnalysisHorizon, isCriticReview, isMemoReportV2, parseFocusPrompt,
} from '../src/index.js'

const memo = {
  schemaVersion: 2,
  horizon: '1_3_months',
  focusPrompt: '担心下周财报见光死',
  executiveSummary: {
    title: 'NVDA 买方 Memo', verdict: '业绩兑现支撑估值切换', direction: 'bullish',
    confidence: 'medium', currentPrice: 182.4, supportLevel: 168, resistanceLevel: 196,
    valuationRange: { low: 190, high: 215, method: 'forward_pe' },
  },
  coreThesis: ['数据中心订单能见度覆盖未来两个季度'],
  catalysts: [{ window: '下周财报', event: 'Q3 业绩', impact: '验证订单能见度', evidence: ['F1'] }],
  bullCase: [{ point: '订单能见度延长', evidence: ['F1', 'N1'] }],
  bearCase: [{ point: '客户集中度上升', evidence: ['F2'] }],
  valuationAndTechnicals: {
    valuationSummary: '远期市盈率低于三年中位数',
    technicalSummary: '价格站上 50 日均线',
    targetPrice: {
      method: 'forward_pe', range: { low: 190, high: 215 },
      asOf: '2026-12-02', inputs: ['FY27 EPS'], evidence: ['V1'],
    },
  },
  scenarios: [{
    name: '基准', probabilityHint: '55%', condition: '业绩符合预期', outcome: '估值切换至 200',
  }],
  invalidationConditions: ['数据中心订单同比转负'],
  positionPlaybook: {
    personalImpact: '当前持仓占比 8%', actionPlan: '财报前不加仓', conditionalSuggestion: '跌破 168 减仓',
  },
  criticReview: {
    summary: '质疑集中于客户集中度',
    exchanges: [{
      severity: 'high', challenge: '客户集中度未量化', disposition: 'accepted',
      response: '已补充前两大客户收入占比', evidence: ['F2'],
    }],
  },
  supportingEvidence: ['F1'], contraryEvidence: ['F2'], limitations: ['缺少渠道调研数据'],
  title: 'NVDA 买方 Memo', marketState: '上涨趋势', trend: '中期偏多',
}

test('买方 Memo V2 契约接受完整报告并拒绝旧版与越界取值', () => {
  assert.equal(isMemoReportV2(memo), true)
  assert.equal(isMemoReportV2({ ...memo, schemaVersion: 1 }), false)
  assert.equal(isMemoReportV2({ title: '旧版报告', trend: '偏多' }), false)
  assert.equal(isMemoReportV2({
    ...memo,
    executiveSummary: { ...memo.executiveSummary, direction: 'sideways' },
  }), false)
  assert.equal(isMemoReportV2({
    ...memo,
    valuationAndTechnicals: {
      ...memo.valuationAndTechnicals,
      targetPrice: { ...memo.valuationAndTechnicals.targetPrice, range: { low: 190 } },
    },
  }), false)
  assert.equal(isMemoReportV2({
    ...memo,
    criticReview: {
      ...memo.criticReview,
      exchanges: [{ ...memo.criticReview.exchanges[0], disposition: 'ignored' }],
    },
  }), false)
  assert.equal(isMemoReportV2({ ...memo, horizon: '2_weeks' }), false)
  assert.equal(isMemoReportV2({ ...memo, bullCase: '强势' }), false)
})

test('反方审稿契约拒绝未知严重级与分类', () => {
  const review = {
    overallVerdict: 'revise',
    summary: '缺少风险量化',
    findings: [{
      id: 'C1', severity: 'high', category: 'missing_risk',
      challenge: '未讨论监管风险', evidence: ['E1'], suggestedRevision: '补充监管情景',
    }],
  }
  assert.equal(isCriticReview(review), true)
  assert.equal(isCriticReview({ ...review, overallVerdict: 'reject' }), false)
  assert.equal(isCriticReview({
    ...review, findings: [{ ...review.findings[0], severity: 'blocker' }],
  }), false)
  assert.equal(isCriticReview({
    ...review, findings: [{ ...review.findings[0], category: 'guess' }],
  }), false)
  assert.equal(isCriticReview({ ...review, findings: [{ ...review.findings[0], evidence: 'E1' }] }), false)
})

test('分析周期与关注重点只做去空白与长度判定', () => {
  assert.equal(isAnalysisHorizon('1_4_weeks'), true)
  assert.equal(isAnalysisHorizon('6_12_months'), true)
  assert.equal(isAnalysisHorizon('1_3_month'), false)
  assert.deepEqual(parseFocusPrompt(undefined), { ok: true, focusPrompt: null })
  assert.deepEqual(parseFocusPrompt('   '), { ok: true, focusPrompt: null })
  assert.deepEqual(parseFocusPrompt('  担心财报见光死  '), { ok: true, focusPrompt: '担心财报见光死' })
  assert.deepEqual(parseFocusPrompt('x'.repeat(focusPromptMaxLength)), {
    ok: true, focusPrompt: 'x'.repeat(focusPromptMaxLength),
  })
  assert.deepEqual(parseFocusPrompt('x'.repeat(focusPromptMaxLength + 1)), { ok: false })
  assert.deepEqual(parseFocusPrompt(42), { ok: false })
})
