import { useCallback, useEffect, useRef } from 'react'

import { asRecord, formatCompact, formatMaybeNumber, formatMoney, formatNullableMoney, formatPercent } from '../lib/format.js'
import type { Fact, PortfolioEquitySnapshot } from '../types.js'

/** 画布颜色统一从设计令牌读取，避免在 JS 里重复硬编码色值。 */
function token(name: string, fallback: string) {
  if (typeof window === 'undefined') return fallback
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim()
  return value || fallback
}

const DRAW_MS = 760

type ChartState = { hover: number | null; progress: number }
type Renderer = (ctx: CanvasRenderingContext2D, size: { width: number; height: number }, state: ChartState) => void

/** 画布底座：DPR 适配、ResizeObserver、绘制动效与指针读数。 */
function useChart(
  render: Renderer,
  { height, deps, animate = true, hitTest, minWidth = 240 }: {
    height: number | ((width: number) => number)
    minWidth?: number
    deps: unknown[]
    animate?: boolean
    hitTest?: (x: number, width: number) => number | null
  },
) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const state = useRef<ChartState>({ hover: null, progress: animate ? 0 : 1 })
  const renderRef = useRef(render)
  renderRef.current = render

  const paint = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const ratio = window.devicePixelRatio || 1
    const width = Math.max(rect.width, minWidth)
    const resolvedHeight = typeof height === 'function' ? height(width) : height
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(resolvedHeight * ratio)
    canvas.style.height = `${resolvedHeight}px`
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    ctx.clearRect(0, 0, width, resolvedHeight)
    renderRef.current(ctx, { width, height: resolvedHeight }, state.current)
  }, [height, minWidth])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const reduced = typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    // jsdom 等环境没有 requestAnimationFrame：直接落最终帧，避免渲染失败。
    const canAnimate = animate && !reduced && typeof requestAnimationFrame === 'function'
    let frame = 0
    if (canAnimate) {
      state.current.progress = 0
      const started = performance.now()
      const step = () => {
        const elapsed = performance.now() - started
        const linear = Math.min(1, elapsed / DRAW_MS)
        state.current.progress = 1 - Math.pow(1 - linear, 3)
        paint()
        if (linear < 1) frame = requestAnimationFrame(step)
      }
      frame = requestAnimationFrame(step)
    } else {
      state.current.progress = 1
      paint()
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => paint())
    observer?.observe(canvas)
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
      observer?.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paint, animate, ...deps])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !hitTest) return
    const move = (event: PointerEvent) => {
      const rect = canvas.getBoundingClientRect()
      const index = hitTest(event.clientX - rect.left, rect.width)
      if (index === state.current.hover) return
      state.current.hover = index
      state.current.progress = 1
      paint()
    }
    const leave = () => {
      if (state.current.hover === null) return
      state.current.hover = null
      paint()
    }
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerleave', leave)
    return () => {
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerleave', leave)
    }
  }, [paint, hitTest])

  return canvasRef
}

function hairline(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, color: string, dash: number[] = []) {
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = 1
  ctx.setLineDash(dash)
  ctx.beginPath()
  ctx.moveTo(x1, y1)
  ctx.lineTo(x2, y2)
  ctx.stroke()
  ctx.restore()
}

function chip(
  ctx: CanvasRenderingContext2D, x: number, y: number, text: string,
  { background, color, align = 'left' }: { background: string; color: string; align?: 'left' | 'right' },
) {
  ctx.save()
  ctx.font = '680 11px Inter, system-ui, sans-serif'
  const padding = 7
  const width = ctx.measureText(text).width + padding * 2
  const left = align === 'right' ? x - width : x
  const top = y - 9
  const radius = 4
  ctx.beginPath()
  ctx.moveTo(left + radius, top)
  ctx.arcTo(left + width, top, left + width, top + 18, radius)
  ctx.arcTo(left + width, top + 18, left, top + 18, radius)
  ctx.arcTo(left, top + 18, left, top, radius)
  ctx.arcTo(left, top, left + width, top, radius)
  ctx.closePath()
  ctx.fillStyle = background
  ctx.fill()
  ctx.fillStyle = color
  ctx.fillText(text, left + padding, top + 13)
  ctx.restore()
}

