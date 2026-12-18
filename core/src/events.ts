// Event table, id patterns and validation. Pure: no clock, no disk.
import { posix } from "node:path";

export type Side = "lead" | "backend";
export type Obj = { [k: string]: any };

export const RE_GOAL = /^G\d+$/;
export const RE_TASK = /^G\d+\.[A-Z][A-Za-z0-9]*$/;
export const RE_RUN = /^r\d+$/;
export const RE_ITEM = /^I\d+$/;
export const RE_TASK_RUN = /^G\d+\.[A-Z][A-Za-z0-9]*\/r\d+$/;
const RE_TS = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)$/;
const RE_CLOCK = /^\s*\d{1,2}:\d{2}\b/;

export const MAX_LINE_BYTES = 16 * 1024;
export const FREE_TEXT = ["why", "note", "text", "what"];

// Field types: s n b [s] o any at | goal task run item [task] wait | e:a|b|c
type Fields = { [k: string]: string };
type Spec = { side: Side; req: Fields; opt: Fields; anyFields: boolean };

function mk(side: Side, req: Fields = {}, opt: Fields = {}, anyFields = false): Spec {
  return { side, req, opt, anyFields };
}
const B = (req: Fields = {}, opt: Fields = {}) => mk("backend", req, opt);
const L = (req: Fields = {}, opt: Fields = {}) => mk("lead", req, opt);

export const EVENTS: { [name: string]: Spec } = Object.assign(Object.create(null), {
  GoalAdded: B({ goal: "goal" }, { cmd_ts: "s", rank: "n", text: "s" }),
  GoalDone: B({ goal: "goal" }),
  GoalFailed: B({ goal: "goal", why: "s" }),
  GoalCancelled: B({ goal: "goal" }, { cmd_ts: "s" }),
  TaskAdded: B({ task: "task", goal: "goal" }, { deps: "[task]", owned_paths: "[s]", rank: "n", state: "s", title: "s", items: "[s]", plan: "s" }),
  TaskReady: B({ task: "task" }),
  TaskStarted: B({ task: "task", run: "run", agent: "s" }, { model: "s", budget_min: "n" }),
  TaskWaiting: B({ task: "task", on: "wait" }),
  TaskDone: B({ task: "task", check: "s" }),
  TaskFailed: B({ task: "task", why: "s" }),
  TaskCancelled: B({ task: "task" }, { cmd_ts: "s" }),
  PlanningMiss: B({ task: "task" }, { item: "item" }),
  RunEnded: B({ task: "task", run: "run", status: "e:done|needs_owner|needs_job|blocked_by|failed" }, { commit: "s", commits: "[s]", verdict: "s" }),
  RunLost: B({ task: "task", run: "run" }),
  RunError: B({ task: "task", run: "run" }),
  RunStopped: B({ task: "task", run: "run" }),
  RunInterrupted: B({ task: "task", call: "s" }, { run: "run" }),
  RunArchived: B({ agents: "[s]" }),
  HoldSet: B({ scope: "s", end: "at" }, { cmd_ts: "s" }),
  HoldEnded: B({ scope: "s" }),
  PrioritySet: B({ goal: "goal" }, { cmd_ts: "s" }),
  OwnerItemQueued: B(
    { item: "item", kind: "e:identity|decision|secret|manual", title: "s", place: "s", minutes: "n" },
    { goal: "s", task: "task", why_you: "s", options: "o", recommended: "s", blocks: "s", check: "s", preflight: "s", command: "s" },
  ),
  OwnerItemSent: B({ item: "item" }, { sitting: "s" }),
  OwnerItemAnswered: B({ item: "item" }, { choice: "s", answer: "s", cmd_ts: "s", decided: "s" }),
  OwnerItemWithdrawn: B({ item: "item" }),
  NoticeFailed: B({}, { card: "s", item: "item" }),
  JudgeAsked: B({ task: "task", menu: "[s]" }, { brief: "s" }),
  JudgeChose: B({ task: "task", choice: "s" }),
  RuleAdopted: B({ quoted: "s" }, { rule: "s", cmd_ts: "s", where: "s" }),
  BackendInit: B(),
  BackendHandoff: B(),
  BackendTick: B({ runs: "n", ready: "n", waiting_owner: "n" }),
  CmdDone: B({ cmd_ts: "s" }, { applied: "s" }),
  CmdRefused: B({ cmd_ts: "s", why: "s" }),
  Note: mk("backend", { kind: "s" }, {}, true),
  CmdGoal: L({ text: "s" }, { rank: "n" }),
  CmdHold: L({ scope: "s", end: "at", now: "b" }),
  CmdRelease: L({ scope: "s" }),
  CmdCancel: L({ scope: "s" }),
  CmdPriority: L({ goal: "goal" }),
  CmdAnswer: L({ item: "item", choice: "s" }),
  CmdAt: L({ place: "s", minutes: "n" }),
  CmdRule: L({ quoted: "s" }),
  CmdFeedback: L({ text: "s" }, { about: "s", fix: "b" }),
  CmdSet: L({ key: "s", value: "any" }),
});

