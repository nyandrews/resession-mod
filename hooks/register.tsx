import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Reading } from '../types'
import { autoLimits, detail, headline, pause, share } from './limits'
import type { Limits } from './limits'
import { HANDOFF_SIGNAL_FILE, handOffSignal, themeColors } from './themes'
import { clearOldNotes, handOffAsk, noteAsk, notePathFor, openFreshSession, saveCopy, saveFacts } from './handoff'
import { countPrompts, seen } from './transcript'
import { DOTS, DOT_SIZES, UNLIT, memoryProgress, progress, tone } from './dots'
import { planLimits, planText } from './plan'
import { fromApp, readAppColors, shareSqueeze } from './macapp'
import { MINUTE, timeNow } from './time'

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

// On desktop the old session writes the note first, then the new session opens by itself
// and reads it. A very long chat is too big for the new session to read, a note is not.
// The Mac app saves its note in the same place, so the two never clash.
let noteWanted = ''
// Claude may stop to ask something before the note, such as whether to save. A stop with no
// note yet is not the end, so the mod waits a few turns for it, then opens without it.
const NOTE_TURNS = 3
let noteTurns = 0

// The folder this session works in, so the new session opens in the same one.
let folder = ''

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

// How often the mod looks for a new choice made in the Mac app.
const LOOK = 3_000

// Hand off, the same for the button here and for a request from the Mac app's button.
// In the desktop app on a Mac Claude writes the note, then the new session opens. Anywhere
// the new session cannot be opened (the terminal, another system, no Claude app), fall back
// to asking for a note the person can paste.
let surface = ''
async function startHandOff($: any, where: string): Promise<void> {
  await clearOldNotes($)
  // A chat Claude has not squeezed is still all in its memory, so no copy is needed.
  await countPrompts($) // reads anything new in the chat first
  const isShort = seen.squeezed === 0
  const copy = isShort ? '' : await saveCopy($)
  if (where === 'desktop') {
    const note = await notePathFor($)
    if (note) {
      // Claude writes the note now. The new session opens when that turn is done.
      noteWanted = note
      noteTurns = 0
      await $.prompt.submit({ text: noteAsk(note, copy, isShort), asUser: true })
      $.ui.toast('Claude is writing a note first. Approve it if it asks. The new session opens by itself.')
      return
    }
    if (await openFreshSession($, '', folder)) return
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
        fromApp.typical,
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
        await shareSqueeze($)
        if (!(await readAppColors($))) return
        // Saving the reading again redraws the row in the new colors and size.
        const at = await timeNow($)
        await update($, reading, r => ({ ...r, now: at }))
      })
    } catch {
      // no timers here: the countdowns still update on every prompt
    }
    await shareSqueeze($)
    await refresh($, own, isAutomatic)
    return next(e)
  })

  // The prompt is sent first. If the band's update then fails, the prompt still goes as sent.
  on('prompt.submit', async ($, e, next) => {
    const result = await next(e)
    await refresh($, own, isAutomatic)
    return result
  }).catch(($, e, next) => next(e))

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
        // Gathered now, after any save Claude was asked to make.
        const facts = isSaved ? await saveFacts($, note, seen.cwd || folder) : ''
        if (!(await openFreshSession($, isSaved ? note : '', folder, facts))) {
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
    const colors = fromApp.colors ?? ownColors
    const dotSize = fromApp.dotSize ? DOT_SIZES[fromApp.dotSize] : ownDotSize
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
    // Memory is written as a share of its limit, "54% full", the same words and
    // the same rounding as the Mac app's menu bar (MeterDots.swift).
    const memoryShare = Math.round(((r.percent ?? 0) / Math.max(1, maxPercent)) * 100)
    const why = isFilling ? detail(r.prompts, r.percent ?? 0, limits) : ''
    // When the line already starts with "Memory 89% full", it is not said again after the count.
    const memory = r.percent == null || why.startsWith('Memory') ? '' : ` · ${memoryShare}% full`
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
        ? `${why} · `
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
    const fullest = { dots: DOTS, words: withPlan(`${left}${head}`, plans.full) }
    const barest = { dots: 1, words: head }
    const choices = [
      fullest,
      { dots: DOTS, words: withPlan(`${left}${head}`, plans.short) },
      { dots: DOTS, words: withPlan(head, plans.short) },
      { dots: DOTS, words: withPlan(bare, plans.short) },
      { dots: DOTS, words: withPlan(bare, plans.bare) },
      { dots: 1, words: withPlan(head, plans.short) },
      { dots: 1, words: withPlan(bare, plans.short) },
      { dots: 1, words: withPlan(bare, plans.bare) },
      barest,
    ]
    // Cells taken by the headline, the button and the gaps around them.
    // The button is always there, as in the Mac app. Its words change at the limit.
    const press = isDue ? 'Hand off now' : 'Hand off'
    const taken = (title ? title.length + 3 : 0) + press.length + 5
    const room = Number(e.props.bodyColumns)
    const row = !(room > 0)
      ? fullest
      : (choices.find(c => c.dots + 1 + taken + c.words.length <= room) ?? barest)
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
          // Same weight and grey as the words beside it. At the limit and during a long pause it
          // turns bold in the normal text color, readable on light and dark windows (Mark, 15 Dec
          // 2026). Orange was too faint on a light window. The dots already carry the color.
          <Text dimColor={!isDue && !paused} weight={isDue || paused ? 'semibold' : undefined}>
            {title}
          </Text>
        )}
        <Text dimColor>{title ? `· ${row.words}` : row.words}</Text>
        <Button key="handoff" label={press} onPress={handOff} />
      </Box>
    )
  })
}
