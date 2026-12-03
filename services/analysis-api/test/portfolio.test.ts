import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { buildApp } from '../src/app.js'
import type { QuoteSnapshot } from '../src/adapters/financial-data-client.js'
import { createQuoteCache, pricesFromSnapshots } from '../src/service/quote-cache.js'
import { createTestProductDatabase } from './support/product-database.js'

const healthyFinancialData = async () => ({
  service: 'financial-data' as const,
  status: 'ok' as const,
})

const testDatabases = new Map<string, ReturnType<typeof createTestProductDatabase>>()

function productDatabaseFor(storageKey: string) {
  const existing = testDatabases.get(storageKey)
  if (existing) return existing
  const created = createTestProductDatabase()
  testDatabases.set(storageKey, created)
  return created
}

async function createTestApp(storageKey: string) {
  const app = buildApp({
    ...productDatabaseFor(storageKey), financialDataHealth: healthyFinancialData,
  })
  await app.ready()
  return app
}

async function createPricedTestApp(storageKey: string, prices: Record<string, number>) {
  const app = buildApp({
    ...productDatabaseFor(storageKey),
    financialDataHealth: healthyFinancialData,
    fetchMarketPrices: async (symbols) => Object.fromEntries(
      symbols.flatMap((symbol) => prices[symbol] === undefined ? [] : [[symbol, prices[symbol]]]),
    ),
  })
  await app.ready()
  return app
}

async function createHistoricalTestApp(storageKey: string, prices: Record<string, number>, now: () => Date) {
  const app = buildApp({
    ...productDatabaseFor(storageKey),
    financialDataHealth: healthyFinancialData,
    fetchMarketPrices: async (symbols) => Object.fromEntries(
      symbols.flatMap((symbol) => prices[symbol] === undefined ? [] : [[symbol, prices[symbol]]]),
    ),
    now,
  })
  await app.ready()
  return app
}

test('用户可以新增、修改、查看和删除手工持仓', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-portfolio-'))
  const app = await createTestApp(join(dataDir, 'storage'))

  const created = await app.inject({
    method: 'PUT',
    url: '/api/positions/NVDA',
    payload: { quantity: 10, averageCost: 100 },
  })
  assert.equal(created.statusCode, 200)

  const updated = await app.inject({
    method: 'PUT',
    url: '/api/positions/nvda',
    payload: { quantity: 12, averageCost: 105 },
  })
  assert.equal(updated.statusCode, 200)

  const listed = await app.inject({ method: 'GET', url: '/api/positions' })
  assert.deepEqual(listed.json(), {
    positions: [{ symbol: 'NVDA', quantity: 12, averageCost: 105 }],
  })

  const removed = await app.inject({ method: 'DELETE', url: '/api/positions/NVDA' })
  assert.equal(removed.statusCode, 204)
  assert.deepEqual(
    (await app.inject({ method: 'GET', url: '/api/positions' })).json(),
    { positions: [] },
  )

  await app.close()
})

test('用户可以维护现金并查看组合总值、仓位和未实现盈亏', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-overview-'))
  const app = await createPricedTestApp(join(dataDir, 'storage'), { NVDA: 120, MSFT: 180 })
  await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 10, averageCost: 100 } })
  await app.inject({ method: 'PUT', url: '/api/positions/MSFT', payload: { quantity: 5, averageCost: 200 } })

  const cash = await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 500 } })
  assert.equal(cash.statusCode, 200)
  assert.deepEqual(cash.json(), { cash: 500 })

  const response = await app.inject({ method: 'GET', url: '/api/portfolio' })
  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), {
    cash: 500,
    principal: null,
    recovery: null,
    totalCost: 2000,
    totalMarketValue: 2100,
    totalEquity: 2600,
    totalUnrealizedProfitLoss: 100,
    totalUnrealizedReturn: 0.05,
    pricedPositionCount: 2,
    unpricedPositionCount: 0,
    positions: [
      { symbol: 'MSFT', quantity: 5, averageCost: 200, costAmount: 1000, dailyChange: null, dailyReturn: null, marketPrice: 180, marketValue: 900, unrealizedProfitLoss: -100, unrealizedReturn: -0.1, portfolioWeight: 900 / 2600 },
      { symbol: 'NVDA', quantity: 10, averageCost: 100, costAmount: 1000, dailyChange: null, dailyReturn: null, marketPrice: 120, marketValue: 1200, unrealizedProfitLoss: 200, unrealizedReturn: 0.2, portfolioWeight: 1200 / 2600 },
    ],
  })
  await app.close()
})

