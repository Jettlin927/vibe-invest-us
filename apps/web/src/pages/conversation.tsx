import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { EmptyState, Skeleton } from '../components/ui.js'
import { projectChatMessages } from '../lib/chat.js'
import { asRecord, formatAnalysisDate, statusLabel } from '../lib/format.js'
import type { ConversationEvent, ConversationPageProps, ConversationThread } from '../types.js'

const composerMinHeight = 28
const composerMaxHeight = 160

/** 只用于把「正在读取」与「没有会话」区分开。 */
function useSettled(delay: number) {
  const [settled, setSettled] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(true), delay)
    return () => window.clearTimeout(timer)
  }, [delay])
  return settled
}

function shortDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? value : date.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

function statusDot(status: string) {
  if (['failed', 'stopped', 'interrupted', 'budget_exhausted'].includes(status)) return 'v-dot is-off'
  if (['queued', 'running'].includes(status)) return 'v-dot is-warn'
  return 'v-dot'
}

function resizeComposer(input: HTMLTextAreaElement) {
  input.style.height = '0px'
  input.style.height = `${Math.min(Math.max(input.scrollHeight, composerMinHeight), composerMaxHeight)}px`
  input.style.overflowY = input.scrollHeight > composerMaxHeight ? 'auto' : 'hidden'
}