export function normalizedBars(facts: Fact[]) {
  const map = new Map<string, { date: string; close: number; volume: number }>()
  for (const fact of facts.filter((item) => item.type === 'daily_bar')) {
    const value = asRecord(fact.value)
    const date = String(value.date ?? fact.observedAt).slice(0, 10)
    const close = Number(value.close)
    const volume = Number(value.volume)
    if (Number.isFinite(close) && (!map.has(date) || fact.source.toLowerCase() === 'yahoo')) {
      map.set(date, { date, close, volume: Number.isFinite(volume) ? volume : 0 })
    }
  }
  return [...map.values()].sort((a, b) => a.date.localeCompare(b.date))
}

export type ChartMark = { date: string; kind: 'event' | 'news'; label: string }

export function PriceChart({ facts, compact = false, marks = [], band }: {
  facts: Fact[]
  compact?: boolean
  marks?: ChartMark[]
  band?: { low: number; high: number; label: string } | null
}) {
  const bars = normalizedBars(facts).slice(compact ? -42 : -90)
  const render = useCallback<Renderer>((ctx, size, state) => {
    const { width, height } = size
    if (bars.length < 2) return
    const accent = token('--v-accent', '#bc421c')
    const line = token('--v-line', '#ddd4c4')
    const lineSoft = token('--v-line-soft', '#e8e1d3')
    const muted = token('--v-ink-muted', '#675e51')
    const surface = token('--v-surface-strong', '#ffffff')
    const pad = { left: 4, right: 6, top: compact ? 34 : 30, bottom: compact ? 26 : 34 }
    const volHeight = compact ? 18 : 26
    const plotHeight = height - pad.top - pad.bottom - volHeight
    const closes = bars.map((item) => item.close)
    const min = Math.min(...closes)
    const max = Math.max(...closes)
    const range = max - min || 1
    const stepX = (width - pad.left - pad.right) / (bars.length - 1)
    const x = (index: number) => pad.left + index * stepX
    const y = (value: number) => pad.top + (max - value) / range * plotHeight

    for (let row = 0; row <= 3; row += 1) {
      hairline(ctx, pad.left, pad.top + row * (plotHeight / 3), width - pad.right, pad.top + row * (plotHeight / 3), lineSoft, [2, 4])
    }

    // 估值参考带：先画在被覆盖层之下，避免压住价格线
    if (band && Number.isFinite(band.low)) {
      const bandTop = y(Math.max(band.low, min - range))
      const bandBottom = y(Math.min(band.high, max + range))
      ctx.save()
      const viz = token('--v-viz-4', '#3f6472')
      const bandRectHeight = Math.max(bandBottom - bandTop, 4)
      ctx.fillStyle = `${viz}1f`
      ctx.fillRect(pad.left, Math.max(bandTop, 0), width - pad.left - pad.right, bandRectHeight)
      ctx.strokeStyle = `${viz}a6`
      ctx.setLineDash([4, 3])
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(pad.left, bandTop)
      ctx.lineTo(width - pad.right, bandTop)
      ctx.moveTo(pad.left, bandBottom)
      ctx.lineTo(width - pad.right, bandBottom)
      ctx.stroke()
      ctx.setLineDash([])
      ctx.font = '660 10px Inter, system-ui, sans-serif'
      ctx.fillStyle = viz
      ctx.fillText(band.label, pad.left + 2, Math.max(bandTop, 0) - 4)
      ctx.restore()
    }

    // 事件与新闻刻度：画在量能带下方，避免遮挡价格
    const markX = (date: string) => {
      const index = bars.findIndex((item) => item.date >= date)
      const resolved = index < 0 ? bars.length - 1 : index
      return { x: x(resolved), index: resolved }
    }
    if (marks.length) {
      ctx.save()
      for (const mark of marks) {
        if (mark.date < bars[0]!.date || mark.date > bars.at(-1)!.date) continue
        const point = markX(mark.date)
        const markerX = Math.min(Math.max(point.x, pad.left + 4), width - pad.right - 4)
        const top = height - pad.bottom + 2
        ctx.fillStyle = mark.kind === 'event' ? accent : muted
        ctx.globalAlpha = mark.kind === 'event' ? .95 : .55
        ctx.beginPath()
        if (mark.kind === 'event') {
          ctx.moveTo(markerX, top)
          ctx.lineTo(markerX + 3, top + 3.4)
          ctx.lineTo(markerX, top + 6.8)
          ctx.lineTo(markerX - 3, top + 3.4)
        } else {
          ctx.arc(markerX, top + 3.4, 1.9, 0, Math.PI * 2)
        }
        ctx.closePath()
        ctx.fill()
      }
      ctx.restore()
    }

    const progress = state.progress
    const lastIndex = (bars.length - 1) * progress
    const cut = Math.max(1, Math.min(bars.length, Math.ceil(lastIndex) + 1))
    const visible = bars.slice(0, cut)

    const volumeTop = height - pad.bottom
    const maxVolume = Math.max(...bars.map((item) => item.volume), 1)
    const barWidth = Math.max(1.5, stepX * 0.55)
    ctx.save()
    ctx.globalAlpha = .38
    ctx.fillStyle = line
    bars.forEach((item, index) => {
      if (index > lastIndex) return
      const barHeight = (item.volume / maxVolume) * volHeight
      ctx.fillRect(x(index) - barWidth / 2, volumeTop - barHeight, barWidth, barHeight)
    })
    ctx.restore()

    const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotHeight)
    gradient.addColorStop(0, `${accent}2e`)
    gradient.addColorStop(1, `${accent}00`)
    ctx.beginPath()
    visible.forEach((item, index) => index ? ctx.lineTo(x(index), y(item.close)) : ctx.moveTo(x(index), y(item.close)))
    ctx.lineTo(x(visible.length - 1), pad.top + plotHeight)
    ctx.lineTo(x(0), pad.top + plotHeight)
    ctx.closePath()
    ctx.fillStyle = gradient
    ctx.fill()

    ctx.beginPath()
    visible.forEach((item, index) => index ? ctx.lineTo(x(index), y(item.close)) : ctx.moveTo(x(index), y(item.close)))
    ctx.strokeStyle = accent
    ctx.lineWidth = 1.8
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.stroke()

    const hover = state.hover
    if (hover !== null && hover >= 0 && hover < bars.length) {
      const item = bars[hover]!
      hairline(ctx, x(hover), pad.top, x(hover), volumeTop, muted, [3, 3])
      ctx.beginPath()
      ctx.arc(x(hover), y(item.close), 3.4, 0, Math.PI * 2)
      ctx.fillStyle = accent
      ctx.fill()
      ctx.strokeStyle = surface
      ctx.lineWidth = 2
      ctx.stroke()
      const near = marks
        .map((mark) => ({ mark, point: markX(mark.date) }))
        .filter(({ point }) => Math.abs(point.x - x(hover)) <= 10)
        .sort((left, right) => Math.abs(left.point.x - x(hover)) - Math.abs(right.point.x - x(hover)))[0]
      if (near) {
        hairline(ctx, near.point.x, pad.top, near.point.x, height - pad.bottom + 10, token('--v-viz-4', '#3f6472'), [3, 3])
      }
      chip(ctx, Math.min(Math.max(x(hover), 46), width - 46), pad.top - 12,
        near ? `${near.mark.date.slice(5)} · ${near.mark.label.slice(0, 18)}` : `${item.date.slice(5)} · ${formatMoney(item.close)}`,
        { background: near ? token('--v-viz-2', '#1c1813') : token('--v-ink', '#1c1813'), color: surface })
    } else if (progress >= 1) {
      const last = bars.at(-1)!
      ctx.beginPath()
      ctx.arc(x(bars.length - 1), y(last.close), 3.4, 0, Math.PI * 2)
      ctx.fillStyle = accent
      ctx.fill()
      ctx.strokeStyle = surface
      ctx.lineWidth = 2
      ctx.stroke()
      chip(ctx, width - pad.right - 4, y(last.close), formatMoney(last.close), { background: accent, color: '#fff', align: 'right' })
    }

    ctx.font = '500 11px Inter, system-ui, sans-serif'
    ctx.fillStyle = muted
    if (progress >= 1 && state.hover === null) {
      ctx.fillText(formatMoney(max), pad.left, pad.top - 12)
      ctx.fillText(formatMoney(min), pad.left, pad.top + plotHeight + 12)
    }
  }, [bars.map((item) => `${item.date}:${item.close}`).join('|'), compact, marks.map((mark) => `${mark.date}:${mark.kind}`).join('|'), band ? `${band.low}:${band.high}` : ''])

  const hitTest = useCallback((clientX: number, width: number) => {
    if (bars.length < 2) return null
    const ratio = (clientX - 4) / Math.max(width - 8, 1)
    return Math.max(0, Math.min(bars.length - 1, Math.round(ratio * (bars.length - 1))))
  }, [bars.length])

  const canvasRef = useChart(render, {
    height: compact ? 190 : 268,
    deps: [bars.map((item) => `${item.date}:${item.close}`).join('|'), compact, marks.map((mark) => `${mark.date}:${mark.kind}`).join('|'), band ? `${band.low}:${band.high}` : ''],
    hitTest,
  })

  if (bars.length < 2) {
    return <div className="v-empty"><strong>暂无足够历史行情</strong><p>至少需要两个交易日的收盘数据才能绘制走势。</p></div>
  }
  return <figure className="v-figure">
    <canvas ref={canvasRef} role="img" aria-label={`${bars[0]!.date} 至 ${bars.at(-1)?.date} 的收盘价与成交量趋势`} />
    <figcaption><span>{bars[0]!.date}</span><span>收盘价与成交量 · 悬停查看单日</span><span>{bars.at(-1)?.date}</span></figcaption>
  </figure>
}

