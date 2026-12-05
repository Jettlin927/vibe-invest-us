import type { FormEvent } from 'react'
import type {
  ProfitProtectionOverview, ProfitProtectionStatus, RuntimeSettings, RuntimeSettingsResponse, SystemHealth,
  TokenUsageAggregate, TrackingEvent, TrackingRun, TrackingRunDetail, TrackingTarget, WatchlistItem,
} from '@vibe-invest/contracts'

export type Page = 'workbench' | 'overview' | 'tracking' | 'analysis' | 'research' | 'conversation' | 'portfolio' | 'settings'

export type Position = { symbol: string; quantity: number; averageCost: number }
export type PortfolioPosition = Position & {
  costAmount: number; marketPrice: number | null; marketValue: number | null
  unrealizedProfitLoss: number | null; unrealizedReturn: number | null; portfolioWeight: number | null
  dailyChange?: number | null; dailyReturn?: number | null
}
export type QuoteFreshness = {
  observedAt: string | null; sources: string[]; fetchedAt: string; cached: boolean
}
export type PortfolioOverview = {
  cash: number; totalCost: number; totalMarketValue: number | null; totalEquity: number | null
  principal: number | null
  recovery: { shortfall: number; requiredReturn: number | null } | null
  totalUnrealizedProfitLoss: number | null; totalUnrealizedReturn: number | null
  pricedPositionCount: number; unpricedPositionCount: number; positions: PortfolioPosition[]
  quotes?: QuoteFreshness
}
export type PortfolioEquitySnapshot = {
  marketDay: string; totalEquity: number; totalMarketValue: number; cash: number
  holdingsCount: number; pricedCount: number; observedAt: string; afterClose: boolean
  dailyChange: number | null; dailyReturn: number | null
}
export type PortfolioEvent = {
  id: string; kind: 'buy' | 'sell' | 'cash_adjust' | 'reconcile'
  symbol: string | null; quantity: number | null; price: number | null
  amount: number | null; realizedProfitLoss: number | null; note: string; createdAt: string
}
export type ResearchSummary = { id: string; symbol: string; status: string; terminal?: boolean; createdAt?: string; reportCreatedAt?: string | null; error?: string | null; starred?: boolean; note?: string; report?: { title?: string; trend?: string } }
export type Fact = { id: string; type: string; value: unknown; observedAt: string; fetchedAt?: string; source: string; sourceReference: string; marketSession?: 'regular' | 'regular_close' | 'pre_market' | 'after_hours' }
export type Report = {
  title?: string; marketState?: string; trend?: string; drivers?: string[]
  supportingEvidence?: string[]; contraryEvidence?: string[]
  keyJudgments?: Array<{ judgment: string; evidence: string[] }>
  scenarios?: Array<{ name: string; condition: string; outcome: string }>
  invalidationConditions?: string[]; valuation?: string | null
  personalImpact?: string | null; conditionalSuggestion?: string | null
  limitations?: string[]
}
export type ModelAttempt = {
  id: string; executionId: string; kind: 'turn' | 'compaction'; turnIndex: number
  status: string; usageStatus: 'complete' | 'partial' | 'unknown'
  usage: {
    input: number | null; cacheRead: number | null; cacheWrite: number | null
    output: number | null; total: number | null
  }
  durationMs: number | null; createdAt: string; completedAt: string | null
}
export type TokenUsage = TokenUsageAggregate
export type MainAgentEvent = {
  sequence: number; type?: string; status?: string; createdAt: string
  previousExecutionId?: string; executionId?: string
  message?: string; messageId?: string; text?: string
  contextTokens?: number; contextWindow?: number; reserveTokens?: number
  keepRecentTokens?: number; durationMs?: number; tokensAfter?: number
  estimated?: boolean
  usage?: { input?: number; output?: number; totalTokens?: number }
  waitReason?: { kind: string; target: string; startedAt: string } | null
  [key: string]: unknown
}
export type ResearchRecord = ResearchSummary & {
  report?: Report
  facts: Fact[]
  trace?: Array<Record<string, unknown>>
  messages?: Array<{
    sequence: number; type?: string; createdAt: string
    message?: string; messageId?: string; text?: string
  }>
  selectedReportVersion?: { id: string; version: number; createdAt: string }
  reportVersions?: Array<{ id?: string; version: number; createdAt: string; report: { title?: string } }>
  snapshot?: { gaps?: Array<{ capability?: string; reason?: string; details?: Record<string, unknown> }> }
  gaps?: Array<{ capability?: string; reason?: string; path?: string; details?: Record<string, unknown> }>
  mainAgent?: {
    id: string; status: string
    waitReason: { kind: string; target: string; startedAt: string } | null
    execution?: { id: string; generation: number; status: string }
    segments?: Array<{
      id: string; ordinal: number; parentSegmentId?: string | null; createdAt: string
    }>
    events?: MainAgentEvent[]
    compactionAttempts?: Array<{
      compactionId: string; attempt: number; status: string; durationMs: number
      usage: { input?: number; cacheRead?: number; cacheWrite?: number; output?: number; totalTokens?: number } | null
    }>
    modelAttempts?: ModelAttempt[]
    tokenUsage?: TokenUsage
  }
  specialistAgents?: Array<{
    id?: string; domain: string; status?: string
    researchQuestion?: string; reason?: string
    execution?: { id: string; generation: number; status: string }
    segments?: NonNullable<ResearchRecord['mainAgent']>['segments']
    events?: Array<MainAgentEvent & { name?: string }>
    compactionAttempts?: NonNullable<ResearchRecord['mainAgent']>['compactionAttempts']
    modelAttempts?: ModelAttempt[]
    tokenUsage?: TokenUsage
    reportVersion?: { version: number; report: {
      gaps?: Array<{ capability?: string; reason?: string; impact?: string }>
      keyJudgments?: Array<{ statement?: string; direction?: string; confidence?: string }>
      targetPrice?: { method?: string; range?: { low?: number; high?: number }; asOf?: string }
    } }
  }>
}
export type ConversationSource = {
  sourceRecordId: string; title: string; href: string | null; available: boolean
  reportVersions: Array<{id: string; version: number}>; messageSequences: number[]; readAt: string
}
export type ConversationThread = {
  id: string; capability: string; parentThreadId?: string | null; title: string | null
  status: string; createdAt: string; updatedAt: string; sessionId: string; executionId: string
  sources?: ConversationSource[]
}
export type ConversationEvent = { sequence: number; type?: string; createdAt?: string; [key: string]: unknown }
export type ChatMessage = {
  key: string; role: 'user' | 'assistant'; text: string; streaming?: boolean; createdAt?: string
}
export type ChatProjectionEvent = {
  sequence: number; type?: string; message?: unknown; text?: unknown; createdAt?: string
}

