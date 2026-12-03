import assert from 'node:assert/strict'
import test from 'node:test'

import {
  checkSchema,
  createAgentEventRepository,
  createAnalysisRepository,
  createPool,
  createPortfolioRepository,
  createRuntimeSettingsRepository,
  createToolProjectionRepository,
  migrate,
} from '@vibe-invest/db'

import { buildApp } from '../src/app.js'
import type { ModelEvent } from '../src/service/agent-runtime/model.js'

const databaseUrl = process.env.TEST_DATABASE_URL
const migrationUrl = process.env.TEST_MIGRATION_DATABASE_URL

function createPostgresApp(now?: () => Date) {
  const pool = createPool(databaseUrl!)
  return buildApp({
    productDatabase: {
      checkSchema: () => checkSchema(pool),
      close: () => pool.end(),
    },
    portfolioRepository: createPortfolioRepository(pool),
    analysisRepository: createAnalysisRepository(pool),
    agentEventRepository: createAgentEventRepository(pool),
    runtimeSettingsRepository: createRuntimeSettingsRepository(pool),
    toolProjectionRepository: createToolProjectionRepository(pool),
    financialDataHealth: async () => ({ service: 'financial-data', status: 'ok' }),
    fetchMarketPrices: async (symbols) => Object.fromEntries(
      symbols.map((symbol) => [symbol, symbol === 'NVDA' ? 120 : 240]),
    ),
    fetchFinancialContext: async (symbol) => ({ symbol, gaps: [], facts: [] }),
    model: { async *analyze(): AsyncGenerator<ModelEvent> { return } },
    migrationVerificationToken: 'real-pg-verification-token',
    now,
  })
}

test('真实 PostgreSQL 本金线设置和清除在重启后持久化，拒绝非法值且不改账本', {
  skip: !databaseUrl || !migrationUrl, concurrency: false,
}, async () => {
  const migrationPool = createPool(migrationUrl!)
  try {
    await migrationPool.query('ALTER TABLE portfolio_settings DROP COLUMN principal')
    await migrationPool.query('DELETE FROM product_schema_migrations WHERE version = 33')
  } finally { await migrationPool.end() }
  await migrate(migrationUrl!)
  await migrate(migrationUrl!)
  const app = createPostgresApp()
  let before: { cash: number; positions: unknown; principal: number | null }
  let events: unknown
  try {
    await app.ready()
    before = (await app.inject({ method: 'GET', url: '/api/portfolio/stored' })).json()
    assert.equal(before.principal, null)
    events = (await app.inject({ method: 'GET', url: '/api/portfolio/events' })).json()
    const saved = await app.inject({ method: 'PUT', url: '/api/portfolio/principal', payload: { principal: 1234.56 } })
    assert.equal(saved.statusCode, 200)
    assert.equal(saved.json().principal, 1234.56)
    assert.deepEqual(saved.json().recovery, { shortfall: 1234.56, requiredReturn: null })
    assert.equal(saved.json().totalEquity, 0)
    assert.equal(saved.json().cash, before.cash)
    assert.deepEqual(saved.json().positions, before.positions)
    for (const principal of [0, -10, '1000']) {
      const rejected = await app.inject({ method: 'PUT', url: '/api/portfolio/principal', payload: { principal } })
      assert.equal(rejected.statusCode, 400)
    }
  } finally { await app.close() }
  const restarted = createPostgresApp()
  try {
    const stored = (await restarted.inject({ method: 'GET', url: '/api/portfolio/stored' })).json()
    assert.equal(stored.principal, 1234.56)
    assert.equal(stored.cash, before!.cash)
    assert.deepEqual(stored.positions, before!.positions)
    assert.deepEqual((await restarted.inject({ method: 'GET', url: '/api/portfolio/events' })).json(), events)
    const cleared = await restarted.inject({ method: 'PUT', url: '/api/portfolio/principal', payload: { principal: null } })
    assert.equal(cleared.statusCode, 200)
    assert.equal(cleared.json().principal, null)
    assert.equal(cleared.json().recovery, null)
    assert.equal(cleared.json().totalEquity, 0)
  } finally { await restarted.close() }
  const clearedReadback = createPostgresApp()
  try {
    const stored = (await clearedReadback.inject({ method: 'GET', url: '/api/portfolio/stored' })).json()
    assert.equal(stored.principal, null)
    assert.equal(stored.recovery, null)
    assert.equal(stored.cash, before!.cash)
    assert.deepEqual(stored.positions, before!.positions)
    assert.deepEqual((await clearedReadback.inject({ method: 'GET', url: '/api/portfolio/events' })).json(), events)
  } finally { await clearedReadback.close() }
})

