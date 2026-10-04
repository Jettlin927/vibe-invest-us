import { useEffect, useState } from 'react'

import { PageHead } from '../components/shell.js'
import { Banner, Card, EmptyState, Skeleton } from '../components/ui.js'
import { pipelineIndex, pipelineLabel } from '../lib/analysis.js'
import { formatAnalysisDate, statusLabel } from '../lib/format.js'
import type { AnalysisPageProps, ResearchSummary } from '../types.js'

// 六个阶段与后端事件名一一对应（与拆分前保持一致）。
const pipeline = ['queued', 'running', 'financial_context', 'model_event', 'model_completed', 'completed']
const failedStatuses = ['failed', 'stopped', 'interrupted', 'budget_exhausted']

const frozenInputs: Array<{ label: string; note: string }> = [
  { label: '行情与历史', note: '最新报价、多周期结构与成交量' },
  { label: '新闻与财报', note: '近期新闻、SEC 文件与业绩材料' },
  { label: '指标与估值', note: '确定性代码计算，不由模型估算' },
  { label: '你的持仓语境', note: '成本、数量与组合权重（已录入时）' },
]

const stepNotes: Record<string, string> = {
  queued: '服务端排队，等待执行位',
  running: '读取持仓与组合语境',
  financial_context: '冻结行情、新闻、财报与估值',
  model_event: '生成结论、情景与失效条件',
  model_completed: '依据必须对应到原子事实',
  completed: '写入研究档案，可继续追问',
}

/** 只用于把「正在读取」与「读取失败」区分开：超时后仍无实例状态即视为失败。 */
function useSettled(delay: number) {
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(true), delay)
    return () => window.clearTimeout(timer)
  }, [delay])
  return settled
}

function reloadPage() {
  window.location.reload()
}