export function ConversationPage({
  initialMessage, threads, thread, events, busy, onOpen, onNew, onCreate, onSend, onCancel,
}: ConversationPageProps) {
  const listRef = useRef<HTMLDivElement>(null)
  const composerInput = useRef<HTMLTextAreaElement>(null)
  const settled = useSettled(1_200)

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    // 有新消息时贴到底部；空态回到顶部，避免引导卡被滚出可视区。
    list.scrollTop = events.length === 0 ? 0 : list.scrollHeight
  }, [events.length])

  const messages = projectChatMessages(events, { includeArtifacts: true })
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  async function copyMessage(key: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((current) => current === key ? null : current), 1600)
    } catch { setCopiedKey(null) }
  }
  const active = busy || Boolean(thread && ['queued', 'running'].includes(thread.status))
  const threadsLoading = threads.length === 0 && !settled
  const waitingForAnswer = Boolean(thread) && messages.length === 0 && active

  function usePrompt(text: string) {
    const input = composerInput.current
    if (!input) return
    input.value = text
    resizeComposer(input)
    input.focus()
  }

  return <div className="conv-layout">
    <aside className="conv-threads" aria-label="研究会话列表">
      <header className="conv-threads-head">
        <div>
          <p className="v-eyebrow">研究会话</p>
          <strong className="v-num">{threads.length}</strong>
        </div>
        <button className="v-btn v-btn-sm" type="button" aria-label="新建对话" onClick={onNew} disabled={active}>＋ 新对话</button>
      </header>
      <div className="conv-threads-body">
        {threadsLoading
          ? <Skeleton rows={3} label="正在读取会话列表" />
          : threads.length === 0
            ? <EmptyState title="还没有会话" hint="在右侧提出第一个问题，会话会自动建立并保存在本地实例。" />
            : <ul className="conv-thread-list">
              {threads.map((item) => <li key={item.id}>
                <button
                  className="conv-thread"
                  type="button"
                  aria-current={item.id === thread?.id ? 'true' : undefined}
                  disabled={active && item.id !== thread?.id}
                  onClick={() => void onOpen(item.id)}
                >
                  <span className="conv-thread-top">
                    <strong className="v-truncate" title={item.title ?? undefined}>{item.title || '未命名研究'}</strong>
                    <small>{shortDate(item.updatedAt)}</small>
                  </span>
                  <span className="conv-thread-bot">
                    <i className={statusDot(item.status)} aria-hidden="true" />
                    <small>{statusLabel(item.status)}</small>
                  </span>
                </button>
              </li>)}
            </ul>}
      </div>
      <p className="conv-threads-foot">会话保存在本地实例，可随时回到历史线程继续追问。</p>
    </aside>

    <section className="conv-panel" aria-label="自由研究对话">
      <header className="conv-panel-head">
        <div className="conv-panel-title">
          <p className="v-eyebrow">RESEARCH THREAD</p>
          <h1 className="v-truncate">{thread?.title || '新研究对话'}</h1>
          <small>{active
            ? 'AI 正在研究并组织回答'
            : thread ? `会话${statusLabel(thread.status)} · 更新于 ${formatAnalysisDate(thread.updatedAt)}` : '先提出问题，AI 再决定是否调用研究工具'}</small>
        </div>
        <div className="conv-panel-actions">
          {thread && <button className="v-btn v-btn-sm v-btn-quiet" type="button" disabled={active} onClick={() => void onOpen(thread.id)}>重新读取</button>}
          {active && thread && <button className="v-btn v-btn-sm v-btn-danger" type="button" onClick={() => void onCancel()}>停止</button>}
        </div>
      </header>

      {Boolean(thread?.sources?.length) && <details className="v-disclosure conv-sources">
        <summary>
          <span>
            <h2>本次对话引用的历史来源</h2>
            <p>{thread!.sources!.length} 份研究 · 只读取列出的报告版本与消息</p>
          </span>
        </summary>
        <div className="v-disclosure-body">
          <ul className="conv-source-list">
            {thread!.sources!.map((source) => <li key={source.sourceRecordId}>
              <div className="conv-source-title">
                {source.available && source.href
                  ? <a href={source.href}>{source.title}</a>
                  : <span>{source.title}（原记录已删除，来源失效）</span>}
                <small>{source.reportVersions.length
                  ? `报告版本 ${source.reportVersions.map((version) => version.version).join('、')}`
                  : '无报告版本'} · 已读取 {source.messageSequences.length} 条消息 · 读取于 {formatAnalysisDate(source.readAt)}</small>
              </div>
            </li>)}
          </ul>
        </div>
      </details>}

      <div className={`conv-log${messages.length === 0 ? ' is-empty' : ''}`} ref={listRef} role="log" aria-live="polite" aria-label="研究对话内容">
        {messages.length === 0 && (waitingForAnswer
          ? <div className="conv-waiting" role="status">
            <p>AI 正在读取来源并组织回答，完成后会显示带依据的结论。</p>
            <Skeleton rows={3} label="AI 正在组织回答" />
          </div>
          : <ConversationIntro onPick={usePrompt} />)}

        {messages.map((message) => <article className={`conv-msg ${message.role}${message.streaming ? ' is-streaming' : ''}`} key={message.key}>
          <header className="conv-meta">
            <span className="conv-avatar" aria-hidden="true" />
            <span className="conv-who">{message.role === 'user' ? '你' : 'vibe'}</span>
            {message.createdAt && <time dateTime={message.createdAt}>{formatClock(message.createdAt)}</time>}
            {message.role === 'assistant' && !message.streaming && <button
              type="button"
              className="conv-copy"
              aria-label="复制这条回答"
              onClick={() => void copyMessage(message.key, message.text)}
            >{copiedKey === message.key ? '已复制' : '复制'}</button>}
          </header>
          <div className="conv-bubble">
            {message.role === 'assistant'
              ? <AssistantMarkdown text={message.text} />
              : <p className="conv-text">{message.text}</p>}
            {message.streaming && <i className="conv-caret" aria-hidden="true" />}
          </div>
        </article>)}

        {events.filter((event) => event.type === 'tool_result' && event.isError !== true
          && ['save_workbench_page', 'restore_workbench_page'].includes(String(event.name))).map((event) => {
          const savedPage = asRecord(asRecord(event.result).page)
          return typeof savedPage.id === 'string' && savedPage.id && typeof savedPage.title === 'string'
            ? <p className="conv-artifact" key={`page-${event.sequence}`}>
              <a href={`/workbench/${encodeURIComponent(savedPage.id)}`}>打开页面：{savedPage.title}</a>
            </p>
            : null
        })}

        {events.filter((event) => event.type === 'tool_call').map((event) => <details className="v-disclosure conv-tool" key={`tool-${event.sequence}`}>
          <summary>
            <span>
              <h2>调用工具：{toolLabel(event)}</h2>
              <p>工具结果和参数按当前权限投影。</p>
            </span>
          </summary>
          <div className="v-disclosure-body">
            <p className="v-muted">这一步的完整输入与输出记录在研究轨迹里。</p>
          </div>
        </details>)}
      </div>

      <div className="conv-dock">
        <ConversationComposer
          key={thread?.id ?? initialMessage}
          inputRef={composerInput}
          initialMessage={thread ? '' : initialMessage}
          mode={thread ? 'send' : 'create'}
          busy={active}
          onSubmit={thread ? onSend : onCreate}
        />
        <p className="conv-dock-hint">Enter 发送 · Shift + Enter 换行 · 会话内容只保存在你的本地实例</p>
      </div>
    </section>
  </div>
}