test('真实 PostgreSQL 新标的买入原子记录持仓现金账本，失败不写入且重启可读回', {
  skip: !databaseUrl, concurrency: false,
}, async () => {
  const app = createPostgresApp()
  try {
    await app.ready()
    await app.inject({ method: 'DELETE', url: '/api/positions/UXNEW' })
    await app.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 500 } })
    const before = (await app.inject({ method: 'GET', url: '/api/portfolio/events' })).json().events.length
    const bought = await app.inject({ method: 'POST', url: '/api/positions/UXNEW/buy', payload: { quantity: 2, price: 100 } })
    assert.equal(bought.statusCode, 200)
    assert.deepEqual(bought.json(), { position: { symbol: 'UXNEW', quantity: 2, averageCost: 100 }, cash: 300, spent: 200 })
    const events = (await app.inject({ method: 'GET', url: '/api/portfolio/events' })).json().events
    assert.equal(events.length, before + 1)
    assert.equal(events[0].kind, 'buy')
    assert.equal(events[0].symbol, 'UXNEW')
    assert.equal(events[0].amount, -200)
    const rejected = await app.inject({ method: 'POST', url: '/api/positions/UXNEW/buy', payload: { quantity: 4, price: 100 } })
    assert.equal(rejected.statusCode, 400)
    assert.deepEqual((await app.inject({ method: 'GET', url: '/api/portfolio/events' })).json().events, events)
    assert.equal((await app.inject({ method: 'GET', url: '/api/portfolio/stored' })).json().cash, 300)
    const increased = await app.inject({ method: 'POST', url: '/api/positions/UXNEW/buy', payload: { quantity: 2, price: 120 } })
    assert.deepEqual(increased.json(), { position: { symbol: 'UXNEW', quantity: 4, averageCost: 110 }, cash: 60, spent: 240 })
  } finally { await app.close() }
  const restarted = createPostgresApp()
  try {
    const stored = (await restarted.inject({ method: 'GET', url: '/api/portfolio/stored' })).json()
    assert.equal(stored.cash, 60)
    const position = stored.positions.find((item: { symbol: string }) => item.symbol === 'UXNEW')
    assert.equal(position.quantity, 4)
    assert.equal(position.averageCost, 110)
  } finally { await restarted.close() }
})

