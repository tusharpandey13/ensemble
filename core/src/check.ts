// check(state, facts) -> Anomaly[]. Pure: `facts` carries now and file stats.
import { isObj, isUntypedWait, parseTs, waitParts, waitFilePaths } from "./events.ts";
import type { State, Task } from "./reduce.ts";

export type Anomaly = { severity: "error" | "warn"; code: string; subject: string; detail: string };
export type Facts = {
  now: string; // ISO time with offset
  runMinutes?: number; // default 120
  files?: { [relPath: string]: number | null }; // mtime in ms, null when absent
};

const MIN = 60_000;
const OPEN_TASK = ["added", "ready", "running", "waiting"];

/** Relative file paths that file waits of waiting tasks point at (for the caller to stat). */
export function filesToStat(state: State): string[] {
  const out = new Set<string>();
  for (const t of Object.values(state.tasks)) {
    if (t.state === "waiting") for (const p of waitFilePaths(t.wait)) out.add(p);
  }
  return [...out];
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Does a single wait hold now? */
function leafHolds(w: unknown, t: Task, state: State, nowMs: number, facts: Facts): boolean {
  if (!isObj(w)) return false;
  const after = t.waitLine;
  if (typeof w.task === "string") return (state.marks.taskDone[w.task] ?? 0) > after;
  if (typeof w.item === "string") return (state.marks.itemClosed[w.item] ?? 0) > after;
  if (typeof w.run === "string") return (state.marks.runEnd[w.run] ?? 0) > after;
  if (typeof w.at === "string") { const ms = parseTs(w.at); return ms !== null && nowMs >= ms; }
  if (typeof w.file === "string") {
    const m = facts.files?.[w.file];
    const since = parseTs(t.waitTs);
    // waitTs has whole-second precision: only a change from the next whole second on counts.
    return typeof m === "number" && since !== null && m >= since + 1000;
  }
  if (isObj(w.note)) {
    const want = Object.entries(w.note);
    return state.marks.notes.some((n) => n.line > after && want.every(([k, v]) => Object.hasOwn(n.d, k) && sameValue(n.d[k], v)));
  }
  return false; // owner and anything untyped never hold by themselves
}

/** A wait (or array of waits, all must hold) holds for task t. */
export function waitHolds(t: Task, state: State, facts: Facts): boolean {
  if (t.wait === null || t.wait === undefined) return false;
  const nowMs = parseTs(facts.now) ?? 0;
  const parts = waitParts(t.wait);
  return parts.length > 0 && parts.every((w) => leafHolds(w, t, state, nowMs, facts));
}

export function describeWait(on: unknown): string {
  return waitParts(on).map((w) => {
    if (!isObj(w)) return `?${String(w)}`;
    const k = Object.keys(w)[0];
    const v = w[k];
    return `${k}:${k === "note" && isObj(v) ? String(v.kind) : String(v)}`;
  }).join("+");
}

function cycles(state: State): string[][] {
  const edges: { [k: string]: string[] } = Object.create(null);
  for (const t of Object.values(state.tasks)) {
    if (!OPEN_TASK.includes(t.state)) continue;
    const out: string[] = [...t.deps];
    if (t.state === "waiting") for (const w of waitParts(t.wait)) if (isObj(w) && typeof w.task === "string") out.push(w.task);
    edges[t.id] = out;
  }
  // Tarjan SCC with an explicit stack: a long chain of tasks must not exhaust the call stack.
  let idx = 0;
  const index: { [k: string]: number } = Object.create(null);
  const low: { [k: string]: number } = Object.create(null);
  const on: { [k: string]: boolean } = Object.create(null);
  const stack: string[] = [];
  const found: string[][] = [];
  for (const root of Object.keys(edges)) {
    if (root in index) continue;
    const work: { v: string; i: number }[] = [{ v: root, i: 0 }];
    index[root] = low[root] = idx++;
    stack.push(root); on[root] = true;
    while (work.length > 0) {
      const f = work[work.length - 1];
      const v = f.v;
      const outs = edges[v] ?? [];
      if (f.i < outs.length) {
        const w = outs[f.i++];
        if (!(w in edges)) continue;
        if (!(w in index)) {
          index[w] = low[w] = idx++;
          stack.push(w); on[w] = true;
          work.push({ v: w, i: 0 });
        } else if (on[w]) low[v] = Math.min(low[v], index[w]);
        continue;
      }
      work.pop();
      if (work.length > 0) { const p = work[work.length - 1].v; low[p] = Math.min(low[p], low[v]); }
      if (low[v] === index[v]) {
        const comp: string[] = [];
        let w: string;
        do { w = stack.pop() as string; on[w] = false; comp.push(w); } while (w !== v);
        if (comp.length > 1 || outs.includes(v)) found.push(comp.reverse());
      }
    }
  }
  return found;
}

/** An open goal with no running/ready/waiting task and no open owner item of its own. */
function stalledGoals(state: State, add: (s: Anomaly["severity"], c: string, subj: string, d: string) => void) {
  const moving = new Set<string>();
  const owned = new Set<string>();
  for (const t of Object.values(state.tasks)) {
    if (t.goal && ["running", "ready", "waiting"].includes(t.state)) moving.add(t.goal);
  }
  for (const it of Object.values(state.items)) {
    if (it.state !== "queued" && it.state !== "sent") continue;
    if (it.goal) owned.add(it.goal);
    const tg = it.task ? state.tasks[it.task]?.goal : undefined;
    if (tg) owned.add(tg);
  }
  for (const g of Object.values(state.goals)) {
    if (state.holds.all || state.holds[g.id]) continue; // an owner hold stops the work on purpose
    if (g.state === "open" && !moving.has(g.id) && !owned.has(g.id)) {
      add("error", "stalled-goal", g.id, "open goal with no running, ready or waiting task and no open owner item");
    }
  }
}

const oneLine =(s: string) => s.replace(/\s+/g, " ").trim();

/** A wait on a task, item or run that does not exist, or that closed at or before the wait line, can never hold. */
function deadWaits(state: State, add: (s: Anomaly["severity"], c: string, subj: string, d: string) => void) {
  for (const t of Object.values(state.tasks)) {
    if (t.state !== "waiting") continue;
    for (const w of waitParts(t.wait)) {
      if (!isObj(w)) continue;
      let why: string | null = null;
      if (typeof w.task === "string") why = deadReason(w.task, state.tasks[w.task] !== undefined, state.marks.taskDone[w.task], t.waitLine);
      else if (typeof w.item === "string") why = deadReason(w.item, state.items[w.item] !== undefined, state.marks.itemClosed[w.item], t.waitLine);
      else if (typeof w.run === "string") why = deadReason(w.run, state.runs[w.run] !== undefined, state.marks.runEnd[w.run], t.waitLine);
      if (why) add("error", "dead-wait", t.id, `wait ${describeWait(t.wait)} can never hold: ${why}`);
    }
  }
}
function deadReason(id: string, known: boolean, closedLine: number | undefined, waitLine: number): string | null {
  if (!known) return `${id} is unknown`;
  if (closedLine !== undefined && closedLine < waitLine) return `${id} was already closed when the wait was recorded`;
  return null;
}

export function check(state: State, facts: Facts): Anomaly[] {
  const out: Anomaly[] = [];
  const add = (severity: Anomaly["severity"], code: string, subject: string, detail: string) =>
    out.push({ severity, code, subject: subject.replace(/\s+/g, "_"), detail: oneLine(detail) });
  const nowMs = parseTs(facts.now) ?? 0;
  const runMin = facts.runMinutes ?? 120;

  for (const t of Object.values(state.tasks)) {
    if (t.state !== "waiting") continue;
    if (waitHolds(t, state, facts)) add("error", "cleared-wait", t.id, `wait ${describeWait(t.wait)} holds but the task is still waiting`);
  }
  try { deadWaits(state, add); } catch (e) { add("error", "check-failed", "dead-wait", String((e as Error)?.message ?? e).slice(0, 100)); }
  try {
    for (const c of cycles(state)) add("error", "wait-cycle", c.join(","), `cycle of ${c.length} task${c.length === 1 ? "" : "s"}`);
  } catch (e) { add("error", "check-failed", "wait-cycle", String((e as Error)?.message ?? e).slice(0, 100)); }

  let anyOpen = false;
  for (const r of Object.values(state.runs)) {
    if (!r.open) continue;
    anyOpen = true;
    const limit = r.budget_min ?? runMin;
    const start = parseTs(r.ts);
    if (start !== null && nowMs - start > limit * MIN) {
      add("error", "open-run", r.key, `open ${Math.floor((nowMs - start) / MIN)} min, limit ${limit}`);
    }
  }
  for (const c of state.commands) {
    const at = parseTs(c.ts);
    if (c.pending && at !== null && nowMs - at > 10 * MIN) add("error", "pending-cmd", `${c.ev}@${c.ts}`, `pending ${Math.floor((nowMs - at) / MIN)} min`);
  }
  if (anyOpen) {
    const last = parseTs(state.backend.lastTs);
    if (last === null || nowMs - last > 40 * MIN) {
      add("error", "stale-backend", "backend", last === null ? "a run is open and the backend never wrote" : `a run is open and the backend's last line is ${Math.floor((nowMs - last) / MIN)} min old`);
    }
  }
  stalledGoals(state, add);
  for (const n of state.bypass) add("error", "bypass", `line:${n}`, "line without v after the tool took over the ledger");
  for (const b of state.bad) add(b.legacy ? "warn" : "error", "bad-line", `line:${b.line}`, b.reason);
  for (const t of Object.values(state.tasks)) {
    if (t.state === "waiting" && isUntypedWait(t.wait)) add("warn", "untyped-wait", t.id, `wait ${describeWait(t.wait)} is not typed`);
  }
  for (const it of Object.values(state.items)) {
    const sent = parseTs(it.sentTs);
    if (it.state === "sent" && sent !== null && nowMs - sent > 24 * 60 * MIN) add("warn", "old-item", it.id, `sent ${Math.floor((nowMs - sent) / (60 * MIN))} h ago, still open`);
  }
  for (const b of state.backwards) add("warn", "time-backwards", `line:${b.line}`, `${b.ts} is earlier than the line before (${b.prev})`);

  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1));
}
