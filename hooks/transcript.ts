import { addReply, addSummary, addTyped, emptyCopy, type Copy } from './chatcopy'

// Claude's engine has the newer Uint8Array.fromBase64. The checker's built-in list
// is older and does not know it yet, so it is named here.
declare global {
  interface Uint8ArrayConstructor {
    fromBase64(text: string): Uint8Array
  }
}

// Reads the session's saved file the same way the Mac app does: typed prompts,
// Claude's replies and how big the conversation was at each, the session's name
// and its folder. A summary squeeze by Claude cannot restart the count. It
// remembers how far it has read and only reads what was added since.
// Bytes are turned into one character each, so offsets stay exact.
type Seen = {
  path: string
  offset: number
  carry: string
  count: number
  replies: number
  first: number
  last: number
  grown: number
  // When Claude last replied, and whether it has tidied the session since.
  lastAt: number
  tidied: boolean
  // How many times Claude has squeezed this chat. Once it has, details from the middle are
  // gone, so it is time to hand off whatever the count says. Same rule as the Mac app.
  squeezed: number
  ids: Set<string>
  title: string
  cwd: string
  // The trimmed copy of the chat, built as the file is read, for the handoff note.
  copy: Copy
}

const nothingSeen = (path: string): Seen => ({
  path,
  offset: 0,
  carry: '',
  count: 0,
  replies: 0,
  first: 0,
  last: 0,
  grown: 0,
  lastAt: 0,
  tidied: false,
  squeezed: 0,
  ids: new Set(),
  title: '',
  cwd: '',
  copy: emptyCopy(),
})

// One record, kept for the whole run and reset in place, so every file that reads it
// sees the same one.
export const seen = nothingSeen('')

function startOver(path: string): void {
  Object.assign(seen, nothingSeen(path))
}

// How text starts when Claude or the app wrote it into the chat, not you: background
// task notes, reminders, wake-ups, the output of commands, and "interrupted" markers.
// Same list as the Mac app (SessionReader.machineStarts). Keep them in step.
const MACHINE_STARTS = [
  '<task-notification',
  '<system-reminder',
  '<ci-monitor-event',
  '<side-sessions-event',
  '<wake',
  '<relay',
  '<bash-input',
  '<bash-stdout',
  '<bash-stderr',
  '<local-command-stdout',
  '<local-command-stderr',
  '[Request interrupted',
  '[shell reconnected',
  'Caveat:',
]

function isMachineText(text: unknown): boolean {
  let rest = String(text ?? '').trimStart()
  // A reminder can sit in front of what you typed. Look at what comes after it.
  while (rest.startsWith('<system-reminder>')) {
    const close = rest.indexOf('</system-reminder>')
    if (close < 0) break
    rest = rest.slice(close + '</system-reminder>'.length).trimStart()
  }
  if (!rest) return true
  return MACHINE_STARTS.some(start => rest.startsWith(start))
}

function isTypedPrompt(row: any): boolean {
  if (row?.type !== 'user' || row.isMeta === true) return false
  // The summary Claude writes when it tidies a long session is not something you typed.
  if (row.isCompactSummary === true) return false
  const content = row.message?.content
  if (typeof content === 'string') return !isMachineText(content)
  if (Array.isArray(content)) {
    if (content.some((b: any) => b?.type === 'tool_result')) return false
    return content.some((b: any) => b?.type === 'text' && !isMachineText(b.text))
  }
  return false
}

// The file is read as plain bytes, one per character. This turns a line back into
// proper text, so names with accents or non-English letters come out right.
function asText(line: string): string {
  try {
    return decodeURIComponent(escape(line))
  } catch {
    return line
  }
}

const WORTH_READING = ['"type":"user"', '"type": "user"', '"type":"assistant"', '"type": "assistant"', '"custom-title"']

function takeRow(row: any): void {
  if (typeof row?.cwd === 'string' && row.cwd) seen.cwd = row.cwd
  if (row?.type === 'custom-title') {
    if (typeof row.customTitle === 'string' && row.customTitle) seen.title = row.customTitle
    return
  }
  if (row?.type === 'user' && row.isCompactSummary === true) {
    seen.tidied = true
    seen.squeezed += 1
    addSummary(seen.copy, row)
    return
  }
  if (isTypedPrompt(row)) {
    seen.count += 1
    addTyped(seen.copy, row)
    return
  }
  if (row?.type === 'assistant') addReply(seen.copy, row)
  const usage = row?.type === 'assistant' ? row.message?.usage : undefined
  if (!usage) return
  // Claude saves one reply as several rows. Count it once.
  const id = row.message?.id
  if (typeof id === 'string') {
    if (seen.ids.has(id)) return
    seen.ids.add(id)
  }
  const size =
    (usage.input_tokens ?? 0) +
    (usage.cache_creation_input_tokens ?? 0) +
    (usage.cache_read_input_tokens ?? 0)
  seen.replies += 1
  if (seen.replies === 1) seen.first = size
  else if (size > seen.last) seen.grown += size - seen.last
  const at = typeof row.timestamp === 'string' ? Date.parse(row.timestamp) : NaN
  if (!Number.isNaN(at)) seen.lastAt = at
  seen.tidied = false
  seen.last = size
}

export async function countPrompts($: any): Promise<number> {
  try {
    const { transcriptPath } = await $.session.info()
    if (!transcriptPath) return await $.session.turns()
    // A brand new session has no saved file until the first prompt is sent.
    // Nothing typed yet means 0, not Claude's own count, which starts at 1 there.
    if (!(await $.fs.exists(transcriptPath))) {
      startOver(transcriptPath)
      return 0
    }
    const { size } = await $.fs.stat(transcriptPath)
    if (seen.path !== transcriptPath || size < seen.offset) {
      startOver(transcriptPath)
    }
    while (seen.offset < size) {
      const length = Math.min(size - seen.offset, 3 * 1024 * 1024)
      const { base64 } = await $.fs.read(transcriptPath, {
        as: 'bytes',
        offset: seen.offset,
        length,
      })
      const bytes = Uint8Array.fromBase64(base64)
      let text = seen.carry
      for (let i = 0; i < bytes.length; i += 8192) {
        text += String.fromCharCode(...bytes.subarray(i, i + 8192))
      }
      const lines = text.split('\n')
      seen.carry = lines.pop() ?? ''
      for (const line of lines) {
        if (WORTH_READING.some(mark => line.includes(mark))) {
          try {
            takeRow(JSON.parse(asText(line)))
          } catch {
            // a line we cannot read is skipped, as in the Mac app
          }
        }
      }
      seen.offset += bytes.length
      if (bytes.length === 0) break
    }
    return seen.count
  } catch {
    return await $.session.turns()
  }
}
