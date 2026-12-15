import { expect, mock, test } from 'claude-code/testing'
import { autoLimits } from './limits'
import { addReply, addSummary, addTyped, emptyCopy, renderCopy } from './chatcopy'
import { squeezeChoices, squeezeSize } from './themes'

// The band as Claude's desktop app draws it. A width of 0 means "not known", so the fullest
// row shows. Tests that need a set width use sized().
const BAND = {
  plugin: 'resession',
  surface: 'desktop',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 1,
    bodyColumns: 0,
    scroll: { offset: 0, bodyRows: 0 },
    view: {},
  },
} as const

const sized = (bodyColumns: number) => ({ ...BAND, props: { ...BAND.props, bodyColumns } })

// The fresh-session link a Hand off opened, or '' when nothing was opened.
const opened = (ran: string[][], i = 0): string => ran[i]?.[1] ?? ''

// Claude's engine has the newer Uint8Array.toBase64. The checker's built-in list is older.
declare global {
  interface Uint8Array<TArrayBuffer extends ArrayBufferLike = ArrayBufferLike> {
    toBase64(): string
  }
}

// The button is always there. Its words change at the limit.
async function buttonWords(ui: any): Promise<string | undefined> {
  const button: any = await ui.find({ type: 'Button' })
  return button?.props?.label ?? button?.label ?? button?.text
}

// The older tests were written for fixed limits of 40 prompts and 60% memory.
const OWN = { options: { limits: 'my-own' } } as const

const PLAN_LIMITS = [
  { kind: 'five_hour', percentUsed: 23.5 },
  { kind: 'seven_day', percentUsed: 8 },
]

function stub(on: any, turns: number, percent: number, usd: number, rateLimits = PLAN_LIMITS) {
  on('session.turns', () => ({ value: turns }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200000, percent }, rateLimits, cost: { usd } },
  }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
}

test('at 3 prompts the band shows the count and a plain Hand off button', OWN, async ($, on) => {
  stub(on, 3, 12, 0.5)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain('3 of 40 prompts')
  expect(line).toContain('20% full')
  expect(line).toContain('plan: 23.5% of 5 hours, 8% of week')
  // A plan user never sees a dollar figure.
  expect(line).not.toContain('$')
  expect(await buttonWords(ui)).toBe('Hand off')
  await ui.unmount()
})

test('at 40 prompts the handoff button appears and asks for a handoff', OWN, async ($, on) => {
  stub(on, 40, 55, 3.2)
  const sent: string[] = []
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /hand off/ }))?.text).toBe('Time to hand off')
  await ui.press({ key: 'handoff' })
  expect(sent.length).toBe(1)
  expect(sent[0]).toContain('handoff')
  // Claude asks before saving unsaved work, and never saves on its own.
  expect(sent[0]).toContain('ask me first whether to save it')
  expect(sent[0]).toContain('Do not save anything without my yes')
  await ui.unmount()
})

test('on desktop, Hand off opens a new session and asks Claude for nothing', OWN, async ($, on) => {
  stub(on, 40, 55, 3.2)
  const ran: string[][] = []
  const sent: string[] = []
  on('process.run', (_: any, e: any) => {
    ran.push(e.argv)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await $.session.start({ cwd: '/Users/me/My Project', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'handoff' })
  expect(ran.length).toBe(1)
  expect(ran[0]?.[0]).toBe('open')
  expect(opened(ran).startsWith('claude://code/new?q=')).toBe(true)
  expect(decodeURIComponent(opened(ran))).toContain('Pick up where I left off.')
  expect(opened(ran)).toContain('&folder=%2FUsers%2Fme%2FMy%20Project')
  expect(sent.length).toBe(0)
  await ui.unmount()
})

test('on desktop, if the new session cannot be opened, Hand off asks for a note', OWN, async ($, on) => {
  stub(on, 40, 55, 3.2)
  const sent: string[] = []
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: 'no handler', isStdoutTruncated: false, isStderrTruncated: false } }))
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'handoff' })
  expect(sent.length).toBe(1)
  expect(sent[0]).toContain('handoff')
  await ui.unmount()
})

const RAN_OK = { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }

// Desktop with a saved chat: Claude writes the note first, then the new session opens.
// A long chat Claude has squeezed gets the full note. A short one gets a short note.
async function handOffWithNote($: any, on: any, isSaved: boolean | (() => boolean), isSqueezed = true) {
  stubAuto(on, 99, 90)
  stubFile(on, sessionFile(isSqueezed), isSaved)
  on('env.get', () => ({ value: '/Users/me' }))
  mock.clock(on, { now: NOW })
  on('turn.complete', (_: any, e: any) => ({ text: e.answer ?? '' }))
  const ran: string[][] = []
  const sent: string[] = []
  const notices: string[] = []
  const written: Record<string, string> = {}
  on('fs.write', (_: any, e: any) => {
    written[e.path] = e.text
    return { value: undefined }
  })
  // The mod asks git for the last save and the unsaved files. Opening the new session is the rest.
  const git: string[][] = []
  on('process.run', (_: any, e: any) => {
    if (e.argv[0] !== 'git') {
      ran.push(e.argv)
      return RAN_OK
    }
    git.push(e.argv)
    const stdout = e.argv.includes('log') ? 'Faster hand off\n' : ' M Sources/a.swift\n?? notes.md\n'
    return { value: { ...RAN_OK.value, stdout } }
  })
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)
    return { text: e.text }
  })
  on('ui.toast', (_: any, e: any) => {
    notices.push(e.text)
    return { value: undefined }
  })
  await $.session.start({ cwd: '/Users/me/Started Here', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'handoff' })
  return { ui, ran, sent, notices, written, git }
}

test('on desktop, Hand off has Claude write a note first and opens the new session after', async ($, on) => {
  const { ui, ran, sent } = await handOffWithNote($, on, true)
  const note = '/Users/me/.claude/projects/resession-handoffs/abc-123.md'
  // Nothing opens yet. Claude is asked to write the note.
  expect(ran.length).toBe(0)
  expect(sent.length).toBe(1)
  expect(sent[0]).toContain(note)
  expect(sent[0]).toContain('Every message I typed, in order')
  // When that turn ends, the new session opens and points at the note.
  await $.turn.complete({ answer: 'saved', reason: 'answer' } as any)
  expect(ran.length).toBe(1)
  const asked = decodeURIComponent(opened(ran))
  expect(asked).toContain(`1. Read the note at ${note} first. It says where my last session stopped.`)
  expect(asked).toContain('2. Tell me where my last session stopped')
  expect(asked).toContain('Do not read it from the top.')
  // Only once. The next turn does not open another.
  await $.turn.complete({ answer: 'ok', reason: 'answer' } as any)
  expect(ran.length).toBe(1)
  await ui.unmount()
})

