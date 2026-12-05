import assert from 'node:assert/strict'
import test from 'node:test'
import { JSDOM } from 'jsdom'
import React from 'react'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { defaultRuntimeSettings } from '@vibe-invest/contracts'

import { App } from './app.js'
import type { PortfolioOverview } from './types.js'

function setupDom() {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost' })
  Object.assign(globalThis, {
    window: dom.window, document: dom.window.document,
    HTMLElement: dom.window.HTMLElement, Event: dom.window.Event,
    FormData: dom.window.FormData, HTMLCanvasElement: dom.window.HTMLCanvasElement,
  })
  Object.assign(dom.window.HTMLElement.prototype, { attachEvent() {}, detachEvent() {} })
  Object.defineProperty(dom.window.HTMLCanvasElement.prototype, 'getContext', { value: () => null, configurable: true })
  Object.defineProperty(dom.window, 'scrollTo', { value: () => undefined, configurable: true })
  Object.defineProperty(dom.window.crypto, 'randomUUID', { value: undefined, configurable: true })
  Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true })
  Object.defineProperty(globalThis, 'crypto', { value: dom.window.crypto, configurable: true })
}

test.afterEach(() => cleanup())

test('追踪研究先准备可编辑问题，发送时保留变化与选定旧报告而不创建单股分析', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  const old = { id: 'old-report', symbol: 'NVDA', status: 'completed', createdAt: '2026-08-29T00:00:00Z', facts: [], report: {
    title: '此前的趋势判断', marketState: '原先处于震荡', keyJudgments: [{ judgment: '等待均线突破', evidence: [] }], limitations: ['新闻缺失'],
  } }
  let failOldReport = true
  const writes: Array<{ url: string; message: string }> = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (init?.method === 'POST') {
      writes.push({ url, message: JSON.parse(String(init.body)).message })
      return Response.json({ id: 'new-thread', title: '变化研究', status: 'running', sessionId: 's-1' })
    }
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio' || url === '/api/portfolio/stored') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [old] })
    if (url === '/api/research/old-report') return failOldReport ? Response.json({ error: 'unavailable' }, { status: 503 }) : Response.json(old)
    if (url === '/api/tracking?limit=100') return Response.json({ watchlist: [], targets: [{ symbol: 'NVDA', sources: ['position'] }], events: [{
      id: 'change-1', symbol: 'NVDA', kind: 'price_move', capability: 'technical', severity: 'warning',
      occurredAt: '2026-09-04T20:00:00Z', createdAt: '2026-09-04T20:01:00Z',
      payload: { previous: 100, current: 110, change: 0.1, evidence: { source: 'test-source', sourceReference: 'https://example.com/fact', fetchedAt: '2026-09-04T20:01:00Z' } },
    }] })
    return Response.json({ snapshots: [], events: [], threads: [] })
  }
  const view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await user.click(view.getByRole('button', { name: '追踪' }))
  await user.click(await view.findByText('查看变化详情'))
  await user.click(view.getByRole('button', { name: '查看已有研究 NVDA' }))
  await view.findByText('研究资料读取失败，请重试；尚未发起研究。')
  assert.ok(view.getByRole('button', { name: '围绕此变化研究 NVDA' }))
  failOldReport = false
  await user.click(view.getByRole('button', { name: '围绕此变化研究 NVDA' }))
  const input = await view.findByLabelText('开始研究对话') as HTMLTextAreaElement
  assert.equal(writes.length, 0)
  assert.match(input.value, /US\$100.00.*US\$110.00/s)
  assert.match(input.value, /此前的趋势判断.*等待均线突破.*新闻缺失/s)
  await user.type(input, '\n也核对成交量。')
  await user.click(view.getByRole('button', { name: '开始对话' }))
  await waitFor(() => assert.equal(writes.length, 1))
  assert.equal(writes[0].url, '/api/conversations')
  assert.match(writes[0].message, /https:\/\/example.com\/fact/)
  assert.match(writes[0].message, /也核对成交量/)
  await user.click(view.getByRole('button', { name: '追踪' }))
  await user.click(view.getByText('查看变化详情'))
  assert.equal((view.getByRole('button', { name: '围绕此变化研究 NVDA' }) as HTMLButtonElement).disabled, true)
  assert.equal(writes.length, 1)
})

test('持仓模块独立折叠并记住选择，权益曲线保留全部点而明细只显示最近三天', async () => {
  setupDom()
  const snapshots = ['2026-09-04', '2026-09-03', '2026-09-02', '2026-09-01'].map((marketDay) => ({
    marketDay, observedAt: `${marketDay}T20:00:00Z`, totalEquity: 500, totalMarketValue: 0, cash: 500,
    dailyChange: 0, dailyReturn: 0, pricedCount: 0, holdingsCount: 0, afterClose: true,
  }))
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolioResponse([], 500))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots })
    if (url === '/api/research') return Response.json({ records: [] })
    return Response.json({ events: [], threads: [] })
  }
  let view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  const table = await view.findByRole('table', { name: '组合权益历史明细' })
  assert.equal(within(table).getAllByRole('row').length, 4)
  assert.ok(view.getByRole('img', { name: '组合权益历史，共 4 个观测点' }))
  await user.click(view.getByRole('button', { name: '展开全部权益明细' }))
  assert.equal(within(table).getAllByRole('row').length, 5)
  await user.click(view.getByRole('button', { name: '收起权益明细' }))
  assert.equal(within(table).getAllByRole('row').length, 4)
  assert.ok(view.getByRole('button', { name: '展开盈利保护' }))
  await user.click(view.getByRole('button', { name: '展开持仓校准' }))
  await user.type(view.getByLabelText('股票代码'), 'AMD')
  await user.click(view.getByRole('button', { name: '收起持仓校准' }))
  await user.click(view.getByRole('button', { name: '展开持仓校准' }))
  assert.equal((view.getByLabelText('股票代码') as HTMLInputElement).value, 'AMD')
  await user.click(view.getByRole('button', { name: '收起组合明细' }))
  view.unmount()
  view = render(<App />)
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  assert.ok(await view.findByRole('button', { name: '展开组合明细' }))
  assert.ok(view.getByRole('button', { name: '记录买入' }))
})

test('本金保存失败保留输入，重试与修改清除后在重新打开时恢复', async () => {
  setupDom()
  let portfolio: PortfolioOverview = portfolioResponse([], 1000)
  let failSave = true
  const writes: Array<{ url: string; body: unknown }> = []
  const snapshots = ['2026-09-04', '2026-09-03'].map((marketDay) => ({
    marketDay, observedAt: `${marketDay}T20:00:00Z`, totalEquity: 900, totalMarketValue: 0, cash: 900,
    dailyChange: 0, dailyReturn: 0, pricedCount: 0, holdingsCount: 0, afterClose: true,
  }))
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/portfolio/principal' && init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { principal: number | null }
      writes.push({ url, body })
      if (failSave) return Response.json({ error: 'unavailable' }, { status: 503 })
      portfolio = {
        ...portfolio, principal: body.principal,
        recovery: body.principal === 2000 ? { shortfall: 1000, requiredReturn: 1 }
          : body.principal === 3000 ? { shortfall: 2000, requiredReturn: 2 } : null,
      }
      return Response.json(portfolio)
    }
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolio)
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots })
    if (url === '/api/research') return Response.json({ records: [] })
    return Response.json({ events: [], threads: [] })
  }
  let view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  await user.click(await view.findByRole('button', { name: '设置本金' }))
  let dialog = within(view.getByRole('dialog', { name: '设置本金' }))
  const amount = dialog.getByLabelText('账户本金（USD）') as HTMLInputElement
  await user.type(amount, '2000')
  await user.click(dialog.getByRole('button', { name: '保存本金' }))
  await dialog.findByRole('alert')
  assert.equal(amount.value, '2000')
  assert.equal(view.queryByRole('group', { name: '回本进度' }), null)
  failSave = false
  await user.click(dialog.getByRole('button', { name: '保存本金' }))
  await waitFor(() => assert.equal(view.queryByRole('dialog'), null))
  assert.deepEqual(writes, Array(2).fill({ url: '/api/portfolio/principal', body: { principal: 2000 } }))
  const progress = within(view.getByRole('group', { name: '回本进度' }))
  assert.ok(progress.getByText('本金线'))
  assert.ok(progress.getByText('US$2,000.00'))
  assert.ok(progress.getByText('距回本还差'))
  assert.ok(progress.getByText('US$1,000.00'))
  assert.ok(progress.getByText('回本所需涨幅'))
  assert.ok(progress.getByText('100.0%'))
  assert.ok(await view.findByRole('img', { name: '组合权益历史，共 2 个观测点；本金线 US$2,000.00' }))

  view.unmount()
  view = render(<App />)
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  await view.findByRole('group', { name: '回本进度' })
  await user.click(view.getByRole('button', { name: '修改本金' }))
  dialog = within(view.getByRole('dialog', { name: '修改本金' }))
  assert.equal((dialog.getByLabelText('账户本金（USD）') as HTMLInputElement).value, '2000')
  await user.clear(dialog.getByLabelText('账户本金（USD）'))
  await user.type(dialog.getByLabelText('账户本金（USD）'), '3000')
  await user.click(dialog.getByRole('button', { name: '保存本金' }))
  await waitFor(() => assert.equal(view.queryByRole('dialog'), null))
  assert.ok(within(view.getByRole('group', { name: '回本进度' })).getByText('200.0%'))
  assert.ok(await view.findByRole('img', { name: /本金线 US\$3,000\.00/ }))
  await user.click(view.getByRole('button', { name: '修改本金' }))
  await user.click(within(view.getByRole('dialog')).getByRole('button', { name: '清除本金' }))
  await waitFor(() => assert.equal(view.queryByRole('dialog'), null))
  assert.equal(view.queryByRole('group', { name: '回本进度' }), null)
  assert.ok(await view.findByRole('img', { name: '组合权益历史，共 2 个观测点' }))
  assert.deepEqual(writes.slice(2), [
    { url: '/api/portfolio/principal', body: { principal: 3000 } },
    { url: '/api/portfolio/principal', body: { principal: null } },
  ])
  view.unmount()
  view = render(<App />)
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  assert.ok(await view.findByRole('button', { name: '设置本金' }))
  assert.equal(view.queryByRole('group', { name: '回本进度' }), null)
})

test('本金保存后采用完整写入投影，迟到行情与读取失败不丢失新本金且行情缺失时隐藏进度', async () => {
  setupDom()
  let portfolio: PortfolioOverview = portfolioResponse([], 1000)
  let failReads = false
  let finishOldGet!: (response: Response) => void
  const oldGet = new Promise<Response>((resolve) => { finishOldGet = resolve })
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/portfolio/principal' && init?.method === 'PUT') {
      const { principal } = JSON.parse(String(init.body)) as { principal: number }
      portfolio = principal === 2000
        ? { ...portfolioResponse([], 1000), principal, recovery: { shortfall: 1000, requiredReturn: 1 } }
        : { ...storedPortfolioResponse([{ symbol: 'NVDA', quantity: 1, averageCost: 100 }], 1000), principal }
      failReads = true
      return Response.json(portfolio)
    }
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio' && !failReads) return oldGet
    if (url === '/api/portfolio/stored' || url === '/api/portfolio' || url === '/api/portfolio?refresh=1') {
      return failReads ? Response.json({ error: 'unavailable' }, { status: 503 }) : Response.json(portfolio)
    }
    if (url === '/api/research') return Response.json({ records: [] })
    return Response.json({ snapshots: [], events: [], threads: [] })
  }
  const view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  await user.click(await view.findByRole('button', { name: '设置本金' }))
  let dialog = within(view.getByRole('dialog'))
  await user.type(dialog.getByLabelText('账户本金（USD）'), '2000')
  await user.click(dialog.getByRole('button', { name: '保存本金' }))
  await waitFor(() => assert.equal(view.queryByRole('dialog'), null))
  let progress = within(view.getByRole('group', { name: '回本进度' }))
  assert.ok(progress.getByText('US$2,000.00'))
  assert.ok(progress.getByText('US$1,000.00'))
  assert.ok(progress.getByText('100.0%'))
  await act(async () => { finishOldGet(Response.json(portfolioResponse([], 1000))) })
  assert.ok(within(view.getByRole('group', { name: '回本进度' })).getByText('US$2,000.00'))
  await user.click(view.getByRole('button', { name: '刷新行情' }))
  await view.findByText('组合行情刷新失败')
  progress = within(view.getByRole('group', { name: '回本进度' }))
  assert.ok(progress.getByText('US$2,000.00'))
  assert.ok(progress.getByText('100.0%'))

  await user.click(view.getByRole('button', { name: '修改本金' }))
  dialog = within(view.getByRole('dialog'))
  await user.clear(dialog.getByLabelText('账户本金（USD）'))
  await user.type(dialog.getByLabelText('账户本金（USD）'), '2500')
  await user.click(dialog.getByRole('button', { name: '保存本金' }))
  await waitFor(() => assert.equal(view.queryByRole('dialog'), null))
  assert.equal(view.queryByRole('group', { name: '回本进度' }), null)
  await view.findByText('1 项行情缺失，组合汇总已关闭。')
  await user.click(view.getByRole('button', { name: '修改本金' }))
  assert.equal((within(view.getByRole('dialog')).getByLabelText('账户本金（USD）') as HTMLInputElement).value, '2500')
})

test('当前总值达到本金或行情缺失时隐藏回本进度与本金参考线', async () => {
  setupDom()
  let portfolio: PortfolioOverview = { ...portfolioResponse([], 500), principal: 500 }
  const snapshots = ['2026-09-04', '2026-09-03'].map((marketDay) => ({
    marketDay, observedAt: `${marketDay}T20:00:00Z`, totalEquity: 400, totalMarketValue: 0, cash: 400,
    dailyChange: 0, dailyReturn: 0, pricedCount: 0, holdingsCount: 0, afterClose: true,
  }))
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/stored' || url === '/api/portfolio' || url === '/api/portfolio?refresh=1') return Response.json(portfolio)
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots })
    if (url === '/api/research') return Response.json({ records: [] })
    return Response.json({ events: [], threads: [] })
  }
  const view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  await view.findByRole('img', { name: '组合权益历史，共 2 个观测点' })
  assert.equal(view.queryByRole('group', { name: '回本进度' }), null)
  assert.equal(view.queryByRole('img', { name: /本金线/ }), null)

  portfolio = { ...portfolioResponse([], 600), principal: 500 }
  await user.click(view.getByRole('button', { name: '刷新行情' }))
  await view.findAllByText('US$600.00')
  assert.equal(view.queryByRole('group', { name: '回本进度' }), null)
  assert.equal(view.queryByRole('img', { name: /本金线/ }), null)

  portfolio = { ...storedPortfolioResponse([{ symbol: 'NVDA', quantity: 1, averageCost: 100 }], 100), principal: 500 }
  await user.click(view.getByRole('button', { name: '刷新行情' }))
  await view.findByText('1 项行情缺失，组合汇总已关闭。')
  assert.equal(view.queryByRole('group', { name: '回本进度' }), null)
  assert.equal(view.queryByRole('img', { name: /本金线/ }), null)
})

test('记录新标的买入直接扣现金，失败保留输入且取消不记账', async () => {
  setupDom()
  let portfolio = portfolioResponse([], 500)
  const writes: Array<{ url: string; body: unknown }> = []
  let fail = true
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (init?.method === 'POST') {
      writes.push({ url, body: JSON.parse(String(init.body)) })
      if (fail) return Response.json({ error: 'insufficient_cash' }, { status: 400 })
      portfolio = portfolioResponse([{ symbol: 'AMD', quantity: 2, averageCost: 100 }], 300)
      return Response.json({ cash: 300, spent: 200 })
    }
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolio)
    if (url === '/api/research') return Response.json({ records: [] })
    return Response.json({ snapshots: [], events: [], threads: [] })
  }
  const view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  await user.click(await view.findByRole('button', { name: '记录买入' }))
  const dialog = within(view.getByRole('dialog', { name: '记录买入' }))
  await user.type(dialog.getByLabelText('买入股票代码'), 'amd')
  await user.type(dialog.getByLabelText('买入数量'), '2')
  assert.equal((dialog.getByRole('button', { name: '确认买入' }) as HTMLButtonElement).disabled, true)
  await user.type(dialog.getByLabelText('成交价'), '100')
  assert.ok(dialog.getByText('US$300.00'))
  await user.click(dialog.getByRole('button', { name: '确认买入' }))
  await dialog.findByRole('alert')
  assert.equal((dialog.getByLabelText('买入股票代码') as HTMLInputElement).value, 'amd')
  fail = false
  await user.click(dialog.getByRole('button', { name: '确认买入' }))
  await waitFor(() => assert.equal(view.queryByRole('dialog'), null))
  assert.deepEqual(writes, Array(2).fill({ url: '/api/positions/AMD/buy', body: { quantity: 2, price: 100 } }))
  assert.ok(view.getAllByText('US$300.00').length)
  await user.click(view.getByRole('button', { name: '记录买入' }))
  await user.click(view.getByRole('button', { name: '取消' }))
  assert.equal(writes.length, 2)
})

