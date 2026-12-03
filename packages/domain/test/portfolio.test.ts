import assert from 'node:assert/strict'
import test from 'node:test'
import { calculateBuy, calculateSell, calculatePortfolioOverview, calculatePortfolioContext, calculatePortfolioRecovery } from '../src/portfolio.js'

test('买卖规则独立计算成本、现金与已实现盈亏，拒绝不足的现金和持仓', () => {
  const position = { symbol: 'TEST', quantity: 10, averageCost: 20 }
  assert.equal(calculateBuy(position, 9, 'TEST', 1, 10), null)
  const buy = calculateBuy(position, 100, 'TEST', 10, 10)!
  assert.deepEqual(buy, { position: { symbol: 'TEST', quantity: 20, averageCost: 15 }, cash: 0, spent: 100 })
  const sell = calculateSell(buy.position, buy.cash, 5, 25)!
  assert.deepEqual(sell, {
    position: { symbol: 'TEST', quantity: 15, averageCost: 15 }, cash: 125,
    proceeds: 125, realizedProfitLoss: 50,
  })
  assert.equal(calculateSell(sell.position, sell.cash, 16, 25), null)
  assert.equal(calculateSell(sell.position, sell.cash, 15, 25)!.position, null)
  assert.deepEqual(position, { symbol: 'TEST', quantity: 10, averageCost: 20 })
})

test('行情不齐时保留缺口，当前标的语境不泄露其他持仓明细', () => {
  const positions = [
    { symbol: 'AAA', quantity: 10, averageCost: 20 },
    { symbol: 'BBB', quantity: 5, averageCost: 10 },
  ]
  const partial = calculatePortfolioOverview(positions, 50, { AAA: 30 })
  assert.equal(partial.totalEquity, null)
  assert.equal(partial.unpricedPositionCount, 1)
  assert.equal(partial.positions[0]!.portfolioWeight, null)
  const complete = calculatePortfolioOverview(positions, 50, { AAA: 30, BBB: 20 })
  assert.equal(complete.totalEquity, 450)
  assert.equal(complete.totalUnrealizedProfitLoss, 150)
  const context = calculatePortfolioContext(positions, 'AAA', { AAA: 30 })
  assert.equal(context.position!.symbol, 'AAA')
  assert.equal(context.portfolio.totalMarketValue, null)
  assert.equal(JSON.stringify(context).includes('BBB'), false)
})

test('本金线只在完整账户总值低于本金时计算回本差额和所需涨幅', () => {
  const overview = calculatePortfolioOverview(
    [{ symbol: 'AAA', quantity: 2, averageCost: 80 }], 50, { AAA: 100 }, {}, 300,
  )
  assert.equal(overview.principal, 300)
  assert.deepEqual(overview.recovery, { shortfall: 50, requiredReturn: 0.2 })
  const hiddenCases: Array<[number | null, number | null]> = [
    [null, 300], [300, 300], [350, 300], [250, null], [250, 0], [250, -1], [250, Infinity],
  ]
  for (const [totalEquity, principal] of hiddenCases) {
    assert.equal(calculatePortfolioRecovery(totalEquity, principal), null)
  }
  assert.deepEqual(calculatePortfolioRecovery(0, 300), { shortfall: 300, requiredReturn: null })
  assert.deepEqual(calculatePortfolioRecovery(-50, 300), { shortfall: 350, requiredReturn: null })
  const unpriced = calculatePortfolioOverview(overview.positions, 50, {}, {}, 300)
  assert.equal(unpriced.principal, 300)
  assert.equal(unpriced.recovery, null)
})

test('当天行情使用昨收而非持仓成本，缺失或无效昨收不计算涨跌', () => {
  const position = { symbol: 'AAA', quantity: 10, averageCost: 50 }
  for (const [price, change, dailyReturn] of [[110, 10, 0.1], [95, -5, -0.05], [100, 0, 0]]) {
    const result = calculatePortfolioOverview([position], 0, { AAA: price! }, { AAA: 100 }).positions[0]!
    assert.equal(result.dailyChange, change)
    assert.equal(result.dailyReturn, dailyReturn)
    assert.equal(result.unrealizedProfitLoss, (price! - 50) * 10)
  }
  for (const previousClose of [null, 0, -1, NaN, Infinity]) {
    const result = calculatePortfolioOverview([position], 0, { AAA: 110 }, { AAA: previousClose }).positions[0]!
    assert.equal(result.dailyChange, null)
    assert.equal(result.dailyReturn, null)
    assert.equal(result.marketPrice, 110)
  }
  const unpriced = calculatePortfolioOverview([position], 0, {}, { AAA: 100 }).positions[0]!
  assert.equal(unpriced.dailyChange, null)
  assert.equal(unpriced.dailyReturn, null)
})
