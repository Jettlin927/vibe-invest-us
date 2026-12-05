import type { Fact, QuoteFreshness } from '../types.js'

export function asRecord(value: unknown): Record<string, any> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {}
}

export function formatTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })
}

export function formatDay(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleDateString('zh-CN', { dateStyle: 'medium' })
}

export function formatQuoteClock(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return value
  const pad = (input: number) => String(input).padStart(2, '0')
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function quoteFreshnessLabel(quotes: QuoteFreshness | undefined, refreshing: boolean) {
  if (refreshing) return '正在刷新行情…'
  if (!quotes) return '行情时间未知'
  const observed = quotes.observedAt ? formatQuoteClock(quotes.observedAt) : '时间未知'
  const sources = quotes.sources.length ? quotes.sources.join('/') : '来源未知'
  return `行情 ${observed} · ${sources}${quotes.cached ? ' · 缓存' : ''}`
}

export function quoteFreshnessTitle(quotes?: QuoteFreshness) {
  if (!quotes) return '尚未取到行情元数据'
  return [
    quotes.observedAt ? `观测 ${formatTime(quotes.observedAt)}` : '无观测时间',
    `来源 ${quotes.sources.join('/') || '未知'}`,
    `取得 ${formatTime(quotes.fetchedAt)}`,
    quotes.cached ? '来自缓存' : '刚刚取回',
  ].join(' · ')
}

export function formatMoney(value: number) {
  return Number.isFinite(value) ? new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(value) : '—'
}
export function formatNullableMoney(value: number | null) { return value === null ? '不可用' : formatMoney(value) }
export function formatSignedMoney(value: number | null) {
  if (value === null || !Number.isFinite(value)) return '不可用'
  return `${value > 0 ? '+' : ''}${formatMoney(value)}`
}
export function formatSignedMoneyOrDash(value: number | null) { return value === null ? '—' : formatSignedMoney(value) }
export function formatNumber(value: number) { return new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 }).format(value) }
export function formatOptionalNumber(value: number | null) { return value === null ? 'N/A' : formatNumber(value) }
export function formatCompact(value: number) {
  return Number.isFinite(value) ? new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 2 }).format(value) : '—'
}
export function formatMaybeMoney(value: unknown) { return formatMoney(Number(value)) }
export function formatMaybeNumber(value: unknown) { const number = Number(value); return Number.isFinite(number) ? number.toFixed(2) : '—' }
export function formatPercent(value: unknown) { const number = Number(value); return Number.isFinite(number) ? `${(number * 100).toFixed(1)}%` : '—' }
export function formatSignedPercent(value: number) { return `${value > 0 ? '+' : ''}${(value * 100).toFixed(2)}%` }
export function formatSignedPercentOrDash(value: number | null) { return value === null ? '—' : formatSignedPercent(value) }
export function valueTone(value?: number | null) {
  return value === undefined || value === null || value === 0 ? '' : value > 0 ? 'v-up' : 'v-down'
}

export const financialMetricLabels: Record<string, string> = {
  revenue: '营业收入', gross_profit: '毛利润', gross_margin: '毛利率', operating_income: '营业利润',
  operating_margin: '营业利润率', net_income: '净利润', operating_cash_flow: '经营现金流',
  operating_cash_flow_margin: '经营现金流利润率', free_cash_flow: '自由现金流', fcf_margin: '自由现金流率',
  capex: '资本开支', diluted_eps: '稀释每股收益', inventory: '存货', inventories: '存货',
  revenue_yoy: '收入同比', inventory_yoy: '存货同比', accounts_receivable: '应收账款',
}

