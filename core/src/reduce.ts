// reduce(lines) -> State. Pure: no clock, no I/O.
import { isObj, isSeat, legacyIds, parseTs, sideOf, tooDeep, validateLine, EVENTS } from "./events.ts";
import type { Obj } from "./events.ts";

/** The agent uuid of a goal owner: the typed `agent_id`; for older lines without it, the first full, word-bounded uuid written in `note`. */
function ownerUuid(d: Record<string, unknown>): { agent_id?: string } {
  const id = typeof d.agent_id === "string" ? d.agent_id : typeof d.note === "string" ? d.note.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i)?.[0] : undefined;
  return id ? { agent_id: id } : {};
}

type Dict<T> = { [k: string]: T };
const dict = <T>(): Dict<T> => Object.create(null);

export type BadLine = { line: number; reason: string; legacy: boolean };
export type Goal = { id: string; state: string; text?: string; rank?: number; ts: string; opened?: string; kind?: string; serves?: string[]; ledger?: string; ownerRank?: number; cmdText?: string };
/** A PrioritySet (or its owner-facing fields) as written, in ledger order. Only lines that carry rate or profile. */
export type PrioSet = { goal: string; line: number; ts: string; rate?: number; profile?: string; date?: string; subOrder?: string[]; why?: string; cmdTs?: string };
export type Milestone = { id: string; goal: string; outcome?: string; check?: string; ts: string; line: number; reached?: { ts: string; line: number; evidence?: string } };
export type Review = { goal: string; outcome: string; ts: string; line: number; why?: string };
/** A goal shelved: held, cancelled, or done without its final milestone. `hold` is recorded for a HoldSet scoped to the goal id. */
export type Shelved = { goal: string; ts: string; line: number; how: "hold" | "cancel" | "done-without-milestone"; owner?: boolean }; // owner: the command that settled it carries owner_words
/** A rate lowered by a PrioritySet. */
export type Lowered = { goal: string; ts: string; line: number; from: number; to: number; owner?: boolean };
export type Prio = {
  sets: PrioSet[];
  reachedAt: Dict<string[]>; // goal -> ts of every MilestoneReached, in ledger order
  shelved: Shelved[];
  lowered: Lowered[];
  milestones: Dict<Milestone[]>; // goal -> milestones in first-set order
  lastReached: Dict<string>; // goal -> ts of its latest MilestoneReached
  noteReached: Dict<string>; // goal -> ts of its latest Note {"kind":"milestone-reached","goal":...}; the board reads it, ranking does not
  owners: Dict<{ agent: string; agent_id?: string; ts: string; line: number }>; // goal -> latest GoalOwnerSet
  reviews: Review[];
  used: boolean; // any prioritizer field or event is in the ledger
};
export type Task = {
  id: string; goal?: string; state: string; title?: string; rank?: number;
  deps: string[]; owned_paths: string[]; items: string[];
  wait: unknown; waitTs: string | null; waitLine: number; ts: string;
  produces?: Obj; origin?: string; capRuns?: number;
  retires?: string[] | string; addedTs?: string; // retires: the TaskAdded field, ids or "none: <reason>"
  legacy?: boolean; // the line that last set the task's state had no v
  runLine?: number; // line of the latest TaskStarted
  runner?: string; // runner of the latest TaskStarted
};
export type Run = {
  key: string; task: string; run: string; open: boolean; ts: string; line?: number; // line: the TaskStarted line
  agent?: string; budget_min?: number; endTs?: string; endEv?: string; status?: string;
  exit?: number; tests?: { passed: number; failed: number }; cost?: number;
  task_class?: string; model?: string; effort?: string; skill?: string; brief?: string; skill_hash?: string; brief_hash?: string; // from TaskStarted
  runner?: string; // TaskStarted: agent (default), owner, job, sitting, backend or seat
  verdict?: string; // RunEnded: pass|pass_with_fixes|fail|na (critic or judge runs)
  note?: string; // RunEnded or RunLost: the free-text note (a seat relabel ends with note "relabelled")
  prevAgent?: string; // seat TaskStarted: the agent of the latest earlier run of the same task
  model_reason?: string; // TaskStarted: why a limited class runs on opus
  session?: string; api_ms?: number; tokens?: Obj; lines?: Obj; cost_missing?: boolean; cost_partial?: boolean; session_shared?: boolean; // from RunEnded
};
export type Item = {
  id: string; state: string; ts: string; kind?: string; title?: string; place?: string;
  minutes?: number; goal?: string; task?: string; sentTs?: string;
  class?: string; forLedger?: string; check?: string; command?: string; closedTs?: string; v?: boolean; // v: queued on a line the tool wrote
  decision?: { choice: string; rule: string; ts: string };
};
/** A default taken for the owner: a decision Note with basis "recommended" (or the alias Note kind default-taken). */
export type Default = { ts: string; choice: string; why?: string; title?: string };
export type Hold = { scope: string; end?: string; ts: string; line: number };
export type Command = { ts: string; ev: string; d: Obj; pending: boolean; line: number };
/** A bus request or go the receiver owes an answer to; open until a Settled names its msg. */
export type Owed = { msg: string; from: string; to: string; kind: string; what: string; goal?: string; task?: string; due?: string; ts: string; line: number; open: boolean; settledBy?: string; outcome?: string; live?: boolean; failed?: boolean };
export type State = {
  lines: number;
  owed: Dict<Owed>; // keyed by bus msg id
  settledBy: Dict<string>; // reply bus id -> the Owed msg it settled (or "" when it settled nothing in the ledger)
  goals: Dict<Goal>;
  tasks: Dict<Task>;
  runs: Dict<Run>;
  items: Dict<Item>;
  holds: Dict<Hold>;
  commands: Command[];
  defaults: Default[];
  priority: string | null;
  prio: Prio;
  backend: { lastTs: string | null; lastTickTs: string | null };
  bad: BadLine[];
  bypass: number[];
  lineages: Dict<{ started: number[]; ended: number[] }>; // lineage -> instance numbers seen in InstanceStarted and InstanceEnded lines
  backwards: { line: number; ts: string; prev: string }[];
  tamper: { line: number; kind: string; detail: string }[]; // LedgerTampered lines not yet cleared by TamperAcknowledged
  marks: {
    taskDone: Dict<number>;
    itemClosed: Dict<number>;
    runEnd: Dict<number>;
    sittingStepDone: Dict<number>;
    judged: { task: string; line: number }[];
    notes: { line: number; d: Obj }[];
  };
};

