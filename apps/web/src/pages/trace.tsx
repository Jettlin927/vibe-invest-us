/* 轨迹视图：把一次研究执行拍平成「概览 → 上下文预算 → 时间轴 → 事件流 → Token 用量 → 开发者信息」。
   这里同时沉淀专项 Agent 的展示词汇（specialistLabel / traceTone），研究页的辅助信息栏复用。 */
import { useEffect, useState, type ReactNode } from 'react'

import { aggregateModelTokenUsage } from '@vibe-invest/contracts'

import { CapabilityTrace, JsonBlock, ToolResultSummary } from '../components/facts.js'
import { Banner, EmptyState, Metrics, Skeleton } from '../components/ui.js'
import { asRecord, formatOptionalNumber, formatQuoteClock, formatTime, statusLabel } from '../lib/format.js'
import type { MainAgentEvent, ModelAttempt, ResearchRecord } from '../types.js'

export type MainAgent = NonNullable<ResearchRecord['mainAgent']>
export type SpecialistAgent = NonNullable<ResearchRecord['specialistAgents']>[number]

/* ---------- 展示词汇 ---------- */

export function specialistLabel(domain: string) {
  return domain === 'news' ? '消息面'
    : domain === 'technical' ? '技术面'
      : domain === 'fundamental_valuation' ? '基本面' : domain
}

/** 执行状态 → Chip 语义色。 */
export function traceTone(status: string): 'ok' | 'warn' | 'danger' | 'accent' | 'default' {
  if (['failed', 'interrupted', 'budget_exhausted', 'stopped'].includes(status)) return 'danger'
  if (status === 'completed') return 'ok'
  if (['partial', 'stopping'].includes(status)) return 'warn'
  if (['running', 'running_model', 'running_tools', 'waiting_for_specialists', 'finalizing', 'planning', 'queued'].includes(status)) return 'accent'
  return 'default'
}

/** 折叠区块：沿用 .v-disclosure 外观，标题 16px、说明 12px。 */
function DisclosureSection({ title, hint, children, defaultOpen = false }: {
  title: string
  hint?: string
  children: ReactNode
  defaultOpen?: boolean
}) {
  return <details className="v-disclosure rs-disclosure" open={defaultOpen || undefined}>
    <summary>
      <span>
        <h2>{title}</h2>
        {hint && <p>{hint}</p>}
      </span>
    </summary>
    <div className="v-disclosure-body">{children}</div>
  </details>
}

/* ---------- 事件流构造 ---------- */

type TraceToolPayload = {
  call: Record<string, unknown>
  result: Record<string, unknown> | null
  durationMs: number | null
}
type TraceFeedItem = {
  at: string
  actor: string
  kind: '模型' | '工具' | '系统' | '压缩'
  text: string
  tone: 'ok' | 'warn' | 'error' | 'muted'
  anchorDomain?: string
  tool?: TraceToolPayload
}

const traceEventTitle: Record<string, string> = {
  runtime_context: '载入运行上下文', runtime_resume: '恢复执行', planning: '开始规划',
  running_model: '模型分析中', running_tools: '工具执行中',
  waiting_for_specialists: '等待专项分析', finalizing: '报告收口',
  financial_context: '冻结金融上下文', model_completed: '模型返回结构化结果',
  completed: '研究完成', partial: '部分完成', failed: '执行失败',
  stopped: '已停止', interrupted: '服务中断', budget_exhausted: '预算耗尽',
}
const traceFeedSkip = new Set([
  'text_delta', 'chat_completed', 'runtime_follow_up', 'model_event', 'context_usage',
  'financial_context', 'tool_projection', 'system_prompt', 'runtime_policy', 'runtime_turn_advanced',
])
// 主 Agent 启动各专项的工具名 → 专项 domain（轨迹分组的嵌入锚点）。
const launchToolDomain: Record<string, string> = {
  run_news_analysis: 'news',
  run_fundamental_analysis: 'fundamental_valuation',
  run_technical_analysis: 'technical',
}

export function mainTrace(record: ResearchRecord | null) {
  if (record?.trace?.length) return record.trace as unknown as MainAgentEvent[]
  const events = record?.mainAgent?.events
  return events?.length ? events : []
}

