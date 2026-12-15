import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Reading } from '../types'
import { autoLimits, detail, headline, nextHandoffName, pause, share } from './limits'
import type { Limits } from './limits'
import { addReply, addSummary, addTyped, emptyCopy, renderCopy, type Copy } from './chatcopy'
import { HANDOFF_SIGNAL_FILE, SHARED_FILE, handOffSignal, sharedColors, sharedDotSize, sharedTypical, themeColors, type Typical } from './themes'

const reading = atom(
  { plugin: 'resession', key: 'reading' } as const,
  {
    prompts: 0,
    percent: null,
    usd: null,
    fiveHour: null,
    week: null,
    fiveHourResets: null,
    weekResets: null,
    now: null,
    maxPrompts: null,
    maxPercent: null,
  } as Reading,
)

// Works with or without a handoff skill installed: the ask spells out what the
// note needs, so any copy of Claude can write it.
// The same nine parts Claude writes for itself when a session fills up, with no length limit.
// A head to head test on 12 Dec 2026 scored that fuller summary above our one page note.
// Two rules for every note, in our own words. The same words as HandoffNote.rules in the Mac app.
// A note is read later, when things may have moved on, and it may be shared, so no secrets.
function NOTE_RULES(): string {
  return (
    'Begin the note with the date and time you wrote it, then this line: ' +
    'Things may have changed since this was written. ' +
    'Check that saved work, websites and online accounts are still as described before acting on anything here. ' +
    'Leave out passwords, keys and sign-in codes. Write "removed" where one was.'
  )
}

const NOTE_PARTS =
  'The note must have these nine parts, in this order: ' +
  '1. What I asked for and why. ' +
  '2. The key ideas and terms. ' +
  '3. The files that matter, by their exact names, and what changed in each. ' +
  '4. Errors we hit and how each was fixed. ' +
  '5. Problems solved and any still being worked on. ' +
  '6. Every message I typed, in order. ' +
  '7. Tasks still open. ' +
  '8. What we were doing right at the end. ' +
  '9. The next step. ' +
  NOTE_RULES() +
  ' Be complete. There is no length limit.'

// A long session often ends with work not yet saved. Claude asks, it never saves on its own,
// because saving can mean putting work online and not everyone keeps their work that way.
export const SAVE_FIRST =
  'If there is work in this project that is not saved yet, ask me first whether to save it, and wait for my answer. ' +
  'Do not save anything without my yes. '

export const handOffAsk = (copy = '') =>
  'This session has reached my limit. ' +
  SAVE_FIRST +
  copyStep(copy) +
  'Then write a handoff note for a fresh session. ' +
  'If you have a handoff skill, use it. Otherwise write the note yourself. ' +
  NOTE_PARTS +
  ' ' +
  'Then start a new session that begins from that note if you can. If you cannot, show me the note so I can paste it into a new session.'

// On desktop the old session writes the note first, then the new session opens by itself
// and reads it. A very long chat is too big for the new session to read, a note is not.
// The Mac app saves its note in the same place, so the two never clash.
let noteWanted = ''
// Claude may stop to ask something before the note, such as whether to save. A stop with no
// note yet is not the end, so the mod waits a few turns for it, then opens without it.
const NOTE_TURNS = 3
let noteTurns = 0

// A long chat has been squeezed, so Claude no longer remembers its middle. The mod saves a
// trimmed copy of the whole chat first, and Claude reads it before writing.
export function copyStep(copy: string): string {
  return copy
    ? `First read all of the trimmed copy of this chat at ${copy}, in parts if it is long. ` +
        'It holds the whole chat, including parts you may no longer remember. Use it with what you remember. '
    : ''
}

export function noteAsk(path: string, copy = ''): string {
  return (
    'This session has reached my limit. ' +
    SAVE_FIRST +
    copyStep(copy) +
    'Then, before anything else, write a handoff note for a fresh session and save it at ' +
    `${path}. Do not start a new session, it opens by itself once the note is saved. ` +
    NOTE_PARTS
  )
}