test('on desktop, Hand off saves a trimmed copy of the chat and has Claude read it first', async ($, on) => {
  const { ui, sent, written } = await handOffWithNote($, on, true)
  const copy = '/Users/me/.claude/projects/resession-handoffs/abc-123-copy.md'
  expect(written[copy]).toContain('# Trimmed copy of the last session')
  expect(written[copy]).toContain('## Typed (10)\nprompt 9')
  // Tool output is left out.
  expect(written[copy]).not.toContain('tool_result')
  expect(sent[0]).toContain(`First read all of the trimmed copy of this chat at ${copy}`)
  await ui.unmount()
})

test('a short chat Claude has not squeezed gets a short note, with no chat copy to read', async ($, on) => {
  const { ui, sent, written } = await handOffWithNote($, on, true, false)
  const note = '/Users/me/.claude/projects/resession-handoffs/abc-123.md'
  expect(sent[0]).toContain(note)
  expect(sent[0]).toContain('under 400 words')
  expect(sent[0]).toContain('1. What I asked for and why. 2. Where things stand. 3. What we were doing right at the end. 4. Tasks still open. 5. The next step.')
  // Round 5 of the chain test (15 Dec 2026) lost four facts the full notes had carried.
  expect(sent[0]).toContain('Copy across every such fact from the note this session began from')
  expect(sent[0]).toContain('ask me first whether to save it')
  expect(sent[0]).not.toContain('Every message I typed')
  expect(sent[0]).not.toContain('trimmed copy')
  expect(Object.keys(written).some(p => p.endsWith('-copy.md'))).toBe(false)
  await ui.unmount()
})

test('the mod saves the folder, last save and unsaved files itself, and the new session reads them', async ($, on) => {
  const { ui, ran, written, git } = await handOffWithNote($, on, true, false)
  const note = '/Users/me/.claude/projects/resession-handoffs/abc-123.md'
  const facts = '/Users/me/.claude/projects/resession-handoffs/abc-123-facts.md'
  // Gathered once the note is saved, after any save Claude was asked to make.
  expect(git.length).toBe(0)
  await $.turn.complete({ answer: 'saved', reason: 'answer' } as any)
  expect(git.every(argv => argv.includes('/Users/me/Moved Here'))).toBe(true)
  expect(written[facts]).toContain('Folder: /Users/me/Moved Here')
  expect(written[facts]).toContain('Last save: Faster hand off')
  expect(written[facts]).toContain('Not saved yet:\n- Sources/a.swift (changed)\n- notes.md (new)')
  const asked = decodeURIComponent(opened(ran))
  expect(asked).toContain(`1. Read the note at ${note} first. It says where my last session stopped. The folder, last save and unsaved files are at ${facts}.`)
  await ui.unmount()
})

test('Hand off clears out our notes older than 30 days and leaves the rest', async ($, on) => {
  const day = 24 * 60 * 60_000
  const old = '11111111-2222-3333-4444-555555555555'
  const fresh = '66666666-7777-8888-9999-000000000000'
  const files = [
    { name: `${old}.md`, days: 31 },
    { name: `${old}-copy.md`, days: 45 },
    { name: `${old}-facts.md`, days: 40 },
    { name: `${fresh}.md`, days: 29 },
    { name: 'keep-me.md', days: 400 },
  ]
  const listed: string[] = []
  const removed: string[] = []
  on('fs.list', (_: any, e: any) => {
    listed.push(e.path)
    return { value: files.map(f => ({ name: f.name, kind: 'file', size: 4, mtimeMs: NOW - f.days * day, isLink: false })) }
  })
  on('fs.remove', (_: any, e: any) => {
    removed.push(e.path)
    return { value: undefined }
  })
  const { ui } = await handOffWithNote($, on, true)
  const dir = '/Users/me/.claude/projects/resession-handoffs'
  expect(listed).toEqual([dir])
  expect(removed.sort()).toEqual([`${dir}/${old}-copy.md`, `${dir}/${old}-facts.md`, `${dir}/${old}.md`])
  await ui.unmount()
})

test('the trimmed copy keeps summaries whole and once, and cuts older answers to fit', () => {
  const copy = emptyCopy()
  addTyped(copy, { message: { content: 'start' } })
  addReply(copy, { message: { content: [{ type: 'text', text: 'ok' }, { type: 'tool_use', name: 'Edit', input: { file_path: '/w/a.ts' } }] } })
  const long = 'chmod 644 fixed it. '.repeat(50)
  addSummary(copy, { message: { content: long } })
  addSummary(copy, { message: { content: long } })
  for (let i = 1; i <= 60; i++) {
    addTyped(copy, { message: { content: `question ${i}` } })
    addReply(copy, { message: { content: [{ type: 'text', text: `checking ${i}` }] } })
    addReply(copy, { message: { content: [{ type: 'text', text: `Answer ${i}. ` + 'x'.repeat(2000) }] } })
  }
  const text = renderCopy(copy, 60_000)
  expect(text.length).toBeLessThanOrEqual(60_000)
  expect(text.split("own summary of the chat").length - 1).toBe(1)
  expect(text).toContain(long.trim())
  expect(text).toContain('## Typed (61)\nquestion 60')
  expect(text).not.toContain('checking 1\n')
  expect(text).toContain('[cut]')
  expect(text).toContain('checking 60')
  expect(text).toContain('- /w/a.ts')
  // Nothing typed, no copy.
  expect(renderCopy(emptyCopy())).toBe('')
})

// The Mac app's Hand off leaves a small file. A mod running in that session then does its own Hand off.
async function appAsksForHandOff(on: any, signal: () => string) {
  stubAuto(on, 99, 90)
  const bytes = new TextEncoder().encode(sessionFile())
  const isSignal = (e: any) => String(e.path).endsWith('.resession-handoff.json')
  on('session.info', () => ({ value: { transcriptPath: '/saved/abc-123.jsonl' } as any }))
  on('fs.exists', (_: any, e: any) => ({ value: isSignal(e) ? signal() !== '' : true }))
  on('fs.stat', () => ({ value: { size: bytes.length } as any }))
  on('fs.read', (_: any, e: any) =>
    isSignal(e)
      ? { value: signal() as any }
      : { value: { base64: bytes.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? bytes.length)).toBase64() } as any },
  )
  on('env.get', () => ({ value: '/Users/me' }))
  const clock = mock.clock(on, { now: NOW })
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)
    return { text: e.text }
  })
  on('ui.toast', () => ({ value: undefined }))
  return { clock, sent }
}

