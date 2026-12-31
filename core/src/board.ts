// board(state, anomalies, now) -> string. Pure. GitHub-flavoured Markdown, also fine in a terminal.
import { parseTs } from "./events.ts";
import { cmdExpired, describeWait } from "./check.ts";
import type { Anomaly } from "./check.ts";
import { isSeat } from "./reduce.ts";
import type { State } from "./reduce.ts";
import { score } from "./priority.ts";
import { neglectOverrides } from "./tree.ts";
import type { Tree } from "./tree.ts";

const MAXROW = 140;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** One line of free text made safe for Markdown: whitespace collapsed, markup characters escaped, long text cut. */
function md(s: unknown): string {
  const flat = String(s ?? "").replace(/\s+/g, " ").trim();
  const chars = [...flat];
  const cut = chars.length > MAXROW ? chars.slice(0, MAXROW - 1).join("") + "…" : flat;
  return cut.replace(/[\\`*_{}\[\]<>#|~]/g, "\\$&");
}

/** A goal's display name: the text before the first ": " when that comes within 60 characters (the title), else the whole text. */
function goalName(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const i = flat.indexOf(": ");
  return i > 0 && i <= 60 ? flat.slice(0, i) : flat;
}

/** The goal's name: from its GoalAdded text, else from the CmdGoal it settles; empty when neither exists (the id is shown). */
function named(g: { text?: string; cmdText?: string }): string {
  const t = g.text ?? g.cmdText;
  return t ? goalName(t) : "";
}

/** `now` is an ISO time with offset; local date and time are read from its own text. */
function asOf(now: string): string {
  const m = /^\d{4}-(\d\d)-(\d\d)T(\d\d:\d\d)/.exec(now);
  return m ? `${m[2]}-${MON[Number(m[1]) - 1] ?? m[1]} ${m[3]}` : now;
}

/**
 * `enforced`: the ledger's prioritizer setting is "enforce"; only then does an item with no class stop showing under WAITING ON YOU.
 * `tree`: the sub-ledgers the caller already read (append reads them for check), so a program goal is scored from its sub-ledger's neglect.
 * `opts.cmdExpiryH`: as in check, so an expired CmdGoal is no longer listed as asked. `opts.maxWorkers`: the host's limit, shown on RUNNING.
 * Rule: every section is a `##` heading followed by list items; an empty section has the single item "none".
 */
export function board(state: State, anomalies: Anomaly[], now: string, enforced = false, tree?: Tree, tauHours?: number, opts: { cmdExpiryH?: number; maxWorkers?: number | null } = {}): string {
  const nowMs = parseTs(now) ?? 0;
  const out: string[] = [];
  const section = (title: string, rows: string[]) => {
    out.push("", `## ${title}`, "");
    if (rows.length === 0) out.push("- none");
    for (const r of rows) out.push(`- ${r}`);
  };

  out.push(`As of ${asOf(now)}`);

  const errors = anomalies.filter((a) => a.severity === "error");
  section("CHECK", errors.length === 0
    ? ["clean"]
    : [`${errors.length} error${errors.length === 1 ? "" : "s"}`, ...errors.slice(0, 3).map((a) => `${md(a.code)} ${md(a.subject)}`)]);

  // GOALS: open goals in rank order (best first, as `ens rank` computes it): name (id), score (r_eff), hours since its last milestone or since it was added, owner.
  const rk = score(state, now, { tauHours, tree, neglectHours: tree ? neglectOverrides(state, tree, nowMs) : undefined });
  const rank = new Map(rk.ranked.map((r, i) => [r.goal, { i, s: r }]));
  const open = Object.values(state.goals).filter((g) => g.state === "open").sort((a, b) => (rank.get(a.id)?.i ?? 1e9) - (rank.get(b.id)?.i ?? 1e9));
  // A goal that was asked (CmdGoal) and that no GoalAdded has accepted follows the open ones, oldest first.
  const asked = state.commands.filter((c) => c.ev === "CmdGoal" && c.pending && !c.accepted && !cmdExpired(c, nowMs, opts.cmdExpiryH)).map((c) => {
    const at = parseTs(c.ts);
    const name = goalName(String(c.d.text ?? ""));
    return `**${md(name || "CmdGoal")}** · asked, not accepted · ${at === null ? "?" : Math.max(0, Math.floor((nowMs - at) / 60000))} min ago · for backend to accept`;
  });
  section("GOALS", open.map((g) => {
    const sc = rank.get(g.id)?.s;
    const hours = (ts: string) => { const t = parseTs(ts); return t === null ? "?" : String(Math.max(0, Math.floor((nowMs - t) / 3_600_000))); };
    const ms = [state.prio.lastReached[g.id], state.prio.noteReached[g.id]].filter((x): x is string => !!x).sort((a, b) => (parseTs(a) ?? 0) - (parseTs(b) ?? 0)).pop();
    const since = ms ? `${hours(ms)} h since last milestone` : `${hours(g.opened ?? g.ts)} h since added`;
    const name = named(g) ? `**${md(named(g))}** (${md(g.id)})` : `**${md(g.id)}**`;
    const sco = sc ? `score ${(Math.round(sc.r_eff * 10) / 10).toFixed(1)}` : "score none (held)";
    return `${name} · ${sco} · ${since} · owner ${md(state.prio.owners[g.id]?.agent ?? "backend")}${g.kind === "program" ? " · program" : ""}`;
  }).concat(asked));

  // Under "enforce" only items with a class wait on the owner; otherwise every open item shows as it always did.
  section("WAITING ON YOU", Object.values(state.items)
    .filter((i) => (i.state === "queued" || i.state === "sent") && (!(enforced && state.prio.used) || i.class !== undefined))
    .map((i) => `${md(i.title ?? "")} (${md(i.id)})${i.minutes !== undefined ? ` · ${i.minutes} min` : ""}`));

  // Decided for you: the backend took these under an owner rule. Never shown as the owner's answers.
  section("DECIDED FOR YOU", Object.values(state.items)
    .filter((i) => {
      const at = parseTs(i.decision?.ts);
      return i.state === "decided" && at !== null && nowMs - at <= 24 * 3_600_000;
    })
    .map((i) => `${md(i.title ?? "")} (${md(i.id)}) · chose ${md(i.decision?.choice ?? "")}`)
    .concat(state.defaults.filter((x) => { const at = parseTs(x.ts); return at !== null && nowMs - at <= 24 * 3_600_000; }).map((x) => `default taken: ${md(x.choice)}${x.why ? ` (${md(x.why)})` : ""}`)));

  const running = Object.values(state.runs).filter((r) => r.open);
  // Only agent runs count against the limit: a seat, an owner tap, a job or a sitting is not a worker.
  const workers = running.filter((r) => r.runner === undefined || r.runner === "agent").length;
  section(opts.maxWorkers ? `RUNNING ${workers} of ${opts.maxWorkers}` : "RUNNING", running.map((r) => {
    if (isSeat(r)) return `${md(r.key)} · seat`;
    const t = parseTs(r.ts);
    return `${md(r.key)} · running ${t === null ? "?" : Math.max(0, Math.floor((nowMs - t) / 60000))} min`;
  }));

  section("WAITING", Object.values(state.tasks).filter((t) => t.state === "waiting").map((t) => `${md(t.id)} · waiting on ${md(describeWait(t.wait))}`));

  section("HELD", Object.values(state.holds).map((h) => `${md(h.scope)}${h.end ? ` · held until ${md(h.end)}` : " · held until released"}`));

  // LATE: runs over budget, commands stuck, items unanswered for a day.
  const late = new Set(["open-run", "pending-cmd", "old-item", "unsent-item","budget-cap", "no-outcome", "top-share", "owner-order", "lowered-under-alarm", "owner-tap", "program-unreadable", "wake-rate"]);
  section("LATE", anomalies.filter((a) => late.has(a.code)).map((a) => `${md(a.code)} · ${md(a.subject)}`));

  const day = now.slice(0, 10);
  const today: string[] = [];
  for (const t of Object.values(state.tasks)) {
    if ((t.state === "done" || t.state === "failed") && t.ts.slice(0, 10) === day) today.push(`task ${md(t.id)} ${t.state}`);
  }
  for (const g of Object.values(state.goals)) {
    if (g.state !== "open" && g.ts.slice(0, 10) === day) today.push(`goal ${named(g) ? `${md(named(g))} (${md(g.id)})` : md(g.id)} ${g.state}`);
  }
  section("TODAY", today);

  return out.join("\n") + "\n";
}