function portfolioResponse(positions: Array<{ symbol: string; quantity: number; averageCost: number }>, cash = 0) {
  const detailed = positions.map((position) => {
    const marketPrice = position.averageCost
    const costAmount = position.quantity * position.averageCost
    return { ...position, costAmount, marketPrice, marketValue: costAmount, unrealizedProfitLoss: 0, unrealizedReturn: 0, portfolioWeight: null }
  })
  const totalMarketValue = detailed.reduce((sum, position) => sum + position.marketValue, 0)
  const totalEquity = totalMarketValue + cash
  return {
    cash, totalCost: totalMarketValue, totalMarketValue, totalEquity,
    principal: null, recovery: null,
    totalUnrealizedProfitLoss: 0, totalUnrealizedReturn: 0,
    pricedPositionCount: detailed.length, unpricedPositionCount: 0,
    positions: detailed.map((position) => ({ ...position, portfolioWeight: totalEquity ? position.marketValue / totalEquity : 0 })),
  }
}

function storedPortfolioResponse(positions: Array<{ symbol: string; quantity: number; averageCost: number }>, cash = 0) {
  const detailed = positions.map((position) => ({
    ...position, costAmount: position.quantity * position.averageCost,
    marketPrice: null, marketValue: null, unrealizedProfitLoss: null,
    unrealizedReturn: null, portfolioWeight: null,
  }))
  const totalCost = detailed.reduce((sum, position) => sum + position.costAmount, 0)
  return {
    cash, totalCost,
    principal: null, recovery: null,
    totalMarketValue: detailed.length ? null : 0,
    totalEquity: detailed.length ? null : cash,
    totalUnrealizedProfitLoss: detailed.length ? null : 0,
    totalUnrealizedReturn: null,
    pricedPositionCount: 0, unpricedPositionCount: detailed.length,
    positions: detailed,
  }
}

function settingsResponse(overrides: Partial<Record<keyof typeof defaultRuntimeSettings, number>> = {}) {
  return {
    model: { configured: true },
    current: {
      id: 1, createdAt: new Date().toISOString(),
      values: { ...defaultRuntimeSettings, ...overrides },
    },
    defaults: defaultRuntimeSettings,
    activeExecutions: [],
  }
}

test('普通 HTTP 环境仍能发送研究对话消息', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  const thread = {
    id: 'thread-1', capability: 'research', parentThreadId: null, title: '迈威尔研究',
    status: 'completed', createdAt: '2026-08-25T00:00:00Z', updatedAt: '2026-08-25T00:00:00Z',
    sessionId: 'session-1', executionId: 'execution-1',
  }
  let sentBody: Record<string, unknown> | undefined
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 26 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/conversations') return Response.json({ threads: [thread] })
    if (url === '/api/conversations/thread-1') return Response.json({ thread, lifecycle: { events: [] } })
    if (url === '/api/conversations/thread-1/messages' && init?.method === 'POST') {
      sentBody = JSON.parse(String(init.body))
      return Response.json({ sessionId: 'session-1', executionId: 'execution-2' }, { status: 202 })
    }
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究对话' }))
  await user.type(await view.findByLabelText('继续研究对话'), '分析 MRVL')
  await user.click(view.getByRole('button', { name: '发送' }))
  await waitFor(() => {
    assert.equal(sentBody?.message, '分析 MRVL')
    assert.match(String(sentBody?.messageId), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

test('研究对话把主 Agent 回答渲染为 Markdown 结构', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  const thread = {
    id: 'thread-markdown', capability: 'research', parentThreadId: null, title: 'Markdown 研究',
    status: 'completed', createdAt: '2026-09-04T00:00:00Z', updatedAt: '2026-09-04T00:00:00Z',
    sessionId: 'session-markdown', executionId: 'execution-markdown',
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 28 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/conversations') return Response.json({ threads: [thread] })
    if (url === '/api/conversations/thread-markdown') return Response.json({
      thread,
      lifecycle: { events: [{
        sequence: 1, type: 'chat_completed',
        text: '## 给你的实操含义\n\n- **别去猜底**：用关键位判断。\n\n| 情景 | 假设 | 对应股价 |\n|---|---|---:|\n| 基准 | 保持增长 | **278–324** |\n| 乐观 | 增长加速 | 442–491 |\n\n<button>危险</button>\n\n![外部图](https://attacker.example/holding.png)',
      }] },
    })
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究对话' }))
  const log = await view.findByRole('log', { name: '研究对话内容' })
  assert.equal(log.querySelector('h2')?.textContent, '给你的实操含义')
  assert.equal(log.querySelector('ul li strong')?.textContent, '别去猜底')
  const table = within(log).getByRole('table')
  assert.equal(within(table).getAllByRole('columnheader').length, 3)
  assert.equal(within(table).getAllByRole('row').length, 3)
  assert.equal(table.querySelector('td strong')?.textContent, '278–324')
  assert.equal(table.parentElement?.getAttribute('tabindex'), '0')
  const assistantMarkdown = log.querySelector('.markdown-body')!
  assert.equal(assistantMarkdown.textContent?.includes('##'), false)
  assert.equal(assistantMarkdown.textContent?.includes('**'), false)
  assert.equal(log.querySelector('.markdown-body button'), null)
  assert.equal(log.querySelector('.markdown-body img'), null)
  assert.match(assistantMarkdown.textContent ?? '', /外部图/)
})

test('研究对话最终消息只替换同一轮的流式内容', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  const thread = {
    id: 'thread-turns', capability: 'research', parentThreadId: null, title: '多轮研究',
    status: 'completed', createdAt: '2026-09-04T00:00:00Z', updatedAt: '2026-09-04T00:00:00Z',
    sessionId: 'session-turns', executionId: 'execution-turns',
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 31 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/conversations') return Response.json({ threads: [thread] })
    if (url === '/api/conversations/thread-turns') return Response.json({
      thread,
      lifecycle: { events: [
        { sequence: 1, type: 'text_delta', text: '旧轮部分回答' },
        { sequence: 2, type: 'user_message', message: '新问题' },
        { sequence: 3, type: 'chat_completed', text: '新轮最终回答' },
      ] },
    })
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究对话' }))
  const log = await view.findByRole('log', { name: '研究对话内容' })
  assert.match(log.textContent ?? '', /旧轮部分回答.*新问题.*新轮最终回答/)
})

test('研究消息提交等待响应时立即回显并禁止重复点击', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  const thread = {
    id: 'thread-pending', capability: 'research', parentThreadId: null, title: '等待研究',
    status: 'completed', createdAt: '2026-08-30T00:00:00Z', updatedAt: '2026-08-30T00:00:00Z',
    sessionId: 'session-pending', executionId: 'execution-pending',
  }
  let finishSend: ((response: Response) => void) | undefined
  const pendingSend = new Promise<Response>((resolve) => { finishSend = resolve })
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 26 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/conversations') return Response.json({ threads: [thread] })
    if (url === '/api/conversations/thread-pending') return Response.json({ thread, lifecycle: { events: [] } })
    if (url === '/api/conversations/thread-pending/messages' && init?.method === 'POST') return pendingSend
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究对话' }))
  const input = await view.findByLabelText('继续研究对话') as HTMLTextAreaElement
  await user.type(input, '分析 MRVL')
  await user.click(view.getByRole('button', { name: '发送' }))

  const pendingButton = await view.findByRole('button', { name: '正在发送…' })
  assert.equal((pendingButton as HTMLButtonElement).disabled, true)
  assert.equal(input.value, '')
  assert.match(view.getByRole('log', { name: '研究对话内容' }).textContent ?? '', /你分析 MRVL/)

  finishSend!(Response.json({ sessionId: thread.sessionId, executionId: 'execution-next' }, { status: 202 }))
})

test('已有研究 Thread 时仍能新建对话', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  const thread = {
    id: 'thread-1', capability: 'research', parentThreadId: null, title: '旧研究',
    status: 'completed', createdAt: '2026-08-25T00:00:00Z', updatedAt: '2026-08-25T00:00:00Z',
    sessionId: 'session-1', executionId: 'execution-1',
  }
  let createdBody: Record<string, unknown> | undefined
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 26 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/conversations' && init?.method === 'POST') {
      createdBody = JSON.parse(String(init.body))
      return Response.json({ ...thread, id: 'thread-2', title: null, status: 'queued', sessionId: 'session-2', executionId: 'execution-2' }, { status: 202 })
    }
    if (url === '/api/conversations') return Response.json({ threads: [thread] })
    if (url === '/api/conversations/thread-1') return Response.json({ thread, lifecycle: { events: [] } })
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究对话' }))
  await view.findByLabelText('继续研究对话')
  await user.click(view.getByRole('button', { name: '新建对话' }))
  await user.type(view.getByLabelText('开始研究对话'), '比较 MRVL 最近的财报变化')
  await user.click(view.getByRole('button', { name: '开始对话' }))
  await waitFor(() => {
    assert.equal(createdBody?.message, '比较 MRVL 最近的财报变化')
    assert.match(String(createdBody?.messageId), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

test('研究对话输入框从单行开始并随内容增长到上限', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 26 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/conversations') return Response.json({ threads: [] })
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究对话' }))
  const input = await view.findByLabelText('开始研究对话') as HTMLTextAreaElement
  let scrollHeight = 28
  Object.defineProperty(input, 'scrollHeight', { get: () => scrollHeight, configurable: true })
  await user.type(input, '短问题')
  assert.equal(input.getAttribute('rows'), '1')
  assert.equal(input.style.height, '28px')
  assert.equal(input.style.overflowY, 'hidden')

  scrollHeight = 220
  fireEvent.input(input)
  assert.equal(input.style.height, '160px')
  assert.equal(input.style.overflowY, 'auto')
})

test('自由研究对话在最终回答前持续展示文本增量', async (t) => {
  setupDom()
  let stream: {
    emit: (name: string, payload: Record<string, unknown>, sequence: number) => void
  } | undefined
  class TestEventSource {
    listeners = new Map<string, Array<(event: MessageEvent) => void>>()
    onerror: (() => void) | null = null
    constructor(_url: string) { stream = this }
    addEventListener(name: string, listener: EventListenerOrEventListenerObject) {
      const callback = typeof listener === 'function'
        ? listener as (event: MessageEvent) => void
        : (event: MessageEvent) => listener.handleEvent(event)
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), callback])
    }
    emit(name: string, payload: Record<string, unknown>, sequence: number) {
      const event = new MessageEvent(name, {
        data: JSON.stringify(payload), lastEventId: `conversation-session:${sequence}`,
      })
      for (const listener of this.listeners.get(name) ?? []) listener(event)
    }
    close() {}
  }
  Object.assign(globalThis, { EventSource: TestEventSource })
  t.after(() => { Reflect.deleteProperty(globalThis, 'EventSource') })
  const thread = {
    id: 'conversation-live', capability: 'research', parentThreadId: null, title: '实时研究',
    status: 'completed', createdAt: '2026-08-30T00:00:00Z', updatedAt: '2026-08-30T00:00:00Z',
    sessionId: 'conversation-session', executionId: 'conversation-execution',
  }
  let sentMessageId = ''
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 26 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/conversations') return Response.json({ threads: [thread] })
    if (url === '/api/conversations/conversation-live') return Response.json({ thread, lifecycle: { events: [] } })
    if (url === '/api/conversations/conversation-live/messages' && init?.method === 'POST') {
      sentMessageId = String((JSON.parse(String(init.body)) as { messageId?: string }).messageId ?? '')
      return Response.json({ sessionId: 'conversation-session', executionId: 'conversation-execution-2' }, { status: 202 })
    }
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究对话' }))
  await user.type(await view.findByLabelText('继续研究对话'), '给我实时回答')
  await user.click(view.getByRole('button', { name: '发送' }))
  await waitFor(() => assert.ok(stream))
  stream!.emit('user_message', {
    type: 'user_message', message: '给我实时回答', messageId: sentMessageId,
  }, 1)
  stream!.emit('text_delta', { type: 'text_delta', text: '实时' }, 2)
  stream!.emit('text_delta', { type: 'text_delta', text: '回答' }, 3)
  await waitFor(() => assert.match(
    view.getByRole('log', { name: '研究对话内容' }).textContent ?? '',
    // 助手标签由「AI」改为品牌语气「vibe」
    /你给我实时回答.*vibe实时回答/,
  ))
  assert.equal(view.getByRole('log', { name: '研究对话内容' }).querySelectorAll('.user').length, 1)
  stream!.emit('artifact_completed', { type: 'artifact_completed', kind: 'research_report' }, 4)
  stream!.emit('chat_completed', { type: 'chat_completed', text: '最终回答' }, 5)
  await waitFor(() => {
    const assistants = [...view.getByRole('log', { name: '研究对话内容' })
      .querySelectorAll('.assistant .conv-bubble')].map((item) => item.textContent)
    assert.deepEqual(assistants, [
      '最终回答', '研究报告 Artifact 已保存，可在研究记录中继续查看。',
    ])
  })
})

test('研究对话 SSE 短断时保留原生重连并在终态恢复输入', async (t) => {
  setupDom()
  let stream: TestEventSource | undefined
  class TestEventSource {
    listeners = new Map<string, Array<(event: MessageEvent) => void>>()
    onerror: (() => void) | null = null
    closed = false
    constructor(_url: string) { stream = this }
    addEventListener(name: string, listener: EventListenerOrEventListenerObject) {
      const callback = typeof listener === 'function'
        ? listener as (event: MessageEvent) => void
        : (event: MessageEvent) => listener.handleEvent(event)
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), callback])
    }
    emit(name: string, payload: Record<string, unknown>, sequence: number) {
      if (this.closed) return
      const event = new MessageEvent(name, {
        data: JSON.stringify(payload), lastEventId: `reconnect-session:${sequence}`,
      })
      for (const listener of this.listeners.get(name) ?? []) listener(event)
    }
    fail() { this.onerror?.() }
    close() { this.closed = true }
  }
  Object.assign(globalThis, { EventSource: TestEventSource })
  t.after(() => { Reflect.deleteProperty(globalThis, 'EventSource') })
  let currentStatus = 'completed'
  let detailReads = 0
  const thread = {
    id: 'thread-reconnect', capability: 'research', parentThreadId: null, title: '断流恢复',
    status: currentStatus, createdAt: '2026-08-30T00:00:00Z', updatedAt: '2026-08-30T00:00:00Z',
    sessionId: 'reconnect-session', executionId: 'reconnect-execution',
  }
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 28 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/conversations') return Response.json({ threads: [{ ...thread, status: currentStatus }] })
    if (url === '/api/conversations/thread-reconnect') {
      detailReads += 1
      return Response.json({ thread: { ...thread, status: currentStatus }, lifecycle: { events: [] } })
    }
    if (url === '/api/conversations/thread-reconnect/messages' && init?.method === 'POST') {
      currentStatus = 'running'
      return Response.json({ sessionId: 'reconnect-session', executionId: 'reconnect-execution-2' }, { status: 202 })
    }
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究对话' }))
  await user.type(await view.findByLabelText('继续研究对话'), '断流测试')
  await user.click(view.getByRole('button', { name: '发送' }))
  await waitFor(() => assert.ok(stream))
  stream!.fail()
  await waitFor(() => assert.ok(detailReads >= 2))
  assert.equal(stream!.closed, false)
  assert.ok(view.getByRole('button', { name: '正在发送…' }))

  currentStatus = 'completed'
  stream!.emit('completed', { type: 'status', status: 'completed', terminal: true }, 10)
  await view.findByRole('button', { name: '发送' })
})

