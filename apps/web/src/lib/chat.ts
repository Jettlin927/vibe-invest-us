import type { ChatMessage, ChatProjectionEvent } from '../types.js'

export function projectChatMessages(
  events: ChatProjectionEvent[], options: { includeArtifacts?: boolean } = {},
): ChatMessage[] {
  const messages: ChatMessage[] = []
  let streamingIndex = -1
  for (const event of events) {
    if ((event.type === 'user_message' || event.type === 'runtime_follow_up')
      && typeof event.message === 'string') {
      streamingIndex = -1
      messages.push({ key: `user-${event.sequence}`, role: 'user', text: event.message, createdAt: event.createdAt })
    } else if (event.type === 'text_delta' && typeof event.text === 'string') {
      if (streamingIndex >= 0) messages[streamingIndex]!.text += event.text
      else {
        streamingIndex = messages.length
        messages.push({
          key: `assistant-stream-${event.sequence}`,
          role: 'assistant', text: event.text, streaming: true, createdAt: event.createdAt,
        })
      }
    } else if (event.type === 'chat_completed' && typeof event.text === 'string') {
      const finalMessage = {
        key: `assistant-${event.sequence}`, role: 'assistant' as const, text: event.text, createdAt: event.createdAt,
      }
      if (streamingIndex >= 0) messages[streamingIndex] = finalMessage
      else messages.push(finalMessage)
      streamingIndex = -1
    } else if (options.includeArtifacts && event.type === 'artifact_completed') {
      messages.push({
        key: `artifact-${event.sequence}`, role: 'assistant',
        text: '研究报告 Artifact 已保存，可在研究记录中继续查看。',
      })
    }
  }
  return messages
}

export function createMessageId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