test('用户可以设置和清除本金线，拒绝非法本金且不改变账本', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-principal-'))
  const app = await createPricedTestApp(join(dataDir, 'storage'), { NVDA: 100 })
  try {
    await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 2, averageCost: 120 } })
    await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 50 } })
    const positions = (await app.inject({ method: 'GET', url: '/api/positions' })).json()
    const events = (await app.inject({ method: 'GET', url: '/api/portfolio/events' })).json()
    const saved = await app.inject({ method: 'PUT', url: '/api/portfolio/principal', payload: { principal: 300 } })
    assert.equal(saved.statusCode, 200)
    assert.equal(saved.json().principal, 300)
    assert.deepEqual(saved.json().recovery, { shortfall: 50, requiredReturn: 0.2 })
    assert.equal(saved.json().totalEquity, 250)
    assert.equal(saved.json().cash, 50)
    assert.deepEqual(saved.json().positions.map(({ symbol, quantity, averageCost }: {
      symbol: string; quantity: number; averageCost: number
    }) => ({ symbol, quantity, averageCost })), positions.positions)
    const overview = (await app.inject({ method: 'GET', url: '/api/portfolio' })).json()
    assert.equal(overview.principal, 300)
    assert.deepEqual(overview.recovery, { shortfall: 50, requiredReturn: 0.2 })
    const stored = (await app.inject({ method: 'GET', url: '/api/portfolio/stored' })).json()
    assert.equal(stored.principal, 300)
    assert.equal(stored.recovery, null)

    for (const payload of [{}, { principal: 0 }, { principal: -1 }, { principal: '300' }, { principal: true }]) {
      const rejected = await app.inject({ method: 'PUT', url: '/api/portfolio/principal', payload })
      assert.equal(rejected.statusCode, 400)
      assert.deepEqual(rejected.json(), { error: 'invalid_principal' })
    }
    const infinite = await app.inject({
      method: 'PUT', url: '/api/portfolio/principal',
      headers: { 'content-type': 'application/json' }, payload: '{"principal":1e400}',
    })
    assert.equal(infinite.statusCode, 400)
    assert.equal((await app.inject({ method: 'GET', url: '/api/portfolio' })).json().principal, 300)
    const cleared = await app.inject({ method: 'PUT', url: '/api/portfolio/principal', payload: { principal: null } })
    assert.equal(cleared.statusCode, 200)
    assert.equal(cleared.json().principal, null)
    assert.equal(cleared.json().recovery, null)
    assert.equal(cleared.json().totalEquity, 250)
    const after = (await app.inject({ method: 'GET', url: '/api/portfolio' })).json()
    assert.equal(after.principal, null)
    assert.equal(after.recovery, null)
    assert.equal(after.cash, 50)
    assert.deepEqual((await app.inject({ method: 'GET', url: '/api/positions' })).json(), positions)
    assert.deepEqual((await app.inject({ method: 'GET', url: '/api/portfolio/events' })).json(), events)
  } finally { await app.close() }
})

