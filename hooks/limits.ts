// The same sums and words as the Mac app, so the two always agree.
// Limits: Sources/ResessionCore/AutoLimits.swift. Words: Sources/ResessionCore/Glance.swift.
// Session names: SessionReader.nextHandoffName. Keep them in step.

export type Growth = {
  prompts: number
  // Replies Claude gave, and the size of the conversation at the first and the latest one.
  replies: number
  first: number
  last: number
}

export type Limits = { prompts: number; percent: number }

const TYPICAL_START = 80_000
const TYPICAL_GROWTH_PER_REPLY = 1_100
const TYPICAL_REPLIES_PER_PROMPT = 5.5
const RESTART_COST = 70_000
const MIN_PROMPTS = 15
const MAX_PROMPTS = 40

const clamp = (v: number, low: number, high: number) => Math.min(Math.max(v, low), high)
const round5 = (v: number) => Math.round(v / 5) * 5

// Typical values until the session has 5 prompts and 20 replies to measure.
export function autoLimits(g: Growth, window: number): Limits {
  const measured = g.prompts >= 5 && g.replies >= 20
  const start = clamp(measured ? g.first : TYPICAL_START, 20_000, 200_000)
  const growth = clamp(
    measured ? (g.last - g.first) / (g.replies - 1) : TYPICAL_GROWTH_PER_REPLY,
    300,
    5_000,
  )
  const perPrompt = clamp(measured ? g.replies / g.prompts : TYPICAL_REPLIES_PER_PROMPT, 1.5, 15)
  const bestReplies = Math.sqrt((2 * RESTART_COST) / (0.1 * growth))
  const prompts = clamp(round5(bestReplies / perPrompt), MIN_PROMPTS, MAX_PROMPTS)
  const tokensThen = start + growth * prompts * perPrompt
  const percent = clamp(round5((tokensThen / Math.max(window, 1)) * 100), 25, 80)
  return { prompts, percent }
}

// How close the session is to a hand-off: 0 at the start, 1 at the limit.
export function share(prompts: number, percent: number, limits: Limits): number {
  return Math.max(prompts / Math.max(1, limits.prompts), percent / Math.max(1, limits.percent))
}

export function headline(s: number): string {
  return s >= 1 ? 'Time to hand off' : s >= 0.75 ? 'Getting full' : 'Plenty of room'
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
  return left > 0 ? `Memory ${left}% from its limit` : 'Memory limit reached'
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
    base = atEnd[1].trim()
  } else if (atFront) {
    count = Number(atFront[1])
    base = atFront[2].trim()
  }
  return `${base} (${count + 1})`
}