/** 行内微走势：只表达形状与终值，不带坐标。 */
export function Sparkline({ values, width = 128, height = 30, tone = 'neutral' }: {
  values: number[]
  width?: number
  height?: number
  tone?: 'neutral' | 'up' | 'down'
}) {
  const render = useCallback<Renderer>((ctx, size, state) => {
    if (values.length < 2) return
    const color = tone === 'up' ? token('--v-up', '#2c6a3f') : tone === 'down' ? token('--v-down', '#a3341f') : token('--v-ink-muted', '#675e51')
    const min = Math.min(...values)
    const max = Math.max(...values)
    const range = max - min || 1
    const stepX = size.width / (values.length - 1)
    const y = (value: number) => 3 + (max - value) / range * (size.height - 6)
    const visible = Math.max(2, Math.ceil(values.length * state.progress))
    ctx.beginPath()
    values.slice(0, visible).forEach((value, index) => index ? ctx.lineTo(index * stepX, y(value)) : ctx.moveTo(index * stepX, y(value)))
    ctx.strokeStyle = color
    ctx.lineWidth = 1.6
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.stroke()
    const lastX = (visible - 1) * stepX
    ctx.beginPath()
    ctx.arc(lastX, y(values[visible - 1]!), 2.2, 0, Math.PI * 2)
    ctx.fillStyle = color
    ctx.fill()
  }, [values.join(','), tone])
  const canvasRef = useChart(render, { height, minWidth: width, deps: [values.join(','), tone], animate: false })
  return <canvas ref={canvasRef} className="v-sparkline" style={{ width }} aria-hidden="true" />
}

