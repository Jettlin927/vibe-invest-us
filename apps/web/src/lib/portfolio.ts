import type { PortfolioEquitySnapshot, PortfolioOverview, ProfitProtectionOverview, ProfitProtectionStatus } from '../types.js'

export function emptyPortfolio(): PortfolioOverview {
  return { cash: 0, principal: null, recovery: null, totalCost: 0, totalMarketValue: 0, totalEquity: 0, totalUnrealizedProfitLoss: 0, totalUnrealizedReturn: null, pricedPositionCount: 0, unpricedPositionCount: 0, positions: [] }
}
export function emptyProfitProtection(): ProfitProtectionOverview {
  return { summary: { planned: 0, triggered: 0, reviewRequired: 0, dataGap: 0 }, positions: [], triggers: [] }
}
export function profitProtectionStatusLabel(status: ProfitProtectionStatus) {
  if (status.status === 'data_gap') return '数据不足'
  return profitProtectionRuleName(status.bindingRule ?? '')
}
export function profitProtectionRuleName(rule: string) {
  return ({ thesis_invalidation: '失效条件', position_changed: '持仓已变化', earnings_window: '财报风险窗口', max_weight: '超过最大仓位', first_take_profit: '第一次兑现', second_take_profit: '第二次兑现', activate_trailing: '启用移动保护', trailing_stop: '跌破 EMA20' } as Record<string, string>)[rule] ?? '计划内'
}

export function isPortfolioOverview(value: unknown): value is PortfolioOverview {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  const requiredNumbers = ['cash', 'totalCost', 'pricedPositionCount', 'unpricedPositionCount']
  const nullableNumbers = ['totalMarketValue', 'totalEquity', 'totalUnrealizedProfitLoss', 'totalUnrealizedReturn']
  const recovery = candidate.recovery as Record<string, unknown> | null
  return requiredNumbers.every((key) => typeof candidate[key] === 'number' && Number.isFinite(candidate[key]))
    && (candidate.principal === null || (typeof candidate.principal === 'number' && Number.isFinite(candidate.principal) && candidate.principal > 0))
    && (recovery === null || (typeof recovery === 'object' && recovery !== null
      && typeof recovery.shortfall === 'number' && Number.isFinite(recovery.shortfall) && recovery.shortfall > 0
      && (recovery.requiredReturn === null || (typeof recovery.requiredReturn === 'number' && Number.isFinite(recovery.requiredReturn) && recovery.requiredReturn > 0))))
    && nullableNumbers.every((key) => candidate[key] === null || (typeof candidate[key] === 'number' && Number.isFinite(candidate[key])))
    && Array.isArray(candidate.positions)
    && candidate.positions.every((position) => {
      if (!position || typeof position !== 'object') return false
      const item = position as Record<string, unknown>
      return typeof item.symbol === 'string'
        && ['quantity', 'averageCost', 'costAmount'].every((key) => typeof item[key] === 'number' && Number.isFinite(item[key]))
        && ['marketPrice', 'marketValue', 'unrealizedProfitLoss', 'unrealizedReturn', 'portfolioWeight'].every((key) => item[key] === null || (typeof item[key] === 'number' && Number.isFinite(item[key])))
        && ['dailyChange', 'dailyReturn'].every((key) => item[key] === undefined || item[key] === null || (typeof item[key] === 'number' && Number.isFinite(item[key])))
    })
}

export function isPortfolioHistoryResponse(value: unknown): value is { snapshots: PortfolioEquitySnapshot[] } {
  if (!value || typeof value !== 'object') return false
  const snapshots = (value as Record<string, unknown>).snapshots
  return Array.isArray(snapshots) && snapshots.every((snapshot) => {
    if (!snapshot || typeof snapshot !== 'object') return false
    const item = snapshot as Record<string, unknown>
    return typeof item.marketDay === 'string'
      && typeof item.observedAt === 'string'
      && typeof item.afterClose === 'boolean'
      && ['totalEquity', 'totalMarketValue', 'cash', 'holdingsCount', 'pricedCount'].every((key) => typeof item[key] === 'number' && Number.isFinite(item[key]))
      && ['dailyChange', 'dailyReturn'].every((key) => item[key] === null || (typeof item[key] === 'number' && Number.isFinite(item[key])))
  })
}
