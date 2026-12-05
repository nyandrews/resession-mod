import { expect, test } from 'claude-code/testing'

const BAND = {
  plugin: 'resession',
  surface: 'desktop',
  component: 'AbovePrompt',
  props: { hasSurvey: false },
} as const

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

test('at 3 prompts the band shows the count and no button', async ($, on) => {
  stub(on, 3, 12, 0.5)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain('3 of 40 prompts')
  expect(line).toContain('12% memory')
  expect(line).toContain('plan: 23.5% of 5 hours, 8% of week')
  // A plan user never sees a dollar figure.
  expect(line).not.toContain('$')
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

test('at 40 prompts the handoff button appears and asks for a handoff', async ($, on) => {
  stub(on, 40, 55, 3.2)
  const sent: string[] = []
  on('prompt.submit', (_: any, e: any) => {
    sent.push(e.text)
    return { text: e.text }
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /fresh session/ }))?.text).toContain(
    'Time for a fresh session',
  )
  await ui.press({ key: 'handoff' })
  expect(sent.length).toBe(1)
  expect(sent[0]).toContain('handoff')
  await ui.unmount()
})

test('a full context shows the button even at 5 prompts', async ($, on) => {
  stub(on, 5, 70, 1)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect(await ui.find({ type: 'Button' })).toBeDefined()
  await ui.unmount()
})

// Claude's plain figure is measured against the model's full memory. Claude starts a
// fresh summary earlier than that, at the size /context shows. 165,000 of 400,000 is
// 41%, the number the person sees in Claude, not 16%.
test('memory is measured against the size Claude shows in /context', async ($, on) => {
  on('session.turns', () => ({ value: 8 }))
  on('session.usage', () => ({
    value: {
      startedAt: 0,
      context: {
        window: 1000000,
        tokens: 165000,
        percent: 16,
        breakdown: { totalTokens: 165213, maxTokens: 400000, rawMaxTokens: 400000, percentage: 41, categories: [] },
      },
      rateLimits: PLAN_LIMITS,
      cost: { usd: 1 },
    },
  }))
  on('session.start', (_: any, e: any) => ({ cwd: e.cwd }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain('41% memory')
  await ui.unmount()
})

test('a changed prompt limit is respected', { options: { maxPrompts: 10, maxContextPercent: 60 } }, async ($, on) => {
  stub(on, 10, 5, 1)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  expect((await ui.find({ type: 'Text', text: /fresh session/ }))?.text).toContain(
    'Time for a fresh session',
  )
  expect(await ui.find({ type: 'Button' })).toBeDefined()
  await ui.unmount()
})

test('with no plan limits reported, the dollar cost shows instead', async ($, on) => {
  stub(on, 3, 12, 0.5, [])
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const ui = await $.ui.mount(BAND)
  const line = (await ui.find({ type: 'Text', text: /prompts/ }))?.text
  expect(line).toContain('$0.50')
  expect(line).not.toContain('plan')
  await ui.unmount()
})

for (const [turns, color] of [
  [1, '#4b9f4a'],
  [10, '#a5ca18'],
  [20, '#f2cd37'],
  [30, '#fe8a18'],
  [40, '#c91a09'],
] as const) {
  test(`the dot is ${color} at prompt ${turns} of 40`, async ($, on) => {
    stub(on, turns, 0, 0)
    await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

    const ui = await $.ui.mount(BAND)
    const dot: any = await ui.find({ type: 'Text', text: /●/ })
    expect(dot?.props?.color ?? dot?.color).toBe(color)
    await ui.unmount()
  })
}