function pairToolEvents(events: Array<Record<string, unknown>>) {
  const results = new Map(
    events.filter((entry) => entry.type === 'tool_result')
      .map((entry) => [String(entry.toolCallId ?? ''), entry]),
  )
  return events.filter((entry) => entry.type === 'tool_call').map((call) => {
    const result = results.get(String(call.toolCallId ?? '')) ?? null
    const startedAt = typeof call.startedAt === 'string' ? call.startedAt : null
    const completedAt = result && typeof result.completedAt === 'string' ? result.completedAt : null
    const durationMs = startedAt && completedAt
      ? Math.max(0, Date.parse(completedAt) - Date.parse(startedAt)) : null
    return { call, result, durationMs }
  })
}

function toolStateOf(result: Record<string, unknown> | null) {
  if (!result) return { tone: 'pending', label: '等待结果' }
  if (result.notStarted === true) return { tone: 'warn', label: '未开始即取消' }
  if (result.isError === true) return { tone: 'error', label: '返回错误' }
  return { tone: 'ok', label: '成功' }
}

function buildAgentFeed(actor: string, agent: {
  events?: MainAgentEvent[]; modelAttempts?: ModelAttempt[]
}): TraceFeedItem[] {
  const feed: TraceFeedItem[] = []
  const events = (agent.events ?? []) as Array<Record<string, unknown>>
  for (const { call, result, durationMs } of pairToolEvents(events)) {
    const name = String(call.name ?? '工具')
    const requestedTool = typeof call.requestedTool === 'string' ? call.requestedTool : null
    const state = toolStateOf(result)
    feed.push({
      at: String(call.startedAt ?? call.createdAt ?? ''), actor, kind: '工具',
      text: requestedTool ? `请求 ${requestedTool} · 当前阶段不可用` : `调用 ${name}`,
      tone: state.tone === 'error' ? 'error' : result ? 'ok' : 'muted',
      ...(launchToolDomain[name] ? { anchorDomain: launchToolDomain[name] } : {}),
      tool: { call, result, durationMs },
    })
  }
  for (const event of agent.events ?? []) {
    const type = String(event.type ?? '')
    if (!type || traceFeedSkip.has(type) || type === 'tool_result' || type === 'tool_call') continue
    const at = String(event.createdAt ?? '')
    if (type === 'memo_model_result') {
      const phase = event.phase === 'draft' ? '主笔成稿' : event.phase === 'critic' ? '反方审稿' : '主笔修订'
      const outcome = event.outcome === 'json' ? '已返回结构化内容'
        : event.outcome === 'unexpected_tool' ? '模型仍请求工具'
          : event.outcome === 'empty' ? '缺少可解析内容'
            : event.stopReason === 'phase_timeout' ? '阶段请求超时' : '模型请求失败'
      feed.push({ at, actor, kind: '模型',
        text: `${phase} · 无工具 · ${outcome} · ${event.evidenceCount} 条证据`,
        tone: event.outcome === 'json' ? 'ok' : 'warn',
      })
      continue
    }
    if (type === 'compaction') {
      feed.push({
        at, actor, kind: '压缩',
        text: `上下文压缩${statusLabel(event.status ?? '')}`
          + (typeof event.contextTokens === 'number'
            ? ` · ${event.contextTokens.toLocaleString('zh-CN')} / ${event.contextWindow?.toLocaleString('zh-CN')} Token` : '')
          + (typeof event.reserveTokens === 'number'
            ? ` · 保留 ${event.reserveTokens.toLocaleString('zh-CN')} · 近期 ${event.keepRecentTokens?.toLocaleString('zh-CN')}` : '')
          + (typeof event.usage?.totalTokens === 'number'
            ? ` · ${event.usage.totalTokens.toLocaleString('zh-CN')} Token` : '')
          + (typeof event.tokensAfter === 'number'
            ? ` · 压缩后 ${event.tokensAfter.toLocaleString('zh-CN')}` : '')
          + (typeof event.durationMs === 'number' ? ` · ${(event.durationMs / 1000).toFixed(2)} 秒` : ''),
        tone: event.status === 'failed' ? 'error' : 'warn',
      })
      continue
    }
    feed.push({
      at, actor, kind: '系统',
      text: (traceEventTitle[type] ?? statusLabel(event.status ?? type))
        + (type === 'runtime_resume' && event.previousExecutionId
          ? ` · 从 ${event.previousExecutionId} 恢复到 ${event.executionId}` : '')
        + (event.waitReason
          ? ` · 等待 ${event.waitReason.target}（始于 ${formatTime(event.waitReason.startedAt)}）` : ''),
      tone: ['failed', 'interrupted', 'budget_exhausted'].includes(type) ? 'error'
        : ['completed', 'partial'].includes(type) ? 'ok' : 'muted',
    })
  }
  for (const attempt of agent.modelAttempts ?? []) {
    if (attempt.kind !== 'turn') continue
    feed.push({
      at: attempt.completedAt ?? attempt.createdAt, actor, kind: '模型',
      text: `第 ${attempt.turnIndex + 1} 轮模型请求 · ${formatOptionalNumber(attempt.usage.total)} Token`
        + (attempt.durationMs !== null ? ` · ${(attempt.durationMs / 1000).toFixed(1)} 秒` : ''),
      tone: attempt.status === 'failed' ? 'error' : 'muted',
    })
  }
  return feed.sort((a, b) => a.at.localeCompare(b.at))
}

