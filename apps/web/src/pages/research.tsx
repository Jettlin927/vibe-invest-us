/* 研究记录页：左「研究记录列表」+ 中「研究 / 轨迹」双 tab + 右「研究辅助信息」。
   报告正文走 .v-read 衬线阅读面（16px），标签与元信息保持 11—13px UI 字号。 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { isMemoReportV2, isTerminalAgentExecutionStatus, type MemoReportV2 } from '@vibe-invest/contracts'

import { productApi } from '../api/client.js'
import { PriceChart, ValuationView } from '../components/charts.js'
import { ReportOutline } from '../components/report-outline.js'
import { buildMarks, valuationBand } from '../lib/chart-marks.js'
import { FactCard, capabilityName } from '../components/facts.js'
import { PageHead } from '../components/shell.js'
import { Banner, Card, Chip, EmptyState, Field, Metrics, Skeleton, TabPanel, Tabs } from '../components/ui.js'
import { projectChatMessages } from '../lib/chat.js'
import {
  asRecord, confidenceLabel, directionLabel, factHeadline, factLabel, formatAnalysisDate,
  formatMaybeMoney, formatMaybeNumber, formatMoney, formatPercent, formatTime, friendlyError, safeReference, statusLabel,
  trendVerdict,
} from '../lib/format.js'
import type { Fact, ResearchPageProps, ResearchRecord, ResearchSummary } from '../types.js'
import { horizonLabels } from './analysis.js'
import { ResearchTraceView, mainTrace, specialistLabel, traceTone, type SpecialistAgent } from './trace.js'

/** 确定性估值的 value 结构比通用事实复杂，单独翻成一句人话。 */
function valuationSentence(fact: Fact) {
  const value = asRecord(fact.value)
  const range = asRecord(value.range)
  const target = typeof value.targetPrice === 'number' ? ` · 目标 ${formatMoney(value.targetPrice)}` : ''
  const band = typeof range.low === 'number' && typeof range.high === 'number'
    ? ` · 区间 ${formatMoney(Number(range.low))} – ${formatMoney(Number(range.high))}` : ''
  return `${String(value.method ?? '估值')} · 倍数 ${formatMaybeNumber(value.multiple)}${target}${band}`
}

function isReportOlderThan(createdAt: string | null | undefined, freshnessDays: number) {
  if (!createdAt) return false
  const createdTime = Date.parse(createdAt)
  return Number.isFinite(createdTime) && Date.now() - createdTime > freshnessDays * 86_400_000
}

const financialQualityLabels: Record<string, string> = {
  diluted_share_count_increase: '稀释股数增加',
  inventory_outpaces_revenue: '存货增速超过营收',
  operating_margin_improvement: '经营利润率改善',
  operating_margin_deterioration: '经营利润率恶化',
  receivables_outpace_revenue: '应收增速超过营收',
  negative_operating_cash_flow: '经营现金流为负',
}

/* ---------- 列表 ---------- */

function ResearchIndex({ records, activeId, pendingId, pending, onOpen }: {
  records: ResearchSummary[]
  activeId?: string
  pendingId: string | null
  pending: boolean
  onOpen: (id: string) => void
}) {
  const activeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!activeId || typeof window.matchMedia !== 'function') return
    // 窄屏列表是横向滚动条：切换记录后把当前项带回视野。
    if (!window.matchMedia('(max-width: 900px)').matches) return
    activeRef.current?.scrollIntoView?.({ block: 'nearest', inline: 'center' })
  }, [activeId])
  return <Card flush className="rs-index">
    <div className="rs-index-head">
      <p className="v-eyebrow">全部记录 · {records.length}</p>
      <h2>研究记录列表</h2>
    </div>
    <div className="rs-index-body">
      {(pending && !records.length)
        ? <div className="rs-index-skeleton"><Skeleton rows={4} label="正在读取研究记录" /></div>
        : !records.length
          ? <EmptyState
            title="还没有研究记录"
            hint="在「新建分析」里输入标的开始第一次研究，报告会自动归档到这里。"
          />
          : <div className="rs-index-list">
            {records.map((item) => {
              const active = item.id === activeId
              return <button
                key={item.id}
                type="button"
                ref={active ? activeRef : undefined}
                className={`rs-index-item${active ? ' is-active' : ''}${pendingId === item.id ? ' is-pending' : ''}`}
                aria-current={active ? 'true' : undefined}
                onClick={() => onOpen(item.id)}
              >
                <span className="rs-index-line">
                  <strong>{item.symbol}</strong>
                  <Chip tone={traceTone(item.status)}>{statusLabel(item.status)}</Chip>
                </span>
                <span className="rs-index-title">{item.report?.title ?? '尚无报告正文，可继续追问'}</span>
                <span className="rs-index-meta">
                  <time>{formatAnalysisDate(item.reportCreatedAt ?? item.createdAt)}</time>
                  {item.starred && <span className="rs-index-star">已标记</span>}
                </span>
              </button>
            })}
          </div>}
    </div>
  </Card>
}

/* ---------- 报告零件 ---------- */

function ReportBlock({ number, title, children }: { number: string; title: string; children: ReactNode }) {
  return <section className="rs-block" data-outline={`${number} ${title}`}>
    <header className="rs-block-head">
      <span className="rs-block-number" aria-hidden="true">{number}</span>
      <h3>{title}</h3>
    </header>
    <div className="rs-block-body">{children}</div>
  </section>
}

function BulletList({ values }: { values: string[] }) {
  return <ul className="rs-bullets">{values.map((value, index) => <li key={index}>{value}</li>)}</ul>
}

