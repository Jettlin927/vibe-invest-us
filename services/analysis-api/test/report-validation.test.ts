import assert from 'node:assert/strict'
import test from 'node:test'

import {
  salvageReport, softRepairReport, validateReportCandidate,
} from '@vibe-invest/domain/report-validation'

const integratedSpecialistFields = { specialistStatuses: [], specialistReferences: [] }

test('报告稳定外壳缺失时返回机器可读 Schema 错误而不补空占位', () => {
  const result = validateReportCandidate({ title: '旧式报告', keyJudgments: [] }, {
    role: 'main', knownFacts: [],
  })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [
    { path: '/kind', rule: 'required', message: '缺少报告类型', allowedEvidenceTypes: [] },
    { path: '/availability', rule: 'required', message: '缺少报告可用性', allowedEvidenceTypes: [] },
    { path: '/status', rule: 'required', message: '缺少报告状态', allowedEvidenceTypes: [] },
    { path: '/gaps', rule: 'required', message: '缺少数据缺口列表', allowedEvidenceTypes: [] },
    { path: '/limitations', rule: 'required', message: '缺少报告限制列表', allowedEvidenceTypes: [] },
  ])
})

test('部分报告以 availability status 和 gaps 表达缺失且普通可选字段可省略', () => {
  const candidate = {
    ...integratedSpecialistFields,
    kind: 'integrated', availability: 'partial', status: 'partial',
    gaps: [{ capability: 'news', reason: 'source_unavailable', impact: '无法判断消息驱动' }],
    limitations: ['近期新闻不可用'], keyJudgments: [], specialistStatuses: [],
  }
  const result = validateReportCandidate(candidate, { role: 'main', knownFacts: [] })

  assert.equal(result.ok, true)
  if (!result.ok) return
  assert.deepEqual(result.report, candidate)
  assert.equal('targetPrice' in result.report, false)
})

test('综合报告拒绝不属于当前研究的专项报告版本引用', () => {
  const result = validateReportCandidate({
    kind: 'integrated', availability: 'partial', status: 'partial',
    gaps: [{ capability: 'technical', reason: 'specialist_failed', impact: '关闭技术判断' }],
    limitations: ['技术面专项失败'],
    specialistStatuses: [
      { domain: 'news', status: 'partial', impact: '消息判断置信度受限' },
      { domain: 'fundamental_valuation', status: 'completed', impact: '基本面判断可用' },
      { domain: 'technical', status: 'failed', impact: '关闭技术判断' },
    ],
    specialistReferences: [{
      domain: 'news', sessionId: 'news-session', reportId: 'wrong-report',
      version: 2, status: 'partial',
    }],
    keyJudgments: [],
  }, {
    role: 'main', knownFacts: [], specialistReports: [{
      domain: 'news', sessionId: 'news-session', reportId: 'news-report-v1',
      version: 1, status: 'partial',
    }],
  })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [{
    path: '/specialistReferences/0', rule: 'reference_integrity',
    message: '专项报告版本不属于当前研究：news/wrong-report/v2', allowedEvidenceTypes: [],
  }])
})

test('综合报告必须关闭依赖失败专项的关键判断', () => {
  const result = validateReportCandidate({
    kind: 'integrated', availability: 'partial', status: 'partial',
    gaps: [{ capability: 'technical', reason: 'specialist_failed', impact: '关闭技术判断' }],
    limitations: ['技术面专项失败'],
    specialistStatuses: [
      { domain: 'news', status: 'not_started', impact: '不作消息驱动判断' },
      { domain: 'fundamental_valuation', status: 'partial', impact: '降低基本面置信度' },
      { domain: 'technical', status: 'failed', impact: '关闭技术判断' },
    ],
    specialistReferences: [],
    keyJudgments: [{
      type: 'technical', statement: '技术结构偏强', direction: 'bullish', confidence: 'medium',
      supportingEvidence: ['fact:technical'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['跌破支撑'],
      affectedByMissingDomains: ['technical'],
    }],
  }, {
    role: 'main', knownFacts: [{
      id: 'fact:technical', type: 'technical_evidence', evidenceLevel: 'deterministic_technical',
      value: {
        actualStart: '2025-01-01', actualEnd: '2026-01-20', totalBarCount: 260,
        structures: Object.fromEntries([20, 60, 120, 252].map((size) => [
          `${size}d`, { status: 'available', barCount: size, returnPct: 0.1, high: 130, low: 90 },
        ])),
        indicators: { ma_5: 120, ma_20: 115, macd: { line: 1, signal: 0.5, histogram: 0.5 },
          rsi_14: 58, annualized_volatility: 0.3, max_drawdown: -0.2,
          volume_ratio_5_to_20: 1.1 },
        volatility: { annualized: 0.3 }, drawdown: { maximum: -0.2 },
        volumePrice: { volumeRatio5To20: 1.1 }, keyLevels: { support: 90, resistance: 130 },
        conflicts: [],
      },
    }],
    specialistStatuses: [
      { domain: 'news', status: 'not_started' },
      { domain: 'fundamental_valuation', status: 'partial' },
      { domain: 'technical', status: 'failed' },
    ],
  })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [{
    path: '/keyJudgments/0/type', rule: 'integrated_report_policy',
    message: '依赖缺失或失败专项的判断必须关闭：technical', allowedEvidenceTypes: [],
  }])
})

