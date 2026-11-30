import type { AgentSessionDetail, AgentSessionInfo, Offered } from './api.js'

const TRANSCRIPT_ROLES = {
  user: '学习者',
  assistant: 'Agent',
  tool: '工具',
} as const

export interface TranscriptImportResult {
  readonly count: number
  readonly message?: string
}

/** Formats an agent session into a speaker-labeled transcript ready for distillation. */
export function formatAgentSessionTranscript(session: AgentSessionDetail): {
  readonly title: string
  readonly text: string
} {
  const transcript = session.messages
    .map((message) => {
      const speaker = TRANSCRIPT_ROLES[message.role]
      return `${speaker}：${message.text.replace(/\s+/g, ' ').trim()}`
    })
    .join('\n\n')
  return {
    title: `Agent 会话：${session.summary.title}`,
    text: `# ${session.summary.title}\n\n${transcript}`,
  }
}

/** Builds a concise label for a local agent session option. */
export function formatSessionOptionLabel(session: AgentSessionInfo, agentName: string): string {
  return `${agentName} — ${session.title}${session.project === undefined ? '' : `（${session.project}）`}`
}

/** Normalizes a distillation response into either an error message or candidate count summary. */
export function interpretDistillResult(
  offered: Offered,
):
  | { readonly ok: true; readonly result: TranscriptImportResult }
  | { readonly ok: false; readonly error: string } {
  if (offered.failure !== undefined) {
    return { ok: false, error: `${offered.failure.message}可以再试一次。` }
  }
  return {
    ok: true,
    result: {
      count: offered.suggestions.length,
      ...(offered.message === undefined ? {} : { message: offered.message }),
    },
  }
}