/** 证据卡：常规事实直接用共享 FactCard，确定性估值补一句可读结论。 */
function EvidenceCard({ fact }: { fact: Fact }) {
  if (fact.type === 'deterministic_valuation') {
    return <div className="v-fact rs-fact">
      <span className="v-chip">{factLabel(fact.type)}</span>
      <strong>{valuationSentence(fact)}</strong>
      <small>{fact.source} · 事实时间 {formatTime(fact.observedAt)}</small>
      <details className="v-fact-details">
        <summary>完整数据</summary>
        <pre>{JSON.stringify(fact.value, null, 2)}</pre>
      </details>
    </div>
  }
  return <div className="rs-fact"><FactCard fact={fact} /></div>
}

function QualityFlags({ facts }: { facts: Fact[] }) {
  return <div className="rs-prose v-read"><ul className="rs-bullets">
    {facts.map((fact) => {
      const value = asRecord(fact.value)
      const label = financialQualityLabels[String(value.flagType)] ?? String(value.flagType ?? '财务质量警示')
      return <li key={fact.id}>{label}{value.period ? ` · ${value.period}` : ''}</li>
    })}
  </ul></div>
}

function AssistantMarkdown({ text }: { text: string }) {
  return <div className="markdown-body v-read"><ReactMarkdown
    skipHtml
    remarkPlugins={[remarkGfm]}
    components={{
      img: ({ alt }) => <span>{alt ?? ''}</span>,
      table: ({ children }) => <div className="markdown-table-scroll" role="region" aria-label="表格，可横向滚动" tabIndex={0}><table>{children}</table></div>,
    }}
  >{text}</ReactMarkdown></div>
}

function SupplementalFinancials({ facts }: { facts: Fact[] }) {
  const fact = facts.find(({ type }) => type === 'supplemental_financial')
  if (!fact) return null
  const disclosure = asRecord(fact.value)
  const names: Record<string, string> = { revenue: '营业收入', gross_profit: '毛利润', operating_income: '营业利润',
    net_income: '净利润', eps_diluted: '摊薄每股收益' }
  const metrics = Array.isArray(disclosure.metrics) ? disclosure.metrics.map(asRecord).flatMap(({ metric, unit, value }) => (
    typeof metric === 'string' && Object.hasOwn(names, metric) && typeof value === 'number' && Number.isFinite(value)
      ? [{ label: names[metric]!, value: unit === 'USD/share'
          ? formatMoney(value) : (value / 100_000_000).toLocaleString('zh-CN', { maximumFractionDigits: 2 }) + ' 亿美元' }]
      : []
  )) : []
  if (!metrics.length) return null
  const source = safeReference(fact.sourceReference)
  const notice = typeof disclosure.noticeReference === 'string' ? safeReference(disclosure.noticeReference) : undefined
  return <section className="memo-section" aria-label="SEC 补充财务披露">
    <h3>SEC 补充财务披露</h3>
    <p className="rs-muted">{String(disclosure.period ?? '')} · 截至 {fact.observedAt} · 单季 US GAAP · 未审计</p>
    <Metrics items={metrics} />
    {typeof disclosure.formalThrough === 'string' && <p className="rs-muted">正式财务序列及现有 TTM 计算截至 {disclosure.formalThrough}。</p>}
    <p className="rs-muted">
      {source && <a href={source} target="_blank" rel="noreferrer">{String(disclosure.filedAt ?? '')} 的 8-K 附件 99.3</a>}
      {source && notice && ' · '}
      {notice && <a href={notice} target="_blank" rel="noreferrer">10-Q 延期与内控说明</a>}
    </p>
  </section>
}