/* ---------- 页面 props 契约（外壳与页面模块之间唯一接口；与拆分前的签名保持一致） ---------- */

export type OverviewProps = {
  records: ResearchSummary[]; selected: ResearchRecord | null; positions: Position[]
  health: SystemHealth | null; modelConfigured: boolean
  onNavigate: (page: Page) => void; onOpen: (id: string) => Promise<void>
  /** 时间轨预览：按需读取某条研究的完整记录，不改动当前选中项。 */
  onLoadPreview?: (id: string) => Promise<ResearchRecord | null>
}

export type AnalysisPageProps = {
  symbol: string; setSymbol: (value: string) => void; status: string; stages: string[]; active: boolean
  onStart: (horizon: import('@vibe-invest/contracts').AnalysisHorizon, focusPrompt: string) => Promise<void>; onCancel: () => Promise<void>
  health: SystemHealth | null; modelConfigured: boolean
  records: ResearchSummary[]; onOpen: (id: string) => Promise<void>
}

export type ConversationPageProps = {
  initialMessage: string
  threads: ConversationThread[]; thread: ConversationThread | null; events: ConversationEvent[]
  busy: boolean
  onOpen: (id: string) => Promise<void>
  onNew: () => void
  onCreate: (event: FormEvent<HTMLFormElement>) => Promise<void>
  onSend: (event: FormEvent<HTMLFormElement>) => Promise<void>
  onCancel: () => Promise<void>
}

export type ResearchPageProps = {
  onContinue: () => void; continueDisabled: boolean
  records: ResearchSummary[]; record: ResearchRecord | null; onOpen: (id: string) => Promise<void>
  onOpenTrace: (id: string) => Promise<void>
  onUpdate: (event: FormEvent<HTMLFormElement>) => Promise<void>; onDelete: () => Promise<void>
  deleting: boolean
  onResume: () => Promise<void>
  onFollowUp: (event: FormEvent<HTMLFormElement>) => Promise<void>
  onReanalyze: () => Promise<void>
  freshnessDays: number | null
}

export type PortfolioPageProps = {
  portfolio: PortfolioOverview
  history: PortfolioEquitySnapshot[]
  events: PortfolioEvent[]
  protection: ProfitProtectionOverview
  loaded: boolean
  loadFailed: boolean
  refreshing: boolean
  onRefreshQuotes: (automatic?: boolean) => Promise<void>
  onSave: (event: FormEvent<HTMLFormElement>) => Promise<void>
  onSaveCash: (event: FormEvent<HTMLFormElement>) => Promise<void>
  onSavePrincipal: (principal: number | null) => Promise<boolean>
  onBuy: (symbol: string, quantity: number, price: number) => Promise<boolean>
  onReduce: (symbol: string, quantity: number, price: number) => Promise<boolean>
  onSaveProtection: (symbol: string, input: {
    anchorPrice: number; invalidationPrice: number; coreRatio: number; maxPortfolioWeight: number
    earningsDate: string | null; earningsRiskStartsAt: string | null
  }) => Promise<boolean>
  onAcknowledgeProtection: (id: string) => Promise<void>
  onDelete: (symbol: string) => Promise<void>
}

export type SettingsPageProps = {
  health: SystemHealth | null; modelConfigured: boolean; settings: RuntimeSettingsResponse | null
  onReload: () => Promise<void>
}

export type TrackingOverview = {
  watchlist: WatchlistItem[]
  targets: TrackingTarget[]
  activeScan: TrackingRun | null
  latestScan: TrackingRunDetail | null
  events: TrackingEvent[]
}

export type TrackingResearchRecord = { id: string; symbol: string; createdAt?: string; reportCreatedAt?: string | null; report?: { title?: string } }

export type TrackingPageProps = {
  overview: TrackingOverview | null
  available?: boolean | null
  lastScan?: TrackingRunDetail | null
  loading: boolean
  scanning: boolean
  onWatch: (symbol: string, note: string) => Promise<boolean>
  onUnwatch: (symbol: string) => Promise<void>
  onScan: () => Promise<void>
  onAnalyze: (event: TrackingEvent, researchId?: string) => Promise<void>
  researchBusy?: boolean
  researchRecords?: TrackingResearchRecord[]
  onOpenResearch?: (id: string) => Promise<void>
}

export type WorkbenchPageProps = {
  pageId?: string
  onOpen: (id?: string) => void
}

export type { ProfitProtectionOverview, ProfitProtectionStatus, RuntimeSettings, RuntimeSettingsResponse, SystemHealth, TrackingEvent, TrackingRun, TrackingRunDetail }