export function factHeadline(fact: Fact) {
  const value = asRecord(fact.value)
  if (['derived_financial_metric', 'reported_financial'].includes(fact.type)) {
    const metric = String(value.metric ?? fact.type)
    const amount = typeof value.value === 'number'
      ? /margin|_yoy|_growth/.test(metric) ? formatPercent(value.value) : `${formatCompact(value.value)}${value.unit ? ` ${value.unit}` : ''}`
      : String(value.value ?? '数据缺失')
    return `${financialMetricLabels[metric] ?? metric} · ${amount}${value.period ? ` · ${value.period}` : ''}`
  }
  if (fact.type === 'financial_quality_flag') return `${String(value.flagType ?? '财务质量警示')}${value.period ? ` · ${value.period}` : ''}`
  if (fact.type === 'quote' || fact.type === 'regular_close') return formatMoney(Number(fact.value))
  if (fact.type === 'daily_bar') return `${String(value.date ?? fact.observedAt).slice(0, 10)} · 收 ${formatMoney(Number(value.close))} · 成交量 ${formatCompact(Number(value.volume))}`
  if (fact.type === 'news') return String(value.title ?? value.summary ?? '新闻条目')
  if (fact.type === 'indicators') return `MA5 ${formatMaybeMoney(value.ma_5)} · MA20 ${formatMaybeMoney(value.ma_20)} · RSI ${formatMaybeNumber(value.rsi_14)}`
  if (fact.type === 'valuation') { const multiples = asRecord(value.current_multiples); return `当前 PE ${formatMaybeNumber(multiples.pe)}× · 可比公司 ${Array.isArray(value.comparable_symbols) && value.comparable_symbols.length ? value.comparable_symbols.join('、') : '不适用'}` }
  if (typeof fact.value === 'number') return formatCompact(fact.value)
  return String(value.title ?? value.name ?? value.summary ?? value.status ?? `${fact.type} · 展开完整数据查看`)
}

export function safeReference(value: string) {
  return value.startsWith('http://') || value.startsWith('https://') ? value : undefined
}

export function factLabel(type: string) {
  return ({'quote': '当前价格', regular_close: 'SIP 正常收盘', daily_bar: '历史行情', news: '相关新闻', indicators: '技术指标', valuation: '估值结果', dilutedEps: '每股收益', revenue: '营业收入', netIncome: '净利润', operatingCashFlow: '经营现金流', derived_financial_metric: '财务指标', reported_financial: '财报数据', supplemental_financial: '8-K 补充财务披露', financial_quality_flag: '财务质量警示', company_event: '公司事件' } as Record<string, string>)[type] ?? type
}

export function statusLabel(status: string) {
  return ({ queued: '排队中', planning: '规划中', not_started: '未启动', running: '分析中', running_model: '模型分析中', running_tools: '工具执行中', waiting_for_specialists: '等待专项分析', finalizing: '报告收口中', completed: '已完成', partial: '部分完成', failed: '失败', stopping: '正在停止', stopped: '已停止', interrupted: '服务中断', budget_exhausted: '预算已耗尽' } as Record<string, string>)[status] ?? status
}

export function directionLabel(direction?: string) {
  return ({ bullish: '偏多', bearish: '偏空', neutral: '中性' } as Record<string, string>)[direction ?? ''] ?? direction ?? '方向未知'
}

export function confidenceLabel(confidence?: string) {
  return ({ low: '低置信度', medium: '中等置信度', high: '高置信度' } as Record<string, string>)[confidence ?? ''] ?? confidence ?? '置信度未知'
}

export function trendVerdict(trend?: string) {
  if (!trend) return '受限'
  if (/偏强|看涨|上升/.test(trend)) return '谨慎偏多'
  if (/偏弱|看跌|下降/.test(trend)) return '谨慎偏空'
  return '中性观察'
}

export function friendlyError(value: string) {
  if (value.startsWith('unknown_evidence:')) return 'AI 引用了一条不存在的报告依据，本次报告已被拒绝。'
  if (value.includes('report_tool_required')) return 'AI 没有返回规定格式的报告，本次分析未保存为完成报告。'
  if (value.includes('model_not_configured')) return '尚未配置 AI 模型，暂时不能创建新分析。'
  if (value.includes('model_request_conflict')) return '模型请求审计发生冲突，请重新发起分析；这不表示 API Key 缺失。'
  if (value.includes('model_')) return 'AI 模型调用失败，请检查模型配置后重试。'
  if (value.includes('financial_context')) return '金融数据格式不完整，本次分析已停止以避免生成错误结论。'
  return `分析没有完成：${value}`
}

export function formatAnalysisDate(value?: string) {
  if (!value) return '时间未知'
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleDateString('zh-CN', { dateStyle: 'medium' })
}
