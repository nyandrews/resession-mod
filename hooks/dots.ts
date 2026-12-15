import { COLORS, METER } from './colors'

// Five colors spread evenly over prompts 1 to 40. Which five comes from the
// theme setting. Positions are (prompt - 1) / 39. Same values as the Mac app.
export const AT = [0, 9 / 39, 19 / 39, 29 / 39, 1]
export const ORANGE = `#${METER.original.light[3]}`
// How many dots the row shows when there is room, as in the Mac app's menu bar.
export const DOTS = 10
// Dots not yet reached are drawn pale, so the lit ones stand out. A fixed light grey,
// since Claude's own 'subtle' came out too dark to see on a dark window.
export const UNLIT = `#${COLORS.unlitDot}`
// The three dot sizes, as in the Mac app. The terminal has one size and ignores it.
// Each is one step below the words beside it or smaller, since the app's dots are
// small next to its text (5, 7 and 9 points).
export const DOT_SIZES = { small: 'caption', medium: 'footnote', large: 'body' } as const

// 0 at the first prompt, 1 at the limit.
export function progress(count: number, limit: number): number {
  if (limit <= 1) return count >= limit ? 1 : 0
  return Math.min(1, Math.max(0, (count - 1) / (limit - 1)))
}

// Memory starts at 0, not 1, so it is measured plainly against its limit.
export function memoryProgress(percent: number, limit: number): number {
  return Math.min(1, Math.max(0, percent / Math.max(1, limit)))
}

export function tone(p: number, colors: number[][]): string {
  const x = Math.min(1, Math.max(0, p))
  const hex = (rgb: readonly number[]) => `#${rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('')}`
  for (let i = 0; i < AT.length - 1; i++) {
    const from = AT[i] ?? 0
    const to = AT[i + 1] ?? 1
    const low = colors[i]
    const high = colors[i + 1]
    if (x <= to && low && high) {
      const t = (x - from) / (to - from)
      return hex(low.map((v, k) => v + ((high[k] ?? v) - v) * t))
    }
  }
  return hex(colors[colors.length - 1] ?? [0, 0, 0])
}