async function notePathFor($: any): Promise<string> {
  try {
    const home = await $.env.get('HOME')
    const id = seen.path ? seen.path.split('/').pop()!.replace(/\.jsonl$/, '') : ''
    if (home && id) return `${home}/.claude/projects/resession-handoffs/${id}.md`
  } catch {
    // no home folder here: the new session opens without a note
  }
  return ''
}

// Hand off notes and their copies pile up in one folder. Each Hand off clears out the ones
// older than 30 days, as the Mac app does. Only files named like ours are touched.
export const KEEP_DAYS = 30
const OUR_NOTE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-copy)?\.md$/i

export function isOurNote(name: string): boolean {
  return OUR_NOTE.test(name)
}

async function clearOldNotes($: any): Promise<void> {
  try {
    const home = await $.env.get('HOME')
    if (!home) return
    const dir = `${home}/.claude/projects/resession-handoffs`
    if (!(await $.fs.exists(dir))) return
    const cutoff = (await timeNow($)) - KEEP_DAYS * 24 * 60 * 60_000
    for (const entry of await $.fs.list(dir)) {
      if (entry.kind !== 'file' || entry.isLink || !isOurNote(entry.name) || entry.mtimeMs >= cutoff) continue
      try {
        await $.fs.remove(`${dir}/${entry.name}`)
      } catch {
        // in use or not ours to remove: try again next Hand off
      }
    }
  } catch {
    // no folder or no file access here: nothing to clear
  }
}

// Saves the trimmed copy next to the notes and answers where, or '' if it could not.
async function saveCopy($: any): Promise<string> {
  try {
    await countPrompts($) // reads anything new in the chat first
    const note = await notePathFor($)
    const text = renderCopy(seen.copy)
    if (!note || !text) return ''
    const path = note.replace(/\.md$/, '-copy.md')
    await $.fs.write(path, text)
    return path
  } catch {
    return '' // the note is still written, from what Claude remembers
  }
}

async function openFreshSession($: any, note: string): Promise<boolean> {
  try {
    const opened = await $.process.run(['open', freshSessionLink(note)])
    return opened.exitCode === 0
  } catch {
    return false // no `open` here: not a Mac
  }
}

// In the desktop app on a Mac, Hand off opens the new session itself, with the same
// link and wording as the Mac app's button. Asking Claude to open one does not work:
// a request sent by a button does not count as the person's own, so Claude is refused.
// The folder this session works in, so the new session opens in the same one.
let folder = ''

// The same message the Mac app's button sends. Plain words for the person reading
// it. The file and ID go last, labelled for Claude.
function freshSessionLink(note = ''): string {
  const path = seen.path || 'the newest session file'
  const id = seen.path ? seen.path.split('/').pop()!.replace(/\.jsonl$/, '') : ''
  const steps = [
    'Tell me where my last session stopped, in a few plain lines.',
    'Ask me what to work on next.',
  ]
  if (note) steps.unshift(`Read the note at ${note} first. It says where my last session stopped.`)
  if (id) steps.push('Archive the previous session and tell me in one line that you did. Leave it open only if I say to keep it open.')
  if (seen.title) steps.push(`Rename this session to "${nextHandoffName(seen.title)}".`)
  const ask =
    'Pick up where I left off.\n\n' +
    steps.map((step, i) => `${i + 1}. ${step}`).join('\n') +
    '\n\nKeep it short and in everyday words.' +
    `\n\nFor Claude: the last session is saved at ${path}` +
    (id ? ` (session id ${id}).` : '.') +
    (note ? ' It can be very long, so search it for a detail only. Do not read it from the top.' : '')
  // The folder the session works in now. It can move after the session starts.
  const where = seen.cwd || folder
  const inFolder = where ? `&folder=${encodeURIComponent(where)}` : ''
  return `claude://code/new?q=${encodeURIComponent(ask)}${inFolder}`
}