function MemoBody({ memo, facts, gaps, onCite, citeNumber }: {
  memo: MemoReportV2; facts: Fact[]; gaps: NonNullable<ResearchRecord['gaps']>
  onCite: (id: string) => void; citeNumber: (id: string) => number
}) {
  const summary = memo.executiveSummary
  const regularClose = facts.find(({ type }) => type === 'regular_close')
  const afterHoursTrade = facts.filter(({ type, marketSession }) => type === 'quote' && marketSession === 'after_hours')
    .sort((left, right) => right.observedAt.localeCompare(left.observedAt))[0]
  const stale = gaps.find(({ reason }) => reason === 'stale_period')?.details
  const invalid = gaps.filter(({ capability }) => capability === 'report_validation')
  const cite = (evidence: string[]) => evidence.map((id) => <button key={id} className="rs-cite"
    type="button" aria-label={'查看证据 ' + citeNumber(id)} onClick={() => onCite(id)}>{citeNumber(id)}</button>)
  const groups = [{ title: '多头依据', points: memo.bullCase }, { title: '空头依据', points: memo.bearCase }]
  const valuation = memo.valuationAndTechnicals
  const price = (amount: number | null) => amount === null ? '—' : formatMoney(amount)
  return <>
    {typeof stale?.standardizedThrough === 'string' && typeof stale.reportedThrough === 'string'
      && <Banner tone="warn">财务数据截至 {stale.standardizedThrough}，公司已披露更新期间 {stale.reportedThrough}。</Banner>}
    {!!invalid.length && <Banner tone="warn">部分判断因证据不足已移除。</Banner>}
    <p className="rs-prose v-read">{summary.verdict}</p>
    <Metrics items={[
      { label: '现价', value: price(summary.currentPrice) },
      ...(typeof regularClose?.value === 'number' ? [{ label: 'SIP 正常收盘', value: price(regularClose.value) }] : []),
      ...(typeof afterHoursTrade?.value === 'number' ? [{ label: '盘后成交', value: price(afterHoursTrade.value) }] : []),
      { label: '支撑', value: price(summary.supportLevel) },
      { label: '阻力', value: price(summary.resistanceLevel) },
      { label: '估值区间', value: summary.valuationRange ? [summary.valuationRange.low, summary.valuationRange.high].map(price).join(' – ') : '—' },
    ]} />
    {(regularClose || afterHoursTrade) && <p className="rs-muted">
      {[regularClose && ('正常收盘 ' + formatTime(regularClose.observedAt) + ' · ' + regularClose.source),
        afterHoursTrade && ('盘后成交 ' + formatTime(afterHoursTrade.observedAt) + ' · ' + afterHoursTrade.source)]
        .filter(Boolean).join('　')}
    </p>}
    {memo.focusPrompt && <p className="rs-muted">关注重点 · {memo.focusPrompt}</p>}
    <SupplementalFinancials facts={facts} />
    {!!memo.coreThesis.length && <section className="memo-section"><h3>核心论点</h3>
      <div className="rs-prose v-read">{memo.coreThesis.map((item, index) => <p key={index}>{item}</p>)}</div>
    </section>}
    {!!memo.catalysts.length && <section className="memo-section"><h3>近期催化</h3>
      <ol>{memo.catalysts.map((row, index) => <li key={index}><b>{row.window}</b> {row.event} {cite(row.evidence)}
        {row.impact && <p className="rs-prose">{row.impact}</p>}</li>)}</ol>
    </section>}
    {(memo.bullCase.length > 0 || memo.bearCase.length > 0) && <section className="memo-section memo-cases">
      {groups.map(({ title, points }) => <section key={title}><h3>{title}</h3>
        {points.length ? <ul>{points.map((row, index) => <li key={index}>{row.point} {cite(row.evidence)}</li>)}</ul>
          : <p className="rs-muted">暂无可核实依据</p>}
      </section>)}
    </section>}
    <section className="memo-section"><h3>估值与量价结构</h3>
      <PriceChart facts={facts} marks={buildMarks(facts)} band={valuationBand(facts)} />
      {valuation.valuationSummary && <p className="rs-prose v-read">{valuation.valuationSummary}</p>}
      {valuation.technicalSummary && <p className="rs-prose v-read">{valuation.technicalSummary}</p>}
      {valuation.targetPrice ? <p>{valuation.targetPrice.method} · {[valuation.targetPrice.range.low, valuation.targetPrice.range.high].map(price).join(' – ')}
        {cite(valuation.targetPrice.evidence)}</p> : <p className="rs-muted">暂无经核验的目标价</p>}
    </section>
    {!!memo.scenarios.length && <section className="memo-section"><h3>情景推演</h3><div className="rs-scenarios">
      {memo.scenarios.map((scenario, index) => <section key={index} className="rs-scenario">
        <strong>{scenario.name}</strong><p>{scenario.condition}</p><p>{scenario.outcome}</p>
      </section>)}
    </div></section>}
    {!!memo.invalidationConditions.length && <section className="memo-section"><h3>失效条件</h3><BulletList values={memo.invalidationConditions} /></section>}
    {memo.positionPlaybook && <section className="memo-section memo-position"><h3>持仓剧本</h3>
      <p>{memo.positionPlaybook.personalImpact}</p><p>{memo.positionPlaybook.actionPlan}</p>
      <p>{memo.positionPlaybook.conditionalSuggestion}</p>
    </section>}
    {memo.criticReview && <details className="rs-evidence"><summary>反方审稿交锋 · {memo.criticReview.exchanges.length} 条</summary>
      <section className="memo-section"><p>{memo.criticReview.summary}</p><ol>
        {memo.criticReview.exchanges.map((row, index) => <li key={index}>
          <Chip tone={row.severity === 'high' ? 'warn' : undefined}>{({ high: '高', medium: '中', low: '低' })[row.severity]}</Chip>
          <p>{row.challenge} {cite(row.evidence)}</p>
          <p>{({ accepted: '采纳', partially_accepted: '部分采纳', rebutted: '反驳' })[row.disposition]} · {row.response}</p>
        </li>)}
      </ol></section>
    </details>}
    {(memo.limitations.length > 0 || invalid.length > 0) && <details className="rs-evidence">
      <summary>数据与分析限制</summary><section className="memo-section">
      <BulletList values={memo.limitations} />
      <ul>{invalid.map((gap, index) => <li key={index}>{gap.path} · {gap.reason === 'unsupported_numeric_claim' ? '数字无法核验' : '判断需要补证'}</li>)}</ul>
      </section>
    </details>}
  </>
}

/* ---------- 报告 ---------- */

/** 限制条目里常见「机器字段: 说明」结构：字段名映射成人话，原文留在 title 里。 */
const LIMITATION_LABELS: Record<string, string> = {
  revenue_yoy_scope: '收入同比口径',
  inventory_yoy: '存货同比',
  'p/fcf_margin_definition': '自由现金流利润率口径',
  report_freshness: '报告时效',
  targetPrice: '目标价字段',
  'target_price': '目标价字段',
  unavailable: '能力不可用',
  'not_implemented': '方法未实现',
  unsupported_industry: '行业方法未覆盖',
  'evidence_gap': '证据缺口',
  'data_gap': '数据缺口',
}

function parseLimitation(value: string) {
  const match = value.match(/^([A-Za-z][A-Za-z0-9_./-]{2,40})s*[:：]s*(.+)$/)
  if (!match) return { key: null as string | null, text: value }
  return { key: match[1]!, text: match[2]! }
}

