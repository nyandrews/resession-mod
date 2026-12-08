# ReSession mod for Claude

A one line meter above the box where you type in Claude Code.

    ●●●●●●●●○○ 3 prompts left · 12 of 15 · 27% of limit │ plan: 23% of 5 hours, 27% of week   Hand off

- Shows how many prompts you have sent, how full the session is, and how much of your plan you have used.
- Ten dots fill from green to red as the session goes. In a narrow window they shrink to one dot.
- A "Hand off" button is always at the end of the line. At your limit it reads "Hand off now". One click starts a fresh session with a handoff note.
- Works by itself. The ReSession.Ai Mac app is not needed.
- Private. Claude hands the figures to the mod. The mod never goes online.

Part of [ReSession.Ai](https://resession.ai).

## Install

In the Claude desktop app: click **+** next to the prompt box, then **Plugins**, then **Add marketplace**. Type `nyandrews/resession-mod`, then choose **Add plugin**.

In a terminal session of Claude Code, type this at the prompt:

    /plugin install resession --marketplace nyandrews/resession-mod

Answer `y` to add the marketplace, then press Enter.

## Settings

- **Limits**: automatic or my-own. Automatic is recommended. It picks the limits from how the session grows, the same way the Mac app does.
- **My own prompt limit**: with my-own limits, the button reads "Hand off now" after this many prompts. Starts at 40.
- **My own memory limit**: with my-own limits, the same when the session is this full. Starts at 60%.
- **Colors**: original, color-blind-safe, quiet-mono or ocean, the same four as the Mac app. If you use the Mac app, its color choice is used instead.
- **Dot size**: small, medium or large in the Claude app. The terminal has one size. If you use the Mac app, its dot size is used instead.

ReSession is an independent project and is not made by or affiliated with Anthropic.
