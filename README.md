# herdr-agent-updates

A [Herdr](https://herdr.dev) mod that checks installed AI coding agent CLIs against their live upstream releases and gives you a **1-click upgrade** directly inside Herdr.

## Features

- **Real shell `PATH` resolution**: discovers the exact binaries your interactive shell runs (including `~/.local/bin`, `~/.opencode/bin`, `~/.bun/bin`, `/opt/homebrew/bin`, etc.), not just the GUI app's default `PATH`.
- **Install method detection**: detects `native`, `bun`, `npm`, `brew`, and `brew-cask` installs and picks the matching upgrade command automatically.
- **Duplicate binary warnings**: flags shadowed copies on `PATH` (for example, an older Homebrew copy behind a Bun install) and shows which binary will be upgraded.
- **1-click Upgrade & Update all**: upgrades individual outdated agents or all outdated agents sequentially, re-verifies the installed version afterward, and falls back to **Run in tab** if an interactive terminal is needed.
- **Notifications**: sends a single native Herdr toast when newly available updates are found (without repeating for the same version).
- **Works as a panel or popup**: docks cleanly into the right-side panel (`bare: true`) beside **Files** and **Changes**, or opens standalone as an overlay via `mod.open:agent-updates`.
- **Update-safe setup**: never edits shipped Herdr files; pair it with a cloned layout and tab bar mod if you want a permanent top-bar **Updates** button with a live count badge.

## Supported Agents

| Agent | Upstream Version Feed | Default Upgrade Command |
| --- | --- | --- |
| **Antigravity CLI (`agy`)** | `antigravity-cli-auto-updater-.../manifests/<platform>.json` | `agy update` |
| **Claude Code (`claude`)** | GCS `claude-code-releases/latest` (npm fallback) | `claude update` (or `bun`/`npm`/`brew`) |
| **Codex (`codex`)** | npm `@openai/codex/latest` | `bun add -g`, `brew upgrade --cask`, `npm install -g`, or `codex update` |
| **OpenCode (`opencode`)** | GitHub `anomalyco/opencode/releases/latest` | `opencode upgrade` (or `bun`/`npm`/`brew`) |
| **Gemini CLI (`gemini`)** | npm `@google/gemini-cli/latest` | `bun add -g`, `npm install -g`, or `brew upgrade` |

Other agents installed via Herdr's `knownAgents()` still appear with their current `--version` output.

## Install

### With an agent (recommended)

Ask your agent inside Herdr:

> Read `~/.config/herdr-app/AGENTS.md`, then add this mod: https://github.com/leonardogilx/herdr-agent-updates

See [RECIPE.md](RECIPE.md) for the exact files, permissions, network requests, commands, and optional tab-bar integration steps.

### Quick manual install (popup overlay)

```sh
git clone https://github.com/leonardogilx/herdr-agent-updates
cp -r herdr-agent-updates/mods/agent-updates ~/.config/herdr-app/mods/agent-updates
herdr-app check ~/.config/herdr-app/mods/agent-updates
herdr-app do mod.open '{"name":"agent-updates"}'
```

To dock it beside **Files** and **Changes** with a live **Updates** badge button in the tab bar, follow the optional layout steps in [RECIPE.md](RECIPE.md).

## Optional keybinding

Add a binding under `"global"` in `~/.config/herdr-app/keys.json` if you want to toggle the popup with a shortcut:

```json
"cmd-shift-u": "mod.open:agent-updates"
```

## Notes

- Because Herdr lazily mounts hidden side-panel stack children, automatic 30-minute checks start once the **Updates** panel or popup has been opened in a session.
- To remove the mod, delete `~/.config/herdr-app/mods/agent-updates` (and switch back to the `main` layout if you cloned it).

## License

[MIT](LICENSE)
