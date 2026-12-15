export const MINUTE = 60_000
export const DAY = 24 * 60 * MINUTE

// The time now. Claude's own clock where there is one, the computer's otherwise.
export async function timeNow($: any): Promise<number> {
  try {
    const now = await $.clock.now()
    if (typeof now === 'number') return now
  } catch {
    // no clock here
  }
  return Date.now()
}