function drawValuation(canvas: HTMLCanvasElement, current: number, historical: number[]) {
  const rect = canvas.getBoundingClientRect()
  const ratio = window.devicePixelRatio || 1
  const width = Math.max(rect.width, 280)
  const height = 100
  canvas.width = width * ratio; canvas.height = height * ratio; canvas.style.height = `${height}px`
  const ctx = canvas.getContext('2d'); if (!ctx) return
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0); ctx.clearRect(0, 0, width, height)
  const max = Math.max(current, historical[1]!) * 1.12
  const x = (value: number) => 18 + value / max * (width - 36)
  ctx.strokeStyle = token('--v-line-strong', '#c6bba8'); ctx.lineWidth = 8; ctx.lineCap = 'round'
  ctx.beginPath(); ctx.moveTo(x(historical[0]!), 50); ctx.lineTo(x(historical[1]!), 50); ctx.stroke()
  ctx.fillStyle = token('--v-accent', '#bc421c')
  ctx.beginPath(); ctx.arc(x(current), 50, 7, 0, Math.PI * 2); ctx.fill()
  ctx.fillStyle = token('--v-ink-muted', '#675e51'); ctx.font = '11px Inter, system-ui'
  ctx.fillText(`${historical[0]!.toFixed(1)}×`, x(historical[0]!) - 14, 78)
  ctx.fillText(`${historical[1]!.toFixed(1)}×`, x(historical[1]!) - 14, 78)
  ctx.fillStyle = token('--v-accent', '#bc421c')
  ctx.fillText(`${current.toFixed(1)}×`, Math.min(x(current) - 14, width - 45), 28)
}