test('用户保存持仓后能在持仓列表看到它', async () => {
  setupDom()
  let positions: unknown[] = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 26 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: false } })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse(positions as Array<{ symbol: string; quantity: number; averageCost: number }>))
    if (url === '/api/positions/NVDA' && init?.method === 'PUT') {
      positions = [{ symbol: 'NVDA', quantity: 12, averageCost: 105 }]
      return Response.json(positions[0])
    }
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))
  await user.click(await view.findByRole('button', { name: '展开持仓校准' }))
  await user.type(await view.findByLabelText('股票代码'), 'NVDA')
  await user.type(view.getByLabelText('数量'), '12')
  await user.type(view.getByLabelText('平均成本'), '105')
  await user.click(view.getByRole('button', { name: '校准持仓' }))
  await view.findAllByText('NVDA')
  await view.findAllByText('US$1,260.00')
})

test('完整行情仍在刷新时持仓页先显示已保存的持仓', async () => {
  setupDom()
  let finishRefresh!: (response: Response) => void
  const refreshedPortfolio = new Promise<Response>((resolve) => { finishRefresh = resolve })
  let finishHistory!: (response: Response) => void
  const portfolioHistory = new Promise<Response>((resolve) => { finishHistory = resolve })
  let finishStored!: (response: Response) => void
  const storedPortfolioRequest = new Promise<Response>((resolve) => { finishStored = resolve })
  const storedPositions = ['NVDA', 'AMD', 'MSFT', 'AAPL', 'MU', 'AVGO', 'QCOM'].map((symbol) => ({
    symbol, quantity: 10, averageCost: 100,
  }))
  const storedPortfolio = storedPortfolioResponse(storedPositions, 500)
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 26 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/history?limit=30') return portfolioHistory
    if (url === '/api/portfolio/stored') return storedPortfolioRequest
    if (url === '/api/portfolio') return refreshedPortfolio
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))

  let storedFinished = false
  let refreshFinished = false
  let historyFinished = false
  try {
    await view.findByRole('status', { name: '正在读取已保存的持仓…' })
    assert.equal(view.queryByText('尚未录入持仓。'), null)
    assert.equal(view.queryByText('US$0.00'), null)
    finishStored(Response.json(storedPortfolio))
    storedFinished = true
    await view.findAllByText('NVDA', {}, { timeout: 300 })
    await view.findAllByText('10')
    await view.findAllByText('US$100.00')
    await view.findByText('当前持仓 · 7')
    await view.findByText('正在刷新 7 项行情…')
    finishRefresh(Response.json(portfolioResponse(storedPositions, 500)))
    refreshFinished = true
    await view.findByText('US$7,500.00')
    await waitFor(() => assert.equal(view.queryByText('正在刷新 7 项行情…'), null))
    finishHistory(Response.json({ currency: 'USD', snapshots: [{
      marketDay: '2026-08-24', totalEquity: 7500, totalMarketValue: 7000, cash: 500,
      holdingsCount: 7, pricedCount: 7, observedAt: '2026-08-24T20:05:00Z',
      afterClose: true, dailyChange: null, dailyReturn: null,
    }] }))
    historyFinished = true
    await view.findByText('2026-08-24')
  } finally {
    if (!storedFinished) finishStored(Response.json(storedPortfolio))
    if (!refreshFinished) {
      finishRefresh(Response.json(portfolioResponse(storedPositions, 500)))
    }
    if (!historyFinished) finishHistory(Response.json({ currency: 'USD', snapshots: [] }))
  }
})

test('已保存持仓迟到时先展示返回的行情，迟到结果不覆盖行情', async () => {
  setupDom()
  const positions = [{ symbol: 'NVDA', quantity: 10, averageCost: 100 }]
  let finishStored!: (response: Response) => void
  const storedRequest = new Promise<Response>((resolve) => { finishStored = resolve })
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/stored') return storedRequest
    if (url === '/api/portfolio') return Response.json(portfolioResponse(positions, 500))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    return Response.json({ events: [], threads: [] })
  }
  const view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  try {
    await view.findByText('US$1,500.00')
    assert.equal((view.getByRole('button', { name: '刷新行情' }) as HTMLButtonElement).disabled, false)
    await act(async () => { finishStored(Response.json(storedPortfolioResponse(positions, 500))) })
    assert.ok(view.getByText('US$1,500.00'))
    assert.equal(view.queryByText('1 项行情缺失，组合汇总已关闭。'), null)
  } finally {
    finishStored(Response.json(storedPortfolioResponse(positions, 500)))
  }
})

test('权益历史等待行情快照后与账本和盈利保护并发读取，慢请求和失败不阻塞其他信息', async () => {
  setupDom()
  const positions = [{ symbol: 'NVDA', quantity: 10, averageCost: 100 }]
  let finishRefresh!: (response: Response) => void
  const refreshedRequest = new Promise<Response>((resolve) => { finishRefresh = resolve })
  let failHistory!: (reason: Error) => void
  const historyRequest = new Promise<Response>((_resolve, reject) => { failHistory = reject })
  let finishEvents!: (response: Response) => void
  const eventsRequest = new Promise<Response>((resolve) => { finishEvents = resolve })
  const requested: string[] = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    requested.push(url)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/stored') return Response.json(storedPortfolioResponse(positions, 500))
    if (url === '/api/portfolio') return refreshedRequest
    if (url === '/api/portfolio/history?limit=30') return historyRequest
    if (url === '/api/portfolio/events?limit=50') return eventsRequest
    if (url === '/api/profit-protection') return Response.json({
      summary: { planned: 1, triggered: 0, reviewRequired: 0, dataGap: 0 }, positions: [], triggers: [],
    })
    return Response.json({ events: [], threads: [] })
  }
  const view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  await view.findAllByText('NVDA')
  assert.equal(requested.includes('/api/portfolio/history?limit=30'), false)
  finishRefresh(Response.json(portfolioResponse(positions, 500)))
  try {
    await view.findByText('1/1 已制定')
    assert.ok(requested.includes('/api/portfolio/history?limit=30'))
    assert.ok(requested.includes('/api/portfolio/events?limit=50'))
    finishEvents(Response.json({ events: [{
      id: 'event-1', kind: 'cash_adjustment', symbol: null, quantity: null, price: null,
      amount: 500, realizedProfitLoss: null, note: '', createdAt: '2026-08-24T20:00:00Z',
    }] }))
    await view.findByText('最近 1 条 · 持仓与现金变化')
    failHistory(new Error('history_unavailable'))
    await view.findByText('组合权益历史读取失败')
    assert.ok(view.getByText('1/1 已制定'))
    assert.ok(view.getByText('最近 1 条 · 持仓与现金变化'))
  } finally {
    finishEvents(Response.json({ events: [] }))
    failHistory(new Error('history_unavailable'))
  }
})

test('较早的慢行情不能覆盖写入后的新持仓', async () => {
  setupDom()
  const before = [{ symbol: 'NVDA', quantity: 10, averageCost: 100 }]
  const after = [...before, { symbol: 'AMD', quantity: 5, averageCost: 80 }]
  let storedCalls = 0
  let liveCalls = 0
  let finishOldLive!: (response: Response) => void
  const oldLive = new Promise<Response>((resolve) => { finishOldLive = resolve })
  let finishNewLive!: (response: Response) => void
  const newLive = new Promise<Response>((resolve) => { finishNewLive = resolve })
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 26 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/stored') {
      storedCalls += 1
      return Response.json(storedPortfolioResponse(storedCalls === 1 ? before : after, 500))
    }
    if (url === '/api/portfolio') {
      liveCalls += 1
      return liveCalls === 1 ? oldLive : newLive
    }
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/positions/AMD' && init?.method === 'PUT') return Response.json(after[1])
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))
  await view.findAllByText('NVDA')
  await user.click(await view.findByRole('button', { name: '展开持仓校准' }))
  await user.type(view.getByLabelText('股票代码'), 'AMD')
  await user.type(view.getByLabelText('数量'), '5')
  await user.type(view.getByLabelText('平均成本'), '80')
  fireEvent.click(view.getByRole('button', { name: '校准持仓' }))
  await view.findAllByText('AMD')
  await view.findByText('正在刷新 2 项行情…')

  let markOldJsonRead!: () => void
  const oldJsonRead = new Promise<void>((resolve) => { markOldJsonRead = resolve })
  let allowOldJsonReturn!: () => void
  const oldJsonReturn = new Promise<void>((resolve) => { allowOldJsonReturn = resolve })
  finishOldLive({
    ok: true,
    json: async () => {
      markOldJsonRead()
      await oldJsonReturn
      return portfolioResponse(before, 500)
    },
  } as Response)
  await oldJsonRead
  allowOldJsonReturn()
  await new Promise((resolve) => setTimeout(resolve, 0))

  assert.match(view.getByText(/当前持仓 ·/).textContent ?? '', /2/)
  assert.ok(view.getAllByText('AMD').length > 0)
  await view.findByText('正在刷新 2 项行情…')

  let markNewJsonRead!: () => void
  const newJsonRead = new Promise<void>((resolve) => { markNewJsonRead = resolve })
  finishNewLive({
    ok: true,
    json: async () => {
      markNewJsonRead()
      return portfolioResponse(after, 500)
    },
  } as Response)
  await newJsonRead
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(view.queryByText('正在刷新 2 项行情…'), null)
})

test('实时行情失败时保留已保存的持仓', async () => {
  setupDom()
  const stored = storedPortfolioResponse([{ symbol: 'NVDA', quantity: 10, averageCost: 100 }], 500)
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 26 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/stored') return Response.json(stored)
    if (url === '/api/portfolio') return Response.json({ error: 'unavailable' }, { status: 503 })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))

  await view.findAllByText('NVDA')
  await view.findByText('组合行情刷新失败')
  assert.match(view.getByText(/当前持仓 ·/).textContent ?? '', /1/)
})

test('持仓和行情都失败时结束加载态', async () => {
  setupDom()
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 26 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') {
      return Response.json({ error: 'unavailable' }, { status: 503 })
    }
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))

  await view.findByRole('alert', { name: '持仓读取失败，请稍后重试。' })
  assert.equal(view.queryByRole('status', { name: '正在读取已保存的持仓…' }), null)
})

test('持仓页展示现金、盈亏和仓位，并能减仓后把卖出所得计入现金', async () => {
  setupDom()
  let portfolio = {
    cash: 500, totalCost: 1000, totalMarketValue: 1250, totalEquity: 1750,
    principal: null, recovery: null,
    totalUnrealizedProfitLoss: 250, totalUnrealizedReturn: .25,
    pricedPositionCount: 1, unpricedPositionCount: 0,
    positions: [{
      symbol: 'NVDA', quantity: 10, averageCost: 100, costAmount: 1000,
      marketPrice: 125, marketValue: 1250, unrealizedProfitLoss: 250,
      unrealizedReturn: .25, portfolioWeight: 1250 / 1750,
    }],
  }
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: false } })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolio)
    if (url === '/api/positions/NVDA/reduce' && init?.method === 'POST') {
      portfolio = {
        ...portfolio, cash: 1000, totalCost: 600, totalMarketValue: 750, totalEquity: 1750,
        totalUnrealizedProfitLoss: 150,
        positions: [{ ...portfolio.positions[0], quantity: 6, costAmount: 600, marketValue: 750, unrealizedProfitLoss: 150, portfolioWeight: 750 / 1750 }],
      }
      return Response.json({ cash: 1000, proceeds: 500, realizedProfitLoss: 100 })
    }
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))
  await view.findByText('US$1,750.00')
  await view.findAllByText('+US$250.00')
  assert.ok(view.getByRole('img', { name: /NVDA US\$1,250\.00，现金 US\$500\.00/ }))
  await user.click(view.getByRole('button', { name: '减仓' }))
  await user.type(view.getByLabelText('卖出数量'), '4')
  await view.findByText('US$1,000.00')
  await view.findByText('+US$100.00')
  await user.click(view.getByRole('button', { name: '确认减仓' }))
  await waitFor(() => assert.equal(view.getByLabelText('目标现金').getAttribute('value'), '1000'))
  await view.findAllByText('US$750.00')
})

test('持仓页可以建立盈利保护计划并展示 R 阶梯状态', async () => {
  setupDom()
  const portfolio = {
    ...portfolioResponse([{ symbol: 'CRDO', quantity: 5, averageCost: 180 }]),
    totalMarketValue: 1080, totalEquity: 1080, totalUnrealizedProfitLoss: 180,
    totalUnrealizedReturn: 0.2,
    positions: [{
      symbol: 'CRDO', quantity: 5, averageCost: 180, costAmount: 900,
      marketPrice: 216, marketValue: 1080, unrealizedProfitLoss: 180,
      unrealizedReturn: 0.2, portfolioWeight: 1,
    }],
  }
  let protection = {
    summary: { planned: 0, triggered: 0, reviewRequired: 0, dataGap: 0 },
    positions: [] as Array<Record<string, unknown>>,
    triggers: [] as Array<Record<string, unknown>>,
  }
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: false } })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolio)
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/profit-protection' && !init?.method) return Response.json(protection)
    if (url === '/api/positions/CRDO/profit-protection' && init?.method === 'PUT') {
      protection = {
        summary: { planned: 1, triggered: 1, reviewRequired: 0, dataGap: 0 },
        positions: [{
          symbol: 'CRDO', status: 'triggered', planRevision: 1, currentR: 2,
          bindingRule: 'first_take_profit', nextRule: { kind: 'second_take_profit', atR: 3 },
          coreRatio: 0.6, tradingRatio: 0.4, anchorPrice: 180, invalidationPrice: 162,
          maxPortfolioWeight: 1, marketPrice: 216, portfolioWeight: 1,
          levels: { firstTakeProfit: 216, secondTakeProfit: 234, trailingStart: 252 },
          trailing: { active: true, ema20: 205, observedAt: '2026-09-04', peakPrice: 260 },
          profitJourney: {
            peakUnrealizedProfit: 400, currentUnrealizedProfit: 180,
            givebackAmount: 220, givebackRatio: 0.55,
          },
        }],
        triggers: [{
          id: 'trigger-1', symbol: 'CRDO', rule: 'first_take_profit', status: 'open',
          triggeredAt: '2026-09-04T12:00:00.000Z', acknowledgedAt: null,
        }],
      }
      return Response.json({ symbol: 'CRDO', revision: 1 })
    }
    if (url === '/api/profit-protection/triggers/trigger-1/acknowledge' && init?.method === 'POST') {
      protection.triggers[0]!.status = 'acknowledged'
      return Response.json(protection.triggers[0])
    }
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))
  await user.click(await view.findByRole('button', { name: '为 CRDO 制定保护计划' }))
  assert.equal((view.getByRole('button', { name: '保存保护计划' }) as HTMLButtonElement).disabled, true)
  assert.equal(view.getByLabelText('计划基准价').textContent, '216')
  assert.match(view.getByRole('dialog').textContent ?? '', /自动读取制定时的现价 216/)
  await user.click(view.getByRole('button', { name: '手动修改' }))
  await user.clear(view.getByLabelText('计划基准价'))
  await user.type(view.getByLabelText('计划基准价'), '180')
  await user.type(view.getByLabelText('失效价'), '162')
  await user.clear(view.getByLabelText('核心仓比例'))
  await user.type(view.getByLabelText('核心仓比例'), '60')
  await user.clear(view.getByLabelText('最大仓位'))
  await user.type(view.getByLabelText('最大仓位'), '100')
  await user.click(view.getByRole('button', { name: '保存保护计划' }))

  await user.click(view.getByRole('button', { name: '展开盈利保护' }))
  await view.findByText('当前 2.0R')
  await view.findByText('第一次兑现')
  await view.findByText('峰值浮盈')
  await view.findByText('US$220.00 · 55.0%')
  await user.click(view.getByRole('button', { name: '确认已处理' }))
  await waitFor(() => assert.equal(view.queryByRole('button', { name: '确认已处理' }), null))
  assert.match(view.getByRole('region', { name: 'CRDO 盈利阶梯' }).textContent ?? '', /162.*180.*216.*234.*252/)
})