function ResearchReport({ record, onUpdate, onDelete, deleting, onResume, onFollowUp, onReanalyze, freshnessDays }: {
  record: ResearchRecord | null
  onUpdate: (event: FormEvent<HTMLFormElement>) => Promise<void>
  onDelete: () => Promise<void>
  deleting: boolean
  onResume: () => Promise<void>
  onFollowUp: (event: FormEvent<HTMLFormElement>) => Promise<void>
  onReanalyze: () => Promise<void>
  freshnessDays: number | null
}) {
  const evidencePrefix = useId()
  const [evidenceOpen, setEvidenceOpen] = useState(false)
  const [evidenceTarget, setEvidenceTarget] = useState<string | null>(null)
  const [conversationOpen, setConversationOpen] = useState(false)
  function focusReportElement(id: string) {
    document.getElementById(id)?.focus()
    document.getElementById(id)?.scrollIntoView?.({ block: 'center' })
  }
  function focusEvidence(id: string) {
    if (evidenceOpen) focusReportElement(id)
    else { setEvidenceOpen(true); setEvidenceTarget(id) }
  }
  useEffect(() => {
    if (evidenceOpen && evidenceTarget) focusReportElement(evidenceTarget)
  }, [evidenceOpen, evidenceTarget])
  useEffect(() => { setEvidenceOpen(false); setEvidenceTarget(null); setConversationOpen(false) }, [record?.id])
  const latestBaseVersion = record?.selectedReportVersion?.version ?? record?.reportVersions?.at(-1)?.version ?? null
  const [selectedBaseVersion, setSelectedBaseVersion] = useState<number | null>(latestBaseVersion)
  useEffect(() => { setSelectedBaseVersion(latestBaseVersion) }, [record?.id, latestBaseVersion])
  if (!record) {
    return <Card className="rs-placeholder">
      <EmptyState
        title="选择一条研究记录开始阅读"
        hint="左列按时间列出本实例的全部研究；选中后这里会显示判断、情景、证据引用与追问入口。"
      />
    </Card>
  }
  const facts = new Map(record.facts.map((fact) => [fact.id, fact]))
  const report = record.report
  const memo = isMemoReportV2(report) ? report : null
  const evidenceIds = [...new Set([
    ...(report?.keyJudgments ?? []).flatMap((item) => item.evidence),
    ...(report?.supportingEvidence ?? []), ...(report?.contraryEvidence ?? []),
    ...[...(memo?.bullCase ?? []), ...(memo?.bearCase ?? []), ...(memo?.catalysts ?? []),
      ...(memo?.criticReview?.exchanges ?? [])].flatMap(({ evidence }) => evidence),
  ])]
  const quoteFact = record.facts.find((fact) => fact.type === 'quote')
  const indicatorFact = record.facts.find((fact) => fact.type === 'indicators')
  const indicator = asRecord(indicatorFact?.value)
  const valuationFact = record.facts.find((fact) => fact.type === 'valuation')
  const deterministicValuations = record.facts.filter((fact) => fact.type === 'deterministic_valuation').slice(0, 3)
  const qualityFlags = record.facts.filter((fact) => fact.type === 'financial_quality_flag').slice(0, 4)
  const selectedVersion = record.reportVersions?.find(({ version }) => version === selectedBaseVersion)
  const stale = freshnessDays !== null && isReportOlderThan(
    selectedVersion?.createdAt ?? record.reportCreatedAt, freshnessDays,
  )
  const conversation = projectChatMessages(record.messages ?? record.mainAgent?.events ?? [])
  const conversationLong = conversation.length > 2 || conversation.some((message) => message.text.length > 600)
  const evidenceCount = memo ? evidenceIds.length : report?.keyJudgments?.reduce((total, item) => total + item.evidence.length, 0) ?? 0
  return <article className="rs-report" id="rs-report-body">
    <header className="rs-report-head">
      <div className="rs-report-title">
        <p className="v-eyebrow">{record.symbol} · {statusLabel(record.status)} · {formatAnalysisDate(record.reportCreatedAt ?? record.createdAt)}</p>
        <h2>{report?.title ?? '受限分析：没有可用的报告正文'}</h2>
        <div className="rs-report-chips">
          {record.selectedReportVersion
            ? <Chip tone="accent">历史版本 V{record.selectedReportVersion.version}</Chip>
            : record.reportVersions?.length ? <Chip>报告版本 V{record.reportVersions.at(-1)?.version}</Chip> : null}
          <Chip>{record.facts.length} 条原子事实</Chip>
          <Chip>证据引用 {evidenceCount} 处</Chip>
          {record.starred && <Chip tone="warn">已标记</Chip>}
        </div>
      </div>
      <div className={`v-verdict${report?.trend ? '' : ' is-muted'}`}>
        <strong>{memo ? directionLabel(memo.executiveSummary.direction) : trendVerdict(report?.trend)}</strong>
        <small>{memo ? [horizonLabels[memo.horizon], confidenceLabel(memo.executiveSummary.confidence)].join(' · ') : '未来 1—4 周'}</small>
      </div>
    </header>
      {!memo && <ReportOutline containerId="rs-report-body" />}
    {record.selectedReportVersion && <p role="status" className="rs-version-note">
      正在查看历史报告版本 {record.selectedReportVersion.version} · {formatAnalysisDate(record.selectedReportVersion.createdAt)}
    </p>}
    {record.error && <Banner action={<button
      type="button" className="v-btn v-btn-sm" onClick={() => void onReanalyze()}
    >重新分析 {record.symbol}</button>}>
      {friendlyError(record.error)}
    </Banner>}
    {stale && <Banner tone="warn">此报告可能过期：已超过当前 {freshnessDays} 天时效阈值。</Banner>}

    {memo ? <MemoBody memo={memo} facts={record.facts} gaps={record.gaps ?? []}
      onCite={(id) => focusEvidence(evidencePrefix + '-fact-' + (evidenceIds.indexOf(id) + 1))}
      citeNumber={(id) => evidenceIds.indexOf(id) + 1} /> : <>
    <section className="rs-hero" aria-label="行情与市场状态">
      <div className="rs-hero-quote">
        <p className="v-eyebrow">当前价格</p>
        <strong>{quoteFact ? formatMoney(Number(quoteFact.value)) : '—'}</strong>
        <small>{quoteFact ? `${quoteFact.source} · ${formatTime(quoteFact.observedAt)}` : '这份研究没有冻结行情事实'}</small>
      </div>
      <PriceChart facts={record.facts} marks={buildMarks(record.facts)} band={valuationBand(record.facts)} />
    </section>

    {indicatorFact && <Metrics items={[
      { label: 'MA 5', value: formatMaybeMoney(indicator.ma_5) },
      { label: 'MA 20', value: formatMaybeMoney(indicator.ma_20) },
      { label: 'RSI 14', value: formatMaybeNumber(indicator.rsi_14) },
      { label: '年化波动', value: formatPercent(indicator.annualized_volatility) },
      { label: '最大回撤', value: formatPercent(indicator.max_drawdown) },
    ]} />}

    <section className="rs-market" aria-label="市场状态">
      <p className="v-eyebrow">当前市场状态</p>
      <div className="rs-prose v-read">
        <p>{report?.marketState ?? '没有足够数据形成市场状态判断。'}</p>
      </div>
      {report?.trend && <div className="rs-trend">
        <p className="v-eyebrow">趋势判断</p>
        <p className="rs-prose v-read">{report.trend}</p>
      </div>}
    </section>

    {!!report?.drivers?.length && <ReportBlock number="01" title="主要驱动">
      <div className="rs-prose v-read"><BulletList values={report.drivers} /></div>
    </ReportBlock>}

    {!!report?.keyJudgments?.length && <ReportBlock number="02" title="关键判断与依据">
      <div className="rs-judgments">
        {report.keyJudgments.map((item, index) => <section key={index} className="rs-judgment">
          <div className="rs-prose v-read"><p>{item.judgment}</p></div>
          <div className="rs-evidence-refs">
            {[...new Set(item.evidence)].map((id) => {
              const number = evidenceIds.indexOf(id) + 1
              const fact = facts.get(id)
              return <button
                key={id}
                type="button"
                id={`${evidencePrefix}-ref-${index}-${number}`}
                className={`rs-cite${fact ? '' : ' is-missing'}`}
                title={fact ? `${factLabel(fact.type)} · ${factHeadline(fact)}` : '该依据在当前快照中缺失'}
                aria-label={`查看依据 ${number}：${fact ? factLabel(fact.type) : '依据缺失'}`}
                onClick={() => focusEvidence(`${evidencePrefix}-fact-${number}`)}
              >{number}</button>
            })}
          </div>
        </section>)}
      </div>
    </ReportBlock>}

    {(valuationFact || deterministicValuations.length > 0) && <ReportBlock number="03" title="估值温度">
      {valuationFact && <ValuationView fact={valuationFact} explanation={report?.valuation} />}
      {!valuationFact && report?.valuation && <div className="rs-prose v-read"><p>{report.valuation}</p></div>}
      {!!deterministicValuations.length && <div className="rs-valuation-facts">
        {deterministicValuations.map((fact) => {
          const value = asRecord(fact.value)
          const range = asRecord(value.range)
          return <div className="rs-valuation-fact" key={fact.id}>
            <p className="v-eyebrow">{String(value.method ?? '估值')} · {String(value.unit ?? '')}</p>
            <Metrics items={[
              { label: '倍数', value: formatMaybeNumber(value.multiple) },
              { label: '目标价', value: typeof value.targetPrice === 'number' ? formatMoney(value.targetPrice) : '—' },
              { label: '区间', value: typeof range.low === 'number' && typeof range.high === 'number' ? `${formatMoney(Number(range.low))} – ${formatMoney(Number(range.high))}` : '—' },
              { label: '时点', value: typeof value.asOf === 'string' ? formatAnalysisDate(value.asOf) : '—' },
            ]} />
          </div>
        })}
      </div>}
    </ReportBlock>}

    {!!report?.scenarios?.length && <ReportBlock number="04" title="未来情景">
      <div className="rs-scenarios">
        {report.scenarios.map((scenario) => <section key={scenario.name} className="rs-scenario">
          <strong>{scenario.name}</strong>
          <p><b>条件</b><span className="rs-prose v-read">{scenario.condition}</span></p>
          <p><b>可能结果</b><span className="rs-prose v-read">{scenario.outcome}</span></p>
        </section>)}
      </div>
    </ReportBlock>}

    {!!report?.invalidationConditions?.length && <ReportBlock number="05" title="判断失效条件">
      <div className="rs-prose v-read"><BulletList values={report.invalidationConditions} /></div>
    </ReportBlock>}

    {(report?.personalImpact || report?.conditionalSuggestion) && <ReportBlock number="06" title="与你的持仓">
      {report.personalImpact && <div className="rs-prose v-read"><p>{report.personalImpact}</p></div>}
      {report.conditionalSuggestion && <p className="rs-suggestion">条件式方向：{report.conditionalSuggestion}</p>}
    </ReportBlock>}

    {!!qualityFlags.length && <ReportBlock number="07" title="财务质量警示">
      <QualityFlags facts={qualityFlags} />
    </ReportBlock>}

    <section className="rs-limitations" aria-label="数据与分析限制">
      <p className="v-eyebrow">数据与分析限制</p>
      {report?.limitations?.length
        ? <ul className="rs-limits">
          {report.limitations.map((value, index) => {
            const parsed = parseLimitation(value)
            return <li key={index}>
              {parsed.key && <span className="rs-limit-key" title={parsed.key}>{LIMITATION_LABELS[parsed.key] ?? parsed.key}</span>}
              <span>{parsed.text}</span>
            </li>
          })}
        </ul>
        : <p className="rs-muted">这份报告没有登记额外的数据限制说明。</p>}
    </section>

    </>}

    <details
      className="rs-evidence"
      open={evidenceOpen}
      onToggle={(event) => setEvidenceOpen((event.currentTarget as HTMLDetailsElement).open)}
    >
      <summary>
        <span>证据附录 · {evidenceIds.length} 条依据（含支持与相反证据）</span>
      </summary>
      <section aria-label="证据附录" className="rs-evidence-body" hidden={!evidenceOpen}>
        <ol className="v-evidence-list rs-evidence-list">
          {evidenceIds.map((id, index) => <li key={id} id={`${evidencePrefix}-fact-${index + 1}`} tabIndex={-1}>
            <p className="v-eyebrow rs-evidence-meta">
              依据 {index + 1}
              {report?.supportingEvidence?.includes(id) && ' · 支持证据'}
              {report?.contraryEvidence?.includes(id) && ' · 相反证据'}
            </p>
            {facts.has(id)
              ? <EvidenceCard fact={facts.get(id)!} />
              : <p className="rs-missing">这条依据已经不可用，相关判断需要复核。</p>}
            <div className="rs-evidence-back">
              {(report?.keyJudgments ?? []).flatMap((judgment, judgmentIndex) => (
                judgment.evidence.includes(id)
                  ? [<button
                    key={judgmentIndex}
                    type="button"
                    className="rs-evidence-ref"
                    onClick={() => document.getElementById(`${evidencePrefix}-ref-${judgmentIndex}-${index + 1}`)?.focus()}
                  >返回判断 {judgmentIndex + 1}</button>]
                  : []
              ))}
            </div>
          </li>)}
        </ol>
      </section>
    </details>

    {!!conversation.length && <section
      className={`rs-conversation${conversationOpen ? ' is-open' : ''}`}
      role="region"
      aria-label="与主 Agent 的对话"
    >
      <div className="rs-conversation-head">
        <p className="v-eyebrow">与主 Agent 的对话 · {conversation.length} 条</p>
      </div>
      <div className="rs-conversation-list">
        {conversation.map((message) => <article key={message.key} className={message.role}>
          <strong>{message.role === 'user' ? '你' : '主 Agent'}</strong>
          {message.role === 'assistant'
            ? <AssistantMarkdown text={message.text} />
            : <p>{message.text}</p>}
        </article>)}
      </div>
      {conversationLong && <div className="rs-conversation-more">
        <button
          type="button"
          className="v-btn v-btn-sm"
          aria-expanded={conversationOpen}
          onClick={() => setConversationOpen((current) => !current)}
        >{conversationOpen ? '收起对话' : '展开完整对话'}</button>
      </div>}
    </section>}

    <form className="rs-follow-up" onSubmit={(event) => void onFollowUp(event)}>
      <div className="rs-section-head">
        <p className="v-eyebrow">继续追问</p>
        <h3>继续与主 Agent 对话</h3>
      </div>
      <Field label="追问内容">
        <textarea className="v-textarea" name="message" aria-label="追问主 Agent" required />
      </Field>
      {!!record.reportVersions?.length && <Field label="报告基准版本">
        <select
          className="v-select"
          name="baseReportVersion"
          aria-label="报告基准版本"
          value={String(selectedBaseVersion ?? latestBaseVersion ?? '')}
          onChange={(event) => setSelectedBaseVersion(Number(event.target.value))}
        >{record.reportVersions.map((version) => <option
          key={version.version} value={version.version}
        >V{version.version} · {version.report.title ?? formatAnalysisDate(version.createdAt)}</option>)}</select>
      </Field>}
      <label className="rs-check">
        <input type="checkbox" name="updateReport" />
        用本次结果更新综合报告
      </label>
      {stale && <p className="rs-stale-note">当前报告可能过期，追问会同时提供报告时与当前持仓语境。</p>}
      <div className="rs-follow-up-actions">
        <button type="submit" className="v-btn v-btn-primary">发送追问</button>
      </div>
    </form>

    <form className="rs-actions" onSubmit={(event) => void onUpdate(event)} key={record.id}>
      <div className="rs-section-head">
        <p className="v-eyebrow">备注与操作</p>
        <h3>保存这份研究</h3>
      </div>
      <label className="rs-check">
        <input type="checkbox" name="starred" defaultChecked={record.starred} />
        标记这份研究
      </label>
      <Field label="个人备注" hint="备注只保存在本地实例，不会进入模型上下文。">
        <textarea className="v-textarea" name="note" defaultValue={record.note ?? ''} />
      </Field>
      <div className="rs-actions-row">
        <button type="submit" className="v-btn v-btn-primary">保存备注</button>
        <a className="v-btn" href={productApi.research.exportUrl(record.id)} download>导出研究 JSON</a>
        <button type="button" className="v-btn" onClick={() => window.print()}>打印 / 另存为 PDF</button>
        {isTerminalAgentExecutionStatus(record.status, record.terminal) && <button
          type="button" className="v-btn" onClick={() => void onReanalyze()}
        >重新分析 {record.symbol}</button>}
        {['stopped', 'interrupted'].includes(record.status) && <button
          type="button" className="v-btn" onClick={() => void onResume()}
        >恢复研究</button>}
        <button
          type="button"
          className="v-btn v-btn-danger rs-delete"
          disabled={deleting}
          onClick={() => void onDelete()}
        >{deleting ? '正在删除…' : '删除记录'}</button>
      </div>
    </form>
  </article>
}

