import { nextHandoffName } from './limits'
import { renderCopy } from './chatcopy'
import { countPrompts, seen } from './transcript'
import { timeNow } from './time'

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

// A short chat Claude has not squeezed: Claude still remembers all of it, and the full note
// took two minutes or more to write (measured 15 Dec 2026). A short note keeps the momentum.
// The mod saves the folder, the last save and the unsaved files itself, so Claude leaves them out.
// Part 2 keeps the facts that outlive one chat. Without it, round 5 of the chain test
// (15 Dec 2026) scored 6 of 10: the short note dropped four facts the full notes had carried.
const SHORT_PARTS =
  'Keep it short, under 400 words, in five parts, in this order: ' +
  '1. What I asked for and why. 2. Where things stand. 3. What we were doing right at the end. 4. Tasks still open. 5. The next step. ' +
  'Where things stand is a short list of facts a later session needs even if this chat never touched them: ' +
  'which version is installed and which is public, what is live and whether it matches the saved copy, ' +
  'what is waiting on someone else, and wording or prices that were settled. ' +
  'Copy across every such fact from the note this session began from, if there was one, and update any that changed. ' +
  'Leave out the folder, the last save and the files not yet saved. The mod adds those itself. ' +
  NOTE_RULES()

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

// A long chat has been squeezed, so Claude no longer remembers its middle. The mod saves a
// trimmed copy of the whole chat first, and Claude reads it before writing.
export function copyStep(copy: string): string {
  return copy
    ? `First read all of the trimmed copy of this chat at ${copy}, in parts if it is long. ` +
        'It holds the whole chat, including parts you may no longer remember. Use it with what you remember. '
    : ''
}

export function noteAsk(path: string, copy = '', isShort = false): string {
  return (
    'This session has reached my limit. ' +
    SAVE_FIRST +
    (isShort ? '' : copyStep(copy)) +
    `Then, before anything else, write a ${isShort ? 'short ' : ''}handoff note for a fresh session and save it at ` +
    `${path}. Do not start a new session, it opens by itself once the note is saved. ` +
    (isShort ? SHORT_PARTS : NOTE_PARTS)
  )
}

export const factsPathFor = (note: string) => note.replace(/\.md$/, '-facts.md')

// git on a Mac without Apple's developer tools offers to install them, so look for them first.
const GIT_TOOLS = ['/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app']

async function git($: any, where: string, args: string[]): Promise<string> {
  try {
    const ran = await $.process.run(['git', '-C', where, ...args])
    return ran.exitCode === 0 ? String(ran.stdout ?? '') : ''
  } catch {
    return ''
  }
}

// What git's short status letters mean, in plain words.
function unsavedLine(line: string): string {
  const mark = line.slice(0, 2)
  const name = line.slice(3).trim()
  const what = mark === '??' ? 'new' : mark.includes('D') ? 'deleted' : 'changed'
  return `- ${name} (${what})`
}

// The facts the mod can gather in a second, so Claude does not spend time writing them.
// Saved next to the note. Answers where, or '' if it could not be saved.
export async function saveFacts($: any, note: string, where: string): Promise<string> {
  try {
    const at = new Date(await timeNow($)).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
    const lines = ['# Facts the mod saved at the hand off', '', `Saved: ${at}`, `Folder: ${where}`]
    let hasTools = false
    for (const path of GIT_TOOLS) if (!hasTools && (await $.fs.exists(path))) hasTools = true
    if (where && hasTools && (await $.fs.exists(`${where}/.git`))) {
      const last = (await git($, where, ['log', '-1', '--format=%s'])).trim()
      const status = (await git($, where, ['status', '--short'])).split('\n').filter(l => l.trim())
      if (last) lines.push(`Last save: ${last}`)
      lines.push(status.length ? ['Not saved yet:', ...status.map(unsavedLine)].join('\n') : 'Not saved yet: nothing')
    }
    const path = factsPathFor(note)
    await $.fs.write(path, lines.join('\n') + '\n')
    return path
  } catch {
    return '' // the note still says where things stopped
  }
}

export async function notePathFor($: any): Promise<string> {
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
const OUR_NOTE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-copy|-facts)?\.md$/i

export function isOurNote(name: string): boolean {
  return OUR_NOTE.test(name)
}

export async function clearOldNotes($: any): Promise<void> {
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
export async function saveCopy($: any): Promise<string> {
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

export async function openFreshSession($: any, note: string, folder: string, facts = ''): Promise<boolean> {
  try {
    const opened = await $.process.run(['open', freshSessionLink(note, folder, facts)])
    return opened.exitCode === 0
  } catch {
    return false // no `open` here: not a Mac
  }
}

// In the desktop app on a Mac, Hand off opens the new session itself, with the same
// link and wording as the Mac app's button. Asking Claude to open one does not work:
// a request sent by a button does not count as the person's own, so Claude is refused.
// The same message the Mac app's button sends. Plain words for the person reading
// it. The file and ID go last, labelled for Claude.
// `folder` is where the session started, for when the chat file does not say.
function freshSessionLink(note: string, folder: string, facts = ''): string {
  const path = seen.path || 'the newest session file'
  const id = seen.path ? seen.path.split('/').pop()!.replace(/\.jsonl$/, '') : ''
  const steps = [
    'Tell me where my last session stopped, in a few plain lines.',
    'Ask me what to work on next.',
  ]
  const factsLine = facts ? ` The folder, last save and unsaved files are at ${facts}.` : ''
  if (note) steps.unshift(`Read the note at ${note} first. It says where my last session stopped.${factsLine}`)
  if (id) steps.push('Ask me whether to archive the previous session, with archiving as the first and suggested answer. Archive it only if I say yes, then tell me in one line that you did.')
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