export function AnalysisPage({
  symbol, setSymbol, status, stages, active, onStart, onCancel, health, modelConfigured, records, onOpen,
}: AnalysisPageProps) {
  const current = pipelineIndex(status, stages)
  const failed = failedStatuses.includes(status)
  const finished = ['completed', 'partial'].includes(status)
  const started = status !== '' || stages.length > 0
  const settled = useSettled(1_500)

  // health 与 records 由外壳并行读取；health 为空表示尚未取得实例状态。
  // 历史列表只要已经拿到记录就先渲染，避免实例状态缺失时把真实数据挡在骨架后面。
  const capabilityPending = health === null && !settled
  const capabilityUnknown = health === null && settled
  const historyPending = records.length === 0 && capabilityPending
  const historyUnknown = records.length === 0 && capabilityUnknown
  const dataReady = health?.dependencies.financialData.status === 'ok'
  const databaseReady = health?.dependencies.productDatabase.status === 'ok'

  const headline = !started
    ? '尚未开始'
    : finished ? '分析已完成' : failed ? `未完成 · ${statusLabel(status)}` : '正在分析中'

  const progressNote = !started
    ? '输入代码并点击「开始分析」，六个阶段会依次点亮。'
    : failed ? '本次分析没有走完，修改代码后可以重新发起；失败原因见页面顶部提示。'
      : finished ? '结果已保存到研究记录，可继续追问或查看证据。'
        : '阶段由服务端事件驱动，完成与等待状态如下。'

  const recentSymbols = [...new Set(records.map((record) => record.symbol))].slice(0, 4)

  return <>
    <PageHead
      eyebrow="NEW ANALYSIS"
      title="发起一份新的研究简报"
      description="输入美股代码后，系统会冻结本次使用的行情、新闻、财报、估值与持仓语境，再由 AI 组织结论与情景。"
    />

    {capabilityUnknown && <Banner tone="danger" action={<button className="v-btn v-btn-sm" type="button" onClick={reloadPage}>重试</button>}>
      实例状态读取失败或超时，下面的能力自检与历史记录可能不完整。
    </Banner>}

    <div className="an-page">
      <div className="an-top">
        <section className="v-card an-start" aria-label="选择研究对象">
          <div className="an-start-main">
            <div className="an-start-title">
              <p className="v-eyebrow">01 / 选择研究对象</p>
              <h2>输入美股代码，开始一次新分析</h2>
      
      </div>
            <form className="an-start-form" onSubmit={(event) => void onStart(event)}>
              <input
                className="an-symbol-input"
                aria-label="分析标的"
                name="symbol"
                value={symbol}
                placeholder="NVDA"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                required
                onChange={(event) => setSymbol(event.target.value.toUpperCase())}
              />
              <button className="v-btn v-btn-primary an-start-submit" type="submit" disabled={active}>
                {active ? '分析进行中' : '开始分析'}
              </button>
            </form>
            <p className="an-start-hint">分析窗口：未来 1—4 周 · 自动匹配当前持仓 · 完成后可从研究记录继续追问</p>
            {recentSymbols.length > 0 && <div className="an-recent">
              <span>最近研究</span>
              {recentSymbols.map((item) => <button
                className="v-btn v-btn-sm v-btn-quiet"
                type="button"
                key={item}
                aria-label={`填入 ${item}`}
                onClick={() => setSymbol(item)}
              >{item}</button>)}
            </div>}
            {!modelConfigured && <Banner tone="warn" action={<a className="v-btn v-btn-sm" href="/settings">前往系统设置</a>}>
              尚未配置 AI 模型：可以浏览历史研究，但暂时无法完成新分析。
            </Banner>}
            {active && <div className="an-start-active" role="status">
              <span className="an-pulse" aria-hidden="true" />
              <p>正在按阶段推进，离开本页不会中断分析。</p>
              <button className="v-btn v-btn-sm v-btn-danger" type="button" onClick={() => void onCancel()}>取消本次分析</button>
            </div>}
            <p className="an-start-note">冻结后的快照会写进研究记录，之后的行情变化不会改写这份报告的依据。</p>
          </div>
          <aside className="an-start-side" aria-label="本次分析冻结的输入">
            <p className="v-eyebrow">本次冻结</p>
            <ul className="an-freeze-list">
              {frozenInputs.map((item) => <li key={item.label}>
                <i aria-hidden="true" />
                <div>
                  <strong>{item.label}</strong>
                  <small>{item.note}</small>
                </div>
              </li>)}
            </ul>
          </aside>
        </section>
        <section className="v-card an-capability" aria-label="本次所需能力">
          <header className="v-card-head">
            <div>
              <p className="v-eyebrow">03 / 本次所需能力</p>
              <h2>依赖自检</h2>
              <p>任一项缺失时，依赖它的结论会关闭，并在报告中写明缺口。</p>
            </div>
          </header>
          {capabilityPending
            ? <Skeleton rows={4} label="正在读取实例能力" />
            : <div className="an-capability-rows">
              <CapabilityRow label="行情与历史数据" ready={capabilityUnknown ? null : dataReady} />
              <CapabilityRow label="新闻与财报材料" ready={capabilityUnknown ? null : dataReady} />
              <CapabilityRow label="确定性指标与估值" ready={capabilityUnknown ? null : dataReady} />
              <CapabilityRow label="AI 综合分析" ready={capabilityUnknown ? null : modelConfigured} />
              <CapabilityRow label="研究记录存储" ready={capabilityUnknown ? null : databaseReady} />
            </div>}
          <p className="an-callout">数据缺失不会阻断整份分析：系统会关闭依赖该数据的分支，并把缺口写进报告的「限制」一节。</p>
        </section>

        <Card
          className="an-progress"
          title={<>
            <p className="v-eyebrow">02 / 分析进度</p>
            <h2>{headline}</h2>
          </>}
          description={progressNote}
          actions={started
            ? <span className={`an-state-chip${finished ? ' is-done' : failed ? ' is-failed' : ' is-live'}`}>{statusLabel(status)}</span>
            : null}
        >
          <ol className="an-steps">
            {pipeline.map((stage, index) => {
              const state = index < current ? 'is-done'
                : index === current ? (failed ? 'is-failed' : started ? 'is-active' : 'is-waiting')
                  : 'is-waiting'
              const note = state === 'is-done' ? '完成'
                : state === 'is-active' ? (statusLabel(status) || '进行中')
                  : state === 'is-failed' ? statusLabel(status)
                    : '等待'
              return <li className={`an-step ${state}`} key={stage} aria-current={state === 'is-active' ? 'step' : undefined}>
                <span className="an-step-mark" aria-hidden="true">
                  <i>{state === 'is-done' ? '✓' : state === 'is-failed' ? '!' : index + 1}</i>
                </span>
                <div className="an-step-text">
                  <strong>{pipelineLabel(stage)}</strong>
                  <small>{stepNotes[stage] ?? '按顺序推进'}</small>
                </div>
                <span className="an-step-state">{note}</span>
              </li>
            })}
          </ol>
        </Card>
      </div>

      <div className="an-bottom">
        <section className="v-card an-history" aria-label="分析历史">
          <header className="v-card-head">
            <div>
              <p className="v-eyebrow">04 / 分析历史</p>
              <h2>继续之前的研究</h2>
              <p>{records.length ? `${records.length} 份记录 · 按创建时间倒序` : '完成的简报会按时间列在这里。'}</p>
            </div>
          </header>
          {historyPending
            ? <Skeleton rows={4} label="正在读取分析历史" />
            : records.length > 0
              ? <ul className="an-history-list">
                {records.map((record) => <HistoryRow key={record.id} record={record} onOpen={onOpen} />)}
              </ul>
              : historyUnknown
                ? <EmptyState
                  title="分析历史读取失败"
                  hint="没有取到实例状态，这里的历史记录可能不完整。"
                  action={<button className="v-btn v-btn-sm" type="button" onClick={reloadPage}>重试</button>}
                />
                : <EmptyState
                  title="还没有分析记录"
                  hint="完成第一份分析后，可从这里重新打开简报，或到研究记录页继续追问。"
                  action={<a className="v-btn v-btn-sm" href="/research">查看研究记录</a>}
                />}
        </section>
      </div>
    </div>
  </>
}

function CapabilityRow({ label, ready }: { label: string; ready: boolean | null }) {
  const dot = ready === null ? 'v-dot is-warn' : ready ? 'v-dot' : 'v-dot is-off'
  return <div className="v-status-row">
    <i className={dot} aria-hidden="true" />
    <span>{label}</span>
    <small>{ready === null ? '未知' : ready ? '正常' : '不可用'}</small>
  </div>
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
  if (status === 'completed') return ' is-done'
  if (failedStatuses.includes(status)) return ' is-failed'
  return ' is-live'
}
