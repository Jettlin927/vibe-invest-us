import { asRecord, factHeadline, factLabel, formatTime, safeReference } from '../lib/format.js'
import type { Fact } from '../types.js'

export function FactCard({ fact }: { fact: Fact }) {
  const href = safeReference(fact.sourceReference)
  return <div className="v-fact">
    <span className="v-chip">{factLabel(fact.type)}</span>
    <strong>{factHeadline(fact)}</strong>
    <small>{fact.source} · 事实时间 {formatTime(fact.observedAt)}{fact.fetchedAt && <> · 取得时间 {formatTime(fact.fetchedAt)}</>}</small>
    {href && <a href={href} target="_blank" rel="noreferrer">查看来源</a>}
    <details className="v-fact-details"><summary>完整数据</summary><pre>{JSON.stringify(fact.value, null, 2)}</pre></details>
  </div>
}

export function ToolResultSummary({ result }: { result: Record<string, unknown> }) {
  const payload = result.result && typeof result.result === 'object' ? result.result as Record<string, unknown> : null
  const summary = typeof payload?.summary === 'string' ? payload.summary : null
  const factCount = Array.isArray(payload?.facts) ? payload.facts.length : null
  const launched = typeof payload?.launched === 'boolean' ? payload.launched : null
  const parts = [
    launched === true ? '专项已启动' : launched === false ? '专项未启动' : null,
    summary, factCount !== null ? `产生 ${factCount} 条原子事实` : null,
  ].filter((part) => part !== null)
  return parts.length ? <p className="v-tool-summary">{parts.join(' · ')}</p> : null
}

export function JsonBlock({ value, limit = 8000 }: { value: unknown; limit?: number }) {
  if (value === undefined || value === null) return <p className="v-muted">无</p>
  let text = ''
  try { text = JSON.stringify(value, null, 2) ?? '' } catch { text = String(value) }
  const truncated = text.length > limit
  return <pre className="v-json">{truncated ? `${text.slice(0, limit)}\n…（已截断，完整内容请使用研究导出）` : text}</pre>
}

export function CapabilityTrace({ capability }: { capability: Record<string, unknown> }) {
  const sources = Array.isArray(capability.sources) ? capability.sources.map(asRecord) : []
  const acceptedCount = Number(capability.acceptedCount ?? 0)
  const adopted = typeof capability.adoptedSource === 'string' ? capability.adoptedSource : null
  return <details className="v-disclosure">
    <summary>
      <span>
        <h2>{capabilityName(String(capability.capability))}</h2>
        <p>{adopted ? `采用 ${adopted}` : '未采用来源'} · {acceptedCount} 条</p>
      </span>
    </summary>
    <div className="v-disclosure-body">
      <ul className="v-source-list">
        {sources.map((source) => {
          const status = String(source.status ?? 'unknown')
          const count = Number(source.item_count ?? 0)
          return <li key={String(source.source)}>
            <strong>{String(source.source)}</strong>
            <span className={status === 'failed' ? 'v-down' : status === 'empty' ? 'v-muted' : 'v-up'}>{sourceStatusLabel(status)}</span>
            <small>{status === 'failed' ? String(source.error ?? '未知错误') : `${count} 条`}</small>
          </li>
        })}
      </ul>
    </div>
  </details>
}

export function capabilityName(value: string) {
  return ({ quote: '当前行情', history: '历史行情', news: '近期新闻', fundamentals: '财报基本面', valuation: '估值数据' } as Record<string, string>)[value] ?? value
}

export function sourceStatusLabel(value: string) {
  return ({ ok: '成功', empty: '空结果', failed: '失败' } as Record<string, string>)[value] ?? value
}

export function StatusRow({ label, ready }: { label: string; ready: boolean }) {
  return <div className="v-status-row">
    <i className={ready ? 'v-dot' : 'v-dot is-off'} aria-hidden="true" />
    <span>{label}</span>
    <small>{ready ? '正常' : '不可用'}</small>
  </div>
}

export function Metric({ label, value }: { label: string; value: string }) {
  return <div><span>{label}</span><strong>{value}</strong></div>
}