const TASK_STATES = ["added", "ready", "running", "waiting", "done", "failed", "cancelled"];
const BACKWARDS_MS = 5 * 60 * 1000;

export function emptyState(): State {
  return {
    lines: 0, owed: dict(), settledBy: dict(), goals: dict(), tasks: dict(), runs: dict(), items: dict(), holds: dict(),
    commands: [], defaults: [], priority: null, prio: { sets: [], reachedAt: dict(), shelved: [], lowered: [], milestones: dict(), lastReached: dict(), noteReached: dict(), owners: dict(), reviews: [], used: false }, backend: { lastTs: null, lastTickTs: null },
    bad: [], bypass: [], lineages: dict(), backwards: [], tamper: [],
    marks: { taskDone: dict(), itemClosed: dict(), runEnd: dict(), sittingStepDone: dict(), judged: [], notes: [] },
  };
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);

export function reduce(lines: string[]): State {
  const s = emptyState();
  const claimedCmd = new Set<number>(); // CmdGoal lines already taken as the name of a GoalAdded
  let legacySet: ReturnType<typeof legacyIds> | undefined;
  let seenV = false;
  let prevLegacy = false; // legacy-ness of the nearest earlier parseable line; an unparseable line inherits it
  let curLegacy = false; // legacy-ness of the line being applied
  let prevMs: number | null = null;
  let prevTs = "";

  const task = (id: string, ts: string): Task => {
    let t = s.tasks[id];
    if (!t) {
      t = s.tasks[id] = { id, state: "added", deps: [], owned_paths: [], items: [], wait: null, waitTs: null, waitLine: 0, ts };
    }
    return t;
  };
  const setTask = (id: unknown, state: string, ts: string) => {
    if (typeof id !== "string") return null;
    const t = task(id, ts);
    t.state = state;
    t.ts = ts;
    t.legacy = curLegacy;
    if (state !== "waiting") { t.wait = null; t.waitTs = null; t.waitLine = 0; }
    return t;
  };

  lines.forEach((raw, i) => {
    const n = i + 1;
    s.lines = n;
    try {
      one(raw, n);
    } catch (e) {
      s.bad.push({ line: n, reason: `could not be read: ${String((e as Error)?.message ?? e).slice(0, 100)}`, legacy: false });
    }
  });

  function one(raw: string, n: number) {
    if (raw.trim() === "") return;
    let o: unknown;
    try { o = JSON.parse(raw); } catch {
      s.bad.push({ line: n, reason: "does not parse as JSON", legacy: prevLegacy });
      return;
    }
    // Legacy / bypass bookkeeping covers every JSON object line, event-shaped or not.
    const legacy = !isObj(o) || !("v" in o);
    if (isObj(o)) {
      prevLegacy = legacy;
      if (!legacy) seenV = true;
      else if (seenV) s.bypass.push(n);
    }
    if (tooDeep(o)) {
      s.bad.push({ line: n, reason: "nested too deeply", legacy: false });
      return;
    }
    if (!isObj(o) || typeof o.ev !== "string" || !isObj(o.d)) {
      s.bad.push({ line: n, reason: "not an event line (needs ev and d object)", legacy });
      return;
    }

    // Legacy tolerance: id -> item, ids -> items.
    const d: Obj = o.d;
    let itemIds: string[] = [];
    if (typeof d.item === "string") itemIds = [d.item];
    else if (typeof d.id === "string") itemIds = [d.id];
    else itemIds = strs(d.ids);

    const reason = validateLine(o, () => (legacySet ??= legacyIds(lines)));
    if (reason !== null) {
      const known = Object.hasOwn(EVENTS, o.ev);
      s.bad.push({ line: n, reason, legacy });
      if (!known) return;
    }

    curLegacy = legacy;
    const ts = typeof o.ts === "string" ? o.ts : "";
    const ms = parseTs(ts);
    if (ms !== null) {
      if (prevMs !== null && ms < prevMs - BACKWARDS_MS) s.backwards.push({ line: n, ts, prev: prevTs });
      prevMs = ms;
      prevTs = ts;
    }
    if (sideOf(o.by) === "backend") {
      s.backend.lastTs = ts;
      if (o.ev === "BackendTick") s.backend.lastTickTs = ts;
    }
    apply(o.ev, d, ts, n, itemIds, o.by);
  }

  /** Does the command that this event settles carry the owner's words? By cmd_ts when the event names one, else the latest command of that kind on that scope (or goal) before it. */
  function ownerOrdered(cmdEv: string, d: Obj, ts: string, scope: string | undefined): boolean {
    const norm = (x: unknown) => (typeof x === "string" ? x.replace(/^goal:/, "") : undefined);
    const words = (c: { d: Obj }) => typeof c.d.owner_words === "string" && c.d.owner_words.trim() !== "";
    if (typeof d.cmd_ts === "string") return s.commands.some((c) => c.ev === cmdEv && c.ts === d.cmd_ts && (scope === undefined || norm(c.d.scope ?? c.d.goal) === scope) && words(c));
    for (let i = s.commands.length - 1; i >= 0; i--) {
      const c = s.commands[i];
      if (c.ev === cmdEv && (scope === undefined || norm(c.d.scope ?? c.d.goal) === scope) && (parseTs(c.ts) ?? 0) <= (parseTs(ts) ?? 0)) return words(c);
    }
    return false;
  }

  function apply(ev: string, d: Obj, ts: string, n: number, itemIds: string[], by: unknown) {
    if (ev.startsWith("Cmd") && ev !== "CmdDone" && ev !== "CmdRefused" && ev !== "CmdExpired") {
      s.commands.push({ ts, ev, d, pending: ev !== "CmdRelease", line: n }); // a release is consumed and checked by `ens change go` and has its own expiry; it never waits for a CmdDone
      return;
    }
    // A line that applies a command carries its cmd_ts (GoalAdded, GoalOwnerSet, HoldSet, ...): that settles it like a CmdDone.
    if (typeof d.cmd_ts === "string" && ev !== "CmdDone" && ev !== "CmdRefused" && ev !== "CmdExpired") {
      for (const c of s.commands) if (c.pending && c.ts === d.cmd_ts) { c.pending = false; if (!curLegacy) break; }
    }
    switch (ev) {
      case "CmdDone":
      case "CmdRefused":
      case "CmdExpired":
        // A line with v settles one command, the oldest still pending with that cmd_ts. A legacy line (no v) settles every one with that cmd_ts.
        for (const c of s.commands) if (c.pending && c.ts === d.cmd_ts) { c.pending = false; if (!curLegacy) break; }
        return;
      case "GoalAdded":
        if (typeof d.goal === "string") {
          s.goals[d.goal] = { id: d.goal, state: "open", text: str(d.text), rank: num(d.rank), ts, opened: ts };
          if (d.kind === "owner" || d.kind === "internal" || d.kind === "program") { s.goals[d.goal].kind = d.kind; s.prio.used = true; }
          if (typeof d.ledger === "string") s.goals[d.goal].ledger = d.ledger;
          // No text on the line: take the words of the CmdGoal it settles (several CmdGoal can share a ts; each GoalAdded takes the next unclaimed one).
          if (s.goals[d.goal].text === undefined && typeof d.cmd_ts === "string") {
            const c = s.commands.find((x) => x.ev === "CmdGoal" && x.ts === d.cmd_ts && !claimedCmd.has(x.line));
            if (c) { claimedCmd.add(c.line); s.goals[d.goal].cmdText = str(c.d.text); }
          }
          if (Array.isArray(d.serves)) { s.goals[d.goal].serves = strs(d.serves); s.prio.used = true; }
          if (typeof d.owner_rank === "number") { s.goals[d.goal].ownerRank = d.owner_rank; s.prio.used = true; }
        }
        return;
      case "GoalDone": case "GoalFailed": case "GoalCancelled": {
        if (typeof d.goal !== "string") return;
        const g = (s.goals[d.goal] ??= { id: d.goal, state: "open", ts });
        g.state = ev === "GoalDone" ? "done" : ev === "GoalFailed" ? "failed" : "cancelled";
        g.ts = ts;
        if (ev === "GoalCancelled") s.prio.shelved.push({ goal: d.goal, ts, line: n, how: "cancel", owner: ownerOrdered("CmdCancel", d, ts, d.goal) });
        else if (ev === "GoalDone") {
          const ms = s.prio.milestones[d.goal] ?? [];
          if (ms.length === 0 || !ms[ms.length - 1].reached) s.prio.shelved.push({ goal: d.goal, ts, line: n, how: "done-without-milestone" });
        }
        return;
      }
      case "PrioritySet":
        if (typeof d.goal === "string") {
          s.priority = d.goal;
          if (typeof d.rate === "number" || typeof d.profile === "string" || Array.isArray(d.sub_order)) {
            s.prio.used = true;
            if (typeof d.rate === "number") {
              let prev: number | undefined;
              for (const x of s.prio.sets) if (x.goal === d.goal && x.rate !== undefined) prev = x.rate;
              if (prev !== undefined && d.rate < prev) s.prio.lowered.push({ goal: d.goal, ts, line: n, from: prev, to: d.rate, owner: ownerOrdered("CmdPriority", d, ts, d.goal) });
            }
            s.prio.sets.push({ goal: d.goal, line: n, ts, rate: num(d.rate), profile: str(d.profile), date: str(d.date), subOrder: Array.isArray(d.sub_order) ? strs(d.sub_order) : undefined, why: str(d.why), cmdTs: str(d.cmd_ts) });
          }
        }
        return;
      case "MilestoneSet": {
        if (typeof d.goal !== "string" || typeof d.milestone !== "string") return;
        s.prio.used = true;
        const list = (s.prio.milestones[d.goal] ??= []);
        const at = list.findIndex((m) => m.id === d.milestone);
        const m: Milestone = { id: d.milestone, goal: d.goal, outcome: str(d.outcome), check: str(d.check), ts, line: n, reached: at >= 0 ? list[at].reached : undefined };
        if (at >= 0) list[at] = m; else list.push(m);
        return;
      }
      case "MilestoneReached": {
        if (typeof d.goal !== "string" || typeof d.milestone !== "string") return;
        s.prio.used = true;
        s.prio.lastReached[d.goal] = ts;
        (s.prio.reachedAt[d.goal] ??= []).push(ts);
        const m = s.prio.milestones[d.goal]?.find((x) => x.id === d.milestone);
        if (m && !m.reached) m.reached = { ts, line: n, evidence: str(d.evidence) };
        return;
      }
      case "GoalOwnerSet":
        if (typeof d.goal === "string" && typeof d.agent === "string") { s.prio.used = true; s.prio.owners[d.goal] = { agent: d.agent, ...ownerUuid(d), ts, line: n }; }
        return;
      case "PriorityReviewed":
        if (typeof d.goal === "string" && typeof d.outcome === "string") { s.prio.used = true; s.prio.reviews.push({ goal: d.goal, outcome: d.outcome, ts, line: n, why: str(d.why) }); }
        return;
      case "TaskAdded": {
        if (typeof d.task !== "string") return;
        delete s.tasks[d.task];
        const t = task(d.task, ts);
        t.goal = str(d.goal); t.title = str(d.title); t.rank = num(d.rank);
        t.deps = strs(d.deps); t.owned_paths = strs(d.owned_paths); t.items = strs(d.items);
        if (isObj(d.produces)) t.produces = d.produces;
        t.retires = Array.isArray(d.retires) ? strs(d.retires) : str(d.retires); t.addedTs = ts; t.origin = str(d.origin); t.capRuns = num(d.cap_runs); t.legacy = curLegacy;
        if (typeof d.state === "string" && TASK_STATES.includes(d.state) && d.state !== "waiting") t.state = d.state;
        return;
      }
      case "TaskReady": setTask(d.task, "ready", ts); return;
      case "TaskStarted": {
        const st = setTask(d.task, "running", ts);
        if (st) st.runLine = n;
        if (st) st.runner = str(d.runner);
        if (st && isObj(d.produces)) st.produces = d.produces;
        if (typeof d.task === "string" && typeof d.run === "string") {
          const key = `${d.task}/${d.run}`;
          // A seat run records the agent of the latest earlier run of the same task.
          let prevAgent: string | undefined;
          if (isSeat(d)) {
            let best = -1;
            for (const r of Object.values(s.runs)) if (r.task === d.task && r.key !== key && (r.line ?? 0) > best) { best = r.line ?? 0; prevAgent = r.agent; }
          }
          s.runs[key] = { prevAgent,key, task: d.task, run: d.run, open: true, ts, line: n, agent: str(d.agent), runner: str(d.runner), model_reason: str(d.model_reason), budget_min: num(d.budget_min), task_class: str(d.task_class), model: str(d.model), effort: str(d.effort), skill: str(d.skill), brief: str(d.brief), skill_hash: str(d.skill_hash), brief_hash: str(d.brief_hash) };
        }
        return;
      }
      case "Owed": {
        if (typeof d.msg !== "string" || typeof d.from !== "string" || typeof d.to !== "string" || s.owed[d.msg]) return;
        s.owed[d.msg] = { msg: d.msg, from: d.from, to: d.to, kind: str(d.kind) ?? "request", what: str(d.what) ?? "", goal: str(d.goal), task: str(d.task), due: str(d.due), ts, line: n, open: true };
        return;
      }
      case "Settled": {
        if (typeof d.msg !== "string") return;
        if (typeof d.by === "string") s.settledBy[d.by] = d.msg;
        const o = s.owed[d.msg];
        if (!o || !o.open) return;
        o.open = false; o.settledBy = str(d.by); o.outcome = str(d.outcome);
        if (d.live === true) o.live = true;
        if (d.failed === true) o.failed = true;
        return;
      }
      case "TaskWaiting": {
        const t = setTask(d.task, "waiting", ts);
        if (t) { t.wait = d.on; t.waitTs = ts; t.waitLine = n; }
        return;
      }
      case "TaskDone":
        if (setTask(d.task, "done", ts)) s.marks.taskDone[d.task] = n;
        return;
      case "TaskFailed": setTask(d.task, "failed", ts); return;
      case "TaskCancelled": setTask(d.task, "cancelled", ts); return;
      case "RunEnded": case "RunLost": case "RunError": case "RunStopped": {
        if (typeof d.task !== "string" || typeof d.run !== "string") return;
        const key = `${d.task}/${d.run}`;
        const r = (s.runs[key] ??= { key, task: d.task, run: d.run, open: true, ts });
        r.open = false; r.endTs = ts; r.endEv = ev; r.status = str(d.status);
        if (typeof d.note === "string") r.note = d.note;
        if (ev === "RunEnded") {
          r.exit = num(d.exit); r.cost = num(d.cost); r.verdict = str(d.verdict);
          r.session = str(d.session); r.api_ms = num(d.api_ms);
          if (isObj(d.tokens)) r.tokens = d.tokens;
          if (isObj(d.lines)) r.lines = d.lines;
          if (d.cost_missing === true) r.cost_missing = true;
          if (d.cost_partial === true) r.cost_partial = true;
          if (d.session_shared === true) r.session_shared = true;
          if (isObj(d.tests) && typeof d.tests.passed === "number" && typeof d.tests.failed === "number") r.tests = { passed: d.tests.passed, failed: d.tests.failed };
        }
        s.marks.runEnd[key] = n;
        return;
      }
      case "HoldSet":
        if (typeof d.scope === "string") {
          s.holds[d.scope] = { scope: d.scope, end: str(d.end), ts, line: n };
          const hg = /^(?:goal:)?(G\d+)$/.exec(d.scope);
          if (hg) s.prio.shelved.push({ goal: hg[1], ts, line: n, how: "hold", owner: ownerOrdered("CmdHold", d, ts, hg[1]) });
        }
        return;
      case "InstanceStarted": case "InstanceEnded": {
        const l = str(d.lineage_id), m = /#(\d+)$/.exec(str(d.instance_id) ?? "");
        if (l && m) (s.lineages[l] ??= { started: [], ended: [] })[ev === "InstanceStarted" ? "started" : "ended"].push(Number(m[1]));
        return;
      }
      case "LedgerTampered":
        s.tamper.push({ line: n, kind: str(d.kind) ?? "?", detail: str(d.detail) ?? "" });
        return;
      case "TamperAcknowledged":
        s.tamper = [];
        return;
      case "HoldEnded":
        if (typeof d.scope === "string") delete s.holds[d.scope];
        return;
      case "OwnerItemQueued": case "OwnerItemSent": case "OwnerItemAnswered": case "OwnerItemWithdrawn": {
        for (const id of itemIds) {
          let it = s.items[id];
          if (!it) it = s.items[id] = { id, state: "queued", ts };
          if (ev === "OwnerItemQueued") {
            Object.assign(it, { state: "queued", ts, kind: str(d.kind), title: str(d.title), place: str(d.place), minutes: num(d.minutes), goal: str(d.goal), task: str(d.task), class: str(d.class), forLedger: isObj(d.for) ? str(d.for.ledger) : undefined, check: str(d.check), command: str(d.command), v: !curLegacy });
          } else if (ev === "OwnerItemSent") {
            it.state = "sent"; it.sentTs = ts;
          } else {
            it.state = ev === "OwnerItemAnswered" ? "answered" : "withdrawn";
            it.closedTs = ts;
            s.marks.itemClosed[id] = n;
          }
        }
        return;
      }
      case "SittingStepDone":
        if (typeof d.sitting_step === "string") s.marks.sittingStepDone[d.sitting_step] = n;
        return;
      case "JudgeChose":
        if (typeof d.task === "string") s.marks.judged.push({ task: d.task, line: n });
        return;
      case "Note":
        s.marks.notes.push({ line: n, d });
        if (d.kind === "milestone-reached" && typeof d.goal === "string") s.prio.noteReached[d.goal] = ts;
        if ((d.kind === "decision" && d.basis === "recommended") || d.kind === "default-taken") {
          if (typeof d.choice === "string") s.defaults.push({ ts, choice: d.choice, why: str(d.why), title: str(d.title) });
        }
        // A decision taken for the owner closes the item as decided, never as answered.
        if (d.kind === "decision" && by === "backend" && typeof d.item === "string" && typeof d.choice === "string" && typeof d.rule === "string") {
          const it = (s.items[d.item] ??= { id: d.item, state: "queued", ts });
          it.state = "decided";
          it.decision = { choice: d.choice, rule: d.rule, ts };
          s.marks.itemClosed[d.item] = n;
        }
        return;
      default:
        return;
    }
  }

  return s;
}