test('真实 PostgreSQL HTTP 持仓与研究闭环在重启后持久化', {
  skip: !databaseUrl,
  concurrency: false,
}, async () => {
  const cleanupPool = createPool(databaseUrl!)
  await cleanupPool.query('DELETE FROM analyses')
  await cleanupPool.query('DELETE FROM portfolio_equity_snapshots')
  await cleanupPool.query('DELETE FROM positions')
  await cleanupPool.query('UPDATE portfolio_settings SET cash = 0 WHERE id = 1')
  await cleanupPool.end()

  let observedAt = new Date('2026-08-11T19:00:00Z')
  const first = createPostgresApp(() => observedAt)
  await first.ready()
  await first.inject({
    method: 'PUT', url: '/api/positions/NVDA',
    payload: { quantity: 10.125, averageCost: 100.25 },
  })
  await first.inject({
    method: 'PUT', url: '/api/positions/MSFT',
    payload: { quantity: 5, averageCost: 200 },
  })
  await first.inject({ method: 'PUT', url: '/api/portfolio/cash', payload: { cash: 500.5 } })
  const reduced = await first.inject({
    method: 'POST', url: '/api/positions/NVDA/reduce',
    payload: { quantity: 0.125, price: 125.5 },
  })
  assert.deepEqual(reduced.json(), {
    position: { symbol: 'NVDA', quantity: 10, averageCost: 100.25 },
    cash: 516.1875,
    proceeds: 15.6875,
    realizedProfitLoss: 3.15625,
  })
  await first.inject({ method: 'GET', url: '/api/portfolio' })
  observedAt = new Date('2026-08-11T20:05:00Z')
  await first.inject({ method: 'GET', url: '/api/portfolio' })
  const bought = await first.inject({
    method: 'POST', url: '/api/positions/MSFT/buy',
    payload: { quantity: 2, price: 200 },
  })
  assert.deepEqual(bought.json(), {
    position: { symbol: 'MSFT', quantity: 7, averageCost: 200 },
    cash: 116.1875,
    spent: 400,
  })
  const rejected = await first.inject({
    method: 'POST', url: '/api/positions/NVDA/buy',
    payload: { quantity: 100, price: 100 },
  })
  assert.equal(rejected.statusCode, 400)
  assert.deepEqual(rejected.json(), { error: 'insufficient_cash' })
  await first.close()

  const second = createPostgresApp()
  await second.ready()
  assert.deepEqual((await second.inject({ method: 'GET', url: '/api/positions' })).json(), {
    positions: [
      { symbol: 'MSFT', quantity: 7, averageCost: 200 },
      { symbol: 'NVDA', quantity: 10, averageCost: 100.25 },
    ],
  })
  // 账本只增不改：断言本次操作产生的最新五条事件，历史事件保留在更后面
  const events = (await second.inject({ method: 'GET', url: '/api/portfolio/events?limit=5' })).json().events
  assert.deepEqual(
    events.map((event: { kind: string }) => event.kind),
    ['buy', 'sell', 'cash_adjust', 'reconcile', 'reconcile'],
  )
  const history = (await second.inject({
    method: 'GET', url: '/api/portfolio/history?limit=30',
  })).json()
  assert.equal(history.snapshots.length, 1)
  assert.equal(history.snapshots[0].marketDay, '2026-08-11')
  assert.equal(history.snapshots[0].afterClose, true)

  const context = await second.inject({
    method: 'POST', url: '/api/portfolio-context',
    payload: { symbol: 'NVDA', marketPrices: { NVDA: 120, MSFT: 240 } },
  })
  assert.equal(context.json().position.symbol, 'NVDA')
  assert.doesNotMatch(context.body, /MSFT/)
  await second.close()

  let capturedPortfolioContext: unknown
  const analysisPool = createPool(databaseUrl!)
  const analysis = buildApp({
    productDatabase: {
      checkSchema: () => checkSchema(analysisPool),
      close: () => analysisPool.end(),
    },
    portfolioRepository: createPortfolioRepository(analysisPool),
    analysisRepository: createAnalysisRepository(analysisPool),
    agentEventRepository: createAgentEventRepository(analysisPool),
    runtimeSettingsRepository: createRuntimeSettingsRepository(analysisPool),
    toolProjectionRepository: createToolProjectionRepository(analysisPool),
    financialDataHealth: async () => ({ service: 'financial-data', status: 'ok' }),
    fetchFinancialContext: async (symbol) => ({
      symbol, gaps: [], facts: [{
        id: 'fact:NVDA:quote:test', type: 'quote', value: 120,
        observedAt: '2026-08-13T00:00:00Z', fetchedAt: '2026-08-13T00:00:01Z',
        source: 'test', sourceReference: 'https://example.com/NVDA',
      }],
    }),
    fetchMarketPrices: async () => ({ NVDA: 120, MSFT: 240 }),
    model: {
      async *analyze({ fetchFinancialContext }: {
        fetchFinancialContext: () => Promise<{ portfolioContext: unknown }>
      }): AsyncGenerator<ModelEvent> {
        capturedPortfolioContext = (await fetchFinancialContext()).portfolioContext
        yield { type: 'completed', report: {
          title: '测试报告', marketState: '稳定', trend: '震荡', drivers: ['量价'],
          supportingEvidence: ['fact:NVDA:quote:test'], contraryEvidence: ['fact:NVDA:quote:test'],
          keyJudgments: [{ judgment: '震荡', evidence: ['fact:NVDA:quote:test'] }],
          scenarios: [{ name: '基准', condition: '维持', outcome: '震荡' }],
          invalidationConditions: ['跌破'], valuation: null, personalImpact: '条件影响',
          conditionalSuggestion: '条件建议', limitations: [],
        } }
      },
    },
  })
  await analysis.ready()
  const created = (await analysis.inject({
    method: 'POST', url: '/api/analyses', payload: { symbol: 'NVDA' },
  })).json() as { analysisId: string }
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const status = (await analysis.inject({
      method: 'GET', url: `/api/analyses/${created.analysisId}`,
    })).json() as { status: string }
    if (status.status === 'completed') break
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.equal((capturedPortfolioContext as { position: { symbol: string } }).position.symbol, 'NVDA')
  assert.doesNotMatch(JSON.stringify(capturedPortfolioContext), /MSFT/)
  await analysis.close()

  const readback = createPostgresApp()
  await readback.ready()
  const research = await readback.inject({ method: 'GET', url: `/api/research/${created.analysisId}` })
  assert.equal(research.statusCode, 200)
  assert.equal(research.json().report.title, '测试报告')
  assert.equal(research.json().trace, undefined)
  const trace = await readback.inject({ method: 'GET', url: `/api/research/${created.analysisId}/trace` })
  assert.equal(trace.statusCode, 200)
  assert.ok(trace.json().mainAgent.events.length > 0)
  await readback.close()
})

