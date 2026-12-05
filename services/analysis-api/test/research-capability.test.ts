import { readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import test from 'node:test'

import { createResearchToolExecutor } from '../src/service/research-capability.js'
import { createToolRegistry, registeredToolDefinitions } from '../src/service/tool-registry.js'
import { projectResearchView } from '../src/service/research-export.js'

test('自由研究报价直接读取当前批量行情并保留观测时间与来源', async () => {
  const calls: Array<{ symbols: string[]; force: boolean | undefined }> = []
  const execute = createResearchToolExecutor({
    fetchMarketQuotes: async (symbols, _signal, options) => {
      calls.push({ symbols, force: options?.force })
      return {
        snapshots: [
          { symbol: 'SPY', price: 701, previousClose: 700, observedAt: '2026-09-24T13:30:00Z', source: 'tencent', degraded: false, sources: [] },
          { symbol: 'QQQ', price: null, previousClose: null, observedAt: null, source: null, degraded: true, sources: [] },
        ],
        fetchedAt: Date.parse('2026-09-24T13:30:01Z'), cached: false,
      }
    },
  })({ threadId: 'quotes', knownFacts: new Map() })
  const result = await execute('get_market_quotes', { symbols: ['spy', 'QQQ'] }, new AbortController().signal, async () => {})
  assert.equal(result.isError, false)
  assert.deepEqual(calls, [{ symbols: ['SPY', 'QQQ'], force: true }])
  assert.equal(result.result.fetchedAt, '2026-09-24T13:30:01.000Z')
  assert.deepEqual(result.result.gaps, [{ capability: 'quote', symbol: 'QQQ', reason: 'quote_unavailable' }])
  const projected = createToolRegistry(registeredToolDefinitions).projectResult('get_market_quotes', result.result)
  assert.deepEqual(projected.quotes, [
    { symbol: 'SPY', price: 701, previousClose: 700, observedAt: '2026-09-24T13:30:00Z', source: 'tencent', degraded: false },
    { symbol: 'QQQ', degraded: true },
  ])
})

test('估值降级的市销率和逐标的缺口经过自由对话投影仍然可见', async () => {
  const execute = createResearchToolExecutor({
    getValuationEvidence: async (symbol) => ({
      symbol, facts: [], currentMultiples: { ps: 20 },
      methods: { relative: { status: 'unavailable', reason: 'missing_comparables_and_historical_anchor' } },
      gaps: [{ capability: 'valuation_methods', reason: 'current_multiples_only' }],
    }),
  })({ threadId: 'valuation-fallback', knownFacts: new Map() })
  const registry = createToolRegistry(registeredToolDefinitions)
  const response = await execute('compare_securities', { symbols: ['NET', 'DDOG'] }, new AbortController().signal, async () => {})
  const projected = registry.projectResult('compare_securities', response.result)
  assert.deepEqual((projected.comparisons as Array<Record<string, unknown>>).map((row) => row.currentMultiples), [{ ps: 20 }, { ps: 20 }])
  assert.deepEqual((projected.gaps as Array<Record<string, unknown>>).filter((gap) => gap.capability === 'valuation_methods'), [
    { symbol: 'NET', capability: 'valuation_methods', reason: 'current_multiples_only' },
    { symbol: 'DDOG', capability: 'valuation_methods', reason: 'current_multiples_only' },
  ])
  const fact = {
    id: 'fact:NET:current-multiple:ps', type: 'valuation_multiple',
    value: { method: 'ps', multiple: 20, formula: 'market_cap_usd / ttm_revenue_usd',
      unit: 'multiple', inputFactIds: ['fact:market', 'fact:revenue'], financialPeriod: 'CY2026Q2' },
    observedAt: '2026-09-18T20:00:00Z', fetchedAt: '2026-09-21T00:00:00Z',
    source: 'deterministic-calculation', sourceReference: 'https://www.sec.gov/',
  }
  assert.deepEqual(projectResearchView(fact), fact)
  const filingFact = { ...fact, type: 'filing_document', value: {
    symbol: 'NET', filingId: 'test', summary: 'Cover page',
    passages: ['Cover page', 'Item 1.01 Convertible notes financing agreement.'],
  } }
  assert.deepEqual(projectResearchView(filingFact), filingFact)
})

const news = {
  id: 'fact:news:1', type: 'news', value: { title: 'Product launch' },
  observedAt: '2026-09-04T10:00:00Z', fetchedAt: '2026-09-04T10:01:00Z',
  source: 'news-source', sourceReference: 'https://example.com/news', evidenceLevel: 'title_only',
}
const filing = {
  id: 'fact:NVDA:official-event:0001', type: 'company_event',
  value: { symbol: 'NVDA', filingId: '0001', form: '8-K' },
  observedAt: '2026-09-04', fetchedAt: '2026-09-04T10:01:00Z',
  source: 'sec', sourceReference: 'https://www.sec.gov/filing',
  evidenceLevel: 'official_company_event',
}

test('自由研究统一搜索并按证据类型读取新闻正文或官方 Filing', async () => {
  const calls: string[] = []
  const knownFacts = new Map()
  const execute = createResearchToolExecutor({
    searchNewsCandidates: async (query) => {
      calls.push(`search:${query}`)
      return { facts: [news], sources: [{ source: 'news-source', status: 'ok' }], eligibility: {
        eligible: true, normalizedQuery: query, reasons: [
          { source: 'one', reason: 'title_only' },
          { source: 'two', reason: 'empty' },
          { source: 'three', reason: 'unavailable' },
        ],
      } }
    },
    listOfficialCompanyEvents: async (symbol) => {
      calls.push(`events:${symbol}`)
      return { facts: [filing], sources: [{ source: 'sec', status: 'ok' }] }
    },
    readNewsDocument: async (candidate) => {
      calls.push(`news-document:${candidate.id}`)
      return { facts: [{ ...news, id: 'fact:news-document:1', evidenceLevel: 'verified_news' }] }
    },
    readFilingDocument: async (symbol, filingId, cursor) => {
      calls.push(`filing:${symbol}:${filingId}:${cursor ?? ''}`)
      return {
        facts: [{ ...filing, id: 'fact:filing-page:1', evidenceLevel: 'official_filing' }],
        returnedCount: 100, totalCount: 200, nextCursor: '100', truncated: true,
      }
    },
  })({ threadId: 'thread-1', knownFacts })
  const signal = new AbortController().signal

  const search = await execute(
    'search_evidence', { query: 'NVDA event', symbol: 'NVDA' }, signal, async () => {},
  )
  assert.deepEqual((search.result.facts as Array<{ id: string }>).map(({ id }) => id), [
    news.id, filing.id,
  ])
  assert.deepEqual(search.result.sources, [
    { source: 'news-source', status: 'ok' }, { source: 'sec', status: 'ok' },
  ])
  assert.equal((search.result.eligibility as { eligible: boolean }).eligible, false)

  const newsDocument = await execute(
    'read_evidence', { evidenceId: news.id }, signal, async () => {},
  )
  assert.equal((newsDocument.result.facts as Array<{ evidenceLevel: string }>)[0]?.evidenceLevel, 'verified_news')
  const filingDocument = await execute(
    'read_evidence', { evidenceId: filing.id, cursor: '0' }, signal, async () => {},
  )
  assert.equal(filingDocument.result.nextCursor, '100')
  assert.deepEqual(calls, [
    'search:NVDA event', 'events:NVDA',
    `news-document:${news.id}`, 'filing:NVDA:0001:0',
  ])
})

test('自由研究公司档案按部分独立降级且市场结构由宿主确定性计算', async () => {
  const knownFacts = new Map()
  const financialFact = { ...filing, id: 'fact:financial:1', type: 'reported_financial' }
  const technicalFact = { ...filing, id: 'fact:technical:1', type: 'technical_analysis' }
  const execute = createResearchToolExecutor({
    getFinancialOverview: async () => ({
      facts: [financialFact], overview: { symbol: 'NVDA', latestPeriod: 'CY2026Q2' },
      sources: [{ source: 'sec', status: 'ok' }],
    }),
    getValuationEvidence: async () => { throw new Error('valuation_unavailable') },
    listOfficialCompanyEvents: async () => ({ facts: [filing], sources: [] }),
    getTechnicalEvidence: async () => ({
      facts: [technicalFact], symbol: 'NVDA', actualStart: '2025-09-04', actualEnd: '2026-09-04',
      totalBarCount: 252, structures: {}, indicators: {}, volatility: {}, drawdown: {},
      volumePrice: {}, keyLevels: {}, conflicts: [],
    }),
  })({ threadId: 'thread-2', knownFacts })
  const signal = new AbortController().signal

  const dossier = await execute(
    'get_company_dossier', { symbol: 'NVDA' }, signal, async () => {},
  )
  assert.equal((dossier.result.overview as { latestPeriod: string }).latestPeriod, 'CY2026Q2')
  assert.deepEqual((dossier.result.facts as Array<{ id: string }>).map(({ id }) => id), [
    financialFact.id, filing.id,
  ])
  assert.deepEqual(dossier.result.gaps, [{
    capability: 'valuation', reason: 'valuation_unavailable',
  }])

  const structure = await execute(
    'get_market_structure', { symbol: 'NVDA' }, signal, async () => {},
  )
  assert.equal(structure.result.totalBarCount, 252)
  assert.equal(knownFacts.has(technicalFact.id), true)
})

test('自由研究提供紧凑起始资料、同口径标的比较和私有组合聚合', async () => {
  const knownFacts = new Map()
  const execute = createResearchToolExecutor({
    fetchFinancialContext: async (symbol) => ({
      symbol, facts: [{ ...news, id: `fact:${symbol}:context` }], gaps: [],
    }),
    getFinancialOverview: async (symbol) => ({
      facts: [{ ...news, id: `fact:${symbol}:financial` }],
      overview: { symbol, latestPeriod: 'CY2026Q2', qualityFlags: [] }, sources: [],
    }),
    getValuationEvidence: async (symbol) => ({
      facts: [{ ...news, id: `fact:${symbol}:valuation` }], symbol,
      currentMultiples: { pe: symbol === 'NVDA' ? 30 : 20 }, methods: {},
      authorizedComparables: [], comparables: [], historicalRanges: {},
      privateDiagnostic: '不得进入自由研究结果',
    }),
    getTechnicalEvidence: async (symbol) => {
      if (symbol === 'AMD') throw new Error('technical_unavailable')
      return {
        facts: [{ ...news, id: `fact:${symbol}:technical` }], symbol,
        structures: { '20d': { status: 'up' } }, indicators: { rsi14: 55 },
        volatility: {}, drawdown: {}, volumePrice: {}, keyLevels: {}, conflicts: [],
        providerEnvelope: { secret: '不得进入自由研究结果' },
      }
    },
    listPortfolioSymbols: async () => ['NVDA', 'AMD'],
    fetchMarketPrices: async (symbols) => Object.fromEntries(symbols.map((item) => [item, 100])),
    getPortfolioContext: async (symbol, prices) => ({
      position: { symbol, quantity: 2, marketPrice: prices[symbol], portfolioWeight: 0.4 },
      portfolio: { totalMarketValue: 500, positionCount: 2 },
    }),
  })({ threadId: 'thread-3', knownFacts })
  const signal = new AbortController().signal

  const context = await execute(
    'get_research_context', { symbol: 'NVDA' }, signal, async () => {},
  )
  assert.equal(context.result.symbol, 'NVDA')

  const comparison = await execute(
    'compare_securities', { symbols: ['nvda', 'AMD'] }, signal, async () => {},
  )
  assert.deepEqual((comparison.result.comparisons as Array<{ symbol: string }>).map(({ symbol }) => symbol), [
    'NVDA', 'AMD',
  ])
  assert.equal((comparison.result.comparisons as Array<any>)[0]?.currentMultiples.pe, 30)
  assert.doesNotMatch(JSON.stringify(comparison.result), /privateDiagnostic|providerEnvelope|不得进入/)
  assert.deepEqual(comparison.result.gaps, [{
    capability: 'market_structure', symbol: 'AMD', reason: 'technical_unavailable',
  }])

  const exposure = await execute(
    'get_portfolio_exposure', { symbol: 'NVDA' }, signal, async () => {},
  )
  assert.deepEqual(exposure.result.position, {
    symbol: 'NVDA', quantity: 2, marketPrice: 100, portfolioWeight: 0.4,
  })
  assert.deepEqual(exposure.result.portfolio, { totalMarketValue: 500, positionCount: 2 })
})

test('自由研究比较拒绝越过当前对话授权的标的范围', async () => {
  const execute = createResearchToolExecutor({
    getFinancialOverview: async () => ({ facts: [], overview: {}, sources: [] }),
  }, { symbols: ['NVDA'] })({ threadId: 'thread-scoped', knownFacts: new Map() })
  const result = await execute(
    'compare_securities', { symbols: ['NVDA', 'AMD'] },
    new AbortController().signal, async () => {},
  )
  assert.equal(result.isError, true)
  assert.equal(result.result.error, 'tool_symbol_not_allowed')
})

test('自由研究深工具把缺失 adapter 和子能力缺口统一投影为 partial gaps', async () => {
  const execute = createResearchToolExecutor({
    searchNewsCandidates: async () => ({
      facts: [], gaps: [{ capability: 'news_body', reason: 'unavailable' }],
    } as any),
    getFinancialOverview: async () => ({
      facts: [], overview: { symbol: 'NVDA' }, sources: [],
      gaps: [{ capability: 'financial_period', reason: 'missing' }],
    } as any),
  })({ threadId: 'thread-gaps', knownFacts: new Map() })
  const signal = new AbortController().signal

  const search = await execute(
    'search_evidence', { query: 'NVDA event', symbol: 'NVDA' }, signal, async () => {},
  )
  assert.deepEqual(search.result.gaps, [
    { capability: 'official_company_events', reason: 'tool_not_available' },
    { capability: 'news_body', reason: 'unavailable' },
  ])

  const dossier = await execute(
    'get_company_dossier', { symbol: 'NVDA' }, signal, async () => {},
  )
  assert.deepEqual(dossier.result.gaps, [
    { capability: 'valuation', reason: 'tool_not_available' },
    { capability: 'official_company_events', reason: 'tool_not_available' },
    { capability: 'financial_period', reason: 'missing' },
  ])

  for (const name of ['get_research_context', 'get_market_structure']) {
    const result = await execute(name, { symbol: 'NVDA' }, signal, async () => {})
    assert.equal(result.isError, false)
    assert.deepEqual(result.result.gaps, [{ capability: name, reason: 'tool_not_available' }])
  }
})

test('NET 的公开报价允许同时查询 SPY 与 QQQ，保留其他标的作用域', async () => {
  const execute = createResearchToolExecutor({
    fetchMarketQuotes: async (symbols) => ({
      snapshots: symbols.map((symbol) => ({ symbol, price: 100, source: 'fixture', observedAt: null, degraded: false, sources: [] })),
      fetchedAt: 0, cached: false,
    }),
  }, { symbols: ['NET'] })({ threadId: 'net-benchmark-regression', knownFacts: new Map() })
  const fixture = new URL('../../market-data/tests/fixtures/ant-net-2026-12-03.json', import.meta.url)
  const { NET: sample } = JSON.parse(readFileSync(fixture, 'utf8'))
  assert.equal(sample.oldError, 'tool_symbol_not_allowed')
  const quote = (symbols: string[]) => execute(sample.tool, { symbols }, new AbortController().signal, async () => {})
  const result = await quote(sample.input.symbols)
  assert.equal(result.isError, false)
  assert.equal((result.result.quotes as unknown[]).length, 3)
  assert.equal((await quote(['NET', 'NVDA'])).result.error, 'tool_symbol_not_allowed')
})


test('报告投影保留单独的 8-K 财务口径与 SEC 附件链接', () => {
  const reference = 'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000088/supplementalfinancialinfor.htm'
  const value = {
    classification: 'supplemental', form: '8-K', exhibit: '99.3', filingId: '0001045810-26-000088',
    basis: 'US GAAP', audited: false, filingStatus: 'furnished', scope: 'quarter', period: 'FY2027Q3',
    periodEnd: '2026-10-25', filedAt: '2026-11-17', formalThrough: '2026-07-26',
    metrics: [{ metric: 'revenue', value: 115_844_000_000, unit: 'USD' }],
  }
  const fact = { id: 'supplement:NVDA', type: 'supplemental_financial', source: 'sec',
    observedAt: '2026-10-25', fetchedAt: '2026-12-06', sourceReference: reference,
    evidenceLevel: 'reported_financial', value }
  assert.deepEqual(projectResearchView(fact), fact)
})
