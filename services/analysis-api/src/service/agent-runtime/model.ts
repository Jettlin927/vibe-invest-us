import type { createModels, FauxResponseStep, Tool } from '@earendil-works/pi-ai'
import type { AnalysisHorizon, ResearchStage, RuntimeSettings } from '@vibe-invest/contracts'

import type { ActiveBudget } from '../runtime-policy.js'
import { createProjectedPiModel } from './projected-pi-model.js'
import type { PiAgentAdapterContent, PiAgentAdapterMessage } from '../../adapters/pi-agent-adapter.js'

type Fact = {
  id: string
  type: string
  value: unknown
  observedAt: string
  fetchedAt: string
  source: string
  sourceReference: string
  evidenceLevel?: string
}

import type { AnalysisReport } from '@vibe-invest/domain/report-view'
export type { AnalysisReport } from '@vibe-invest/domain/report-view'

type TraceEntry =
  | { type: 'system_prompt'; content: string; operationId?: string }
  | { type: 'user_input'; content: string; operationId?: string }
  | { type: 'runtime_context'; content: RuntimeContext; operationId?: string }
  | { type: 'runtime_resume'; content: RuntimeResume; operationId?: string }
  | { type: 'runtime_follow_up'; content: RuntimeFollowUp; operationId?: string }
  | { type: 'runtime_policy'; settings: RuntimeSettings; operationId?: string }
  | {
    type: 'assistant_message'
    content: PiAgentAdapterContent[]
    stopReason: string
    usage: unknown
    operationId: string
  }
  | { type: 'model_event'; event: unknown; operationId?: string }
  | {
    type: 'memo_model_result'; phase: 'draft' | 'critic' | 'revision'; evidenceCount: number
    outcome: 'json' | 'empty' | 'unexpected_tool' | 'failed'; requestedTools: string[]
    stopReason?: string; operationId: string
  }
  | {
    type: 'tool_call'; name: string; toolCallId: string
    input: unknown; startedAt: string; operationId: string; requestedTool?: string
  }
  | {
    type: 'tool_result'; name: string; toolCallId: string; result: unknown; isError: boolean
    startedAt: string | null; completedAt: string; completionOrder: number
    notStarted?: boolean; operationId: string
  }
  | { type: 'cancelled'; operationId?: string }
  | {
    type: 'tool_projection'
    projectionId: string
    version: number
    visibleToolNames: string[]
    operationId: string
  }
  | {
    type: 'web_search_eligibility'; query: string; eligible: boolean
    reasons: Array<{ source: string; reason: string }>; operationId: string
  }
  | {
    type: 'runtime_turn_advanced'; toolRounds: number; activeElapsedMs: number
    stage: 'research' | 'finalization'; operationId: string
  }
  | {
    type: 'compaction'; status: 'completed' | 'failed'; operationId: string
    segmentId?: string; attempts?: number; contextTokens?: number; contextWindow?: number
    reserveTokens?: number; keepRecentTokens?: number; tokensAfter?: number
    estimated?: boolean
    usage?: unknown; durationMs?: number
    attemptResults?: Array<{ attempt: number; durationMs: number; usage: unknown }>
  }
  | {
    type: 'context_usage'; operationId: string
    contextTokens: number; contextWindow: number; reserveTokens: number
    keepRecentTokens: number; estimated: boolean
  }

export type ModelEvent =
  | {
    type: 'lifecycle'
    status: 'running_model' | 'running_tools' | 'waiting_for_specialists'
      | 'finalizing' | 'budget_exhausted'
    operationId: string
    waitTarget?: string
  }
  | { type: 'research_stage'; stage: ResearchStage; operationId: string }
  | { type: 'text_delta'; text: string; operationId?: string }
  | { type: 'trace'; entry: TraceEntry }
  | {
    type: 'completed'
    report: AnalysisReport
    reportVersion?: {
      kind: 'integrated' | 'specialist'
      report: Record<string, unknown>
    }
    usage?: unknown
    stopReason?: string
    operationId?: string
  }
  | { type: 'cancelled'; operationId?: string }
  | {
    type: 'chat_completed'; text: string; usage?: unknown; stopReason?: string
    operationId?: string
  }
  | {
    type: 'artifact_completed'; kind: 'research_report'
    report: Record<string, unknown>; operationId?: string
  }

