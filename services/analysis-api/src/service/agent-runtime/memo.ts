import {
  isMemoReportV2, type CriticReview, type MemoReportV2,
} from '@vibe-invest/contracts'
import { auditNumericClaims } from '@vibe-invest/domain/numeric-claims'
import type { FinancialFact } from '@vibe-invest/domain/financial-data'
import type { AnalysisReport } from '@vibe-invest/domain/report-view'
import type { AnalyzeInput } from './model.js'

export const memoSystemPrompt = [
  '你是买方研究主笔。把市场、财务、估值与催化融合成可执行的条件式分析。',
  '报告只用自然中文。正文不得写内部字段名、工具名或错误码。引用数组填写事实短编号。',
  '区分已核实的公司披露、可计算数据与新闻线索。只有核实后的内容可支持事实主张。',
  '任何数字必须可从引用事实直接找到或重算。全窗口最大回撤不得绑定到其他高低点。',
  '行情写明交易时段。正常收盘使用 SIP 官方收盘证据，盘后成交使用带盘后标记的成交证据。情景条件的量比阈值用假设表述。',
  '引用补充财务业绩的分句须标明 8-K 未审计披露、实际财季和截止日。正式财务序列、TTM 与估值继续使用正式申报事实的口径。',
  '估值只有当前倍数时可解释敏感性区间，但没有经过验证的价格锚时目标价和估值价格区间均填 null。',
  '回应用户关注点。持仓条件剧本仅在有持仓时提交。缺证据时明确说明限制，不臆造。',
].join('\n')

export const memoShape = {
  executiveSummary: { title: '', verdict: '', direction: 'bullish|neutral|bearish', confidence: 'high|medium|low',
    currentPrice: null, supportLevel: null, resistanceLevel: null, valuationRange: null },
  coreThesis: [''], catalysts: [{ window: '', event: '', impact: '', evidence: ['E1'] }],
  bullCase: [{ point: '', evidence: ['F1'] }], bearCase: [{ point: '', evidence: ['T1'] }],
  valuationAndTechnicals: { valuationSummary: '', technicalSummary: '',
    targetPrice: null },
  scenarios: [{ name: '', condition: '', outcome: '' }], invalidationConditions: [''],
  positionPlaybook: null, criticReview: null,
  supportingEvidence: ['F1'], contraryEvidence: ['T1'], limitations: [''],
}

export type MemoIssue = { path: string; rule: string; claim?: string }
const record = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : {}
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''
const labels = { bullish: '偏多', neutral: '中性', bearish: '偏空' } as const
const internalTerms = /\b(?:deterministic_\w+|evidenceLevel|fact\.id|title_only|runtime_context|unsupported_numeric_claim)\b/i