test('保护计划基准价自动读取现价、修订沿用冻结值、无行情时回退平均成本', async () => {
  setupDom()
  const portfolio = {
    ...portfolioResponse([{ symbol: 'NVDA', quantity: 2, averageCost: 100 }]),
    totalMarketValue: 240, totalEquity: 240, totalUnrealizedProfitLoss: 0,
    totalUnrealizedReturn: 0,
    positions: [
      {
        symbol: 'NVDA', quantity: 2, averageCost: 100, costAmount: 200,
        marketPrice: 120, marketValue: 240, unrealizedProfitLoss: 40,
        unrealizedReturn: 0.2, portfolioWeight: 1,
      },
      {
        symbol: 'MSFT', quantity: 4, averageCost: 50, costAmount: 200,
        marketPrice: 55, marketValue: 220, unrealizedProfitLoss: 20,
        unrealizedReturn: 0.1, portfolioWeight: 0.5,
      },
      {
        symbol: 'AMD', quantity: 4, averageCost: 25, costAmount: 100,
        marketPrice: null, marketValue: null, unrealizedProfitLoss: null,
        unrealizedReturn: null, portfolioWeight: null,
      },
    ],
  }
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: false } })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolio)
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/profit-protection' && !init?.method) {
      return Response.json({
        summary: { planned: 1, triggered: 0, reviewRequired: 0, dataGap: 0 },
        positions: [{
          symbol: 'NVDA', status: 'normal', planRevision: 3, currentR: 0.5,
          bindingRule: null, nextRule: { kind: 'first_take_profit', atR: 2 },
          coreRatio: 0.3, tradingRatio: 0.7, anchorPrice: 110, invalidationPrice: 90,
          maxPortfolioWeight: 0.5, marketPrice: 120, portfolioWeight: 1,
          levels: { firstTakeProfit: 130, secondTakeProfit: 150, trailingStart: 170 },
        }],
        triggers: [],
      })
    }
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))

  await user.click(await view.findByRole('button', { name: '为 NVDA 制定保护计划' }))
  assert.match(view.getByRole('dialog').textContent ?? '', /修订 NVDA 计划/)
  assert.equal(view.getByLabelText('计划基准价').textContent, '110')
  assert.match(view.getByRole('dialog').textContent ?? '', /沿用本版计划冻结值 110；当前现价 120/)
  await user.click(view.getByRole('button', { name: '取消' }))

  await user.click(await view.findByRole('button', { name: '为 MSFT 制定保护计划' }))
  assert.equal(view.getByLabelText('计划基准价').textContent, '55')
  assert.match(view.getByRole('dialog').textContent ?? '', /自动读取制定时的现价 55/)
  await user.click(view.getByRole('button', { name: '手动修改' }))
  assert.equal((view.getByLabelText('计划基准价') as HTMLInputElement).value, '55')
  await user.click(view.getByRole('button', { name: '恢复自动读取' }))
  assert.equal(view.getByLabelText('计划基准价').textContent, '55')
  await user.click(view.getByRole('button', { name: '取消' }))

  await user.click(await view.findByRole('button', { name: '为 AMD 制定保护计划' }))
  assert.equal(view.getByLabelText('计划基准价').textContent, '25')
  assert.match(view.getByRole('dialog').textContent ?? '', /行情暂不可用，基准价已回退为平均成本 25/)
})

test('持仓页展示行情时间与来源，刷新按钮只重取行情而不回到 stored 投影', async () => {
  setupDom()
  const requests: string[] = []
  let cached = true
  const portfolio = {
    ...portfolioResponse([{ symbol: 'NVDA', quantity: 10, averageCost: 100 }]),
    totalMarketValue: 1200, totalEquity: 1200, totalUnrealizedProfitLoss: 200,
    totalUnrealizedReturn: 0.2,
    positions: [{
      symbol: 'NVDA', quantity: 10, averageCost: 100, costAmount: 1000,
      marketPrice: 120, marketValue: 1200, unrealizedProfitLoss: 200,
      unrealizedReturn: 0.2, portfolioWeight: 1,
    }],
    get quotes() {
      return {
        observedAt: '2026-03-05T20:00:00.000Z', sources: ['tencent'],
        fetchedAt: '2026-03-05T20:00:05.000Z', cached,
      }
    },
  }
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    requests.push(url)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: false } })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolio)
    if (url === '/api/portfolio?refresh=1') { cached = false; return Response.json(portfolio) }
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events: [] })
    if (url === '/api/profit-protection' && !init?.method) {
      return Response.json({ summary: { planned: 0, triggered: 0, reviewRequired: 0, dataGap: 0 }, positions: [], triggers: [] })
    }
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))

  const section = (await view.findByRole('heading', { name: '组合概况' })).closest('section')
  const refreshButton = view.getByRole('button', { name: '刷新行情' }) as HTMLButtonElement
  await waitFor(() => assert.equal(refreshButton.disabled, false))
  assert.match(section?.textContent ?? '', /tencent/)
  assert.match(section?.textContent ?? '', /缓存/)

  await user.click(refreshButton)
  await waitFor(() => assert.equal(requests.filter((url) => url === '/api/portfolio?refresh=1').length, 1))
  await waitFor(() => assert.equal(refreshButton.disabled, false))
  assert.doesNotMatch(section?.textContent ?? '', /缓存/)
  assert.match(section?.textContent ?? '', /tencent/)
  assert.equal(requests.filter((url) => url === '/api/portfolio/stored').length, 1)
})

test('组合明细按数值切换升降序，缺失行情始终在末尾，刷新保留排序', async () => {
  setupDom()
  let dailyReturn = -0.05
  const response = () => {
    const portfolio = portfolioResponse([
      { symbol: 'CCC', quantity: 2, averageCost: 90 },
      { symbol: 'AAA', quantity: 10, averageCost: 50 },
      { symbol: 'BBB', quantity: 5, averageCost: 150 },
    ])
    return { ...portfolio, positions: portfolio.positions.map((position) => ({
      ...position,
      marketPrice: position.symbol === 'CCC' ? null : position.symbol === 'AAA' ? 200 : 100,
      dailyReturn: position.symbol === 'CCC' ? null : position.symbol === 'AAA' ? 0.1 : dailyReturn,
      dailyChange: position.symbol === 'CCC' ? null : position.symbol === 'AAA' ? 18.18 : -5,
    })) }
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/stored' || url === '/api/portfolio' || url === '/api/portfolio?refresh=1') return Response.json(response())
    return Response.json({ snapshots: [], events: [], threads: [] })
  }
  const view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  const table = await view.findByRole('table', { name: '组合明细' })
  const symbols = () => within(table).getAllByRole('row').slice(1).map((row) => within(row).getAllByRole('cell')[0]!.textContent)
  assert.deepEqual(symbols(), ['AAA', 'BBB', 'CCC'])
  for (const [label, expected] of [
    ['数量', ['AAA', 'BBB', 'CCC']],
    ['平均成本', ['BBB', 'CCC', 'AAA']],
    ['当前价', ['AAA', 'BBB', 'CCC']],
    ['当天行情', ['AAA', 'BBB', 'CCC']],
  ] as const) {
    await user.click(within(table).getByRole('button', { name: `按${label}排序` }))
    assert.deepEqual(symbols(), expected)
    assert.equal(within(table).getByRole('columnheader', { name: label }).getAttribute('aria-sort'), 'descending')
    await user.click(within(table).getByRole('button', { name: `按${label}排序` }))
    assert.deepEqual(symbols(), label === '当前价' || label === '当天行情' ? ['BBB', 'AAA', 'CCC'] : [...expected].reverse())
  }
  assert.ok(within(table).getByText('+10.00%'))
  assert.ok(within(table).getByText('-5.00%'))
  dailyReturn = 0.2
  await user.click(view.getByRole('button', { name: '刷新行情' }))
  await within(table).findByText('+20.00%')
  assert.deepEqual(symbols(), ['AAA', 'BBB', 'CCC'])
  assert.equal(within(table).getByRole('columnheader', { name: '当天行情' }).getAttribute('aria-sort'), 'ascending')
})

test('持仓页每十秒刷新，慢请求不重叠，后台和离页暂停，失败保留行情并可恢复', async (t) => {
  setupDom()
  let visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', { get: () => visibility, configurable: true })
  const timers = new Map<number, () => void>()
  t.mock.method(window, 'setInterval', (callback: () => void, delay: number) => {
    assert.equal(delay, 10_000)
    timers.set(1, callback)
    return 1
  })
  t.mock.method(window, 'clearInterval', (id: number) => { timers.delete(id) })
  const requests: string[] = []
  let complete: (response: Response) => void = () => { throw new Error('no_pending_request') }
  let completeHistory: (response: Response) => void = () => { throw new Error('no_pending_history') }
  const portfolio = portfolioResponse([{ symbol: 'AAA', quantity: 2, averageCost: 100 }])
  globalThis.fetch = async (input) => {
    const url = String(input)
    requests.push(url)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/stored' || url === '/api/portfolio') return Response.json(portfolio)
    if (url === '/api/portfolio?refresh=1') return new Promise<Response>((resolve) => { complete = resolve })
    if (url === '/api/portfolio/history?limit=30') return new Promise<Response>((resolve) => { completeHistory = resolve })
    return Response.json({ snapshots: [], events: [], threads: [] })
  }
  const view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await user.click(view.getByRole('button', { name: '我的持仓' }))
  await waitFor(() => assert.equal((view.getByRole('button', { name: '刷新行情' }) as HTMLButtonElement).disabled, false))
  const tick = async () => { await act(async () => { timers.forEach((callback) => callback()) }) }
  const refreshCount = () => requests.filter((url) => url === '/api/portfolio?refresh=1').length
  await tick()
  assert.equal(refreshCount(), 1)
  await tick()
  assert.equal(refreshCount(), 1)
  await act(async () => { complete(Response.json({ error: 'unavailable' }, { status: 503 })) })
  assert.ok(await view.findByText('组合行情刷新失败'))
  assert.match(view.getByRole('table', { name: '组合明细' }).textContent ?? '', /AAA.*100.00/)
  await tick()
  assert.equal(refreshCount(), 2)
  await act(async () => { complete(Response.json(portfolio)) })
  await waitFor(() => assert.equal(view.queryByText('组合行情刷新失败'), null))
  assert.equal(requests.filter((url) => url === '/api/portfolio/stored').length, 1)
  assert.equal(requests.filter((url) => url === '/api/portfolio/events?limit=50').length, 1)
  await act(async () => { completeHistory(Response.json({ snapshots: [{
    marketDay: '2026-09-22', observedAt: '2026-09-22T15:00:00Z', totalEquity: 200, totalMarketValue: 200, cash: 0,
    dailyChange: null, dailyReturn: null, pricedCount: 1, holdingsCount: 1, afterClose: false,
  }] })) })
  assert.ok(await view.findByRole('table', { name: '组合权益历史明细' }))
  visibility = 'hidden'
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  await tick()
  assert.equal(refreshCount(), 2)
  visibility = 'visible'
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  assert.equal(refreshCount(), 3)
  await act(async () => { complete(Response.json(portfolio)) })
  await user.click(view.getByRole('button', { name: '总览' }))
  assert.equal(timers.size, 0)
  await tick()
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
  assert.equal(refreshCount(), 3)
})

test('持仓页可以加仓，买入花费从现金扣减并记入调仓账本', async () => {
  setupDom()
  let portfolio = {
    cash: 2000, totalCost: 1000, totalMarketValue: 1200, totalEquity: 3200,
    principal: null, recovery: null,
    totalUnrealizedProfitLoss: 200, totalUnrealizedReturn: .2,
    pricedPositionCount: 1, unpricedPositionCount: 0,
    positions: [{
      symbol: 'NVDA', quantity: 10, averageCost: 100, costAmount: 1000,
      marketPrice: 120, marketValue: 1200, unrealizedProfitLoss: 200,
      unrealizedReturn: .2, portfolioWeight: 1200 / 3200,
    }],
  }
  let events: unknown[] = [{
    id: 'event-1', kind: 'cash_adjust', symbol: null, quantity: null, price: null,
    amount: 2000, realizedProfitLoss: null, note: '入金', createdAt: '2026-08-14T01:00:00.000Z',
  }]
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: false } })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio/events?limit=50') return Response.json({ events })
    if (url === '/api/portfolio') return Response.json(portfolio)
    if (url === '/api/positions/NVDA/buy' && init?.method === 'POST') {
      portfolio = {
        ...portfolio, cash: 800, totalCost: 2200, totalMarketValue: 2400, totalEquity: 3200,
        totalUnrealizedProfitLoss: 200,
        positions: [{ ...portfolio.positions[0], quantity: 20, averageCost: 110, costAmount: 2200, marketValue: 2400, portfolioWeight: 2400 / 3200 }],
      }
      events = [{
        id: 'event-2', kind: 'buy', symbol: 'NVDA', quantity: 10, price: 120,
        amount: -1200, realizedProfitLoss: null, note: '', createdAt: '2026-08-14T02:00:00.000Z',
      }, ...events]
      return Response.json({ position: { symbol: 'NVDA', quantity: 20, averageCost: 110 }, cash: 800, spent: 1200 })
    }
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))
  await view.findByText('US$2,000.00')
  await user.click(view.getByRole('button', { name: '加仓' }))
  await user.type(view.getByLabelText('买入数量'), '10')
  await user.type(view.getByLabelText('成交价'), '120')
  await view.findAllByText('US$1,200.00')
  await view.findByText('US$800.00')
  await view.findByText('US$110.00')
  await user.click(view.getByRole('button', { name: '确认买入' }))
  await waitFor(() => assert.equal(view.getByLabelText('目标现金').getAttribute('value'), '800'))
  await user.click(view.getByRole('button', { name: '展开调仓账本' }))
  const ledger = await view.findByRole('table', { name: '调仓事件账本' })
  assert.match(ledger.textContent ?? '', /买入/)
  assert.match(ledger.textContent ?? '', /入金/)
  assert.match(ledger.textContent ?? '', /-US\$1,200\.00/)
})

test('持仓页把组合权益历史画成曲线并按最新日期展示明细', async () => {
  setupDom()
  const snapshots = [
    { marketDay: '2026-08-12', totalEquity: 4451.11, totalMarketValue: 3446.71, cash: 1004.4, holdingsCount: 7, pricedCount: 7, observedAt: '2026-08-12T15:00:00Z', afterClose: false, dailyChange: 0, dailyReturn: 0 },
    { marketDay: '2026-08-11', totalEquity: 4451.11, totalMarketValue: 3446.71, cash: 1004.4, holdingsCount: 7, pricedCount: 7, observedAt: '2026-08-11T20:05:00Z', afterClose: true, dailyChange: 99.96, dailyReturn: .023 },
  ]
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: false } })
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '我的持仓' }))
  assert.ok(await view.findByRole('img', { name: '组合权益历史，共 2 个观测点' }))
  const table = await view.findByRole('table', { name: '组合权益历史明细' })
  assert.match(table.textContent ?? '', /2026-08-12.*US\$4,451\.11.*盘中/)
  assert.match(table.textContent ?? '', /2026-08-11.*\+US\$99\.96.*\+2\.30%.*收盘/)
})

