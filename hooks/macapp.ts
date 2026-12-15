import { CLAUDE_SETTINGS_FILE, SHARED_FILE, SQUEEZE_FILE, sharedColors, sharedDotSize, sharedTypical, squeezeChoices, type Typical } from './themes'
import { timeNow } from './time'

// What the Mac app has left on this Mac. The app is in charge: its colors and dot size
// win over the mod's own settings. Its typical session is where Automatic starts from.
export const fromApp = {
  colors: null as number[][] | null,
  dotSize: null as 'small' | 'medium' | 'large' | null,
  typical: null as Typical | null,
}

// What the app's file said the last time it was read, to tell when it changes.
let appNote = ''

// Reads the app's file. Answers true when it has changed since the last look.
export async function readAppColors($: any): Promise<boolean> {
  let note = ''
  try {
    const home = await $.env.get('HOME')
    if (home) note = String(await $.fs.read(`${home}/${SHARED_FILE}`))
  } catch {
    // no Mac app here, or its file cannot be read: the mod's own setting is used
  }
  if (note === appNote) return false
  appNote = note
  fromApp.colors = sharedColors(note)
  fromApp.dotSize = sharedDotSize(note)
  fromApp.typical = sharedTypical(note)
  return true
}

// Copies Claude's squeeze choices for the Mac app, which may not read Claude's settings.
// Written only when they change, so the file is not touched every few seconds.
let sharedSqueeze = ''
export async function shareSqueeze($: any): Promise<void> {
  try {
    const home = await $.env.get('HOME')
    if (!home || !(await $.fs.exists(`${home}/${CLAUDE_SETTINGS_FILE}`))) return
    const choices = squeezeChoices(await $.fs.read(`${home}/${CLAUDE_SETTINGS_FILE}`))
    if (!choices) return // halfway through being saved: try again next look
    const models = Object.fromEntries(Object.entries(choices).sort(([a], [b]) => a.localeCompare(b)))
    const key = JSON.stringify(models)
    if (key === sharedSqueeze) return
    await $.fs.write(`${home}/${SQUEEZE_FILE}`, JSON.stringify({ models, at: await timeNow($) }) + '\n')
    sharedSqueeze = key
  } catch {
    // no file access here: the app learns the choice from the chat instead
  }
}