export function finalizeMemo(raw: unknown, input: NonNullable<AnalyzeInput['memo']> & { symbol: string },
  facts: readonly FinancialFact[], review?: CriticReview, additionalLimitations: string[] = []) {
  const source = record(raw)
  const issues: MemoIssue[] = []
  const issue = (path: string, rule: string, claim?: string) => issues.push({ path, rule, ...(claim ? { claim: claim.slice(0, 240) } : {}) })
  const byId = new Map(facts.map((fact) => [fact.id, fact]))
  const cite = (value: unknown, path: string) => [...new Set(list(value).flatMap((id) => {
    const fact = byId.get(text(id))
    if (fact && !['title_only', 'lead'].includes(fact.evidenceLevel ?? '') && fact.type !== 'tool_error') return [fact.id]
    issue(path, 'unverified_evidence')
    return []
  }))]
  const supportingEvidence = cite(source.supportingEvidence, 'supportingEvidence')
  const contraryEvidence = cite(source.contraryEvidence, 'contraryEvidence')
  const globalIds = [...supportingEvidence, ...contraryEvidence]
  const read = (value: unknown, path: string, ids = globalIds, scenarioCondition = false) => {
    const statement = text(value)
    if (internalTerms.test(statement)) { issue(path, 'internal_term'); return '' }
    if (!statement) return ''
    const checked = auditNumericClaims(statement, ids.flatMap((id) => byId.get(id) ?? []), scenarioCondition)
    for (const claim of checked.rejected) issue(path, 'unsupported_numeric_claim', claim)
    return checked.text
  }
  const texts = (value: unknown, path: string, scenarioCondition = false) => list(value)
    .map((item, index) => read(item, `${path}[${index}]`, globalIds, scenarioCondition)).filter(Boolean)
  const summary = record(source.executiveSummary)
  const originalTitle = read(summary.title, 'executiveSummary.title')
  const title = originalTitle || `${input.symbol} 研究备忘录`
  const verdict = read(summary.verdict, 'executiveSummary.verdict')
  if (!verdict) issue('executiveSummary.verdict', 'required')
  const direction = typeof summary.direction === 'string' && Object.hasOwn(labels, summary.direction)
    ? summary.direction as keyof typeof labels : 'neutral'
  const confidence = ['high', 'medium', 'low'].includes(text(summary.confidence))
    ? summary.confidence as 'high' | 'medium' | 'low' : 'low'
  const technical = record(facts.find(({ type }) => type === 'technical_evidence')?.value)
  const levels = record(technical.keyLevels)
  const price = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
  const quote = facts.find(({ type, value }) => type === 'quote' && price(value) !== null)
  const valuation = record(source.valuationAndTechnicals)
  const proposedTarget = record(valuation.targetPrice)
  const targetIds = cite(proposedTarget.evidence, 'valuationAndTechnicals.targetPrice.evidence')
  const availableTargets = facts.filter(({ id, type, evidenceLevel }) => targetIds.includes(id)
    && type === 'deterministic_valuation' && evidenceLevel === 'deterministic_valuation')
  const { low, high } = record(proposedTarget.range)
  const method = text(proposedTarget.method)
  const targetFact = availableTargets.find((fact) => {
    const details = record(fact.value), range = record(details.range)
    return details.method === method && range.low === low && range.high === high
  })
  const targetPrice = targetFact && typeof low === 'number' && typeof high === 'number'
    ? { method, range: { low, high }, asOf: targetFact.observedAt, inputs: list(proposedTarget.inputs).map(text).filter(Boolean),
      evidence: targetIds }
    : null
  if (valuation.targetPrice && !targetPrice) issue('valuationAndTechnicals.targetPrice', 'unverified_valuation')
  const coreThesis = texts(source.coreThesis, 'coreThesis')
  const snapshotEvidence: string[] = []
  if (!coreThesis.length) {
    issue('coreThesis', 'required')
    const close = facts.find((fact) => fact.type === 'regular_close')
    const closePrice = price(close?.value)
    if (close && closePrice !== null) {
      coreThesis.push(close.observedAt.slice(0, 10) + ' 的 SIP 正常收盘为 ' + closePrice.toFixed(2) + ' 美元。')
      snapshotEvidence.push(close.id)
    }
    const supplement = facts.find((fact) => fact.type === 'supplemental_financial')
    const value = record(supplement?.value)
    const revenue = list(value.metrics).map(record).find((metric) => metric.metric === 'revenue')?.value
    if (supplement && typeof revenue === 'number' && Number.isFinite(revenue)) {
      coreThesis.push('截至 ' + supplement.observedAt.slice(0, 10) + '，8-K 未审计单季营业收入为 '
        + (revenue / 100_000_000).toFixed(2) + ' 亿美元。')
      snapshotEvidence.push(supplement.id)
    }
  }
  const pointList = (value: unknown, path: string) => list(value).flatMap((item, index) => {
    const row = record(item)
    const at = `${path}[${index}]`
    const evidence = cite(row.evidence, `${at}.evidence`)
    const point = read(row.point, `${at}.point`, evidence)
    if (point && !evidence.length) issue(at, 'unverified_evidence')
    return point && evidence.length ? [{ point, evidence }] : []
  })
  const response = record(source.criticReview)
  const submittedExchanges = list(response.exchanges).map(record)
  const criticReview: MemoReportV2['criticReview'] = review ? {
    summary: review.summary,
    exchanges: review.findings.map((finding) => {
      const reply = submittedExchanges.find((row) => row.id === finding.id || row.challenge === finding.challenge)
      const at = `criticReview.${finding.id}`
      const disposition = reply?.disposition
      const evidence = cite(finding.evidence, `${at}.evidence`)
      const narrative = read(reply?.response, `${at}.response`, [...evidence, ...globalIds])
      if (!narrative) issue(at, 'missing_critic_response')
      return {
        severity: finding.severity, challenge: finding.challenge,
        disposition: disposition === 'accepted' || disposition === 'rebutted' ? disposition : 'partially_accepted' as const,
        response: narrative || '此质疑尚待补证，相关判断保留为待验证。', evidence,
      }
    }),
  } : null
  const multiples: Record<string, string> = { pe: '市盈率', ps: '市销率', evToRevenue: '企业价值/收入', evToEbitda: '企业价值/EBITDA' }
  const fallbackMultiples = facts.flatMap((fact) => {
    const reported = record(fact.value), method = multiples[text(reported.method)]
    const value = price(reported.multiple)
    const [left, right] = list(reported.sensitivityRange).map(price)
    if (fact.type !== 'valuation_multiple' || !method || value === null || left == null || right == null) return []
    return [{ id: fact.id, text: method + ' ' + value.toFixed(2) + ' 倍（敏感性区间 ' + left.toFixed(2) + '–' + right.toFixed(2) + ' 倍）' }]
  })
  const valuationNarrative = read(valuation.valuationSummary, 'valuationAndTechnicals.valuationSummary')
  const deterministicValuation = !targetPrice && fallbackMultiples.length
    ? fallbackMultiples.map((item) => item.text).join('，') + '。现有数据未形成可核验的目标价。' : ''
  const position = record(source.positionPlaybook)
  const personalImpact = input.hasPosition ? read(position.personalImpact, 'positionPlaybook.personalImpact') : ''
  const memo: MemoReportV2 = {
    schemaVersion: 2, horizon: input.horizon, focusPrompt: input.focusPrompt,
    executiveSummary: { title, verdict: verdict || '现有材料不足以确认方向', direction: verdict ? direction : 'neutral',
      confidence: verdict ? confidence : 'low', currentPrice: price(quote?.value), supportLevel: price(levels.support),
      resistanceLevel: price(levels.resistance), valuationRange: targetPrice ? { ...targetPrice.range, method } : null },
    coreThesis, catalysts: list(source.catalysts).flatMap((item, index) => {
      const row = record(item), at = `catalysts[${index}]`
      const evidence = cite(row.evidence, `${at}.evidence`)
      const event = read(row.event, `${at}.event`, evidence)
      if (event && !evidence.length) issue(at, 'unverified_evidence')
      return event && evidence.length ? [{ event, evidence,
        window: read(row.window, `${at}.window`, evidence),
        impact: read(row.impact, `${at}.impact`, evidence) }] : []
    }),
    bullCase: pointList(source.bullCase, 'bullCase'), bearCase: pointList(source.bearCase, 'bearCase'),
    valuationAndTechnicals: { valuationSummary: [valuationNarrative, deterministicValuation].filter(Boolean).join(' '),
      technicalSummary: read(valuation.technicalSummary, 'valuationAndTechnicals.technicalSummary'), targetPrice },
    scenarios: list(source.scenarios).flatMap((item, index) => {
      const row = record(item), at = `scenarios[${index}]`
      const name = read(row.name, `${at}.name`), condition = read(row.condition, `${at}.condition`, globalIds, true)
      const outcome = read(row.outcome, `${at}.outcome`)
      return name && condition && outcome ? [{ name, condition, outcome }] : []
    }),
    invalidationConditions: texts(source.invalidationConditions, 'invalidationConditions', true),
    positionPlaybook: personalImpact ? { personalImpact, actionPlan: read(position.actionPlan, 'positionPlaybook.actionPlan'),
      conditionalSuggestion: read(position.conditionalSuggestion, 'positionPlaybook.conditionalSuggestion') } : null,
    criticReview, supportingEvidence: [...new Set([...supportingEvidence, ...snapshotEvidence, ...fallbackMultiples.map(({ id }) => id)])],
    contraryEvidence, limitations: [], title,
    marketState: verdict || '证据不足', trend: labels[verdict ? direction : 'neutral'],
  }
  memo.limitations = [...new Set([
    ...texts(source.limitations, 'limitations'), ...additionalLimitations,
    ...(snapshotEvidence.length ? ['主笔未形成可核验的核心论点，保留了行情和财务证据摘要。'] : []),
    ...(issues.length ? ['部分判断缺少可核实依据，已从对应章节移除。'] : []),
  ])]
  if (!isMemoReportV2(memo)) throw new Error('memo_report_contract_invalid')
  return { memo, issues }
}

export function memoLegacyView(memo: MemoReportV2): AnalysisReport & MemoReportV2 {
  return {
    ...memo, drivers: memo.coreThesis, keyJudgments: [],
    valuation: memo.valuationAndTechnicals.valuationSummary || null,
    personalImpact: memo.positionPlaybook?.personalImpact ?? null,
    conditionalSuggestion: memo.positionPlaybook?.conditionalSuggestion ?? null,
  }
}