test('用户创建分析并打开研究记录后能看到报告依据', async () => {
  setupDom()
  let statusCalls = 0
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/analyses' && init?.method === 'POST') {
      return Response.json({ analysisId: 'analysis-1', sessionId: 'session-1' }, { status: 202 })
    }
    if (url === '/api/analyses/analysis-1') {
      statusCalls += 1
      return Response.json(statusCalls > 1 ? { id: 'analysis-1', symbol: 'NVDA', status: 'completed', report: { title: 'NVDA 综合分析' } } : { id: 'analysis-1', symbol: 'NVDA', status: 'running' })
    }
    if (url === '/api/research/analysis-1') return Response.json({
      id: 'analysis-1', symbol: 'NVDA', status: 'completed', report: {
        title: 'NVDA 综合分析', trend: '偏强震荡', limitations: [],
        marketState: '价格位于短期均线上方', drivers: ['量价保持强势'],
        supportingEvidence: ['fact-1'], contraryEvidence: ['fact-1'],
        keyJudgments: [{ judgment: '未来一至四周偏强', evidence: ['fact-1'] }],
        scenarios: [{ name: '延续', condition: '站稳均线', outcome: '趋势延续' }],
        invalidationConditions: ['跌破均线'], valuation: 'PE 区间支持当前价格',
      },
      facts: [
        { id: 'fact-1', type: 'quote', value: 217.5, observedAt: '2026-08-12T13:48:38Z', source: 'sina', sourceReference: 'https://example.com' },
        { id: 'valuation-1', type: 'valuation', value: { current_multiples: { pe: 70.28 }, historical_ranges: { pe: [30.74, 56.58] }, comparable_symbols: ['AMD', 'AVGO'] }, observedAt: '2026-08-12T13:48:38Z', source: 'yahoo-timeseries', sourceReference: 'https://example.com' },
      ],
      trace: [
        { type: 'tool_call', name: 'search_news_by_keyword', toolCallId: 'news-call', input: { keyword: 'NVDA 财报' }, startedAt: '2026-08-12T13:48:38.000Z' },
        { type: 'tool_result', name: 'search_news_by_keyword', toolCallId: 'news-call', result: { summary: '找到 3 条候选新闻', facts: [{ id: 'fact-1' }] }, startedAt: '2026-08-12T13:48:38.000Z', completedAt: '2026-08-12T13:48:38.125Z', completionOrder: 1 },
        { type: 'tool_call', name: 'get_technical_indicators', toolCallId: 'cancelled-call', input: {}, startedAt: null, notStarted: true },
        { type: 'tool_result', name: 'get_technical_indicators', toolCallId: 'cancelled-call', startedAt: null, notStarted: true, completedAt: '2026-08-12T13:48:38.125Z', completionOrder: 2, isError: true },
        { type: 'status', status: 'completed' },
      ],
      specialistAgents: [
        { id: 'session-news', domain: 'news', status: 'completed', researchQuestion: '近期新闻是否改变 NVDA 叙事？', reason: '财报临近，消息面权重上升' },
        { domain: 'fundamental_valuation', status: 'not_started', reason: '主 Agent 判断现有估值材料足够。' },
        { domain: 'technical', status: 'not_started', reason: '主 Agent 尚未作出技术面专项启动决定。' },
      ],
    })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  const symbol = await view.findByLabelText('分析标的')
  await user.clear(symbol)
  await user.type(symbol, 'NVDA')
  await user.click(view.getByRole('button', { name: '开始分析' }))
  await view.findByText('NVDA 综合分析')
  await view.findAllByText('US$217.50')
  await view.findAllByText(/sina/)
  await view.findByText('未来一至四周偏强')
  await view.findByText('PE 区间支持当前价格')
  await view.findByText('70.3×')
  assert.ok(view.getByRole('img', { name: '当前 PE 70.3 倍，历史区间 30.7 至 56.6 倍' }))
  await waitFor(() => assert.ok(view.getByText('偏强震荡')))
  await user.click(view.getByRole('tab', { name: '轨迹' }))
  const trace = await view.findByRole('region', { name: '研究轨迹' })
  assert.equal(trace.querySelector('[data-tool-call-id="news-call"]') !== null, true)
  assert.equal(trace.querySelector('[data-tool-call-id="cancelled-call"]') !== null, true)
  await view.findByText('耗时 125 毫秒')
  await view.findByText('未开始即取消')
  await user.click(trace.querySelector('[data-tool-call-id="news-call"] summary strong') as HTMLElement)
  await view.findAllByText('输入参数')
  await view.findByText(/NVDA 财报/)
  await view.findAllByText('返回结果（用户视图）')
  await view.findByText(/找到 3 条候选新闻 · 产生 1 条原子事实/)
  await user.click(view.getByRole('button', { name: '展开研究辅助信息' }))
  const decisions = await view.findByRole('region', { name: '专项规划决策' })
  assert.match(decisions.textContent ?? '', /消息面专项已启动/)
  assert.match(decisions.textContent ?? '', /近期新闻是否改变 NVDA 叙事？/)
  assert.match(decisions.textContent ?? '', /基本面专项未启动/)
  assert.match(decisions.textContent ?? '', /主 Agent 判断现有估值材料足够。/)
  const incidents = await view.findByRole('alert', { name: '异常与降级' })
  assert.match(incidents.textContent ?? '', /工具 get_technical_indicators 返回错误/)
  await user.click(view.getByRole('tab', { name: '研究' }))
  const exportLink = await view.findByRole('link', { name: '导出研究 JSON' })
  assert.equal(exportLink.getAttribute('href'), '/api/research/analysis-1/export')
  assert.equal(exportLink.hasAttribute('download'), true)
})

test('无有效报告的研究页仍可向原主 Agent 发送追问', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  let sent = ''
  const record: any = {
    id: 'follow-up-ui', symbol: 'NVDA', status: 'failed', report: null,
    reportCreatedAt: null, facts: [], trace: [],
    mainAgent: {
      id: 'follow-up-session', status: 'failed', waitReason: null,
      execution: { id: 'old-execution', generation: 1, status: 'failed' },
      segments: [], events: [], compactionAttempts: [], modelAttempts: [],
    }, specialistAgents: [],
  }
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/follow-up-ui') return Response.json(record)
    if (url === '/api/analyses/follow-up-ui/messages' && init?.method === 'POST') {
      const payload = JSON.parse(String(init.body))
      sent = payload.message
      assert.match(payload.messageId, /^[0-9a-f-]{36}$/)
      assert.equal(payload.updateReport, false)
      record.status = 'completed'
      record.mainAgent.status = 'completed'
      record.mainAgent.execution = { id: 'follow-up-execution', generation: 2, status: 'completed' }
      record.mainAgent.events = [{
        sequence: 1, type: 'runtime_follow_up', message: payload.message,
        createdAt: '2026-08-14T01:00:00.000Z',
      }, {
        sequence: 2, type: 'chat_completed',
        text: '## 可回放回答\n\n- **重点**：保持纪律。\n\n<button>危险</button>\n\n![外部图](https://attacker.example/research.png)',
        createdAt: '2026-08-14T01:00:01.000Z',
      }]
      return Response.json({ sessionId: 'follow-up-session', executionId: 'follow-up-execution' }, { status: 202 })
    }
    if (url === '/api/analyses/follow-up-ui') return Response.json({ status: 'completed', terminal: true })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.type(await view.findByLabelText('追问主 Agent'), '# 继续 **补充**')
  await user.click(view.getByRole('button', { name: '发送追问' }))
  await waitFor(() => assert.equal(sent, '# 继续 **补充**'))
  const conversation = await view.findByRole('region', { name: '与主 Agent 的对话' })
  assert.match(conversation.querySelector('article.user p')?.textContent ?? '', /# 继续 \*\*补充\*\*/)
  assert.equal(conversation.querySelector('article.user p h1, article.user p strong'), null)
  assert.equal(conversation.querySelector('h2')?.textContent, '可回放回答')
  assert.equal(conversation.querySelector('li strong')?.textContent, '重点')
  assert.equal(conversation.querySelector('.markdown-body button, .markdown-body img'), null)
  assert.match(conversation.querySelector('.markdown-body')?.textContent ?? '', /外部图/)
  await user.click(view.getByRole('tab', { name: '轨迹' }))
  await waitFor(() => assert.match(view.getByRole('region', { name: '研究轨迹' }).textContent ?? '', /Execution follow-up-execution · Generation 2/))
})

test('追问通过 SSE 实时展示用户消息、文本增量与最终回答', async (t) => {
  setupDom()
  let stream: {
    emit: (name: string, payload: Record<string, unknown>, sequence: number) => void
  } | undefined
  class TestEventSource {
    listeners = new Map<string, Array<(event: MessageEvent) => void>>()
    onerror: (() => void) | null = null
    constructor(_url: string) { stream = this }
    addEventListener(name: string, listener: EventListenerOrEventListenerObject) {
      const callback = typeof listener === 'function'
        ? listener as (event: MessageEvent) => void
        : (event: MessageEvent) => listener.handleEvent(event)
      this.listeners.set(name, [...(this.listeners.get(name) ?? []), callback])
    }
    emit(name: string, payload: Record<string, unknown>, sequence: number) {
      const event = new MessageEvent(name, {
        data: JSON.stringify(payload), lastEventId: `live-session:${sequence}`,
      })
      for (const listener of this.listeners.get(name) ?? []) listener(event)
    }
    close() {}
  }
  Object.assign(globalThis, { EventSource: TestEventSource })
  t.after(() => { Reflect.deleteProperty(globalThis, 'EventSource') })
  const record: any = {
    id: 'live-follow-up', symbol: 'AAPL', status: 'completed', report: null,
    reportCreatedAt: null, facts: [], trace: [],
    mainAgent: {
      id: 'live-session', status: 'completed', waitReason: null,
      execution: { id: 'live-execution-1', generation: 1, status: 'completed' },
      segments: [], events: [], compactionAttempts: [], modelAttempts: [],
    }, specialistAgents: [],
  }
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/live-follow-up') return Response.json(record)
    if (url === '/api/analyses/live-follow-up/messages' && init?.method === 'POST') {
      return Response.json({ sessionId: 'live-session', executionId: 'live-execution-2' }, { status: 202 })
    }
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 AAPL/ }))
  await user.type(await view.findByLabelText('追问主 Agent'), '实时追问')
  await user.click(view.getByRole('button', { name: '发送追问' }))
  await waitFor(() => assert.ok(stream))
  stream!.emit('runtime_follow_up', { messageId: 'live-message', message: '实时追问' }, 10)
  stream!.emit('text_delta', { text: '实时' }, 11)
  stream!.emit('text_delta', { text: '回答' }, 12)
  await waitFor(() => assert.match(
    view.getByRole('region', { name: '与主 Agent 的对话' }).textContent ?? '',
    /你实时追问.*主 Agent实时回答/,
  ))
  stream!.emit('chat_completed', { text: '最终回答' }, 13)
  await waitFor(() => {
    const text = view.getByRole('region', { name: '与主 Agent 的对话' }).textContent ?? ''
    assert.match(text, /主 Agent最终回答/)
    assert.doesNotMatch(text, /实时回答/)
  })
})

test('研究页重新分析同一标的时创建全新研究而不是更新旧报告', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  let requestedSymbol = ''
  const oldRecord: any = {
    id: 'old-research', symbol: 'NVDA', status: 'completed', report: null,
    reportCreatedAt: null, facts: [], trace: [],
    mainAgent: {
      id: 'old-session', status: 'completed', waitReason: null,
      execution: { id: 'old-execution', generation: 1, status: 'completed' },
      segments: [], events: [], compactionAttempts: [], modelAttempts: [],
    }, specialistAgents: [],
  }
  const newRecord = {
    ...oldRecord, id: 'new-research', status: 'completed',
    mainAgent: {
      ...oldRecord.mainAgent, id: 'new-session',
      execution: { id: 'new-execution', generation: 1, status: 'completed' },
    },
  }
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [
      { id: oldRecord.id, symbol: oldRecord.symbol, status: oldRecord.status },
      ...(requestedSymbol ? [{ id: newRecord.id, symbol: newRecord.symbol, status: newRecord.status }] : []),
    ] })
    if (url === '/api/research/old-research') return Response.json(oldRecord)
    if (url === '/api/research/new-research') return Response.json(newRecord)
    if (url === '/api/analyses' && init?.method === 'POST') {
      requestedSymbol = JSON.parse(String(init.body)).symbol
      return Response.json({
        analysisId: 'new-research', sessionId: 'new-session', executionId: 'new-execution',
      }, { status: 202 })
    }
    if (url === '/api/analyses/new-research') {
      return Response.json({ id: 'new-research', status: 'completed', terminal: true })
    }
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('button', { name: '重新分析 NVDA' }))
  await waitFor(() => assert.equal(requestedSymbol, 'NVDA'))
  await user.click(await view.findByRole('tab', { name: '轨迹' }))
  await waitFor(() => assert.match(
    view.getByRole('region', { name: '研究轨迹' }).textContent ?? '', /Session new-session/,
  ))
})

test('研究轨迹只在用户点击轨迹页签后按需加载', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  const requested: string[] = []
  const record: any = {
    id: 'lazy-trace', symbol: 'NVDA', status: 'completed', terminal: true,
    report: { title: '按需轨迹测试', trend: '中性' }, facts: [], messages: [],
    mainAgent: { id: 'lazy-main', status: 'completed' }, specialistAgents: [],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    requested.push(url)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status, report: record.report }] })
    if (url === '/api/research/lazy-trace') return Response.json(record)
    if (url === '/api/research/lazy-trace/trace') return Response.json({
      mainAgent: {
        id: 'lazy-main', status: 'completed', waitReason: null,
        execution: { id: 'lazy-execution', generation: 1, status: 'completed' },
        segments: [], events: [{ sequence: 1, type: 'status', status: 'completed', createdAt: '2026-09-02T00:00:00Z' }],
        compactionAttempts: [], modelAttempts: [],
      }, specialistAgents: [],
    })
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究记录' }))
  await view.findByRole('heading', { name: '按需轨迹测试' })
  assert.equal(requested.filter((url) => url.endsWith('/trace')).length, 0)
  await user.click(view.getByRole('tab', { name: '轨迹' }))
  await waitFor(() => assert.equal(
    requested.filter((url) => url === '/api/research/lazy-trace/trace').length, 1,
  ))
  await waitFor(() => assert.match(
    view.getByRole('region', { name: '研究轨迹' }).textContent ?? '', /研究轨迹/,
  ))
})

test('研究页可选择历史报告版本作为追问基准且运行中不显示重新分析', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  let followUpBody: Record<string, unknown> | undefined
  let pollCompleted = false
  const freshVersionCreatedAt = new Date(Date.now() - 1 * 86_400_000).toISOString()
  const staleVersionCreatedAt = new Date(Date.now() - 30 * 86_400_000).toISOString()
  const record: any = {
    id: 'versioned-research', symbol: 'NVDA', status: 'completed', terminal: true,
    report: { title: '当前 V2' }, reportCreatedAt: freshVersionCreatedAt, facts: [], trace: [],
    reportVersions: [
      { version: 1, createdAt: staleVersionCreatedAt, report: { title: '历史 V1' } },
      { version: 2, createdAt: freshVersionCreatedAt, report: { title: '当前 V2' } },
    ],
    mainAgent: {
      id: 'versioned-session', status: 'completed', waitReason: null,
      execution: { id: 'versioned-execution', generation: 2, status: 'completed' },
      segments: [], events: [], compactionAttempts: [], modelAttempts: [],
    }, specialistAgents: [],
  }
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/versioned-research') return Response.json(record)
    if (url === '/api/analyses/versioned-research/messages' && init?.method === 'POST') {
      followUpBody = JSON.parse(String(init.body))
      return Response.json({ sessionId: 'versioned-session', executionId: 'ask-v1' }, { status: 202 })
    }
    if (url === '/api/analyses/versioned-research') {
      pollCompleted = true
      return Response.json({ status: 'completed', terminal: true })
    }
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  assert.equal(view.queryByText('此报告可能过期：已超过当前 7 天时效阈值。'), null)
  await user.selectOptions(await view.findByLabelText('报告基准版本'), '1')
  await view.findByText('此报告可能过期：已超过当前 7 天时效阈值。')
  await view.findByText('当前报告可能过期，追问会同时提供报告时与当前持仓语境。')
  await user.type(view.getByLabelText('追问主 Agent'), '请解释历史 V1。')
  await user.click(view.getByRole('button', { name: '发送追问' }))
  await waitFor(() => assert.equal(followUpBody?.baseReportVersion, 1))
  await waitFor(() => assert.equal(pollCompleted, true))
})

test('运行中的研究不显示重新分析入口', async () => {
  setupDom()
  const running: any = {
    id: 'running-research', symbol: 'NVDA', status: 'running', terminal: false,
    report: null, facts: [], trace: [], specialistAgents: [],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/research') return Response.json({ records: [{
      id: running.id, symbol: running.symbol, status: running.status,
    }] })
    if (url === '/api/research/running-research') return Response.json(running)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  assert.equal(view.queryByRole('button', { name: '重新分析 NVDA' }), null)
})

test('新建分析页展示分析历史并能重新打开报告', async () => {
  setupDom()
  const summary = {
    id: 'history-1', symbol: 'AAPL', status: 'completed', createdAt: '2026-08-11T08:30:00Z',
    report: { title: 'AAPL 综合分析', trend: '中性偏强' },
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [summary] })
    if (url === '/api/research/history-1') return Response.json({ ...summary, facts: [], trace: [] })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  const history = await view.findByRole('region', { name: '分析历史' })
  assert.match(history.textContent ?? '', /AAPL 综合分析/)
  assert.match(history.textContent ?? '', /2026年8月11日/)
  await user.click(view.getByRole('button', { name: /打开 AAPL 综合分析/ }))
  await view.findByRole('heading', { name: '研究记录' }, { timeout: 2_000 })
  await view.findByRole('heading', { name: 'AAPL 综合分析' })
})