/* ---------- 研究辅助信息 ---------- */

function incidentsOf(record: ResearchRecord | null) {
  const incidents: Array<{ tone: 'error' | 'warn'; text: string }> = []
  if (!record) return incidents
  const trace = mainTrace(record)
  const abnormal = ['failed', 'interrupted', 'budget_exhausted', 'stopped']
  const mainStatus = record.mainAgent?.execution?.status ?? record.mainAgent?.status
  const lastError = [...trace].reverse().find((entry) => (
    entry.type === 'status' && typeof entry.error === 'string'
  ))
  if (mainStatus && abnormal.includes(mainStatus)) {
    incidents.push({
      tone: 'error',
      text: `主 Agent 执行${statusLabel(mainStatus)}${typeof lastError?.error === 'string' ? `：${String(lastError.error)}` : ''}`,
    })
  }
  for (const entry of trace) {
    if (entry.type === 'tool_result' && entry.isError === true) {
      incidents.push({ tone: 'error', text: `工具 ${String(entry.name ?? '未知')} 返回错误` })
    } else if (entry.type === 'tool_result' && entry.notStarted === true) {
      incidents.push({ tone: 'warn', text: `工具 ${String(entry.name ?? '未知')} 未开始即取消` })
    } else if (entry.type === 'web_search_eligibility' && entry.eligible === false) {
      incidents.push({ tone: 'warn', text: `Web 搜索未开放：${String(entry.query ?? '')}` })
    }
  }
  const financialContext = trace.find((entry) => entry.type === 'financial_context')
  const capabilities = Array.isArray(financialContext?.capabilities)
    ? financialContext.capabilities.map(asRecord) : []
  for (const capability of capabilities) {
    const sources = Array.isArray(capability.sources) ? capability.sources.map(asRecord) : []
    for (const source of sources) {
      if (source.status === 'failed' || source.status === 'unavailable') {
        incidents.push({
          tone: 'warn',
          text: `数据源失败：${capabilityName(String(capability.capability))} · ${String(source.source ?? '未知来源')}${typeof source.error === 'string' ? `（${source.error}）` : ''}`,
        })
      }
    }
  }
  if (record.mainAgent?.events?.some((event) => event.type === 'compaction' && event.status === 'failed')) {
    incidents.push({ tone: 'warn', text: '主 Agent 上下文 Compaction 曾失败，长研究可能受上下文上限影响' })
  }
  for (const agent of record.specialistAgents ?? []) {
    const status = agent.execution?.status ?? agent.status
    if (status === 'failed' || status === 'budget_exhausted') {
      incidents.push({ tone: 'error', text: `${specialistLabel(agent.domain)}专项${statusLabel(status)}，综合报告将说明对应缺口` })
    } else if (status === 'stopped' || status === 'interrupted') {
      incidents.push({ tone: 'warn', text: `${specialistLabel(agent.domain)}专项${statusLabel(status)}` })
    }
  }
  for (const gap of record.snapshot?.gaps ?? []) {
    incidents.push({ tone: 'warn', text: `数据缺口：${String(gap.reason ?? gap.capability ?? '未知')}` })
  }
  return incidents
}

