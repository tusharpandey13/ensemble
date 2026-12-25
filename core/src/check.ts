// check(state, facts) -> Anomaly[]. Pure: `facts` carries now and file stats.
import { duplicateStarts } from "./lineage.ts";
import { isObj, isUntypedWait, parseTs, waitParts, waitFilePaths, waitPins } from "./events.ts";
import { isSeat, owedDueMs } from "./reduce.ts";
import type { State, Task } from "./reduce.ts";
import { goalCycles } from "./priority.ts";
import { alarmSet, wakesLastHour, WAKE_CAP_PER_HOUR, WAKE_DUE_MIN } from "./alarms.ts";
import { subNeglect } from "./tree.ts";
import type { Tree } from "./tree.ts";

/** `alarm`: a prioritizer alarm; it is reported first and never changes the exit code (only `error` does). */
export type Anomaly = { severity: "alarm" | "error" | "warn"; code: string; subject: string; detail: string };
export type Facts = {
  now: string; // ISO time with offset
  runMinutes?: number; // default 120
  files?: { [path: string]: number | null }; // mtime in ms, null when absent; keyed by the path as written in the wait
  pins?: { [step: string]: string[] } | null; // step -> sha256 of each pins-file row; null/absent: no pins file configured
  unsentMinutes?: number; // default 30
  pinsPath?: string; // the configured pins file, for the message when it cannot be read
  tauHours?: number; // the prioritizer's neglect time constant from the config
  prioritizer?: "off" | "warn" | "enforce"; // the ledger's setting; missing = warn. Off: no alarms
  since?: number; // ms of the previous check, when the caller knows it: a wake is due only if it fell after it
  tree?: Tree; // the sub-ledgers of this ledger's program goals, read by the caller
  remote?: { [ledger: string]: State | null }; // ledgers that item waits point at, by ENS_DIR; null when unreadable
  handoffs?: { [path: string]: number }; // handoff files found by the caller and their sizes in bytes
};

import { HANDOFF_CAP_BYTES } from "./handoff.ts";

const MIN = 60_000;
const OPEN_TASK = ["added", "ready", "running", "waiting"];

/** True when some waiting task has a pin wait (the caller then needs the pins file). */
export function needsPins(state: State): boolean {
  return Object.values(state.tasks).some((t) => t.state === "waiting" && waitPins(t.wait).length > 0);
}

/** File paths that file waits of waiting tasks point at (for the caller to stat). */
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
  if (typeof w.item === "string" && typeof w.ledger === "string") {
    // An item in another ledger: it holds once that ledger closed the item at or after this wait was written.
    const closed = parseTs(facts.remote?.[w.ledger]?.items[w.item]?.closedTs);
    const since = parseTs(t.waitTs);
    return closed !== null && since !== null && closed >= since;
  }
  if (typeof w.item === "string") return (state.marks.itemClosed[w.item] ?? 0) > after;
  if (typeof w.run === "string") return (state.marks.runEnd[w.run] ?? 0) > after;
  if (typeof w.pin === "string") {
    const shas = facts.pins?.[w.pin];
    if (!shas || shas.length === 0) return false;
    return typeof w.was === "string" ? shas[shas.length - 1] !== w.was : true; // the pins file gives the live row's sha (last)
  }
  if (typeof w.sitting_step === "string") return (state.marks.sittingStepDone[w.sitting_step] ?? 0) > after;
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
  let parts = waitParts(t.wait);
  // An owner wait beside an item wait is a label: the item decides.
  if (parts.some((w) => isObj(w) && typeof w.item === "string")) parts = parts.filter((w) => !(isObj(w) && typeof w.owner === "string"));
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
    if (t.state === "waiting") {
      for (const w of waitParts(t.wait)) {
        if (!isObj(w)) continue;
        if (typeof w.task === "string") out.push(w.task);
        // A pin or sitting-step wait follows the open task the ledger says produces it (an explicit `produces` link; no link, no edge).
        const want = typeof w.pin === "string" ? ["pin", w.pin] : typeof w.sitting_step === "string" ? ["sitting_step", w.sitting_step] : null;
        if (want) for (const p of Object.values(state.tasks)) if (p.id !== t.id && OPEN_TASK.includes(p.state) && p.produces?.[want[0]] === want[1]) out.push(p.id);
      }
    }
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

