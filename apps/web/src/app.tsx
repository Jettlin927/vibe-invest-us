import { productApi } from './api/client.js'
import { useEffect, useRef, useState } from 'react'

import {
  isProfitProtectionOverview, isRuntimeSettingsResponse, isSystemHealth,
  isTerminalAgentExecutionStatus, runtimeSettingLimits,
  type RuntimeSettings,
} from '@vibe-invest/contracts'

import { CommandPalette } from './components/command-palette.js'
import { Shell, pages } from './components/shell.js'
import { useTheme } from './lib/theme.js'
import { Banner } from './components/ui.js'
import { createMessageId, projectChatMessages } from './lib/chat.js'
import { asRecord, factHeadline, friendlyError, valueTone } from './lib/format.js'
import { emptyPortfolio, emptyProfitProtection, isPortfolioHistoryResponse, isPortfolioOverview } from './lib/portfolio.js'
import { trackingResearchQuestion } from './lib/tracking.js'
import { AnalysisPage } from './pages/analysis.js'
import { NotFound } from './pages/not-found.js'
import { ConversationPage } from './pages/conversation.js'
import { Overview } from './pages/overview.js'
import { PortfolioPage } from './pages/portfolio.js'
import { ResearchPage } from './pages/research.js'
import { SettingsPage } from './pages/settings.js'
import { TrackingPage } from './pages/tracking.js'
import { WorkbenchPage } from './pages/workbench.js'
import type {
  ChatMessage, ChatProjectionEvent, ConversationEvent, ConversationSource, ConversationThread, Fact, Page,
  PortfolioEquitySnapshot, PortfolioEvent, PortfolioOverview, Position, ProfitProtectionOverview,
  Report, ResearchRecord, ResearchSummary, RuntimeSettingsResponse, SystemHealth, TrackingEvent, TrackingOverview,
  TrackingRunDetail,
} from './types.js'