test('组合读取返回行情观测时间与来源，手动刷新绕过缓存', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-quote-freshness-'))
  let loads = 0
  const cache = createQuoteCache(async (symbols): Promise<QuoteSnapshot[]> => {
    loads += 1
    return symbols.map((symbol) => ({
      symbol, price: 120, previousClose: 125, observedAt: '2026-03-05T14:00:00.000Z', source: 'tencent',
      degraded: false, sources: [],
    }))
  }, { ttlMs: 10_000 })
  const app = buildApp({
    ...productDatabaseFor(join(dataDir, 'storage')),
    financialDataHealth: healthyFinancialData,
    fetchMarketPrices: async (symbols, signal) => pricesFromSnapshots((await cache.read(symbols, signal)).snapshots),
    fetchMarketQuotes: (symbols, signal, options) => cache.read(symbols, signal, options),
  })
  await app.ready()
  await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 10, averageCost: 100 } })

  const first = await app.inject({ method: 'GET', url: '/api/portfolio' })
  assert.equal(loads, 1)
  assert.deepEqual(first.json().quotes, {
    observedAt: '2026-03-05T14:00:00.000Z', sources: ['tencent'],
    fetchedAt: first.json().quotes.fetchedAt, cached: false,
  })

  const cached = await app.inject({ method: 'GET', url: '/api/portfolio' })
  assert.equal(loads, 1)
  assert.equal(cached.json().quotes.cached, true)

  const refreshed = await app.inject({ method: 'GET', url: '/api/portfolio?refresh=1' })
  assert.equal(loads, 2)
  assert.equal(refreshed.json().quotes.cached, false)
  assert.equal(refreshed.json().positions[0].marketPrice, 120)
  assert.equal(refreshed.json().positions[0].dailyChange, -5)
  assert.equal(refreshed.json().positions[0].dailyReturn, -0.04)
  await app.close()
})

test('用户可以为当前持仓建立版本化盈利保护计划并读取确定性状态', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-profit-protection-'))
  const app = await createPricedTestApp(join(dataDir, 'storage'), { CRDO: 216 })
  await app.inject({
    method: 'PUT', url: '/api/positions/CRDO',
    payload: { quantity: 5, averageCost: 180 },
  })

  const created = await app.inject({
    method: 'PUT', url: '/api/positions/CRDO/profit-protection',
    payload: {
      anchorPrice: 180, invalidationPrice: 162,
      coreRatio: 0.6, maxPortfolioWeight: 1,
    },
  })
  assert.equal(created.statusCode, 200)
  assert.equal(created.json().revision, 1)

  const response = await app.inject({ method: 'GET', url: '/api/profit-protection' })
  assert.equal(response.statusCode, 200)
  assert.equal(response.json().positions[0].symbol, 'CRDO')
  assert.equal(response.json().positions[0].currentR, 2)
  assert.equal(response.json().positions[0].bindingRule, 'first_take_profit')
  assert.equal(response.json().summary.triggered, 1)
})

test('盈利保护 API 拒绝不存在的财报日历日期', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-profit-protection-date-'))
  const app = await createTestApp(join(dataDir, 'storage'))
  await app.inject({
    method: 'PUT', url: '/api/positions/CRDO',
    payload: { quantity: 5, averageCost: 180 },
  })

  const response = await app.inject({
    method: 'PUT', url: '/api/positions/CRDO/profit-protection',
    payload: {
      anchorPrice: 180, invalidationPrice: 162,
      coreRatio: 0.6, maxPortfolioWeight: 1,
      earningsDate: '2026-02-31', earningsRiskStartsAt: '2026-02-20',
    },
  })

  assert.equal(response.statusCode, 400)
  assert.deepEqual(response.json(), { error: 'invalid_profit_protection_plan' })
  await app.close()
})

test('用户不等待外部行情也能读取已保存的持仓和现金', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-stored-portfolio-'))
  const app = await createTestApp(join(dataDir, 'storage'))
  await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 10, averageCost: 100 } })
  await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 500 } })

  const response = await app.inject({ method: 'GET', url: '/api/portfolio/stored' })

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), {
    cash: 500,
    principal: null,
    recovery: null,
    totalCost: 1000,
    totalMarketValue: null,
    totalEquity: null,
    totalUnrealizedProfitLoss: null,
    totalUnrealizedReturn: null,
    pricedPositionCount: 0,
    unpricedPositionCount: 1,
    positions: [{
      symbol: 'NVDA', quantity: 10, averageCost: 100, costAmount: 1000,
      marketPrice: null, marketValue: null, unrealizedProfitLoss: null,
      unrealizedReturn: null, portfolioWeight: null, dailyChange: null, dailyReturn: null,
    }],
  })
  await app.close()
})