test('a Hand off asked for by the Mac app has Claude write the note, once', async ($, on) => {
  let signal = ''
  const { clock, sent } = await appAsksForHandOff(on, () => signal)
  await $.session.start({ cwd: '/Users/me/Started Here', surface: 'desktop', isInteractive: true })
  await clock.advance(4000)
  expect(sent.length).toBe(0)
  signal = JSON.stringify({ session: 'abc-123', at: NOW })
  await clock.advance(4000)
  expect(sent.length).toBe(1)
  expect(sent[0]).toContain('/Users/me/.claude/projects/resession-handoffs/abc-123.md')
  expect(sent[0]).toContain('ask me first whether to save it')
  // The same request is not acted on twice.
  await clock.advance(10000)
  expect(sent.length).toBe(1)
})

test('a Hand off file for another session, or an old one, is ignored', async ($, on) => {
  let signal = JSON.stringify({ session: 'some-other-chat', at: NOW })
  const { clock, sent } = await appAsksForHandOff(on, () => signal)
  await $.session.start({ cwd: '/Users/me/Started Here', surface: 'desktop', isInteractive: true })
  await clock.advance(4000)
  signal = JSON.stringify({ session: 'abc-123', at: NOW - 5 * 60_000 })
  await clock.advance(4000)
  expect(sent.length).toBe(0)
})

test('on desktop, if Claude asks something first, the new session waits for the note', async ($, on) => {
  let isSaved = false
  const { ui, ran, notices } = await handOffWithNote($, on, () => isSaved)
  // Claude asks whether to save and stops. That is not the end, so nothing opens.
  await $.turn.complete({ answer: 'Want me to save first?', reason: 'answer' } as any)
  expect(ran.length).toBe(0)
  expect(notices.some(n => n.includes('opens once the note is saved'))).toBe(true)
  // The person answers, Claude writes the note, and then the new session opens with it.
  isSaved = true
  await $.turn.complete({ answer: 'saved', reason: 'answer' } as any)
  expect(ran.length).toBe(1)
  expect(decodeURIComponent(opened(ran))).toContain('Read the note at')
  await ui.unmount()
})

test('on desktop, if the note was not saved, the new session opens without it and says so', async ($, on) => {
  const { ui, ran, notices } = await handOffWithNote($, on, false)
  // It waits a few turns in case Claude asked something first, then gives up.
  await $.turn.complete({ answer: 'sorry', reason: 'answer' } as any)
  await $.turn.complete({ answer: 'sorry', reason: 'answer' } as any)
  expect(ran.length).toBe(0)
  await $.turn.complete({ answer: 'sorry', reason: 'answer' } as any)
  expect(ran.length).toBe(1)
  const asked = decodeURIComponent(opened(ran))
  expect(asked).not.toContain('Read the note at')
  expect(asked).toContain('1. Tell me where my last session stopped')
  expect(notices.some(n => n.includes('note was not saved'))).toBe(true)
  await ui.unmount()
})

test('in the terminal, Hand off asks for a note and opens nothing', OWN, async ($, on) => {
  stub(on, 40, 55, 3.2)
  const ran: string[][] = []
  const sent: string[] = []
  on('process.run', (_: any, e: any) => {
    ran.push(e.argv)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'handoff' })
  expect(ran.length).toBe(0)
  expect(sent.length).toBe(1)
  await ui.unmount()
})

test('a brand new session with nothing typed shows 0 and a plain Hand off button', { options: { limits: 'my-own', maxPrompts: 1, maxContextPercent: 60 } }, async ($, on) => {
  stub(on, 1, 0, 0)
  on('session.info', () => ({ value: { transcriptPath: '/nowhere/new-session.jsonl' } as any }))
  on('fs.exists', () => ({ value: false }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain('0 of 1 prompts')
  expect(await buttonWords(ui)).toBe('Hand off')
  await ui.unmount()
})

test('a full context shows the button even at 5 prompts', OWN, async ($, on) => {
  stub(on, 5, 70, 1)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect(await buttonWords(ui)).toBe('Hand off now')
  await ui.unmount()
})

// Claude's plain figure is measured against the model's full memory. Claude starts a
// fresh summary earlier than that, at the size /context shows. 165,000 of 400,000 is
// 41%, the number the person sees in Claude, not 16%.
test('memory is measured against the size Claude shows in /context', OWN, async ($, on) => {
  on('session.turns', () => ({ value: 8 }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {
        window: 1000000,
        tokens: 165000,
        percent: 16,
        breakdown: {
          totalTokens: 165213,
          maxTokens: 400000,
          rawMaxTokens: 400000,
          percentage: 41,
          categories: [],
          autocompactSource: 'auto',
          gridRows: [],
          model: 'claude-opus-5-5',
          memoryFiles: [],
          mcpTools: [],
          agents: [],
          isAutoCompactEnabled: true,
          apiUsage: null,
        },
      },
      rateLimits: PLAN_LIMITS,
      cost: { usd: 1 },
    },
  }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain('68% full')
  await ui.unmount()
})

test('a changed prompt limit is respected', { options: { limits: 'my-own', maxPrompts: 10, maxContextPercent: 60 } }, async ($, on) => {
  stub(on, 10, 5, 1)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /hand off/ }))?.text).toBe('Time to hand off')
  expect(await buttonWords(ui)).toBe('Hand off now')
  await ui.unmount()
})

