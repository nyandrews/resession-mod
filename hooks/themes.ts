// Same list as the Mac app (Sources/ResessionCore/MeterTheme.swift).
// Keep the two lists in step.
const ORIGINAL = ['4B9F4A', 'A5CA18', 'F2CD37', 'FE8A18', 'C91A09']
export const THEMES: Record<string, string[]> = {
  original: ORIGINAL,
  'color-blind-safe': ['0072B2', '56B4E9', 'F0E442', 'E69F00', 'D55E00'],
  'quiet-mono': ['A8A8A8', '8C8C8C', '707070', '545454', 'D9480F'],
  ocean: ['2EC4B6', '3A9BD5', '3D6FD1', '5B4FC4', '8B2FB8'],
}

// Unknown names fall back to Original.
export function themeColors(id: unknown): number[][] {
  const hexes = THEMES[String(id)] ?? ORIGINAL
  return hexes.map(h => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)))
}

// The Mac app leaves its color choice in this file, under the home folder
// (MeterTheme.sharedFileName in the app). When it is there the app is in charge
// and the mod shows the same five colors. Keep the name in step.
export const SHARED_FILE = '.claude/projects/.resession-colors.json'

// The five colors from that file, or null when it is missing or not as expected.
export function sharedColors(text: unknown): number[][] | null {
  try {
    const colors = JSON.parse(String(text)).colors
    if (!Array.isArray(colors) || colors.length !== 5) return null
    if (!colors.every(c => typeof c === 'string' && /^[0-9a-fA-F]{6}$/.test(c))) return null
    return colors.map((h: string) => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)))
  } catch {
    return null
  }
}

// The person's own typical session, worked out by the Mac app from their past sessions.
// Null when the app has too few sessions to say, or is not installed.
export type Typical = { start: number; growth: number; perPrompt: number }

export function sharedTypical(text: unknown): Typical | null {
  try {
    const t = JSON.parse(String(text)).typical
    const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n > 0
    return t && ok(t.start) && ok(t.growth) && ok(t.perPrompt)
      ? { start: t.start, growth: t.growth, perPrompt: t.perPrompt }
      : null
  } catch {
    return null
  }
}

// The dot size from that file: small, medium or large. Null when it is missing.
export function sharedDotSize(text: unknown): 'small' | 'medium' | 'large' | null {
  try {
    const size = JSON.parse(String(text)).dotSize
    return size === 'small' || size === 'medium' || size === 'large' ? size : null
  } catch {
    return null
  }
}

// When the person presses Hand off in the Mac app, it leaves this small file in the same folder
// (HandOffSignal in the app). A mod running in that session then does its own, better Hand off:
// Claude writes the note and the new session opens by itself. Keep the name in step.
export const HANDOFF_SIGNAL_FILE = '.claude/projects/.resession-handoff.json'

export type HandOffSignal = { session: string; at: number }

// Which session was asked, and when (milliseconds). Null when the file is missing or not as expected.
export function handOffSignal(text: unknown): HandOffSignal | null {
  try {
    const t = JSON.parse(String(text))
    return typeof t?.session === 'string' && t.session && Number.isFinite(t.at) ? { session: t.session, at: t.at } : null
  } catch {
    return null
  }
}

// Where Claude squeezes a chat is a choice per model, saved in Claude's settings file
// (modelSettings.<model>.autoCompactWindow). The Mac app is not allowed to read that file, so
// the mod copies just those choices into this one for it (SqueezeShare in the app). 0 means
// Auto. Keep the name in step.
export const CLAUDE_SETTINGS_FILE = '.claude/settings.json'
export const SQUEEZE_FILE = '.claude/projects/.resession-squeeze.json'

// "300000", 300000, "300k" or "1m" as a size. "auto" or anything else is 0, Claude's own default.
export function squeezeSize(value: unknown): number {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 10_000 ? Math.round(value) : 0
  const text = String(value ?? '').trim().toLowerCase().replace(/,/g, '')
  const scale = text.endsWith('m') ? 1_000_000 : text.endsWith('k') ? 1_000 : 1
  const n = Number(scale === 1 ? text : text.slice(0, -1))
  const size = Math.round(n * scale)
  return text !== '' && Number.isFinite(n) && size >= 10_000 ? size : 0
}

// Each model's squeeze choice from Claude's settings text, or null when it cannot be read.
export function squeezeChoices(text: unknown): Record<string, number> | null {
  try {
    const models = JSON.parse(String(text))?.modelSettings
    if (!models || typeof models !== 'object') return {}
    const out: Record<string, number> = {}
    for (const [model, s] of Object.entries(models as Record<string, any>)) {
      if (s && typeof s === 'object' && 'autoCompactWindow' in s) out[model] = squeezeSize(s.autoCompactWindow)
    }
    return out
  } catch {
    return null
  }
}
