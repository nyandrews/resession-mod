# ReSession mod for Claude

A one line meter above the box where you type in Claude Code.

    ● 12 of 40 prompts · 35% memory · plan: 23% of 5 hours, 27% of week

- Shows how many prompts you have sent, how full the session is, and how much of your plan you have used.
- The dot turns from green to red as the session fills up.
- At your limit, a "Hand off" button appears. One click asks Claude to write a handoff note and start a fresh session.
- Private. Claude hands the figures to the mod. The mod never goes online.

Part of [ReSession.Ai](https://resession.ai).

## Install

In the Claude desktop app: click **+** next to the prompt box, then **Plugins**, then **Add marketplace**. Type `nyandrews/resession-mod`, then choose **Add plugin**.

In a terminal session of Claude Code, type this at the prompt:

    /plugin install resession --marketplace nyandrews/resession-mod

Answer `y` to add the marketplace, then press Enter.

## Settings

- **Prompt limit**: show the handoff button after this many prompts. Starts at 40.
- **Context fill limit**: show the handoff button when the session is this full. Starts at 60%.
- **Colors**: original, calm-dusk, color-blind-safe, quiet-mono, ocean, soft-pastel, forest-to-ember or neon-night.

ReSession is an independent project and is not made by or affiliated with Anthropic.
