import { exec, knownAgents, notify, run, setShared, shared } from "herdr";

export const STATE_KEY = "agent-updates.state";
export const NOTIFIED_KEY = "agent-updates.notified";
export const AUTO_CHECK_MS = 30 * 60 * 1000;
export const SCHEMA_VERSION = 2;

const LOCK = (globalThis[Symbol.for("herdr.agentUpdates.v1")] ??= {
  checking: null,
  updating: new Set(),
  lastAutoStart: 0,
});


let cachedShellPath = null;
async function getShellPath() {
  if (cachedShellPath) return cachedShellPath;
  let shellPath = "";
  try {
    const res = await exec("sh", ["-c", "sh_bin=\"${SHELL:-/bin/zsh}\"; [ -x \"$sh_bin\" ] || sh_bin=/bin/sh; \"$sh_bin\" -ic 'printf \"__HERDR_PATH__=%s__END__\\n\" \"$PATH\"' 2>/dev/null"], { timeout: 5000 });
    const m = res.stdout.match(/__HERDR_PATH__=([^\n]*?)__END__/);
    if (m && m[1]) shellPath = m[1].trim();
  } catch {}
  if (!shellPath) {
    try {
      const r = await exec("sh", ["-c", "printf \"%s\" \"$PATH\""], { timeout: 3000 });
      shellPath = r.stdout.trim();
    } catch {}
  }
  const h = (await exec("sh", ["-c", "printf \"%s\" \"$HOME\""], { timeout: 3000 }).catch(() => ({ stdout: "" }))).stdout.trim();
  const extras = h ? [
    `${h}/.local/bin`,
    `${h}/.opencode/bin`,
    `${h}/.bun/bin`,
    `${h}/.npm-global/bin`,
    `${h}/.cargo/bin`,
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ] : ["/opt/homebrew/bin", "/usr/local/bin"];
  const parts = [];
  const seen = new Set();
  for (const dir of [...shellPath.split(":"), ...extras]) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    parts.push(dir);
  }
  cachedShellPath = parts.join(":");
  return cachedShellPath;
}

async function execWithPath(cmd, args = [], options = {}) {
  const pathVal = await getShellPath();
  return exec("sh", ["-c", "PATH=\"$1\"; export PATH; shift; exec \"$@\"", "sh", pathVal, cmd, ...args], options);
}

const ANSI_RE = /\x1b\[[0-9;]*[A-Za-z]/g;
const SEMVER_RE = /\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/;

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_RE, "");
}

export function parseVersion(text) {
  const m = stripAnsi(text).match(SEMVER_RE);
  return m ? m[1] : null;
}

export function compareVersions(a, b) {
  if (!a || !b) return null;
  const split = (v) => {
    const [core, pre = ""] = String(v).replace(/^v/, "").split("-", 2);
    const nums = core.split(".").map((n) => parseInt(n, 10) || 0);
    return { nums, pre };
  };
  const pa = split(a);
  const pb = split(b);
  const len = Math.max(pa.nums.length, pb.nums.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa.nums[i] ?? 0;
    const db = pb.nums[i] ?? 0;
    if (da !== db) return da < db ? -1 : 1;
  }
  if (!pa.pre && pb.pre) return 1;
  if (pa.pre && !pb.pre) return -1;
  if (pa.pre === pb.pre) return 0;
  return pa.pre < pb.pre ? -1 : 1;
}

export function getState() {
  const raw = shared(STATE_KEY);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      agents: [],
      checking: false,
      updating: {},
      updateErrors: {},
      lastChecked: 0,
      error: null,
    };
  }
  return {
    agents: Array.isArray(raw.agents) ? raw.agents : [],
    checking: Boolean(raw.checking),
    updating: raw.updating && typeof raw.updating === "object" ? raw.updating : {},
    updateErrors: raw.updateErrors && typeof raw.updateErrors === "object" ? raw.updateErrors : {},
    lastChecked: typeof raw.lastChecked === "number" ? raw.lastChecked : 0,
    error: typeof raw.error === "string" ? raw.error : null,
    schemaVersion: typeof raw.schemaVersion === "number" ? raw.schemaVersion : 1,
  };
}

