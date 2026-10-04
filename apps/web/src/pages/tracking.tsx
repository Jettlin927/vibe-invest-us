import { useState } from 'react'

import type { TrackingTarget } from '@vibe-invest/contracts'

import { Banner, Card, Chip, EmptyState, Field, Skeleton, Stat, StatGrid } from '../components/ui.js'
import { PageHead } from '../components/shell.js'
import type { TrackingEvent, TrackingPageProps, TrackingResearchRecord, TrackingRun, TrackingRunDetail } from '../types.js'

// 追踪页：页头 + 4 项概览 KPI + 数据缺口详情 + 「自选清单 / 变化动态」双栏。
export function TrackingPage({
  overview, available, lastScan, loading, scanning, onWatch, onUnwatch, onScan, onAnalyze,
  researchRecords = [], onOpenResearch, researchBusy = false,
}: TrackingPageProps) {
  const [saving, setSaving] = useState(false)
  const watchlist = overview?.watchlist ?? []
  const targets = overview?.targets ?? []
  const events = overview?.events ?? []
  const active = scanning || overview?.activeScan?.status === 'running'
  const supported = available ?? (overview !== null)
  const resolvedScan = newerScan(lastScan, overview?.latestScan)
  const scanFailed = resolvedScan?.status === 'failed'
  const protectionFailed = resolvedScan?.error === 'profit_protection_evaluation_failed'
  const scanRunning = active || resolvedScan?.status === 'running'
  const gapCount = resolvedScan?.observations.filter(({ status }) => status === 'data_gap').length ?? 0
  const gapValue = !supported || !resolvedScan || scanFailed || scanRunning ? '—' : String(gapCount)
  const gapDescription = !supported
    ? '追踪服务不可用，完整性未知'
    : !resolvedScan ? '尚未扫描，完整性未知'
      : scanRunning ? '扫描中，完整性未知'
      : scanFailed ? `扫描失败：${resolvedScan.error ?? '未取得可比较数据'}`
        : protectionFailed ? '盈利保护更新失败'
        : gapCount ? '缺数不等于没有变化' : '最近扫描能力完整'
  const gapObservations = resolvedScan?.observations.filter(({ status }) => status === 'data_gap') ?? []
  const hasGapDetail = scanFailed || protectionFailed || gapObservations.length > 0
  const gapTone = scanFailed || protectionFailed ? 'danger' : gapCount ? 'warn' : 'ok'

  async function addWatch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return
    const form = event.currentTarget
    const data = new FormData(form)
    const symbol = String(data.get('symbol') ?? '').trim().toUpperCase()
    const note = String(data.get('note') ?? '').trim()
    if (!symbol) return
    setSaving(true)
    try {
      if (await onWatch(symbol, note)) form.reset()
    } finally { setSaving(false) }
  }

  return <div className="v-tracking" role="region" aria-label="股票追踪">
    <PageHead
      eyebrow="WATCHLIST TRACKING"
      title="追踪真正发生的变化"
      description="先用确定性规则筛出技术面、基本面与消息面的新变化，再决定是否交给 AI 深入研究。"
      actions={<>
        <Chip tone={supported ? 'ok' : 'warn'}>{supported ? '追踪服务可用' : '追踪服务不可用'}</Chip>
        <button
          type="button"
          className="v-btn v-btn-primary"
          onClick={() => void onScan()}
          disabled={active || loading || !supported}
        >{active ? '扫描中…' : '立即扫描'}</button>
      </>}
    />

    <StatGrid label="追踪概览">
      <Stat label="追踪标的" value={targets.length} note="自选与持仓去重并集" />
      <Stat label="待看变化" value={events.length} note="只展示跨基线的新事件" />
      <Stat
        label="数据缺口"
        value={gapValue}
        note={gapDescription}
        tone={!supported || !resolvedScan || scanRunning ? null : scanFailed || protectionFailed || gapCount ? -1 : 0}
      />
      <Stat
        label="最近扫描"
        value={scanStatus(resolvedScan, overview?.activeScan)}
        note={resolvedScan?.completedAt ? formatTime(resolvedScan.completedAt) : active ? '正在取得最新事实' : '尚未扫描'}
      />
    </StatGrid>

    {loading && <Card title="正在读取追踪数据" description="首次扫描只建立基线，不产生变化提醒。">
      <Skeleton rows={4} label="正在读取追踪数据" />
    </Card>}

    {!loading && hasGapDetail && <section className="v-tracking-gaps" role="region" aria-label="数据缺口详情">
      <Banner
        tone={gapTone === 'ok' ? 'info' : gapTone}
        action={<Chip tone={scanFailed || protectionFailed ? 'danger' : 'warn'}>{gapObservations.length} 项能力缺数</Chip>}
      >
        {scanFailed ? '最近扫描失败' : protectionFailed
          ? '盈利保护更新失败' : '以下能力没有取得可比较数据'}
      </Banner>
      {protectionFailed && <p className="v-tracking-gap-note">行情扫描结果已保留，但盈利保护状态和提醒未更新。</p>}
      {scanFailed && gapObservations.length === 0
        && <p className="v-tracking-gap-note">{resolvedScan?.error ?? '未取得任何有效观测'}</p>}
      {gapObservations.length > 0 && <ul className="v-gap-list">
        {gapObservations.map((observation) => <li key={observation.id}>
          <div>
            <strong>{observation.symbol}</strong>
            <Chip tone="warn">{capabilityLabel(observation.capability)}</Chip>
          </div>
          <p>{gapReason(observation.payload)}</p>
        </li>)}
      </ul>}
    </section>}

    <div className="v-split">
      <Card
        className="v-panel"
        title="你主动关注的标的"
        description={`${watchlist.length} 只自选 · 与持仓去重后共 ${targets.length} 个追踪标的`}
      >
        <form className="v-watch-add" onSubmit={(event) => void addWatch(event)}>
          <Field label="股票代码">
            <input className="v-input" name="symbol" aria-label="新增自选股票代码" placeholder="NVDA" required autoComplete="off" />
          </Field>
          <Field label="备注">
            <input className="v-input" name="note" aria-label="自选备注" placeholder="为什么关注它？" autoComplete="off" />
          </Field>
          <button type="submit" className="v-btn v-btn-primary" disabled={saving}>{saving ? '保存中…' : '加入自选'}</button>
        </form>

        {loading
          ? <Skeleton rows={3} label="正在读取自选清单" />
          : targets.length
            ? <ul className="v-watch-list">{targets.map((target) => <WatchRow
              key={target.symbol}
              target={target}
              note={watchlist.find(({ symbol }) => symbol === target.symbol)?.note}
              watched={watchlist.some(({ symbol }) => symbol === target.symbol)}
              onUnwatch={onUnwatch}
            />)}</ul>
            : <EmptyState
              title="还没有追踪标的"
              hint="加入一只自选，或先在「我的持仓」记录实际持仓；持仓会自动纳入追踪。"
            />}
      </Card>

      <Card
        className="v-panel v-feed"
        title="为什么值得看"
        description="按事实时间排序，只列出相对上次成功扫描的新变化；是否影响原判断仍需结合资料核实"
        actions={<Chip>{events.length} 条变化</Chip>}
      >
        <div className="v-feed-body" role="region" aria-label="追踪动态">
          {events.length
            ? <ol className="v-rail-list">
              {events.map((event) => <li key={event.id}>
                <span className={`v-rail-node is-${event.severity}`} aria-hidden="true" />
                <time className="v-rail-time" dateTime={event.occurredAt}>{formatTime(event.occurredAt)}</time>
                <TrackingEventCard
                  event={event}
              target={targets.find((item) => item.symbol === event.symbol)}
              records={researchRecords
                .filter((item) => item.symbol === event.symbol && item.report?.title)
                .sort((a, b) => (b.reportCreatedAt ?? b.createdAt ?? '').localeCompare(a.reportCreatedAt ?? a.createdAt ?? ''))}
                  onAnalyze={onAnalyze}
                  onOpenResearch={onOpenResearch}
                  researchBusy={researchBusy}
                />
              </li>)}
            </ol>
            : <EmptyState
              title="还没有新的变化"
              hint="第一次扫描只建立基线；之后相同事实不会重复提醒。"
              action={<button type="button" className="v-btn v-btn-quiet" disabled={active || !supported} onClick={() => void onScan()}>
                {active ? '扫描中…' : '立即扫描建立基线'}
              </button>}
            />}
        </div>
      </Card>
    </div>
  </div>
}