test('迁移验证 API 保留 PostgreSQL decimal 文本精度且默认受令牌保护', {
  skip: !databaseUrl,
  concurrency: false,
}, async () => {
  const pool = createPool(databaseUrl!)
  await pool.query('DELETE FROM positions WHERE symbol = $1', ['DECIMAL'])
  await pool.query(
    `INSERT INTO positions (symbol, quantity, average_cost, updated_at)
     VALUES ($1, $2, $3, $4)`,
    ['DECIMAL', '0.123456789012345678901', '9876543210.1234567890123456789', '2026-08-13T00:00:00Z'],
  )
  await pool.end()
  const app = createPostgresApp()
  await app.ready()
  assert.equal((await app.inject({ method: 'GET', url: '/api/migration-verification' })).statusCode, 404)
  const response = await app.inject({
    method: 'GET', url: '/api/migration-verification',
    headers: { authorization: 'Bearer real-pg-verification-token' },
  })
  const decimal = response.json().positions.find((position: { symbol: string }) => position.symbol === 'DECIMAL')
  assert.deepEqual(decimal, {
    symbol: 'DECIMAL',
    quantity: '0.123456789012345678901',
    averageCost: '9876543210.1234567890123456789',
  })
  await app.close()
})

test('真实 PostgreSQL Settings HTTP 保存 revision、冻结 execution 并恢复默认值', {
  skip: !databaseUrl,
  concurrency: false,
}, async () => {
  const cleanup = createPool(databaseUrl!)
  await cleanup.query("DELETE FROM analyses WHERE symbol = 'PGSET'")
  await cleanup.end()
  const app = createPostgresApp()
  await app.ready()
  try {
    await app.inject({ method: 'POST', url: '/api/settings/defaults' })
    const changed = await app.inject({
      method: 'PUT', url: '/api/settings',
      payload: { mainAgentToolRounds: 100, modelRequestTimeoutMinutes: 60 },
    })
    assert.equal(changed.statusCode, 200)
    const created = (await app.inject({
      method: 'POST', url: '/api/analyses', payload: { symbol: 'PGSET' },
    })).json() as { analysisId: string; executionId: string }
    await app.inject({
      method: 'PUT', url: '/api/settings', payload: { mainAgentToolRounds: 200 },
    })

    const readback = (await app.inject({ method: 'GET', url: '/api/settings' })).json()
    assert.equal(readback.current.values.mainAgentToolRounds, 200)
    const frozen = readback.activeExecutions.find((snapshot: { executionId: string }) => (
      snapshot.executionId === created.executionId
    ))
    assert.equal(frozen.values.mainAgentToolRounds, 100)
    assert.equal(frozen.values.modelRequestTimeoutMinutes, 60)

    const restored = await app.inject({ method: 'POST', url: '/api/settings/defaults' })
    assert.equal(restored.json().values.mainAgentToolRounds, 20)
    assert.equal(restored.json().values.modelRequestTimeoutMinutes, 15)
  } finally {
    await app.close()
  }
})
