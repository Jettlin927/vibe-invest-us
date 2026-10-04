export function pipelineIndex(status: string, stages: string[]) {
  if (['completed', 'partial'].includes(status)) return 6
  if (['failed', 'stopped', 'interrupted', 'budget_exhausted'].includes(status)) {
    return Math.max(0, stages.includes('model_event') ? 4 : stages.includes('financial_context') ? 3 : 1)
  }
  return stages.includes('model_completed') ? 5
    : stages.includes('model_event') ? 4
      : stages.includes('financial_context') ? 3
        : ['running', 'running_model', 'running_tools', 'waiting_for_specialists', 'finalizing'].includes(status) ? 2
          : ['queued', 'planning'].includes(status) ? 1 : 0
}

export function pipelineLabel(stage: string) {
  return ({ queued: '创建分析任务', running: '准备市场与持仓材料', financial_context: '冻结金融上下文', model_event: 'AI 综合判断', model_completed: '校验结构化报告', completed: '保存研究记录' } as Record<string, string>)[stage]
}
