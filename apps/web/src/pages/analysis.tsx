import { useState } from 'react'
import { analysisHorizons, defaultAnalysisHorizon, focusPromptMaxLength, researchStages, type AnalysisHorizon } from '@vibe-invest/contracts'
import { PageHead } from '../components/shell.js'
import { Banner, Card, Chip, EmptyState } from '../components/ui.js'
import { pipelineIndex, pipelineLabel } from '../lib/analysis.js'
import { formatAnalysisDate, statusLabel } from '../lib/format.js'
import type { AnalysisPageProps, ResearchSummary } from '../types.js'

export const horizonLabels: Record<AnalysisHorizon, string> = {
  '1_4_weeks': '1–4 周', '1_3_months': '1–3 个月', '6_12_months': '6–12 个月',
}

export function AnalysisPage({
  symbol, setSymbol, status, stages, active, onStart, onCancel, health, modelConfigured, records, onOpen,
}: AnalysisPageProps) {
  const [horizon, setHorizon] = useState<AnalysisHorizon>(defaultAnalysisHorizon)
  const [focus, setFocus] = useState('')
  const current = pipelineIndex(status, stages)
  const dependencies = [
    { label: '行情与数据', ready: health?.dependencies.financialData.status === 'ok' },
    { label: '研究存储', ready: health?.dependencies.productDatabase.status === 'ok' },
    { label: 'AI 模型', ready: modelConfigured },
  ]
  const recentSymbols = [...new Set([...records.map((record) => record.symbol), 'NVDA', 'NET', 'SPY'])].slice(0, 5)
  return <>
    <PageHead title="新建分析" />
    {!modelConfigured && <Banner tone="warn" action={<a className="v-btn v-btn-sm" href="/settings">系统设置</a>}>AI 模型待配置</Banner>}
    <Card title="研究对象" className="memo-start">
      <form onSubmit={(event) => { event.preventDefault(); void onStart(horizon, focus) }}>
        <div className="an-start-form">
          <input className="an-symbol-input" aria-label="分析标的" name="symbol" value={symbol} placeholder="NVDA"
            autoComplete="off" autoCapitalize="characters" spellCheck={false} required
            onChange={(event) => setSymbol(event.target.value.toUpperCase())} />
          <button className="v-btn v-btn-primary an-start-submit" type="submit" disabled={active}>开始分析</button>
        </div>
        <div className="an-recent">
          {recentSymbols.map((item) => <button className="v-btn v-btn-sm v-btn-quiet" type="button" key={item}
            aria-label={'填入 ' + item} onClick={() => setSymbol(item)}>{item}</button>)}
        </div>
        <fieldset className="memo-horizons">
          <legend>分析周期</legend>
          {analysisHorizons.map((item) => <label key={item}>
            <input type="radio" name="horizon" value={item} checked={item === horizon} onChange={() => setHorizon(item)} />
            <span>{horizonLabels[item]}</span>
          </label>)}
        </fieldset>
        <label className="memo-focus">
          <span>关注重点（可选）</span>
          <input name="focusPrompt" value={focus} onChange={(event) => setFocus(event.target.value)}
            maxLength={focusPromptMaxLength} placeholder="例如：财报后能否守住关键支撑" />
        </label>
      </form>
      <div className="memo-dependencies" aria-label="依赖状态">{dependencies.map(({ label, ready }) =>
        <Chip key={label} tone={health && !ready ? 'warn' : undefined}>
          {label} · {health ? ready ? '正常' : '不可用' : '检测中'}
        </Chip>)}</div>
    </Card>
    <Card title="分析进度" actions={active
      ? <button className="v-btn v-btn-sm v-btn-danger" type="button" onClick={() => void onCancel()}>取消分析</button>
      : status ? <Chip>{statusLabel(status)}</Chip> : null}>
      <ol className="memo-progress">
        {researchStages.map((stage, index) => <li key={stage} data-state={index < current ? 'done'
          : index === current && status ? 'active' : 'waiting'} aria-current={index === current && status ? 'step' : undefined}>
          {pipelineLabel(stage)}
        </li>)}
      </ol>
    </Card>
    <section aria-label="分析历史"><Card title="最近研究">
      {records.length ? <ul className="an-history-list">
        {records.slice(0, 5).map((record) => <HistoryRow key={record.id} record={record} onOpen={onOpen} />)}
      </ul> : <EmptyState title="暂无研究记录" />}
    </Card></section>
  </>
}

function HistoryRow({ record, onOpen }: { record: ResearchSummary; onOpen: (id: string) => Promise<void> }) {
  const title = record.report?.title ?? `${record.symbol} · ${statusLabel(record.status)}`
  const trend = record.report?.trend
  return <li>
    <button className="an-history-row" aria-label={`打开 ${title}`} onClick={() => void onOpen(record.id)}>
      <span className="an-history-symbol v-num">{record.symbol}</span>
      <span className="an-history-text">
        <strong className="v-truncate" title={title}>{title}</strong>
        <small className="v-truncate" title={trend ?? undefined}>{trend || '暂无趋势摘要'}</small>
      </span>
      <span className="an-history-meta">
        <small>{formatAnalysisDate(record.createdAt)}</small>
        <span className={`an-state-chip${statusTone(record.status)}`}>{statusLabel(record.status)}</span>
      </span>
      <i className="an-history-arrow" aria-hidden="true">→</i>
    </button>
  </li>
}

function statusTone(status: string) {
  if (['completed', 'partial'].includes(status)) return ' is-done'
  if (['failed', 'stopped', 'interrupted', 'budget_exhausted'].includes(status)) return ' is-failed'
  return ' is-live'
}
