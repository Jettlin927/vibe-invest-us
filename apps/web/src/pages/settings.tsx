import { useRef, useState } from 'react'
import type { RuntimeSettings } from '@vibe-invest/contracts'
import { runtimeSettingLimits } from '@vibe-invest/contracts'

import { productApi } from '../api/client.js'
import { Banner, Card, Chip, EmptyState, Field, Skeleton } from '../components/ui.js'
import { PageHead } from '../components/shell.js'
import { formatTime } from '../lib/format.js'
import type { SettingsPageProps } from '../types.js'

type FieldSpec = { key: keyof RuntimeSettings; label: string }
type FieldGroup = { title: string; note: string; fields: FieldSpec[] }

const fieldGroups: FieldGroup[] = [
  {
    title: 'Agent 执行',
    note: '规定一次研究里模型可以调用工具多少轮、能跑多久。',
    fields: [
      { key: 'mainAgentToolRounds', label: '主 Agent 轮次' },
      { key: 'specialistAgentToolRounds', label: '专项 Agent 轮次' },
      { key: 'researchActiveMinutes', label: '研究时长（分钟）' },
      { key: 'executionWallClockMinutes', label: 'Execution 墙钟（分钟）' },
    ],
  },
  {
    title: '并发与超时',
    note: '同时开工的上限；下调可以减轻本机与模型端点的压力。',
    fields: [
      { key: 'analysisConcurrency', label: '研究并发' },
      { key: 'modelConcurrency', label: '模型并发' },
      { key: 'toolConcurrency', label: '工具并发' },
      { key: 'modelRequestTimeoutMinutes', label: '模型请求超时（分钟）' },
    ],
  },
  {
    title: '上下文与时效',
    note: '报告新鲜度用于提示旧结论；Compaction 保留量决定压缩后仍留在上下文里的 Token。',
    fields: [
      { key: 'reportFreshnessDays', label: 'Freshness（天）' },
      { key: 'compactionReserveTokens', label: 'Compaction 保留 Token' },
    ],
  },
  {
    title: '实验开关',
    note: '扁平 Agent 模式跳过分层调度，仅在排查问题时开启。',
    fields: [
      { key: 'agentModeFlat', label: '扁平 Agent 模式（0=分层，1=扁平，实验）' },
      { key: 'flatAgentToolRounds', label: '扁平模式轮次上限' },
    ],
  },
]