test('组合行情请求超时不会把仍在请求中的价格误报为已获取', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-portfolio-timeout-'))
  const app = buildApp({
    ...productDatabaseFor(join(dataDir, 'storage')),
    financialDataHealth: healthyFinancialData,
    marketPriceTimeoutMs: 20,
    fetchMarketPrices: async (_symbols, signal) => {
      await new Promise((resolve) => setTimeout(resolve, 50))
      return signal.aborted ? {} : { NVDA: 120 }
    },
  })
  await app.ready()
  await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 10, averageCost: 100 } })

  const response = await app.inject({ method: 'GET', url: '/api/portfolio' })

  assert.equal(response.statusCode, 200)
  assert.equal(response.json().pricedPositionCount, 0)
  assert.equal(response.json().positions[0].marketPrice, null)
  await app.close()
})

test('减仓按成交价增加现金并保留平均成本', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-reduce-'))
  const app = await createPricedTestApp(join(dataDir, 'storage'), { NVDA: 120 })
  await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 10, averageCost: 100 } })
  await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 500 } })

  const reduced = await app.inject({
    method: 'POST', url: '/api/positions/NVDA/reduce', payload: { quantity: 4, price: 125 },
  })
  assert.equal(reduced.statusCode, 200)
  assert.deepEqual(reduced.json(), {
    position: { symbol: 'NVDA', quantity: 6, averageCost: 100 },
    cash: 1000,
    proceeds: 500,
    realizedProfitLoss: 100,
  })
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/positions' })).json(), {
    positions: [{ symbol: 'NVDA', quantity: 6, averageCost: 100 }],
  })
  await app.close()
})

test('组合行情形成每日权益快照，同日盘中覆盖且收盘快照不被盘中值回退', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-history-'))
  const storageKey = join(dataDir, 'history')
  const prices = { NVDA: 110 }
  let observedAt = new Date('2026-08-11T19:00:00Z')
  const app = await createHistoricalTestApp(storageKey, prices, () => observedAt)
  await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 10, averageCost: 100 } })
  await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 100 } })
  await app.inject({ method: 'GET', url: '/api/portfolio' })

  prices.NVDA = 120
  observedAt = new Date('2026-08-11T20:05:00Z')
  await app.inject({ method: 'GET', url: '/api/portfolio' })
  prices.NVDA = 90
  observedAt = new Date('2026-08-11T19:30:00Z')
  await app.inject({ method: 'GET', url: '/api/portfolio' })

  prices.NVDA = 125
  observedAt = new Date('2026-08-12T15:00:00Z')
  await app.inject({ method: 'GET', url: '/api/portfolio' })

  const history = (await app.inject({ method: 'GET', url: '/api/portfolio/history?limit=30' })).json()
  assert.equal(history.currency, 'USD')
  assert.deepEqual(history.snapshots, [
    {
      marketDay: '2026-08-12', totalEquity: 1350, totalMarketValue: 1250, cash: 100,
      holdingsCount: 1, pricedCount: 1, observedAt: '2026-08-12T15:00:00.000Z', afterClose: false,
      dailyChange: 50, dailyReturn: 50 / 1300,
    },
    {
      marketDay: '2026-08-11', totalEquity: 1300, totalMarketValue: 1200, cash: 100,
      holdingsCount: 1, pricedCount: 1, observedAt: '2026-08-11T20:05:00.000Z', afterClose: true,
      dailyChange: null, dailyReturn: null,
    },
  ])
  await app.close()
})

test('减仓数量不能超过当前持仓且现金不能为负数', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-reduce-invalid-'))
  const app = await createTestApp(join(dataDir, 'storage'))
  await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 2, averageCost: 100 } })
  assert.equal((await app.inject({ method: 'POST', url: '/api/positions/NVDA/reduce', payload: { quantity: 3, price: 120 } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: -1 } })).statusCode, 400)
  await app.close()
})