function patchState(patch) {
  const cur = getState();
  const next = { ...cur, ...patch };
  setShared(STATE_KEY, next);
  return next;
}

export function outdatedAgents(state = getState()) {
  return (state.agents ?? []).filter((a) => a.status === "outdated");
}

export function shouldAutoCheck(state = getState()) {
  if (state.checking || LOCK.checking) return false;
  const now = Date.now();
  if (now - LOCK.lastAutoStart < 10_000) return false;
  if (!state.lastChecked || state.schemaVersion !== SCHEMA_VERSION) return true;
  return now - state.lastChecked >= AUTO_CHECK_MS;
}

export function formatRelativeTime(ts) {
  if (!ts) return "Never checked";
  const diff = Math.max(0, Date.now() - ts);
  const s = Math.floor(diff / 1000);
  if (s < 15) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

async function fetchText(url, timeoutSec = 8) {
  const res = await exec("curl", ["-fsSL", "--max-time", String(timeoutSec), "-H", "User-Agent: herdr-agent-updates", url], {
    timeout: (timeoutSec + 4) * 1000,
  });
  if (res.code !== 0) throw new Error(stripAnsi(res.stderr || `curl exit ${res.code}`).trim());
  return res.stdout.trim();
}

async function fetchJson(url, timeoutSec = 8) {
  const text = await fetchText(url, timeoutSec);
  return JSON.parse(text);
}

let cachedAgyPlatform = null;
async function agyPlatform() {
  if (cachedAgyPlatform) return cachedAgyPlatform;
  const [osRes, archRes] = await Promise.all([
    exec("uname", ["-s"], { timeout: 5000 }),
    exec("uname", ["-m"], { timeout: 5000 }),
  ]);
  const osRaw = osRes.stdout.trim();
  const archRaw = archRes.stdout.trim();
  let os = null;
  if (osRaw === "Darwin") os = "darwin";
  else if (osRaw === "Linux") os = "linux";
  let arch = null;
  if (archRaw === "arm64" || archRaw === "aarch64") arch = "arm64";
  else if (archRaw === "x86_64" || archRaw === "amd64") arch = "amd64";
  if (!os || !arch) return null;
  cachedAgyPlatform = `${os}_${arch}`;
  return cachedAgyPlatform;
}

const REGISTRY = {
  claude: {
    versionArgs: ["--version"],
    fetchLatest: async () => {
      try {
        const text = await fetchText("https://storage.googleapis.com/claude-code-dist-86c5f3f3-f756-42ad-8dfa-d59b1c096819/claude-code-releases/latest");
        const v = parseVersion(text);
        if (v) return v;
      } catch {}
      const data = await fetchJson("https://registry.npmjs.org/@anthropic-ai/claude-code/latest");
      return parseVersion(data?.version);
    },
    npmPkg: "@anthropic-ai/claude-code",
    brewCask: "claude-code",
    nativeUpgrade: ["claude", "update"],
  },
  codex: {
    versionArgs: ["--version"],
    fetchLatest: async () => {
      const data = await fetchJson("https://registry.npmjs.org/@openai/codex/latest");
      return parseVersion(data?.version);
    },
    npmPkg: "@openai/codex",
    brewCask: "codex",
    nativeUpgrade: ["codex", "update"],
  },
  opencode: {
    versionArgs: ["--version"],
    fetchLatest: async () => {
      const data = await fetchJson("https://api.github.com/repos/anomalyco/opencode/releases/latest");
      return parseVersion(data?.tag_name);
    },
    npmPkg: "opencode-ai",
    brewCask: "opencode",
    brewFormula: "anomalyco/tap/opencode",
    nativeUpgrade: ["opencode", "upgrade"],
  },
  antigravity: {
    versionArgs: ["--version"],
    fetchLatest: async () => {
      const platform = await agyPlatform();
      if (!platform) throw new Error("Unsupported platform");
      const data = await fetchJson(`https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${platform}.json`);
      return parseVersion(data?.version);
    },
    nativeUpgrade: ["agy", "update"],
  },
  gemini: {
    versionArgs: ["--version"],
    fetchLatest: async () => {
      const data = await fetchJson("https://registry.npmjs.org/@google/gemini-cli/latest");
      return parseVersion(data?.version);
    },
    npmPkg: "@google/gemini-cli",
    brewFormula: "gemini-cli",
  },
};

function detectMethod(firstPath, realPath) {
  const probe = `${firstPath}\n${realPath}`;
  if (probe.includes("/.bun/")) return "bun";
  if (probe.includes("/Caskroom/")) return "brew-cask";
  if (probe.includes("/Cellar/") || probe.includes("/opt/homebrew/") || probe.includes("/linuxbrew/")) return "brew";
  if (probe.includes("/node_modules/")) return "npm";
  return "native";
}

function buildUpgradeCommand(spec, bin, method) {
  if (!spec) return null;
  if (method === "bun" && spec.npmPkg) return ["bun", "add", "-g", `${spec.npmPkg}@latest`];
  if (method === "npm" && spec.npmPkg) return ["npm", "install", "-g", `${spec.npmPkg}@latest`];
  if (method === "brew-cask" && spec.brewCask) return ["brew", "upgrade", "--cask", spec.brewCask];
  if (method === "brew" && spec.brewFormula) return ["brew", "upgrade", spec.brewFormula];
  if (method === "brew" && spec.brewCask) return ["brew", "upgrade", "--cask", spec.brewCask];
  if (spec.nativeUpgrade) return spec.nativeUpgrade;
  if (spec.npmPkg) return ["npm", "install", "-g", `${spec.npmPkg}@latest`];
  return bin ? [bin, "update"] : null;
}

async function resolveBinary(bin) {
  const script = `
bin="$1"
first=$(command -v "$bin" 2>/dev/null || true)
[ -n "$first" ] && printf 'FIRST=%s\\n' "$first"
which -a "$bin" 2>/dev/null | while IFS= read -r p; do
  [ -n "$p" ] && printf 'PATH=%s\\n' "$p"
done
`;
  let res;
  try {
    res = await execWithPath("sh", ["-c", script, "sh", bin], { timeout: 6000 });
  } catch {
    return { path: null, realPath: null, duplicates: [], method: "native" };
  }
  let first = null;
  const rawPaths = [];
  for (const line of res.stdout.split("\n")) {
    if (line.startsWith("FIRST=")) first = line.slice(6).trim();
    else if (line.startsWith("PATH=")) rawPaths.push(line.slice(5).trim());
  }
  if (!first) first = rawPaths[0] ?? null;
  if (!first) return { path: null, realPath: null, duplicates: [], method: "native" };

  const resolveReal = async (p) => {
    try {
      const r = await exec("realpath", [p], { timeout: 4000 });
      if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
    } catch {}
    try {
      const r = await exec("readlink", ["-f", p], { timeout: 4000 });
      if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
    } catch {}
    return p;
  };

  const uniquePaths = [...new Set(rawPaths)];
  const realMap = await Promise.all(uniquePaths.map(async (p) => ({ p, real: await resolveReal(p) })));
  const realPath = await resolveReal(first);
  const duplicates = [];
  const seenReal = new Set([realPath]);
  for (const item of realMap) {
    if (item.p === first) continue;
    if (seenReal.has(item.real)) continue;
    seenReal.add(item.real);
    duplicates.push(item.p);
  }
  return { path: first, realPath, duplicates, method: detectMethod(first, realPath) };
}

async function probeAgent(agent, { includeLatest = true } = {}) {
  const bin = agent.run?.[0];
  if (!bin) return null;
  const spec = REGISTRY[agent.key] ?? null;
  const [loc, verRes, latestRes] = await Promise.all([
    resolveBinary(bin),
    execWithPath(bin, spec?.versionArgs ?? ["--version"], { timeout: 10_000 }).catch((e) => ({
      code: -1,
      stdout: "",
      stderr: String(e?.message ?? e),
    })),
    includeLatest && spec?.fetchLatest
      ? spec.fetchLatest().then(
          (v) => ({ version: v, error: null }),
          (e) => ({ version: null, error: String(e?.message ?? e) }),
        )
      : Promise.resolve({ version: null, error: null }),
  ]);

  const current = parseVersion(verRes.stdout) ?? parseVersion(verRes.stderr);
  const latest = latestRes.version;
  const cmp = current && latest ? compareVersions(current, latest) : null;
  let status = "unknown";
  if (latestRes.error && !latest) status = "error";
  else if (cmp === -1) status = "outdated";
  else if (cmp === 0) status = "up-to-date";
  else if (cmp === 1) status = "ahead";

  const upgradeCmd = buildUpgradeCommand(spec, bin, loc.method);
  return {
    key: agent.key,
    name: agent.name,
    icon: agent.icon,
    tint: Boolean(agent.tint),
    bin,
    run: agent.run,
    path: loc.path,
    realPath: loc.realPath,
    method: loc.method,
    duplicates: loc.duplicates,
    current,
    latest,
    status,
    supported: Boolean(spec?.fetchLatest),
    upgradeCmd,
    upgradeLabel: upgradeCmd ? upgradeCmd.join(" ") : null,
    error: latestRes.error,
    checkedAt: Date.now(),
  };
}

function sortAgents(list) {
  const rank = { outdated: 0, error: 1, "up-to-date": 2, ahead: 3, unknown: 4 };
  return [...list].sort((a, b) => {
    const ra = rank[a.status] ?? 5;
    const rb = rank[b.status] ?? 5;
    if (ra !== rb) return ra - rb;
    return a.name.localeCompare(b.name);
  });
}

function notifyNewUpdates(results) {
  const outdated = results.filter((a) => a.status === "outdated" && a.latest);
  if (!outdated.length) return;
  const prev = shared(NOTIFIED_KEY);
  const notified = prev && typeof prev === "object" && !Array.isArray(prev) ? { ...prev } : {};
  const fresh = outdated.filter((a) => notified[a.key] !== a.latest);
  if (!fresh.length) return;
  for (const a of fresh) notified[a.key] = a.latest;
  setShared(NOTIFIED_KEY, notified);

  const summary = fresh
    .slice(0, 3)
    .map((a) => `${a.name} ${a.current ?? "?"} → ${a.latest}`)
    .join(", ");
  const extra = fresh.length > 3 ? ` (+${fresh.length - 3} more)` : "";
  notify({
    title: fresh.length === 1 ? `${fresh[0].name} update available` : `${fresh.length} agent updates available`,
    body: `${summary}${extra}`,
    level: "info",
    timeout: 7000,
    action: { name: "mod.open", args: { name: "agent-updates" } },
  });
}

export async function checkAllAgents(cx, { silent = false } = {}) {
  if (LOCK.checking) return LOCK.checking;
  if (!silent) cachedShellPath = null;
  LOCK.lastAutoStart = Date.now();
  patchState({ checking: true, error: null });
  const task = (async () => {
    try {
      let list = [];
      try {
        list = await knownAgents({ on: null });
        setShared("new-menu.agents", { ...(shared("new-menu.agents") ?? {}), "": list });
      } catch {
        list = shared("new-menu.agents")?.[""] ?? [];
      }
      const installed = list.filter((a) => a.installed && a.run?.[0]);
      if (!installed.length) {
        patchState({ agents: [], checking: false, lastChecked: Date.now(), error: "No installed agents found" });
        return;
      }
      const probed = await Promise.all(installed.map((a) => probeAgent(a)));
      const agents = sortAgents(probed.filter(Boolean));
      patchState({ agents, checking: false, lastChecked: Date.now(), error: null, schemaVersion: SCHEMA_VERSION });
      if (!silent) notifyNewUpdates(agents);
      else notifyNewUpdates(agents);
    } catch (e) {
      patchState({ checking: false, error: String(e?.message ?? e) });
    } finally {
      LOCK.checking = null;
      cx?.notify?.();
    }
  })();
  LOCK.checking = task;
  cx?.notify?.();
  return task;
}

export function dismissError(key) {
  const cur = getState();
  const nextErrors = { ...cur.updateErrors };
  delete nextErrors[key];
  patchState({ updateErrors: nextErrors });
}

export function openUpgradeInTab(agent) {
  if (!agent?.upgradeCmd?.length) return;
  run("tab.new", { name: `Update ${agent.name}`, argv: agent.upgradeCmd });
}

function summarizeError(res) {
  const text = stripAnsi(`${res.stderr || ""}\n${res.stdout || ""}`).trim();
  if (!text) return `Exit code ${res.code}`;
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const tail = lines.slice(-3).join(" · ");
  return tail.length > 220 ? `${tail.slice(0, 217)}…` : tail;
}

export async function upgradeAgent(agent, cx, { quiet = false } = {}) {
  if (!agent?.key || !agent?.upgradeCmd?.length) return false;
  if (LOCK.updating.has(agent.key)) return false;

  LOCK.updating.add(agent.key);
  const cur = getState();
  const nextErrors = { ...cur.updateErrors };
  delete nextErrors[agent.key];
  patchState({
    updating: { ...cur.updating, [agent.key]: true },
    updateErrors: nextErrors,
  });
  cx?.notify?.();

  let ok = false;
  try {
    const [cmd, ...args] = agent.upgradeCmd;
    const res = await execWithPath(cmd, args, { timeout: 300_000 });
    if (res.code !== 0) {
      const message = summarizeError(res);
      const after = getState();
      patchState({
        updateErrors: { ...after.updateErrors, [agent.key]: { message, cmd: agent.upgradeLabel } },
      });
      if (!quiet) {
        notify({
          title: `Failed to update ${agent.name}`,
          body: message,
          level: "error",
          timeout: 8000,
          action: { name: "mod.open", args: { name: "agent-updates" } },
        });
      }
      return false;
    }

    // Re-probe this agent so we reflect the actual newly installed version.
    const refreshed = await probeAgent(agent, { includeLatest: true });
    const after = getState();
    const merged = refreshed
      ? sortAgents(after.agents.map((a) => (a.key === agent.key ? refreshed : a)))
      : after.agents;
    patchState({ agents: merged });

    if (refreshed?.status === "outdated") {
      const message = `Still at ${refreshed.current ?? "?"} after running ${agent.upgradeLabel}. Check duplicate installs or run in a tab.`;
      patchState({
        updateErrors: { ...getState().updateErrors, [agent.key]: { message, cmd: agent.upgradeLabel } },
      });
      if (!quiet) {
        notify({
          title: `${agent.name} still outdated`,
          body: message,
          level: "warning",
          timeout: 8000,
        });
      }
      return false;
    }

    // Clear notified entry if upgraded to latest.
    const prevNotified = shared(NOTIFIED_KEY);
    if (prevNotified && typeof prevNotified === "object" && agent.key in prevNotified) {
      const nextNotified = { ...prevNotified };
      delete nextNotified[agent.key];
      setShared(NOTIFIED_KEY, nextNotified);
    }

    ok = true;
    if (!quiet) {
      const verText = refreshed?.current ? `to ${refreshed.current}` : "successfully";
      notify({
        title: `${agent.name} updated`,
        body: `Updated ${verText}`,
        level: "success",
        timeout: 5000,
      });
    }
    return true;
  } catch (e) {
    const message = String(e?.message ?? e);
    const after = getState();
    patchState({
      updateErrors: { ...after.updateErrors, [agent.key]: { message, cmd: agent.upgradeLabel } },
    });
    if (!quiet) {
      notify({
        title: `Failed to update ${agent.name}`,
        body: message,
        level: "error",
        timeout: 8000,
      });
    }
    return false;
  } finally {
    LOCK.updating.delete(agent.key);
    const after = getState();
    const nextUpdating = { ...after.updating };
    delete nextUpdating[agent.key];
    patchState({ updating: nextUpdating });
    cx?.notify?.();
  }
}

export async function upgradeAllOutdated(cx) {
  const list = outdatedAgents();
  if (!list.length) return;
  let updated = 0;
  let failed = 0;
  for (const agent of list) {
    const ok = await upgradeAgent(agent, cx, { quiet: true });
    if (ok) updated++;
    else failed++;
  }
  if (failed === 0) {
    notify({
      title: `Updated ${updated} ${updated === 1 ? "agent" : "agents"}`,
      body: "All outdated agents are now up to date.",
      level: "success",
      timeout: 5000,
    });
  } else {
    notify({
      title: `Updated ${updated}, ${failed} failed`,
      body: "Open Agent Updates to inspect errors or run in a tab.",
      level: "warning",
      timeout: 8000,
      action: { name: "mod.open", args: { name: "agent-updates" } },
    });
  }
}