test('with no plan limits reported, the row ends after the session numbers, with no dollar cost', OWN, async ($, on) => {
  stub(on, 3, 12, 0.5, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain('3 of 40 prompts')
  expect(line).toContain('20% full')
  expect(line).not.toContain('$')
  expect(line).not.toContain('│')
  expect(line).not.toContain('plan')
  await ui.unmount()
})

// Too narrow for ten dots, so one dot shows.
const TIGHT = sized(20)

for (const [turns, color] of [
  [1, '#4b9f4a'],
  [10, '#a5ca18'],
  [20, '#f2cd37'],
  [30, '#fe8a18'],
  [40, '#c91a09'],
] as const) {
  test(`a single dot is ${color} at prompt ${turns} of 40`, OWN, async ($, on) => {
    stub(on, turns, 0, 0)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    const ui = await $.ui.mount(TIGHT)
    const dot: any = await ui.find({ type: 'Text', text: /●/ })
    expect(dot?.props?.color ?? dot?.color).toBe(color)
    await ui.unmount()
  })
}

// Reset countdowns. The clock starts at a fixed moment so the wording is exact.
const NOW = Date.UTC(2026, 11, 8, 15, 0, 0)
const MIN = 60_000
const HOUR = 60 * MIN
const iso = (ms: number) => new Date(ms).toISOString()
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const dayName = (ms: number) => DAY_NAMES[new Date(ms).getDay()]

function limitsWithResets(fiveHourLeft: number, weekLeft: number) {
  return [
    { kind: 'five_hour', percentUsed: 40, resetsAt: iso(NOW + fiveHourLeft) },
    { kind: 'seven_day', percentUsed: 18, resetsAt: iso(NOW + weekLeft) },
  ]
}

const WIDE = sized(140)
const NARROW = sized(90)

test('with room, each plan limit says when it resets', OWN, async ($, on) => {
  mock.clock(on, { now: NOW })
  const weekLeft = 51 * HOUR
  stub(on, 12, 21, 0, limitsWithResets(2 * HOUR + 10 * MIN, weekLeft))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(WIDE)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain(
    `plan: 40% of 5 hours (resets in 2h 10m), 18% of week (resets ${dayName(NOW + weekLeft)})`,
  )
  await ui.unmount()
})

test('plan numbers stay when a later reply reports none, until their window resets', OWN, async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  let reported: any[] = limitsWithResets(2 * HOUR, 51 * HOUR)
  on('session.turns', () => ({ value: 12 }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200000, percent: 21 }, rateLimits: reported, cost: { usd: 0 } },
  }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  on('turn.complete', (_: any, e: any) => ({ text: e.answer ?? '' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount(WIDE)
  const plan = async () => (await ui.find({ type: 'Text', text: /prompts/ }))?.text ?? ''
  expect(await plan()).toContain('40% of 5 hours')

  // The next reply carries no plan numbers. The last ones still show.
  reported = []
  await $.turn.complete({ answer: 'ok', reason: 'answer' } as any)
  expect(await plan()).toContain('40% of 5 hours')
  expect(await plan()).toContain('18% of week')

  // Three hours on, the 5 hour window has reset, so only the week is still shown.
  await clock.set(NOW + 3 * HOUR)
  await $.turn.complete({ answer: 'ok', reason: 'answer' } as any)
  expect(await plan()).not.toContain('40%')
  expect(await plan()).toContain('18% of week')
  await ui.unmount()
})

test('a new session shows the last plan numbers before its first reply', OWN, async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on, { planLimits: { limits: limitsWithResets(2 * HOUR, 51 * HOUR), at: NOW - 10 * MIN } })
  stub(on, 0, 0, 0, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount(WIDE)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text ?? ''
  expect(line).toContain('40% of 5 hours')
  expect(line).toContain('18% of week')
  await ui.unmount()
})

test('saved plan numbers past their reset are not shown', OWN, async ($, on) => {
  mock.clock(on, { now: NOW })
  mock.store(on, { planLimits: { limits: limitsWithResets(-HOUR, -MIN), at: NOW - 6 * HOUR } })
  stub(on, 0, 0, 0, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount(WIDE)
  expect((await ui.find({ type: 'Text', text: /prompts/ }))?.text ?? '').not.toContain('plan')
  await ui.unmount()
})

test('when the full line would not fit, the short form shows', OWN, async ($, on) => {
  mock.clock(on, { now: NOW })
  const weekLeft = 51 * HOUR
  stub(on, 12, 21, 0, limitsWithResets(2 * HOUR + 10 * MIN, weekLeft))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(NARROW)
  const line = (await ui.find({ type: 'Text', text: /% full/ }))?.text
  expect(line).toContain('12 of 40 prompts · 35% full')
  expect((await dotColors(ui)).length).toBe(10)
  expect(line).toContain(`5h 40% ↻ 2h 10m · week 18% ↻ ${dayName(NOW + weekLeft)}`)
  expect(line).not.toContain('plan:')
  await ui.unmount()
})

test('at the Claude app\'s width the reset times go, and the memory share and ten dots stay', OWN, async ($, on) => {
  mock.clock(on, { now: NOW })
  stub(on, 12, 21, 0, limitsWithResets(2 * HOUR + 10 * MIN, 51 * HOUR))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(sized(77))
  expect((await ui.find({ type: 'Text', text: /% full/ }))?.text).toBe(
    '12 of 40 · 35% full │ 5h 40% · week 18%',
  )
  expect((await dotColors(ui)).length).toBe(10)
  await ui.unmount()
})

test('tighter still, the memory share and the ten dots both stay', OWN, async ($, on) => {
  mock.clock(on, { now: NOW })
  stub(on, 12, 21, 0, limitsWithResets(2 * HOUR + 10 * MIN, 51 * HOUR))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(sized(68))
  expect((await ui.find({ type: 'Text', text: /% full/ }))?.text).toBe(
    '12 of 40 · 35% full │ 5h 40% · week 18%',
  )
  expect((await dotColors(ui)).length).toBe(10)
  await ui.unmount()
})

test('under an hour shows minutes only, and a weekly reset within a day counts down', OWN, async ($, on) => {
  mock.clock(on, { now: NOW })
  stub(on, 12, 21, 0, limitsWithResets(35 * MIN, 5 * HOUR))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(WIDE)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain('40% of 5 hours (resets in 35m), 18% of week (resets in 5h)')
  await ui.unmount()
})

test('a reset time already past is left out', OWN, async ($, on) => {
  mock.clock(on, { now: NOW })
  stub(on, 12, 21, 0, limitsWithResets(-5 * MIN, 51 * HOUR))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(WIDE)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain('plan: 40% of 5 hours, 18% of week (resets')
  await ui.unmount()
})

test('the countdown moves on while nothing is typed', OWN, async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  stub(on, 12, 21, 0, limitsWithResets(2 * HOUR + 10 * MIN, 51 * HOUR))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(WIDE)
  await clock.advance(60 * MIN)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain('(resets in 1h 10m)')
  await ui.unmount()
})

// Automatic limits: the same sum as the Mac app (AutoLimits.swift).
// The memory size here is 400,000, the size the Mac app starts from.
function stubAuto(on: any, turns: number, percent: number) {
  on('session.turns', () => ({ value: turns }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 400000, percent }, rateLimits: PLAN_LIMITS, cost: { usd: 0 } },
  }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
}

