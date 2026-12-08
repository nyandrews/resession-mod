export type Reading = { prompts: number; percent: number | null; usd: number | null; fiveHour: number | null; week: number | null; fiveHourResets: string | null; weekResets: string | null; now: number | null; maxPrompts: number | null; maxPercent: number | null }

declare module 'claude-code' {
  interface PluginState {
    resession: { reading: Reading }
  }
}