// Five colors spread evenly over prompts 1 to 40. Which five comes from the
// theme setting. Positions are (prompt - 1) / 39. Same values as the Mac app.
const AT = [0, 9 / 39, 19 / 39, 29 / 39, 1]
const ORANGE = '#fe8a18'
// How many dots the row shows when there is room, as in the Mac app's menu bar.
const DOTS = 10
// Dots not yet reached are drawn pale, so the lit ones stand out. A fixed light grey,
// since Claude's own 'subtle' came out too dark to see on a dark window.
const UNLIT = '#cccccc'
// The three dot sizes, as in the Mac app. The terminal has one size and ignores it.
// Each is one step below the words beside it or smaller, since the app's dots are
// small next to its text (5, 7 and 9 points).
const DOT_SIZES = { small: 'caption', medium: 'footnote', large: 'body' } as const

// 0 at the first prompt, 1 at the limit.
function progress(count: number, limit: number): number {
  if (limit <= 1) return count >= limit ? 1 : 0
  return Math.min(1, Math.max(0, (count - 1) / (limit - 1)))
}

// Memory starts at 0, not 1, so it is measured plainly against its limit.
function memoryProgress(percent: number, limit: number): number {
  return Math.min(1, Math.max(0, percent / Math.max(1, limit)))
}

