import { PageHead } from '../components/shell.js'
import { Card } from '../components/ui.js'
import { formatAnalysisDate, statusLabel } from '../lib/format.js'
import type { Page, ResearchSummary } from '../types.js'

/** 未知路由的落地页：说清发生了什么，并给出可用出口，而不是静默回到总览。 */
export function NotFound({ path, records, onNavigate, onOpen }: {
  path: string
  records: ResearchSummary[]
  onNavigate: (page: Page) => void
  onOpen: (id: string) => Promise<void> | void
}) {
  const recent = records.slice(0, 3)
  return <>
    <PageHead
      eyebrow="404 · ROUTE NOT FOUND"
      title="这个地址没有对应的页面"
      description="链接可能来自旧版本，或者报告记录已经被删除。下面的入口一定能用。"
      actions={<button className="v-btn v-btn-primary" onClick={() => onNavigate('overview')}>回到总览</button>}
    />
    <div className="v-notfound">
      <Card title="请求的地址" description="原始路径，便于核对是不是拼错了">
        <p className="v-notfound-path">{path}</p>
      </Card>
      <Card title="换个入口" description="这些位置不会失效">
        <div className="v-notfound-links">
          <button className="v-btn" onClick={() => onNavigate('research')}>研究记录</button>
          <button className="v-btn" onClick={() => onNavigate('portfolio')}>我的持仓</button>
          <button className="v-btn" onClick={() => onNavigate('analysis')}>新建分析</button>
          <button className="v-btn" onClick={() => onNavigate('tracking')}>追踪</button>
        </div>
      </Card>
      {recent.length > 0 && <Card title="最近的研究" description="直接从这些记录继续阅读" flush>
        <div className="v-list">
          {recent.map((record) => <button key={record.id} onClick={() => void onOpen(record.id)}>
            <span className="v-list-main">
              <strong>{record.symbol}</strong>
              <span className="v-truncate">{record.report?.title ?? '尚无报告标题'}</span>
            </span>
            <span className="v-list-meta">
              <small>{statusLabel(record.status)}</small>
              <small>{formatAnalysisDate(record.reportCreatedAt ?? record.createdAt)}</small>
            </span>
          </button>)}
        </div>
      </Card>}
    </div>
  </>
}