/** 系统设置：能力自检 + Runtime 设置表单 + 运行中 execution 的冻结值。 */
export function SettingsPage({ health, modelConfigured, settings, onReload }: SettingsPageProps) {
  const [writeError, setWriteError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)

  const capabilities = [
    {
      title: 'Analysis API',
      description: '分析任务、研究记录与持仓管理',
      ready: health?.status === 'ok',
      readyLabel: '在线',
      unavailableLabel: '不可用',
    },
    {
      title: 'Financial Data',
      description: '行情、新闻、财报与确定性计算',
      ready: health?.dependencies.financialData.status === 'ok',
      readyLabel: '在线',
      unavailableLabel: '不可用',
    },
    {
      title: 'AI Model',
      description: '由 .env 指定的兼容模型端点；这里只检查配置完整性',
      ready: modelConfigured,
      readyLabel: '已配置',
      unavailableLabel: '未配置',
    },
    {
      title: 'PostgreSQL',
      description: '持仓、权益历史、事实与研究轨迹',
      ready: health?.dependencies.productDatabase.status === 'ok',
      readyLabel: '在线',
      unavailableLabel: '不可用',
    },
  ].map((capability) => capability.ready
    ? { ...capability, stateLabel: capability.readyLabel, stateText: '最近一次自检结果正常。' }
    : health
      ? { ...capability, stateLabel: capability.unavailableLabel, stateText: '最近一次自检未通过，相关区块会显示明确缺口。' }
      : { ...capability, stateLabel: '待自检', stateText: '正在等待实例自检结果；此时不会显示为不可用。' })
  const readyCount = capabilities.filter(({ ready }) => ready).length

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const body = Object.fromEntries(fieldGroups.flatMap(({ fields }) => fields).map(({ key }) => [key, Number(data.get(key))]))
    await writeSettings('Runtime 设置保存失败', () => productApi.settings.update(body))
  }

  async function restoreDefaults() {
    await writeSettings('Runtime 设置恢复失败', () => productApi.settings.restore())
  }

  async function restoreField(key: keyof RuntimeSettings) {
    if (!settings) return
    await writeSettings('Runtime 设置恢复失败', () => productApi.settings.update({ [key]: settings.defaults[key] }))
  }

  async function writeSettings(message: string, write: () => Promise<Response>) {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setWriteError('')
    try {
      const response = await write()
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: unknown } | null
        const detail = typeof body?.error === 'string' ? `：${body.error}` : ''
        throw new Error(`${message}（HTTP ${response.status}）${detail}`)
      }
      await onReload()
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : message)
    } finally {
      submittingRef.current = false
      setSubmitting(false)
    }
  }

  return <div className="v-settings">
    <PageHead
      eyebrow="INSTANCE SETTINGS"
      title="系统设置"
      description="普通 Runtime 设置保存在 PostgreSQL；密钥值永远不会返回浏览器。"
      actions={<button type="button" className="v-btn v-btn-quiet" disabled={submitting} onClick={() => void onReload()}>重新读取</button>}
    />

    <div className="v-stack">
      <section className="v-set-capabilities" aria-label="能力自检">
        <header className="v-set-section-head">
          <div>
            <h2>能力自检</h2>
            <p>逐个核对本实例依赖的服务；任何一项缺失都会在导航栏显示「能力受限」。</p>
          </div>
          <Chip tone={readyCount === capabilities.length ? 'ok' : 'warn'}>{readyCount}/{capabilities.length} 就绪</Chip>
        </header>
        <div className="v-grid v-grid-2 v-set-cap-grid">{capabilities.map((capability) => <Card
          key={capability.title}
          as="article"
          className="v-set-cap"
          title={capability.title}
          description={capability.description}
          actions={<Chip tone={capability.ready ? 'ok' : health ? 'danger' : 'default'}>{capability.stateLabel}</Chip>}
        >
          <p className="v-set-cap-state">{capability.stateText}</p>
        </Card>)}
        </div>
        {!health && settings && <Banner tone="warn" action={<button type="button" className="v-btn v-btn-sm v-btn-quiet" onClick={() => void onReload()}>重新读取</button>}>
          尚未取得实例自检结果，无法判断依赖是否可用。
        </Banner>}
        {health && readyCount < capabilities.length && <Banner tone="warn">
          有 {capabilities.length - readyCount} 项能力当前不可用；相关区块会显示明确的数据缺口。
        </Banner>}
      </section>

      {!settings && <Card title="正在读取 Runtime 设置" description="读取失败时可以重新读取，不会写入任何值。">
        <Skeleton rows={4} label="正在读取 Runtime 设置" />
      </Card>}

      {settings?.current && settings.defaults && <Card
        className="v-set-runtime"
        title={<>
          <h2>Runtime 设置</h2>
          <p className="v-set-revision">当前 revision #{settings.current.id}</p>
        </>}
        description={`上次修改：${formatTime(settings.current.createdAt)}`}
        actions={<button
          type="button"
          className="v-btn v-btn-quiet"
          disabled={submitting}
          onClick={() => void restoreDefaults()}
        >恢复全部默认值</button>}
      >
        {writeError && <Banner action={<button type="button" className="v-btn v-btn-sm v-btn-quiet" onClick={() => setWriteError('')}>知道了</button>}>{writeError}</Banner>}
        <form className="v-set-form" key={settings.current.id} aria-busy={submitting} onSubmit={(event) => void save(event)}>
          {fieldGroups.map((group) => <fieldset className="v-set-group" key={group.title}>
            <legend>{group.title}</legend>
            <p className="v-set-group-note">{group.note}</p>
            <div className="v-set-fields">{group.fields.map(({ key, label }) => <div className="v-set-field" key={key}>
              <Field label={label} hint={<span className="v-set-field-hint">
                <span>默认 {settings.defaults![key].toLocaleString('zh-CN')} · 允许 {runtimeSettingLimits[key][0]}–{runtimeSettingLimits[key][1].toLocaleString('zh-CN')}</span>
                <button
                  type="button"
                  className="v-btn v-btn-sm v-btn-quiet v-set-restore"
                  disabled={submitting}
                  onClick={() => void restoreField(key)}
                >恢复此项</button>
              </span>}>
                <input
                  className="v-input"
                  aria-label={label}
                  name={key}
                  type="number"
                  min={runtimeSettingLimits[key][0]}
                  max={runtimeSettingLimits[key][1]}
                  defaultValue={settings.current!.values[key]}
                  disabled={submitting}
                  required
                />
              </Field>
            </div>)}
            </div>
          </fieldset>)}
          <div className="v-set-form-actions">
            <button type="submit" className="v-btn v-btn-primary" disabled={submitting}>{submitting ? '保存中…' : '保存 Runtime 设置'}</button>
            <small>保存后写入新的 revision；已经运行的 execution 继续使用启动时的冻结值。</small>
          </div>
        </form>
      </Card>}

      {settings?.current && <Card
        className="v-set-frozen"
        title="运行中的冻结值"
        description="每个运行中的 execution 锁定启动时的设置快照，改设置不会影响它。"
        actions={<Chip tone={settings.activeExecutions.length ? 'accent' : 'default'}>{settings.activeExecutions.length} 个运行中</Chip>}
      >
        {settings.activeExecutions.length
          ? <ul className="v-frozen-list">{settings.activeExecutions.map((snapshot) => <li key={snapshot.executionId}>
            <div className="v-frozen-head">
              <strong>运行 execution {snapshot.executionId}</strong>
              <small>revision #{snapshot.id} · {formatTime(snapshot.createdAt)}</small>
            </div>
            <p>{formatFrozenSettings(snapshot.values)}</p>
          </li>)}</ul>
          : <EmptyState title="当前没有运行中的 execution" hint="新的研究启动时会写入冻结值，这里会列出各自的快照。" />}
      </Card>}
    </div>
  </div>
}

function formatFrozenSettings(settings: RuntimeSettings) {
  const mode = settings.agentModeFlat === 1
    ? `扁平 ${settings.flatAgentToolRounds} 轮`
    : `主 Agent ${settings.mainAgentToolRounds} 轮 · 专项 ${settings.specialistAgentToolRounds} 轮`
  return `${mode} · 研究 ${settings.researchActiveMinutes} 分钟 · 墙钟 ${settings.executionWallClockMinutes} 分钟 · 研究/模型/工具并发 ${settings.analysisConcurrency}/${settings.modelConcurrency}/${settings.toolConcurrency} · 模型超时 ${settings.modelRequestTimeoutMinutes} 分钟 · Freshness ${settings.reportFreshnessDays} 天 · Compaction 保留 ${settings.compactionReserveTokens.toLocaleString('zh-CN')} Token`
}