const COMMON_OPT: Fields = { why: "s", note: "s" };

export const MAX_DEPTH = 32;

/** True when arrays/objects nest deeper than `max`. Iterative, so hostile input cannot exhaust the stack. */
export function tooDeep(v: unknown, max: number = MAX_DEPTH): boolean {
  let level: unknown[] = [v];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > max) return true;
    const next: unknown[] = [];
    for (const x of level) {
      if (typeof x !== "object" || x === null) continue;
      for (const y of Array.isArray(x) ? x : Object.values(x)) next.push(y);
    }
    level = next;
  }
  return false;
}

export function isObj(v: unknown): v is Obj {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
const has = (o: object, k: string) => Object.hasOwn(o, k);

/** Quote input for messages: at most 200 characters, one line. */
export function quote(v: unknown): string {
  let s: string;
  try {
    s = typeof v === "string" ? v : (JSON.stringify(v) ?? String(v));
  } catch {
    s = "?";
  }
  s = s.replace(/[\r\n\t]+/g, " ");
  return s.length > 200 ? s.slice(0, 200) + "…" : s;
}

/** Parse an ISO time with offset. Returns epoch ms or null. */
export function parseTs(s: unknown): number | null {
  if (typeof s !== "string" || !RE_TS.test(s)) return null;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? null : ms;
}

/** Wait leaves, in order (a single wait is a one-element list). */
export function waitParts(on: unknown): unknown[] {
  return Array.isArray(on) ? on : [on];
}
export function isUntypedWait(on: unknown): boolean {
  return waitParts(on).some((p) => !isObj(p) || has(p, "owner"));
}

function checkWait(w: unknown): string | null {
  if (!isObj(w)) return `on: each wait must be an object like {"task":"G1.T1"}, got ${quote(w)}`;
  const keys = Object.keys(w);
  if (keys.length !== 1) return `on: a wait has exactly one key of task|item|run|at|file|note|owner, got ${quote(keys)}`;
  const k = keys[0];
  const v = w[k];
  switch (k) {
    case "task":
      return typeof v === "string" && RE_TASK.test(v) ? null : `on.task: must match ${RE_TASK}, got ${quote(v)}`;
    case "item":
      return typeof v === "string" && RE_ITEM.test(v) ? null : `on.item: must match ${RE_ITEM}, got ${quote(v)}`;
    case "run":
      return typeof v === "string" && RE_TASK_RUN.test(v) ? null : `on.run: must look like G3.T2/r1, got ${quote(v)}`;
    case "at":
      return parseTs(v) !== null ? null : `on.at: must be an ISO time with offset like 2026-12-18T10:59:37+05:30, got ${quote(v)}`;
    case "file": {
      if (typeof v !== "string" || v === "") return `on.file: must be a non-empty path relative to ENS_DIR, got ${quote(v)}`;
      if (v.includes("\0")) return "on.file: must not contain NUL";
      if (posix.isAbsolute(v)) return `on.file: must be relative to ENS_DIR, got ${quote(v)}`;
      const n = posix.normalize(v);
      if (n === ".." || n.startsWith("../")) return `on.file: must stay inside ENS_DIR, got ${quote(v)}`;
      return null;
    }
    case "note":
      return isObj(v) && typeof v.kind === "string" ? null : `on.note: must be an object with a string "kind", got ${quote(v)}`;
    case "owner":
      return typeof v === "string" && v !== "" ? null : `on.owner: must be a non-empty string, got ${quote(v)}`;
    default:
      return `on: unknown wait ${quote(k)}; allowed: task, item, run, at, file, note, owner`;
  }
}

export function validateWait(on: unknown): string | null {
  if (Array.isArray(on)) {
    if (on.length === 0) return "on: array of waits must not be empty";
    for (const w of on) {
      const e = checkWait(w);
      if (e) return e;
    }
    return null;
  }
  return checkWait(on);
}

/** File paths named by file waits inside `on`. */
export function waitFilePaths(on: unknown): string[] {
  const out: string[] = [];
  for (const w of waitParts(on)) if (isObj(w) && typeof w.file === "string") out.push(w.file);
  return out;
}

function checkType(field: string, type: string, v: unknown): string | null {
  const bad = (want: string) => `d.${field}: must be ${want}, got ${quote(v)}`;
  switch (type) {
    case "s": return typeof v === "string" ? null : bad("a string");
    case "n": return typeof v === "number" && Number.isFinite(v) ? null : bad("a number");
    case "b": return typeof v === "boolean" ? null : bad("a boolean");
    case "o": return isObj(v) ? null : bad("an object");
    case "any": return null;
    case "[s]": return Array.isArray(v) && v.every((x) => typeof x === "string") ? null : bad("an array of strings");
    case "[task]": return Array.isArray(v) && v.every((x) => typeof x === "string" && RE_TASK.test(x)) ? null : bad(`an array of task ids matching ${RE_TASK}`);
    case "goal": return typeof v === "string" && RE_GOAL.test(v) ? null : bad(`a goal id matching ${RE_GOAL}`);
    case "task": return typeof v === "string" && RE_TASK.test(v) ? null : bad(`a task id matching ${RE_TASK}`);
    case "run": return typeof v === "string" && RE_RUN.test(v) ? null : bad(`a run id matching ${RE_RUN}`);
    case "item": return typeof v === "string" && RE_ITEM.test(v) ? null : bad(`an item id matching ${RE_ITEM}`);
    case "at": return parseTs(v) !== null ? null : bad("an ISO time with offset like 2026-12-18T10:59:37+05:30");
    case "wait": return validateWait(v);
    default:
      if (type.startsWith("e:")) {
        const allowed = type.slice(2).split("|");
        return typeof v === "string" && allowed.includes(v) ? null : bad(`one of ${allowed.join("|")}`);
      }
      return null;
  }
}

/** Validate an event as `append` does. Returns an error message or null. */
export function validateEvent(by: unknown, name: unknown, d: unknown): string | null {
  if (by !== "lead" && by !== "backend") return `by: must be lead or backend, got ${quote(by)}`;
  if (typeof name !== "string" || !has(EVENTS, name)) {
    return `ev: unknown event ${quote(name)}; see the event table in core/SPEC.md`;
  }
  const spec = EVENTS[name];
  if (spec.side !== by) return `by: ${name} is written by ${spec.side}, not ${by}`;
  if (!isObj(d)) return "d: must be a JSON object";
  if (has(d, "ts")) return "d.ts: not allowed; the tool stamps the time";
  for (const [f, t] of Object.entries(spec.req)) {
    if (!has(d, f)) return `d.${f}: required (${t})`;
    const e = checkType(f, t, d[f]);
    if (e) return e;
  }
  for (const f of Object.keys(d)) {
    if (has(spec.req, f)) continue;
    if (has(spec.opt, f)) {
      const e = checkType(f, spec.opt[f], d[f]);
      if (e) return e;
    } else if (has(COMMON_OPT, f)) {
      const e = checkType(f, COMMON_OPT[f], d[f]);
      if (e) return e;
    } else if (!spec.anyFields) {
      const allowed = [...Object.keys(spec.req), ...Object.keys(spec.opt), ...Object.keys(COMMON_OPT)];
      return `d.${quote(f)}: not allowed for ${name}; allowed: ${allowed.join(", ")}`;
    } else if (f === "__proto__") {
      return "d.__proto__: not allowed";
    }
  }
  for (const f of FREE_TEXT) {
    if (has(d, f) && typeof d[f] === "string" && RE_CLOCK.test(d[f])) {
      return `d.${f}: must not start with a clock time; the tool stamps times`;
    }
  }
  return null;
}

/** Validate a stored ledger line object (after JSON.parse). */
export function validateLine(o: unknown): string | null {
  if (!isObj(o)) return "line is not a JSON object";
  if (parseTs(o.ts) === null) return `ts: must be an ISO time with offset, got ${quote(o.ts)}`;
  return validateEvent(o.by, o.ev, o.d);
}

/** The serialised line `append` writes. Key order is fixed. */
export function buildLine(ts: string, by: Side, name: string, d: Obj): string {
  return JSON.stringify({ ts, by, ev: name, d, v: 1 });
}

export function lineTooLong(line: string): boolean {
  return Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES;
}