test('持仓语境计算市值盈亏和组合集中度且不返回其他持仓明细', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-context-'))
  const app = await createTestApp(join(dataDir, 'storage'))
  await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 10, averageCost: 100 } })
  await app.inject({ method: 'PUT', url: '/api/positions/MSFT', payload: { quantity: 5, averageCost: 200 } })

  const response = await app.inject({
    method: 'POST',
    url: '/api/portfolio-context',
    payload: { symbol: 'NVDA', marketPrices: { NVDA: 120, MSFT: 240 } },
  })

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), {
    position: {
      symbol: 'NVDA',
      quantity: 10,
      averageCost: 100,
      marketPrice: 120,
      marketValue: 1200,
      unrealizedProfitLoss: 200,
      portfolioWeight: 0.5,
    },
    portfolio: {
      totalMarketValue: 2400,
      largestPositionWeight: 0.5,
      topThreeWeight: 1,
      positionCount: 2,
      pricedPositionCount: 2,
      unpricedPositionCount: 0,
    },
  })
  assert.doesNotMatch(response.body, /MSFT/)

  await app.close()
})

test('没有当前标的持仓时返回公共分析语境', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-no-position-'))
  const app = await createTestApp(join(dataDir, 'storage'))

  const response = await app.inject({
    method: 'POST',
    url: '/api/portfolio-context',
    payload: { symbol: 'AAPL', marketPrices: {} },
  })

  assert.equal(response.statusCode, 200)
  assert.deepEqual(response.json(), {
    position: null,
    portfolio: {
      totalMarketValue: 0,
      largestPositionWeight: 0,
      topThreeWeight: 0,
      positionCount: 0,
      pricedPositionCount: 0,
      unpricedPositionCount: 0,
    },
  })

  await app.close()
})

test('部分持仓缺少行情时不伪造组合权重或集中度', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-partial-prices-'))
  const app = await createTestApp(join(dataDir, 'storage'))
  await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 10, averageCost: 100 } })
  await app.inject({ method: 'PUT', url: '/api/positions/MSFT', payload: { quantity: 5, averageCost: 200 } })
  const response = await app.inject({
    method: 'POST', url: '/api/portfolio-context',
    payload: { symbol: 'NVDA', marketPrices: { NVDA: 120 } },
  })
  assert.deepEqual(response.json().position.portfolioWeight, null)
  assert.deepEqual(response.json().portfolio, {
    totalMarketValue: null, largestPositionWeight: null, topThreeWeight: null,
    positionCount: 2, pricedPositionCount: 1, unpricedPositionCount: 1,
  })
  await app.close()
})

test('持仓在 Analysis API 重新打开数据库后仍然存在', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-persistence-'))
  const storageKey = join(dataDir, 'persistence')
  const firstApp = await createTestApp(storageKey)
  await firstApp.inject({ method: 'PUT', url: '/api/positions/AMD', payload: { quantity: 8, averageCost: 90 } })
  await firstApp.close()

  const secondApp = await createTestApp(storageKey)
  const response = await secondApp.inject({ method: 'GET', url: '/api/positions' })
  assert.deepEqual(response.json(), {
    positions: [{ symbol: 'AMD', quantity: 8, averageCost: 90 }],
  })
  await secondApp.close()
})

test('持仓接口拒绝无效数量和成本', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-validation-'))
  const app = await createTestApp(join(dataDir, 'storage'))

  const response = await app.inject({
    method: 'PUT',
    url: '/api/positions/NVDA',
    payload: { quantity: 0, averageCost: -1 },
  })

  assert.equal(response.statusCode, 400)
  assert.deepEqual(response.json(), { error: 'invalid_position' })
  await app.close()
})
test('加仓按成交价扣减现金并按加权平均更新成本，现金不足时拒绝', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-buy-'))
  const app = await createTestApp(join(dataDir, 'storage'))
  await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 2200 } })

  const first = await app.inject({
    method: 'POST', url: '/api/positions/NVDA/buy', payload: { quantity: 10, price: 100 },
  })
  assert.equal(first.statusCode, 200)
  assert.deepEqual(first.json(), {
    position: { symbol: 'NVDA', quantity: 10, averageCost: 100 },
    cash: 1200,
    spent: 1000,
  })

  const second = await app.inject({
    method: 'POST', url: '/api/positions/nvda/buy', payload: { quantity: 10, price: 120 },
  })
  assert.equal(second.statusCode, 200)
  assert.deepEqual(second.json(), {
    position: { symbol: 'NVDA', quantity: 20, averageCost: 110 },
    cash: 0,
    spent: 1200,
  })

  const rejected = await app.inject({
    method: 'POST', url: '/api/positions/NVDA/buy', payload: { quantity: 1, price: 1 },
  })
  assert.equal(rejected.statusCode, 400)
  assert.deepEqual(rejected.json(), { error: 'insufficient_cash' })
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/positions' })).json(), {
    positions: [{ symbol: 'NVDA', quantity: 20, averageCost: 110 }],
  })
  assert.equal((await app.inject({ method: 'GET', url: '/api/portfolio' })).json().cash, 0)
  await app.close()
})