/** An open goal with no running/ready/waiting task and no sent owner item of its own. */
/** `strict`: the ledger enforces the prioritizer, so no sent owner item excuses a goal with no work. */
function stalledGoals(state: State, nowMs: number, strict: boolean, add: (s: Anomaly["severity"], c: string, subj: string, d: string) => void) {
  const moving = new Set<string>();
  const owned = new Set<string>();
  for (const t of Object.values(state.tasks)) {
    if (t.goal && !isSeat(t) && ["running", "ready", "waiting"].includes(t.state)) moving.add(t.goal);
  }
  for (const it of Object.values(state.items)) {
    if (strict) continue; // nothing waits on the owner once the prioritizer is in use: a goal with no work is stalled whatever is sent
    if (it.state !== "sent") continue; // an item not yet on a card is nobody's wait
    if (it.goal) owned.add(it.goal);
    const tg = it.task ? state.tasks[it.task]?.goal : undefined;
    if (tg) owned.add(tg);
  }
  for (const g of Object.values(state.goals)) {
    if (holdActive(state.holds.all, nowMs) || holdActive(state.holds[g.id], nowMs) || holdActive(state.holds[`goal:${g.id}`], nowMs)) continue; // an owner hold stops the work on purpose
    if (g.state === "open" && g.kind !== "program" && !moving.has(g.id) && !owned.has(g.id)) { // a program goal holds no tasks: program-unreadable and program-empty cover it
      add("error", "stalled-goal", g.id, strict ? "open goal with no running, ready or waiting task" : "open goal with no running, ready or waiting task and no sent owner item");
    }
  }
}

/** A hold counts only while now < its end. */
const holdActive = (h: { end?: string } | undefined, nowMs: number): boolean => {
  if (!h) return false;
  const end = parseTs(h.end);
  return end === null || nowMs < end;
};

const oneLine =(s: string) => s.replace(/\s+/g, " ").trim();

