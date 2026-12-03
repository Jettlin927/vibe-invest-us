import { useEffect, useRef, useState } from 'react'

import { AllocationDonut, EquityCurve, Sparkline } from '../components/charts.js'
import { PageHead } from '../components/shell.js'
import { Card, Chip, CountUp, Dialog, EmptyState, Field, Stat } from '../components/ui.js'
import { DisclosureSection, useDisclosure } from '../disclosure.js'
import {
  formatMoney, formatNullableMoney, formatNumber, formatPercent, formatSignedMoney,
  formatSignedMoneyOrDash, formatSignedPercent, formatSignedPercentOrDash, formatTime, quoteFreshnessLabel,
  quoteFreshnessTitle, valueTone,
} from '../lib/format.js'
import { profitProtectionRuleName, profitProtectionStatusLabel } from '../lib/portfolio.js'
import type { PortfolioEquitySnapshot, PortfolioEvent, PortfolioPageProps, PortfolioPosition, ProfitProtectionStatus } from '../types.js'

const portfolioColumns = [
  { key: 'symbol', label: '标的' },
  { key: 'quantity', label: '数量' },
  { key: 'averageCost', label: '平均成本' },
  { key: 'marketPrice', label: '当前价' },
  { key: 'dailyReturn', label: '当天行情' },
  { key: 'marketValue', label: '市值' },
  { key: 'portfolioWeight', label: '仓位' },
  { key: 'unrealizedProfitLoss', label: '未实现盈亏' },
] as const
type PortfolioSortKey = typeof portfolioColumns[number]['key']