function IncidentPanel({ record }: { record: ResearchRecord | null }) {
  const incidents = incidentsOf(record)
  if (!incidents.length) return null
  return <section className="rs-incidents" role="alert" aria-label="异常与降级">
    <p className="v-eyebrow">异常与降级 · {incidents.length}</p>
    <ul>{incidents.map((incident, index) => (
      <li key={index} className={`rs-incident is-${incident.tone}`}>{incident.text}</li>
    ))}</ul>
  </section>
}

function SpecialistDecisions({ agents = [] }: { agents?: ResearchRecord['specialistAgents'] }) {
  if (!agents.length) return null
  return <section className="rs-decisions" role="region" aria-label="专项规划决策">
    <p className="v-eyebrow">专项规划决策</p>
    <ul>{agents.map((agent) => {
      const launched = Boolean(agent.id) || (agent.status !== undefined && agent.status !== 'not_started')
      return <li key={agent.domain}>
        <header>
          <strong>{specialistLabel(agent.domain)}专项</strong>
          <Chip tone={launched ? 'ok' : 'default'}>{launched ? '已启动' : '未启动'}</Chip>
        </header>
        {agent.researchQuestion && <p>研究问题：{agent.researchQuestion}</p>}
        {agent.reason && <p>决策理由：{agent.reason}</p>}
      </li>
    })}</ul>
  </section>
}

