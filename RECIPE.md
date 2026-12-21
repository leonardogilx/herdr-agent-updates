# Recipe: Install `agent-updates` in Herdr

Follow `~/.config/herdr-app/AGENTS.md`. Never edit shipped Herdr files (`layouts/main.json`, `mods/sheet-tabs/`, etc.) directly—clone them first so Herdr updates never overwrite your changes.

## What this mod does

- **Reads / runs locally:**
  - Calls Herdr's `knownAgents()` to discover installed agent CLIs.
  - Runs `$SHELL -ic 'printf "__HERDR_PATH__=%s__END__\n" "$PATH"'` (with safe fallback directories) to match the interactive shell `PATH`.
  - Runs `command -v`, `which -a`, `realpath`/`readlink -f`, `uname -s`/`-m`, and `<agent> --version` to resolve versions, install methods, and duplicate binaries.
  - Only when the user clicks **Update** / **Update all**, executes the corresponding upgrade command (`agy update`, `claude update`, `opencode upgrade`, `codex update`, `bun add -g ...@latest`, `npm install -g ...@latest`, or `brew upgrade ...`).
- **Network requests (GET via `curl -fsSL`):**
  - `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/<platform>.json`
  - `https://storage.googleapis.com/claude-code-dist-86c5f3f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases/latest` (fallback: `https://registry.npmjs.org/@anthropic-ai/claude-code/latest`)
  - `https://registry.npmjs.org/@openai/codex/latest`
  - `https://api.github.com/repos/anomalyco/opencode/releases/latest`
  - `https://registry.npmjs.org/@google/gemini-cli/latest`
- **State persisted in Herdr's `shared.json`:**
  - `agent-updates.state` (cached agent versions, check timestamp, errors)
  - `agent-updates.notified` (tracks which version each agent was last notified for)
  - `new-menu.agents` (refreshed cache from `knownAgents()`)
- **UI actions:**
  - Posts toast notifications via `notify()` when new updates are found or upgrades finish.
  - Opens a terminal tab via `tab.new` if the user clicks **Run in tab** on an error or unsupported feed.

## 1. Install the mod

Copy `mods/agent-updates/` into `~/.config/herdr-app/mods/agent-updates/`:

```sh
cp -r mods/agent-updates ~/.config/herdr-app/mods/agent-updates
herdr-app check ~/.config/herdr-app/mods/agent-updates
```

You can now open it anytime as a popup overlay:

```sh
herdr-app do mod.open '{"name":"agent-updates"}'
```

## 2. Optional: Dock it beside Files and Changes with a tab-bar badge

Because Herdr's mod sandbox blocks cross-mod JS imports, the tab bar reads `shared("agent-updates.state")` directly.

1. Clone the shipped tab bar mod and layout:

   ```sh
   herdr-app do mod.clone '{"name":"sheet-tabs","as":"sheet-tabs-updates"}'
   herdr-app do layout.clone '{"name":"main","as":"main-updates"}'
   ```

2. In `~/.config/herdr-app/layouts/main-updates.json`:
   - Change the `tabs` block's `content.mod` from `"sheet-tabs"` to `"sheet-tabs-updates"`.
   - Inside the `panel-body` stack's `children`, append:

     ```json
     {
       "id": "updates",
       "type": "block",
       "content": {
         "mod": "agent-updates",
         "props": { "bare": true }
       }
     }
     ```

3. In `~/.config/herdr-app/mods/sheet-tabs-updates/main.js`:
   - Compute the badge state from `shared("agent-updates.state")`:

     ```js
     const baseEnabled = shared("workspace.panels") ?? ["files", "changes"];
     const enabled = baseEnabled.includes("updates") ? baseEnabled : [...baseEnabled, "updates"];
     const rawUpdates = shared("agent-updates.state");
     const updateState = rawUpdates && typeof rawUpdates === "object" && !Array.isArray(rawUpdates)
       ? rawUpdates
       : { agents: [], checking: false };
     const updateCount = (Array.isArray(updateState.agents) ? updateState.agents : [])
       .filter(a => a.status === "outdated").length;
     ```

   - Include `"updates"` in `panelWidths` / `iconWidths`:

     ```js
     const panelWidths = (enabled.includes("files") ? 64 : 0)
       + (enabled.includes("changes") ? 86 : 0)
       + (enabled.includes("updates") ? (updateCount > 0 ? 104 : 84) : 0);
     const iconWidths = enabled.filter(panel =>
       panel === "files" || panel === "changes" || panel === "updates"
     ).length * 32;
     ```

   - Right after the `changes` button, render the `updates` toggle button:

     ```js
     .when(panelIcons && enabled.includes("updates"), el => {
       const on = panel && !panel.hidden && body?.active === "updates";
       const iconPath = updateState.checking
         ? "mods/agent-updates/refresh.svg"
         : "mods/agent-updates/update.svg";
       const tip = updateCount > 0
         ? `Agent Updates (${updateCount} available)`
         : updateState.checking
           ? "Checking agent updates…"
           : "Agent Updates";
       return el.child(h_flex().id("panel-updates").h(28).px(9).gap(6).flex_none().items_center().rounded(7)
         .accessibility_label(tip).tooltip(tip)
         .text_size(12.5).when(on, b => b.bg(t.selected))
         .text_color(on || updateCount > 0 ? t.foreground : t.muted)
         .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
         .on_click((_e, cx) => this.choosePanel(space, on ? null : "updates", cx))
         .child(updateState.checking
           ? svg(iconPath).size(14).text_color(t.accent).spin(900)
           : svg(iconPath).size(14).when(updateCount > 0, ic => ic.text_color(t.accent)))
         .when(panelLabels, b => b.child("Updates"))
         .when(updateCount > 0, b => b.child(
           h_flex().h(16).min_w(16).px(4).items_center().justify_center()
             .rounded(8).bg(t.accent).text_size(10).font_semibold()
             .text_color(t.background).child(String(updateCount))
         )));
     })
     ```

4. Validate the cloned tab bar mod:

   ```sh
   herdr-app check ~/.config/herdr-app/mods/sheet-tabs-updates
   ```

## 3. Optional: Keybinding

Offer to add a non-conflicting shortcut under `"global"` in `~/.config/herdr-app/keys.json` (for example `"cmd-shift-u": "mod.open:agent-updates"`).

## 4. Check & verify

Run `herdr-app check ~/.config/herdr-app/mods/agent-updates` and verify no `*.error` files exist in `~/.config/herdr-app/`.

## Uninstall

- Delete `~/.config/herdr-app/mods/agent-updates`.
- If you cloned the layout, switch back with `herdr-app do layout.switch '{"name":"main"}'` and optionally remove `~/.config/herdr-app/layouts/main-updates.json` and `~/.config/herdr-app/mods/sheet-tabs-updates`.