const traceActorMeta: Record<string, { label: string; className: string }> = {
  main: { label: '主 Agent', className: 'actor-main' },
  news: { label: '消息面', className: 'actor-news' },
  technical: { label: '技术面', className: 'actor-technical' },
  fundamental_valuation: { label: '基本面', className: 'actor-fundamental' },
}

function actorOf(actor: string) {
  return traceActorMeta[actor] ?? { label: actor, className: 'actor-main' }
}

/* ---------- 时间轴 ---------- */

type TraceSpan = { start: number; end: number; label: string; failed: boolean }

function formatDuration(ms: number) {
  if (!Number.isFinite(ms) || ms <= 0) return '瞬时'
  if (ms < 1000) return `${Math.round(ms)} 毫秒`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)} 分 ${Math.round((ms % 60_000) / 1000)} 秒`
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)} 小时 ${Math.round((ms % 3_600_000) / 60_000)} 分`
  return `${Math.floor(ms / 86_400_000)} 天 ${Math.round((ms % 86_400_000) / 3_600_000)} 小时`
}

export function TraceTimeline({ record }: { record: ResearchRecord | null }) {
  const lanes: Array<{ key: string; label: string; spans: TraceSpan[] }> = [
    { key: 'model', label: '模型', spans: [] },
    { key: 'tool', label: '工具', spans: [] },
    { key: 'compaction', label: '压缩', spans: [] },
  ]
  const agents: Array<MainAgent | SpecialistAgent> = [
    ...(record?.mainAgent ? [record.mainAgent] : []),
    ...(record?.specialistAgents ?? []),
  ]
  for (const agent of agents) {
    for (const attempt of agent.modelAttempts ?? []) {
      const start = Date.parse(attempt.createdAt)
      const end = attempt.completedAt ? Date.parse(attempt.completedAt)
        : attempt.durationMs !== null ? start + attempt.durationMs : Number.NaN
      if (Number.isFinite(start) && Number.isFinite(end)) {
        lanes[attempt.kind === 'compaction' ? 2 : 0]!.spans.push({
          start, end, label: `${formatOptionalNumber(attempt.usage.total)} Token`,
          failed: attempt.status === 'failed',
        })
      }
    }
    for (const { call, result } of pairToolEvents((agent.events ?? []) as Array<Record<string, unknown>>)) {
      const start = Date.parse(String(call.startedAt ?? call.createdAt ?? ''))
      const end = Date.parse(String(result?.completedAt ?? ''))
      if (Number.isFinite(start) && Number.isFinite(end)) {
        lanes[1]!.spans.push({
          start, end, label: String(call.name ?? '工具'), failed: result?.isError === true,
        })
      }
    }
  }
  const visible = lanes.filter((lane) => lane.spans.length > 0)
  const all = visible.flatMap((lane) => lane.spans)
  if (!all.length) {
    return <EmptyState
      title="没有可绘制的时间轴"
      hint="这次执行没有留下模型请求或工具调用跨度，事件流与用量明细仍可查看。"
    />
  }
  const min = Math.min(...all.map((span) => span.start))
  const max = Math.max(...all.map((span) => span.end), min + 1)
  const span = max - min
  const position = (time: number) => Math.max(0, Math.min(1, (time - min) / span))
  return <figure className="rs-timeline">
    <div className="rs-timeline-legend">
      {visible.map((lane) => <span key={lane.key} className={`is-${lane.key}`}>
        <i aria-hidden="true" />{lane.label} · {lane.spans.length} 段
      </span>)}
      {all.some((item) => item.failed) && <span className="is-failed"><i aria-hidden="true" />失败</span>}
    </div>
    <div className="rs-timeline-lanes">
      {visible.map((lane) => <div className={`rs-lane is-${lane.key}`} key={lane.key}>
        <span className="rs-lane-label">{lane.label}</span>
        <span className="rs-lane-track">
          {lane.spans.map((item, index) => {
            const left = position(item.start) * 100
            const width = Math.max(.6, (position(item.end) - position(item.start)) * 100)
            return <i
              key={index}
              className={item.failed ? 'is-failed' : undefined}
              style={{ left: `${left}%`, width: `${width}%` }}
              title={`${lane.label} · ${item.label} · ${formatTime(new Date(item.start).toISOString())} · ${formatDuration(item.end - item.start)}`}
            />
          })}
        </span>
        <small>{formatDuration(lane.spans.reduce((total, item) => total + Math.max(0, item.end - item.start), 0))}</small>
      </div>)}
    </div>
    <figcaption className="rs-timeline-axis">
      {[0, .25, .5, .75, 1].map((tick) => <span key={tick}>
        {formatQuoteClock(new Date(min + span * tick).toISOString())}
      </span>)}
    </figcaption>
  </figure>
}