export type AnalyzeInput = {
  executionId: string
  runtimeSettings: RuntimeSettings
  symbol: string
  systemPrompt: string
  agentMode?: 'flat'
  memo?: { horizon: AnalysisHorizon; focusPrompt: string | null; hasPosition: boolean }
  userPrompt?: string
  runtimeContext?: RuntimeContext
  runtimeResume?: RuntimeResume
  runtimeFollowUp?: RuntimeFollowUp
  knownFacts: Fact[]
  /** 短编号 → 真实 fact.id；提交报告时由服务端回填。 */
  factAliases?: Record<string, string>
  refreshKnownFacts?: () => Promise<Fact[]>
  finalizationOnly?: boolean
  priorSpecialistOutcomes?: Array<{
    domain: 'news' | 'fundamental_valuation' | 'technical'
    outcome: Record<string, unknown>
  }>
  onSpecialistOutcome?: (
    domain: 'news' | 'fundamental_valuation' | 'technical', outcome: Record<string, unknown>,
  ) => void
  fetchFinancialContext: (
    symbol: string,
    signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  searchNewsCandidates?: AnalyzeNewsInput['searchNewsCandidates']
  searchWebEvidence?: NonNullable<AnalyzeNewsInput['searchWebEvidence']>
  readNewsDocument?: AnalyzeNewsInput['readNewsDocument']
  listCompanyEvents?: AnalyzeNewsInput['listCompanyEvents']
  getFinancialOverview?: AnalyzeFundamentalInput['getFinancialOverview']
  getFinancialMetricSeries?: AnalyzeFundamentalInput['getFinancialMetricSeries']
  getValuationEvidence?: AnalyzeFundamentalInput['getValuationEvidence']
  readFilingDocument?: AnalyzeFundamentalInput['readFilingDocument']
  getTechnicalEvidence?: AnalyzeTechnicalInput['getTechnicalEvidence']
  getPriceWindow?: AnalyzeTechnicalInput['getPriceWindow']
  financialContextToolViews?: FinancialContextToolViews
  prepareSpecialistBatch?: (requests: Array<{
    domain: 'news' | 'fundamental_valuation' | 'technical'
    researchQuestion: string
    reason: string
  }>, batchId: string) => Promise<Array<{
    domain: 'news' | 'fundamental_valuation' | 'technical'
    sessionId: string
    executionId: string
    created: boolean
  }>>
  runNewsSpecialist?: (input: {
    launch: boolean
    researchQuestion: string
    reason: string
    prepared?: { sessionId: string; executionId: string; created: boolean }
  }) => Promise<Record<string, unknown>>
  runFundamentalSpecialist?: (input: {
    launch: boolean
    researchQuestion: string
    reason: string
    prepared?: { sessionId: string; executionId: string; created: boolean }
  }) => Promise<Record<string, unknown>>
  runTechnicalSpecialist?: (input: {
    launch: boolean
    researchQuestion: string
    reason: string
    prepared?: { sessionId: string; executionId: string; created: boolean }
  }) => Promise<Record<string, unknown>>
  signal?: AbortSignal
  executionDeadlineSignal?: AbortSignal
  activeBudget?: ActiveBudget
  acquireModelSlot?: (signal: AbortSignal) => Promise<() => void>
  acquireToolSlot?: (signal: AbortSignal) => Promise<() => void>
  toolRuntime?: ToolRuntime
}

export type AnalyzeNewsInput = {
  executionId: string
  runtimeSettings: RuntimeSettings
  symbol: string
  systemPrompt: string
  researchQuestion: string
  runtimeResume?: RuntimeResume
  knownFacts: Fact[]
  factAliases?: Record<string, string>
  searchNewsCandidates: (
    query: string, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  searchWebEvidence?: (
    query: string, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  readNewsDocument: (
    candidate: Fact, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  listCompanyEvents: (
    symbol: string, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  signal?: AbortSignal
  executionDeadlineSignal?: AbortSignal
  activeBudget?: ActiveBudget
  acquireModelSlot?: (signal: AbortSignal) => Promise<() => void>
  acquireToolSlot?: (signal: AbortSignal) => Promise<() => void>
  toolRuntime: ToolRuntime
}

export type AnalyzeFundamentalInput = {
  executionId: string
  runtimeSettings: RuntimeSettings
  symbol: string
  systemPrompt: string
  researchQuestion: string
  runtimeResume?: RuntimeResume
  knownFacts: Fact[]
  factAliases?: Record<string, string>
  getFinancialOverview: (
    symbol: string, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  getFinancialMetricSeries: (
    symbol: string, metric: string, cursor: string | undefined, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  getValuationEvidence: (
    symbol: string, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  readFilingDocument: (
    symbol: string, filingId: string, cursor: string | undefined, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  listCompanyEvents: (
    symbol: string, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  signal?: AbortSignal
  executionDeadlineSignal?: AbortSignal
  activeBudget?: ActiveBudget
  acquireModelSlot?: (signal: AbortSignal) => Promise<() => void>
  acquireToolSlot?: (signal: AbortSignal) => Promise<() => void>
  toolRuntime: ToolRuntime
}

export type AnalyzeTechnicalInput = {
  executionId: string
  runtimeSettings: RuntimeSettings
  symbol: string
  systemPrompt: string
  researchQuestion: string
  runtimeResume?: RuntimeResume
  knownFacts: Fact[]
  factAliases?: Record<string, string>
  getTechnicalEvidence: (
    symbol: string, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  getPriceWindow: (
    symbol: string, startDate: string, endDate: string,
    cursor: string | undefined, signal: AbortSignal,
  ) => Promise<{ facts: Fact[]; [key: string]: unknown }>
  signal?: AbortSignal
  executionDeadlineSignal?: AbortSignal
  activeBudget?: ActiveBudget
  acquireModelSlot?: (signal: AbortSignal) => Promise<() => void>
  acquireToolSlot?: (signal: AbortSignal) => Promise<() => void>
  toolRuntime: ToolRuntime
}

export type FinancialContextToolViews = {
  model: { facts: Fact[]; [key: string]: unknown }
  retained: { facts: Fact[]; [key: string]: unknown }
}

export type RuntimeContext = {
  role: 'runtime_context'
  generatedBy: 'product_runtime'
  isUserInput: false
  content: Record<string, unknown>
}

export type RuntimeResume = {
  role: 'runtime_resume'
  generatedBy: 'product_runtime'
  isUserInput: false
  content: Record<string, unknown> & {
    compactionSummary?: Record<string, unknown>
    reusableToolResults?: Array<{
      toolName: string
      factIds: string[]
      modelProjection: Record<string, unknown>
    }>
  }
}

export type RuntimeFollowUp = {
  role: 'runtime_follow_up'
  generatedBy: 'product_runtime'
  isUserInput: false
  content: Record<string, unknown> & {
    message: string
    baseReportVersion: number | null
    updateReport: boolean
    intent: 'chat' | 'request_report_update'
    conversationHistory: Array<{ role: 'user' | 'assistant'; text: string }>
  }
}

export type ToolRuntime = {
  ensureProjection(input: {
    executionId: string
    role: 'main' | 'fundamental' | 'news' | 'technical'
    stage: 'research' | 'finalization'
    tools: Tool[]
    createdAt: string
    causativeEvent?: { operationId: string; payload: Record<string, unknown> }
  }): Promise<{ id: string; version: number }>
  recordModelRequest(input: {
    requestId: string
    executionId: string
    projectionId: string
    turnIndex: number
    kind?: 'turn' | 'compaction'
    createdAt: string
  }): Promise<void>
  completeModelRequest?(input: {
    requestId: string; executionId: string
    status: 'completed' | 'failed' | 'cancelled' | 'outcome_unknown'
    usageStatus: 'complete' | 'partial' | 'unknown'
    usage: {
      input: number | null; cacheRead: number | null; cacheWrite: number | null
      output: number | null; total: number | null
    }
    completedAt: string
  }): Promise<void>
  beginToolBatch(input: {
    id: string
    executionId: string
    projectionId: string
    turnIndex: number
    calls: Array<{
      toolCallId: string
      toolName: string
      position: number
      operationId?: string
      eventPayload?: Record<string, unknown>
    }>
    createdAt: string
  }): Promise<void>
  startToolCall(input: {
    batchId: string
    executionId: string
    toolCallId: string
    startedAt: string
    operationId: string
    eventPayload: Record<string, unknown>
  }): Promise<void>
  completeToolBatch(input: {
    id: string
    executionId: string
    results: Array<{
      toolCallId: string
      toolName: string
      status: 'completed' | 'failed' | 'cancelled'
      startedAt: string | null
      completedAt: string
      completionOrder: number
      result: unknown
      isError: boolean
      operationId: string
    }>
    completedAt: string
    advance?: {
      role: 'main' | 'fundamental' | 'news' | 'technical'
      stage: 'research' | 'finalization'
      tools: Tool[]
      toolRounds: number
      activeElapsedMs: number
      causativeEvent?: { operationId: string; payload: Record<string, unknown> }
    }
  }): Promise<{ projection?: { id: string; version: number } }>
  commitCompaction?(input: {
    id: string
    executionId: string
    segmentId: string
    operationId: string
    event: Record<string, unknown>
    contextTokens: number
    contextWindow: number
    reserveTokens: number
    keepRecentTokens: number
    tokensAfter: number
    summary: Record<string, unknown>
    usage: Record<string, unknown>
    attempts: Array<{
      attempt: number; status: 'completed' | 'failed' | 'cancelled'
      durationMs: number; usage: unknown
    }>
    createdAt: string
  }): Promise<void>
  failCompaction?(input: {
    id: string; executionId: string; operationId: string
    event: Record<string, unknown>; attempts: Array<{
      attempt: number; status: 'failed' | 'cancelled'; durationMs: number; usage: unknown
    }>; createdAt: string
  }): Promise<void>
  recordCompactionAttempt?(input: {
    id: string; executionId: string; attempt: number
    status: 'failed' | 'cancelled'; durationMs: number; usage: unknown; createdAt: string
  }): Promise<void>
}

export type ConversationToolExecutor = (
  name: string,
  params: unknown,
  signal: AbortSignal,
  onStart: () => Promise<void>,
) => Promise<{
  result: Record<string, unknown>
  isError: boolean
  terminate?: boolean
  report?: AnalysisReport
  reportVersion?: { kind: 'integrated' | 'specialist'; report: Record<string, unknown> }
}>

export type FreeConversationInput = {
  executionId: string
  runtimeSettings: RuntimeSettings
  systemPrompt: string
  userPrompt: string
  symbol?: string
  knownFacts: Fact[]
  initialMessages?: PiAgentAdapterMessage[]
  runtimeContext?: RuntimeContext
  runtimeResume?: RuntimeResume
  signal?: AbortSignal
  executionDeadlineSignal?: AbortSignal
  activeBudget?: ActiveBudget
  acquireModelSlot?: (signal: AbortSignal) => Promise<() => void>
  acquireToolSlot?: (signal: AbortSignal) => Promise<() => void>
  toolRuntime: ToolRuntime
  tools: Tool[]
  conditionalTools?: Tool[]
  executeTool: ConversationToolExecutor
}

export type ModelOptions = {
  modelsFactory?: typeof createModels
  fauxResponses?: FauxResponseStep[]
  fauxTokensPerSecond?: number
  toolTimeoutMs?: number
  log?: (entry: Record<string, unknown>) => void
  provider?: string
  apiProtocol?: 'chat-completions' | 'responses'
  modelName?: string
  contextWindow?: number
  baseUrl?: string
  apiKey?: string
  runtimeMinuteMs?: number
  activeNow?: () => number
  activeTimeoutSignal?: (timeoutMs: number) => AbortSignal
  compact?: (input: {
    messagesToSummarize: PiAgentAdapterMessage[]
    turnPrefixMessages: PiAgentAdapterMessage[]
    retainedTail: PiAgentAdapterMessage[]
    isSplitTurn: boolean
    signal?: AbortSignal
  }) => Promise<{
    narrative: string
    usage: Record<string, unknown>
  }>
}

export function createPiModel(options: ModelOptions = {}) {
  return createProjectedPiModel(options)
}