export function App() {
  const [page, setPage] = useState<Page>(() => window.location.pathname.startsWith('/workbench') ? 'workbench' : 'overview')
  const [workbenchPageId, setWorkbenchPageId] = useState<string | undefined>(() => window.location.pathname.split('/')[1] === 'workbench' ? window.location.pathname.split('/')[2] : undefined)
  useEffect(() => { document.title = `vibe invest · ${pages.find((item) => item.id === page)?.label ?? '总览'}` }, [page])
  const { theme, toggleTheme } = useTheme()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [routeMissing, setRouteMissing] = useState(false)
  const [health, setHealth] = useState<SystemHealth | null>(null)
  const [modelConfigured, setModelConfigured] = useState(false)
  const [runtimeSettings, setRuntimeSettings] = useState<RuntimeSettingsResponse | null>(null)
  const [positions, setPositions] = useState<Position[]>([])
  const [portfolio, setPortfolio] = useState<PortfolioOverview>(emptyPortfolio())
  const [portfolioHistory, setPortfolioHistory] = useState<PortfolioEquitySnapshot[]>([])
  const [portfolioEvents, setPortfolioEvents] = useState<PortfolioEvent[]>([])
  const [profitProtection, setProfitProtection] = useState<ProfitProtectionOverview>(emptyProfitProtection())
  const [portfolioLoaded, setPortfolioLoaded] = useState(false)
  const [portfolioLoadFailed, setPortfolioLoadFailed] = useState(false)
  const [portfolioRefreshing, setPortfolioRefreshing] = useState(true)
  const portfolioLoadGeneration = useRef(0)
  const portfolioDetailsGeneration = useRef(0)
  const [records, setRecords] = useState<ResearchSummary[]>([])
  const [selectedResearch, setSelectedResearch] = useState<ResearchRecord | null>(null)
  const [conversationThreads, setConversationThreads] = useState<ConversationThread[]>([])
  const [selectedConversation, setSelectedConversation] = useState<ConversationThread | null>(null)
  const [conversationEvents, setConversationEvents] = useState<ConversationEvent[]>([])
  const [conversationBusy, setConversationBusy] = useState(false)
  const [conversationDraft, setConversationDraft] = useState('')
  const [trackingOverview, setTrackingOverview] = useState<TrackingOverview | null>(null)
  const [trackingAvailable, setTrackingAvailable] = useState<boolean | null>(null)
  const [trackingLastScan, setTrackingLastScan] = useState<TrackingRunDetail | null>(null)
  const [trackingLoading, setTrackingLoading] = useState(false)
  const [trackingScanning, setTrackingScanning] = useState(false)
  const trackingPollingRunId = useRef<string | null>(null)
  const [analysisSymbol, setAnalysisSymbol] = useState('NVDA')
  const [analysisStatus, setAnalysisStatus] = useState('')
  const [analysisStages, setAnalysisStages] = useState<string[]>([])
  const [activeAnalysisId, setActiveAnalysisId] = useState<string | null>(null)
  const [analysisSubmitting, setAnalysisSubmitting] = useState(false)
  const [deletingResearchId, setDeletingResearchId] = useState<string | null>(null)
  const [error, setError] = useState('')

  async function loadPortfolio(options: { quotesOnly?: boolean; automatic?: boolean } = {}) {
    const generation = ++portfolioLoadGeneration.current
    // 轮询只更新行情，不使仍在读取的权益历史、账本和保护计划失效。
    const detailsGeneration = options.automatic ? portfolioDetailsGeneration.current : ++portfolioDetailsGeneration.current
    let hasPortfolio = portfolioLoaded
    let hasRefreshedPortfolio = false
    setPortfolioLoadFailed(false)
    setPortfolioRefreshing(true)
    // 只刷行情时跳过 stored 投影：它不带价格，先落地会让页面闪一下「不可用」。
    const storedRequest = options.quotesOnly ? null : productApi.portfolio.stored()
    const refreshedRequest = productApi.portfolio.overview(options.quotesOnly).catch(() => null)
    const storedResult = (async () => {
      try {
        const storedResponse = await storedRequest
        const value: unknown = storedResponse && storedResponse.ok ? await storedResponse.json() : null
        if (isPortfolioOverview(value) && generation === portfolioLoadGeneration.current && !hasRefreshedPortfolio) {
          setPortfolio(value)
          setPositions(value.positions.map(({ symbol, quantity, averageCost }) => ({ symbol, quantity, averageCost })))
          setPortfolioLoaded(true)
          hasPortfolio = true
        }
      } catch {
        // Older instances may not expose the stored projection route yet.
      }
    })()
    try {
      const response = await refreshedRequest
      const value: unknown = response?.ok ? await response.json() : null
      if (!isPortfolioOverview(value)) throw new Error('portfolio_contract_invalid')
      if (generation !== portfolioLoadGeneration.current) return
      hasRefreshedPortfolio = true
      setPortfolio(value)
      setPositions(value.positions.map(({ symbol, quantity, averageCost }) => ({ symbol, quantity, averageCost })))
      setPortfolioLoaded(true)
      setPortfolioLoadFailed(false)
      setError((current) => current === '组合行情刷新失败' ? '' : current)
      hasPortfolio = true
    } catch {
      if (generation === portfolioLoadGeneration.current) {
        setError('组合行情刷新失败')
        void storedResult.then(() => {
          if (generation === portfolioLoadGeneration.current && !hasPortfolio) setPortfolioLoadFailed(true)
        })
      }
    } finally {
      if (generation === portfolioLoadGeneration.current) setPortfolioRefreshing(false)
    }
    if (generation !== portfolioLoadGeneration.current || options.automatic) return
    // 行情请求完成快照写入后，再并行读取各项补充信息。
    await Promise.all([
      (async () => {
        try {
          const historyResponse = await productApi.portfolio.history()
          const value: unknown = historyResponse.ok ? await historyResponse.json() : null
          if (!isPortfolioHistoryResponse(value)) throw new Error('portfolio_history_contract_invalid')
          if (detailsGeneration === portfolioDetailsGeneration.current) setPortfolioHistory(value.snapshots)
        } catch {
          if (detailsGeneration === portfolioDetailsGeneration.current) setError('组合权益历史读取失败')
        }
      })(),
      (async () => {
        try {
          const eventsResponse = await productApi.portfolio.events()
          if (eventsResponse.ok) {
            const value = await eventsResponse.json() as { events?: PortfolioEvent[] }
            if (detailsGeneration === portfolioDetailsGeneration.current) setPortfolioEvents(value.events ?? [])
          }
        } catch {
          // Event ledger is supplementary to the portfolio projection.
        }
      })(),
      loadProfitProtection(detailsGeneration),
    ])
  }
  async function loadProfitProtection(generation = portfolioDetailsGeneration.current) {
    try {
      const response = await productApi.portfolio.protection()
      const value: unknown = response.ok ? await response.json() : null
      if (isProfitProtectionOverview(value) && generation === portfolioDetailsGeneration.current) {
        setProfitProtection(value)
      }
    } catch {
      // Profit protection is optional for older instances.
    }
  }
  async function loadResearch() {
    const response = await productApi.research.list()
    const next = (await response.json()).records as ResearchSummary[]
    setRecords(next)
    if (!selectedResearch && next[0] && !window.location.pathname.startsWith('/research/')) void openResearch(next[0].id)
  }
  async function loadConversations() {
    try {
      const response = await productApi.conversations.list()
      if (!response.ok) return
      const next = await response.json() as { threads?: ConversationThread[] }
      setConversationThreads(next.threads ?? [])
      if (!selectedConversation && next.threads?.[0] && !window.location.pathname.startsWith('/conversations/')) void openConversation(next.threads[0].id)
    } catch {
      // Older instances may not expose the conversation route yet.
    }
  }
  async function loadSettings() {
    const value: unknown = await productApi.settings.read().then((response) => response.json())
    if (!isRuntimeSettingsResponse(value)) throw new Error('settings_contract_invalid')
    setModelConfigured(value.model.configured)
    setRuntimeSettings(value)
  }
  async function loadTracking(): Promise<TrackingOverview | null> {
    setTrackingLoading(true)
    try {
      const response = await productApi.tracking.read()
      if (response.ok) {
        const next = await response.json() as TrackingOverview
        setTrackingAvailable(true)
        setTrackingOverview(next)
        if (next.activeScan?.id && trackingPollingRunId.current === null) {
          void pollTrackingScan(next.activeScan.id)
        }
        return next
      } else {
        setTrackingAvailable(false)
        setTrackingOverview(null)
        return null
      }
    } catch {
      setTrackingAvailable(false)
      setTrackingOverview(null)
      return null
    } finally {
      setTrackingLoading(false)
    }
  }
  useEffect(() => {
    void Promise.all([
      productApi.health().then((response) => response.json()).then((value: unknown) => {
        if (!isSystemHealth(value)) throw new Error('health_contract_invalid')
        setHealth(value)
      }),
      loadSettings(),
      loadPortfolio(), loadResearch(), loadConversations(), loadTracking(),
    ]).catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
  }, [])
  useEffect(() => {
    function onShortcut(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      setPaletteOpen((current) => !current)
    }
    window.addEventListener('keydown', onShortcut)
    return () => window.removeEventListener('keydown', onShortcut)
  }, [])
  useEffect(() => {
    function openLocation() {
      const [section, rawId] = window.location.pathname.slice(1).split('/')
      const id = rawId ? decodeURIComponent(rawId) : undefined
      if (section === 'workbench') { setWorkbenchPageId(id); setPage('workbench') }
      else if (section === 'research' && id) { setPage('research'); void openResearch(id, new URLSearchParams(window.location.search).get('reportVersionId') ?? undefined).catch((cause) => setError(String(cause))) }
      else if (section === 'conversations' && id) { setPage('conversation'); void openConversation(id).catch((cause) => setError(String(cause))) }
      else if (pages.some((item) => item.id === section)) { setPage(section as Page); setRouteMissing(false) }
      else if (section === '') { setPage('overview'); setRouteMissing(false) }
      else setRouteMissing(true)
    }
    openLocation()
    window.addEventListener('popstate', openLocation)
    return () => window.removeEventListener('popstate', openLocation)
  }, [])
  useEffect(() => {
    const agent = selectedResearch?.mainAgent
    if (page !== 'research' || !agent || !('EventSource' in globalThis)
      || isTerminalAgentExecutionStatus(agent.status)) return
    const source = productApi.analyses.events(agent.id, {
      withCredentials: false,
    })
    const refresh = () => { void openResearch(selectedResearch.id) }
    for (const name of ['runtime_context', 'planning', 'running_model', 'running_tools',
      'waiting_for_specialists', 'finalizing', 'completed', 'partial', 'failed',
      'stopping', 'stopped', 'interrupted', 'budget_exhausted']) {
      source.addEventListener(name, refresh)
    }
    return () => source.close()
  }, [page, selectedResearch?.id, selectedResearch?.mainAgent?.status])

  async function savePosition(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    const symbol = String(data.get('symbol')).trim().toUpperCase()
    const response = await productApi.portfolio.reconcile(symbol, { quantity: Number(data.get('quantity')), averageCost: Number(data.get('averageCost')) })
    if (!response.ok) throw new Error('持仓保存失败')
    form.reset()
    await loadPortfolio()
  }
  async function removePosition(symbol: string) {
    await productApi.portfolio.remove(symbol)
    await loadPortfolio()
  }
  async function saveCash(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const cash = Number(new FormData(event.currentTarget).get('cash'))
    const response = await productApi.portfolio.adjustCash({ cash })
    if (!response.ok) { setError('现金保存失败'); return }
    await loadPortfolio()
  }
  async function savePrincipal(principal: number | null) {
    try {
      const response = await productApi.portfolio.setPrincipal(principal)
      if (!response.ok) return false
      const value: unknown = await response.json()
      if (!isPortfolioOverview(value) || value.principal !== principal) return false
      // 保存返回完整投影；丢弃保存前的在途行情，避免它覆盖新本金。
      portfolioLoadGeneration.current += 1
      setPortfolio(value)
      setPositions(value.positions.map(({ symbol, quantity, averageCost }) => ({ symbol, quantity, averageCost })))
      setPortfolioLoaded(true)
      setPortfolioLoadFailed(false)
      setPortfolioRefreshing(false)
      setError((current) => current === '组合行情刷新失败' ? '' : current)
      return true
    } catch {
      return false
    }
  }
  async function buyPosition(symbol: string, quantity: number, price: number) {
    const response = await productApi.portfolio.buy(symbol, { quantity, price })
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: string } | null
      setError(body?.error === 'insufficient_cash' ? '加仓失败：现金不足，请先入金或降低买入金额。' : '加仓失败：请检查买入数量和成交价。')
      return false
    }
    await loadPortfolio()
    return true
  }
  async function reducePosition(symbol: string, quantity: number, price: number) {
    const response = await productApi.portfolio.sell(symbol, { quantity, price })
    if (!response.ok) { setError('减仓失败：请检查卖出数量和成交价。'); return false }
    await loadPortfolio()
    return true
  }
  async function saveProfitProtectionPlan(symbol: string, input: {
    anchorPrice: number; invalidationPrice: number; coreRatio: number; maxPortfolioWeight: number
    earningsDate: string | null; earningsRiskStartsAt: string | null
  }) {
    const response = await productApi.portfolio.saveProtection(symbol, input)
    if (!response.ok) { setError('盈利保护计划保存失败，请检查基准价、失效价和比例。'); return false }
    await loadProfitProtection()
    return true
  }
  async function acknowledgeProfitProtectionTrigger(id: string) {
    const response = await productApi.portfolio.acknowledgeProtection(id)
    if (!response.ok) { setError('盈利保护提醒确认失败。'); return }
    await loadProfitProtection()
  }
  async function startAnalysis(horizon: import('@vibe-invest/contracts').AnalysisHorizon, focusPrompt: string) {
    await startAnalysisForSymbol(analysisSymbol, {
      ...(horizon !== '1_4_weeks' ? { horizon } : {}),
      ...(focusPrompt.trim() ? { focusPrompt } : {}),
    })
  }
  async function startAnalysisForSymbol(
    symbolInput: string, scope: Omit<import('@vibe-invest/contracts').CreateAnalysisRequest, 'symbol'> = {},
  ) {
    if (analysisSubmitting || activeAnalysisId) return
    setError('')
    const symbol = symbolInput.trim().toUpperCase()
    setAnalysisSymbol(symbol)
    setPage('analysis')
    setAnalysisStatus('queued')
    setAnalysisStages(['queued'])
    setAnalysisSubmitting(true)
    let response: Response
    try {
      response = await productApi.analyses.create({ symbol, ...scope })
    } catch {
      setAnalysisSubmitting(false); setAnalysisStatus(''); setError('分析任务创建失败')
      return
    }
    const { analysisId, sessionId } = await response.json()
    setAnalysisSubmitting(false)
    if (!response.ok || !analysisId) { setAnalysisStatus(''); setError('分析任务创建失败'); return }
    setActiveAnalysisId(analysisId)
    if (!modelConfigured) {
      await openResearch(analysisId)
      setPage('research')
      await loadResearch()
      return
    }
    if ('EventSource' in globalThis && sessionId) streamAnalysis(sessionId, analysisId)
    else await pollAnalysis(analysisId)
  }
  function addStage(stage: string) {
    setAnalysisStages((current) => current.includes(stage) ? current : [...current, stage])
  }
  function streamAnalysis(sessionId: string, analysisId: string) {
    const source = productApi.analyses.events(sessionId)
    const eventNames = ['research_stage', 'runtime_context', 'runtime_resume', 'runtime_follow_up', 'chat_completed', 'planning', 'running_model', 'running_tools', 'waiting_for_specialists', 'finalizing', 'financial_context', 'model_event', 'text_delta', 'model_completed', 'completed', 'partial', 'failed', 'stopping', 'stopped', 'interrupted', 'budget_exhausted']
    for (const name of eventNames) source.addEventListener(name, (event) => {
      const entry = JSON.parse((event as MessageEvent).data) as Record<string, unknown>
      if (['runtime_follow_up', 'chat_completed', 'text_delta'].includes(name)) {
        const cursor = (event as MessageEvent).lastEventId.split(':').at(-1)
        const sequence = Number(cursor)
        if (Number.isInteger(sequence)) setSelectedResearch((current) => {
          if (current?.id !== analysisId
            || current.messages?.some((candidate) => candidate.sequence === sequence)) return current
          return { ...current,
            messages: [...(current.messages ?? []), {
              sequence, type: name, createdAt: new Date().toISOString(),
              ...(typeof entry.message === 'string' ? { message: entry.message } : {}),
              ...(typeof entry.messageId === 'string' ? { messageId: entry.messageId } : {}),
              ...(typeof entry.text === 'string' ? { text: entry.text } : {}),
            }],
          }
        })
      }
      if (name === 'research_stage' && typeof entry.stage === 'string') addStage(entry.stage)
      else if (!['runtime_follow_up', 'chat_completed', 'text_delta'].includes(name)) addStage(name)
      if (['planning', 'running_model', 'running_tools', 'waiting_for_specialists', 'finalizing', 'completed', 'partial', 'failed', 'stopping', 'stopped', 'interrupted', 'budget_exhausted'].includes(name)) setAnalysisStatus(name)
      if (isTerminalAgentExecutionStatus(
        name, typeof entry.terminal === 'boolean' ? entry.terminal : undefined,
      )) {
        if (name === 'failed' && typeof entry.error === 'string') setError(friendlyError(entry.error))
        source.close()
        setActiveAnalysisId(null)
        void openResearch(analysisId).then(() => { setPage('research'); return loadResearch() })
      }
    })
    source.onerror = () => { source.close(); void pollAnalysis(analysisId) }
  }
  async function pollAnalysis(id: string) {
    for (let attempt = 0; attempt < 120; attempt += 1) {
      const status = await productApi.analyses.read(id).then((response) => response.json())
      setAnalysisStatus(status.status)
      addStage(status.status)
      if (isTerminalAgentExecutionStatus(status.status, status.terminal)) {
        if (status.status === 'failed' && typeof status.error === 'string') setError(friendlyError(status.error))
        const researchResponse = await productApi.research.read(id)
        if (researchResponse.ok) setSelectedResearch(await researchResponse.json())
        await loadResearch()
        setActiveAnalysisId(null)
        setPage('research')
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    setError('分析等待超时')
  }
  async function readResearch(id: string, reportVersionId?: string): Promise<ResearchRecord> {
    const response = await productApi.research.read(id, reportVersionId)
    if (!response.ok) throw new Error('research_unavailable')
    const record = await response.json() as ResearchRecord
    if (record.id !== id) throw new Error('research_mismatch')
    return record
  }
  async function openResearch(id: string, reportVersionId?: string) {
    try { setSelectedResearch(await readResearch(id, reportVersionId)) }
    catch { setSelectedResearch(null); setError(reportVersionId === undefined ? '研究记录读取失败，请重试。' : '指定报告版本不存在或读取失败，未切换到最新版本。') }
  }
  async function openResearchTrace(id: string) {
    if (selectedResearch?.id === id && (
      Array.isArray(selectedResearch.mainAgent?.events) || Array.isArray(selectedResearch.trace)
    )) return
    const response = await productApi.research.trace(id)
    if (!response.ok) return
    const audit = await response.json() as Pick<ResearchRecord, 'mainAgent' | 'specialistAgents'>
    setSelectedResearch((current) => current?.id === id ? { ...current, ...audit } : current)
  }
  async function openConversation(id: string) {
    const summary = conversationThreads.find((thread) => thread.id === id)
    if (summary && summary.id !== selectedConversation?.id) {
      setSelectedConversation(summary); setConversationEvents([]); setConversationBusy(false)
    }
    const response = await productApi.conversations.read(id)
    if (!response.ok) return
    const value = await response.json() as {
      thread?: ConversationThread; lifecycle?: { events?: ConversationEvent[] }; sources?: ConversationSource[]
    }
    if (!value.thread) return
    setSelectedConversation({ ...value.thread, sources: value.sources ?? [] })
    setConversationEvents(value.lifecycle?.events ?? [])
    setConversationBusy(['queued', 'running'].includes(value.thread.status))
  }
  function streamConversation(sessionId: string, threadId: string, afterSequence = 0) {
    if (!('EventSource' in globalThis)) return false
    const source = productApi.conversations.events(threadId, afterSequence)
    const names = ['user_message', 'assistant_message', 'text_delta', 'chat_completed',
      'artifact_completed', 'tool_call', 'tool_result', 'running_model', 'running_tools',
      'completed', 'failed', 'stopped', 'interrupted']
    for (const name of names) source.addEventListener(name, (event) => {
      const message = event as MessageEvent
      const sequence = Number(message.lastEventId.split(':').at(-1))
      if (Number.isInteger(sequence) && sequence <= afterSequence) return
      const payload = JSON.parse(message.data) as ConversationEvent
      if (Number.isInteger(sequence)) setConversationEvents((current) => {
        const withoutOptimistic = payload.type === 'user_message' && typeof payload.messageId === 'string'
          ? current.filter((entry) => !(entry.sequence < 0 && entry.messageId === payload.messageId))
          : current
        return withoutOptimistic.some((entry) => entry.sequence === sequence)
          ? withoutOptimistic : [...withoutOptimistic, { ...payload, sequence }]
      })
      if (['completed', 'failed', 'stopped', 'interrupted'].includes(name)) {
        source.close()
        setConversationBusy(false)
        void openConversation(threadId).then(() => loadConversations())
      }
    })
    source.onerror = () => { void openConversation(threadId) }
    void sessionId
    return true
  }
  async function startConversation(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const message = String(new FormData(form).get('message') ?? '').trim()
    if (!message) return
    const messageId = createMessageId()
    setError(''); setConversationBusy(true); form.reset(); setSelectedConversation(null)
    setConversationEvents([{ sequence: -Date.now(), type: 'user_message', message, messageId }])
    setPage('conversation')
    try {
      const response = await productApi.conversations.create({ message, messageId })
      const result = await response.json() as ConversationThread
      if (!response.ok || !result.id) throw new Error('conversation_create_failed')
      setSelectedConversation(result)
      if (!streamConversation(result.sessionId, result.id)) setConversationBusy(false)
      await loadConversations()
    } catch {
      setConversationBusy(false); setConversationEvents([]); setError('研究对话创建失败')
      const input = form.elements.namedItem('message')
      if (input instanceof window.HTMLTextAreaElement) input.value = message
    }
  }
  async function sendConversationMessage(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedConversation) return
    const form = event.currentTarget
    const message = String(new FormData(form).get('message') ?? '').trim()
    if (!message || conversationBusy) return
    const messageId = createMessageId()
    const afterSequence = conversationEvents.reduce((latest, item) => Math.max(latest, item.sequence), 0)
    setError(''); setConversationBusy(true); form.reset()
    setConversationEvents((current) => [
      ...current, { sequence: -Date.now(), type: 'user_message', message, messageId },
    ])
    try {
      const response = await productApi.conversations.send(selectedConversation.id, { message, messageId })
      const result = await response.json() as { sessionId?: string }
      if (!response.ok || !result.sessionId) throw new Error('conversation_send_failed')
      if (!streamConversation(result.sessionId, selectedConversation.id, afterSequence)) setConversationBusy(false)
    } catch {
      setConversationBusy(false)
      setConversationEvents((current) => current.filter((entry) => entry.messageId !== messageId))
      setError('研究消息发送失败')
      const input = form.elements.namedItem('message')
      if (input instanceof window.HTMLTextAreaElement) input.value = message
    }
  }
  async function cancelConversation() {
    if (selectedConversation) await productApi.conversations.cancel(selectedConversation.id)
  }
  async function cancelAnalysis() {
    if (activeAnalysisId) await productApi.analyses.cancel(activeAnalysisId)
  }
  async function resumeResearch() {
    if (!selectedResearch) return
    setError('')
    const response = await productApi.analyses.resume(selectedResearch.id)
    const resumed = await response.json() as { sessionId?: string }
    if (!response.ok || !resumed.sessionId) { setError('研究恢复失败'); return }
    setActiveAnalysisId(selectedResearch.id)
    setAnalysisStatus('planning')
    if ('EventSource' in globalThis) streamAnalysis(resumed.sessionId, selectedResearch.id)
    else await pollAnalysis(selectedResearch.id)
    await openResearch(selectedResearch.id)
    await loadResearch()
  }
  async function sendFollowUp(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedResearch) return
    const form = event.currentTarget
    const data = new FormData(form)
    const message = String(data.get('message') ?? '').trim()
    const updateReport = data.get('updateReport') === 'on'
    const baseReportVersion = Number(data.get('baseReportVersion'))
    if (!message) return
    setError('')
    const response = await productApi.analyses.followUp(selectedResearch.id, {
        messageId: createMessageId(), message, updateReport,
        ...(Number.isInteger(baseReportVersion) && baseReportVersion > 0
          ? { baseReportVersion } : {}),
      })
    const result = await response.json() as { sessionId?: string }
    if (!response.ok || !result.sessionId) { setError('追问发送失败'); return }
    form.reset()
    setActiveAnalysisId(selectedResearch.id)
    setAnalysisStatus('planning')
    if ('EventSource' in globalThis) streamAnalysis(result.sessionId, selectedResearch.id)
    else await pollAnalysis(selectedResearch.id)
    await openResearch(selectedResearch.id)
  }
  async function reanalyzeResearch() {
    if (!selectedResearch) return
    setError('')
    const response = await productApi.analyses.create({ symbol: selectedResearch.symbol })
    const result = await response.json() as { analysisId?: string; sessionId?: string }
    if (!response.ok || !result.analysisId) { setError('重新分析创建失败'); return }
    setActiveAnalysisId(result.analysisId)
    setAnalysisStatus('queued')
    if ('EventSource' in globalThis && result.sessionId) {
      streamAnalysis(result.sessionId, result.analysisId)
    } else await pollAnalysis(result.analysisId)
  }
  async function updateResearch(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!selectedResearch) return
    const data = new FormData(event.currentTarget)
    const response = await productApi.research.update(selectedResearch.id, { starred: data.get('starred') === 'on', note: String(data.get('note') ?? '') })
    setSelectedResearch({ ...selectedResearch, ...await response.json() })
    await loadResearch()
  }
  async function removeResearch() {
    if (!selectedResearch || deletingResearchId) return
    const id = selectedResearch.id
    setError('')
    setDeletingResearchId(id)
    try {
      const response = await productApi.research.remove(id)
      if (!response.ok) {
        setError(`研究删除失败：HTTP ${response.status}`)
        return
      }
      setSelectedResearch(null)
      await loadResearch()
    } finally {
      setDeletingResearchId(null)
    }
  }
  async function watchSymbol(symbol: string, note: string) {
    let response: Response
    try {
      response = await productApi.tracking.save(symbol, { note })
    } catch {
      setError('添加自选失败')
      return false
    }
    if (!response.ok) { setError('添加自选失败'); return false }
    await loadTracking()
    return true
  }
  async function unwatchSymbol(symbol: string) {
    const response = await productApi.tracking.remove(symbol)
    if (!response.ok) { setError('移除自选失败'); return }
    await loadTracking()
  }
  async function scanTracking() {
    if (trackingScanning || trackingPollingRunId.current) return
    setError(''); setTrackingScanning(true)
    try {
      const response = await productApi.tracking.startScan()
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null
        if (body?.error === 'tracking_run_active') {
          const state = await loadTracking()
          if (state?.activeScan?.id) await pollTrackingScan(state.activeScan.id)
          return
        }
        throw new Error('tracking_scan_create_failed')
      }
      const run = await response.json() as { id?: string }
      if (!run.id) throw new Error('tracking_scan_id_missing')
      await loadTracking()
      await pollTrackingScan(run.id)
    } catch {
      setError('追踪扫描失败，请查看数据缺口后重试。')
    } finally {
      setTrackingScanning(false)
    }
  }
  async function pollTrackingScan(runId: string) {
    if (trackingPollingRunId.current === runId) return
    if (trackingPollingRunId.current) return
    trackingPollingRunId.current = runId
    setTrackingScanning(true)
    try {
      for (let attempt = 0; attempt < 240; attempt += 1) {
        const scanResponse = await productApi.tracking.scan(runId)
        if (!scanResponse.ok) throw new Error('tracking_scan_read_failed')
        const scan = await scanResponse.json() as TrackingRunDetail
        if (scan.status !== 'running') {
          setTrackingLastScan(scan)
          await loadTracking()
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 500))
      }
      throw new Error('tracking_scan_timeout')
    } catch {
      setError('追踪扫描状态读取失败，请刷新后重试。')
    } finally {
      if (trackingPollingRunId.current === runId) trackingPollingRunId.current = null
      setTrackingScanning(false)
    }
  }
  async function analyzeTrackingEvent(event: TrackingEvent, researchId?: string) {
    let question = trackingResearchQuestion(event)
    if (researchId) {
      const previous = await readResearch(researchId)
      if (previous.symbol !== event.symbol || !previous.report) throw new Error('tracking_research_mismatch')
      const report = previous.report
      const cited = new Set([...(report.supportingEvidence ?? []), ...(report.contraryEvidence ?? []), ...(report.keyJudgments ?? []).flatMap((item) => item.evidence)])
      question += '\n\n' + [
        `对照旧报告：${report.title ?? previous.symbol}（${previous.reportCreatedAt ?? previous.createdAt ?? '时间未知'}）。旧报告可能过期，请核对事实时效。`,
        `此前市场状态：${report.marketState ?? '未提供'}；趋势：${report.trend ?? '未提供'}`,
        ...(report.keyJudgments ?? []).map((item) => `此前判断：${item.judgment}`),
        ...(report.scenarios ?? []).map((item) => `此前情景：${item.name}；条件：${item.condition}；可能结果：${item.outcome}`),
        `此前失效条件：${(report.invalidationConditions ?? []).join('；') || '未提供'}`,
        `此前限制：${(report.limitations ?? []).join('；') || '未列出'}`,
        ...(previous.facts ?? []).filter((fact) => cited.has(fact.id)).map((fact) => `旧报告依据：${factHeadline(fact)}；事实时间：${fact.observedAt}；取得时间：${fact.fetchedAt ?? '未提供'}；来源：${fact.source} ${fact.sourceReference}`),
      ].join('\n')
    }
    setSelectedConversation(null); setConversationEvents([]); setConversationBusy(false)
    setConversationDraft(question); setPage('conversation')
    window.scrollTo({ top: 0 })
  }
  function navigate(next: Page) {
    setRouteMissing(false)
    setPage(next)
    window.history.pushState(null, '', next === 'overview' ? '/' : `/${next}`)
    if (next === 'workbench') setWorkbenchPageId(undefined)
    if (next === 'tracking') void loadTracking()
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  return <>
    <Shell
    page={page}
    onNavigate={navigate}
    health={health}
    modelConfigured={modelConfigured}
    context={<span>{records.length} 份研究 · {trackingOverview?.targets?.length ?? 0} 个追踪标的</span>}
    banner={error ? <Banner>{error}</Banner> : null}
    theme={theme}
    onToggleTheme={toggleTheme}
    onOpenPalette={() => setPaletteOpen(true)}
  >
    {routeMissing ? <NotFound
      path={window.location.pathname}
      records={records}
      onNavigate={navigate}
      onOpen={async (id) => { await openResearch(id); navigate('research') }}
    /> : <>
    {page === 'overview' && <Overview records={records} selected={selectedResearch} positions={positions} health={health} modelConfigured={modelConfigured} onNavigate={navigate} onOpen={async (id) => { await openResearch(id); navigate('research') }} onLoadPreview={async (id) => { try { return await readResearch(id) } catch { return null } }} />}
    {page === 'tracking' && <TrackingPage overview={trackingOverview} available={trackingAvailable} lastScan={trackingLastScan} loading={trackingLoading} scanning={trackingScanning} onWatch={watchSymbol} onUnwatch={unwatchSymbol} onScan={scanTracking} onAnalyze={analyzeTrackingEvent} researchBusy={conversationBusy || Boolean(selectedConversation && ['queued', 'running'].includes(selectedConversation.status))} researchRecords={records} onOpenResearch={async (id) => { setSelectedResearch(await readResearch(id)); setPage('research'); window.scrollTo({ top: 0 }) }} />}
    {page === 'analysis' && <AnalysisPage symbol={analysisSymbol} setSymbol={setAnalysisSymbol} status={analysisStatus} stages={analysisStages} active={analysisSubmitting || Boolean(activeAnalysisId)} onStart={startAnalysis} onCancel={cancelAnalysis} health={health} modelConfigured={modelConfigured} records={records} onOpen={async (id) => { await openResearch(id); navigate('research') }} />}
    {page === 'research' && <ResearchPage records={records} record={selectedResearch} onOpen={openResearch} onOpenTrace={openResearchTrace} onUpdate={updateResearch} onDelete={removeResearch} deleting={deletingResearchId === selectedResearch?.id} onResume={resumeResearch} onFollowUp={sendFollowUp} onReanalyze={reanalyzeResearch} freshnessDays={runtimeSettings?.current.values.reportFreshnessDays ?? null} onContinue={() => { if (!selectedResearch) return; setSelectedConversation(null); setConversationEvents([]); setConversationBusy(false); setConversationDraft(`继续研究 ${selectedResearch.symbol}：${selectedResearch.report?.title ?? '已有研究'}\n来源研究 ID：${selectedResearch.id}\n${selectedResearch.selectedReportVersion ? `来源报告版本 ID：${selectedResearch.selectedReportVersion.id}\n` : ''}来源：[查看原研究](/research/${encodeURIComponent(selectedResearch.id)}${selectedResearch.selectedReportVersion ? `?reportVersionId=${encodeURIComponent(selectedResearch.selectedReportVersion.id)}` : ''})\n请先读取这份已有研究，再回答我的补充问题：`); navigate('conversation') }} continueDisabled={conversationBusy || Boolean(selectedConversation && ['queued', 'running'].includes(selectedConversation.status))} />}
    {page === 'conversation' && <ConversationPage initialMessage={conversationDraft} threads={conversationThreads} thread={selectedConversation} events={conversationEvents} busy={conversationBusy} onOpen={openConversation} onNew={() => { setConversationDraft(''); setSelectedConversation(null); setConversationEvents([]); setConversationBusy(false) }} onCreate={startConversation} onSend={sendConversationMessage} onCancel={cancelConversation} />}
    {page === 'portfolio' && <PortfolioPage portfolio={portfolio} history={portfolioHistory} events={portfolioEvents} protection={profitProtection} loaded={portfolioLoaded} loadFailed={portfolioLoadFailed} refreshing={portfolioRefreshing} onRefreshQuotes={(automatic) => loadPortfolio({ quotesOnly: true, automatic })} onSave={savePosition} onSaveCash={saveCash} onSavePrincipal={savePrincipal} onBuy={buyPosition} onReduce={reducePosition} onSaveProtection={saveProfitProtectionPlan} onAcknowledgeProtection={acknowledgeProfitProtectionTrigger} onDelete={removePosition} />}
    {page === 'workbench' && <WorkbenchPage pageId={workbenchPageId} onOpen={(id) => { setWorkbenchPageId(id); window.history.pushState(null, '', id ? `/workbench/${encodeURIComponent(id)}` : '/workbench') }} />}
    {page === 'settings' && <SettingsPage health={health} modelConfigured={modelConfigured} settings={runtimeSettings} onReload={loadSettings} />}
    </>}
    </Shell>
    <CommandPalette
      open={paletteOpen}
      onClose={() => setPaletteOpen(false)}
      records={records}
      positions={positions}
      theme={theme}
      pages={pages}
      onNavigate={navigate}
      onOpenRecord={async (id) => { await openResearch(id); navigate('research') }}
      onStartAnalysis={(symbol) => void startAnalysisForSymbol(symbol)}
      onRefreshQuotes={() => loadPortfolio({ quotesOnly: true })}
      onToggleTheme={toggleTheme}
    />
  </>
}
