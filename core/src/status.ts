// status(state, anomalies, now, ranking) -> a compact object, statusText(obj) -> at most about 20 lines. Pure.
// Reuses the ledger folding (State), `check` anomalies and the prioritizer ranking; it reads nothing itself.
import { parseTs } from "./events.ts";
import { isSeat } from "./reduce.ts";
import type { State } from "./reduce.ts";
import type { Anomaly } from "./check.ts";
import type { Ranking } from "./priority.ts";

const MAX_GOALS = 6, MAX_RUNS = 4, MAX_ITEMS = 3, MAX_HOLDS = 3;

export type GoalRow = { id: string; rank: number | null; open: number; running: number; waiting: number; done: number };
export type RunRow = { key: string; agent: string; minutes: number | null };
export type Status = {
  now: string;
  goals: GoalRow[];
  runs: RunRow[];
  items: string[];
  holds: string[];
  check_errors: number;
  handoff_over_cap: number;
  last_outcome_hours: number | null;
};

const flat = (s: unknown, n = 24) => String(s ?? "").replace(/\s+/g, "_").slice(0, n);

export function status(state: State, anomalies: Anomaly[], now: string, rk: Ranking): Status {
  const nowMs = parseTs(now) ?? 0;
  const rankOf = new Map(rk.ranked.map((r, i) => [r.goal, i + 1]));
  const goals: GoalRow[] = Object.values(state.goals)
    .filter((g) => g.state === "open")
    .map((g) => {
      const row: GoalRow = { id: g.id, rank: rankOf.get(g.id) ?? null, open: 0, running: 0, waiting: 0, done: 0 };
      for (const t of Object.values(state.tasks)) {
        if (t.goal !== g.id) continue;
        if (t.state === "added" || t.state === "ready") row.open++;
        else if (t.state === "running") row.running++;
        else if (t.state === "waiting") row.waiting++;
        else if (t.state === "done") row.done++;
      }
      return row;
    })
    .sort((a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9));
  const runs: RunRow[] = Object.values(state.runs)
    .filter((r) => r.open && !isSeat(r))
    .map((r) => { const t = parseTs(r.ts); return { key: r.key, agent: r.agent ?? "-", minutes: t === null ? null : Math.max(0, Math.floor((nowMs - t) / 60000)) }; });
  const items = Object.values(state.items).filter((i) => i.state === "queued" || i.state === "sent").map((i) => i.id);
  const holds = Object.values(state.holds).map((h) => h.scope);
  const times = [...Object.values(state.prio.lastReached), ...Object.values(state.prio.noteReached)].map((t) => parseTs(t)).filter((t): t is number => t !== null);
  const last = times.length ? Math.max(...times) : null;
  return {
    now, goals, runs, items, holds,
    check_errors: anomalies.filter((a) => a.severity === "error").length,
    handoff_over_cap: anomalies.filter((a) => a.code === "handoff_size").length,
    last_outcome_hours: last === null ? null : Math.max(0, Math.floor((nowMs - last) / 3_600_000)),
  };
}

const more = (n: number) => `+${n} more`;

/** Fixed columns, no prose. Worst case: 1 + (1+6+1) + (1+4+1) + 1 + 1 + 1 + 1 = 19 lines. */
export function statusText(s: Status): string {
  const o: string[] = [];
  o.push(`ens status ${s.now}`);
  o.push(`GOAL                     RANK OPEN RUN WAIT DONE`);
  for (const g of s.goals.slice(0, MAX_GOALS)) o.push(`${flat(g.id).padEnd(24)} ${String(g.rank ?? "-").padStart(4)} ${String(g.open).padStart(4)} ${String(g.running).padStart(3)} ${String(g.waiting).padStart(4)} ${String(g.done).padStart(4)}`);
  if (s.goals.length === 0) o.push("none");
  if (s.goals.length > MAX_GOALS) o.push(more(s.goals.length - MAX_GOALS));
  o.push(`RUNS ${s.runs.length}   (task/run agent minutes)`);
  for (const r of s.runs.slice(0, MAX_RUNS)) o.push(`${flat(r.key, 30).padEnd(30)} ${flat(r.agent, 8).padEnd(8)} ${r.minutes ?? "?"}`);
  if (s.runs.length > MAX_RUNS) o.push(more(s.runs.length - MAX_RUNS));
  const list = (xs: string[], n: number) => (xs.length === 0 ? "none" : xs.slice(0, n).map((x) => flat(x, 20)).join(",") + (xs.length > n ? ` ${more(xs.length - n)}` : ""));
  o.push(`OWNER_ITEMS ${s.items.length} ${list(s.items, MAX_ITEMS)}`);
  o.push(`HOLDS ${s.holds.length} ${list(s.holds, MAX_HOLDS)}`);
  o.push(`CHECK_ERRORS ${s.check_errors}   HANDOFF_OVER_CAP ${s.handoff_over_cap}`);
  o.push(`LAST_OUTCOME ${s.last_outcome_hours === null ? "never" : `${s.last_outcome_hours}h ago`}`);
  return o.join("\n") + "\n";
}