test('automatic limits start at 15 prompts, as in the Mac app', async ($, on) => {
  stubAuto(on, 3, 12)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /prompts/ }))?.text).toContain('3 of 15 prompts')
  expect(await buttonWords(ui)).toBe('Hand off')
  await ui.unmount()
})

test('automatic limits show the button at 15 prompts', async ($, on) => {
  stubAuto(on, 15, 12)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect(await buttonWords(ui)).toBe('Hand off now')
  await ui.unmount()
})

test('automatic limits show the button at 45% memory', async ($, on) => {
  stubAuto(on, 4, 45)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect(await buttonWords(ui)).toBe('Hand off now')
  await ui.unmount()
})

// A saved session file: 10 typed prompts, 20 replies growing by 400 each from 50,000.
// The Mac app's sum gives sqrt(2 * 70000 / 40) = 59 replies, at 2 replies a prompt
// that is 30 prompts.
function sessionFile(isSqueezed = false): string {
  const rows: any[] = [{ type: 'custom-title', customTitle: 'Mod work (2)' }]
  if (isSqueezed) rows.push({ type: 'user', isCompactSummary: true, message: { content: 'This session is being continued from an earlier one' } })
  for (let i = 0; i < 10; i++) {
    rows.push({ type: 'user', cwd: '/Users/me/Moved Here', message: { content: `prompt ${i}` } })
    rows.push({ type: 'user', message: { content: [{ type: 'tool_result', content: 'x' }] } })
    for (let k = 0; k < 2; k++) {
      const n = i * 2 + k
      const reply = {
        type: 'assistant',
        message: { id: `msg_${n}`, usage: { input_tokens: 10, cache_read_input_tokens: 49990 + n * 400 } },
      }
      // Claude saves one reply as more than one row.
      rows.push(reply, reply)
    }
  }
  return rows.map(r => JSON.stringify(r)).join('\n') + '\n'
}

function stubFile(on: any, text: string, exists: boolean | (() => boolean) = true) {
  const bytes = new TextEncoder().encode(text)
  on('session.info', () => ({ value: { transcriptPath: '/saved/abc-123.jsonl' } as any }))
  on('fs.exists', () => ({ value: typeof exists === 'function' ? exists() : exists }))
  on('fs.stat', () => ({ value: { size: bytes.length } as any }))
  on('fs.read', (_: any, e: any) => ({
    value: { base64: bytes.slice(e.offset ?? 0, (e.offset ?? 0) + (e.length ?? bytes.length)).toBase64() } as any,
  }))
}

test('automatic limits follow how the session grows', async ($, on) => {
  stubAuto(on, 99, 12)
  stubFile(on, sessionFile())
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /prompts/ }))?.text).toContain('10 of 30 prompts')
  await ui.unmount()
})