test('研究页展示主 Agent、execution、conversation segment、waitReason 与历史事件', async () => {
  setupDom()
  const record = {
    id: 'runtime-1', symbol: 'NVDA', status: 'planning', createdAt: '2026-08-13T03:00:00.000Z',
    report: null, facts: [], trace: [],
    mainAgent: {
      id: 'session-1', status: 'planning',
      waitReason: { kind: 'database', target: '首次研究初始化', startedAt: '2026-08-13T03:00:00.000Z' },
      execution: { id: 'execution-1', generation: 1, status: 'planning' },
      segments: [{ id: 'segment-1', ordinal: 1, createdAt: '2026-08-13T03:00:00.000Z' }],
      events: [{ sequence: 1, type: 'runtime_context', status: 'planning', createdAt: '2026-08-13T03:00:00.000Z', waitReason: { kind: 'database', target: '首次研究初始化', startedAt: '2026-08-13T03:00:00.000Z' } }],
    },
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: false } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status, createdAt: record.createdAt }] })
    if (url === '/api/research/runtime-1') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('tab', { name: '轨迹' }))
  const trace = await view.findByRole('region', { name: '研究轨迹' })
  assert.match(trace.textContent ?? '', /Session session-1 · Execution execution-1 · Generation 1/)
  assert.match(trace.textContent ?? '', /Segment 1/)
  assert.match(trace.textContent ?? '', /载入运行上下文/)
  assert.match(trace.textContent ?? '', /等待：首次研究初始化/)
  assert.match(trace.textContent ?? '', /等待 首次研究初始化（始于/)
})

test('研究页展示 Compaction token usage 耗时与链接的新 Segment', async () => {
  setupDom()
  const record = {
    id: 'compact-ui', symbol: 'NVDA', status: 'completed',
    createdAt: '2026-08-14T01:00:00.000Z', report: null, facts: [], trace: [],
    mainAgent: {
      id: 'compact-session', status: 'completed', waitReason: null,
      execution: { id: 'compact-execution', generation: 1, status: 'completed' },
      segments: [
        { id: 'segment-1', ordinal: 1, parentSegmentId: null, createdAt: '2026-08-14T01:00:00Z' },
        { id: 'segment-2', ordinal: 2, parentSegmentId: 'segment-1', createdAt: '2026-08-14T01:01:00Z' },
      ],
      events: [{
        sequence: 1, type: 'context_usage', createdAt: '2026-08-14T01:00:59Z',
        contextTokens: 18000, contextWindow: 128000, reserveTokens: 16384,
        keepRecentTokens: 20000, estimated: true,
      }, {
        sequence: 2, type: 'compaction', status: 'completed', createdAt: '2026-08-14T01:01:00Z',
        contextTokens: 120000, contextWindow: 128000, reserveTokens: 16384,
        keepRecentTokens: 20000, tokensAfter: 18000, estimated: true, durationMs: 1250,
        usage: { input: 1000, output: 100, totalTokens: 1100 },
      }],
      compactionAttempts: [{
        compactionId: 'compact-1', attempt: 1, status: 'failed', durationMs: 500,
        usage: { input: 500, output: 20, totalTokens: 520 },
      }, {
        compactionId: 'compact-1', attempt: 2, status: 'completed', durationMs: 750,
        usage: { input: 1000, output: 100, totalTokens: 1100 },
      }],
    },
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status, createdAt: record.createdAt }] })
    if (url === '/api/research/compact-ui') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('tab', { name: '轨迹' }))
  const trace = await view.findByRole('region', { name: '研究轨迹' })
  assert.match(trace.textContent ?? '', /上下文压缩已完成 · 120,000 \/ 128,000 Token · 保留 16,384 · 近期 20,000 · 1,100 Token · 压缩后 18,000 · 1\.25 秒/)
  assert.match(trace.textContent ?? '', /上下文 ≈14\.1% \/ 128,000 · 当前 18,000 Token · 阈值 111,616 Token · 距压缩 93,616 Token · Segment 2 · 已压缩 1 次/)
  assert.match(trace.textContent ?? '', /Segment 1 · Segment 2（源自 Segment 1）/)
  assert.match(trace.textContent ?? '', /Compaction 尝试 1 · 失败 · 520 Token · 0\.50 秒/)
  assert.match(trace.textContent ?? '', /Compaction 尝试 2 · 已完成 · 1,100 Token · 0\.75 秒/)
})

test('研究页按 Agent 展示四类 Token 堆叠、coverage 与累计趋势', async () => {
  setupDom()
  const attempt = (
    id: string, input: number | null, cacheRead: number | null,
    cacheWrite: number | null, output: number | null, total: number | null,
    usageStatus: 'complete' | 'partial' | 'unknown' = 'complete',
  ) => ({
    id, executionId: 'execution-usage', kind: 'turn', turnIndex: 1,
    status: 'completed', usageStatus,
    usage: { input, cacheRead, cacheWrite, output, total }, durationMs: 100,
    createdAt: '2026-08-14T01:00:00Z', completedAt: '2026-08-14T01:00:00.100Z',
  })
  const record = {
    id: 'usage-ui', symbol: 'NVDA', status: 'completed', report: null, facts: [], trace: [],
    mainAgent: {
      id: 'main-usage', status: 'completed', waitReason: null,
      execution: { id: 'main-execution', generation: 1, status: 'completed' },
      segments: [{ id: 'main-segment', ordinal: 1, createdAt: '2026-08-14T01:00:00Z' }],
      events: [{
        sequence: 1, type: 'context_usage', createdAt: '2026-08-14T01:00:01Z',
        contextTokens: 50000, contextWindow: 128000, reserveTokens: 16384,
        keepRecentTokens: 20000, estimated: false,
      }],
      modelAttempts: [
        attempt('main-1', 1000, 200, 50, 100, 1350),
        attempt('main-2', 500, 100, 25, 50, 675),
        attempt('main-3', null, null, null, null, null, 'unknown'),
      ],
      tokenUsage: {
        attempts: 3, reportedAttempts: 2, coverage: 2 / 3,
        input: 1500, cacheRead: 300, cacheWrite: 75, output: 150, total: 2025,
      },
      compactionAttempts: [],
    },
    specialistAgents: [{
      id: 'news-usage', domain: 'news', status: 'completed',
      execution: { id: 'news-execution', generation: 1, status: 'completed' },
      segments: [{ id: 'news-segment', ordinal: 1, createdAt: '2026-08-14T01:00:00Z' }],
      events: [], compactionAttempts: [],
      modelAttempts: [attempt('news-1', 400, 80, 20, 40, 540)],
      tokenUsage: {
        attempts: 1, reportedAttempts: 1, coverage: 1,
        input: 400, cacheRead: 80, cacheWrite: 20, output: 40, total: 540,
      },
    }],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/usage-ui') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('tab', { name: '轨迹' }))
  const trace = await view.findByRole('region', { name: '研究轨迹' })
  assert.match(trace.textContent ?? '', /研究合计 4 次 attempt · 已上报 3 · Coverage 75\.0% · Input 1,900 · Cache Read 380 · Cache Write 95 · Output 190 · Total 2,565/)
  await user.click(view.getByText('Token 用量明细'))
  const table = await view.findByRole('table', { name: 'Token 用量明细' })
  assert.match(table.textContent ?? '', /主 Agent.*3.*1,500.*300.*75.*150.*2,025.*66\.7%.*16\.0%/)
  assert.match(table.textContent ?? '', /消息面专项.*1.*400.*80.*20.*40.*540.*100\.0%.*16\.0%/)
})

test('研究页将 Compaction Token 独立分组且字段不完整时不计算缓存命中率', async () => {
  setupDom()
  const record = {
    id: 'compaction-token-ui', symbol: 'NVDA', status: 'completed', report: null, facts: [], trace: [],
    mainAgent: {
      id: 'main-compaction-usage', status: 'completed', waitReason: null,
      execution: { id: 'main-execution', generation: 1, status: 'completed' },
      segments: [], events: [], compactionAttempts: [],
      modelAttempts: [{
        id: 'compact-usage', executionId: 'main-execution', kind: 'compaction', turnIndex: 1,
        status: 'completed', usageStatus: 'partial',
        usage: { input: 800, cacheRead: 200, cacheWrite: null, output: 100, total: 1100 },
        durationMs: 100, createdAt: '2026-08-14T01:00:00Z',
        completedAt: '2026-08-14T01:00:00.100Z',
      }],
    }, specialistAgents: [],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/compaction-token-ui') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('tab', { name: '轨迹' }))
  await view.findByRole('region', { name: '研究轨迹' })
  await user.click(view.getByText('Token 用量明细'))
  const table = await view.findByRole('table', { name: 'Token 用量明细' })
  assert.match(table.textContent ?? '', /Compaction.*1.*800.*200.*N\/A.*100.*1,100.*100\.0%.*N\/A/)
})

test('研究页在 Compaction 进行中显示蓝色且失败后显示红色错误', async () => {
  setupDom()
  type ContextEventFixture = {
    sequence: number; type: string; status?: string; createdAt: string
    contextTokens: number; contextWindow: number; reserveTokens: number
    keepRecentTokens: number; estimated: boolean
  }
  const contextEvents: ContextEventFixture[] = [{
    sequence: 1, type: 'context_usage', createdAt: '2026-08-14T01:00:01Z',
    contextTokens: 100000, contextWindow: 128000, reserveTokens: 16384,
    keepRecentTokens: 20000, estimated: false,
  }]
  const record = {
    id: 'compaction-state-ui', symbol: 'NVDA', status: 'running', report: null, facts: [], trace: [],
    mainAgent: {
      id: 'main-compacting', status: 'running_model', waitReason: null,
      execution: { id: 'main-execution', generation: 1, status: 'running_model' },
      segments: [{ id: 'segment-1', ordinal: 1, createdAt: '2026-08-14T01:00:00Z' }],
      events: contextEvents,
      modelAttempts: [{
        id: 'compacting-attempt', executionId: 'main-execution', kind: 'compaction', turnIndex: 1,
        status: 'started', usageStatus: 'unknown',
        usage: { input: null, cacheRead: null, cacheWrite: null, output: null, total: null },
        durationMs: null, createdAt: '2026-08-14T01:00:01Z',
        completedAt: null as string | null,
      }],
      tokenUsage: { attempts: 1, reportedAttempts: 0, coverage: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 },
      compactionAttempts: [],
    }, specialistAgents: [],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/compaction-state-ui') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('tab', { name: '轨迹' }))
  const trace = await view.findByRole('region', { name: '研究轨迹' })
  assert.match(trace.textContent ?? '', /压缩进行中/)
  assert.ok(trace.querySelector('.context-usage-blue'))
  record.mainAgent.modelAttempts[0].status = 'failed'
  record.mainAgent.modelAttempts[0].completedAt = '2026-08-14T01:00:02Z'
  record.mainAgent.events.push({
    sequence: 2, type: 'compaction', status: 'failed', createdAt: '2026-08-14T01:00:02Z',
    contextTokens: 100000, contextWindow: 128000, reserveTokens: 16384,
    keepRecentTokens: 20000, estimated: false,
  })
  await user.click(view.getByRole('button', { name: '新建分析' }))
  await user.click(view.getByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('tab', { name: '轨迹' }))
  const failedTrace = await view.findByRole('region', { name: '研究轨迹' })
  assert.match(failedTrace.textContent ?? '', /上次压缩失败/)
  assert.ok(failedTrace.querySelector('.context-usage-red'))
})

test('研究页只允许手动恢复 stopped 或 interrupted 记录', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  let resumed = false
  let status = 'stopped'
  const record = () => ({
    id: 'resume-1', symbol: 'NVDA', status, report: null, facts: [], trace: [],
    mainAgent: {
      id: 'resume-session', status,
      waitReason: null,
      execution: { id: resumed ? 'resume-new' : 'resume-old', generation: resumed ? 2 : 1, status },
      segments: [{ id: 'resume-segment', ordinal: 1, createdAt: '2026-08-13T03:00:00Z' }],
      events: [],
    },
  })
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: 'resume-1', symbol: 'NVDA', status }] })
    if (url === '/api/research/resume-1') return Response.json(record())
    if (url === '/api/analyses/resume-1/resume' && init?.method === 'POST') {
      resumed = true
      status = 'completed'
      return Response.json({ sessionId: 'resume-session', executionId: 'resume-new', generation: 2 }, { status: 202 })
    }
    if (url === '/api/analyses/resume-1') return Response.json({ status, terminal: status === 'completed' })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  const resume = await view.findByRole('button', { name: '恢复研究' })
  await user.click(resume)
  await waitFor(() => assert.equal(resumed, true))
  await waitFor(() => assert.equal(view.queryByRole('button', { name: '恢复研究' }), null))
})

test('研究页固定展示未启动的消息面专项及理由', async () => {
  setupDom()
  const record = {
    id: 'news-not-started', symbol: 'NVDA', status: 'completed',
    report: null, facts: [], trace: [],
    specialistAgents: [{
      domain: 'news', status: 'not_started',
      researchQuestion: '近期是否有改变预期的公司事件？',
      reason: '当前事实已覆盖研究问题。',
    }],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: false } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/news-not-started') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('button', { name: '展开研究辅助信息' }))

  const specialist = await view.findByRole('region', { name: '消息面专项 Agent' })
  assert.match(specialist.textContent ?? '', /未启动/)
  assert.match(specialist.textContent ?? '', /近期是否有改变预期的公司事件/)
  assert.match(specialist.textContent ?? '', /当前事实已覆盖研究问题/)
})

test('研究页独立展示消息面专项的工具轨迹、证据缺口和版本报告', async () => {
  setupDom()
  const record = {
    id: 'news-completed', symbol: 'NVDA', status: 'completed', report: null, facts: [], trace: [],
    specialistAgents: [{
      id: 'news-session', domain: 'news', status: 'completed',
      researchQuestion: '近期事件是否改变预期？', reason: '需要核验消息面。',
      execution: { id: 'news-execution', generation: 1, status: 'completed' },
      events: [
        { sequence: 1, type: 'tool_call', name: 'search_news_candidates', createdAt: '2026-08-13T03:00:00Z' },
        { sequence: 2, type: 'tool_call', name: 'read_news_document', createdAt: '2026-08-13T03:00:01Z' },
      ],
      reportVersion: { version: 1, report: {
        gaps: [{ capability: 'contrary_news', reason: '未找到独立反方来源', impact: '置信度受限' }],
        keyJudgments: [{ statement: '产品事件对近期预期偏正面', direction: 'bullish', confidence: 'medium' }],
      } },
    }],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: false } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/news-completed') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('button', { name: '展开研究辅助信息' }))

  const specialist = await view.findByRole('region', { name: '消息面专项 Agent' })
  assert.match(specialist.textContent ?? '', /报告版本 1/)
  assert.match(specialist.textContent ?? '', /未找到独立反方来源.*置信度受限/)
  assert.match(specialist.textContent ?? '', /产品事件对近期预期偏正面.*中等/)
  await user.click(view.getByRole('tab', { name: '轨迹' }))
  const trace = await view.findByRole('region', { name: '研究轨迹' })
  assert.match(trace.textContent ?? '', /2 条轨迹事件 · 已完成/)
  assert.match(trace.textContent ?? '', /search_news_candidates/)
  assert.match(trace.textContent ?? '', /read_news_document/)
})

