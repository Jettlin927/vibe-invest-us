import { useMemo, useRef, useState, type CSSProperties } from 'react'

import { PriceChart } from '../components/charts.js'
import { Metric, StatusRow } from '../components/facts.js'
import { PageHead } from '../components/shell.js'
import { ResearchTimeline } from '../components/research-timeline.js'
import { Card, Chip, CountUp, EmptyState, Reveal } from '../components/ui.js'
import { asRecord, formatAnalysisDate, formatMaybeMoney, formatMaybeNumber, statusLabel } from '../lib/format.js'
import { buildMarks, valuationBand } from '../lib/chart-marks.js'
import type { OverviewProps, ResearchRecord } from '../types.js'

function formatObserved(value?: string) {
  if (!value) return "未提供"
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return value
  return new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(date)
}

export function Overview({ records, selected, positions, health, modelConfigured, onNavigate, onOpen, onLoadPreview }: OverviewProps) {
  // 时间轨预览：悬停/聚焦某个刻度时就地切到那一天的研判，移出后回到最新
  const [preview, setPreview] = useState<ResearchRecord | null>(null)
  const [previewPending, setPreviewPending] = useState(false)
  const cache = useRef(new Map<string, ResearchRecord>())
  const exitTimer = useRef<number | null>(null)

  function startPreview(id: string) {
    if (exitTimer.current !== null) { window.clearTimeout(exitTimer.current); exitTimer.current = null }
    if (id === selected?.id) { setPreview(null); setPreviewPending(false); return }
    const cached = cache.current.get(id)
    if (cached) { setPreview(cached); setPreviewPending(false); return }
    setPreviewPending(true)
    void onLoadPreview?.(id).then((record) => {
      if (!record) { setPreviewPending(false); return }
      cache.current.set(id, record)
      setPreview(record)
      setPreviewPending(false)
    })
  }

  function endPreview() {
    if (exitTimer.current !== null) window.clearTimeout(exitTimer.current)
    // 稍作延迟，避免在相邻刻度之间移动时闪烁
    exitTimer.current = window.setTimeout(() => { setPreview(null); setPreviewPending(false) }, 140)
  }

  const shown = preview ?? selected
  const isPreviewing = preview !== null && preview.id !== selected?.id
  const quote = shown?.facts.find((fact) => fact.type === 'quote')
  const indicator = asRecord(shown?.facts.find((fact) => fact.type === 'indicators')?.value)
  const capable = health?.status === 'ok' && modelConfigured
  const recent = records.slice(0, 5)
  const price = quote ? Number(quote.value) : null
  const judgments = (shown?.report?.keyJudgments ?? []).slice(0, 3)
  const marks = useMemo(() => buildMarks(shown?.facts ?? []), [shown])
  const band = useMemo(() => valuationBand(shown?.facts ?? []), [shown])
  const today = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }).format(new Date())

  return <>
    <PageHead
      eyebrow={`今日研判 · ${today}`}
      title="今天，先看重要的。"
      description="行情、新闻、估值和个人持仓汇入同一份可追溯的研究简报。"
    />

    <Reveal className="v-brief">
      <section className="v-brief-lead" aria-label="最新研判">
        {shown ? <>
          <header className="v-brief-meta">
            <span className="v-brief-symbol">{shown.symbol}</span>
            <Chip tone={shown.status === 'completed' ? 'ok' : shown.status === 'failed' ? 'danger' : 'default'}>{statusLabel(shown.status)}</Chip>
            <span className="v-muted">{formatAnalysisDate(shown.reportCreatedAt ?? shown.createdAt)}</span>
            {isPreviewing && <Chip tone="accent">预览 · 移开返回最新</Chip>}
            {previewPending && <span className="v-muted">读取中…</span>}
          </header>
          <h2 className="v-brief-headline">{shown.report?.title ?? '尚未生成报告标题'}</h2>
          <p className="v-brief-trend v-measure">{shown.report?.trend ?? '本次研究没有给出趋势判断。'}</p>
          {judgments.length > 0 && <ol className="v-brief-evidence">
            {judgments.map((judgment, index) => <li key={judgment.judgment}>
              <span className="v-brief-index" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
              <span className="v-clamp-2">{judgment.judgment}</span>
            </li>)}
          </ol>}
          <footer className="v-brief-actions">
            <button className="v-btn v-btn-primary" onClick={() => void onOpen(shown.id)}>{isPreviewing ? '打开这份研究' : '阅读完整简报'}</button>
            <button className="v-btn" onClick={() => onNavigate('research')}>全部 {records.length} 份研究</button>
          </footer>
        </> : <EmptyState
          title="还没有研究记录"
          hint="选择一只美股，生成第一份 1–4 周研究简报；行情、新闻、财报与估值会被冻结成可追溯的事实。"
          action={<button className="v-btn v-btn-primary" onClick={() => onNavigate('analysis')}>开始第一次分析</button>}
        />}
      </section>

      <Card className="v-brief-instrument" title="市场快照" description={shown ? `${shown.symbol} · 最近一次冻结的行情` : '等待第一份研究'}>
        {shown && quote ? <>
          <p className="v-brief-price">
            <span className="v-unit">US$</span><span className="v-figure">
              {price === null || !Number.isFinite(price) ? '—' : <CountUp value={price} format={(next) => next.toFixed(2)} />}
            </span>
          </p>
          <PriceChart facts={shown.facts} compact marks={marks} band={band} />
          {(marks.length > 0 || band) && <p className="v-chart-legend">
            {marks.some((mark) => mark.kind === 'event') && <span><i className="v-mark-event" aria-hidden="true" />公司事件 {marks.filter((mark) => mark.kind === 'event').length}</span>}
            {marks.some((mark) => mark.kind === 'news') && <span><i className="v-mark-news" aria-hidden="true" />新闻 {marks.filter((mark) => mark.kind === 'news').length}</span>}
            {band && <span><i className="v-mark-band" aria-hidden="true" />{band.label}</span>}
          </p>}
          <div className="v-metrics">
            <Metric label="MA 5" value={formatMaybeMoney(indicator.ma_5)} />
            <Metric label="MA 20" value={formatMaybeMoney(indicator.ma_20)} />
            <Metric label="RSI 14" value={formatMaybeNumber(indicator.rsi_14)} />
          </div>
          <dl className="v-brief-source">
            <div><dt>观测时间</dt><dd>{formatObserved(quote.observedAt)}</dd></div>
            <div><dt>来源</dt><dd>{quote.source || "未提供"}</dd></div>
            <div><dt>事实</dt><dd>{shown.facts.length} 条已冻结</dd></div>
          </dl>
        </> : <EmptyState title="暂无市场快照" hint="生成研究后，这里显示最近一次冻结的行情与技术指标。" />}
      </Card>
    </Reveal>

    <Reveal className="v-brief-strip" delay={60}>
      <p className="v-brief-stats">
        <span>研究档案 <strong className="v-figure">{records.length}</strong> 份</span>
        <span>手工持仓 <strong className="v-figure">{positions.length}</strong> 项</span>
        <span>实例 <strong className={capable ? 'v-up' : 'v-warn-text'}>{capable ? '正常' : '受限'}</strong></span>
        <span>最近标的 <strong className="v-figure">{selected?.symbol ?? '—'}</strong></span>
        <span>组合语境 <strong className="v-figure">{positions.length ? `${positions.length} 项` : '未纳入'}</strong></span>
      </p>
      <ResearchTimeline
        records={records}
        selectedId={shown?.id}
        onOpen={onOpen}
        onPreview={startPreview}
        onPreviewEnd={endPreview}
      />
    </Reveal>

    <Reveal className="v-overview" delay={120}>
      <Card
        title="研究档案"
        description={`共 ${records.length} 份，按最近更新排序`}
        flush
        actions={records.length > 0 ? <button className="v-btn v-btn-quiet v-btn-sm" onClick={() => onNavigate('research')}>全部记录</button> : undefined}
      >
        {recent.length ? <div className="v-list v-archive">
          {recent.map((record, index) => <button key={record.id} onClick={() => void onOpen(record.id)} style={{ '--v-i': index } as CSSProperties}>
            <span className="v-archive-index v-figure" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
            <span className="v-list-main">
              <strong>{record.symbol}</strong>
              <span className="v-truncate">{record.report?.title ?? '尚无报告标题'}</span>
            </span>
            <span className="v-list-meta">
              <Chip tone={record.status === 'completed' ? 'ok' : record.status === 'failed' ? 'danger' : 'default'}>{statusLabel(record.status)}</Chip>
              <small>{formatAnalysisDate(record.reportCreatedAt ?? record.createdAt)}</small>
            </span>
          </button>)}
        </div> : <EmptyState title="暂无研究记录" hint="完成一次分析后，这里会保留每份报告与它绑定的事实快照。" />}
      </Card>

      <div className="v-stack">
        <Card title="个人相关性" description={positions.length ? '组合语境已纳入研究' : '尚未录入持仓'}>
          <p className="v-overview-count v-figure">{positions.length}<span className="v-unit"> 项</span></p>
          <p className="v-muted">{positions.length
            ? '分析时会自动加入当前标的的成本与组合占比，报告中的个人影响段落依据这些数据。'
            : '录入持仓后，报告会给出与你成本相关的判断；当前报告属于公共市场分析。'}</p>
          <button className="v-btn" onClick={() => onNavigate('portfolio')}>管理持仓</button>
        </Card>

        <Card title="实例能力" description="只读自检，密钥不会返回浏览器">
          <StatusRow label="Analysis API" ready={health?.status === 'ok'} />
          <StatusRow label="金融数据" ready={health?.dependencies.financialData.status === 'ok'} />
          <StatusRow label="AI 模型" ready={modelConfigured} />
          {!modelConfigured && <p className="v-muted v-overview-hint">模型未配置时仍可创建研究记录，但不会生成 AI 结论。</p>}
        </Card>
      </div>
    </Reveal>
  </>
}
