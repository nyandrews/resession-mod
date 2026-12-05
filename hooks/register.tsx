import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Reading } from '../types'
import { themeColors } from './themes'

const reading = atom(
  { plugin: 'resession', key: 'reading' } as const,
  { prompts: 0, percent: null, usd: null, fiveHour: null, week: null } as Reading,
)

// Works with or without a handoff skill installed: the ask spells out what the
// note needs, so any copy of Claude can write it.
const HANDOFF_ASK =
  'This session has reached my limit. Please write a handoff note for a fresh session. ' +
  'If you have a handoff skill, use it. Otherwise write the note yourself: what we are working on, ' +
  'what is done, what is left to do next, and any files, decisions or instructions the next session needs. ' +
  'Then start a new session that begins from that note if you can. If you cannot, show me the note so I can paste it into a new session.'

// Five colors spread evenly over prompts 1 to 40. Which five comes from the
// theme setting. Positions are (prompt - 1) / 39. Same values as the Mac app.
const AT = [0, 9 / 39, 19 / 39, 29 / 39, 1]
const ORANGE = '#fe8a18'

// 0 at the first count, 1 at the limit.
function progress(count: number, limit: number): number {
  if (limit <= 1) return count >= limit ? 1 : 0
  return Math.min(1, Math.max(0, (count - 1) / (limit - 1)))
}

function tone(p: number, colors: number[][]): string {
  const x = Math.min(1, Math.max(0, p))
  for (let i = 0; i < AT.length - 1; i++) {
    if (x <= AT[i + 1]) {
      const t = (x - AT[i]) / (AT[i + 1] - AT[i])
      const hex = colors[i].map((v, k) =>
        Math.round(v + (colors[i + 1][k] - v) * t)
          .toString(16)
          .padStart(2, '0'),
      )
      return `#${hex.join('')}`
    }
  }
  return `#${colors[colors.length - 1].map(v => v.toString(16).padStart(2, '0')).join('')}`
}

type Context = {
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
  limits: readonly { kind: string; percentUsed: number }[],
): Reading {
  const pick = (kind: string) =>
    limits.find(l => l.kind === kind)?.percentUsed ?? null
  return {
    prompts,
    percent: percent ?? null,
    usd: usd ?? null,
    fiveHour: pick('five_hour'),
    week: pick('seven_day'),
  }
}

// Counts typed prompts straight from the session's saved file, the same way the
// Mac app does, so a summary squeeze by Claude cannot restart the count. It
// remembers how far it has read and only reads what was added since.
// Bytes are turned into one character each, so offsets stay exact.
let seen = { path: '', offset: 0, carry: '', count: 0 }

function isTypedPrompt(row: any): boolean {
  if (row?.type !== 'user' || row.isMeta === true) return false
  const content = row.message?.content
  if (typeof content === 'string') {
    return !content.startsWith('<task-notification') && !content.startsWith('Caveat:')
  }
  if (Array.isArray(content)) {
    const hasToolResult = content.some((b: any) => b?.type === 'tool_result')
    const hasText = content.some((b: any) => b?.type === 'text')
    return hasText && !hasToolResult
  }
  return false
}

async function countPrompts($: any): Promise<number> {
  try {
    const { transcriptPath } = await $.session.info()
    if (!transcriptPath) return await $.session.turns()
    const { size } = await $.fs.stat(transcriptPath)
    if (seen.path !== transcriptPath || size < seen.offset) {
      seen = { path: transcriptPath, offset: 0, carry: '', count: 0 }
    }
    while (seen.offset < size) {
      const length = Math.min(size - seen.offset, 3 * 1024 * 1024)
      const { base64 } = await $.fs.read(transcriptPath, {
        as: 'bytes',
        offset: seen.offset,
        length,
      })
      const bytes = Uint8Array.fromBase64(base64)
      let text = seen.carry
      for (let i = 0; i < bytes.length; i += 8192) {
        text += String.fromCharCode(...bytes.subarray(i, i + 8192))
      }
      const lines = text.split('\n')
      seen.carry = lines.pop() ?? ''
      for (const line of lines) {
        if (line.includes('"type":"user"') || line.includes('"type": "user"')) {
          try {
            if (isTypedPrompt(JSON.parse(line))) seen.count += 1
          } catch {
            // a line we cannot read is skipped, as in the Mac app
          }
        }
      }
      seen.offset += bytes.length
      if (bytes.length === 0) break
    }
    return seen.count
  } catch {
    return await $.session.turns()
  }
}

export const register: Register = (on, options) => {
  const maxPrompts = Number(options.maxPrompts ?? 40)
  const maxPercent = Number(options.maxContextPercent ?? 60)
  const colors = themeColors(options.theme)
  on('session.start', async ($, e, next) => {
    const prompts = await countPrompts($)
    const usage = await $.session.usage({ breakdown: 'summary' })
    await update($, reading, () =>
      toReading(prompts, fill(usage.context), usage.cost?.usd, usage.rateLimits),
    )
    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const result = await next(e)
    const prompts = await countPrompts($)
    const usage = await $.session.usage({ breakdown: 'summary' })
    await update($, reading, () =>
      toReading(prompts, fill(usage.context), usage.cost?.usd, usage.rateLimits),
    )
    return result
  })

  on('turn.complete', async ($, e, next) => {
    const prompts = await countPrompts($)
    const usage = await $.session.usage({ breakdown: 'summary' })
    await update($, reading, () =>
      toReading(prompts, fill(usage.context), usage.cost?.usd, usage.rateLimits),
    )
    const isPromptsDue = prompts === maxPrompts
    const isFillDue = (fill(usage.context) ?? 0) >= maxPercent
    if (isPromptsDue || isFillDue) {
      $.ui.toast('Handoff limit reached. Time to hand off.')
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const r = await read($, reading)
    const { Box, Button, Text } = $.ui.resolve(e)
    const isDue = r.prompts >= maxPrompts || (r.percent ?? 0) >= maxPercent
    const memory = r.percent == null ? '' : ` · ${r.percent}% memory`
    // Plan users see how much of their plan is used. Dollars only show when
    // Claude reports no plan limits (pay-per-use), where they are a real cost.
    const hasPlan = r.fiveHour != null || r.week != null
    const plan = hasPlan
      ? ` · plan: ${r.fiveHour ?? 0}% of 5 hours, ${r.week ?? 0}% of week`
      : r.usd == null
        ? ''
        : ` · $${r.usd.toFixed(2)}`
    // Whichever is further along: prompt count or the session's memory.
    const worst = Math.max(
      progress(r.prompts, maxPrompts),
      progress(r.percent ?? 0, maxPercent),
    )

    return (
      <Box gap={1}>
        <Text color={tone(worst, colors)}>●</Text>
        <Text dimColor={!isDue} color={isDue ? ORANGE : undefined}>
          {isDue
            ? 'Time for a fresh session'
            : `${r.prompts} of ${maxPrompts} prompts${memory}${plan}`}
        </Text>
        {isDue && (
          <Button
            key="handoff"
            label="Hand off"
            onPress={async () => {
              await $.prompt.submit({ text: HANDOFF_ASK, asUser: true })
              $.ui.toast('Approve the new session in the chat window.')
            }}
          />
        )}
      </Box>
    )
  })
}