export function PortfolioPage({
  portfolio, history, events, protection, loaded, loadFailed, refreshing,
  onRefreshQuotes, onSave, onSaveCash, onSavePrincipal, onBuy, onReduce, onSaveProtection, onAcknowledgeProtection, onDelete,
}: PortfolioPageProps) {
  const [reducing, setReducing] = useState<PortfolioPosition | null>(null)
  const [buying, setBuying] = useState<string | null>(null)
  const [planning, setPlanning] = useState<PortfolioPosition | null>(null)
  const [editingPrincipal, setEditingPrincipal] = useState(false)
  const [sort, setSort] = useState<{ key: PortfolioSortKey; direction: 'ascending' | 'descending' }>({ key: 'symbol', direction: 'ascending' })
  const refreshState = useRef({ refreshing, onRefreshQuotes })
  useEffect(() => { refreshState.current = { refreshing, onRefreshQuotes } }, [refreshing, onRefreshQuotes])
  useEffect(() => {
    let pending = false
    async function refresh() {
      if (document.visibilityState === 'hidden' || refreshState.current.refreshing || pending) return
      pending = true
      try { await refreshState.current.onRefreshQuotes(true) } finally { pending = false }
    }
    const timer = window.setInterval(() => { void refresh() }, 10_000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])
  const sortedPositions = [...portfolio.positions].sort((left, right) => {
    const a = left[sort.key], b = right[sort.key]
    if (a == null || b == null) return a == null && b == null ? left.symbol.localeCompare(right.symbol) : a == null ? 1 : -1
    const comparison = typeof a === 'string' && typeof b === 'string' ? a.localeCompare(b) : Number(a) - Number(b)
    return (sort.direction === 'ascending' ? comparison : -comparison) || left.symbol.localeCompare(right.symbol)
  })
  function changeSort(key: PortfolioSortKey) {
    setSort((current) => ({
      key,
      direction: current.key === key
        ? current.direction === 'ascending' ? 'descending' : 'ascending'
        : key === 'symbol' ? 'ascending' : 'descending',
    }))
  }

  const head = <PageHead
    eyebrow="PRIVATE PORTFOLIO"
    title="我的持仓"
    description="现金、持仓市值和盈亏共同构成你的组合语境；行情缺失时不猜测组合总值。"
    actions={<>
      <button className="v-btn" aria-label="刷新行情" title={quoteFreshnessTitle(portfolio.quotes)} disabled={refreshing || !loaded} onClick={() => void onRefreshQuotes()}>
        {refreshing ? '刷新中…' : '刷新行情'}
      </button>
      <button className="v-btn v-btn-primary" disabled={!loaded} onClick={() => setBuying('')}>记录买入</button>
    </>}
  />

  if (!loaded) return <>{head}
    {loadFailed
      ? <>
        <p className="v-banner" role="alert" aria-label="持仓读取失败，请稍后重试。">
          <span>持仓读取失败，请稍后重试。</span>
          <button className="v-btn v-btn-sm" onClick={() => void onRefreshQuotes()}>重试</button>
        </p>
        <Card title="组合概况">
          <EmptyState
            title="暂时读不到组合数据"
            hint="服务可能正在重启，或数据库连接被占用。重试不会修改任何持仓与现金记录。"
            action={<button className="v-btn v-btn-primary" onClick={() => void onRefreshQuotes()}>重新读取持仓</button>}
          />
        </Card>
      </>
      : <Card title="组合概况">
        <div className="v-skeleton" role="status" aria-label="正在读取已保存的持仓…">
          <span className="v-sr-only">正在读取已保存的持仓…</span>
          <i className="is-lg" /><i /><i /><i className="is-sm" />
        </div>
      </Card>}
  </>

  const unpriced = portfolio.unpricedPositionCount
  const equityTrend = [...history].reverse().map((item) => item.totalEquity)
  const trendTone = equityTrend.length > 1 ? equityTrend.at(-1)! - equityTrend[0]! : 0
  return <>
    {head}

    <section className="v-card v-portfolio-summary" aria-labelledby="portfolio-summary-title">
      <div className="v-card-head">
        <div>
          <h2 id="portfolio-summary-title">组合概况</h2>
          <p title={quoteFreshnessTitle(portfolio.quotes)}>
            {refreshing ? '正在刷新行情…' : `${quoteFreshnessLabel(portfolio.quotes, refreshing)} · 每 10 秒自动刷新`}
          </p>
        </div>
        <div className="v-card-actions">
          {unpriced > 0 && <Chip tone="warn">{unpriced} 项行情缺失</Chip>}
          <button className="v-btn v-btn-sm" onClick={() => setEditingPrincipal(true)}>{portfolio.principal === null ? '设置本金' : '修改本金'}</button>
        </div>
      </div>
      <div className="v-stats">
        <Stat
          hero
          label="组合总值"
          value={portfolio.totalEquity === null
            ? formatNullableMoney(null)
            : <CountUp value={portfolio.totalEquity} format={(next) => formatNullableMoney(next)} />}
          note={equityTrend.length > 1
            ? <span className="v-stat-spark">
              <Sparkline values={equityTrend} tone={trendTone > 0 ? 'up' : trendTone < 0 ? 'down' : 'neutral'} />
              <em>近 {equityTrend.length} 个估值日</em>
            </span>
            : '持仓市值 + USD 现金'}
        />
        <Stat label="持仓市值" value={formatNullableMoney(portfolio.totalMarketValue)} note={refreshing ? '行情刷新中' : `${portfolio.pricedPositionCount}/${portfolio.positions.length} 项有行情`} />
        <Stat label="USD 现金" value={formatMoney(portfolio.cash)} note={portfolio.totalEquity ? `占组合 ${formatPercent(portfolio.cash / portfolio.totalEquity)}` : '独立手工维护'} />
        <Stat
          label="未实现盈亏"
          value={formatSignedMoney(portfolio.totalUnrealizedProfitLoss)}
          note={refreshing ? '行情刷新中' : portfolio.totalUnrealizedReturn === null ? '行情不可用' : formatSignedPercent(portfolio.totalUnrealizedReturn)}
          tone={portfolio.totalUnrealizedProfitLoss}
        />
      </div>
      {portfolio.recovery && <div className="v-recovery" role="group" aria-label="回本进度">
        <span className="v-principal-label">本金线<strong>{formatMoney(portfolio.principal!)}</strong></span>
        <span>距回本还差<strong>{formatMoney(portfolio.recovery.shortfall)}</strong></span>
        <span>回本所需涨幅<strong>{portfolio.recovery.requiredReturn === null ? '—' : formatPercent(portfolio.recovery.requiredReturn)}</strong>
          {portfolio.recovery.requiredReturn === null && <small>当前总值为零，无法计算涨幅</small>}
        </span>
      </div>}
    </section>

    <DisclosureSection
      name="holdings"
      title="组合明细"
      eyebrow={`当前持仓 · ${portfolio.positions.length}`}
      summary={refreshing
        ? <p className="v-note">正在刷新 {portfolio.positions.length} 项行情…</p>
        : unpriced > 0 ? <p className="v-note v-warn-text">{unpriced} 项行情缺失，组合汇总已关闭。</p> : undefined}
    >
      <div className="v-table-wrap is-responsive">
        <table className="v-table" aria-label="组合明细">
          <thead>
            <tr>
              {portfolioColumns.map(({ key, label }) => <th key={key} scope="col" aria-sort={sort.key === key ? sort.direction : 'none'}>
                <button
                  type="button"
                  className="v-sort"
                  aria-label={`按${label}排序`}
                  title={key === 'dailyReturn' ? '按相对上一交易日收盘价的涨跌幅排序' : undefined}
                  onClick={() => changeSort(key)}
                >{label}<span aria-hidden="true">{sort.key === key ? sort.direction === 'ascending' ? '↑' : '↓' : '↕'}</span></button>
              </th>)}
              <th scope="col" aria-label="操作" />
            </tr>
          </thead>
          <tbody>
            {sortedPositions.map((item) => <tr key={item.symbol}>
              <td data-label="标的"><strong>{item.symbol}</strong></td>
              <td data-label="数量">{formatNumber(item.quantity)}</td>
              <td data-label="平均成本">{formatMoney(item.averageCost)}</td>
              <td data-label="当前价">{formatNullableMoney(item.marketPrice)}</td>
              <td data-label="当天行情" className={valueTone(item.dailyReturn)} title="相对上一交易日收盘价的涨跌幅与每股涨跌额">
                {formatSignedPercentOrDash(item.dailyReturn ?? null)}
                <small>{item.dailyChange == null ? '' : formatSignedMoney(item.dailyChange)}</small>
              </td>
              <td data-label="市值">{formatNullableMoney(item.marketValue)}</td>
              <td data-label="仓位">{item.portfolioWeight === null ? '—' : formatPercent(item.portfolioWeight)}</td>
              <td data-label="未实现盈亏" className={valueTone(item.unrealizedProfitLoss)}>
                {formatSignedMoney(item.unrealizedProfitLoss)}
                <small>{item.unrealizedReturn === null ? '' : formatSignedPercent(item.unrealizedReturn)}</small>
              </td>
              <td data-label="操作" className="v-cell-actions">
                <div className="v-row-actions">
                  <button className="v-btn v-btn-sm v-btn-quiet" aria-label={`为 ${item.symbol} 制定保护计划`} onClick={() => setPlanning(item)}>保护</button>
                  <button className="v-btn v-btn-sm v-btn-quiet" onClick={() => setBuying(item.symbol)}>加仓</button>
                  <button className="v-btn v-btn-sm v-btn-quiet" onClick={() => setReducing(item)}>减仓</button>
                  <button className="v-btn v-btn-sm v-btn-danger" onClick={() => void onDelete(item.symbol)}>删除</button>
                </div>
              </td>
            </tr>)}
          </tbody>
        </table>
        {!portfolio.positions.length && <EmptyState title="尚未录入持仓" hint="用「记录买入」登记实际成交，或用「持仓校准」对齐券商余额。" />}
      </div>
    </DisclosureSection>

    <div className="v-grid v-grid-3 v-portfolio-visuals">
      <AllocationCard portfolio={portfolio} />
      <PositionBars positions={portfolio.positions} mode="weight" />
      <PositionBars positions={portfolio.positions} mode="profit" />
    </div>

    <ProfitProtectionPanel portfolio={portfolio} protection={protection} onPlan={setPlanning} onAcknowledge={onAcknowledgeProtection} />
    <EquityHistory history={history} principal={portfolio.recovery ? portfolio.principal : null} />

    <div className="v-grid v-grid-2 v-portfolio-editors">
      <DisclosureSection name="cash" title="资金调整" eyebrow="入金或出金" defaultOpen={false}>
        <form className="v-inline-form" onSubmit={(event) => void onSaveCash(event)}>
          <Field label="目标现金">
            <input className="v-input" key={portfolio.cash} name="cash" aria-label="目标现金" type="number" min="0" step="any" defaultValue={portfolio.cash} required />
          </Field>
          <button className="v-btn v-btn-primary" type="submit">记录资金调整</button>
        </form>
        <p className="v-note">调高记为入金、调低记为出金，差额作为资金调整事件记入调仓账本；买入扣现金、卖出加现金也会自动记录。</p>
      </DisclosureSection>
      <DisclosureSection name="reconcile" title="持仓校准" defaultOpen={false}>
        <form className="v-inline-form" onSubmit={(event) => void onSave(event)}>
          <Field label="股票代码"><input className="v-input" name="symbol" aria-label="股票代码" required /></Field>
          <Field label="数量"><input className="v-input" name="quantity" aria-label="数量" type="number" min="0.000001" step="any" required /></Field>
          <Field label="平均成本"><input className="v-input" name="averageCost" aria-label="平均成本" type="number" min="0" step="any" required /></Field>
          <button className="v-btn v-btn-primary" type="submit">校准持仓</button>
        </form>
        <p className="v-note">把持仓对齐到券商实际数量与成本；不影响现金，差额以校准事件记入调仓账本。日常买入请用「记录买入」。</p>
      </DisclosureSection>
    </div>

    <EventLedger events={events} />

    {editingPrincipal && <PrincipalDialog
      principal={portfolio.principal}
      onCancel={() => setEditingPrincipal(false)}
      onSubmit={async (principal) => { const saved = await onSavePrincipal(principal); if (saved) setEditingPrincipal(false); return saved }}
    />}
    {buying !== null && <BuyDialog
      initialSymbol={buying}
      portfolio={portfolio}
      onCancel={() => setBuying(null)}
      onSubmit={async (symbol, quantity, price) => {
        const saved = await onBuy(symbol, quantity, price)
        if (saved) setBuying(null)
        return saved
      }}
    />}
    {reducing && <ReduceDialog
      position={reducing}
      cash={portfolio.cash}
      onCancel={() => setReducing(null)}
      onSubmit={async (quantity, price) => { if (await onReduce(reducing.symbol, quantity, price)) setReducing(null) }}
    />}
    {planning && <ProfitProtectionDialog
      position={planning}
      current={protection.positions.find(({ symbol }) => symbol === planning.symbol) ?? null}
      onCancel={() => setPlanning(null)}
      onSubmit={async (input) => { if (await onSaveProtection(planning.symbol, input)) setPlanning(null) }}
    />}
  </>
}

function AllocationCard({ portfolio }: { portfolio: PortfolioPageProps['portfolio'] }) {
  const segments = portfolio.positions.flatMap((item) => item.marketValue === null || item.marketValue <= 0 ? [] : [{ label: item.symbol, value: item.marketValue }])
  if (portfolio.cash > 0) segments.push({ label: '现金', value: portfolio.cash })
  const total = segments.reduce((sum, entry) => sum + entry.value, 0)
  return <Card title="资产构成" description="持仓与现金">
    {segments.length ? <>
      <div className="v-donut">
        <AllocationDonut segments={segments} label={segments.map((item) => `${item.label} ${formatMoney(item.value)}`).join('，')} />
      </div>
      <div className="v-legend">
        {segments.map((item, index) => <span key={item.label}>
          <i aria-hidden="true" className={`v-legend-dot tone-${index % 6}`} />
          {item.label}
          <strong>{formatPercent(item.value / total)}</strong>
        </span>)}
      </div>
    </> : <EmptyState title="暂无资产构成" hint="录入现金或持仓后显示。" />}
  </Card>
}

function PositionBars({ positions, mode }: { positions: PortfolioPosition[]; mode: 'weight' | 'profit' }) {
  const values = positions.flatMap((item) => {
    const value = mode === 'weight' ? item.portfolioWeight : item.unrealizedProfitLoss
    return value === null ? [] : [{ symbol: item.symbol, value }]
  })
  const max = Math.max(...values.map((item) => Math.abs(item.value)), 0)
  return <Card title={mode === 'weight' ? '仓位分布' : '盈亏分解'} description={mode === 'weight' ? '按组合占比' : '按未实现盈亏'}>
    {values.length ? values.map((item) => <div className="v-bar-row" key={item.symbol}>
      <span className="v-truncate">{item.symbol}</span>
      <span className={`v-bar-track${item.value < 0 ? ' is-down' : ''}`}><i style={{ width: `${max ? Math.abs(item.value) / max * 100 : 0}%` }} /></span>
      <small className={valueTone(item.value)}>{mode === 'weight' ? formatPercent(item.value) : formatSignedMoney(item.value)}</small>
    </div>) : <EmptyState title="暂无数据" hint="行情可用后显示。" />}
  </Card>
}

function ProfitProtectionPanel({ portfolio, protection, onPlan, onAcknowledge }: {
  portfolio: PortfolioPageProps['portfolio']
  protection: PortfolioPageProps['protection']
  onPlan: (position: PortfolioPosition) => void
  onAcknowledge: (id: string) => Promise<void>
}) {
  const bySymbol = new Map(protection.positions.map((status) => [status.symbol, status]))
  const openTriggers = protection.triggers.filter(({ status }) => status === 'open')
  return <DisclosureSection
    name="protection"
    title="盈利保护"
    eyebrow={`${protection.summary.planned}/${portfolio.positions.length} 已制定`}
    defaultOpen={false}
    summary={<div className="v-protection-summary">
      <span>已触发<strong>{protection.summary.triggered}</strong></span>
      <span>需复核<strong>{protection.summary.reviewRequired}</strong></span>
      <span>数据缺口<strong>{protection.summary.dataGap}</strong></span>
    </div>}
  >
    <p className="v-note">这里只显示计划状态；实际卖出后才形成已实现利润。</p>
    <div className="v-grid v-grid-2 v-protection-grid">
      {portfolio.positions.map((position) => {
        const status = bySymbol.get(position.symbol)
        if (!status) return <article className="v-protection-card is-empty" key={position.symbol}>
          <header><div><strong>{position.symbol}</strong><span>尚未制定盈利保护计划</span></div></header>
          <button className="v-btn v-btn-sm" onClick={() => onPlan(position)}>制定计划</button>
        </article>
        return <article className={`v-protection-card is-${status.status}`} key={status.symbol} role="region" aria-label={`${status.symbol} 盈利阶梯`}>
          <header>
            <div><strong>{status.symbol}</strong><span>{status.currentR === null ? '行情缺失' : `当前 ${status.currentR.toFixed(1)}R`}</span></div>
            <Chip tone={status.status === 'triggered' ? 'danger' : status.status === 'review_required' ? 'warn' : 'default'}>{profitProtectionStatusLabel(status)}</Chip>
          </header>
          <div className="v-sleeve" aria-label={`核心仓 ${formatPercent(status.coreRatio)}，交易仓 ${formatPercent(status.tradingRatio)}`}>
            <i style={{ width: `${status.coreRatio * 100}%` }} /><em style={{ width: `${status.tradingRatio * 100}%` }} />
          </div>
          <div className="v-ladder">
            <span><small>失效</small>{formatNumber(status.invalidationPrice)}</span>
            <span><small>基准</small>{formatNumber(status.anchorPrice)}</span>
            <span><small>2R</small>{formatNumber(status.levels.firstTakeProfit)}</span>
            <span><small>3R</small>{formatNumber(status.levels.secondTakeProfit)}</span>
            <span><small>4R</small>{formatNumber(status.levels.trailingStart)}</span>
          </div>
          {status.profitJourney && <div className="v-journey">
            <span>峰值浮盈<strong>{formatSignedMoney(status.profitJourney.peakUnrealizedProfit)}</strong></span>
            <span>当前浮盈<strong>{formatSignedMoney(status.profitJourney.currentUnrealizedProfit)}</strong></span>
            <span>已回吐<strong>{formatMoney(status.profitJourney.givebackAmount)}{status.profitJourney.givebackRatio === null ? '' : ` · ${formatPercent(status.profitJourney.givebackRatio)}`}</strong></span>
          </div>}
          {status.trailing && <p className="v-note">EMA20 {status.trailing.ema20 === null ? '缺失' : formatMoney(status.trailing.ema20)} · 峰值 {status.trailing.peakPrice === null ? '缺失' : formatMoney(status.trailing.peakPrice)} · {status.trailing.observedAt}</p>}
          {status.earnings && <p className="v-note">财报 {status.earnings.date} · 风险窗口自 {status.earnings.riskStartsAt}</p>}
          <footer>
            <span>计划 V{status.planRevision}</span>
            <button className="v-btn v-btn-sm" onClick={() => onPlan(position)}>修订计划</button>
          </footer>
        </article>
      })}
    </div>
    {openTriggers.length > 0 && <div className="v-alerts">
      <h3>待处理提醒</h3>
      {openTriggers.map((trigger) => <div key={trigger.id}>
        <span><strong>{trigger.symbol}</strong>{profitProtectionRuleName(trigger.rule)} · {formatTime(trigger.triggeredAt)}</span>
        <button className="v-btn v-btn-sm" onClick={() => void onAcknowledge(trigger.id)}>确认已处理</button>
      </div>)}
    </div>}
  </DisclosureSection>
}

function EquityHistory({ history, principal }: { history: PortfolioEquitySnapshot[]; principal: number | null }) {
  const { open, toggle } = useDisclosure('equity-details', false)
  const chronological = [...history].reverse()
  return <section className="v-card v-equity">
    <header className="v-card-head">
      <div>
        <h2>组合总值怎样变化</h2>
        <p>组合权益历史 · 最近 {history.length} 个估值日；总权益 = 持仓市值 + USD 现金</p>
      </div>
    </header>
    {history.length > 1
      ? <figure className="v-figure">
        <EquityCurve points={chronological} principal={principal} label={`组合权益历史，共 ${history.length} 个观测点`} />
        <figcaption><span>{chronological[0]!.marketDay}</span><span>USD</span><span>{chronological.at(-1)?.marketDay}</span></figcaption>
      </figure>
      : <EmptyState title="暂无权益曲线" hint="产生至少两个完整估值日后显示。" />}
    <p className="v-note">权益变动包含入金、出金和持仓校准的影响，不代表投资收益率；与上一个已有估值日比较。</p>
    {history.length > 3 && <button
      className="v-btn v-btn-sm v-equity-toggle"
      aria-expanded={open}
      aria-controls="equity-details"
      aria-label={open ? '收起权益明细' : '展开全部权益明细'}
      onClick={toggle}
    >{open ? '收起 · 仅看最近三天' : `展开全部 ${history.length} 天明细`}</button>}
    {history.length > 0 && <div className="v-table-wrap is-responsive" id="equity-details">
      <table className="v-table" aria-label="组合权益历史明细">
        <thead><tr>
          <th scope="col">日期</th><th scope="col">总权益</th><th scope="col">持仓市值</th><th scope="col">现金</th>
          <th scope="col">权益变动</th><th scope="col">权益变动比例</th><th scope="col">行情覆盖</th><th scope="col">状态</th>
        </tr></thead>
        <tbody>
          {(open ? history : history.slice(0, 3)).map((item) => <tr key={item.marketDay}>
            <td data-label="日期">{item.marketDay}</td>
            <td data-label="总权益"><strong>{formatMoney(item.totalEquity)}</strong></td>
            <td data-label="持仓市值">{formatMoney(item.totalMarketValue)}</td>
            <td data-label="现金">{formatMoney(item.cash)}</td>
            <td data-label="权益变动" className={valueTone(item.dailyChange)}>{formatSignedMoneyOrDash(item.dailyChange)}</td>
            <td data-label="权益变动比例" className={valueTone(item.dailyReturn)}>{formatSignedPercentOrDash(item.dailyReturn)}</td>
            <td data-label="行情覆盖">{item.pricedCount}/{item.holdingsCount}</td>
            <td data-label="状态"><Chip tone={item.afterClose ? 'ok' : 'default'}>{item.afterClose ? '收盘' : '盘中'}</Chip></td>
          </tr>)}
        </tbody>
      </table>
    </div>}
  </section>
}

const eventKindLabels: Record<PortfolioEvent['kind'], string> = { buy: '买入', sell: '卖出', cash_adjust: '资金调整', reconcile: '校准' }

function EventLedger({ events }: { events: PortfolioEvent[] }) {
  return <DisclosureSection name="ledger" title="调仓账本" eyebrow={`最近 ${events.length} 条 · 持仓与现金变化`} defaultOpen={false}>
    {events.length ? <div className="v-table-wrap is-responsive">
      <table className="v-table" aria-label="调仓事件账本">
        <thead><tr>
          <th scope="col">时间</th><th scope="col">事件</th><th scope="col">标的</th><th scope="col">数量</th>
          <th scope="col">价格</th><th scope="col">现金变化</th><th scope="col">已实现盈亏</th><th scope="col">备注</th>
        </tr></thead>
        <tbody>
          {events.map((event) => <tr key={event.id}>
            <td data-label="时间">{event.createdAt.slice(0, 16).replace('T', ' ')}</td>
            <td data-label="事件">{eventKindLabels[event.kind]}</td>
            <td data-label="标的">{event.symbol ?? '—'}</td>
            <td data-label="数量">{event.quantity === null ? '—' : formatNumber(event.quantity)}</td>
            <td data-label="价格">{event.price === null ? '—' : formatMoney(event.price)}</td>
            <td data-label="现金变化" className={valueTone(event.amount)}>{event.amount === null ? '—' : formatSignedMoney(event.amount)}</td>
            <td data-label="已实现盈亏" className={valueTone(event.realizedProfitLoss)}>{event.realizedProfitLoss === null ? '—' : formatSignedMoney(event.realizedProfitLoss)}</td>
            <td data-label="备注">{event.note || '—'}</td>
          </tr>)}
        </tbody>
      </table>
    </div> : <EmptyState title="暂无调仓记录" hint="买入、卖出、资金调整或校准后在这里留下记录。" />}
  </DisclosureSection>
}

function PrincipalDialog({ principal, onCancel, onSubmit }: {
  principal: number | null
  onCancel: () => void
  onSubmit: (principal: number | null) => Promise<boolean>
}) {
  const returnFocus = useRef(document.activeElement)
  const [amount, setAmount] = useState(principal === null ? '' : String(principal))
  const [saving, setSaving] = useState(false)
  const submitting = useRef(false)
  const [error, setError] = useState('')
  useEffect(() => () => {
    if (returnFocus.current instanceof HTMLElement && returnFocus.current.isConnected) returnFocus.current.focus()
  }, [])
  const value = Number(amount)
  const valid = amount.trim() !== '' && Number.isFinite(value) && value > 0
  async function save(next: number | null) {
    if (submitting.current) return
    submitting.current = true; setSaving(true); setError('')
    try {
      if (!await onSubmit(next)) setError('本金保存失败，请重试。')
    } catch {
      setError('本金保存失败，请重试。')
    } finally { submitting.current = false; setSaving(false) }
  }
  return <Dialog open title={principal === null ? '设置本金' : '修改本金'} onClose={() => { if (!submitting.current) onCancel() }}>
    <form className="v-dialog-body" onSubmit={(event) => { event.preventDefault(); if (valid) void save(value) }}>
      <p className="v-note">填写用于判断回本的账户本金（USD）。入金或出金后，请按你的回本目标调整此金额。</p>
      <Field label="账户本金（USD）"><input className="v-input" aria-label="账户本金（USD）" autoFocus type="number" min="0.01" step="0.01" value={amount} onChange={(event) => setAmount(event.target.value)} disabled={saving} required /></Field>
      <p className="v-note">仅在组合总值低于本金时显示本金线、回本差额与所需涨幅。设置本金不会改变现金和持仓。</p>
      {error && <p className="v-banner" role="alert">{error}</p>}
      <div className="v-dialog-actions">
        {principal !== null && <button className="v-btn v-btn-danger" type="button" disabled={saving} onClick={() => void save(null)}>清除本金</button>}
        <button className="v-btn" type="button" disabled={saving} onClick={onCancel}>取消</button>
        <button className="v-btn v-btn-primary" type="submit" disabled={!valid || saving}>{saving ? '保存中…' : '保存本金'}</button>
      </div>
    </form>
  </Dialog>
}

function BuyDialog({ initialSymbol, portfolio, onCancel, onSubmit }: {
  initialSymbol: string
  portfolio: PortfolioPageProps['portfolio']
  onCancel: () => void
  onSubmit: (symbol: string, quantity: number, price: number) => Promise<boolean>
}) {
  const returnFocus = useRef(document.activeElement)
  const [symbol, setSymbol] = useState(initialSymbol)
  const [quantity, setQuantity] = useState('')
  const [price, setPrice] = useState('')
  const [saving, setSaving] = useState(false)
  const submitting = useRef(false)
  const [error, setError] = useState('')
  useEffect(() => () => {
    if (returnFocus.current instanceof HTMLElement && returnFocus.current.isConnected) returnFocus.current.focus()
  }, [])
  const normalizedSymbol = symbol.trim().toUpperCase()
  const position = portfolio.positions.find((item) => item.symbol === normalizedSymbol)
  const shares = Number(quantity)
  const buyPrice = Number(price)
  const valid = /^[A-Z][A-Z0-9.-]{0,9}$/.test(normalizedSymbol)
    && quantity.trim() !== '' && price.trim() !== ''
    && Number.isFinite(shares) && shares > 0 && Number.isFinite(buyPrice) && buyPrice >= 0
    && Number.isFinite(shares * buyPrice)
  const spent = valid ? shares * buyPrice : 0
  const affordable = spent <= portfolio.cash
  const nextQuantity = (position?.quantity ?? 0) + shares
  const nextAverageCost = valid ? ((position?.quantity ?? 0) * (position?.averageCost ?? 0) + spent) / nextQuantity : 0
  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (!valid || !affordable || submitting.current) return
    submitting.current = true; setSaving(true); setError('')
    try {
      if (!await onSubmit(normalizedSymbol, shares, buyPrice)) setError('买入未记录，请核对现金、股票代码和成交信息后重试。')
    } catch {
      setError('未能确认记录结果，请先核对调仓账本，避免重复记录。')
    } finally { submitting.current = false; setSaving(false) }
  }
  return <Dialog open title={initialSymbol ? `加仓 ${initialSymbol}` : '记录买入'} eyebrow="记录实际成交" onClose={() => { if (!submitting.current) onCancel() }}>
    <form className="v-dialog-body" onSubmit={(event) => void submit(event)}>
      <p className="v-note">{position ? `当前持有 ${formatNumber(position.quantity)} 股，平均成本 ${formatMoney(position.averageCost)}。` : '新标的将在记录后加入持仓。'}可用现金 {formatMoney(portfolio.cash)}。</p>
      <fieldset disabled={saving} className="v-dialog-fields">
        <Field label="股票代码"><input className="v-input" autoFocus={!initialSymbol} aria-label="买入股票代码" value={symbol} onChange={(event) => setSymbol(event.target.value)} readOnly={Boolean(initialSymbol)} required /></Field>
        <Field label="买入数量"><input className="v-input" autoFocus={Boolean(initialSymbol)} aria-label="买入数量" type="number" min="0.000001" step="any" value={quantity} onChange={(event) => setQuantity(event.target.value)} required /></Field>
        <Field label="成交价"><input className="v-input" aria-label="成交价" type="number" min="0" step="any" value={price} onChange={(event) => setPrice(event.target.value)} required /></Field>
      </fieldset>
      <div className="v-preview">
        <span>买入花费<strong>{valid ? formatMoney(spent) : '—'}</strong></span>
        <span>买入后现金<strong>{valid ? formatMoney(portfolio.cash - spent) : '—'}</strong></span>
        <span>买入后持仓<strong>{valid ? `${formatNumber(nextQuantity)} 股` : '—'}</strong></span>
        <span>买入后平均成本<strong>{valid ? formatMoney(nextAverageCost) : '—'}</strong></span>
      </div>
      {valid && !affordable && <p role="alert" className="v-banner">买入金额超过当前现金，请先入金或降低买入金额。</p>}
      {error && <p role="alert" className="v-banner">{error}</p>}
      <div className="v-dialog-actions">
        <button type="button" className="v-btn" disabled={saving} onClick={onCancel}>取消</button>
        <button type="submit" className="v-btn v-btn-primary" disabled={!valid || !affordable || saving}>{saving ? '记录中…' : '确认买入'}</button>
      </div>
    </form>
  </Dialog>
}

