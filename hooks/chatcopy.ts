// A trimmed copy of the chat, for Claude to read before it writes the handoff note.
//
// The same copy the Mac app makes (ChatCopy.swift in the app). Keep the two in step.
// A long chat has been squeezed by Claude, so the Claude writing the note no longer
// remembers the middle. Tested on ten large chats on 14 Dec 2026: a note written from
// this copy averaged 6.4 out of 10, one written from memory alone 2.2.
//
// Kept: every message typed (cut to 1,500 characters), Claude's replies, and the summaries
// Claude wrote when the chat got long. Dropped: pictures, tool output, thinking.

export const COPY_BUDGET = 250_000
const TYPED_LIMIT = 1500
const RECENT_TURNS = 20
const FILE_COUNT = 40
export const COPY_HEADING = '# Trimmed copy of the last session'
const EDIT_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']

type Turn = { typed?: string; summary?: string; replies: string[] }
export type Copy = { turns: Turn[]; edited: string[]; summaries: Set<string> }

export const emptyCopy = (): Copy => ({ turns: [], edited: [], summaries: new Set() })

function withoutReminders(text: string): string {
  let rest = text.trimStart()
  while (rest.startsWith('<system-reminder>')) {
    const close = rest.indexOf('</system-reminder>')
    if (close < 0) break
    rest = rest.slice(close + '</system-reminder>'.length).trimStart()
  }
  return rest.trim()
}

function textOf(content: unknown, join: string): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b: any) => b?.type === 'text' && typeof b.text === 'string')
    .map((b: any) => b.text)
    .join(join)
}

/** A typed message. `isTyped` is the mod's own test of what the person typed. */
export function addTyped(copy: Copy, row: any): void {
  const text = withoutReminders(textOf(row?.message?.content, ' '))
  if (text) copy.turns.push({ typed: text.slice(0, TYPED_LIMIT), replies: [] })
}

/** A summary Claude wrote when it squeezed the chat. Kept whole, once. */
export function addSummary(copy: Copy, row: any): void {
  const text = withoutReminders(textOf(row?.message?.content, '\n'))
  if (!text || copy.summaries.has(text)) return
  copy.summaries.add(text)
  copy.turns.push({ summary: text, replies: [] })
}

/** One of Claude's rows: its words, and any file it changed. */
export function addReply(copy: Copy, row: any): void {
  const content = row?.message?.content
  if (!Array.isArray(content)) return
  const words = content
    .filter((b: any) => b?.type === 'text' && typeof b.text === 'string')
    .map((b: any) => b.text)
    .join(' ')
    .trim()
  const latest = copy.turns[copy.turns.length - 1]
  if (words && latest) latest.replies.push(words)
  for (const b of content) {
    if (b?.type !== 'tool_use' || !EDIT_TOOLS.includes(b.name)) continue
    const path = b.input?.file_path ?? b.input?.notebook_path
    if (typeof path !== 'string') continue
    copy.edited = copy.edited.filter(p => p !== path)
    copy.edited.push(path)
  }
}

function pieces(copy: Copy, limit: number | null): string[] {
  const out: string[] = []
  const count = copy.turns.length
  let typed = 0
  copy.turns.forEach((turn, i) => {
    if (turn.summary !== undefined) {
      out.push(`## Claude's own summary of the chat so far (made when the chat got long)\n${turn.summary}\n`)
    } else {
      typed += 1
      out.push(`## Typed (${typed})\n${turn.typed ?? ''}\n`)
    }
    let kept = turn.replies
    const last = kept[kept.length - 1]
    if (limit !== null && i < count - RECENT_TURNS && last !== undefined) {
      kept = [last.length <= limit ? last : last.slice(0, limit) + ' [cut]']
    }
    if (kept.length) out.push('Claude: ' + kept.join('\n\nClaude: ') + '\n')
  })
  return out
}

const size = (parts: string[]) => parts.reduce((n, p) => n + p.length, 0) + Math.max(0, parts.length - 1)

/**
 * The copy as text, or '' when nothing was typed. Everything if it fits. If not, older turns
 * keep only Claude's last reply, all cut to one length that fits the budget.
 */
export function renderCopy(copy: Copy, budget = COPY_BUDGET): string {
  if (!copy.turns.some(t => t.typed !== undefined)) return ''
  const files = copy.edited.length
    ? '\n## Files Claude changed (latest last)\n' + copy.edited.slice(-FILE_COUNT).map(p => `- ${p}\n`).join('')
    : ''
  const room = budget - files.length - COPY_HEADING.length - 2
  let body: string[]
  if (size(pieces(copy, null)) <= room) {
    body = pieces(copy, null)
  } else {
    let lo = 0
    let hi = 50_000
    let best = 0
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2)
      if (size(pieces(copy, mid)) <= room) {
        best = mid
        lo = mid + 1
      } else hi = mid - 1
    }
    body = pieces(copy, best)
  }
  return COPY_HEADING + '\n\n' + body.join('\n') + files
}