function toolLabel(event: ConversationEvent) {
  const name = typeof event.name === 'string' && event.name ? event.name : null
  if (!name) return '未命名工具调用'
  return name
}

function formatClock(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.valueOf())) return ''
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
}

function ConversationIntro({ onPick }: { onPick: (text: string) => void }) {
  const prompts = [
    '比较 NVDA 最近两个季度的毛利率变化',
    'COHR 现在的估值处在自身历史的什么位置',
    '科技股占比过高时，回调该怎么处理',
  ]
  return <div className="conv-intro">
    <strong>你想弄清楚什么？</strong>
    <p>可以直接问标的、财报、估值、K 线结构或组合风险。AI 会先判断是否需要调用研究工具，再给出结论、依据与限制。</p>
    <div className="conv-intro-prompts">
      {prompts.map((text) => <button className="v-btn v-btn-sm v-btn-quiet" type="button" key={text} onClick={() => onPick(text)}>{text}</button>)}
    </div>
    <small>提问会作为新会话保存在本地实例；也可以从研究记录页带着旧报告继续追问。</small>
  </div>
}

function AssistantMarkdown({ text }: { text: string }) {
  return <div className="v-read markdown-body"><ReactMarkdown
    skipHtml
    remarkPlugins={[remarkGfm]}
    components={{
      img: ({ alt }) => <span>{alt ?? ''}</span>,
      table: ({ children }) => <div className="markdown-table-scroll v-table-scroll" role="region" aria-label="表格，可横向滚动" tabIndex={0}><table>{children}</table></div>,
    }}
  >{text}</ReactMarkdown></div>
}

function ConversationComposer({ mode, busy, onSubmit, initialMessage = '', inputRef }: {
  initialMessage?: string
  mode: 'create' | 'send'
  busy: boolean
  onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>
  inputRef: { current: HTMLTextAreaElement | null }
}) {
  useEffect(() => {
    const input = inputRef.current
    if (input && initialMessage) { resizeComposer(input); input.focus() }
  }, [initialMessage, inputRef])

  const label = busy
    ? mode === 'create' ? '正在开始…' : '正在发送…'
    : mode === 'create' ? '开始对话' : '发送'

  function submit(event: FormEvent<HTMLFormElement>) {
    void onSubmit(event)
    queueMicrotask(() => {
      const input = inputRef.current
      if (input && !input.value) {
        input.style.height = ''
        input.style.overflowY = 'hidden'
      }
    })
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    event.currentTarget.form?.requestSubmit()
  }

  return <form className="conv-composer" onSubmit={submit}>
    <textarea
      className="conv-input"
      ref={inputRef}
      rows={1}
      name="message"
      defaultValue={initialMessage}
      aria-label={mode === 'create' ? '开始研究对话' : '继续研究对话'}
      placeholder={mode === 'create' ? '问一只股票、一份财报，或一个需要验证的判断…' : '继续追问…'}
      required
      disabled={busy}
      onInput={(event) => resizeComposer(event.currentTarget)}
      onKeyDown={handleKeyDown}
    />
    <button className="v-btn v-btn-primary conv-send" type="submit" aria-label={label} disabled={busy}>
      <span aria-hidden="true">{busy ? '…' : label}</span>
    </button>
  </form>
}