/* ---------- 上下文预算 ---------- */

export function TraceContextLine({ agent }: { agent?: MainAgent }) {
  const raw = agent?.events?.filter(
    ({ type }) => type === 'context_usage' || type === 'compaction',
  ).at(-1)
  const contextTokens = raw?.type === 'compaction' && typeof raw.tokensAfter === 'number'
    ? raw.tokensAfter : raw?.contextTokens
  if (!raw?.contextWindow || contextTokens === undefined || raw.reserveTokens === undefined) {
    return null
  }
  const trigger = raw.contextWindow - raw.reserveTokens
  const progress = trigger > 0 ? contextTokens / trigger : 1
  const compacting = agent?.modelAttempts?.some(({ kind, status }) => (
    kind === 'compaction' && status === 'started'
  )) ?? false
  const lastCompaction = agent?.events?.filter(({ type }) => type === 'compaction').at(-1)
  const failed = lastCompaction?.status === 'failed'
  const tone = compacting ? 'blue' : failed ? 'red'
    : progress < .7 ? 'green' : progress < .85 ? 'yellow'
      : progress < .95 ? 'orange' : 'red'
  const state = compacting ? ' · 压缩进行中' : failed ? ' · 上次压缩失败' : ''
  const currentSegment = agent?.segments?.at(-1)?.ordinal
  const compactCount = agent?.events?.filter(({ type, status }) => (
    type === 'compaction' && status === 'completed'
  )).length ?? 0
  return <section className="rs-context" aria-label="上下文预算">
    <p className="v-eyebrow">上下文预算</p>
    <div className={`rs-context-track is-${tone}`} aria-hidden="true">
      <i style={{ width: `${Math.min(100, Math.max(0, progress * 100))}%` }} />
    </div>
    <p className={`context-usage context-usage-${tone}`}>
      上下文 {raw.estimated ? '≈' : ''}{(contextTokens / raw.contextWindow * 100).toFixed(1)}% / {raw.contextWindow.toLocaleString('zh-CN')}
      {' · '}当前 {contextTokens.toLocaleString('zh-CN')} Token
      {' · '}阈值 {trigger.toLocaleString('zh-CN')} Token
      {' · '}距压缩 {Math.max(0, trigger - contextTokens).toLocaleString('zh-CN')} Token
      {state}{currentSegment ? ` · Segment ${currentSegment}` : ''}
      {' · '}已压缩 {compactCount} 次
    </p>
  </section>
}

/* ---------- 事件流 ---------- */