function WatchRow({ target, note, watched, onUnwatch }: {
  target: TrackingTarget
  note?: string
  watched: boolean
  onUnwatch: (symbol: string) => Promise<void>
}) {
  return <li className="v-watch-row">
    <div className="v-watch-row-head">
      <strong>{target.symbol}</strong>
      <span className="v-watch-tags">
        {target.sources.map((source) => <Chip key={source} tone={source === 'position' ? 'accent' : 'default'}>
          {source === 'watchlist' ? '自选' : '持仓'}
        </Chip>)}
      </span>
    </div>
    <p className="v-watch-note">{note || (target.sources.includes('position') ? '当前持仓自动纳入追踪' : '等待下一次变化')}</p>
    {watched && <button
      type="button"
      className="v-btn v-btn-quiet v-btn-sm"
      aria-label={`移除自选 ${target.symbol}`}
      onClick={() => void onUnwatch(target.symbol)}
    >移除自选</button>}
  </li>
}

function TrackingEventCard({ event, target, records, onAnalyze, onOpenResearch, researchBusy }: {
  researchBusy: boolean
  event: TrackingEvent
  target?: TrackingTarget
  records: TrackingResearchRecord[]
  onAnalyze: (event: TrackingEvent, researchId?: string) => Promise<void>
  onOpenResearch?: (id: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const selected = selectedId === null ? records[0] : records.find((item) => item.id === selectedId)
  async function act(action: () => Promise<void>) {
    if (busy) return
    setBusy(true); setError('')
    try { await action() } catch { setError('研究资料读取失败，请重试；尚未发起研究。') }
    finally { setBusy(false) }
  }
  const headlineOnly = ['news_title', 'news.headline'].includes(event.kind)
  return <article className={`v-event is-${event.severity}`}>
    <header className="v-event-head">
      <span className="v-event-symbol">{event.symbol}</span>
      <Chip tone={event.severity === 'critical' ? 'danger' : event.severity === 'warning' ? 'warn' : 'default'}>
        {capabilityLabel(event.capability)} · {severityLabel(event.severity)}
      </Chip>
      {headlineOnly && <Chip tone="warn">待核实线索</Chip>}
    </header>
    <div className="v-event-body">
      <h3>{eventTitle(event)}</h3>
      <p>{eventSummary(event)}</p>
    </div>
    <p className="v-event-rel">
      {target?.sources.includes('position') ? '与你的持仓相关' : target?.sources.includes('watchlist') ? '来自你的自选关注' : '历史追踪标的'}
      {' · '}
      {records.length ? `${records.length} 份已有研究可对照` : '尚无可对照的研究报告'}
    </p>
    <button
      type="button"
      className="v-btn v-btn-quiet v-btn-sm"
      aria-expanded={open}
      aria-controls={`tracking-detail-${event.id}`}
      onClick={() => setOpen(!open)}
    >{open ? '收起变化详情' : '查看变化详情'}</button>
    <div id={`tracking-detail-${event.id}`} hidden={!open} className="v-event-detail">
      {headlineOnly && <p>目前只有标题线索，正文及其对判断的影响尚未核实。</p>}
      <dl className="v-event-meta">
        <div><dt>事实时间</dt><dd>{formatTime(event.occurredAt)}</dd></div>
        <div><dt>发现时间</dt><dd>{formatTime(event.createdAt)}</dd></div>
        <div><dt>比较基线</dt><dd>上次成功扫描（当前事件未提供基线时间）</dd></div>
      </dl>
      <EventEvidence event={event} />
      {records.length > 0 && <Field label="对照已有研究">
        <select
          className="v-select"
          aria-label={`对照研究 ${event.symbol}`}
          value={selected?.id ?? ''}
          onChange={(changeEvent) => setSelectedId(changeEvent.target.value)}
          disabled={busy}
        >
          <option value="">不带入旧报告</option>
          {records.map((item) => <option key={item.id} value={item.id}>
            {item.report?.title} · {item.reportCreatedAt || item.createdAt ? formatTime(item.reportCreatedAt ?? item.createdAt ?? '') : '时间未知'}
          </option>)}
        </select>
      </Field>}
      <footer className="v-event-actions">
        {selected && onOpenResearch && <button
          type="button"
          className="v-btn v-btn-quiet"
          disabled={busy}
          aria-label={`查看已有研究 ${event.symbol}`}
          onClick={() => void act(() => onOpenResearch(selected.id))}
        >查看已有研究</button>}
        <button
          type="button"
          className="v-btn v-btn-primary"
          disabled={busy || researchBusy}
          aria-label={`围绕此变化研究 ${event.symbol}`}
          onClick={() => void act(() => onAnalyze(event, selected?.id))}
        >{busy ? '读取中…' : '围绕此变化研究'}</button>
      </footer>
      {researchBusy && <small className="v-event-hint">研究对话仍在运行，请先返回研究对话等待完成或停止。</small>}
      {error && <Banner action={<button type="button" className="v-btn v-btn-sm v-btn-quiet" onClick={() => setError('')}>知道了</button>}>{error}</Banner>}
    </div>
  </article>
}

function EventEvidence({ event }: { event: TrackingEvent }) {
  const direct = record(event.payload.evidence)
  const fact = record(event.payload.fact)
  const evidence = Object.keys(direct).length ? direct : fact
  const source = typeof evidence.source === 'string' ? evidence.source : null
  const fetchedAt = typeof evidence.fetchedAt === 'string' ? evidence.fetchedAt : null
  const reference = typeof evidence.sourceReference === 'string'
    && /^https?:\/\//.test(evidence.sourceReference) ? evidence.sourceReference : null
  if (!source && !fetchedAt && !reference) return null
  return <p className="v-event-evidence">
    <span>{source ?? 'source'}</span>
    {fetchedAt ? ` · 取得 ${formatTime(fetchedAt)}` : ''}
    {reference && <> · <a href={reference} target="_blank" rel="noreferrer">打开来源</a></>}
  </p>
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/* 与 lib/tracking.ts 中的纯展示 helper 同源；页面只负责渲染，不改写这些判定。 */
function scanStatus(lastScan: TrackingRunDetail | null | undefined, active: TrackingRun | null | undefined) {
  if (active?.status === 'running') return '进行中'
  if (!lastScan) return '未开始'
  return ({ completed: '已完成', partial: '部分完成', failed: '失败', running: '进行中' } as const)[lastScan.status]
}

function newerScan(
  local: TrackingRunDetail | null | undefined, persisted: TrackingRunDetail | null | undefined,
) {
  if (!local) return persisted ?? null
  if (!persisted) return local
  return persisted.startedAt > local.startedAt ? persisted : local
}

function capabilityLabel(capability: TrackingEvent['capability']) {
  return ({ technical: '技术面', fundamental: '基本面', news: '消息面' } as const)[capability]
}

function severityLabel(severity: TrackingEvent['severity']) {
  return ({ info: '信息', warning: '注意', critical: '重要' } as const)[severity]
}

function eventTitle(event: TrackingEvent) {
  const payload = event.payload
  if (['ma_cross', 'technical.ma_cross'].includes(event.kind)) return payload.direction === 'bullish' ? '均线结构转强' : '均线结构转弱'
  if (['rsi_zone', 'technical.rsi_zone'].includes(event.kind)) return `RSI 进入${zoneLabel(event.payload)}区间`
  if (['volume_spike', 'technical.volume_spike'].includes(event.kind)) return '成交量明显放大'
  if (['price_move', 'market.price_move'].includes(event.kind)) return '价格相对上次扫描显著变化'
  if (['financial_period', 'fundamental.new_period'].includes(event.kind)) return '出现新的财务报告期'
  if (['financial_quality_flag', 'fundamental.quality_flag'].includes(event.kind)) return '新增财务质量警示'
  if (['official_event', 'news.official_event'].includes(event.kind)) return '出现新的官方公司事件'
  if (['news_title', 'news.headline'].includes(event.kind)) return '出现新的标题级消息线索'
  return '检测到新的可验证变化'
}

function eventSummary(event: TrackingEvent) {
  const payload = event.payload
  if (['ma_cross', 'technical.ma_cross'].includes(event.kind)) {
    const previous = record(payload.previous), current = record(payload.current)
    return `MA5 ${number(previous.ma5 ?? payload.previousMa5)} → ${number(current.ma5 ?? payload.currentMa5)}；MA20 ${number(previous.ma20 ?? payload.previousMa20)} → ${number(current.ma20 ?? payload.currentMa20)}。`
  }
  if (['price_move', 'market.price_move'].includes(event.kind)) {
    return `价格 ${money(payload.previous ?? payload.previousPrice)} → ${money(payload.current ?? payload.currentPrice)}，相对上次成功扫描变化 ${percent(payload.change ?? payload.changePct)}。`
  }
  if (['financial_period', 'fundamental.new_period'].includes(event.kind)) return `财期 ${String(payload.previous ?? '未提供')} → ${String(payload.current ?? payload.currentPeriod ?? payload.latestPeriod ?? '未知')}。`
  if (['official_event', 'news.official_event', 'news_title', 'news.headline'].includes(event.kind)) {
    const fact = record(payload.fact), value = record(fact.value)
    return String(value.title ?? value.eventType ?? payload.title ?? payload.eventType ?? '标题未提供，请展开详情核对来源。')
  }
  if (['rsi_zone', 'technical.rsi_zone'].includes(event.kind)) return `RSI ${number(record(payload.previous).value)} → ${number(record(payload.current).value)}，进入${zoneLabel(payload)}区间。`
  if (['volume_spike', 'technical.volume_spike'].includes(event.kind)) return `5 日 / 20 日均量比 ${number(payload.previous)} → ${number(payload.current)}，触发阈值 ${number(payload.threshold)}。`
  if (['financial_quality_flag', 'fundamental.quality_flag'].includes(event.kind)) {
    const flag = record(payload.flag)
    return `${String(flag.summary ?? flag.message ?? flag.flag_type ?? flag.flagType ?? '新增财务质量警示')} · ${String(flag.period ?? '财期未提供')}`
  }
  return '已记录变化，但当前资料未提供可展示的比较值，请先核对来源。'
}

function number(value: unknown) { return typeof value === 'number' ? value.toFixed(2) : '—' }
function money(value: unknown) { return typeof value === 'number' ? `US$${value.toFixed(2)}` : '—' }
function percent(value: unknown) { return typeof value === 'number' ? `${(value * 100).toFixed(1)}%` : '—' }

function zoneLabel(payload: Record<string, unknown>) {
  const zone = String(record(payload.current).zone ?? payload.zone ?? '新')
  return ({ overbought: '超买', oversold: '超卖', neutral: '中性' } as Record<string, string>)[zone] ?? zone
}

function gapReason(payload: Record<string, unknown>) {
  const gaps = Array.isArray(payload.gaps) ? payload.gaps : []
  const reasons = gaps.flatMap((gap) => {
    const item = record(gap)
    return typeof item.reason === 'string'
      ? [`${String(item.source ?? 'source')}: ${item.reason}`] : []
  })
  return reasons.join('；') || 'source_unavailable'
}

function formatTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? value : new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(date)
}

// 追踪页改造期间仍需导出：app.tsx 用它把变化事件转成研究问题。
export { trackingResearchQuestion } from '../lib/tracking.js'