function ReduceDialog({ position, cash, onCancel, onSubmit }: {
  position: PortfolioPosition
  cash: number
  onCancel: () => void
  onSubmit: (quantity: number, price: number) => Promise<void>
}) {
  const [quantity, setQuantity] = useState('')
  const [price, setPrice] = useState(position.marketPrice === null ? '' : String(position.marketPrice))
  const shares = Number(quantity)
  const salePrice = Number(price)
  const valid = Number.isFinite(shares) && shares > 0 && shares <= position.quantity && Number.isFinite(salePrice) && salePrice >= 0
  const proceeds = valid ? shares * salePrice : 0
  const realized = valid ? (salePrice - position.averageCost) * shares : 0
  return <Dialog open title={`减仓 ${position.symbol}`} eyebrow="REDUCE POSITION" onClose={onCancel}>
    <form className="v-dialog-body" onSubmit={(event) => { event.preventDefault(); if (valid) void onSubmit(shares, salePrice) }}>
      <p className="v-note">当前持有 {formatNumber(position.quantity)} 股，平均成本 {formatMoney(position.averageCost)}。</p>
      <Field label="卖出数量"><input className="v-input" autoFocus aria-label="卖出数量" type="number" min="0.000001" max={position.quantity} step="any" value={quantity} onChange={(event) => setQuantity(event.target.value)} required /></Field>
      <Field label="成交价"><input className="v-input" aria-label="成交价" type="number" min="0" step="any" value={price} onChange={(event) => setPrice(event.target.value)} required /></Field>
      <div className="v-preview">
        <span>卖出所得<strong>{valid ? formatMoney(proceeds) : '—'}</strong></span>
        <span>减仓后现金<strong>{valid ? formatMoney(cash + proceeds) : '—'}</strong></span>
        <span>本次已实现盈亏<strong className={valueTone(realized)}>{valid ? formatSignedMoney(realized) : '—'}</strong></span>
      </div>
      {shares > position.quantity && <p role="alert" className="v-banner">卖出数量不能超过当前持仓。</p>}
      <div className="v-dialog-actions">
        <button type="button" className="v-btn" onClick={onCancel}>取消</button>
        <button type="submit" className="v-btn v-btn-primary" disabled={!valid}>确认减仓</button>
      </div>
    </form>
  </Dialog>
}