function TraceRow({ item }: { item: TraceFeedItem }) {
  const actor = actorOf(item.actor)
  const chips = <>
    <i className={`rs-feed-dot ${actor.className}`} aria-hidden="true" />
    <span className={`rs-feed-chip ${actor.className}`}>{actor.label}</span>
    <span className={`rs-feed-kind kind-${item.kind}`}>{item.kind}</span>
  </>
  if (!item.tool) {
    return <div className="rs-feed-row">
      {chips}
      <span className="rs-feed-text">{item.text}</span>
      <time>{item.at ? formatTime(item.at) : ''}</time>
    </div>
  }
  const { call, result, durationMs } = item.tool
  const state = toolStateOf(result)
  return <details className="rs-tool" data-tool-call-id={String(call.toolCallId ?? '')}>
    <summary>
      {chips}
      <strong className="rs-feed-text">{String(call.name ?? '工具')}</strong>
      <span className={`rs-tool-state is-${state.tone}`}>{state.label}</span>
      <small>{durationMs !== null ? `耗时 ${durationMs.toLocaleString('zh-CN')} 毫秒`
        : typeof call.startedAt === 'string' && call.startedAt ? `开始 ${formatTime(String(call.startedAt))}` : '未开始'}</small>
    </summary>
    <div className="rs-tool-body">
      <p className="v-eyebrow">输入参数</p>
      <JsonBlock value={call.input} />
      {result && <>
        <p className="v-eyebrow">{state.tone === 'error' ? '错误信息' : '返回结果（用户视图）'}</p>
        <ToolResultSummary result={result} />
        <JsonBlock value={result.result} />
      </>}
    </div>
  </details>
}

type TraceFeedNode =
  | { kind: 'item'; item: TraceFeedItem }
  | { kind: 'group'; domain: string; at: string; status: string; items: TraceFeedItem[] }

const FEED_PAGE = 120
const FEED_KINDS = ['全部', '模型', '工具', '系统', '压缩'] as const
type FeedKind = typeof FEED_KINDS[number]