test('Hand off sends the same message as the Mac app', async ($, on) => {
  stubAuto(on, 99, 90)
  stubFile(on, sessionFile())
  const ran: string[][] = []
  on('process.run', (_: any, e: any) => {
    ran.push(e.argv)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/Users/me/Started Here', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'handoff' })
  const [link = '', inFolder = ''] = opened(ran).split('&folder=')
  expect(decodeURIComponent(link.replace('claude://code/new?q=', ''))).toBe(
    'Pick up where I left off.\n\n' +
      '1. Tell me where my last session stopped, in a few plain lines.\n' +
      '2. Ask me what to work on next.\n' +
      '3. Ask me whether to archive the previous session, with archiving as the first and suggested answer. Archive it only if I say yes, then tell me in one line that you did.\n' +
      '4. Rename this session to "Mod work (3)".\n\n' +
      'Keep it short and in everyday words.\n\n' +
      'For Claude: the last session is saved at /saved/abc-123.jsonl (session id abc-123).',
  )
  // The folder the session works in now, not the one it started in.
  expect(decodeURIComponent(inFolder)).toBe('/Users/me/Moved Here')
  await ui.unmount()
})

test('the limit notice shows once, even when the count jumps past the limit', async ($, on) => {
  let turns = 12
  on('session.turns', () => ({ value: turns }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 400000, percent: 10 }, rateLimits: PLAN_LIMITS, cost: { usd: 0 } },
  }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  mock.clock(on, { now: NOW })
  on('turn.complete', (_: any, e: any) => ({ text: e.answer ?? '' }))
  const notices: string[] = []
  on('ui.toast', (_: any, e: any) => {
    notices.push(e.text)
    return { value: undefined }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.turn.complete({ answer: 'ok', reason: 'answer' } as any)
  expect(notices.length).toBe(0)
  turns = 17
  await $.turn.complete({ answer: 'ok', reason: 'answer' } as any)
  await $.turn.complete({ answer: 'ok', reason: 'answer' } as any)
  expect(notices).toEqual(['Handoff limit reached. Time to hand off.'])
})

// The same three stages and words as the Mac app's window (Glance.swift).
const ROOMY = sized(200)

test('with plenty of room there is no headline', async ($, on) => {
  stubAuto(on, 11, 12)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect(await ui.find({ type: 'Text', text: /Filling up|hand off/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /prompts/ }))?.text).toContain('11 of 15 prompts')
  await ui.unmount()
})

test('from three quarters of the way it says Filling up and how many prompts are left', async ($, on) => {
  stubAuto(on, 12, 12)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect((await ui.find({ type: 'Text', text: /Filling/ }))?.text).toBe('Filling up')
  const line = (await ui.find({ type: 'Text', text: /% full/ }))?.text
  expect(line).toContain('3 prompts left · 12 of 15 · 27% full │ plan: 23.5% of 5 hours')
  expect(line).toContain('plan: 23.5% of 5 hours')
  expect(await buttonWords(ui)).toBe('Hand off')
  await ui.unmount()
})

test('when memory is the closer limit, Filling up speaks of memory', async ($, on) => {
  stubAuto(on, 4, 40)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect((await ui.find({ type: 'Text', text: /% full/ }))?.text).toContain('Memory 5% from its limit · 4 of 15 · 89% full')
  await ui.unmount()
})

test('at the limit it says Time to hand off and the numbers stay', async ($, on) => {
  stubAuto(on, 15, 38)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect((await ui.find({ type: 'Text', text: /hand off/ }))?.text).toBe('Time to hand off')
  expect((await ui.find({ type: 'Text', text: /% full/ }))?.text).toContain('15 of 15 · 84% full │ plan:')
  expect(await buttonWords(ui)).toBe('Hand off now')
  await ui.unmount()
})

test('in a narrow window the extra words go and the numbers stay', async ($, on) => {
  stubAuto(on, 12, 12)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(sized(60))
  const line = (await ui.find({ type: 'Text', text: /% full/ }))?.text
  expect(line).toContain('12 of 15 · 27% full')
  expect(line).not.toContain('left')
  expect(line).not.toContain('plan:')
  await ui.unmount()
})

// Ten dots, filled the way the Mac app's menu bar fills them (MeterDots.swift).
async function dotColors(ui: any): Promise<(string | undefined)[]> {
  const dots: any[] = await ui.findAll({ type: 'Text', text: /^●$/ })
  return dots.map(d => d?.props?.color ?? d?.color)
}

test('with room there are ten dots, and 3 of 15 prompts lights two', async ($, on) => {
  stubAuto(on, 3, 5)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  const colors = await dotColors(ui)
  expect(colors.length).toBe(10)
  expect(colors.filter(c => c !== '#cccccc').length).toBe(2)
  // The eight not yet reached are pale, not dark.
  expect(colors.filter(c => c === '#cccccc').length).toBe(8)
  expect(colors[0]).toBe('#4b9f4a')
  await ui.unmount()
})

test('nothing typed yet lights no dots', async ($, on) => {
  stubAuto(on, 0, 0)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  const colors = await dotColors(ui)
  expect(colors.length).toBe(10)
  expect(colors.filter(c => c !== '#cccccc').length).toBe(0)
  await ui.unmount()
})

test('at the limit all ten dots are lit, green to red', async ($, on) => {
  stubAuto(on, 15, 10)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  const colors = await dotColors(ui)
  expect(colors.filter(c => c !== '#cccccc').length).toBe(10)
  expect(colors[0]).toBe('#4b9f4a')
  expect(colors[9]).toBe('#c91a09')
  await ui.unmount()
})

test('the dots use the chosen colors', { options: { theme: 'ocean' } }, async ($, on) => {
  stubAuto(on, 15, 10)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  const colors = await dotColors(ui)
  expect(colors[0]).toBe('#2ec4b6')
  expect(colors[9]).toBe('#8b2fb8')
  await ui.unmount()
})

test('an upright line parts the session numbers from the plan numbers', async ($, on) => {
  stubAuto(on, 3, 12)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect((await ui.find({ type: 'Text', text: /prompts/ }))?.text).toBe(
    '3 of 15 prompts · 27% full │ plan: 23.5% of 5 hours, 8% of week',
  )
  await ui.unmount()
})

test('a narrow window drops to one dot before it drops any numbers', async ($, on) => {
  stubAuto(on, 3, 12)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(sized(61))
  expect((await dotColors(ui)).length).toBe(1)
  expect((await ui.find({ type: 'Text', text: /% full/ }))?.text).toBe(
    '3 of 15 · 27% full │ 5h 23.5% · week 8%',
  )
  await ui.unmount()
})

test('the word "prompts" goes before the ten dots do', async ($, on) => {
  stubAuto(on, 3, 12)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(sized(67))
  expect((await dotColors(ui)).length).toBe(10)
  expect((await ui.find({ type: 'Text', text: /% full/ }))?.text).toBe(
    '3 of 15 · 27% full │ 5h 23.5% · week 8%',
  )
  await ui.unmount()
})

test('with one dot, the word "prompts" goes before the plan numbers do', async ($, on) => {
  stubAuto(on, 3, 12)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(sized(58))
  expect((await dotColors(ui)).length).toBe(1)
  expect((await ui.find({ type: 'Text', text: /% full/ }))?.text).toBe(
    '3 of 15 · 27% full │ 5h 23.5% · week 8%',
  )
  await ui.unmount()
})

test('Hand off works before the limit too', async ($, on) => {
  stubAuto(on, 3, 12)
  const ran: string[][] = []
  on('process.run', (_: any, e: any) => {
    ran.push(e.argv)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect(await buttonWords(ui)).toBe('Hand off')
  await ui.press({ key: 'handoff' })
  expect(ran.length).toBe(1)
  expect(opened(ran).startsWith('claude://code/new?q=')).toBe(true)
  await ui.unmount()
})

for (const [choice, size] of [
  ['small', 'caption'],
  ['medium', 'footnote'],
  ['large', 'body'],
] as const) {
  test(`${choice} dots are drawn at the ${size} size`, { options: { dotSize: choice } }, async ($, on) => {
    stubAuto(on, 3, 12)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    const ui = await $.ui.mount(ROOMY)
    const dots: any[] = await ui.findAll({ type: 'Text', text: /^●$/ })
    expect(dots.length).toBe(10)
    expect(dots.every(d => (d?.props?.size ?? d?.size) === size)).toBe(true)
    await ui.unmount()
  })
}

// The Mac app is in charge of the colors. It leaves its choice in a small file.
function stubAppColors(on: any, text: string) {
  on('env.get', () => ({ value: '/Users/someone' }))
  on('fs.read', (_: any, e: any) => {
    if (e.path !== '/Users/someone/.claude/projects/.resession-colors.json') throw new Error('no such file')
    return { value: text as any }
  })
}

const OCEAN_DARK = '{"theme":"ocean","colors":["4FDDD0","5DB3EA","6E92E8","8B7DE0","B866E0"]}'

test('the Mac app\'s color choice wins over the mod\'s own', { options: { theme: 'original', limits: 'my-own' } }, async ($, on) => {
  stub(on, 40, 10, 0)
  stubAppColors(on, OCEAN_DARK)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const colors = await dotColors(ui)
  expect(colors[0]).toBe('#4fddd0')
  expect(colors[9]).toBe('#b866e0')
  await ui.unmount()
})

test('a color file that makes no sense is ignored', { options: { theme: 'ocean', limits: 'my-own' } }, async ($, on) => {
  stub(on, 40, 10, 0)
  stubAppColors(on, '{"theme":"ocean","colors":["nope"]}')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const colors = await dotColors(ui)
  expect(colors[0]).toBe('#2ec4b6')
  expect(colors[9]).toBe('#8b2fb8')
  await ui.unmount()
})

test('with no Mac app the mod keeps its own colors', { options: { theme: 'ocean', limits: 'my-own' } }, async ($, on) => {
  stub(on, 40, 10, 0)
  on('env.get', () => ({ value: '/Users/someone' }))
  on('fs.read', () => {
    throw new Error('no such file')
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const colors = await dotColors(ui)
  expect(colors[0]).toBe('#2ec4b6')
  await ui.unmount()
})

test('the Mac app\'s dot size wins over the mod\'s own', { options: { dotSize: 'small', limits: 'my-own' } }, async ($, on) => {
  stub(on, 40, 10, 0)
  stubAppColors(on, '{"theme":"original","colors":["4B9F4A","A5CA18","F2CD37","FE8A18","C91A09"],"dotSize":"large"}')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const dots: any[] = await ui.findAll({ type: 'Text', text: /^●$/ })
  expect(dots.length).toBe(10)
  expect(dots.every(d => (d?.props?.size ?? d?.size) === 'body')).toBe(true)
  await ui.unmount()
})

test('an older note with no dot size leaves the mod\'s own size', { options: { dotSize: 'small', limits: 'my-own' } }, async ($, on) => {
  stub(on, 40, 10, 0)
  stubAppColors(on, OCEAN_DARK)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const dots: any[] = await ui.findAll({ type: 'Text', text: /^●$/ })
  expect(dots.every(d => (d?.props?.size ?? d?.size) === 'caption')).toBe(true)
  await ui.unmount()
})

test('a new choice in the Mac app shows within seconds, with nothing typed', { options: { limits: 'my-own' } }, async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  stub(on, 40, 10, 0)
  let note = '{"theme":"original","colors":["4B9F4A","A5CA18","F2CD37","FE8A18","C91A09"],"dotSize":"small"}'
  on('env.get', () => ({ value: '/Users/someone' }))
  on('fs.read', () => ({ value: note as any }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect((await dotColors(ui))[0]).toBe('#4b9f4a')
  note = OCEAN_DARK.replace('}', ',"dotSize":"large"}')
  await clock.advance(4000)
  expect((await dotColors(ui))[0]).toBe('#4fddd0')
  const dots: any[] = await ui.findAll({ type: 'Text', text: /^●$/ })
  expect(dots.every(d => (d?.props?.size ?? d?.size) === 'body')).toBe(true)
  await ui.unmount()
})

// Lines Claude or the app wrote into the chat are not prompts (SessionReader.machineStarts).
test('only what you typed counts as a prompt', OWN, async ($, on) => {
  stub(on, 99, 10, 0)
  const typed = (content: any, extra: object = {}) => ({ type: 'user', message: { content }, ...extra })
  const rows = [
    typed('a real prompt'),
    typed('This session is being continued from an earlier one', { isCompactSummary: true }),
    typed('[Request interrupted by user]'),
    typed('<local-command-stdout>Set model</local-command-stdout>'),
    typed('<bash-input>ls</bash-input>'),
    typed('<system-reminder>note</system-reminder>'),
    typed([{ type: 'text', text: '<ci-monitor-event>checks failed</ci-monitor-event>' }]),
    typed('<system-reminder>note</system-reminder>\nplease fix it'),
    typed("<pasted_content id='1'>Pick up where I left off</pasted_content>"),
    typed([{ type: 'text', text: 'another real prompt' }]),
  ]
  stubFile(on, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  // The summary row also means Claude squeezed the chat, so the count shows beside the headline.
  expect((await ui.find({ type: 'Text', text: /of 40/ }))?.text).toContain('4 of 40')
  await ui.unmount()
})

// Once Claude has squeezed a chat, details from the middle are gone (Glance.swift squeezedNote).
const squeezedRows = [
  { type: 'user', message: { content: 'go' } },
  { type: 'user', isCompactSummary: true, message: { content: 'This session is being continued from an earlier one' } },
  { type: 'user', message: { content: 'carry on' } },
]

test('after Claude squeezes the chat it is time to hand off, even with few prompts', OWN, async ($, on) => {
  stub(on, 99, 10, 0)
  stubFile(on, squeezedRows.map(r => JSON.stringify(r)).join('\n') + '\n')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect((await ui.find({ type: 'Text', text: /hand off/ }))?.text).toBe('Time to hand off')
  expect((await ui.find({ type: 'Text', text: /of 40/ }))?.text).toContain('Claude squeezed this chat · 2 of 40')
  expect(await buttonWords(ui)).toBe('Hand off now')
  await ui.unmount()
})

test('after Claude squeezes the chat the notice says why, once', OWN, async ($, on) => {
  stub(on, 99, 10, 0)
  stubFile(on, squeezedRows.map(r => JSON.stringify(r)).join('\n') + '\n')
  on('turn.complete', (_: any, e: any) => ({ text: e.answer ?? '' }))
  const notices: string[] = []
  on('ui.toast', (_: any, e: any) => {
    notices.push(e.text)
    return { value: undefined }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.turn.complete({ answer: 'ok', reason: 'answer' } as any)
  await $.turn.complete({ answer: 'ok', reason: 'answer' } as any)
  expect(notices).toEqual(['Claude squeezed this chat. Time to hand off.'])
})

test('a folder name with accents goes into Hand off unharmed', OWN, async ($, on) => {
  stub(on, 99, 10, 0)
  const rows = [
    { type: 'custom-title', customTitle: 'Café plan' },
    { type: 'user', cwd: '/Users/me/Café Müller/日本', message: { content: 'go' } },
  ]
  stubFile(on, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  const ran: string[][] = []
  on('process.run', (_: any, e: any) => {
    ran.push(e.argv)
    return { value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  await ui.press({ key: 'handoff' })
  const [link = '', inFolder = ''] = opened(ran).split('&folder=')
  expect(decodeURIComponent(inFolder)).toBe('/Users/me/Café Müller/日本')
  expect(decodeURIComponent(link)).toContain('Rename this session to "Café plan (1)"')
  await ui.unmount()
})

// After an hour with no reply Claude re-reads the whole session at full price (Glance.pauseNote).
const replyRow = (id: string, size: number, at: number) => ({
  type: 'assistant',
  timestamp: iso(at),
  message: { id, usage: { input_tokens: size, output_tokens: 1 } },
})

test('a long pause in a large session says a fresh start costs less', OWN, async ($, on) => {
  stub(on, 99, 10, 0)
  mock.clock(on, { now: NOW })
  const rows = [{ type: 'user', message: { content: 'go' } }, replyRow('a', 150_000, NOW - 2 * HOUR)]
  stubFile(on, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect(await ui.find({ type: 'Text', text: /Long pause/ })).toBeTruthy()
  expect((await ui.find({ type: 'Text', text: /of 40/ }))?.text).toContain('a fresh start costs less')
  await ui.unmount()
})

test('a short pause, or a small session, says nothing extra', OWN, async ($, on) => {
  stub(on, 99, 10, 0)
  mock.clock(on, { now: NOW })
  const rows = [
    { type: 'user', message: { content: 'go' } },
    replyRow('a', 150_000, NOW - 3 * HOUR),
    replyRow('b', 60_000, NOW - 2 * HOUR),
    { type: 'user', message: { content: 'again' } },
  ]
  stubFile(on, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect(await ui.find({ type: 'Text', text: /Long pause/ })).toBeFalsy()
  expect((await ui.find({ type: 'Text', text: /of 40/ }))?.text).not.toContain('fresh start')
  await ui.unmount()
})

test('from 45 minutes a plan user is told to hand off while it is cheap', OWN, async ($, on) => {
  stub(on, 99, 10, 0)
  mock.clock(on, { now: NOW })
  const rows = [{ type: 'user', message: { content: 'go' } }, replyRow('a', 150_000, NOW - 50 * MIN)]
  stubFile(on, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect((await ui.find({ type: 'Text', text: /of 40/ }))?.text).toContain('hand off within 10 min while it is cheap')
  await ui.unmount()
})

test('pay-per-use gets no early warning, since its cheap time is five minutes', OWN, async ($, on) => {
  on('session.turns', () => ({ value: 99 }))
  on('session.usage', () => ({
    value: { startedAt: 0, context: { window: 200000, percent: 10 }, rateLimits: [], cost: { usd: 1.5 } },
  }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  mock.clock(on, { now: NOW })
  const rows = [{ type: 'user', message: { content: 'go' } }, replyRow('a', 150_000, NOW - 50 * MIN)]
  stubFile(on, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(ROOMY)
  expect(await ui.find({ type: 'Text', text: /Long pause/ })).toBeFalsy()
  await ui.unmount()
})

test('the hand off comes at the same amount of chat whatever the squeeze point', () => {
  const fresh = { prompts: 1, replies: 1, first: 80_000, last: 80_000 }
  for (const window of [300_000, 400_000, 500_000, 1_000_000]) {
    const tokens = (autoLimits(fresh, window).percent * window) / 100
    expect(Math.abs(tokens - 180_000)).toBeLessThanOrEqual(6_000)
  }
  // Never earlier than 100K, and never past 80% of where Claude squeezes.
  expect(autoLimits(fresh, 1_000_000, { start: 20_000, growth: 300, perPrompt: 1.5 }).percent).toBe(10)
  expect(autoLimits(fresh, 300_000, { start: 200_000, growth: 5_000, perPrompt: 15 }).percent).toBe(80)
})

test('growth leaves out the drop when Claude tidies a session', () => {
  const steady = autoLimits({ prompts: 10, replies: 101, first: 80_000, last: 480_000 }, 400_000)
  const tidied = autoLimits({ prompts: 10, replies: 101, first: 80_000, last: 90_000, grown: 400_000 }, 400_000)
  expect(tidied).toEqual(steady)
})

test("Automatic starts from the person's own typical session when the Mac app knows it", () => {
  const fresh = { prompts: 0, replies: 0, first: 0, last: 0 }
  const builtIn = autoLimits(fresh, 400_000)
  expect(autoLimits(fresh, 400_000, null)).toEqual(builtIn)
  expect(autoLimits(fresh, 400_000, { start: 50_000, growth: 2_000, perPrompt: 5 })).toEqual({ prompts: 15, percent: 50 })
  expect(builtIn).toEqual({ prompts: 15, percent: 45 })
})

test('the squeeze choice is read from Claude settings in every form it is written', () => {
  expect(squeezeSize('auto')).toBe(0)
  expect(squeezeSize(300000)).toBe(300000)
  expect(squeezeSize('500k')).toBe(500000)
  expect(squeezeSize('1M')).toBe(1000000)
  expect(squeezeSize('nonsense')).toBe(0)
  expect(squeezeChoices('{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":"300k"},"claude-sonnet-5-5":{"autoCompactWindow":"auto"},"other":{"x":1}}}'))
    .toEqual({ 'claude-opus-5-5': 300000, 'claude-sonnet-5-5': 0 })
  expect(squeezeChoices('{"theme":"dark"}')).toEqual({})
  expect(squeezeChoices('{"modelSettings":')).toBe(null)
})

test('the mod copies the squeeze choice for the Mac app, and only when it changes', async ($, on) => {
  const clock = mock.clock(on, { now: NOW })
  stub(on, 3, 10, 0)
  on('env.get', () => ({ value: '/Users/me' }))
  let settings = '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":"auto"}}}'
  on('fs.exists', () => ({ value: true }))
  on('fs.read', (_: any, e: any) => ({ value: (e.path.endsWith('/.claude/settings.json') ? settings : '') as any }))
  const writes: { path: string; text: string }[] = []
  on('fs.write', (_: any, e: any) => {
    writes.push({ path: e.path, text: e.text })
    return { value: undefined }
  })
  const squeezeWrites = () => writes.filter(w => w.path === '/Users/me/.claude/projects/.resession-squeeze.json')
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  expect(squeezeWrites().length).toBe(1)
  expect(JSON.parse((squeezeWrites()[0]?.text ?? '')).models).toEqual({ 'claude-opus-5-5': 0 })
  // Nothing changed: the file is left alone.
  await clock.advance(4000)
  expect(squeezeWrites().length).toBe(1)
  // Moved to 500K in Claude: the app hears of it within a few seconds.
  settings = '{"modelSettings":{"claude-opus-5-5":{"autoCompactWindow":500000}}}'
  await clock.advance(4000)
  expect(squeezeWrites().length).toBe(2)
  expect(JSON.parse((squeezeWrites()[1]?.text ?? '')).models).toEqual({ 'claude-opus-5-5': 500000 })
})