function ProfitProtectionDialog({ position, current, onCancel, onSubmit }: {
  position: PortfolioPosition
  current: ProfitProtectionStatus | null
  onCancel: () => void
  onSubmit: (input: {
    anchorPrice: number; invalidationPrice: number; coreRatio: number; maxPortfolioWeight: number
    earningsDate: string | null; earningsRiskStartsAt: string | null
  }) => Promise<void>
}) {
  const observedPrice = current?.marketPrice ?? position.marketPrice ?? null
  const autoAnchor = current?.anchorPrice ?? observedPrice ?? position.averageCost
  const anchorOrigin = current
    ? `基准价沿用本版计划冻结值 ${formatNumber(current.anchorPrice)}${observedPrice === null ? '' : `；当前现价 ${formatNumber(observedPrice)}`}，改持仓不会静默改写它。`
    : observedPrice === null
      ? `行情暂不可用，基准价已回退为平均成本 ${formatNumber(position.averageCost)}；取得行情后可重新制定。`
      : `基准价自动读取制定时的现价 ${formatNumber(observedPrice)}，你只需要决定失效价。`
  const [anchorManual, setAnchorManual] = useState(false)
  const [anchorPrice, setAnchorPrice] = useState(String(autoAnchor))
  const [invalidationPrice, setInvalidationPrice] = useState(String(current?.invalidationPrice ?? ''))
  const [coreRatio, setCoreRatio] = useState(String((current?.coreRatio ?? 0.6) * 100))
  const [maxWeight, setMaxWeight] = useState(String((current?.maxPortfolioWeight ?? 0.1) * 100))
  const [earningsDate, setEarningsDate] = useState(current?.earnings?.date ?? '')
  const [earningsRiskStartsAt, setEarningsRiskStartsAt] = useState(current?.earnings?.riskStartsAt ?? '')
  const anchor = Number(anchorPrice)
  const invalidation = Number(invalidationPrice)
  const risk = anchor - invalidation
  const valid = anchorPrice !== '' && invalidationPrice !== ''
    && Number.isFinite(anchor) && anchor > 0 && Number.isFinite(invalidation)
    && invalidation >= 0 && risk > 0 && Number(coreRatio) > 0 && Number(coreRatio) < 100
    && Number(maxWeight) > 0 && Number(maxWeight) <= 100
    && Boolean(earningsDate) === Boolean(earningsRiskStartsAt)
    && (!earningsDate || earningsRiskStartsAt <= earningsDate)
  return <Dialog
    open
    title={`${current ? '修订' : '制定'} ${position.symbol} 计划`}
    eyebrow="PROFIT PROTECTION"
    onClose={onCancel}
  >
    <form className="v-dialog-body" onSubmit={(event) => {
      event.preventDefault()
      if (valid) void onSubmit({
        anchorPrice: anchor, invalidationPrice: invalidation, coreRatio: Number(coreRatio) / 100,
        maxPortfolioWeight: Number(maxWeight) / 100,
        earningsDate: earningsDate || null, earningsRiskStartsAt: earningsRiskStartsAt || null,
      })
    }}>
      <p className="v-note">计划固定保存当前 {formatNumber(position.quantity)} 股、平均成本 {formatMoney(position.averageCost)}。基准价是 R 的起点，由系统读取，你只需要决定失效价；后续持仓变化会要求重新复核，不会静默改写风险锚点。</p>
      <Field label="计划基准价">{anchorManual
        ? <input className="v-input" aria-label="计划基准价" type="number" min="0.000001" step="any" value={anchorPrice} onChange={(event) => setAnchorPrice(event.target.value)} required />
        : <output className="v-output" aria-label="计划基准价">{formatNumber(autoAnchor)}</output>}</Field>
      <p className="v-anchor-origin">{anchorOrigin}{anchorManual
        ? <button type="button" className="v-btn v-btn-sm" onClick={() => { setAnchorPrice(String(autoAnchor)); setAnchorManual(false) }}>恢复自动读取</button>
        : <button type="button" className="v-btn v-btn-sm" onClick={() => setAnchorManual(true)}>手动修改</button>}</p>
      <Field label="失效价"><input className="v-input" autoFocus aria-label="失效价" type="number" min="0" step="any" value={invalidationPrice} onChange={(event) => setInvalidationPrice(event.target.value)} required /></Field>
      <div className="v-dialog-fields">
        <Field label="核心仓比例"><input className="v-input" aria-label="核心仓比例" type="number" min="1" max="99" step="any" value={coreRatio} onChange={(event) => setCoreRatio(event.target.value)} required /></Field>
        <Field label="最大仓位"><input className="v-input" aria-label="最大仓位" type="number" min="0.1" max="100" step="any" value={maxWeight} onChange={(event) => setMaxWeight(event.target.value)} required /></Field>
        <Field label="财报日期（可选）"><input className="v-input" aria-label="财报日期" type="date" value={earningsDate} onChange={(event) => setEarningsDate(event.target.value)} /></Field>
        <Field label="风险窗口起始日（可选）"><input className="v-input" aria-label="风险窗口起始日" type="date" value={earningsRiskStartsAt} onChange={(event) => setEarningsRiskStartsAt(event.target.value)} /></Field>
      </div>
      <div className="v-preview">
        <span>1R 风险距离<strong>{valid ? formatMoney(risk) : '—'}</strong></span>
        <span>第一次兑现 · 2R<strong>{valid ? formatMoney(anchor + risk * 2) : '—'}</strong></span>
        <span>移动保护 · 4R<strong>{valid ? formatMoney(anchor + risk * 4) : '—'}</strong></span>
      </div>
      <p className="v-note">固定模板：2R 第一次兑现、3R 第二次兑现、4R 后由 Tracking 使用 EMA20 保护核心仓。财报日期和风险窗口必须同时填写。</p>
      <div className="v-dialog-actions">
        <button type="button" className="v-btn" onClick={onCancel}>取消</button>
        <button type="submit" className="v-btn v-btn-primary" disabled={!valid}>保存保护计划</button>
      </div>
    </form>
  </Dialog>
}