function SpecialistFindings({ agents = [] }: { agents?: ResearchRecord['specialistAgents'] }) {
  const findings = (agents ?? []).filter(({ domain }) => (
    ['news', 'fundamental_valuation', 'technical'].includes(domain)
  ))
  if (!findings.length) return null
  return <>{findings.map((agent: SpecialistAgent) => {
    const label = `${specialistLabel(agent.domain)}专项`
    const report = agent.reportVersion?.report
    const status = agent.execution?.status ?? agent.status ?? 'not_started'
    return <section className="rs-finding" role="region" aria-label={`${label} Agent`} key={agent.id ?? agent.domain}>
      <header>
        <p className="v-eyebrow">{label}</p>
        <Chip tone={traceTone(status)}>{statusLabel(status)}</Chip>
      </header>
      {agent.researchQuestion && <p className="rs-finding-line">研究问题：{agent.researchQuestion}</p>}
      {agent.reason && <p className="rs-finding-line">理由：{agent.reason}</p>}
      {agent.reportVersion && <div className="rs-finding-report">
        <p className="v-eyebrow">报告版本 {agent.reportVersion.version}</p>
        <ul>
          {report?.keyJudgments?.map((judgment, index) => (
            <li key={index}>{judgment.statement} · {directionLabel(judgment.direction)} · {confidenceLabel(judgment.confidence)}</li>
          ))}
          {report?.targetPrice && <li>
            估值区间：{report.targetPrice.range?.low}
            {' – '}{report.targetPrice.range?.high}
            {' · '}{report.targetPrice.method}
            {' · '}{report.targetPrice.asOf}
          </li>}
          {report?.gaps?.map((gap, index) => (
            <li key={`gap-${index}`} className="is-gap">证据缺口：{gap.reason}{gap.impact ? ` · ${gap.impact}` : ''}</li>
          ))}
        </ul>
      </div>}
    </section>
  })}</>
}

