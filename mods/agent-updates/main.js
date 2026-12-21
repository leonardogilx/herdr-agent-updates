import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Scrollbar } from "gpui-base";
import { checking, closeOverlay, props, run, theme, updates } from "herdr";
import {
  AUTO_CHECK_MS,
  checkAllAgents,
  dismissError,
  formatRelativeTime,
  getState,
  openUpgradeInTab,
  outdatedAgents,
  shouldAutoCheck,
  upgradeAgent,
  upgradeAllOutdated,
} from "./checker.js";

const METHOD_LABEL = {
  native: "native",
  bun: "bun",
  npm: "npm",
  brew: "brew",
  "brew-cask": "brew cask",
};

function agentIcon(a, size, color) {
  if (!a?.icon) return div().size(size).flex_none();
  return a.tint
    ? svg(a.icon).size(size).flex_none().text_color(color)
    : image(a.icon).w(size).h(size).flex_none();
}

export default class AgentUpdates extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    if (!props()?.bare) this.handle.focus();
    if (checking()) return;
    if (shouldAutoCheck()) {
      cx.spawn((cx) => checkAllAgents(cx, { silent: true }));
    }
    cx.timer.every(60_000, (cx) => {
      if (shouldAutoCheck()) cx.spawn((cx) => checkAllAgents(cx, { silent: true }));
      else cx.notify();
    });
  }

  pill(t, label, tone = "muted") {
    const fg = tone === "accent" ? t.accent : tone === "ok" ? t.ansi2 : tone === "warn" ? t.blocked : tone === "err" ? t.ansi1 : t.muted;
    const bg = tone === "accent" ? `${t.accent}22` : tone === "ok" ? `${t.ansi2}1e` : tone === "warn" ? `${t.blocked}1e` : tone === "err" ? `${t.ansi1}1e` : t.raised;
    return div()
      .flex_none()
      .px(6)
      .py(1)
      .rounded(5)
      .bg(bg)
      .text_size(10.5)
      .font_medium()
      .text_color(fg)
      .child(label);
  }

  row(t, a, state) {
    const busy = Boolean(state.updating?.[a.key]);
    const err = state.updateErrors?.[a.key] ?? null;
    const method = METHOD_LABEL[a.method] ?? a.method ?? "native";
    const pathTip = [
      a.path ? `Path: ${a.path}` : null,
      a.realPath && a.realPath !== a.path ? `Target: ${a.realPath}` : null,
      a.upgradeLabel ? `Command: ${a.upgradeLabel}` : null,
      a.duplicates?.length ? `Also installed at: ${a.duplicates.join(", ")}` : null,
    ].filter(Boolean).join("\n");

    let versionNode;
    if (a.status === "outdated") {
      versionNode = h_flex().gap(5).items_center().min_w(0).text_size(11.5)
        .child(div().text_color(t.muted).child(a.current ?? "?"))
        .child(div().text_color(t.dim).child("→"))
        .child(div().font_medium().text_color(t.accent).child(a.latest ?? "?"));
    } else if (a.status === "up-to-date") {
      versionNode = h_flex().gap(5).items_center().min_w(0).text_size(11.5)
        .child(div().text_color(t.muted).child(a.current ?? "Installed"))
        .child(div().text_color(t.dim).child("· up to date"));
    } else if (a.status === "ahead") {
      versionNode = h_flex().gap(5).items_center().min_w(0).text_size(11.5)
        .child(div().text_color(t.muted).child(a.current ?? "?"))
        .child(div().text_color(t.dim).child(`· feed ${a.latest}`));
    } else if (a.status === "error") {
      versionNode = h_flex().gap(5).items_center().min_w(0).text_size(11.5)
        .child(div().text_color(t.muted).child(a.current ?? "?"))
        .child(div().text_color(t.blocked).truncate().child("· check failed"));
    } else {
      versionNode = h_flex().gap(5).items_center().min_w(0).text_size(11.5)
        .child(div().text_color(t.muted).child(a.current ?? "version unknown"))
        .when(!a.supported, (el) => el.child(div().text_color(t.dim).child("· no feed")))
        .when(a.supported && Boolean(a.latest), (el) => el.child(div().text_color(t.dim).child(`· latest ${a.latest}`)));
    }

    let action;
    if (busy) {
      action = h_flex()
        .h(26)
        .px(9)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(6)
        .bg(t.raised)
        .text_size(11.5)
        .text_color(t.muted)
        .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.accent).spin(900))
        .child("Updating…");
    } else if (a.status === "outdated" && a.upgradeCmd?.length) {
      action = h_flex()
        .id(`upgrade-${a.key}`)
        .h(26)
        .px(10)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(6)
        .bg(t.accent)
        .text_size(11.5)
        .font_medium()
        .text_color(t.background)
        .cursor_pointer()
        .tooltip(`Run: ${a.upgradeLabel}`)
        .hover((s) => s.opacity(0.88))
        .on_click((_e, cx) => {
          cx.spawn((cx) => upgradeAgent(a, cx));
        })
        .child("Update");
    } else if (a.status === "up-to-date" || a.status === "ahead") {
      action = h_flex()
        .size(26)
        .flex_none()
        .items_center()
        .justify_center()
        .rounded(6)
        .tooltip("Up to date")
        .child(svg("mods/agent-updates/check.svg").size(14).text_color(t.ansi2));
    } else if (a.upgradeCmd?.length) {
      action = h_flex()
        .id(`run-tab-${a.key}`)
        .h(26)
        .px(8)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(6)
        .border_1()
        .border_color(t.border)
        .text_size(11)
        .text_color(t.muted)
        .cursor_pointer()
        .tooltip(`Open in tab: ${a.upgradeLabel}`)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(() => openUpgradeInTab(a))
        .child(svg("mods/agent-updates/terminal.svg").size(12).flex_none())
        .child("Update");
    } else {
      action = div().w(26).flex_none();
    }

    return v_flex()
      .id(`agent-row-${a.key}`)
      .flex_none()
      .px(10)
      .py(9)
      .gap(6)
      .rounded(8)
      .bg(a.status === "outdated" ? `${t.accent}0c` : t.background)
      .border_1()
      .border_color(a.status === "outdated" ? `${t.accent}38` : t.border)
      .when(Boolean(pathTip), (el) => el.tooltip(pathTip))
      .child(
        h_flex()
          .gap(10)
          .items_center()
          .min_w(0)
          .child(
            h_flex()
              .size(28)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(7)
              .bg(t.raised)
              .child(agentIcon(a, 16, t.foreground)),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(2)
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .min_w(0)
                  .child(div().min_w(0).truncate().text_size(12.8).font_medium().text_color(t.foreground).child(a.name))
                  .child(
                    div()
                      .flex_none()
                      .px(5)
                      .py(0)
                      .rounded(4)
                      .bg(t.raised)
                      .text_size(9.5)
                      .text_color(t.dim)
                      .child(method),
                  ),
              )
              .child(versionNode),
          )
          .child(action),
      )
      .when(Boolean(a.duplicates?.length), (el) =>
        el.child(
          h_flex()
            .gap(5)
            .items_center()
            .pl(38)
            .text_size(10.5)
            .text_color(t.dim)
            .tooltip(`PATH resolves ${a.path} first, so that is the copy updated here.\nOther copy: ${a.duplicates.join(", ")}`)
            .child(svg("mods/agent-updates/alert.svg").size(11).flex_none().text_color(t.blocked))
            .child(div().min_w(0).truncate().child(`Duplicate: ${a.duplicates[0]}`)),
        ),
      )
      .when(a.status === "error" && Boolean(a.error), (el) =>
        el.child(
          div()
            .pl(38)
            .text_size(10.5)
            .text_color(t.dim)
            .truncate()
            .tooltip(a.error)
            .child(a.error),
        ),
      )
      .when(Boolean(err), (el) =>
        el.child(
          v_flex()
            .gap(6)
            .p(8)
            .rounded(6)
            .bg(`${t.ansi1}16`)
            .border_1()
            .border_color(`${t.ansi1}40`)
            .child(div().text_size(11).text_color(t.ansi1).line_height("15px").child(err.message))
            .child(
              h_flex()
                .gap(6)
                .items_center()
                .child(
                  h_flex()
                    .id(`retry-tab-${a.key}`)
                    .h(22)
                    .px(8)
                    .gap(4)
                    .items_center()
                    .rounded(5)
                    .bg(t.raised)
                    .text_size(11)
                    .text_color(t.foreground)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click(() => {
                      dismissError(a.key);
                      openUpgradeInTab(a);
                    })
                    .child(svg("mods/agent-updates/terminal.svg").size(11).flex_none())
                    .child("Run in tab"),
                )
                .child(
                  h_flex()
                    .id(`dismiss-err-${a.key}`)
                    .h(22)
                    .px(7)
                    .items_center()
                    .rounded(5)
                    .text_size(11)
                    .text_color(t.dim)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_click((_e, cx) => {
                      dismissError(a.key);
                      cx.notify();
                    })
                    .child("Dismiss"),
                ),
            ),
        ),
      );
  }

  render() {
    const t = theme();
    const state = getState();
    const bare = props()?.bare === true;
    const isOverlay = Boolean(props()?.overlay) && !bare;
    const outdated = outdatedAgents(state);
    const anyUpdating = Object.keys(state.updating ?? {}).length > 0;
    const herdrUpdates = updates();
    const herdrHasUpdate = Boolean(
      herdrUpdates?.app?.ready || (herdrUpdates?.app?.available && !(herdrUpdates?.mode === "auto" && herdrUpdates?.app?.downloading)),
    );

    const badge = state.checking
      ? this.pill(t, "Checking…", "muted")
      : outdated.length > 0
        ? this.pill(t, `${outdated.length} ${outdated.length === 1 ? "update" : "updates"}`, "accent")
        : state.agents.length > 0
          ? this.pill(t, "Up to date", "ok")
          : null;

    return v_flex()
      .id("agent-updates")
      .size_full()
      .min_h(0)
      .overflow_hidden()
      .text_color(t.foreground)
      .text_size(13)
      .when(!bare, (el) => el.rounded(10).bg(t.popover).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (isOverlay && e.key === "escape") {
          closeOverlay(props().overlay);
          cx.stop_propagation();
        }
      })
      .child(
        h_flex()
          .h(bare ? 34 : 42)
          .flex_none()
          .px(12)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .when(bare, (el) => el.text_size(12.5))
          .child((bare ? div().font_medium() : div().font_semibold()).child("Agent Updates"))
          .when(Boolean(badge), (el) => el.child(badge))
          .child(div().flex_1())
          .when(outdated.length >= 2 && !anyUpdating, (el) =>
            el.child(
              h_flex()
                .id("upgrade-all")
                .h(24)
                .px(8)
                .flex_none()
                .items_center()
                .rounded(6)
                .bg(t.accent)
                .text_size(11)
                .font_medium()
                .text_color(t.background)
                .cursor_pointer()
                .hover((s) => s.opacity(0.88))
                .on_click((_e, cx) => {
                  cx.spawn((cx) => upgradeAllOutdated(cx));
                })
                .child("Update all"),
            ),
          )
          .child(
            h_flex()
              .id("refresh-agents")
              .size(26)
              .flex_none()
              .items_center()
              .justify_center()
              .rounded(6)
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .cursor_pointer()
              .tooltip("Check for updates")
              .on_click((_e, cx) => {
                if (!state.checking) cx.spawn((cx) => checkAllAgents(cx));
              })
              .child(
                state.checking
                  ? svg("mods/agent-updates/refresh.svg").size(14).text_color(t.accent).spin(900)
                  : svg("mods/agent-updates/refresh.svg").size(14),
              ),
          )
          .when(isOverlay, (el) =>
            el.child(
              h_flex()
                .id("close-agent-updates")
                .size(26)
                .flex_none()
                .items_center()
                .justify_center()
                .rounded(6)
                .text_color(t.dim)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .cursor_pointer()
                .tooltip("Close")
                .on_click(() => closeOverlay(props().overlay))
                .child(svg("mods/agent-updates/x.svg").size(14)),
            ),
          ),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("agent-updates-list")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .p(10)
              .gap(8)
              .children(state.agents.map((a) => this.row(t, a, state)))
              .when(state.agents.length === 0, (el) =>
                el.child(
                  v_flex()
                    .py(28)
                    .px(12)
                    .gap(8)
                    .items_center()
                    .justify_center()
                    .text_color(t.dim)
                    .text_size(12.5)
                    .when(state.checking, (e) =>
                      e.child(svg("mods/workspace-chrome/spinner.svg").size(16).text_color(t.accent).spin(900)),
                    )
                    .child(
                      state.checking
                        ? "Checking installed agent versions…"
                        : state.error || "No agents checked yet.",
                    )
                    .when(!state.checking, (e) =>
                      e.child(
                        h_flex()
                          .id("check-now-empty")
                          .mt(4)
                          .h(28)
                          .px(12)
                          .items_center()
                          .rounded(7)
                          .bg(t.raised)
                          .text_size(12)
                          .text_color(t.foreground)
                          .cursor_pointer()
                          .hover((s) => s.bg(t.hover))
                          .on_click((_e, cx) => {
                            cx.spawn((cx) => checkAllAgents(cx));
                          })
                          .child("Check now"),
                      ),
                    ),
                ),
              ),
          )
          .child(Scrollbar.vertical("agent-updates-list").absolute().inset_0()),
      )
      .child(
        h_flex()
          .h(32)
          .flex_none()
          .px(12)
          .gap(8)
          .items_center()
          .border_t(1)
          .border_color(t.border)
          .text_size(11)
          .text_color(t.dim)
          .child(div().flex_1().truncate().child(`Checked ${formatRelativeTime(state.lastChecked)}`))
          .when(herdrHasUpdate, (el) =>
            el.child(
              h_flex()
                .id("herdr-update-link")
                .px(6)
                .py(2)
                .rounded(5)
                .bg(`${t.accent}20`)
                .text_color(t.accent)
                .cursor_pointer()
                .hover((s) => s.opacity(0.85))
                .on_click(() => {
                  if (isOverlay) closeOverlay(props().overlay);
                  run("app.settings", { section: "updates" });
                })
                .child("Herdr update ready"),
            ),
          )
          .when(!herdrHasUpdate, (el) =>
            el.child(
              div()
                .id("herdr-settings-link")
                .cursor_pointer()
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => {
                  if (isOverlay) closeOverlay(props().overlay);
                  run("app.settings", { section: "updates" });
                })
                .child("Herdr updates…"),
            ),
          ),
      );
  }
}