function TraceFeed({ record }: { record: ResearchRecord | null }) {
  const [kind, setKind] = useState<FeedKind>('全部')
  const [limit, setLimit] = useState(FEED_PAGE)
  useEffect(() => { setKind('全部'); setLimit(FEED_PAGE) }, [record?.id])
  const mainItems: TraceFeedItem[] = []
  const main = record?.mainAgent
  if (main?.waitReason) {
    mainItems.push({
      at: main.waitReason.startedAt, actor: 'main', kind: '系统',
      text: `等待：${main.waitReason.target} · ${formatTime(main.waitReason.startedAt)}`,
      tone: 'muted',
    })
  }
  mainItems.push(...buildAgentFeed('main', {
    events: mainTrace(record), modelAttempts: main?.modelAttempts,
  }))
  mainItems.sort((a, b) => a.at.localeCompare(b.at))
  const groups = (record?.specialistAgents ?? []).flatMap((agent) => {
    if (!agent.domain) return []
    return [{
      domain: agent.domain,
      at: String(agent.events?.[0]?.createdAt ?? ''),
      status: agent.execution?.status ?? agent.status ?? 'not_started',
      items: buildAgentFeed(agent.domain, agent),
    }]
  })
  const nodes: TraceFeedNode[] = []
  const placed = new Set<string>()
  for (const item of mainItems) {
    nodes.push({ kind: 'item', item })
    const group = item.anchorDomain ? groups.find(({ domain }) => domain === item.anchorDomain) : undefined
    if (group && !placed.has(group.domain)) {
      nodes.push({ kind: 'group', ...group })
      placed.add(group.domain)
    }
  }
  for (const group of groups.filter(({ domain }) => !placed.has(domain))) {
    const index = nodes.findIndex((node) => (
      (node.kind === 'item' ? node.item.at : node.at) > group.at
    ))
    const node: TraceFeedNode = { kind: 'group', ...group }
    if (index === -1) nodes.push(node)
    else nodes.splice(index, 0, node)
  }
  const counts = new Map<FeedKind, number>([['全部', 0], ['模型', 0], ['工具', 0], ['系统', 0], ['压缩', 0]])
  for (const item of mainItems) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1)
  for (const group of groups) {
    for (const item of group.items) counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1)
  }
  counts.set('全部', [...counts.entries()]
    .filter(([key]) => key !== '全部')
    .reduce((total, [, value]) => total + value, 0))
  if (!nodes.length) {
    const terminal = ['completed', 'partial'].includes(record?.status ?? '')
    return <EmptyState
      title={terminal ? `${statusLabel(record?.status ?? '')}，无轨迹事件` : '还没有轨迹事件'}
      hint="轨迹只记录主 Agent 与专项 Agent 的模型请求、工具调用和上下文压缩；纯文本增量与心跳状态不进入事件流。"
    />
  }
  const filtered = nodes.filter((node) => kind === '全部' || node.kind === 'group'
    || node.item.kind === kind)
  const visible = filtered.slice(0, limit)
  const hidden = filtered.length - visible.length
  return <div className="rs-feed-wrap">
    <div className="rs-feed-filter" role="group" aria-label="按事件类型筛选">
      {FEED_KINDS.map((item) => <button
        key={item}
        type="button"
        className="rs-feed-filter-item"
        aria-pressed={kind === item}
        onClick={() => { setKind(item); setLimit(FEED_PAGE) }}
      >{item}<small>{counts.get(item) ?? 0}</small></button>)}
    </div>
    {!visible.length
      ? <EmptyState title={`没有${kind}事件`} hint="换一个类型，或切回「全部」查看完整事件流。" />
      : <ol className="rs-feed">
        {visible.map((node, index) => {
          if (node.kind === 'item') {
            return <li key={index} className={`rs-feed-item tone-${node.item.tone}`}>
              <TraceRow item={node.item} />
            </li>
          }
          const actor = actorOf(node.domain)
          const tone = ['failed', 'budget_exhausted'].includes(node.status) ? 'error'
            : node.status === 'not_started' ? 'muted' : 'ok'
          if (!node.items.length) {
            return <li key={index} className={`rs-feed-item tone-${tone}`}>
              <div className="rs-feed-row">
                <i className={`rs-feed-dot ${actor.className}`} aria-hidden="true" />
                <span className={`rs-feed-chip ${actor.className}`}>{actor.label}</span>
                <span className="rs-feed-kind kind-专项">专项</span>
                <span className="rs-feed-text">{statusLabel(node.status)}，无轨迹事件</span>
                <time>{node.at ? formatTime(node.at) : ''}</time>
              </div>
            </li>
          }
          return <li key={index} className={`rs-feed-group tone-${tone}`}>
            <details>
              <summary>
                <i className={`rs-feed-dot ${actor.className}`} aria-hidden="true" />
                <span className={`rs-feed-chip ${actor.className}`}>{actor.label}</span>
                <span className="rs-feed-kind kind-专项">专项</span>
                <span className="rs-feed-text">{node.items.length} 条轨迹事件 · {statusLabel(node.status)}</span>
                <time>{node.at ? formatTime(node.at) : ''}</time>
              </summary>
              <ol className="rs-feed is-sub">
                {node.items.map((item, subIndex) => (
                  <li key={subIndex} className={`rs-feed-item tone-${item.tone}`}>
                    <TraceRow item={item} />
                  </li>
                ))}
              </ol>
            </details>
          </li>
        })}
      </ol>}
    {hidden > 0 && <button
      type="button"
      className="v-btn v-btn-quiet rs-feed-more"
      onClick={() => setLimit((current) => current + FEED_PAGE)}
    >显示更多轨迹事件 · 还有 {hidden} 条</button>}
  </div>
}

/* ---------- 冻结金融上下文 ---------- */

export function FinancialContextTrace({ trace }: { trace: Array<Record<string, unknown>> }) {
  const financialContext = trace.find((entry) => entry.type === 'financial_context')
  const capabilities = Array.isArray(financialContext?.capabilities)
    ? financialContext.capabilities.map(asRecord) : []
  if (!capabilities.length) return null
  return <DisclosureSection title="冻结金融上下文" hint={`${capabilities.length} 项能力 · 研究启动时冻结的数据快照`}>
    <div className="rs-sources">{capabilities.map((capability) => (
      <CapabilityTrace key={String(capability.capability)} capability={capability} />
    ))}</div>
  </DisclosureSection>
}

/* ---------- Token 用量 ---------- */

