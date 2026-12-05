export type Reading = { prompts: number; percent: number | null; usd: number | null; fiveHour: number | null; week: number | null }

declare module 'claude-code' {
  interface PluginState {
    resession: { reading: Reading }
  }
}