export function ValuationView({ fact, explanation }: { fact: Fact; explanation?: string | null }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const value = asRecord(fact.value)
  const currentMultiples = asRecord(value.current_multiples)
  const ranges = asRecord(value.historical_ranges)
  const historical = Array.isArray(ranges.pe) ? ranges.pe.map(Number) : []
  const multiple = Number(currentMultiples.pe)
  useEffect(() => {
    const element = canvas.current
    if (!element) return
    const draw = () => drawValuation(element, multiple, historical)
    draw()
    if (typeof ResizeObserver === 'undefined') return
    let lastWidth = element.getBoundingClientRect().width
    const observer = new ResizeObserver(() => {
      const next = element.getBoundingClientRect().width
      if (next > 0 && next !== lastWidth) { lastWidth = next; draw() }
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [multiple, historical.join(',')])
  return <div className="v-valuation">
    <div>
      <strong>{Number.isFinite(multiple) ? `${multiple.toFixed(1)}×` : '不可用'}</strong>
      <span>当前 PE</span>
      <p>{explanation ?? '估值仅作为区间参考，不单独构成买卖依据。'}</p>
    </div>
    {Number.isFinite(multiple) && historical.length === 2
      ? <figure className="v-figure">
        <canvas ref={canvas} role="img" aria-label={`当前 PE ${multiple.toFixed(1)} 倍，历史区间 ${historical[0]!.toFixed(1)} 至 ${historical[1]!.toFixed(1)} 倍`} />
        <figcaption><span>当前 PE 与自身历史区间</span></figcaption>
      </figure>
      : <p className="v-muted">历史估值区间不可用</p>}
  </div>
}

export function AllocationDonut({ segments, label }: { segments: Array<{ label: string; value: number }>; label: string }) {
  const render = useCallback<Renderer>((ctx, size, state) => {
    const palette = ['--v-viz-1', '--v-viz-2', '--v-viz-3', '--v-viz-5', '--v-viz-4', '--v-viz-6']
      .map((name, index) => token(name, ['#bc421c', '#1c1813', '#6d7b56', '#a3835a', '#3f6472', '#b3aa9a'][index]!))
    const total = segments.reduce((sum, item) => sum + item.value, 0)
    const center = { x: size.width / 2, y: size.height / 2 }
    const radius = Math.min(size.width, size.height) / 2 - 14
    let angle = -Math.PI / 2
    segments.forEach((item, index) => {
      const sweep = (item.value / total) * Math.PI * 2 * state.progress
      ctx.beginPath()
      ctx.strokeStyle = palette[index % palette.length]!
      ctx.lineWidth = 18
      ctx.lineCap = 'butt'
      ctx.arc(center.x, center.y, radius, angle + .012, angle + sweep - .012)
      ctx.stroke()
      angle += sweep
    })
    ctx.textAlign = 'center'
    ctx.fillStyle = token('--v-ink-muted', '#675e51')
    ctx.font = '500 11px Inter, system-ui'
    ctx.fillText('组合总值', center.x, center.y - 2)
    ctx.fillStyle = token('--v-ink', '#1c1813')
    ctx.font = '660 20px Inter, system-ui'
    ctx.fillText(formatNullableMoney(total), center.x, center.y + 22)
  }, [segments.map((item) => `${item.label}:${item.value}`).join('|')])

  const canvasRef = useChart(render, {
    height: 208,
    deps: [segments.map((item) => `${item.label}:${item.value}`).join('|')],
  })
  return <canvas ref={canvasRef} className="v-donut-canvas" role="img" aria-label={label} />
}

export function EquityCurve({ points, label, principal }: {
  points: PortfolioEquitySnapshot[]
  label: string
  principal?: number | null
}) {
  const principalValue = typeof principal === 'number' && Number.isFinite(principal) && principal > 0 ? principal : null
  const render = useCallback<Renderer>((ctx, size, state) => {
    const { width, height } = size
    if (points.length < 2) return
    const accent = token('--v-accent', '#bc421c')
    const surface = token('--v-surface-strong', '#ffffff')
    const muted = token('--v-ink-muted', '#675e51')
    const values = points.map((item) => item.totalEquity)
    if (principalValue !== null) values.push(principalValue)
    const min = Math.min(...values)
    const max = Math.max(...values)
    const range = max - min || Math.max(max * .02, 1)
    const pad = { left: 4, right: 84, top: principalValue === null ? 24 : 48, bottom: 26 }
    const plotWidth = width - pad.left - pad.right
    const plotHeight = height - pad.top - pad.bottom
    const stepX = plotWidth / Math.max(points.length - 1, 1)
    const x = (index: number) => pad.left + index * stepX
    const y = (value: number) => pad.top + (max - value) / range * plotHeight

    for (let row = 0; row <= 3; row += 1) {
      hairline(ctx, pad.left, pad.top + row * (plotHeight / 3), width - pad.right, pad.top + row * (plotHeight / 3), token('--v-line-soft', '#e8e1d3'), [2, 4])
    }

    const visibleCount = Math.max(2, Math.ceil(points.length * state.progress))
    const visible = points.slice(0, visibleCount)
    const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotHeight)
    gradient.addColorStop(0, `${accent}30`)
    gradient.addColorStop(1, `${accent}00`)
    ctx.beginPath()
    visible.forEach((item, index) => index ? ctx.lineTo(x(index), y(item.totalEquity)) : ctx.moveTo(x(index), y(item.totalEquity)))
    ctx.lineTo(x(visible.length - 1), pad.top + plotHeight)
    ctx.lineTo(x(0), pad.top + plotHeight)
    ctx.closePath()
    ctx.fillStyle = gradient
    ctx.fill()
    if (principalValue !== null) {
      hairline(ctx, pad.left, y(principalValue), width - pad.right, y(principalValue), token('--v-viz-4', '#3f6472'), [5, 4])
    }
    ctx.beginPath()
    visible.forEach((item, index) => index ? ctx.lineTo(x(index), y(item.totalEquity)) : ctx.moveTo(x(index), y(item.totalEquity)))
    ctx.strokeStyle = accent
    ctx.lineWidth = 2
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    ctx.stroke()

    if (principalValue !== null) {
      ctx.fillStyle = token('--v-viz-4', '#3f6472')
      ctx.font = '660 11px Inter, system-ui'
      ctx.fillText(`本金线 · ${formatMoney(principalValue)}`, pad.left + 4, y(principalValue) - 10, plotWidth - 8)
    }

    const hover = state.hover
    if (hover !== null && hover >= 0 && hover < points.length) {
      const item = points[hover]!
      hairline(ctx, x(hover), pad.top, x(hover), pad.top + plotHeight, muted, [3, 3])
      ctx.beginPath()
      ctx.arc(x(hover), y(item.totalEquity), 3.6, 0, Math.PI * 2)
      ctx.fillStyle = accent
      ctx.fill()
      ctx.strokeStyle = surface
      ctx.lineWidth = 2
      ctx.stroke()
      chip(ctx, Math.min(Math.max(x(hover), 62), width - 62), principalValue === null ? pad.top - 10 : 14, `${item.marketDay.slice(5)} · ${formatMoney(item.totalEquity)}`, {
        background: token('--v-ink', '#1c1813'), color: surface,
      })
    }

    const latest = points.at(-1)!
    if (state.progress >= 1 && hover === null) {
      ctx.beginPath()
      ctx.arc(x(points.length - 1), y(latest.totalEquity), 3.6, 0, Math.PI * 2)
      ctx.fillStyle = accent
      ctx.fill()
      ctx.strokeStyle = surface
      ctx.lineWidth = 2
      ctx.stroke()
    }
    ctx.font = '500 11px Inter, system-ui'
    ctx.fillStyle = muted
    ctx.fillText(formatMoney(max), width - pad.right + 10, pad.top + 4, pad.right - 14)
    ctx.fillText(formatMoney(min), width - pad.right + 10, pad.top + plotHeight, pad.right - 14)
    ctx.textAlign = 'right'
    ctx.fillStyle = token('--v-ink', '#1c1813')
    ctx.font = '660 12px Inter, system-ui'
    ctx.fillText(formatMoney(latest.totalEquity), width - pad.right + 74, pad.top + plotHeight / 2)
    ctx.textAlign = 'left'
  }, [points.map((item) => `${item.marketDay}:${item.totalEquity}`).join('|'), principalValue])

  const hitTest = useCallback((clientX: number, width: number) => {
    if (points.length < 2) return null
    const plotWidth = Math.max(width - 88, 1)
    const ratio = Math.max(0, Math.min(1, (clientX - 4) / plotWidth))
    return Math.round(ratio * (points.length - 1))
  }, [points.length])

  const canvasRef = useChart(render, {
    height: 244,
    deps: [points.map((item) => `${item.marketDay}:${item.totalEquity}`).join('|'), principalValue],
    hitTest,
  })
  return <canvas ref={canvasRef} role="img" aria-label={principalValue === null ? label : `${label}；本金线 ${formatMoney(principalValue)}`} />
}

export { formatPercent, formatCompact, formatMaybeNumber }