/** A wait on a task, item or run that does not exist, or that closed at or before the wait line, can never hold. */
function deadWaits(state: State, add: (s: Anomaly["severity"], c: string, subj: string, d: string) => void, facts: Facts) {
  for (const t of Object.values(state.tasks)) {
    if (t.state !== "waiting") continue;
    for (const w of waitParts(t.wait)) {
      if (!isObj(w)) continue;
      let why: string | null = null;
      if (typeof w.task === "string") why = deadReason(w.task, state.tasks[w.task] !== undefined, state.marks.taskDone[w.task], t.waitLine);
      else if (typeof w.item === "string" && typeof w.ledger === "string") {
        const r = facts.remote?.[w.ledger];
        if (r) { // an unreadable ledger is the tree's finding, not a dead wait
          const it = r.items[w.item];
          const closed = parseTs(it?.closedTs);
          const since = parseTs(t.waitTs);
          if (!it) why = `${w.item} is unknown in ${w.ledger}`;
          else if (closed !== null && since !== null && closed < since) why = `${w.item} was already closed in ${w.ledger} when the wait was recorded`;
        }
      }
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

type Add = (s: Anomaly["severity"], c: string, subj: string, d: string) => void;

function unsentItems(state: State, nowMs: number, limitMin: number, add: Add) {
  for (const it of Object.values(state.items)) {
    const at = parseTs(it.ts);
    if (it.state === "queued" && at !== null && nowMs - at > limitMin * MIN) add("error", "unsent-item", it.id, `queued ${Math.floor((nowMs - at) / MIN)} min and not sent (limit ${limitMin})`);
  }
}

/** A task with work for an agent: ready, added with its deps done, or waiting on something that is not a quiet owner/time/external wait. */
function idleWithWork(state: State, nowMs: number, add: Add) {
  const memo: { [id: string]: boolean | undefined } = Object.create(null);
  const busy = new Set<string>();
  const closed = ["done", "failed", "cancelled"];
  // quiet: nobody can do anything until the world changes (a sent item, a later time, a pin, file, note or sitting step, a task that is itself quiet)
  const quietLeaf = (w: unknown): boolean => {
    if (!isObj(w)) return false;
    if (typeof w.item === "string" && typeof w.ledger === "string") return true; // an item in the top ledger: the owner's tap, quiet here
    if (typeof w.item === "string") {
      const st = state.items[w.item]?.state;
      return st === "sent" || st === "queued"; // a queued item is the lead's to send: unsent-item reports it once it is older than its limit
    }
    if (typeof w.at === "string") { const ms = parseTs(w.at); return ms !== null && nowMs < ms; }
    if (typeof w.task === "string") { const x = state.tasks[w.task]; return x !== undefined && !closed.includes(x.state) && !hasWork(x.id); }
    if (typeof w.owner === "string") return false;
    return typeof w.pin === "string" || typeof w.sitting_step === "string" || typeof w.file === "string" || isObj(w.note);
  };
  const hasWork = (id: string): boolean => {
    if (memo[id] !== undefined) return memo[id] as boolean;
    if (busy.has(id)) return false; // a cycle is reported by wait-cycle
    busy.add(id);
    const t = state.tasks[id];
    let r = false;
    if (t && !isSeat(t)) {
      if (t.state === "ready") r = true;
      else if (t.state === "added") r = t.deps.every((d) => state.tasks[d]?.state === "done");
      else if (t.state === "waiting") {
        const parts = waitParts(t.wait);
        r = !parts.some(quietLeaf);
      }
    }
    busy.delete(id);
    memo[id] = r;
    return r;
  };
  if (Object.values(state.runs).some((r) => r.open && !isSeat(r))) return;
  if (holdActive(state.holds.all, nowMs)) return;
  const found = new Map<string, boolean>(); // goal -> reported as error
  for (const t of Object.values(state.tasks)) {
    if (!t.goal || found.get(t.goal) === true) continue;
    if (state.goals[t.goal]?.state !== "open" || holdActive(state.holds[t.goal], nowMs) || holdActive(state.holds[`goal:${t.goal}`], nowMs)) continue;
    // Work that rests only on legacy lines (no v) is a warning: nothing new as errors on a legacy ledger.
    if (hasWork(t.id) && (!t.legacy || !found.has(t.goal))) { found.set(t.goal, !t.legacy); add(t.legacy ? "warn" : "error", "idle-with-work", t.goal, `no run is open, but ${t.id} (${t.state}${t.state === "waiting" ? ` on ${describeWait(t.wait)}` : ""}) has work to do`); }
  }
}

/** A task family (by origin) past its cap_runs without a JudgeChose for each extra run. */
function budgetCaps(state: State, add: Add) {
  const root = (id: string): string => {
    const seen = new Set<string>();
    let cur = id;
    while (!seen.has(cur)) {
      seen.add(cur);
      const o = state.tasks[cur]?.origin;
      if (!o || !state.tasks[o]) break;
      cur = o;
    }
    return cur;
  };
  const fam: { [root: string]: { cap?: number; runs: number; judged: number } } = Object.create(null);
  const f = (id: string) => (fam[root(id)] ??= { runs: 0, judged: 0 });
  for (const t of Object.values(state.tasks)) {
    const x = f(t.id);
    if (t.capRuns !== undefined && (t.id === root(t.id) || x.cap === undefined)) x.cap = t.capRuns;
  }
  for (const r of Object.values(state.runs)) if (!isSeat(r)) f(r.task).runs++;
  for (const j of state.marks.judged) f(j.task).judged++;
  for (const [id, x] of Object.entries(fam)) {
    if (x.cap !== undefined && x.runs > x.cap + x.judged) add("error", "budget-cap", id, `${x.runs} runs against a cap of ${x.cap}${x.judged ? ` (+${x.judged} by JudgeChose)` : ""}; a run past the cap needs a JudgeChose`);
  }
}

const JUDGE_CAP = 3; // judge-due stops once a family has this many JudgeChose

/** judge-due (warn): a task family with 3 runs that did not end clean (not done, or verdict fail; review and critic runs skipped), or 2 runs ended `fail`, per JudgeChose so far (the next judge is due at 3 and 6 runs, or 2 and 4 fails). */
function judgeDue(state: State, add: Add) {
  const root = (id: string): string => {
    const seen = new Set<string>();
    let cur = id;
    while (!seen.has(cur)) {
      seen.add(cur);
      const o = state.tasks[cur]?.origin;
      if (!o || !state.tasks[o]) break;
      cur = o;
    }
    return cur;
  };
  const fam: { [root: string]: { runs: number; fails: number; judged: number } } = Object.create(null);
  const f = (id: string) => (fam[root(id)] ??= { runs: 0, fails: 0, judged: 0 });
  const failsByTask: { [task: string]: number } = Object.create(null);
  for (const r of Object.values(state.runs)) {
    if (isSeat(r)) continue;
    if (r.task_class === "review" || r.task_class === "critic") continue; // their rework is normal
    if (r.status !== "done" || r.verdict === "fail") f(r.task).runs++; // only runs that did not end clean count
    if (r.verdict === "fail") failsByTask[r.task] = (failsByTask[r.task] ?? 0) + 1;
  }
  for (const [t, n] of Object.entries(failsByTask)) f(t).fails += n;
  for (const j of state.marks.judged) f(j.task).judged++;
  for (const [id, x] of Object.entries(fam)) {
    if (x.judged >= JUDGE_CAP) continue;
    if (x.runs >= 3 * (x.judged + 1)) add("warn", "judge-due", id, `${x.runs} runs on this task family and ${x.judged} JudgeChose: ask a judge`);
    else if (x.fails >= 2 * (x.judged + 1)) add("warn", "judge-due", id, `${x.fails} runs ended fail and ${x.judged} JudgeChose: ask a judge`);
  }
}

/** Tree states, alarms and the wake-rate cap. */
function prioChecks(state: State, facts: Facts, add: Add) {
  const nowMs = parseTs(facts.now) ?? 0;
  const tree = facts.tree;
  if (tree) {
    const walk = (t: Tree, st: State, prefix: string) => {
      for (const sub of Object.values(t.subs)) {
        if (st.goals[sub.goal]?.state !== "open") continue;
        const name = `${prefix}${sub.goal}`;
        if (sub.status === "cycle") add("error", "ledger-cycle", name, `${sub.goal} points at a ledger that is already above it in the tree (${sub.ledger.slice(0, 80)}); a tree of ledgers has no cycle`);
        else if (sub.status === "depth") add("error", "ledger-depth", name, `${sub.goal}'s sub-ledger would be more than 3 ledgers deep (${sub.ledger.slice(0, 80)}); it is not read`);
        else if (sub.status === "ok" && sub.state) {
          if (subNeglect(sub, nowMs).eligible === 0) add("warn", "program-empty", name, `${sub.goal}'s sub-ledger has no open, unheld goal: close the program goal, or hold it with a why`);
          walk(sub.tree, sub.state, `${name}/`);
        }
      }
    };
    walk(tree, state, "");
  }
  const set = alarmSet(state, facts.now, { tauHours: facts.tauHours, tree, remote: facts.remote, prioritizer: facts.prioritizer, since: facts.since });
  // An open alarm is a standing fact, not an error: it is listed first and leaves the exit code alone. Only a wake that fell after the
  // previous check (or, with no previous check given, inside the last WAKE_DUE_MIN minutes) is reported as due.
  const dueFrom = facts.since ?? nowMs - WAKE_DUE_MIN * MIN;
  for (const a of set.alarms) {
    const due = a.wakes.filter((w) => w.ms > dueFrom && w.ms <= nowMs);
    const woken = due.length > 0 ? `; wake due: ${due.map((w) => `${w.who} at ${w.at}`).join(", ")}` : "";
    add(a.code === "program-unreadable" ? "error" : "alarm", a.code, a.subject, `${a.detail}${woken}`);
  }
  for (const [g, ws] of Object.entries(wakesLastHour(set.alarms, nowMs))) {
    if (ws.length > WAKE_CAP_PER_HOUR) add("alarm", "wake-rate", g, `${ws.length} wakes for ${g} in the last hour (limit ${WAKE_CAP_PER_HOUR}): the alarms are storming`);
  }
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
  try { deadWaits(state, add, facts); } catch (e) { add("error", "check-failed", "dead-wait", String((e as Error)?.message ?? e).slice(0, 100)); }
  try {
    for (const c of cycles(state)) add("error", "wait-cycle", c.join(","), `cycle of ${c.length} task${c.length === 1 ? "" : "s"}`);
  } catch (e) { add("error", "check-failed", "wait-cycle", String((e as Error)?.message ?? e).slice(0, 100)); }

  let anyOpen = false;
  for (const r of Object.values(state.runs)) {
    if (!r.open || isSeat(r)) continue;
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
  const enforced = state.prio.used && facts.prioritizer === "enforce";
  stalledGoals(state, nowMs, enforced, add);
  for (const h of Object.values(state.holds)) {
    const end = parseTs(h.end);
    if (end !== null && nowMs >= end) add("warn", "expired-hold", h.scope, `hold ended ${Math.floor((nowMs - end) / MIN)} min ago and no HoldEnded was written; it no longer suppresses checks`);
  }
  const guard = (name: string, fn: () => void) => { try { fn(); } catch (e) { add("error", "check-failed", name, String((e as Error)?.message ?? e).slice(0, 100)); } };
  guard("unsent-item", () => unsentItems(state, nowMs, facts.unsentMinutes ?? 30, add));
  guard("idle-with-work", () => idleWithWork(state, nowMs, add));
  guard("budget-cap", () => budgetCaps(state, add));
  guard("judge-due", () => judgeDue(state, add));
  if (state.prio.used && facts.prioritizer !== "off") guard("goal-cycle", () => { for (const c of goalCycles(state)) add(enforced ? "error" : "warn", "goal-cycle", c.join(" -> "), "goals serve or block each other in a cycle; no goal can rank through it. Break one serves, wait or dep"); });
  if ((state.prio.used && facts.prioritizer !== "off") || facts.tree) guard("prioritizer", () => prioChecks(state, facts, add));
  if (!facts.pins && needsPins(state)) add("error", "check-failed", "pin-wait", facts.pinsPath ? `a task waits on a pin but the pins file ${facts.pinsPath} is not a readable regular file` : "a task waits on a pin but ens.config.json has no readable pins file");
  guard("duplicate-lineage", () => { for (const x of duplicateStarts(state.lineages)) add("error", "duplicate-lineage", `${x.lineage}#${x.n}`, `instance #${x.n} started while #${x.n - 1} has no InstanceEnded: two open instances of one lineage`); });
  for (const t of state.tamper) add("error", "ledger-tampered", `line:${t.line}`, `${t.kind}: ${t.detail}. Find the cause, recover what was lost, then append TamperAcknowledged {cause, recovered}`);
  for (const n of state.bypass) add("error", "bypass", `line:${n}`, "line without v after the tool took over the ledger");
  for (const b of state.bad) add(b.legacy ? "warn" : "error", "bad-line", `line:${b.line}`, b.reason);
  for (const t of Object.values(state.tasks)) {
    if (t.state === "waiting" && isUntypedWait(t.wait)) add("warn", "untyped-wait", t.id, `wait ${describeWait(t.wait)} is not typed`);
  }
  for (const it of Object.values(state.items)) {
    const sent = parseTs(it.sentTs);
    if (it.state === "sent" && sent !== null && nowMs - sent > 24 * 60 * MIN) add("warn", "old-item", it.id, `sent ${Math.floor((nowMs - sent) / (60 * MIN))} h ago, still open`);
  }
  for (const o of Object.values(state.owed)) {
    const due = owedDueMs(o);
    if (o.open && due !== null && nowMs > due) add("warn", "owed-overdue", o.msg, `${o.to} owes ${o.from} an answer to a ${o.kind} ("${o.what.slice(0, 60)}"), ${Math.floor((nowMs - due) / MIN)} min past due`);
  }
  for (const b of state.backwards) add("warn", "time-backwards", `line:${b.line}`, `${b.ts} is earlier than the line before (${b.prev})`);

  for (const [p, n] of Object.entries(facts.handoffs ?? {})) {
    if (n > HANDOFF_CAP_BYTES) add("warn", "handoff_size", p, `${n} bytes, over the ${HANDOFF_CAP_BYTES} byte cap (about 5,000 tokens): cut it to the current state`);
  }

  const rankOf = (v: Anomaly["severity"]) => (v === "alarm" ? 0 : v === "error" ? 1 : 2);
  return out.sort((a, b) => rankOf(a.severity) - rankOf(b.severity));
}