function tone(p: number, colors: number[][]): string {
  const x = Math.min(1, Math.max(0, p))
  for (let i = 0; i < AT.length - 1; i++) {
    if (x <= AT[i + 1]) {
      const t = (x - AT[i]) / (AT[i + 1] - AT[i])
      const hex = colors[i].map((v, k) =>
        Math.round(v + (colors[i + 1][k] - v) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      return `#${hex.join('')}`
    }
  }
  return `#${colors[colors.length - 1].map(v => v.toString(16).padStart(2, '0')).join('')}`
}

type Context = {
  window?: number
  tokens?: number
  percent?: number
  breakdown?: { rawMaxTokens: number; percentage: number }
}

// How full the session's memory is, 0 to 100. Claude's plain `percent` is measured
// against the model's full memory, but Claude starts a fresh summary earlier, at the
// size /context shows. Measure against that size so the number matches Claude's own.
function fill(context: Context): number | undefined {
  const size = context.breakdown?.rawMaxTokens
  if (size && context.tokens != null) {
    return Math.min(100, Math.round((context.tokens / size) * 100))
  }
  return context.breakdown?.percentage ?? context.percent
}

function toReading(
  prompts: number,
  percent: number | undefined,
  usd: number | undefined,
  limits: readonly { kind: string; percentUsed: number; resetsAt?: string }[],
  now: number,
  max: Limits,
): Reading {
  const pick = (kind: string) =>
    limits.find(l => l.kind === kind)?.percentUsed ?? null
  const resets = (kind: string) =>
    limits.find(l => l.kind === kind)?.resetsAt ?? null
  return {
    prompts,
    percent: percent ?? null,
    usd: usd ?? null,
    fiveHour: pick('five_hour'),
    week: pick('seven_day'),
    fiveHourResets: resets('five_hour'),
    weekResets: resets('seven_day'),
    now,
    maxPrompts: max.prompts,
    maxPercent: max.percent,
  }
}

// The time now. Claude's own clock where there is one, the computer's otherwise.
async function timeNow($: any): Promise<number> {
  try {
    const now = await $.clock.now()
    if (typeof now === 'number') return now
  } catch {
    // no clock here
  }
  return Date.now()
}

const MINUTE = 60_000
// How often the mod looks for a new choice made in the Mac app.
const LOOK = 3_000
const DAY = 24 * 60 * MINUTE
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

type ResetLabel = { text: string; isCountdown: boolean }

// When a plan limit starts over: a countdown inside a day ("2h 10m", "35m"),
// the day's name beyond that ("Thu"). Nothing once the time has passed or
// when Claude gave no time.
function resetLabel(resetsAt: string | null | undefined, now: number): ResetLabel | null {
  if (!resetsAt) return null
  const at = Date.parse(resetsAt)
  if (Number.isNaN(at)) return null
  const left = at - now
  if (left <= 0) return null
  if (left >= DAY) return { text: DAYS[new Date(at).getDay()], isCountdown: false }
  const minutes = Math.ceil(left / MINUTE)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  const text = h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`
  return { text, isCountdown: true }
}

// The plan part of the bar: in full, in a short form for narrow windows, and
// barest of all with the reset times left off.
function planText(r: Reading, now: number): { full: string; short: string; bare: string } {
  const five = resetLabel(r.fiveHourResets, now)
  const week = resetLabel(r.weekResets, now)
  const long = (l: ResetLabel | null) =>
    l == null ? '' : l.isCountdown ? ` (resets in ${l.text})` : ` (resets ${l.text})`
  const brief = (l: ResetLabel | null) => (l == null ? '' : ` ↻ ${l.text}`)
  return {
    full: `plan: ${r.fiveHour ?? 0}% of 5 hours${long(five)}, ${r.week ?? 0}% of week${long(week)}`,
    short: `5h ${r.fiveHour ?? 0}%${brief(five)} · week ${r.week ?? 0}%${brief(week)}`,
    bare: `5h ${r.fiveHour ?? 0}% · week ${r.week ?? 0}%`,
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

let seen = nothingSeen('')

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

async function countPrompts($: any): Promise<number> {
  try {
    const { transcriptPath } = await $.session.info()
    if (!transcriptPath) return await $.session.turns()
    // A brand new session has no saved file until the first prompt is sent.
    // Nothing typed yet means 0, not Claude's own count, which starts at 1 there.
    if (!(await $.fs.exists(transcriptPath))) {
      seen = nothingSeen(transcriptPath)
      return 0
    }
    const { size } = await $.fs.stat(transcriptPath)
    if (seen.path !== transcriptPath || size < seen.offset) {
      seen = nothingSeen(transcriptPath)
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

// Hand off, the same for the button here and for a request from the Mac app's button.
// In the desktop app on a Mac Claude writes the note, then the new session opens. Anywhere
// the new session cannot be opened (the terminal, another system, no Claude app), fall back
// to asking for a note the person can paste.
let surface = ''
async function startHandOff($: any, where: string): Promise<void> {
  await clearOldNotes($)
  const copy = await saveCopy($)
  if (where === 'desktop') {
    const note = await notePathFor($)
    if (note) {
      // Claude writes the note now. The new session opens when that turn is done.
      noteWanted = note
      noteTurns = 0
      await $.prompt.submit({ text: noteAsk(note, copy), asUser: true })
      $.ui.toast('Claude is writing a note first. Approve it if it asks. The new session opens by itself.')
      return
    }
    if (await openFreshSession($, '')) return
  }
  await $.prompt.submit({ text: handOffAsk(copy), asUser: true })
  $.ui.toast('Claude is writing a handoff note. Approve the new session if it asks.')
}

// The Mac app asks for a Hand off by leaving a small file. Act on it once, and only when it
// names this session and is fresh, so an old file never starts one.
let lastSignal = 0
const SIGNAL_FRESH = 60_000
async function readHandOffSignal($: any): Promise<void> {
  if (surface !== 'desktop' || noteWanted || !seen.path) return
  let text = ''
  try {
    const home = await $.env.get('HOME')
    if (!home || !(await $.fs.exists(`${home}/${HANDOFF_SIGNAL_FILE}`))) return
    text = String(await $.fs.read(`${home}/${HANDOFF_SIGNAL_FILE}`))
  } catch {
    return
  }
  const signal = handOffSignal(text)
  if (!signal || signal.at <= lastSignal) return
  const id = seen.path.split('/').pop()!.replace(/\.jsonl$/, '')
  if (signal.session !== id) return
  const now = await timeNow($)
  if (now - signal.at > SIGNAL_FRESH) return
  lastSignal = signal.at
  await startHandOff($, surface)
}

// The Mac app's colors, when it has left its choice on this Mac. The app is in
// charge: these win over the mod's own Colors setting.
let appColors: number[][] | null = null
// The Mac app's dot size, the same way. It wins over the mod's own Dot size setting.
let appDotSize: 'small' | 'medium' | 'large' | null = null

// The person's own typical session, from the Mac app. Automatic starts from it.
let appTypical: Typical | null = null

// What the app's file said the last time it was read, to tell when it changes.
let appNote = ''

// Reads the app's file. Answers true when it has changed since the last look.
async function readAppColors($: any): Promise<boolean> {
  let note = ''
  try {
    const home = await $.env.get('HOME')
    if (home) note = String(await $.fs.read(`${home}/${SHARED_FILE}`))
  } catch {
    // no Mac app here, or its file cannot be read: the mod's own setting is used
  }
  if (note === appNote) return false
  appNote = note
  appColors = sharedColors(note)
  appDotSize = sharedDotSize(note)
  appTypical = sharedTypical(note)
  return true
}

// Claude reports the plan numbers only with a reply, so a new session has none until its
// first answer, and a reply without them would blank them. They belong to the account, not
// the chat, so the last ones seen are kept and shown until their window resets.
type PlanLimit = { kind: string; percentUsed: number; resetsAt?: string }
const PLAN_KEY = 'planLimits'
const PLAN_KINDS = ['five_hour', 'seven_day']
const FIVE_HOURS = 5 * 60 * 60_000

export function stillCurrent(saved: { limits: PlanLimit[]; at: number } | undefined, now: number): PlanLimit[] {
  if (!saved || !Array.isArray(saved.limits) || typeof saved.at !== 'number') return []
  return saved.limits.filter(l => {
    if (!PLAN_KINDS.includes(l.kind) || typeof l.percentUsed !== 'number') return false
    const ends = l.resetsAt ? Date.parse(l.resetsAt) : NaN
    // With no reset time, trust it no longer than the shorter window.
    return Number.isFinite(ends) ? ends > now : now - saved.at < FIVE_HOURS
  })
}

async function planLimits($: any, reported: readonly PlanLimit[] | undefined, now: number): Promise<readonly PlanLimit[]> {
  const live = (reported ?? []).filter(l => PLAN_KINDS.includes(l.kind))
  try {
    if (live.length > 0) {
      await $.store.set(PLAN_KEY, { limits: live.map(l => ({ ...l })), at: now })
      return reported ?? []
    }
    const kept = stillCurrent(await $.store.get(PLAN_KEY), now)
    return kept.length > 0 ? [...(reported ?? []), ...kept] : reported ?? []
  } catch {
    return reported ?? [] // no store here: show what Claude reported
  }
}

// Reads the session again and saves what the bar shows. Automatic limits use the
// Mac app's own sum. Otherwise the two numbers from settings are used.
async function refresh($: any, own: Limits, isAutomatic: boolean): Promise<Reading> {
  const prompts = await countPrompts($)
  await readAppColors($)
  const usage = await $.session.usage({ breakdown: 'summary' })
  const now = await timeNow($)
  const context: Context = usage.context
  const window = context.breakdown?.rawMaxTokens ?? context.window ?? 400_000
  const max = isAutomatic
    ? autoLimits(
        { prompts, replies: seen.replies, first: seen.first, last: seen.last, grown: seen.grown },
        window,
        appTypical,
      )
    : own
  const limits = await planLimits($, usage.rateLimits, now)
  const fresh = toReading(prompts, fill(context), usage.cost?.usd, limits, now, max)
  await update($, reading, () => fresh)
  return fresh
}

export const register: Register = (on, options) => {
  // Automatic uses the Mac app's own sum. "My own" uses the two numbers in settings.
  const isAutomatic = options.limits !== 'my-own'
  const own: Limits = {
    prompts: Number(options.maxPrompts ?? 40),
    percent: Number(options.maxContextPercent ?? 60),
  }
  const ownColors = themeColors(options.theme)
  const ownDotSize = DOT_SIZES[options.dotSize as keyof typeof DOT_SIZES] ?? DOT_SIZES.medium
  // Moves the countdowns on once a minute while nothing is typed.
  let tick: { cancel: () => void } | undefined
  // Looks at the Mac app's choices every few seconds, so a change there shows here
  // without waiting for the next prompt.
  let look: { cancel: () => void } | undefined
  // The limit notice shows once each time a session reaches its limit.
  let isTold = false

  on('session.start', async ($, e, next) => {
    if (typeof e.cwd === 'string') folder = e.cwd
    if (typeof e.surface === 'string') surface = e.surface
    try {
      tick?.cancel()
      tick = $.clock.every(MINUTE, async () => {
        const at = await timeNow($)
        await update($, reading, r => ({ ...r, now: at }))
      })
      look?.cancel()
      look = $.clock.every(LOOK, async () => {
        await readHandOffSignal($)
        if (!(await readAppColors($))) return
        // Saving the reading again redraws the row in the new colors and size.
        const at = await timeNow($)
        await update($, reading, r => ({ ...r, now: at }))
      })
    } catch {
      // no timers here: the countdowns still update on every prompt
    }
    await refresh($, own, isAutomatic)
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const result = await next(e)
    await refresh($, own, isAutomatic)
    return result
  })

  on('turn.complete', async ($, e, next) => {
    if (noteWanted) {
      const note = noteWanted
      let isSaved = false
      let canLook = true
      try {
        isSaved = await $.fs.exists(note)
      } catch {
        canLook = false // cannot look: open without the note
      }
      noteTurns++
      if (isSaved || !canLook || noteTurns >= NOTE_TURNS) {
        noteWanted = ''
        if (!isSaved) $.ui.toast('The note was not saved, so the new session opens without it.')
        if (!(await openFreshSession($, isSaved ? note : ''))) {
          $.ui.toast('The new session could not be opened. Ask Claude for a handoff note instead.')
        }
      } else {
        $.ui.toast('Answer Claude to go on. The new session opens once the note is saved.')
      }
    }
    const r = await refresh($, own, isAutomatic)
    const isSqueezed = seen.squeezed > 0
    const isDue =
      isSqueezed ||
      r.prompts >= (r.maxPrompts ?? own.prompts) ||
      (r.percent ?? 0) >= (r.maxPercent ?? own.percent)
    if (isDue && !isTold) {
      $.ui.toast(
        isSqueezed
          ? 'Claude squeezed this chat. Time to hand off.'
          : 'Handoff limit reached. Time to hand off.',
      )
    }
    isTold = isDue
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const r = await read($, reading)
    const colors = appColors ?? ownColors
    const dotSize = appDotSize ? DOT_SIZES[appDotSize] : ownDotSize
    const { Box, Button, Text } = $.ui.resolve(e)
    if (typeof e.surface === 'string') surface = e.surface
    const handOff = () => startHandOff($, e.surface)
    // A value saved by an older copy of the mod has no limits in it yet.
    const maxPrompts = r.maxPrompts ?? own.prompts
    const maxPercent = r.maxPercent ?? own.percent
    // The same three stages and the same words as the Mac app's window.
    const limits: Limits = { prompts: maxPrompts, percent: maxPercent }
    // Once Claude has squeezed the chat it is time to hand off, whatever the count says.
    const isSqueezed = seen.squeezed > 0
    const used = isSqueezed
      ? Math.max(1, share(r.prompts, r.percent ?? 0, limits))
      : share(r.prompts, r.percent ?? 0, limits)
    const isDue = used >= 1
    const isFilling = !isDue && used >= 0.75
    // After a long pause in a large session, say so in place of "Filling up".
    const at = r.now ?? (await timeNow($))
    const hasPlan = r.fiveHour != null || r.week != null
    const paused =
      !isDue && seen.lastAt > 0 ? pause(at - seen.lastAt, seen.last, seen.tidied, hasPlan) : undefined
    const title = paused ? 'Long pause' : isDue || isFilling ? headline(used) : ''
    // Memory is written as a share of its limit, "54% of limit", the same words and
    // the same rounding as the Mac app's menu bar (MeterDots.swift).
    const memoryShare = Math.round(((r.percent ?? 0) / Math.max(1, maxPercent)) * 100)
    const memory = r.percent == null ? '' : ` · ${memoryShare}% of limit`
    // Beside a headline the count is shortened to "12 of 15" to leave room.
    const head = `${r.prompts} of ${maxPrompts}${title ? '' : ' prompts'}${memory}`
    // The barest count, "12 of 15". The word "prompts" goes before the ten dots do.
    const bare = `${r.prompts} of ${maxPrompts}${memory}`
    const left = isSqueezed
      ? 'Claude squeezed this chat · '
      : paused
      ? paused.stage === 'soon'
        ? `hand off within ${paused.minutes} min while it is cheap · `
        : 'a fresh start costs less · '
      : isFilling
        ? `${detail(r.prompts, r.percent ?? 0, limits)} · `
        : ''
    // Plan users see how much of their plan is used. With no plan limits reported
    // the row ends after the session's numbers. No dollar figure shows, as in the
    // Mac app: Claude sometimes leaves the plan limits out for plan users too.
    const plans = hasPlan
      ? planText(r, r.now ?? (await timeNow($)))
      : { full: '', short: '', bare: '' }
    // A thin upright line parts this session's numbers from the plan's.
    const withPlan = (session: string, plan: string) => (plan ? `${session} │ ${plan}` : session)
    // From the fullest row to the barest. The first that fits the room shows.
    // Words go before dots, and the session's numbers are never dropped. The reset
    // times go first.
    const choices = [
      { dots: DOTS, words: withPlan(`${left}${head}`, plans.full) },
      { dots: DOTS, words: withPlan(`${left}${head}`, plans.short) },
      { dots: DOTS, words: withPlan(head, plans.short) },
      { dots: DOTS, words: withPlan(bare, plans.short) },
      { dots: DOTS, words: withPlan(bare, plans.bare) },
      { dots: 1, words: withPlan(head, plans.short) },
      { dots: 1, words: withPlan(bare, plans.short) },
      { dots: 1, words: withPlan(bare, plans.bare) },
      { dots: 1, words: head },
    ]
    // Cells taken by the headline, the button and the gaps around them.
    // The button is always there, as in the Mac app. Its words change at the limit.
    const press = isDue ? 'Hand off now' : 'Hand off'
    const taken = (title ? title.length + 3 : 0) + press.length + 5
    const room = Number(e.props.bodyColumns)
    const row = !(room > 0)
      ? choices[0]
      : (choices.find(c => c.dots + 1 + taken + c.words.length <= room) ?? choices[choices.length - 1])
    // One dot alone shows whichever is further along: prompt count or memory.
    const worst = Math.max(
      progress(r.prompts, maxPrompts),
      memoryProgress(r.percent ?? 0, maxPercent),
    )
    // Ten dots fill the way the Mac app's menu bar does (MeterDots.swift): the
    // first lights on the first prompt, all ten at the limit, each its own color.
    const lit = used > 0 ? Math.max(1, Math.min(DOTS, Math.ceil(used * DOTS))) : 0

    return (
      <Box gap={1}>
        {row.dots === 1 ? (
          <Text size={dotSize} color={tone(worst, colors)}>●</Text>
        ) : (
          <Box>
            {Array.from({ length: DOTS }, (_, k) =>
              k < lit ? (
                <Text key={`dot${k}`} size={dotSize} color={tone(k / (DOTS - 1), colors)}>
                  ●
                </Text>
              ) : (
                <Text key={`dot${k}`} size={dotSize} color={UNLIT}>
                  ●
                </Text>
              ),
            )}
          </Box>
        )}
        {title && (
          // Same weight and grey as the words beside it. It turns orange at the limit and during a long pause.
          <Text dimColor={!isDue && !paused} color={isDue || paused ? ORANGE : undefined}>
            {title}
          </Text>
        )}
        <Text dimColor>{title ? `· ${row.words}` : row.words}</Text>
        <Button key="handoff" label={press} onPress={handOff} />
      </Box>
    )
  })
}