function cacheRate(attempts: ModelAttempt[]): string {
  const reported = attempts.filter(({ usageStatus }) => usageStatus !== 'unknown')
  const ready = reported.length > 0 && reported.every(({ usage }) => (
    usage.input !== null && usage.cacheRead !== null && usage.cacheWrite !== null
  ))
  if (!ready) return 'N/A'
  const base = reported.reduce((sum, { usage }) => (
    sum + usage.input! + usage.cacheRead! + usage.cacheWrite!
  ), 0)
  if (base <= 0) return 'N/A'
  return `${(reported.reduce((sum, { usage }) => sum + usage.cacheRead!, 0) / base * 100).toFixed(1)}%`
}

export function TokenUsageTable({ record }: { record: ResearchRecord | null }) {
  const rows: Array<{ label: string; usage: ReturnType<typeof aggregateModelTokenUsage>; rate: string }> = []
  const addAgent = (label: string, attempts: ModelAttempt[]) => {
    const turns = attempts.filter(({ kind }) => kind === 'turn')
    if (turns.length) rows.push({
      label, usage: aggregateModelTokenUsage(turns), rate: cacheRate(turns),
    })
  }
  addAgent('主 Agent', record?.mainAgent?.modelAttempts ?? [])
  for (const agent of record?.specialistAgents ?? []) addAgent(
    `${specialistLabel(agent.domain)}专项`, agent.modelAttempts ?? [],
  )
  const compactions = [
    ...(record?.mainAgent?.modelAttempts ?? []),
    ...(record?.specialistAgents ?? []).flatMap((agent) => agent.modelAttempts ?? []),
  ].filter(({ kind }) => kind === 'compaction')
  if (compactions.length) rows.push({
    label: 'Compaction', usage: aggregateModelTokenUsage(compactions), rate: cacheRate(compactions),
  })
  if (!rows.length) return null
  return <DisclosureSection title="Token 用量明细" hint={`${rows.length} 组 · 按 Agent 与 Compaction 分开统计`}>
    <div className="v-table-wrap is-responsive">
      <table className="v-table" aria-label="Token 用量明细">
        <thead><tr>
          <th>Agent</th><th>请求</th><th>Input</th><th>Cache Read</th><th>Cache Write</th>
          <th>Output</th><th>Total</th><th>Coverage</th><th>缓存命中率</th>
        </tr></thead>
        <tbody>{rows.map((row) => <tr key={row.label}>
          <td>{row.label}</td>
          <td data-label="请求">{row.usage.attempts}</td>
          <td data-label="Input">{formatOptionalNumber(row.usage.input)}</td>
          <td data-label="Cache Read">{formatOptionalNumber(row.usage.cacheRead)}</td>
          <td data-label="Cache Write">{formatOptionalNumber(row.usage.cacheWrite)}</td>
          <td data-label="Output">{formatOptionalNumber(row.usage.output)}</td>
          <td data-label="Total">{formatOptionalNumber(row.usage.total)}</td>
          <td data-label="Coverage">{(row.usage.coverage * 100).toFixed(1)}%</td>
          <td data-label="缓存命中率">{row.rate}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </DisclosureSection>
}

/* ---------- 开发者信息 ---------- */

export function TraceDeveloperInfo({ record }: { record: ResearchRecord | null }) {
  const main = record?.mainAgent
  const segments = main?.segments ?? []
  return <DisclosureSection title="开发者信息" hint="Session、Segment、Compaction 与原始事件计数">
    <div className="rs-dev">
      {main?.execution && <p>Session {main.id} · Execution {main.execution.id} · Generation {main.execution.generation}</p>}
      {!!segments.length && <p>{segments.map((segment) => (
        `Segment ${segment.ordinal}${segment.parentSegmentId
          ? `（源自 Segment ${segments.find(({ id }) => id === segment.parentSegmentId)?.ordinal ?? '?'}）` : ''}`
      )).join(' · ')}</p>}
      {!!main?.compactionAttempts?.length && <ol>{main.compactionAttempts.map((attempt) => (
        <li key={`${attempt.compactionId}:${attempt.attempt}`}>
          Compaction 尝试 {attempt.attempt} · {statusLabel(attempt.status)}
          {' · '}{attempt.usage?.totalTokens?.toLocaleString('zh-CN') ?? 'usage 未返回'} Token
          {' · '}{(attempt.durationMs / 1000).toFixed(2)} 秒
        </li>
      ))}</ol>}
      {(record?.specialistAgents ?? []).filter((agent) => agent.id).map((agent) => (
        <p key={agent.id}>{specialistLabel(agent.domain)}专项 · Session {agent.id}
          {agent.execution ? ` · Execution ${agent.execution.id}` : ''}</p>
      ))}
      <p>底层共保存 {mainTrace(record).length} 条原始事件，用于排查和审计；此处不逐条渲染模型 token。完整工具输入与结果请使用研究导出。</p>
    </div>
  </DisclosureSection>
}

/* ---------- 轨迹视图 ---------- */

function countToolCalls(record: ResearchRecord | null) {
  const agents: Array<MainAgent | SpecialistAgent> = [
    ...(record?.mainAgent ? [record.mainAgent] : []),
    ...(record?.specialistAgents ?? []),
  ]
  return agents.reduce((total, agent) => total + pairToolEvents(
    (agent.events ?? []) as Array<Record<string, unknown>>,
  ).length, 0)
}

export function ResearchTraceView({ record, pending, failed, onRetry }: {
  record: ResearchRecord | null
  pending: boolean
  failed: boolean
  onRetry: () => void
}) {
  const main = record?.mainAgent
  const allAttempts = [
    ...(main?.modelAttempts ?? []),
    ...(record?.specialistAgents ?? []).flatMap((agent) => agent.modelAttempts ?? []),
  ]
  const usage = aggregateModelTokenUsage(allAttempts)
  const times = allAttempts
    .flatMap((attempt) => [Date.parse(attempt.createdAt), attempt.completedAt ? Date.parse(attempt.completedAt) : Number.NaN])
    .filter(Number.isFinite)
  const duration = times.length > 1 ? Math.max(...times) - Math.min(...times) : Number.NaN
  const specialistCount = (record?.specialistAgents ?? []).length
  return <section className="rs-trace" role="region" aria-label="研究轨迹">
    <header className="rs-trace-head">
      <p className="v-eyebrow">研究轨迹</p>
      <h2>执行时间轴与事件流</h2>
      {allAttempts.length > 0 && <p className="rs-trace-total">
        研究合计 {usage.attempts} 次 attempt · 已上报 {usage.reportedAttempts}
        {' · '}Coverage {(usage.coverage * 100).toFixed(1)}%
        {' · '}Input {formatOptionalNumber(usage.input)}
        {' · '}Cache Read {formatOptionalNumber(usage.cacheRead)}
        {' · '}Cache Write {formatOptionalNumber(usage.cacheWrite)}
        {' · '}Output {formatOptionalNumber(usage.output)}
        {' · '}Total {formatOptionalNumber(usage.total)}
      </p>}
    </header>
    {failed
      ? <Banner action={<button type="button" className="v-btn v-btn-sm" onClick={onRetry}>重新读取轨迹</button>}>
        轨迹读取失败：底层审计接口没有返回数据。
      </Banner>
      : pending
        ? <Skeleton rows={6} label="正在读取研究轨迹" />
        : !record
          ? <EmptyState title="尚未选择研究记录" hint="在左侧列表选择一份研究后查看它的执行轨迹。" />
          : <>
            <Metrics items={[
              { label: '执行跨度', value: Number.isFinite(duration) ? formatDuration(duration) : '未知' },
              { label: '模型请求', value: String(allAttempts.length) },
              { label: '工具调用', value: String(countToolCalls(record)) },
              { label: '专项 Agent', value: `${(record.specialistAgents ?? []).filter((agent) => agent.id).length} / ${specialistCount || 3}` },
              { label: '轨迹事件', value: String(mainTrace(record).length) },
            ]} />
            <TraceContextLine agent={main} />
            <section className="rs-block" aria-label="执行时间轴">
              <h3>执行时间轴</h3>
              <TraceTimeline record={record} />
            </section>
            <FinancialContextTrace trace={mainTrace(record) as Array<Record<string, unknown>>} />
            <section className="rs-block" aria-label="事件流">
              <h3>事件流</h3>
              <TraceFeed record={record} />
            </section>
            <TokenUsageTable record={record} />
            <TraceDeveloperInfo record={record} />
          </>}
  </section>
}