function ResearchRail({ record }: { record: ResearchRecord | null }) {
  const bodyId = useId()
  const [open, setOpen] = useState(false)
  useEffect(() => { setOpen(false) }, [record?.id])
  const agents = record?.specialistAgents ?? []
  const launched = agents.filter((agent) => (
    Boolean(agent.id) || (agent.status !== undefined && agent.status !== 'not_started')
  ))
  const incidents = incidentsOf(record)
  const firstIncident = incidents[0]
  // 轨迹按需加载：未读取前不要把「未加载」显示成 0 条事件。
  const traceLoaded = Array.isArray(record?.mainAgent?.events) || (record?.trace?.length ?? 0) > 0
  return <Card className="rs-rail">
    <div className="rs-rail-head">
      <div>
        <p className="v-eyebrow">研究辅助信息</p>
        <h2>专项与异常</h2>
      </div>
      <button
        type="button"
        className="v-btn v-btn-sm"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((current) => !current)}
      >{open ? '收起研究辅助信息' : '展开研究辅助信息'}</button>
    </div>
    {record
      ? <>
        <ul className="rs-rail-stats">
          <li><span>专项 Agent</span><strong>{launched.length} / {agents.length}</strong></li>
          <li><span>异常与降级</span><strong className={incidents.length ? 'v-warn-text' : undefined}>{incidents.length}</strong></li>
          <li><span>轨迹事件</span><strong>{traceLoaded ? mainTrace(record).length : '未加载'}</strong></li>
        </ul>
        {!traceLoaded && <p className="rs-muted">轨迹与事件流在切到「轨迹」页签后按需读取，统计会随之补齐。</p>}
        {firstIncident && <p className={`rs-rail-warn is-${firstIncident.tone}`}>
          <span className="v-eyebrow">{firstIncident.tone === 'error' ? '异常' : '降级'}</span>
          {firstIncident.text}
          {incidents.length > 1 && <small>另有 {incidents.length - 1} 条，展开查看</small>}
        </p>}
      </>
      : <p className="rs-muted">选择一份研究后，这里显示专项 Agent 的规划决策、独立结论与异常降级。</p>}
    <div id={bodyId} className="rs-rail-body" hidden={!open}>
      <IncidentPanel record={record} />
      <SpecialistDecisions agents={agents} />
      <SpecialistFindings agents={agents} />
    </div>
  </Card>
}

/* ---------- 页面 ---------- */

export function ResearchPage({
  onContinue, continueDisabled, records, record, onOpen, onOpenTrace, onUpdate, onDelete, deleting,
  onResume, onFollowUp, onReanalyze, freshnessDays,
}: ResearchPageProps) {
  const tabPanelId = useId()
  const [tab, setTab] = useState<'report' | 'trace'>('report')
  const [openingId, setOpeningId] = useState<string | null>(null)
  const [openFailed, setOpenFailed] = useState(false)
  const [tracePending, setTracePending] = useState(false)
  const [traceFailed, setTraceFailed] = useState(false)
  const [listSettled, setListSettled] = useState(records.length > 0)
  useEffect(() => { setTab('report'); setOpenFailed(false); setTraceFailed(false) }, [record?.id])
  useEffect(() => {
    if (records.length) { setListSettled(true); return }
    const timer = window.setTimeout(() => setListSettled(true), 1_500)
    return () => window.clearTimeout(timer)
  }, [records.length])

  function openRecord(id: string) {
    setOpeningId(id)
    setOpenFailed(false)
    void Promise.resolve(onOpen(id))
      .catch(() => setOpenFailed(true))
      .finally(() => setOpeningId(null))
  }

  function loadTrace(id: string) {
    setTraceFailed(false)
    setTracePending(true)
    void Promise.resolve(onOpenTrace(id))
      .catch(() => setTraceFailed(true))
      .finally(() => setTracePending(false))
  }

  return <>
    <PageHead
      eyebrow="RESEARCH ARCHIVE"
      title="研究记录"
      description="每份报告都绑定当时的数据快照、来源与分析轨迹；结论变化也有迹可循。"
      actions={record
        ? <button className="v-btn" disabled={continueDisabled} onClick={onContinue}>带入自由对话</button>
        : undefined}
    />
    {openFailed && <Banner action={<button
      type="button" className="v-btn v-btn-sm"
      onClick={() => { if (records[0]) openRecord(records[0].id) }}
    >重试</button>}>
      研究记录读取失败，请稍后重试。
    </Banner>}
    <div className="rs-layout">
      <aside className="rs-col-index">
        <ResearchIndex
          records={records}
          activeId={record?.id}
          pendingId={openingId}
          pending={!listSettled}
          onOpen={openRecord}
        />
      </aside>
      <div className="rs-main">
        <Tabs
          panelId={tabPanelId}
          label="研究记录视图切换"
          items={[{ id: 'report', label: '研究' }, { id: 'trace', label: '轨迹' }]}
          value={tab}
          onChange={(next) => {
            setTab(next)
            if (next === 'trace' && record) loadTrace(record.id)
          }}
        />
        <TabPanel id={tabPanelId} labelledBy={`${tabPanelId}-${tab}`}>
          {tab === 'report'
            ? <ResearchReport
              record={record}
              onUpdate={onUpdate}
              onDelete={onDelete}
              deleting={deleting}
              onResume={onResume}
              onFollowUp={onFollowUp}
              onReanalyze={onReanalyze}
              freshnessDays={freshnessDays}
            />
            : <ResearchTraceView
              record={record}
              pending={tracePending}
              failed={traceFailed}
              onRetry={() => { if (record) loadTrace(record.id) }}
            />}
        </TabPanel>
      </div>
      <aside className="rs-col-rail">
        <ResearchRail record={record} />
      </aside>
    </div>
  </>
}