/** A standing coordinator seat, never goal work. The one test every goal-work check and wake uses. */
export { isSeat };

/** Is the goal held now: a hold on its id (`G4` or the platform's spelling `goal:G4`) or on `all` that has not reached its end. */
export function isHeld(state: State, goal: string, nowMs: number): boolean {
  for (const scope of [goal, `goal:${goal}`, "all"]) {
    const h = state.holds[scope];
    if (!h) continue;
    const end = parseTs(h.end);
    if (end === null || nowMs < end) return true;
  }
  return false;
}


/** Open Owed rows where `agent` is the receiver: what it owes. */
export function Owes(state: State, agent: string): Owed[] {
  return Object.values(state.owed).filter((o) => o.open && o.to === agent);
}
/** What `agent` waits on: its open Owed rows as sender, and its waiting tasks' waits (a Task has no agent field, so the caller maps tasks). */
export function Waiting(state: State, agent: string): Owed[] {
  return Object.values(state.owed).filter((o) => o.open && o.from === agent);
}
/** Default due for an Owed row: its `due`, else 4 h after the line's ts (ms; null when neither parses). */
export function owedDueMs(o: Owed): number | null {
  const due = parseTs(o.due);
  if (due !== null) return due;
  const t = parseTs(o.ts);
  return t === null ? null : t + 4 * 60 * 60_000;
}
