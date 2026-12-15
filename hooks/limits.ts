// The same sums and words as the Mac app, so the two always agree.
// Limits: Sources/ResessionCore/AutoLimits.swift. Words: Sources/ResessionCore/Glance.swift.
// Session names: SessionReader.nextHandoffName. Keep them in step.

export type Growth = {
  prompts: number
  // Replies Claude gave, and the size of the conversation at the first and the latest one.
  replies: number
  first: number
  last: number
  // Everything the conversation grew by, reply to reply, leaving out the drops
  // when Claude tidies a long session.
  grown?: number
}

export type Limits = { prompts: number; percent: number }

const TYPICAL_START = 80_000
const TYPICAL_GROWTH_PER_REPLY = 1_100
const TYPICAL_REPLIES_PER_PROMPT = 5.5
const RESTART_COST = 70_000
// The earliest hand off, as an amount of chat. A quarter of the usual 400K.
const MIN_HANDOFF_TOKENS = 100_000
const MIN_PROMPTS = 15
const MAX_PROMPTS = 40

const clamp = (v: number, low: number, high: number) => Math.min(Math.max(v, low), high)
const round5 = (v: number) => Math.round(v / 5) * 5

// Typical values until the session has 5 prompts and 20 replies to measure.
// `own` is the person's own typical session from the Mac app, used in place of the
// built-in values until this session can be measured.
export function autoLimits(
  g: Growth,
  window: number,
  own?: { start: number; growth: number; perPrompt: number } | null,
): Limits {
  const measured = g.prompts >= 5 && g.replies >= 20
  const start = clamp(measured ? g.first : (own?.start ?? TYPICAL_START), 20_000, 200_000)
  const growth = clamp(
    measured ? Math.max(g.grown ?? 0, g.last - g.first) / (g.replies - 1) : (own?.growth ?? TYPICAL_GROWTH_PER_REPLY),
    300,
    5_000,
  )
  const perPrompt = clamp(measured ? g.replies / g.prompts : (own?.perPrompt ?? TYPICAL_REPLIES_PER_PROMPT),
    1.5,
    15,
  )
  const bestReplies = Math.sqrt((2 * RESTART_COST) / (0.1 * growth))
  const prompts = clamp(round5(bestReplies / perPrompt), MIN_PROMPTS, MAX_PROMPTS)
  const tokensThen = start + growth * prompts * perPrompt
  // The hand off point is an amount of chat, rounded to 20K, then shown as a share of where
  // Claude squeezes. A person can move the squeeze point (300K, 400K, 1M), and the best
  // moment to hand off does not move with it.
  const size = Math.max(window, 1)
  const tokens = clamp(Math.round(tokensThen / 20_000) * 20_000, MIN_HANDOFF_TOKENS, size * 0.8)
  const percent = Math.round((tokens / size) * 100)
  return { prompts, percent }
}

// How close the session is to a hand-off: 0 at the start, 1 at the limit.
export function share(prompts: number, percent: number, limits: Limits): number {
  return Math.max(prompts / Math.max(1, limits.prompts), percent / Math.max(1, limits.percent))
}

export function headline(s: number): string {
  return s >= 1 ? 'Time to hand off' : s >= 0.75 ? 'Filling up' : 'Plenty of room'
}

// One short line about whichever limit is closer. Prompts win a tie.
export function detail(prompts: number, percent: number, limits: Limits): string {
  const byPrompts = prompts / Math.max(1, limits.prompts)
  const byMemory = percent / Math.max(1, limits.percent)
  if (byPrompts >= byMemory) {
    const left = limits.prompts - prompts
    if (left > 0) return `${left} ${left === 1 ? 'prompt' : 'prompts'} left`
    return left === 0 ? 'Prompt limit reached' : `${-left} past the prompt limit`
  }
  const left = limits.percent - percent
  // Written as a share of the limit, "35% full", the same words as the Mac app (Glance.swift).
  return left > 0
    ? `Memory ${Math.round((percent / Math.max(1, limits.percent)) * 100)}% full`
    : 'Memory limit reached'
}

// After about an hour with no reply, Claude re-reads the whole session at full price.
// A large session is then cheaper to hand off than to carry on (Glance.pauseNote).
// The cost is a cliff at the hour, and asking for a handoff note after it pays the full price
// too, so the useful warning comes before it, from 45 minutes. The hour is for Claude plans.
// Pay-per-use gets five minutes, so there the early warning would not be true and is left out.
const PAUSE_MS = 3_600_000
const PAUSE_WARNING_MS = 2_700_000
const PAUSE_TOKENS = 100_000

// 'soon' with the minutes left before the hour, 'late' after it, or nothing.
export type Pause = { stage: 'soon'; minutes: number } | { stage: 'late' } | undefined

export function pause(idleMs: number, tokens: number, tidied: boolean, hasPlan: boolean): Pause {
  if (tokens < PAUSE_TOKENS || tidied) return undefined
  if (idleMs >= PAUSE_MS) return { stage: 'late' }
  if (hasPlan && idleMs >= PAUSE_WARNING_MS) {
    return { stage: 'soon', minutes: Math.max(1, Math.ceil((PAUSE_MS - idleMs) / 60_000)) }
  }
  return undefined
}

// "Topic" becomes "Topic (1)", "Topic (1)" becomes "Topic (2)". A count at the
// front, from older names, moves to the end.
export function nextHandoffName(title: string): string {
  let base = title.trim()
  let count = 0
  const atEnd = base.match(/^(.*)\((\d+)\)$/s)
  const atFront = base.match(/^\((\d+)\)(.*)$/s)
  if (atEnd) {
    count = Number(atEnd[2])
    base = (atEnd[1] ?? '').trim()
  } else if (atFront) {
    count = Number(atFront[1])
    base = (atFront[2] ?? '').trim()
  }
  return `${base} (${count + 1})`
}
