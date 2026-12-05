// Same list as the Mac app (Sources/ResessionCore/MeterTheme.swift).
// Keep the two lists in step.
export const THEMES: Record<string, string[]> = {
  original: ['4B9F4A', 'A5CA18', 'F2CD37', 'FE8A18', 'C91A09'],
  'calm-dusk': ['3B82C4', '6B8FD6', '8E7CC3', 'C06C9E', 'D6455D'],
  'color-blind-safe': ['0072B2', '56B4E9', 'F0E442', 'E69F00', 'D55E00'],
  'quiet-mono': ['A8A8A8', '8C8C8C', '707070', '545454', 'D9480F'],
  ocean: ['2EC4B6', '3A9BD5', '3D6FD1', '5B4FC4', '8B2FB8'],
  'soft-pastel': ['8FD19E', 'C5E384', 'F7E08A', 'F6B58A', 'EE8A8A'],
  'forest-to-ember': ['2F6B4F', '6B8E3A', 'B59B2E', 'C2692A', '9C2A1E'],
  'neon-night': ['00E5A0', '00C2FF', '7A5CFF', 'FF3DCB', 'FF3B3B'],
}

// Unknown names fall back to Original.
export function themeColors(id: unknown): number[][] {
  const hexes = THEMES[String(id)] ?? THEMES.original
  return hexes.map(h => [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)))
}