test('综合报告判断必须显式声明受缺失专项影响且专项状态必须是已知终态', () => {
  const candidate = {
    kind: 'integrated', availability: 'partial', status: 'partial', gaps: [], limitations: [],
    specialistReferences: [], specialistStatuses: [{
      domain: 'news', status: 'invented', impact: '错误状态',
    }],
    keyJudgments: [{
      type: 'market', statement: '市场判断', direction: 'neutral', confidence: 'low',
      supportingEvidence: ['fact:market'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['新数据出现'],
    }],
  }
  const result = validateReportCandidate(candidate, {
    role: 'main', knownFacts: [{
      id: 'fact:market', type: 'market', evidenceLevel: 'verified_market',
    }], specialistStatuses: [{ domain: 'news', status: 'invented' }],
  })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [
    { path: '/specialistStatuses/0/status', rule: 'enum',
      message: '专项状态无效', allowedEvidenceTypes: [] },
    { path: '/keyJudgments/0/affectedByMissingDomains', rule: 'required',
      message: '综合判断必须声明受缺失专项影响的领域', allowedEvidenceTypes: [] },
  ])
})

test('综合报告稳定 Schema 要求专项状态引用并拒绝未知领域枚举', () => {
  const result = validateReportCandidate({
    kind: 'integrated', availability: 'partial', status: 'partial', gaps: [], limitations: [],
    specialistStatuses: [], specialistReferences: [{
      domain: 'macro', sessionId: 'session', reportId: 'report', version: 1, status: 'stale',
    }], keyJudgments: [{
      type: 'market', statement: '市场判断', direction: 'neutral', confidence: 'low',
      supportingEvidence: ['fact:market'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['新数据出现'],
      affectedByMissingDomains: ['macro'],
    }],
  }, { role: 'main', knownFacts: [{
    id: 'fact:market', type: 'market', evidenceLevel: 'verified_market',
  }] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors.map(({ path, rule }) => ({ path, rule })), [
    { path: '/specialistReferences/0/domain', rule: 'enum' },
    { path: '/specialistReferences/0/status', rule: 'enum' },
    { path: '/keyJudgments/0/affectedByMissingDomains/0', rule: 'enum' },
  ])
})

test('综合报告不再要求模型手抄专项状态与引用字段', () => {
  const result = validateReportCandidate({
    kind: 'integrated', availability: 'partial', status: 'partial', gaps: [], limitations: [],
    keyJudgments: [],
  }, { role: 'main', knownFacts: [] })

  assert.equal(result.ok, true)
})

test('引用不属于当前研究的事实时在引用完整性层返回字段路径', () => {
  const result = validateReportCandidate({
    kind: 'specialist', availability: 'available', status: 'completed', gaps: [], limitations: [],
    domain: 'news', keyJudgments: [{
      type: 'news', statement: '消息面改善', direction: 'bullish', confidence: 'medium',
      supportingEvidence: ['fact:not-in-research'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['官方公告否认'],
    }],
  }, { role: 'news', knownFacts: [] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [{
    path: '/keyJudgments/0/supportingEvidence/0', rule: 'reference_integrity',
    message: '事实不属于当前研究：fact:not-in-research', allowedEvidenceTypes: [],
  }])
})

test('标题级新闻只能支撑 low 置信度的消息面判断', () => {
  const result = validateReportCandidate({
    kind: 'specialist', availability: 'available', status: 'completed', gaps: [], limitations: [],
    domain: 'news', keyJudgments: [{
      type: 'news', statement: '公司将上调指引', direction: 'bullish', confidence: 'high',
      supportingEvidence: ['fact:title-only'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['正式公告未确认'],
    }],
  }, {
    role: 'news',
    knownFacts: [{ id: 'fact:title-only', type: 'news', evidenceLevel: 'title_only' }],
  })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [{
    path: '/keyJudgments/0/supportingEvidence/0', rule: 'evidence_qualification',
    message: 'title_only 证据只能支撑 low 置信度的 news 判断；请降低置信度或改用 verified_news / official_company_event 证据',
    allowedEvidenceTypes: ['verified_news', 'official_company_event'],
  }])
})

test('标题级新闻可以支撑 low 置信度的消息面判断', () => {
  const result = validateReportCandidate({
    kind: 'specialist', availability: 'partial', status: 'partial',
    gaps: [{ capability: 'news_document', reason: 'source_unavailable', impact: '正文未核实' }],
    limitations: [], domain: 'news', keyJudgments: [{
      type: 'news', statement: '多个标题暗示指引可能上调', direction: 'bullish', confidence: 'low',
      supportingEvidence: ['fact:title-only'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['正式公告未确认'],
    }],
  }, {
    role: 'news',
    knownFacts: [{ id: 'fact:title-only', type: 'news', evidenceLevel: 'title_only' }],
  })

  assert.equal(result.ok, true)
})

test('Web Search lead 必须读取正文核实后才能支撑消息面判断', () => {
  const result = validateReportCandidate({
    kind: 'specialist', domain: 'news', availability: 'available', status: 'completed',
    gaps: [], limitations: [], keyJudgments: [{
      type: 'news', statement: '搜索线索显示事件偏正面', direction: 'bullish', confidence: 'low',
      supportingEvidence: ['fact:web-lead'], contraryEvidence: [],
      contraryEvidenceStatus: 'not_searched', invalidationConditions: ['正文与摘要不符'],
    }],
  }, { role: 'news', knownFacts: [{
    id: 'fact:web-lead', type: 'web_search_lead', evidenceLevel: 'lead',
  }] })
  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.errors[0]?.rule, 'evidence_qualification')
  assert.deepEqual(result.errors[0]?.allowedEvidenceTypes, ['verified_news', 'official_company_event'])
})

test('专项报告拒绝个人行动建议和跨领域裁决', () => {
  const result = validateReportCandidate({
    kind: 'specialist', availability: 'partial', status: 'partial', gaps: [], limitations: [],
    domain: 'technical', keyJudgments: [], personalImpact: '当前仓位风险较高',
    conditionalSuggestion: '若跌破支撑则减仓', integratedDirection: 'bearish',
  }, { role: 'technical', knownFacts: [] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [
    { path: '/personalImpact', rule: 'role_policy', message: '专项报告不能读取或裁决个人持仓影响', allowedEvidenceTypes: [] },
    { path: '/conditionalSuggestion', rule: 'role_policy', message: '专项报告不能给出个人行动建议', allowedEvidenceTypes: [] },
    { path: '/integratedDirection', rule: 'role_policy', message: '专项报告不能作跨领域综合裁决', allowedEvidenceTypes: [] },
  ])
})

test('结构化方向与自然语言表述不再做关键词冲突拦截', () => {
  const result = validateReportCandidate({
    ...integratedSpecialistFields,
    kind: 'integrated', availability: 'available', status: 'completed', gaps: [], limitations: [],
    keyJudgments: [{
      type: 'market', statement: '未来一至四周明显看跌并存在下行风险',
      direction: 'bullish', confidence: 'high', supportingEvidence: ['fact:qualified'],
      contraryEvidence: [], contraryEvidenceStatus: 'none_found', invalidationConditions: ['重新站稳高点'],
      affectedByMissingDomains: [],
    }], specialistStatuses: [],
  }, { role: 'main', knownFacts: [{ id: 'fact:qualified', type: 'market', evidenceLevel: 'verified_market' }] })

  assert.equal(result.ok, true)
})

test('专项 Runtime 拒绝候选伪装为综合报告', () => {
  const result = validateReportCandidate({
    ...integratedSpecialistFields,
    kind: 'integrated', availability: 'available', status: 'completed', gaps: [], limitations: [],
    keyJudgments: [],
  }, { role: 'news', knownFacts: [] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [{
    path: '/kind', rule: 'role_policy',
    message: '专项 Agent 只能提交 specialist 报告', allowedEvidenceTypes: [],
  }])
})

test('消息面 Runtime 拒绝其他领域和判断类型的专项报告', () => {
  const result = validateReportCandidate({
    kind: 'specialist', domain: 'technical', availability: 'available', status: 'completed',
    gaps: [], limitations: [], keyJudgments: [{
      type: 'technical', statement: '趋势偏强', direction: 'bullish', confidence: 'medium',
      supportingEvidence: ['fact:technical'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['跌破均线'],
    }],
  }, { role: 'news', knownFacts: [{
    id: 'fact:technical', type: 'technical_indicator', evidenceLevel: 'deterministic_technical',
  }] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors.map(({ path, rule }) => ({ path, rule })), [
    { path: '/domain', rule: 'role_policy' },
    { path: '/keyJudgments/0/type', rule: 'role_policy' },
  ])
})

test('技术面 Runtime 只接受 technical 领域和判断类型', () => {
  const result = validateReportCandidate({
    kind: 'specialist', domain: 'fundamental_valuation', availability: 'available',
    status: 'completed', gaps: [], limitations: [], keyJudgments: [{
      type: 'fundamental', statement: '收入增长', direction: 'bullish', confidence: 'medium',
      supportingEvidence: ['fact:technical'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['结构变化'],
    }],
  }, { role: 'technical', knownFacts: [{
    id: 'fact:technical', type: 'technical_evidence', evidenceLevel: 'deterministic_technical',
  }] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors.map(({ path, rule }) => ({ path, rule })), [
    { path: '/domain', rule: 'role_policy' },
    { path: '/keyJudgments/0/type', rule: 'role_policy' },
  ])
})

test('每项关键判断必须至少有一个合格支持证据', () => {
  const result = validateReportCandidate({
    ...integratedSpecialistFields,
    kind: 'integrated', availability: 'available', status: 'completed', gaps: [], limitations: [],
    keyJudgments: [{
      type: 'market', statement: '短期偏强', direction: 'bullish', confidence: 'medium',
      supportingEvidence: [], contraryEvidence: [], contraryEvidenceStatus: 'not_searched',
      invalidationConditions: ['跌破支撑'], affectedByMissingDomains: [],
    }],
  }, { role: 'main', knownFacts: [] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [{
    path: '/keyJudgments/0/supportingEvidence', rule: 'evidence_qualification',
    message: '每项关键判断至少需要一个合格支持证据',
    allowedEvidenceTypes: ['market_observation', 'verified_market'],
  }])
})

test('判断级反方证据也必须属于当前研究且符合证据资格', () => {
  const result = validateReportCandidate({
    ...integratedSpecialistFields,
    kind: 'integrated', availability: 'available', status: 'completed', gaps: [], limitations: [],
    keyJudgments: [{
      type: 'market', statement: '短期偏强', direction: 'bullish', confidence: 'medium',
      supportingEvidence: ['fact:market'], contraryEvidence: ['fact:not-in-research'],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['跌破支撑'],
      affectedByMissingDomains: [],
    }],
  }, { role: 'main', knownFacts: [{
    id: 'fact:market', type: 'quote', evidenceLevel: 'market_observation',
  }] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [{
    path: '/keyJudgments/0/contraryEvidence/0', rule: 'reference_integrity',
    message: '事实不属于当前研究：fact:not-in-research', allowedEvidenceTypes: [],
  }])
})

test('目标价拒绝空方法空输入空区间空时点和研究外引用', () => {
  const candidate = {
    ...integratedSpecialistFields,
    kind: 'integrated', availability: 'available', status: 'completed', gaps: [], limitations: [],
    keyJudgments: [], targetPrice: {
      method: '', inputs: [], range: {}, asOf: '', evidence: ['fact:not-in-research'],
    },
  }
  const result = validateReportCandidate(candidate, { role: 'main', knownFacts: [] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [{
    path: '/targetPrice', rule: 'conditional_field_qualification',
    message: '目标价需要确定性估值方法、输入、区间和时点',
    allowedEvidenceTypes: ['deterministic_valuation'],
  }])
})

test('稳定 Schema 拒绝畸形数组元素和主 Agent 伪装专项报告', () => {
  const result = validateReportCandidate({
    ...integratedSpecialistFields,
    kind: 'specialist', availability: 'available', status: 'completed',
    gaps: [{ capability: 'news', reason: 0, impact: 'unknown' }],
    limitations: [0], keyJudgments: 'invalid', supportingEvidence: [0],
  }, { role: 'main', knownFacts: [] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors.map(({ path, rule }) => ({ path, rule }))
    .sort((left, right) => left.path.localeCompare(right.path)), [
    { path: '/gaps/0/reason', rule: 'type' },
    { path: '/keyJudgments', rule: 'type' },
    { path: '/kind', rule: 'role_policy' },
    { path: '/limitations/0', rule: 'type' },
    { path: '/supportingEvidence/0', rule: 'type' },
  ])
})

test('稳定 Schema 逐字段校验关键判断内部结构', () => {
  const result = validateReportCandidate({
    ...integratedSpecialistFields,
    kind: 'integrated', availability: 'available', status: 'completed', gaps: [], limitations: [],
    keyJudgments: [{
      type: 'unknown', statement: 0, direction: 'up', confidence: 'sure',
      supportingEvidence: [0], contraryEvidence: 'invalid', contraryEvidenceStatus: 'unknown',
      invalidationConditions: [0], affectedByMissingDomains: [],
    }],
  }, { role: 'main', knownFacts: [] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors.map(({ path, rule }) => ({ path, rule }))
    .sort((left, right) => left.path.localeCompare(right.path)), [
    { path: '/keyJudgments/0/confidence', rule: 'enum' },
    { path: '/keyJudgments/0/contraryEvidence', rule: 'type' },
    { path: '/keyJudgments/0/contraryEvidenceStatus', rule: 'enum' },
    { path: '/keyJudgments/0/direction', rule: 'enum' },
    { path: '/keyJudgments/0/invalidationConditions/0', rule: 'type' },
    { path: '/keyJudgments/0/statement', rule: 'type' },
    { path: '/keyJudgments/0/supportingEvidence/0', rule: 'type' },
    { path: '/keyJudgments/0/type', rule: 'enum' },
  ])
})

test('稳定 Schema 拒绝非对象情景元素', () => {
  const result = validateReportCandidate({
    ...integratedSpecialistFields,
    kind: 'integrated', availability: 'available', status: 'completed', gaps: [], limitations: [],
    keyJudgments: [], scenarios: [0, null, [], 'bad'],
  }, { role: 'main', knownFacts: [] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors.map(({ path, rule }) => ({ path, rule })), [
    { path: '/scenarios/0', rule: 'type' },
    { path: '/scenarios/1', rule: 'type' },
    { path: '/scenarios/2', rule: 'type' },
    { path: '/scenarios/3', rule: 'type' },
  ])
})

test('目标价缺少确定性估值方法输入区间或时点时拒绝条件字段', () => {
  const result = validateReportCandidate({
    ...integratedSpecialistFields,
    kind: 'integrated', availability: 'available', status: 'completed', gaps: [], limitations: [],
    keyJudgments: [], specialistStatuses: [], targetPrice: { value: 250, evidence: ['fact:pe'] },
  }, { role: 'main', knownFacts: [{ id: 'fact:pe', type: 'valuation_multiple', evidenceLevel: 'verified_valuation' }] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors, [{
    path: '/targetPrice', rule: 'conditional_field_qualification',
    message: '目标价需要确定性估值方法、输入、区间和时点',
    allowedEvidenceTypes: ['deterministic_valuation'],
  }])
})

test('稳定外壳拒绝空字符串零值和非法枚举占位', () => {
  const result = validateReportCandidate({
    ...integratedSpecialistFields,
    kind: '', availability: 'unknown', status: '', gaps: 0, limitations: '',
  }, { role: 'main', knownFacts: [] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors.map(({ path, rule }) => ({ path, rule })), [
    { path: '/kind', rule: 'enum' },
    { path: '/availability', rule: 'enum' },
    { path: '/status', rule: 'enum' },
    { path: '/gaps', rule: 'type' },
    { path: '/limitations', rule: 'type' },
  ])
})

test('财务判断不能由新闻报道替代正式财务证据', () => {
  const result = validateReportCandidate({
    kind: 'specialist', availability: 'available', status: 'completed', gaps: [], limitations: [],
    domain: 'fundamental_valuation', keyJudgments: [{
      type: 'fundamental', statement: '收入增长加速', direction: 'bullish', confidence: 'high',
      supportingEvidence: ['fact:news'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['正式财报不支持'],
    }],
  }, { role: 'fundamental_valuation', knownFacts: [{
    id: 'fact:news', type: 'news', evidenceLevel: 'verified_news',
  }] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.deepEqual(result.errors[0], {
    path: '/keyJudgments/0/supportingEvidence/0', rule: 'evidence_qualification',
    message: 'verified_news 事实不能支撑 fundamental 判断',
    allowedEvidenceTypes: [
      'official_filing', 'reported_financial',
      'deterministic_financial_metric', 'deterministic_valuation',
    ],
  })
})

test('缺少完整可用方法的估值事实不能支撑估值方向判断', () => {
  const candidate = {
    kind: 'specialist', domain: 'fundamental_valuation', availability: 'available',
    status: 'completed', gaps: [], limitations: [], keyJudgments: [{
      type: 'fundamental', statement: '当前估值偏贵', direction: 'bearish', confidence: 'medium',
      supportingEvidence: ['fact:valuation'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['估值区间改变'],
    }],
  }
  const result = validateReportCandidate(candidate, {
    role: 'fundamental_valuation', knownFacts: [{
      id: 'fact:valuation', type: 'deterministic_valuation',
      evidenceLevel: 'deterministic_valuation',
      value: { method: 'pe', status: 'unavailable', reason: 'missing_inputs_or_comparables' },
    }, { id: 'fact:inputs', type: 'valuation_inputs' }],
  })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.errors[0]?.rule, 'evidence_qualification')
})

test('技术判断接受宿主确定性技术证据且宿主目标价事实可原样出现', () => {
  const result = validateReportCandidate({
    ...integratedSpecialistFields,
    kind: 'integrated', availability: 'available', status: 'completed', gaps: [], limitations: [],
    keyJudgments: [{
      type: 'technical', statement: '多周期结构偏强', direction: 'bullish', confidence: 'medium',
      supportingEvidence: ['fact:technical'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['跌破关键价位'],
      affectedByMissingDomains: [],
    }], specialistStatuses: [], targetPrice: {
      method: 'DCF', inputs: ['fact:valuation'], range: { low: 210, high: 250 },
      asOf: '2026-08-13', evidence: ['fact:valuation'],
    },
  }, { role: 'main', knownFacts: [
    { id: 'fact:technical', type: 'technical_evidence', evidenceLevel: 'deterministic_technical',
      value: {
        actualStart: '2025-01-01', actualEnd: '2026-01-20', totalBarCount: 260,
        structures: Object.fromEntries([20, 60, 120, 252].map((size) => [
          `${size}d`, { status: 'available', barCount: size, returnPct: 0.1, high: 130, low: 90 },
        ])),
        indicators: { ma_5: 120, ma_20: 115, macd: { line: 1, signal: 0.5, histogram: 0.5 },
          rsi_14: 58, annualized_volatility: 0.3, max_drawdown: -0.2,
          volume_ratio_5_to_20: 1.1 },
        volatility: { annualized: 0.3 }, drawdown: { maximum: -0.2 },
        volumePrice: { volumeRatio5To20: 1.1 }, keyLevels: { support: 90, resistance: 130 },
        conflicts: [],
      } },
    { id: 'fact:valuation', type: 'deterministic_valuation', evidenceLevel: 'deterministic_valuation',
      value: { method: 'DCF', status: 'available', inputs: ['fact:valuation'],
        formula: 'discounted_cash_flow', unit: 'USD/share', unitConversion: 'none',
        range: { low: 210, high: 250 }, asOf: '2026-08-13' } },
  ] })

  assert.equal(result.ok, true)
})

test('技术判断拒绝只有标签但没有真实范围和多周期结构的事实', () => {
  const result = validateReportCandidate({
    kind: 'specialist', domain: 'technical', availability: 'available', status: 'completed',
    gaps: [], limitations: [], keyJudgments: [{
      type: 'technical', statement: '技术结构偏强', direction: 'bullish', confidence: 'medium',
      supportingEvidence: ['fact:technical'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['跌破支撑'],
    }],
  }, { role: 'technical', knownFacts: [{
    id: 'fact:technical', type: 'technical_evidence', evidenceLevel: 'deterministic_technical',
    value: { totalBarCount: 20 },
  }] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.errors[0]?.rule, 'evidence_qualification')
})

test('技术判断拒绝空壳窗口、非有限指标和倒置关键价位', () => {
  const candidate = {
    kind: 'specialist', domain: 'technical', availability: 'available', status: 'completed',
    gaps: [], limitations: [], keyJudgments: [{
      type: 'technical', statement: '技术结构偏强', direction: 'bullish', confidence: 'medium',
      supportingEvidence: ['fact:technical'], contraryEvidence: [],
      contraryEvidenceStatus: 'none_found', invalidationConditions: ['跌破支撑'],
    }],
  }
  const base = {
    actualStart: '2025-01-01', actualEnd: '2026-01-20', totalBarCount: 260,
    structures: { '20d': {}, '60d': {}, '120d': {}, '252d': {} },
    indicators: { ma_5: Number.NaN }, volatility: { annualized: Number.POSITIVE_INFINITY },
    drawdown: { maximum: -0.2 }, volumePrice: { volumeRatio5To20: 1.1 },
    keyLevels: { support: 130, resistance: 90 }, conflicts: [],
  }
  const result = validateReportCandidate(candidate, { role: 'technical', knownFacts: [{
    id: 'fact:technical', type: 'technical_evidence', evidenceLevel: 'deterministic_technical',
    value: base,
  }] })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.errors[0]?.rule, 'evidence_qualification')
})

test('只有倍数区间或与宿主事实不一致时不能生成目标价', () => {
  const candidate = {
    kind: 'specialist', domain: 'fundamental_valuation', availability: 'available',
    status: 'completed', gaps: [], limitations: [], keyJudgments: [], targetPrice: {
      method: 'PE comparable', inputs: ['fact:multiple'], range: { low: 80, high: 128 },
      asOf: '2026-08-12', evidence: ['fact:multiple'],
    },
  }
  const result = validateReportCandidate(candidate, {
    role: 'fundamental_valuation', knownFacts: [{
      id: 'fact:multiple', type: 'deterministic_valuation', evidenceLevel: 'deterministic_valuation',
      value: { method: 'evToEbitda', inputs: ['fact:multiple'], unit: 'multiple',
        range: { low: 14, high: 22 }, asOf: '2026-08-12' },
    }],
  })

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.errors[0]?.rule, 'conditional_field_qualification')
})

test('软修复剔除无法核验的引用并把报告降级为 partial', () => {
  const known = { id: 'fact:qualified', type: 'market', evidenceLevel: 'verified_market' }
  const { report, droppedEvidence } = softRepairReport({
    kind: 'integrated', availability: 'available', status: 'completed', gaps: [], limitations: [],
    supportingEvidence: ['fact:qualified', 'fact:missing'],
    keyJudgments: [{
      type: 'market', statement: '短期偏强', direction: 'bullish', confidence: 'high',
      supportingEvidence: ['fact:missing'], contraryEvidence: [], contraryEvidenceStatus: 'none_found',
      invalidationConditions: ['跌破均线'], affectedByMissingDomains: [],
    }],
  }, { role: 'main', knownFacts: [known] })

  assert.deepEqual(droppedEvidence, ['fact:missing', 'fact:missing'])
  assert.deepEqual(report.supportingEvidence, ['fact:qualified'])
  assert.equal(report.status, 'partial')
  assert.match((report.limitations as string[]).join(' '), /fact:missing/)
})

test('兜底补齐信封与数组字段后可落库，不整单报废', () => {
  const salvaged = salvageReport({ title: '只有标题的报告' }, { role: 'main', knownFacts: [] })
  const result = validateReportCandidate(salvaged, { role: 'main', knownFacts: [] })
  assert.equal(result.ok, true)
  assert.equal(salvaged.status, 'partial')
  assert.deepEqual(salvaged.keyJudgments, [])
  assert.match((salvaged.limitations as string[]).join(' '), /partial/)
})