test('研究页固定展示基本面专项，并独立展示工具轨迹和不可变版本', async () => {
  setupDom()
  const record = {
    id: 'fundamental-completed', symbol: 'NVDA', status: 'completed', report: null, facts: [], trace: [],
    specialistAgents: [{
      id: 'fundamental-session', domain: 'fundamental_valuation', status: 'completed',
      researchQuestion: '最新财务质量是否改变方向？', reason: '需要核验正式财务事实。',
      execution: { id: 'fundamental-execution', generation: 1, status: 'completed' },
      events: [
        { sequence: 1, type: 'tool_call', name: 'get_financial_overview', createdAt: '2026-08-13T03:00:00Z' },
        { sequence: 2, type: 'tool_call', name: 'read_filing_document', createdAt: '2026-08-13T03:00:01Z' },
      ],
      reportVersion: { version: 1, report: {
        gaps: [{ capability: 'guidance', reason: '未发现正式指引', impact: '置信度受限' }],
        keyJudgments: [{ statement: '正式财务事实支持基本面偏强', direction: 'bullish', confidence: 'medium' }],
        targetPrice: {
          method: 'pe', range: { low: 80, high: 128 }, asOf: '2026-08-12T14:30:00Z',
        },
      } },
    }],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: false } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/fundamental-completed') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('button', { name: '展开研究辅助信息' }))

  const specialist = await view.findByRole('region', { name: '基本面专项 Agent' })
  assert.match(specialist.textContent ?? '', /报告版本 1/)
  assert.match(specialist.textContent ?? '', /未发现正式指引.*置信度受限/)
  assert.match(specialist.textContent ?? '', /正式财务事实支持基本面偏强.*中等/)
  assert.match(specialist.textContent ?? '', /估值区间.*80.*128.*pe.*2026-08-12T14:30:00Z/)
  await user.click(view.getByRole('tab', { name: '轨迹' }))
  const trace = await view.findByRole('region', { name: '研究轨迹' })
  assert.match(trace.textContent ?? '', /2 条轨迹事件 · 已完成/)
  assert.match(trace.textContent ?? '', /get_financial_overview/)
  assert.match(trace.textContent ?? '', /read_filing_document/)
})

test('研究页独立展示技术面专项的多周期报告与工具轨迹', async () => {
  setupDom()
  const record = {
    id: 'technical-completed', symbol: 'NVDA', status: 'completed', report: null, facts: [], trace: [],
    specialistAgents: [{
      id: 'technical-session', domain: 'technical', status: 'completed',
      researchQuestion: '多周期结构是否一致？', reason: '需要核验完整历史。',
      execution: { id: 'technical-execution', generation: 1, status: 'completed' },
      events: [
        { sequence: 1, type: 'tool_call', name: 'get_technical_evidence', createdAt: '2026-08-13T03:00:00Z' },
        { sequence: 2, type: 'tool_call', name: 'get_price_window', createdAt: '2026-08-13T03:00:01Z' },
      ],
      reportVersion: { version: 1, report: {
        gaps: [{ capability: '252d', reason: '长期历史不足', impact: '长期置信度受限' }],
        keyJudgments: [{ statement: '短周期偏强但中周期冲突', direction: 'neutral', confidence: 'medium' }],
      } },
    }],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: false } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/technical-completed') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('button', { name: '展开研究辅助信息' }))

  const specialist = await view.findByRole('region', { name: '技术面专项 Agent' })
  assert.match(specialist.textContent ?? '', /短周期偏强但中周期冲突.*中性.*中等/)
  assert.match(specialist.textContent ?? '', /长期历史不足.*长期置信度受限/)
  await user.click(view.getByRole('tab', { name: '轨迹' }))
  const trace = await view.findByRole('region', { name: '研究轨迹' })
  assert.match(trace.textContent ?? '', /2 条轨迹事件 · 已完成/)
  assert.match(trace.textContent ?? '', /get_technical_evidence/)
  assert.match(trace.textContent ?? '', /get_price_window/)
})

test('研究页同时展示主 Agent 等待目标和完整三专项树', async () => {
  setupDom()
  const sessions = [
    ['news', 'news-session'],
    ['fundamental_valuation', 'fundamental-session'],
    ['technical', 'technical-session'],
  ] as const
  const record = {
    id: 'parallel-tree', symbol: 'NVDA', status: 'waiting_for_specialists',
    report: null, facts: [], trace: [],
    mainAgent: {
      id: 'main-session', status: 'waiting_for_specialists',
      waitReason: {
        kind: 'specialists', target: `专项 Session：${sessions.map(([, id]) => id).join('、')}`,
        startedAt: '2026-08-14T01:00:00Z',
      },
      execution: { id: 'main-execution', generation: 1, status: 'waiting_for_specialists' },
      segments: [{ id: 'main-segment', ordinal: 1, createdAt: '2026-08-14T00:59:00Z' }],
      events: [],
    },
    specialistAgents: sessions.map(([domain, id]) => ({
      id, domain, status: 'running_model', researchQuestion: `${domain} question`,
      reason: `${domain} reason`, execution: { id: `${id}-execution`, generation: 1, status: 'running_model' },
      events: [],
    })),
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: false } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status }] })
    if (url === '/api/research/parallel-tree') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: /打开 NVDA/ }))
  await user.click(await view.findByRole('button', { name: '展开研究辅助信息' }))

  for (const name of ['消息面专项 Agent', '基本面专项 Agent', '技术面专项 Agent']) {
    assert.ok(await view.findByRole('region', { name }))
  }
  await user.click(view.getByRole('tab', { name: '轨迹' }))
  const trace = await view.findByRole('region', { name: '研究轨迹' })
  assert.match(trace.textContent ?? '', /等待：专项 Session：news-session、fundamental-session、technical-session/)
  for (const [, id] of sessions) assert.match(trace.textContent ?? '', new RegExp(id))
})

test('模型未配置时首次研究创建后立即打开主 Agent 生命周期', async () => {
  setupDom()
  let created = false
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ ...settingsResponse(), model: { configured: false } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: created ? [{ id: 'no-model', symbol: 'NVDA', status: 'queued' }] : [] })
    if (url === '/api/analyses' && init?.method === 'POST') { created = true; return Response.json({ analysisId: 'no-model', sessionId: 'session-no-model' }, { status: 202 }) }
    if (url === '/api/research/no-model') return Response.json({
      id: 'no-model', symbol: 'NVDA', status: 'queued', facts: [], trace: [],
      mainAgent: { id: 'session-no-model', status: 'planning', waitReason: { kind: 'database', target: '首次研究初始化', startedAt: '2026-08-13T03:00:00Z' }, execution: { id: 'execution-no-model', generation: 1, status: 'planning' }, segments: [{ id: 'segment', ordinal: 1, createdAt: '2026-08-13T03:00:00Z' }], events: [{ sequence: 1, type: 'runtime_context', status: 'planning', createdAt: '2026-08-13T03:00:00Z' }] },
    })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.type(await view.findByLabelText('分析标的'), 'NVDA')
  await user.click(view.getByRole('button', { name: '开始分析' }))
  await user.click(await view.findByRole('tab', { name: '轨迹' }))
  assert.match((await view.findByRole('region', { name: '研究轨迹' })).textContent ?? '', /等待：首次研究初始化/)
})

for (const terminal of ['stopped', 'budget_exhausted']) {
  test(`轮询在 ${terminal} 终态打开研究页`, async () => {
    setupDom()
    Reflect.deleteProperty(globalThis, 'EventSource')
    globalThis.fetch = async (input, init) => {
      const url = String(input)
      if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
      if (url === '/api/settings') return Response.json(settingsResponse())
      if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
      if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
      if (url === '/api/research') return Response.json({ records: [] })
      if (url === '/api/analyses' && init?.method === 'POST') return Response.json({ analysisId: `poll-${terminal}`, sessionId: `session-${terminal}` }, { status: 202 })
      if (url === `/api/analyses/poll-${terminal}`) return Response.json({ id: `poll-${terminal}`, status: terminal })
      if (url === `/api/research/poll-${terminal}`) return Response.json({ id: `poll-${terminal}`, symbol: 'NVDA', status: terminal, facts: [], trace: [] })
      throw new Error(`unexpected_fetch:${url}`)
    }
    const view = render(React.createElement(App))
    const user = userEvent.setup({ document: window.document })
    await user.click(await view.findByRole('button', { name: '新建分析' }))
    await user.type(await view.findByLabelText('分析标的'), 'NVDA')
    await user.click(view.getByRole('button', { name: '开始分析' }))
    await view.findByRole('heading', { name: '研究记录' })
  })
}

test('轮询经过 stopping 后在 stopped 终止并打开研究页', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  let polls = 0
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 10 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/analyses' && init?.method === 'POST') return Response.json({ analysisId: 'poll-stop', sessionId: 'session-stop' }, { status: 202 })
    if (url === '/api/analyses/poll-stop') {
      polls += 1
      return Response.json({ id: 'poll-stop', status: polls === 1 ? 'stopping' : 'stopped' })
    }
    if (url === '/api/research/poll-stop') return Response.json({ id: 'poll-stop', symbol: 'NVDA', status: 'stopped', facts: [], trace: [] })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.type(await view.findByLabelText('分析标的'), 'NVDA')
  await user.click(view.getByRole('button', { name: '开始分析' }))
  await view.findByRole('heading', { name: '研究记录' })
  assert.ok(polls >= 2)
})

test('轮询遇到非终态 budget_exhausted 会继续等待 finalizing 与完成', async () => {
  setupDom()
  Reflect.deleteProperty(globalThis, 'EventSource')
  let polls = 0
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 10 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/analyses' && init?.method === 'POST') return Response.json({ analysisId: 'poll-budget-close', sessionId: 'session-budget-close' }, { status: 202 })
    if (url === '/api/analyses/poll-budget-close') {
      polls += 1
      if (polls === 1) return Response.json({ status: 'budget_exhausted', terminal: false })
      if (polls === 2) return Response.json({ status: 'finalizing', terminal: false })
      return Response.json({ status: 'completed', terminal: true })
    }
    if (url === '/api/research/poll-budget-close') return Response.json({ id: 'poll-budget-close', symbol: 'NVDA', status: 'completed', facts: [], trace: [] })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.type(await view.findByLabelText('分析标的'), 'NVDA')
  await user.click(view.getByRole('button', { name: '开始分析' }))
  await view.findByRole('heading', { name: '研究记录' }, { timeout: 2_000 })
  assert.ok(polls >= 3)
})

test('报告 freshness 按报告年龄提示且不因历史事实改写报告内容', async () => {
  setupDom()
  const oldTitle = '保持原样的历史报告标题'
  const oldLimitations = ['原始限制']
  const oldRecord = {
    id: 'old-report', symbol: 'NVDA', status: 'completed',
    createdAt: new Date().toISOString(),
    reportCreatedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(),
    report: { title: oldTitle, trend: '中性', limitations: oldLimitations },
    facts: [{
      id: 'old-financial', type: 'reported_financial', value: {},
      observedAt: '2020-01-01T00:00:00.000Z', source: 'sec', sourceReference: 'https://example.com',
    }],
    trace: [],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 9 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse({ reportFreshnessDays: 7 }))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [oldRecord] })
    if (url === '/api/research/old-report') return Response.json(oldRecord)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究记录' }))
  await view.findByText('此报告可能过期：已超过当前 7 天时效阈值。')
  await view.findByText('当前报告可能过期，追问会同时提供报告时与当前持仓语境。')
  assert.equal(view.getByRole('heading', { name: oldTitle }).textContent, oldTitle)
  assert.deepEqual(oldRecord.report.limitations, oldLimitations)
})

test('刚生成报告即使引用历史财报也不显示 freshness 过期提示', async () => {
  setupDom()
  const freshRecord = {
    id: 'fresh-report', symbol: 'NVDA', status: 'completed',
    createdAt: new Date(Date.now() - 30 * 86_400_000).toISOString(),
    reportCreatedAt: new Date().toISOString(),
    report: { title: '刚生成的报告', trend: '中性', limitations: [] },
    facts: [{ id: 'historical', type: 'reported_financial', value: {}, observedAt: '2019-01-01T00:00:00.000Z', source: 'sec', sourceReference: 'https://example.com' }],
    trace: [],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 9 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse({ reportFreshnessDays: 1 }))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [freshRecord] })
    if (url === '/api/research/fresh-report') return Response.json(freshRecord)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究记录' }))
  await view.findByRole('heading', { name: '刚生成的报告' })
  assert.equal(view.queryByText(/此报告已超过当前/), null)
})

test('研究同步硬删除期间保留当前记录并禁用重复操作，204 后再从界面移除', async () => {
  setupDom()
  const record = {
    id: 'delete-record', symbol: 'NVDA', status: 'completed', terminal: true,
    createdAt: new Date().toISOString(), reportCreatedAt: new Date().toISOString(),
    report: { title: '等待同步硬删除', trend: '中性', limitations: [] }, facts: [], trace: [],
  }
  let deleted = false
  let finishDeletion!: (response: Response) => void
  const deletion = new Promise<Response>((resolve) => { finishDeletion = resolve })
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 24 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: deleted ? [] : [record] })
    if (url === '/api/research/delete-record' && init?.method === 'DELETE') {
      const response = await deletion
      deleted = response.ok
      return response
    }
    if (url === '/api/research/delete-record') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究记录' }))
  await view.findByRole('heading', { name: '等待同步硬删除' })
  const deleting = user.click(view.getByRole('button', { name: '删除记录' }))
  const pending = await view.findByRole('button', { name: '正在删除…' })
  assert.equal((pending as HTMLButtonElement).disabled, true)
  assert.ok(view.getByRole('heading', { name: '等待同步硬删除' }))

  finishDeletion(new Response(null, { status: 204 }))
  await deleting
  await waitFor(() => assert.equal(view.queryByRole('heading', { name: '等待同步硬删除' }), null))
  assert.match(view.getByText('全部记录 · 0').textContent ?? '', /0/)
})

test('备注更新不改变报告 freshness 年龄', async () => {
  setupDom()
  const reportCreatedAt = new Date(Date.now() - 10 * 86_400_000).toISOString()
  const record = {
    id: 'noted-report', symbol: 'NVDA', status: 'completed',
    createdAt: new Date(Date.now() - 20 * 86_400_000).toISOString(),
    updatedAt: new Date().toISOString(), reportCreatedAt,
    report: { title: '备注后的旧报告', trend: '中性', limitations: [] }, facts: [], trace: [],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 9 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json(settingsResponse({ reportFreshnessDays: 7 }))
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [record] })
    if (url === '/api/research/noted-report') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  await userEvent.setup({ document: window.document }).click(await view.findByRole('button', { name: '研究记录' }))
  await view.findByText('此报告可能过期：已超过当前 7 天时效阈值。')
  assert.equal(record.reportCreatedAt, reportCreatedAt)
  assert.equal(record.report.title, '备注后的旧报告')
})

test('坏报告依据被拒绝时用户看到可理解的失败原因', async () => {
  setupDom()
  let statusCalls = 0
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/analyses' && init?.method === 'POST') {
      return Response.json({ analysisId: 'failed-1', sessionId: 'failed-session-1' }, { status: 202 })
    }
    if (url === '/api/analyses/failed-1') {
      statusCalls += 1
      return Response.json(statusCalls > 1
        ? { status: 'failed', error: 'unknown_evidence:fact:not-found' }
        : { status: 'running' })
    }
    if (url === '/api/research/failed-1') return Response.json({
      id: 'failed-1', symbol: 'NVDA', status: 'failed', error: 'unknown_evidence:fact:not-found',
      facts: [], trace: [],
    })
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '新建分析' }))
  await user.click(await view.findByRole('button', { name: '开始分析' }))
  await view.findAllByText('AI 引用了一条不存在的报告依据，本次报告已被拒绝。')
})

test('研究报告把结构化事实翻译成人话且不渲染原始事件流', async () => {
  setupDom()
  const record = {
    id: 'research-1', symbol: 'NVDA', status: 'completed',
    report: {
      title: 'NVDA 研究简报', trend: '中性偏强', marketState: '价格保持在中期均线上方。',
      drivers: [], supportingEvidence: ['indicator-1'], contraryEvidence: [],
      keyJudgments: [{ judgment: '动能仍在', evidence: ['indicator-1', 'metric-1'] }], scenarios: [], invalidationConditions: [], limitations: [],
    },
    facts: [{ id: 'metric-1', type: 'derived_financial_metric', value: { metric: 'gross_margin', value: 0.333, period: 'FY2026' }, observedAt: 'FY2026', fetchedAt: '2026-09-04T00:00:00Z', source: 'deterministic-calculation', sourceReference: '' }, { id: 'indicator-1', type: 'indicators', value: { ma_5: 219.44, ma_20: 207.8, rsi_14: 54.26 }, observedAt: '2026-08-12T13:48:38Z', source: 'deterministic-calculation', sourceReference: '' }],
    trace: [...Array.from({ length: 120 }, () => ({ type: 'text_delta', delta: '{"raw":"token"}' })), { type: 'status', status: 'completed' }],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status, report: record.report }] })
    if (url === '/api/research/research-1') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究记录' }))
  await view.findByText('动能仍在')
  assert.equal(view.queryByRole('region', { name: '证据附录' }), null)
  await user.click(view.getByRole('button', { name: '查看依据 1：技术指标' }))
  const appendix = view.getByRole('region', { name: '证据附录' })
  assert.equal(within(appendix).getAllByText('MA5 US$219.44 · MA20 US$207.80 · RSI 54.26').length, 1)
  assert.ok(within(appendix).getByText('毛利率 · 33.3% · FY2026'))
  assert.doesNotMatch(appendix.textContent ?? '', /结构化事实/)
  await user.click(within(appendix).getAllByRole('button', { name: '返回判断 1' })[0])
  // 依据引用改为上标式引用标（可见文本是编号，语义在 aria-label）
  assert.equal(document.activeElement?.getAttribute('aria-label'), '查看依据 1：技术指标')
  assert.equal(document.activeElement?.textContent, '1')
  await user.click(view.getByRole('button', { name: '查看依据 1：技术指标' }))
  assert.equal(document.activeElement?.id, appendix.querySelector('li')?.id)
  await view.findAllByText('MA5 US$219.44 · MA20 US$207.80 · RSI 54.26')
  assert.equal(view.container.textContent?.includes('{"raw":"token"}'), false)
  await user.click(view.getByRole('tab', { name: '轨迹' }))
  await view.findByRole('region', { name: '研究轨迹' })
  await user.click(view.getByText('开发者信息'))
  await view.findByText(/底层共保存 121 条原始事件/)
})