test('资金调整以目标值记录入金或出金事件，目标不变时不产生事件', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-cash-adjust-'))
  const app = await createTestApp(join(dataDir, 'storage'))

  await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 800 } })
  await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 300 } })
  const unchanged = await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 300 } })
  assert.deepEqual(unchanged.json(), { cash: 300 })

  const events = (await app.inject({ method: 'GET', url: '/api/portfolio/events' })).json().events
  assert.deepEqual(
    events.map((event: { kind: string; amount: number; note: string }) => ({
      kind: event.kind, amount: event.amount, note: event.note,
    })),
    [
      { kind: 'cash_adjust', amount: -500, note: '出金' },
      { kind: 'cash_adjust', amount: 800, note: '入金' },
    ],
  )
  await app.close()
})

test('调仓事件账本覆盖买入、卖出、入金与校准，删除持仓记录校准到零', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'vibe-invest-events-'))
  const app = await createPricedTestApp(join(dataDir, 'storage'), { NVDA: 120 })
  await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 2000 } })
  await app.inject({ method: 'POST', url: '/api/positions/NVDA/buy', payload: { quantity: 10, price: 100 } })
  await app.inject({ method: 'POST', url: '/api/positions/NVDA/reduce', payload: { quantity: 4, price: 125 } })
  await app.inject({ method: 'PUT', url: '/api/positions/NVDA', payload: { quantity: 8, averageCost: 95 } })

  const overview = (await app.inject({ method: 'GET', url: '/api/portfolio' })).json()
  assert.equal(overview.cash, 1500)
  assert.deepEqual(overview.positions[0].quantity, 8)
  assert.deepEqual(overview.positions[0].averageCost, 95)

  const events = (await app.inject({ method: 'GET', url: '/api/portfolio/events' })).json().events
  assert.deepEqual(
    events.map((event: { kind: string; symbol: string | null; quantity: number | null; price: number | null; amount: number | null; realizedProfitLoss: number | null }) => ({
      kind: event.kind, symbol: event.symbol, quantity: event.quantity,
      price: event.price, amount: event.amount, realizedProfitLoss: event.realizedProfitLoss,
    })),
    [
      { kind: 'reconcile', symbol: 'NVDA', quantity: 8, price: 95, amount: null, realizedProfitLoss: null },
      { kind: 'sell', symbol: 'NVDA', quantity: 4, price: 125, amount: 500, realizedProfitLoss: 100 },
      { kind: 'buy', symbol: 'NVDA', quantity: 10, price: 100, amount: -1000, realizedProfitLoss: null },
      { kind: 'cash_adjust', symbol: null, quantity: null, price: null, amount: 2000, realizedProfitLoss: null },
    ],
  )

  const removed = await app.inject({ method: 'DELETE', url: '/api/positions/NVDA' })
  assert.equal(removed.statusCode, 204)
  const afterRemove = (await app.inject({ method: 'GET', url: '/api/portfolio/events?limit=1' })).json().events
  assert.equal(afterRemove[0].kind, 'reconcile')
  assert.equal(afterRemove[0].quantity, 0)
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/positions' })).json(), { positions: [] })
  await app.close()
})
