import type { Reading } from '../types'
import { DAY, MINUTE } from './time'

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
  if (left >= DAY) return { text: DAYS[new Date(at).getDay()] ?? '', isCountdown: false }
  const minutes = Math.ceil(left / MINUTE)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  const text = h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`
  return { text, isCountdown: true }
}

// The plan part of the bar: in full, in a short form for narrow windows, and
// barest of all with the reset times left off.
export function planText(r: Reading, now: number): { full: string; short: string; bare: string } {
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

// Claude reports the plan numbers only with a reply, so a new session has none until its
// first answer, and a reply without them would blank them. They belong to the account, not
// the chat, so the last ones seen are kept and shown until their window resets.
export type PlanLimit = { kind: string; percentUsed: number; resetsAt?: string }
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

export async function planLimits($: any, reported: readonly PlanLimit[] | undefined, now: number): Promise<readonly PlanLimit[]> {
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