test('分析轨迹可展开查看各能力的数据源状态与错误', async () => {
  setupDom()
  const record = {
    id: 'research-sources', symbol: 'AAPL', status: 'partial', report: {
      title: 'AAPL 研究简报', trend: '中性', marketState: '行情可用', drivers: [],
      supportingEvidence: [], contraryEvidence: [], keyJudgments: [], scenarios: [],
      invalidationConditions: [], limitations: ['财报缺失'],
    }, facts: [], trace: [{
      type: 'financial_context', gaps: [{ capability: 'fundamentals', reason: 'all_sources_unavailable' }],
      capabilities: [
        { capability: 'news', adoptedSource: 'multiple', acceptedCount: 20, sources: [
          { source: 'yahoo', status: 'ok', item_count: 10 },
          { source: 'google-news', status: 'ok', item_count: 100 },
        ] },
        { capability: 'fundamentals', adoptedSource: null, acceptedCount: 0, sources: [
          { source: 'sec', status: 'failed', error: 'UnicodeDecodeError', item_count: 0 },
        ] },
      ],
    }],
  }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { database: { status: 'ok' }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings') return Response.json({ model: { configured: true } })
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: record.id, symbol: record.symbol, status: record.status, report: record.report }] })
    if (url === '/api/research/research-sources') return Response.json(record)
    throw new Error(`unexpected_fetch:${url}`)
  }
  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '研究记录' }))
  await user.click(await view.findByRole('tab', { name: '轨迹' }))
  await user.click(await view.findByText('冻结金融上下文'))
  await user.click(await view.findByText('财报基本面'))
  await view.findByText('UnicodeDecodeError')
  await view.findByText('采用 multiple · 20 条')
})

test('设置页展示当前、默认、修改时间与运行 execution 冻结值并可保存和恢复', async () => {
  setupDom()
  let currentMinutes = 100
  let currentRevision = 2
  const requests: Array<{ url: string; method: string }> = []
  const settingsResponse = () => ({
    model: { configured: true },
    current: {
      id: currentRevision,
      createdAt: '2026-08-13T03:00:00.000Z',
      values: runtimeSettings({ researchActiveMinutes: currentMinutes }),
    },
    defaults: runtimeSettings(),
    activeExecutions: [{
      executionId: 'execution-1', id: 1, createdAt: '2026-08-13T02:55:00.000Z',
      values: runtimeSettings({ researchActiveMinutes: 10 }),
    }],
  })
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 9 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings' && (!init?.method || init.method === 'GET')) return Response.json(settingsResponse())
    if (url === '/api/settings' && init?.method === 'PUT') {
      requests.push({ url, method: init.method })
      currentMinutes = JSON.parse(String(init.body)).researchActiveMinutes
      currentRevision += 1
      return Response.json(settingsResponse().current)
    }
    if (url === '/api/settings/defaults' && init?.method === 'POST') {
      requests.push({ url, method: init.method })
      currentMinutes = 10
      currentRevision += 1
      return Response.json(settingsResponse().current)
    }
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [] })
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '系统设置' }))
  await view.findByText('当前 revision #2')
  await view.findByText(/上次修改：2026年8月13日/)
  await view.findByText(/运行 execution execution-1/)
  await view.findByText(/研究 10 分钟.*墙钟 45 分钟.*研究\/模型\/工具并发 2\/4\/8.*Freshness 7 天.*Compaction 保留 16,384 Token/)
  const rounds = view.getByRole('spinbutton', { name: '研究时长（分钟）' })
  assert.equal((rounds as HTMLInputElement).value, '100')
  assert.equal((rounds as HTMLInputElement).max, '240')
  assert.match(rounds.parentElement?.textContent ?? '', /默认 10/)

  await user.clear(rounds)
  await user.type(rounds, '120')
  await user.click(view.getByRole('button', { name: '保存 Runtime 设置' }))
  assert.deepEqual(requests[0], { url: '/api/settings', method: 'PUT' })
  await user.click(view.getAllByRole('button', { name: '恢复此项' })[0]!)
  assert.deepEqual(requests[1], { url: '/api/settings', method: 'PUT' })
  await waitFor(() => assert.equal((view.getByRole('spinbutton', { name: '研究时长（分钟）' }) as HTMLInputElement).value, '10'))
  await user.click(view.getByRole('button', { name: '恢复全部默认值' }))
  assert.deepEqual(requests[2], { url: '/api/settings/defaults', method: 'POST' })
})

test('设置写入失败可见且提交期间禁用并防止重复请求', async () => {
  setupDom()
  let putCalls = 0
  let putResponse: (response: Response) => void = () => {}
  let operation: 'save' | 'field' | 'defaults' = 'save'
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (url === '/api/health') return Response.json({ service: 'analysis-api', status: 'ok', dependencies: { productDatabase: { status: 'ok', engine: 'postgresql', schemaVersion: 9 }, financialData: { service: 'financial-data', status: 'ok' } } })
    if (url === '/api/settings' && (!init?.method || init.method === 'GET')) return Response.json({
      model: { configured: true },
      current: { id: 2, createdAt: '2026-08-13T03:00:00.000Z', values: runtimeSettings() },
      defaults: runtimeSettings(),
      activeExecutions: [],
    })
    if (url === '/api/settings' && init?.method === 'PUT') {
      putCalls += 1
      if (operation === 'save') return new Promise<Response>((resolve) => { putResponse = resolve })
      return Response.json({ error: 'database_unavailable' }, { status: 500 })
    }
    if (url === '/api/settings/defaults' && init?.method === 'POST') {
      return Response.json({ error: 'database_unavailable' }, { status: 500 })
    }
    if (url === '/api/portfolio/history?limit=30') return Response.json({ currency: 'USD', snapshots: [] })
    if (url === '/api/portfolio') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [] })
    throw new Error(`unexpected_fetch:${url}`)
  }

  const view = render(React.createElement(App))
  const user = userEvent.setup({ document: window.document })
  await user.click(await view.findByRole('button', { name: '系统设置' }))
  const save = view.getByRole('button', { name: '保存 Runtime 设置' })
  await user.click(save)
  await user.click(view.getByRole('button', { name: '保存中…' }))
  assert.equal(putCalls, 1)
  assert.equal((view.getByRole('button', { name: '保存中…' }) as HTMLButtonElement).disabled, true)
  assert.equal((view.getByRole('button', { name: '恢复全部默认值' }) as HTMLButtonElement).disabled, true)
  putResponse(Response.json({ error: 'invalid_runtime_setting:mainAgentToolRounds' }, { status: 400 }))
  await view.findByText(/Runtime 设置保存失败.*400.*invalid_runtime_setting/)

  operation = 'field'
  await user.click(view.getAllByRole('button', { name: '恢复此项' })[0]!)
  await view.findByText(/Runtime 设置恢复失败.*500.*database_unavailable/)

  operation = 'defaults'
  await user.click(view.getByRole('button', { name: '恢复全部默认值' }))
  await view.findByText(/Runtime 设置恢复失败.*500.*database_unavailable/)
})

function runtimeSettings(overrides: Record<string, number> = {}) {
  return { ...defaultRuntimeSettings, ...overrides }
}

test('研究深链接读取指定报告，带入自由对话只填草稿且保留来源', async () => {
  setupDom()
  window.history.replaceState(null, '', '/research/source-research')
  const writes: string[] = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    if (init?.method === 'POST') writes.push(url)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio' || url === '/api/portfolio/stored') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [{ id: 'other', symbol: 'AAPL', status: 'completed' }] })
    if (url === '/api/research/source-research') return Response.json({ id: 'source-research', symbol: 'NVDA', status: 'completed', facts: [], report: { title: '待继续的研究' } })
    return Response.json({ snapshots: [], events: [], threads: [] })
  }
  const view = render(<App />)
  const user = userEvent.setup({ document: window.document })
  await view.findByText('待继续的研究')
  await user.click(view.getByRole('button', { name: '带入自由对话' }))
  const input = view.getByRole('textbox') as HTMLTextAreaElement
  assert.match(input.value, /来源研究 ID：source-research/)
  assert.match(input.value, /\/research\/source-research/)
  assert.deepEqual(writes, [])
})

test('页面工具结果独立显示安全的打开入口，即使模型正文只有纯文本', async () => {
  setupDom()
  window.history.replaceState(null, '', '/conversations/page-thread')
  const thread = { id: 'page-thread', title: '页面制作', status: 'completed', sessionId: 's', executionId: 'e' }
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio' || url === '/api/portfolio/stored') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/conversations/page-thread') return Response.json({ thread, lifecycle: { events: [
      { sequence: 1, type: 'tool_result', name: 'save_workbench_page', result: { page: { id: 'page/one', title: '我的决策页' }, href: 'javascript:alert(1)' } },
      { sequence: 2, type: 'tool_result', name: 'restore_workbench_page', result: { page: { id: 'page-two', title: '恢复的页面' } } },
      { sequence: 3, type: 'chat_completed', text: '页面已经保存。' },
      { sequence: 4, type: 'tool_result', name: 'save_workbench_page', isError: true, result: { page: { id: 'failed', title: '失败的页面' } } },
    ] } })
    return Response.json({ snapshots: [], events: [], threads: [] })
  }
  const view = render(<App />)
  assert.equal((await view.findByRole('link', { name: '打开页面：我的决策页' })).getAttribute('href'), '/workbench/page%2Fone')
  assert.equal(view.getByRole('link', { name: '打开页面：恢复的页面' }).getAttribute('href'), '/workbench/page-two')
  assert.equal(view.queryByRole('link', { name: '打开页面：失败的页面' }), null)
  assert.equal(document.title, 'vibe invest · 研究对话')
})

test('历史版本深链接请求指定版本并显示版本标记与旧版追问基准', async () => {
  setupDom()
  window.history.replaceState(null, '', '/research/versioned?reportVersionId=old-version')
  const requests: string[] = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    requests.push(url)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio' || url === '/api/portfolio/stored') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [] })
    if (url.startsWith('/api/research/versioned')) return Response.json({
      id:'versioned',symbol:'NVDA',status:'completed',facts:[],
      report:{title:url.includes('reportVersionId=old-version') ? '旧版独立正文':'新版独立正文'},
      selectedReportVersion:{id:'old-version',version:1,createdAt:'2026-08-01T00:00:00Z'},
      reportVersions:[{version:1,createdAt:'2026-08-01T00:00:00Z',report:{title:'旧版'}},{version:2,createdAt:'2026-09-05T00:00:00Z',report:{title:'新版'}}],
    })
    return Response.json({snapshots:[],events:[],threads:[]})
  }
  const view = render(<App />)
  await view.findByText('旧版独立正文')
  assert.ok(requests.includes('/api/research/versioned?reportVersionId=old-version'))
  assert.equal(view.queryByText('新版独立正文'),null)
  assert.match(view.getByText(/正在查看历史报告版本/).textContent ?? '',/1/)
  assert.equal((view.getByRole('combobox',{name:'报告基准版本'}) as HTMLSelectElement).value,'1')
  await userEvent.setup({ document: window.document }).click(view.getByRole('button', { name: '带入自由对话' }))
  const draft = (view.getByRole('textbox') as HTMLTextAreaElement).value
  assert.match(draft, /来源报告版本 ID：old-version/)
  assert.match(draft, /\/research\/versioned\?reportVersionId=old-version/)
})

test('旧会话深链接不被稍后返回的会话列表自动选择覆盖', async () => {
  setupDom()
  window.history.replaceState(null, '', '/conversations/old-thread')
  const oldThread = { id: 'old-thread', title: '旧来源对话', status: 'completed', sessionId: 'old-s', executionId: 'old-e' }
  const newThread = { id: 'new-thread', title: '最近对话', status: 'completed', sessionId: 'new-s', executionId: 'new-e' }
  let releaseList!: (response: Response) => void
  const listResponse = new Promise<Response>((resolve) => { releaseList = resolve })
  const opened: string[] = []
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio' || url === '/api/portfolio/stored') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/conversations') return listResponse
    if (url.startsWith('/api/conversations/')) {
      opened.push(url)
      const thread = url.endsWith('old-thread') ? oldThread : newThread
      return Response.json({ thread, lifecycle: { events: [{ sequence: 1, type: 'chat_completed', text: `${thread.title}正文` }] } })
    }
    return Response.json({ snapshots: [], events: [], threads: [] })
  }
  const view = render(<App />)
  await view.findByText('旧来源对话正文')
  releaseList(Response.json({ threads: [newThread, oldThread] }))
  await view.findByRole('button', { name: /最近对话/ })
  assert.deepEqual(opened, ['/api/conversations/old-thread'])
  assert.ok(view.getByText('旧来源对话正文'))
  assert.equal(view.queryByText('最近对话正文'), null)
})


test('研究备忘录单独显示未审计的 SEC 补充财务和正式序列日期', async () => {
  setupDom()
  window.history.replaceState(null, '', '/research/with-sec-supplement')
  const sec = 'https://www.sec.gov/Archives/edgar/data/1045810/000104581026000088/supplementalfinancialinfor.htm'
  globalThis.fetch = async (input) => {
    const url = String(input)
    if (url === '/api/settings') return Response.json(settingsResponse())
    if (url === '/api/portfolio' || url === '/api/portfolio/stored') return Response.json(portfolioResponse([]))
    if (url === '/api/research') return Response.json({ records: [] })
    if (url === '/api/research/with-sec-supplement') return Response.json({
      id: 'with-sec-supplement', symbol: 'NVDA', status: 'partial',
      report: {
        schemaVersion: 2, title: '补充披露研究', horizon: '1_4_weeks', focusPrompt: null,
        marketState: '观察', trend: '中性',
        executiveSummary: { title: 'NVDA', verdict: '观察正式申报', direction: 'neutral', confidence: 'low',
          currentPrice: null, supportLevel: null, resistanceLevel: null, valuationRange: null },
        coreThesis: [], catalysts: [], bullCase: [], bearCase: [],
        valuationAndTechnicals: { valuationSummary: '', technicalSummary: '', targetPrice: null },
        scenarios: [], invalidationConditions: [], positionPlaybook: null, criticReview: null,
        supportingEvidence: [], contraryEvidence: [], limitations: [],
      },
      facts: [{ id: 'supplement-99.3', type: 'supplemental_financial', source: 'sec', observedAt: '2026-10-25',
        sourceReference: sec, value: { period: 'FY2027Q3', filedAt: '2026-11-17', formalThrough: '2026-07-26',
          metrics: [{ metric: 'revenue', value: 115_844_000_000, unit: 'USD' }] } }],
    })
    return Response.json({ snapshots: [], events: [], threads: [] })
  }
  const view = render(<App />)
  const disclosure = within(await view.findByRole('region', { name: 'SEC 补充财务披露' }))
  await disclosure.findByText(/FY2027Q3.*2026-10-25.*单季 US GAAP.*未审计/)
  await disclosure.findByText('1,158.44 亿美元')
  await disclosure.findByText(/正式财务序列及现有 TTM 计算截至 2026-07-26/)
  assert.equal(disclosure.getByRole('link', { name: /8-K 附件 99.3/ }).getAttribute('href'), sec)
})
