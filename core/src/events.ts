// Event table, id patterns and validation. Pure: no clock, no disk.

export type Side = "lead" | "backend";
/** The `--by` value as written: lead, backend, or backend:<goal>. */
export type By = string;
export type Obj = { [k: string]: any };

export const RE_GOAL = /^G\d+$/;
export const RE_TASK = /^G\d+\.[A-Z][A-Za-z0-9]*$/;
export const RE_RUN = /^r\d+$/;
export const RE_ITEM = /^I\d+$/;
export const RE_TASK_RUN = /^G\d+\.[A-Z][A-Za-z0-9]*\/r\d+$/;
export const RE_INSTANCE = /^G\d+\.[A-Z][A-Za-z0-9]*\/r\d+#\d+$/;
export const RE_EVENT_ID = /^[A-Za-z0-9][A-Za-z0-9._\/#:@-]{0,199}$/;
export const RE_STEP = /^[A-Z][0-9A-Za-z]{1,8}$/;
export const RE_SHA = /^[0-9a-f]{64}$/;
export const RE_SITTING = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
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
/** Written by the backend or the lead (the lead writes no other non-Cmd event). */
export const EITHER_SIDE = new Set(["TamperAcknowledged", "LineageSet", "RespawnRequested", "ClearPaused", "ClearResumed", "LineageKilled"]);
/** Written only by `ens ingest-lineage` from pcic's log: `ens append` refuses them. Row `kind` -> event. */
export const INGESTED: { [kind: string]: string } = { instance_start: "InstanceStarted", instance_end: "InstanceEnded", lineage_parked: "LineageParked" };
const B = (req: Fields = {}, opt: Fields = {}) => mk("backend", req, opt);
const L = (req: Fields = {}, opt: Fields = {}) => mk("lead", req, opt);

/** An agent that can own a goal: the remainder backend, a goal's backend, or a sub-program's leader. */
export const RE_AGENT = /^(backend(:G\d+)?|leader:[A-Za-z0-9][A-Za-z0-9._-]{0,31})$/;
export const RE_BY_BACKEND = /^backend:G\d+$/;
export const RE_MILESTONE = /^M\d+$/;
export const RE_CH = /^CH-\d{8}-\d+$/;
/** What only the owner can give: the closed set an owner tap may name. A preference is not one; it takes the recommended default. */
export const OWNER_CLASSES = ["identity", "root_host", "secret", "physical", "money", "message_to_people", "deploy_publish_irreversible"];

/** The side a `--by` value belongs to, or null when it is not one. `backend:<goal>` is a backend. */
export function sideOf(by: unknown): Side | null {
  if (by === "lead" || by === "backend") return by;
  if (typeof by === "string" && RE_BY_BACKEND.test(by)) return "backend";
  return null;
}

export const TASK_CLASSES = ["build", "fix", "research", "review", "mechanical", "other"];
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** Who runs a task: a Paseo agent (the default, id = full UUID), or something with no agent id (free-text id). */
export const RUNNERS = ["agent", "owner", "job", "sitting", "backend", "seat"];

/** The one predicate for a seat run (a run or a TaskStarted data object). */
export function isSeat(x: { runner?: unknown } | undefined): boolean { return x?.runner === "seat"; }
/** The task suffix of a standing seat: the seat task of goal G3 is `G3.SEAT`. */
export const SEAT = "SEAT";
export const RE_UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
/** Set by code only. On TaskStarted: the fields copied from the seal (arm and p_arm are never on any line). On RunEnded: the numbers read from the transcript. */
export const CODE_ONLY: { [ev: string]: string[] } = {
  TaskStarted: ["arm", "trait_set", "ch_id", "p_arm", "rule_version"],
  RunEnded: ["cost", "api_ms", "tokens", "lines", "cost_missing", "cost_partial", "session_shared"],
};

export const EVENTS: { [name: string]: Spec } = Object.assign(Object.create(null), {
  GoalAdded: B({ goal: "goal" }, { cmd_ts: "s", rank: "n", text: "s", kind: "e:owner|internal|program", serves: "[goal]", ledger: "s+", owner_rank: "n" }),
  GoalDone: B({ goal: "goal" }),
  GoalFailed: B({ goal: "goal", why: "s" }),
  GoalCancelled: B({ goal: "goal" }, { cmd_ts: "s" }),
  TaskAdded: B({ task: "task", goal: "goal" }, { deps: "[task]", owned_paths: "[s]", rank: "n", state: "s", title: "s", items: "[s]", plan: "s", produces: "produces", origin: "task", cap_runs: "int+", retires: "retires" }),
  TaskReady: B({ task: "task" }),
  TaskStarted: B({ task: "task", run: "run", agent: "s+" }, { model: "s", budget_min: "n", produces: "produces", task_class: "e:" + TASK_CLASSES.join("|"), effort: "e:" + EFFORTS.join("|"), skill: "path", brief: "path", skill_hash: "sha", brief_hash: "sha", trait_set: "s", ch_id: "s", rule_version: "int", runner: "e:" + RUNNERS.join("|"), model_reason: "s" }),
  BriefSealed: B({ task: "s+", run: "run", model: "s", trait_set: "s", brief_hash: "sha" }, { ch_id: "s", rule_version: "int", skill_hash: "sha", planted: "s", store_unreadable: "b", model_reason: "s" }),
  TaskWaiting: B({ task: "task", on: "wait" }),
  TaskDone: B({ task: "task", check: "s" }),
  TaskFailed: B({ task: "task", why: "s" }),
  TaskCancelled: B({ task: "task" }, { cmd_ts: "s" }),
  PlanningMiss: B({ task: "task" }, { item: "item" }),
  RunEnded: B({ task: "task", run: "run", status: "e:done|needs_owner|needs_job|blocked_by|failed" }, { commit: "s", commits: "[s]", verdict: "e:pass|pass_with_fixes|fail|na", exit: "int", tests: "tests", cost: "n", agent: "s", session: "uuid", api_ms: "n", tokens: "tokens", lines: "lines", cost_missing: "b", cost_partial: "b", session_shared: "b" }),
  RunLost: B({ task: "task", run: "run" }),
  RunError: B({ task: "task", run: "run" }),
  RunStopped: B({ task: "task", run: "run" }),
  RunInterrupted: B({ task: "task", call: "s" }, { run: "run" }),
  SittingStepDone: B({ sitting_step: "sitting" }, { commit: "s" }),
  RunArchived: B({ agents: "[s]" }),
  HoldSet: B({ scope: "s" }, { end: "at", cmd_ts: "s" }),
  HoldEnded: B({ scope: "s" }),
  PrioritySet: B({ goal: "goal" }, { cmd_ts: "s", rate: "rate", profile: "e:standard|expedite|fixed_date", date: "at", sub_order: "[goal]" }),
  MilestoneSet: B({ goal: "goal", milestone: "milestone", outcome: "s+", check: "s+" }, { cmd_ts: "s", est_min: "int+", owner: "s+" }),
  MilestoneReached: B({ goal: "goal", milestone: "milestone", evidence: "s+" }, { cmd_ts: "s" }),
  GoalOwnerSet: B({ goal: "goal", agent: "agent", why: "s+", cmd_ts: "s" }, { agent_id: "uuid", note: "s" }),
  PriorityReviewed: B({ goal: "goal", outcome: "e:next_step|rate_changed|shelved|owner_item", why: "s+", cmd_ts: "s" }, { what: "s", agent: "agent", item: "item" }),
  OwnerItemQueued: B(
    { item: "item", kind: "e:identity|decision|secret|manual", title: "s", place: "s", minutes: "n" },
    { goal: "s", task: "task", why_you: "s", options: "o", recommended: "s", blocks: "s", check: "s", preflight: "s", command: "s", tap: "s", class: "e:" + OWNER_CLASSES.join("|"), for: "for" },
  ),
  OwnerItemSent: B({ item: "item" }, { sitting: "s" }),
  OwnerItemAnswered: B({ item: "item" }, { choice: "s", answer: "s", cmd_ts: "s", decided: "s" }),
  OwnerItemWithdrawn: B({ item: "item" }),
  NoticeFailed: B({}, { card: "s", item: "item" }),
  JudgeAsked: B({ task: "task", menu: "[s]" }, { brief: "s" }),
  JudgeChose: B({ task: "task", choice: "s" }, { followed: "b" }), // followed: did the backend take the choice
  RuleAdopted: B({ quoted: "s", cmd_ts: "s" }, { rule: "s", where: "s" }),
  Owed: B({ msg: "s+", from: "s+", to: "s+", kind: "e:request|go", what: "s" }, { goal: "goal", task: "task", due: "at" }),
  Settled: B({ msg: "s+", by: "s+", outcome: "e:result|answer|refused|withdrawn|superseded" }, { live: "b", failed: "b", match: "e:re|heuristic" }),
  BackendInit: B(),
  BackendHandoff: B(),
  BackendTick: B({ runs: "n", ready: "n", waiting_owner: "n" }),
  CmdDone: B({ cmd_ts: "s" }, { applied: "s" }),
  CmdRefused: B({ cmd_ts: "s", why: "s" }),
  CmdExpired: B({ cmd_ts: "s", why: "s+" }), // settles a stale command like CmdDone, with the reason
  LedgerTampered: B({ kind: "e:shrunk|altered|missing|anchor-damaged", detail: "s", first_bad_line: "n" }),
  TamperAcknowledged: B({ cause: "s+", recovered: "s+" }), // the lead may write it too (see validateEvent)
  LineageSet: B({ lineage: "lineage" }, { tokens: "int+", wall_minutes: "int+", turns: "int+", defer_minutes: "int0", action: "e:respawn|compact" }),
  RespawnRequested: B({ lineage: "lineage", why: "s+" }, { traits: "s" }),
  ClearPaused: B({ lineage: "lineage" }),
  ClearResumed: B({ lineage: "lineage" }, { unpark: "b" }),
  LineageKilled: B({ lineage: "lineage", why: "s+" }),
  InstanceStarted: mk("backend", { event_id: "eid", lineage_id: "lineage", instance_id: "instance" }, {}, true),
  InstanceEnded: mk("backend", { event_id: "eid", lineage_id: "lineage", instance_id: "instance" }, { reason: "s" }, true),
  LineageParked: mk("backend", { event_id: "eid", lineage_id: "lineage" }, { instance_id: "instance" }, true),
  Note: mk("backend", { kind: "s" }, {}, true),
  CmdGoal: L({ text: "s" }, { rank: "n", owner_words: "s+" }),
  CmdHold: L({ scope: "s", now: "b" }, { end: "at", owner_words: "s+" }),
  CmdRelease: L({ scope: "s" }, { owner_words: "s+", ch: "[ch]", end: "at" }),
  CmdCancel: L({ scope: "s" }, { owner_words: "s+" }),
  CmdPriority: L({ goal: "goal" }, { rate: "rate", profile: "e:standard|expedite|fixed_date", date: "at", sub_order: "[goal]", owner_words: "s+" }),
  CmdGoalOwner: L({ goal: "goal", agent: "agent", why: "s+" }, { agent_id: "uuid", note: "s" }),
  CmdReview: L({ goal: "goal", outcome: "e:next_step|rate_changed|shelved|owner_item", why: "s+" }, { what: "s", agent: "agent", item: "item" }),
  CmdAnswer: L({ item: "item", choice: "s", owner_words: "s+" }),
  CmdAt: L({ place: "s", minutes: "n" }),
  CmdRule: L({ quoted: "s" }),
  CmdFeedback: L({ text: "s" }, { about: "s", fix: "b" }),
  CmdSet: L({ key: "s", value: "any", owner_words: "s+" }),
});

const COMMON_OPT: Fields = { why: "s", note: "s", expires: "at" }; // expires: when a Cmd* line stops counting as pending (see `pending-cmd`)
const mayExpire = (name: string) => name.startsWith("Cmd") && name !== "CmdRelease"; // a release has its own expiry, `end`
const commonOpt = (name: string): Fields => (mayExpire(name) ? COMMON_OPT : { why: "s", note: "s" });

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
/** Untyped: a legacy string, or an owner wait with no item wait beside it. */
export function isUntypedWait(on: unknown): boolean {
  const parts = waitParts(on);
  if (parts.some((p) => !isObj(p))) return true;
  return parts.some((p) => has(p as object, "owner")) && !parts.some((p) => has(p as object, "item"));
}

function checkWait(w: unknown): string | null {
  if (!isObj(w)) return `on: each wait must be a typed object like {"task":"G1.T1"}; free text is rejected, got ${quote(w)}`;
  const keys = Object.keys(w);
  const pinPair = keys.length === 2 && has(w, "pin") && has(w, "was");
  const itemPair = keys.length === 2 && has(w, "item") && has(w, "ledger");
  if (keys.length !== 1 && !pinPair && !itemPair) return `on: a wait has exactly one key of task|item|run|at|file|note|pin|sitting_step|owner (pin may add "was"; item may add "ledger", an absolute ENS_DIR), got ${quote(keys)}`;
  const k = pinPair ? "pin" : itemPair ? "item" : keys[0];
  const v = w[k];
  switch (k) {
    case "task":
      return typeof v === "string" && RE_TASK.test(v) ? null : `on.task: must match ${RE_TASK}, got ${quote(v)}`;
    case "item": {
      if (!(typeof v === "string" && RE_ITEM.test(v))) return `on.item: must match ${RE_ITEM}, got ${quote(v)}`;
      if (itemPair) {
        const l = w.ledger;
        if (!(typeof l === "string" && l.startsWith("/") && !l.includes("\0") && !l.split("/").includes(".."))) return `on.ledger: must be an absolute ENS_DIR without .., got ${quote(l)}`;
      }
      return null;
    }
    case "run":
      return typeof v === "string" && RE_TASK_RUN.test(v) ? null : `on.run: must look like G3.T2/r1, got ${quote(v)}`;
    case "at":
      return parseTs(v) !== null ? null : `on.at: must be an ISO time with offset like 2026-12-18T10:59:37+05:30, got ${quote(v)}`;
    case "pin": {
      if (typeof v !== "string" || !RE_STEP.test(v)) return `on.pin: must be a step name matching ${RE_STEP}, got ${quote(v)}`;
      if (has(w, "was") && !(typeof w.was === "string" && RE_SHA.test(w.was))) return `on.was: must be a lowercase sha256 (64 hex), got ${quote(w.was)}`;
      return null;
    }
    case "sitting_step":
      return typeof v === "string" && RE_SITTING.test(v) ? null : `on.sitting_step: must match ${RE_SITTING}, got ${quote(v)}`;
    case "file": {
      if (typeof v !== "string" || v === "") return `on.file: must be a non-empty path, got ${quote(v)}`;
      if (v.includes("\0")) return "on.file: must not contain NUL";
      if (v.split("/").includes("..")) return `on.file: must not climb with .., got ${quote(v)}`;
      return null; // an absolute path is allowed here; append checks it against ENS_DIR and the configured roots
    }
    case "note":
      return isObj(v) && typeof v.kind === "string" ? null : `on.note: must be an object with a string "kind", got ${quote(v)}`;
    case "owner":
      return typeof v === "string" && v !== "" ? null : `on.owner: must be a non-empty string, got ${quote(v)}`;
    default:
      return `on: unknown wait ${quote(k)}; allowed: task, item, run, at, file, note, pin, sitting_step, owner`;
  }
}

const OWNER_NEEDS_ITEM = `on.owner: an owner wait must be linked to an item: [{"owner":"<what>"},{"item":"I23"}]`;

export function validateWait(on: unknown): string | null {
  const parts = Array.isArray(on) ? on : [on];
  if (parts.length === 0) return "on: array of waits must not be empty";
  for (const w of parts) {
    const e = checkWait(w);
    if (e) return e;
  }
  if (parts.some((w) => has(w as object, "owner")) && !parts.some((w) => has(w as object, "item"))) return OWNER_NEEDS_ITEM;
  return null;
}

/** Pin waits inside `on`: [{step, was?}]. */
export function waitPins(on: unknown): { step: string; was?: string }[] {
  const out: { step: string; was?: string }[] = [];
  for (const w of waitParts(on)) if (isObj(w) && typeof w.pin === "string") out.push({ step: w.pin, was: typeof w.was === "string" ? w.was : undefined });
  return out;
}

/** Ledgers named by cross-ledger item waits inside `on`: [{item, ledger}]. */
export function waitLedgers(on: unknown): string[] {
  const out: string[] = [];
  for (const w of waitParts(on)) if (isObj(w) && typeof w.item === "string" && typeof w.ledger === "string") out.push(w.ledger);
  return out;
}

/** File paths named by file waits inside `on`. */
export function waitFilePaths(on: unknown): string[] {
  const out: string[] = [];
  for (const w of waitParts(on)) if (isObj(w) && typeof w.file === "string") out.push(w.file);
  return out;
}

/** Ids that legacy (no `v`) ledger lines already hold, for ids that fail today's format. Read lazily: only when a format check fails. */
export type LegacyIds = { item: Set<string>; task: Set<string> };
export type LegacyLookup = () => LegacyIds;

/** Every item id any line of the ledger names (d.item, d.id, d.ids, legacy lines included). */
export function itemIdsSeen(lines: string[]): Set<string> {
  const out = new Set<string>();
  for (const raw of lines) {
    let o: unknown;
    try { o = JSON.parse(raw); } catch { continue; }
    if (!isObj(o) || !isObj(o.d)) continue;
    if (typeof o.d.item === "string") out.add(o.d.item);
    if (typeof o.d.id === "string") out.add(o.d.id);
    if (Array.isArray(o.d.ids)) for (const x of o.d.ids) if (typeof x === "string") out.add(x);
  }
  return out;
}

/** The next free owner item id: I<n+1>, n the highest numeric I<digits> id seen. */
export function nextItemId(seen: Set<string>): string {
  let n = 0;
  for (const id of seen) { const m = /^I(\d+)$/.exec(id); if (m && Number(m[1]) > n) n = Number(m[1]); }
  return `I${n + 1}`;
}

/** Ids named by legacy lines: items and tasks named by legacy lines (d.item, d.task). */
export function legacyIds(lines: string[]): LegacyIds {
  const out: LegacyIds = { item: new Set(), task: new Set() };
  for (const raw of lines) {
    let o: unknown;
    try { o = JSON.parse(raw); } catch { continue; }
    if (!isObj(o) || "v" in o || !isObj(o.d)) continue;
    if (typeof o.d.item === "string") out.item.add(o.d.item); // any legacy line naming it: the reducer already tracks it as an item
    if (typeof o.d.task === "string") out.task.add(o.d.task);
  }
  return out;
}

// Creating fields never take a legacy id: a new item or task must match the format.
const CREATES = new Set(["OwnerItemQueued.item", "TaskAdded.task"]);
let lookupCtx: { name: string; known?: LegacyLookup } = { name: "" };

function legacyOk(field: string, kind: "item" | "task", v: unknown): boolean {
  if (typeof v !== "string" || !lookupCtx.known || CREATES.has(`${lookupCtx.name}.${field}`)) return false;
  return lookupCtx.known()[kind].has(v);
}

function checkType(field: string, type: string, v: unknown): string | null {
  const bad = (want: string) => `d.${field}: must be ${want}, got ${quote(v)}`;
  switch (type) {
    case "retires": return (Array.isArray(v) && v.every((x) => typeof x === "string" && x.trim() !== "")) || (typeof v === "string" && /^none: \S/.test(v)) ? null : bad('an array of mechanism ids, or "none: <reason>"');
    case "s": return typeof v === "string" ? null : bad("a string");
    case "n": return typeof v === "number" && Number.isFinite(v) ? null : bad("a number");
    case "b": return typeof v === "boolean" ? null : bad("a boolean");
    case "o": return isObj(v) ? null : bad("an object");
    case "any": return null;
    case "[s]": return Array.isArray(v) && v.every((x) => typeof x === "string") ? null : bad("an array of strings");
    case "[task]": return Array.isArray(v) && v.every((x) => typeof x === "string" && RE_TASK.test(x)) ? null : bad(`an array of task ids matching ${RE_TASK}`);
    case "goal": return typeof v === "string" && RE_GOAL.test(v) ? null : bad(`a goal id matching ${RE_GOAL}`);
    case "task": return typeof v === "string" && (RE_TASK.test(v) || legacyOk(field, "task", v)) ? null : bad(`a task id matching ${RE_TASK} or an id a legacy line already holds (unknown legacy id)`);
    case "run": return typeof v === "string" && RE_RUN.test(v) ? null : bad(`a run id matching ${RE_RUN}`);
    case "item": return typeof v === "string" && (RE_ITEM.test(v) || legacyOk(field, "item", v)) ? null : bad(`an item id matching ${RE_ITEM} or an id a legacy line already holds (unknown legacy id)`);
    case "at": return parseTs(v) !== null ? null : bad("an ISO time with offset like 2026-12-18T10:59:37+05:30");
    case "wait": return validateWait(v);
    case "int": return typeof v === "number" && Number.isInteger(v) ? null : bad("an integer");
    case "int0": return typeof v === "number" && Number.isInteger(v) && v >= 0 ? null : bad("a non-negative integer");
    case "lineage": return typeof v === "string" && RE_TASK_RUN.test(v) ? null : bad("a lineage id <task>/<run> like G12.D/r3");
    case "instance": return typeof v === "string" && RE_INSTANCE.test(v) ? null : bad("an instance id <task>/<run>#<n> like G12.D/r3#0");
    case "eid": return typeof v === "string" && RE_EVENT_ID.test(v) ? null : bad("an event id of at most 200 characters from A-Z a-z 0-9 . _ / # : @ -");
    case "int+": return typeof v === "number" && Number.isInteger(v) && v > 0 ? null : bad("a positive integer");
    case "s+": return typeof v === "string" && v.trim() !== "" ? null : bad("a non-empty string");
    case "rate": return typeof v === "number" && Number.isFinite(v) && v >= 1 && v <= 10 ? null : bad("a rate from 1 to 10");
    case "milestone": return typeof v === "string" && RE_MILESTONE.test(v) ? null : bad(`a milestone id matching ${RE_MILESTONE}`);
    case "agent": return typeof v === "string" && RE_AGENT.test(v) ? null : bad("backend, backend:<goal> like backend:G3, or leader:<name> for a sub-program's leader");
    case "[goal]": return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && RE_GOAL.test(x)) && new Set(v).size === v.length ? null : bad(`a non-empty array of distinct goal ids matching ${RE_GOAL}`);
    case "[ch]": return Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && RE_CH.test(x)) ? null : bad(`a non-empty array of CH ids matching ${RE_CH}`);
    case "sitting": return typeof v === "string" && RE_SITTING.test(v) ? null : bad(`a sitting step id matching ${RE_SITTING}`);
    case "path": return typeof v === "string" && v !== "" && !v.includes("\0") && !v.split("/").includes("..") ? null : bad("a non-empty path without NUL or ..");
    case "sha": return typeof v === "string" && RE_SHA.test(v) ? null : bad("a lowercase sha256 (64 hex)");
    case "uuid": return typeof v === "string" && RE_UUID.test(v) ? null : bad("a session id in UUID form (36 chars)");
    case "tokens": {
      const ok = isObj(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => ["in", "out", "cache_read", "cache_write"].includes(k) && typeof v[k] === "number" && Number.isFinite(v[k]) && v[k] >= 0);
      return ok ? null : bad('an object with some of in, out, cache_read, cache_write (non-negative numbers)');
    }
    case "lines": {
      const ok = isObj(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => ["added", "removed"].includes(k) && typeof v[k] === "number" && Number.isFinite(v[k]) && v[k] >= 0);
      return ok ? null : bad('an object with some of added, removed (non-negative numbers)');
    }
    case "for": {
      const okKeys = isObj(v) && Object.keys(v).every((k) => k === "ledger" || k === "goal" || k === "task");
      if (!okKeys || !isObj(v) || typeof v.ledger !== "string") return bad('an object {"ledger":"<abs ENS_DIR>","goal":"G1","task":"G1.T1"} (goal and task optional)');
      if (!v.ledger.startsWith("/") || v.ledger.includes("\0") || v.ledger.split("/").includes("..")) return bad("a for.ledger that is an absolute path without ..");
      if (has(v, "goal") && !(typeof v.goal === "string" && RE_GOAL.test(v.goal))) return bad(`a for.goal matching ${RE_GOAL}`);
      if (has(v, "task") && !(typeof v.task === "string" && RE_TASK.test(v.task))) return bad(`a for.task matching ${RE_TASK}`);
      return null;
    }
    case "tests": {
      const ok = isObj(v) && Object.keys(v).length === 2 && ["passed", "failed"].every((k) => has(v, k) && Number.isInteger(v[k]) && v[k] >= 0);
      return ok ? null : bad('an object {"passed": int, "failed": int}');
    }
    case "produces": {
      if (!isObj(v) || Object.keys(v).length !== 1) return bad('one of {"pin":"<STEP>"} or {"sitting_step":"<id>"}');
      if (has(v, "pin")) return typeof v.pin === "string" && RE_STEP.test(v.pin) ? null : bad(`{"pin": a step name matching ${RE_STEP}}`);
      if (has(v, "sitting_step")) return typeof v.sitting_step === "string" && RE_SITTING.test(v.sitting_step) ? null : bad(`{"sitting_step": an id matching ${RE_SITTING}}`);
      return bad('one of {"pin":"<STEP>"} or {"sitting_step":"<id>"}');
    }
    default:
      if (type.startsWith("e:")) {
        const allowed = type.slice(2).split("|");
        return typeof v === "string" && allowed.includes(v) ? null : bad(`one of ${allowed.join("|")}`);
      }
      return null;
  }
}

/** Validate an event as `append` does. Returns an error message or null. */
export function validateEvent(by: unknown, name: unknown, d: unknown, legacy = false, known?: LegacyLookup): string | null {
  lookupCtx = { name: typeof name === "string" ? name : "", known };
  const side = sideOf(by);
  if (side === null) return `by: must be lead, backend or backend:<goal> like backend:G3, got ${quote(by)}`;
  if (typeof name !== "string" || !has(EVENTS, name)) {
    return `ev: unknown event ${quote(name)}; see the event table in core/SPEC.md`;
  }
  const spec = EVENTS[name];
  if (spec.side !== side && !EITHER_SIDE.has(name)) return `by: ${name} is written by ${spec.side}, not ${quote(by)}`;
  if (!isObj(d)) return "d: must be a JSON object";
  if (has(d, "ts")) return "d.ts: not allowed; the tool stamps the time";
  for (const [f, t] of Object.entries(spec.req)) {
    if (!has(d, f)) return `d.${f}: required (${t})`;
    const e = checkType(f, t, d[f]);
    if (e) return e;
  }
  for (const f of Object.keys(d)) {
    if (has(spec.req, f)) continue;
    if (f === "expires" && !mayExpire(name)) return `d.expires: not allowed for ${name}; only a Cmd* line other than CmdRelease may carry it`;
    if (has(spec.opt, f)) {
      const e = checkType(f, spec.opt[f], d[f]);
      if (e) return e;
    } else if (has(COMMON_OPT, f)) {
      const e = checkType(f, COMMON_OPT[f], d[f]);
      if (e) return e;
    } else if (!spec.anyFields) {
      const allowed = [...Object.keys(spec.req), ...Object.keys(spec.opt), ...Object.keys(commonOpt(name))];
      return `d.${quote(f)}: not allowed for ${name}; allowed: ${allowed.join(", ")}`;
    } else if (f === "__proto__") {
      return "d.__proto__: not allowed";
    }
  }
  if (name === "OwnerItemAnswered" && !legacy) {
    // An owner answer traces to the owner's words: it names the CmdAnswer it came from. A choice made for the owner is a Note decision.
    if (has(d, "decided")) return "d.decided: not allowed; a choice taken for the owner is a Note kind=decision, not an answer";
    if (typeof d.cmd_ts !== "string") return "d.cmd_ts: required (s); an answer names the CmdAnswer (the owner's words) it came from";
  }
  if (!legacy && has(CODE_ONLY, name)) {
    for (const f of name === "TaskStarted" ? ["arm", "p_arm"] : []) if (has(d, f)) return `d.${f}: not allowed on any line`;
  }
  const le = lineageShape(name, d);
  if (le) return le;
  const pe = priorityShape(name, d);
  if (pe) return pe;
  if (name === "Note" && d.kind === "decision" && d.basis === "recommended") {
    if (typeof d.choice !== "string" || d.choice.trim() === "") return "d.choice: a default-taken decision needs the option taken, a non-empty string";
    if (has(d, "item") || has(d, "rule")) return 'd.basis: "recommended" is a default taken with no owner item and no rule; leave out item and rule';
  } else if (name === "Note" && d.kind === "decision") {
    if (typeof d.item !== "string" || !(RE_ITEM.test(d.item) || legacyOk("item", "item", d.item))) return `d.item: a decision note needs the item it closes, matching ${RE_ITEM} or an id a legacy line already holds (unknown legacy id)`;
    if (typeof d.choice !== "string" || d.choice === "") return "d.choice: a decision note needs the option taken, a non-empty string";
    if (parseTs(d.rule) === null) return "d.rule: a decision note needs the ts of the RuleAdopted line it acts under";
  }
  for (const f of FREE_TEXT) {
    if (has(d, f) && typeof d[f] === "string" && RE_CLOCK.test(d[f])) {
      return `d.${f}: must not start with a clock time; the tool stamps times`;
    }
  }
  return null;
}

/**
 * Rules that bind only a new owner item (the ledger's `prioritizer` setting decides whether a breach is a warning or a rejection; "off" skips them):
 * a preference is never an owner item, and an item names its class. Returns a message or null.
 */
export function ownerItemRules(name: string, d: Obj): string | null {
  if (name !== "OwnerItemQueued") return null;
  if (d.kind === "decision") return "d.kind: decision is not an owner item; nothing waits on the owner for a preference. Take the recommended default and record it: Note {\"kind\":\"decision\",\"basis\":\"recommended\",\"choice\":...,\"why\":...}";
  if (!has(d, "class")) return `d.class: required (one of ${OWNER_CLASSES.join("|")}); an owner item is only for what only the owner can give`;
  if (has(d, "for") && !has(d, "goal")) return "d.goal: an item with for needs goal, the program goal of this ledger it holds up";
  return null;
}

/**
 * owner_cards rule: an owner item with a shell `command` outside kind/class identity or physical is a shell card the owner
 * should not get; it goes through the sha-pinned tap route (`tap` = the route's id). Returns a message or null.
 */
export function ownerCardRule(name: string, d: Obj): string | null {
  if (name !== "OwnerItemQueued" || !has(d, "command")) return null;
  const exempt = (v: unknown) => v === "identity" || v === "physical";
  // class decides when present, so kind "identity" cannot carry a root/host command past the rule (critic r1)
  if (has(d, "class") ? exempt(d.class) : exempt(d.kind)) return null;
  return 'owner cards: d.command is a shell line for the owner; owner shell cards are only for identity, 2FA and physical presence. Route it through the tap route: give "tap" (the route\'s id) instead of "command"';
}

/**
 * Run-data rules that the ledger's `prioritizer` setting turns into a warning or a rejection (see ens.ts): a full agent id,
 * a hash given without its path, and numbers a caller wrote by hand that only the transcript reader may write.
 */
export function runDataRules(name: string, d: Obj, lines: string[] = []): string[] {
  const out: string[] = [];
  if ((name === "TaskStarted" || name === "RunEnded") && has(d, "agent") && !(typeof d.agent === "string" && RE_UUID.test(d.agent))) {
    // A non-agent runner names itself in free text. RunEnded takes the runner of its run's TaskStarted.
    const runner = name === "TaskStarted" ? d.runner : startedRunner(d, lines);
    // A seat's agent is a Paseo agent too, so it takes the same rule as an agent run.
    if (runner === undefined || runner === "agent" || isSeat({ runner })) out.push(`d.agent: must be the full Paseo agent id (36-char UUID), got ${quote(d.agent)}; a run with no agent takes "runner":"${RUNNERS.slice(1).filter((r) => r !== "seat").join("|")}"`);
  }
  if (name === "TaskStarted") {
    for (const k of ["skill", "brief"]) if (has(d, `${k}_hash`) && !has(d, k)) out.push(`d.${k}_hash: give d.${k} (the path) and let the tool compute the hash; a hash alone is self-declared`);
  }
  if (name === "RunEnded") {
    for (const f of CODE_ONLY.RunEnded) if (has(d, f)) out.push(`d.${f}: set by the tool from the session transcript (give d.session); a hand-written value is not accepted`);
  }
  return out;
}

/** The runner a run's TaskStarted gave (undefined when none, or no such line). */
function startedRunner(d: Obj, lines: string[]): unknown {
  let r: unknown;
  for (const raw of lines) {
    let o: unknown;
    try { o = JSON.parse(raw); } catch { continue; }
    if (isObj(o) && "v" in o && o.ev === "TaskStarted" && isObj(o.d) && o.d.task === d.task && o.d.run === d.run) r = o.d.runner;
  }
  return r;
}

/** RunEnded.agent must be the agent the run's TaskStarted named. Needs the ledger. */
export function endCheck(name: string, d: Obj, lines: string[]): string | null {
  if (name !== "RunEnded" || typeof d.agent !== "string") return null;
  let started: unknown;
  let seen = false;
  for (const raw of lines) {
    let o: unknown;
    try { o = JSON.parse(raw); } catch { continue; }
    if (!isObj(o) || !("v" in o) || o.ev !== "TaskStarted" || !isObj(o.d) || o.d.task !== d.task || o.d.run !== d.run) continue;
    started = o.d.agent; seen = true;
  }
  if (seen && started !== d.agent) return `d.agent: ${quote(d.agent)} is not the agent ${quote(started)} that TaskStarted named for ${quote(`${d.task}/${d.run}`)}`;
  return null;
}

/** Shape rules of the lineage events that need only the event itself. */
function lineageShape(name: string, d: Obj): string | null {
  if (name === "LineageSet" && !["tokens", "wall_minutes", "turns", "defer_minutes", "action"].some((k) => has(d, k))) return "d: LineageSet needs at least one of tokens, wall_minutes, turns, defer_minutes, action";
  if (name === "InstanceStarted" || name === "InstanceEnded" || name === "LineageParked") {
    if (typeof d.instance_id === "string" && !d.instance_id.startsWith(`${d.lineage_id}#`)) return `d.instance_id: ${quote(d.instance_id)} does not belong to lineage ${quote(d.lineage_id)}`;
  }
  return null;
}

/** Shape rules of the prioritizer fields that need only the event itself. */
function priorityShape(name: string, d: Obj): string | null {
  const nonEmpty = (k: string) => typeof d[k] === "string" && d[k].trim() !== "";
  if (name === "GoalAdded") {
    const k = d.kind;
    if (has(d, "serves") && k !== "internal" && k !== "program") return 'd.serves: only an internal or program goal serves other goals; set "kind"';
    if (k === "internal" && !has(d, "serves")) return 'd.serves: an internal goal must name the owner goals it serves, like ["G3"]';
    if (k === "internal" && has(d, "owner_rank")) return "d.owner_rank: an internal goal has no owner order; only owner and program goals take owner_rank";
    if (Array.isArray(d.serves) && d.serves.includes(d.goal)) return "d.serves: a goal cannot serve itself";
    if (k === "program" && !has(d, "ledger")) return 'd.ledger: a program goal needs the absolute ENS_DIR of its sub-program, like "/abs/dir"';
    if (has(d, "ledger") && k !== "program") return 'd.ledger: only a program goal has a ledger; set "kind":"program"';
    if (has(d, "ledger") && !(typeof d.ledger === "string" && d.ledger.startsWith("/") && !d.ledger.includes("\0") && !d.ledger.split("/").includes(".."))) return `d.ledger: must be an absolute path without .., got ${quote(d.ledger)}`;
  }
  if (name === "CmdHold" && !has(d, "end") && !nonEmpty("owner_words")) return "d.end: give end (ISO time with offset), or owner_words (the owner's own words) for a hold that lasts until released";
  if (name === "HoldSet" && !has(d, "end") && typeof d.cmd_ts !== "string") return "d.end: give end (ISO time with offset), or cmd_ts naming the CmdHold with no end that the owner gave";
  if (name === "PrioritySet" || name === "CmdPriority") {
    if (d.profile === "fixed_date" && !has(d, "date")) return 'd.date: required with "profile":"fixed_date" (ISO time with offset)';
    if (has(d, "date") && d.profile !== "fixed_date") return 'd.date: only with "profile":"fixed_date"';
    const valued = has(d, "rate") || has(d, "profile") || has(d, "sub_order");
    if (valued && !nonEmpty("why")) return "d.why: a rate, profile or sub_order needs the evidence for it in why";
    if (name === "PrioritySet" && valued && typeof d.cmd_ts !== "string") return "d.cmd_ts: a rate, profile or sub_order is written from the lead's CmdPriority; give its cmd_ts";
    if (name === "CmdPriority") {
      if (d.profile === "expedite" && !nonEmpty("owner_words")) return 'd.owner_words: "profile":"expedite" only from the owner\'s own words ("#n first"); quote them';
      if (has(d, "sub_order") && !nonEmpty("owner_words")) return "d.owner_words: sub_order only from the owner's own words; quote them";
    }
  }
  return null;
}

/** Validate a stored ledger line object (after JSON.parse). */
export function validateLine(o: unknown, known?: LegacyLookup): string | null {
  if (!isObj(o)) return "line is not a JSON object";
  if (parseTs(o.ts) === null) return `ts: must be an ISO time with offset, got ${quote(o.ts)}`;
  let d = o.d;
  // The verdict enum is for `ens append` only: stored lines may carry any verdict (older ledgers hold "PASS-WITH-FIXES", free text).
  if (o.ev === "RunEnded" && isObj(d) && "verdict" in d) { const { verdict: _v, ...rest } = d; d = rest; }
  return validateEvent(o.by, o.ev, d, !("v" in o), "v" in o ? known : undefined); // legacy lines get no leniency: they stay flagged
}

/** The serialised line `append` writes. Key order is fixed. */
export function buildLine(ts: string, by: By, name: string, d: Obj): string {
  return JSON.stringify({ ts, by, ev: name, d, v: 1 });
}

export function lineTooLong(line: string): boolean {
  return Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES;
}

/** Checks that need the ledger as it stands (append reads it): a rule must rest on an owner's CmdRule, an answer on a CmdAnswer or CmdFeedback, a decision on a rule. */
export function crossCheck(name: string, d: Obj, lines: string[]): string | null {
  if (name === "HoldSet" && !has(d, "end")) {
    for (const raw of lines) {
      let o: unknown;
      try { o = JSON.parse(raw); } catch { continue; }
      if (isObj(o) && o.ev === "CmdHold" && o.ts === d.cmd_ts && isObj(o.d) && o.d.scope === d.scope && !has(o.d, "end")) return null;
    }
    return `d.cmd_ts: names no CmdHold for scope ${quote(d.scope)} with no end in the ledger, got ${quote(d.cmd_ts)}; an open-ended hold rests on the owner's CmdHold without end (or give end)`;
  }
  if (name !== "RuleAdopted" && name !== "OwnerItemAnswered" && !(name === "Note" && d.kind === "decision" && d.basis !== "recommended")) return null;
  const seen: { ts: string; ev: string; d: Obj }[] = [];
  for (const raw of lines) {
    let o: unknown;
    try { o = JSON.parse(raw); } catch { continue; }
    if (isObj(o) && typeof o.ts === "string" && typeof o.ev === "string" && isObj(o.d)) seen.push({ ts: o.ts, ev: o.ev, d: o.d });
  }
  if (name === "OwnerItemAnswered") {
    const cmd = seen.find((x) => x.ts === d.cmd_ts && ((x.ev === "CmdAnswer" && x.d.item === d.item) || (x.ev === "CmdFeedback" && x.d.about === d.item)));
    return cmd ? null : `d.cmd_ts: names no CmdAnswer (or CmdFeedback about the item) for ${quote(d.item)} in the ledger, got ${quote(d.cmd_ts)}; an answer rests on the owner's words`;
  }
  if (name === "RuleAdopted") {
    const cmd = seen.find((x) => x.ev === "CmdRule" && x.ts === d.cmd_ts);
    if (!cmd) return `d.cmd_ts: names no CmdRule in the ledger, got ${quote(d.cmd_ts)}; a rule rests on the owner's CmdRule`;
    if (cmd.d.quoted !== d.quoted) return "d.quoted: must equal the text of that CmdRule exactly";
    return null;
  }
  if (!seen.some((x) => x.ev === "OwnerItemQueued" && x.d.item === d.item)) return `d.item: ${quote(d.item)} is not an item in the ledger`;
  if (!seen.some((x) => x.ev === "RuleAdopted" && x.ts === d.rule)) return `d.rule: names no RuleAdopted line, got ${quote(d.rule)}; a decision for the owner needs a rule`;
  return null;
}

/** TaskStarted needs the ledger: the task was added (TaskAdded on a `v` line), or only legacy lines name it; and the same task+run is not already open. */
export function startCheck(name: string, d: Obj, lines: string[], dir?: string): string | null {
  const seatEv = seatTaskCheck(name, d, lines);
  if (seatEv) return seatEv;
  if (name !== "TaskStarted" || typeof d.task !== "string") return null;
  let added = false;
  let legacySeen = false;
  let open = false;
  let addedGoal: unknown;
  const openRuns = new Set<string>(); // every run of this task that is open (for the one-open-seat-run rule)
  for (const raw of lines) {
    let o: unknown;
    try { o = JSON.parse(raw); } catch { continue; }
    if (!isObj(o) || !isObj(o.d) || o.d.task !== d.task) continue;
    if (!("v" in o)) { legacySeen = true; continue; }
    if (o.ev === "TaskAdded") { added = true; addedGoal = o.d.goal; }
    else if (o.ev === "TaskStarted") { openRuns.add(String(o.d.run)); if (o.d.run === d.run) open = true; }
    else if (["RunEnded", "RunLost", "RunError", "RunStopped"].includes(String(o.ev)) && typeof o.d.run === "string") { openRuns.delete(o.d.run); if (o.d.run === d.run) open = false; }
  }
  if (open) return `d.run: ${quote(`${d.task}/${d.run}`)} is already open (TaskStarted without a RunEnded, RunLost, RunError or RunStopped); use a new run id`;
  if (!added && !legacySeen) return `d.task: ${quote(d.task)} has no TaskAdded in the ledger; append TaskAdded for it first`;
  const isSeatTask = d.task.endsWith(`.${SEAT}`);
  if (isSeatTask && !isSeat(d)) return `d.runner: ${quote(d.task)} is a seat task (it ends .${SEAT}); it can be started only with "runner":"seat"`;
  if (isSeat(d)) {
    const m = RE_SEAT_TASK.exec(d.task);
    if (!m) return `d.task: a seat run needs a task id of the form G<n>.${SEAT}, got ${quote(d.task)}`;
    if (addedGoal !== m[1]) return `d.task: ${quote(d.task)} needs a TaskAdded whose goal is ${quote(m[1])} in the ledger, got ${added ? quote(addedGoal) : "none"}`;
    const bad = seatBriefProblem(d.brief, dir);
    if (bad) return bad;
    if (openRuns.size > 0) {
      const other = [...openRuns][0];
      return `d.run: seat task ${quote(d.task)} already has an open run ${quote(`${d.task}/${other}`)}; end it first: RunEnded status=done note=relabelled (brief change) or RunLost (agent gone)`;
    }
  }
  return null;
}

const RE_SEAT_TASK = new RegExp(`^(G\\d+)\\.${SEAT}$`);

/** A seat's brief must be a path inside ENS_DIR itself (not a configured root): relative without "..", or absolute under `dir` when the caller gave it. */
function seatBriefProblem(brief: unknown, dir?: string): string | null {
  if (typeof brief !== "string" || brief === "") return `d.brief: a seat run needs brief, the path of its brief file inside ENS_DIR`;
  if (brief.includes("\0")) return `d.brief: must not contain a NUL byte`;
  let rel = brief;
  if (brief.startsWith("/")) {
    const base = dir?.replace(/\/+$/, "");
    if (!base || !brief.startsWith(base + "/")) return `d.brief: a seat's brief must be a path inside ENS_DIR (a relative path, or an absolute one under it), got ${quote(brief)}`;
    rel = brief.slice(base.length + 1);
  }
  if (rel.split("/").includes("..")) return `d.brief: a seat's brief must stay inside ENS_DIR itself, not use "..", got ${quote(brief)}`;
  return null;
}

/** A seat task only starts and ends runs: no ready, wait, done, fail or miss, and no deps, produces or cap_runs. Needs no ledger. */
export function seatTaskCheck(name: string, d: Obj, _lines: string[]): string | null {
  if (typeof d.task !== "string" || !d.task.endsWith(`.${SEAT}`)) return null;
  if (["TaskReady", "TaskWaiting", "TaskDone", "TaskFailed", "PlanningMiss"].includes(name)) return `d.task: ${quote(d.task)} is a seat task; a seat task only starts and ends runs; cancel it with TaskCancelled`;
  if (name === "TaskAdded") for (const k of ["deps", "produces", "cap_runs"]) if (has(d, k)) return `d.${k}: a seat task (${quote(d.task)}) takes no deps, produces or cap_runs`;
  return null;
}

/** Help text generated from the event table that validates. One event, or all. Null for an unknown name. */
export function eventHelp(name?: string): string | null {
  const fmt = (f: Fields) => Object.entries(f).map(([k, t]) => `${k}:${t}`).join(" ") || "-";
  const one = (n: string) => {
    const s = EVENTS[n];
    return `${n} (written by ${s.side})\n  required: ${fmt(s.req)}\n  optional: ${fmt(s.opt)} + ${fmt(commonOpt(n))}${s.anyFields ? " + any other field" : ""}${HELP_NOTES[n] ? "\n  note: " + HELP_NOTES[n] : ""}`;
  };
  if (name !== undefined) return has(EVENTS, name) ? one(name) + "\n" + TYPES : null;
  return `usage: ens append <Event> '<json d>' [--by lead|backend|backend:<goal>]\n${Object.keys(EVENTS).map(one).join("\n")}\n${TYPES}`;
}
const HELP_NOTES: { [ev: string]: string } = {
  TaskStarted: 'agent is the full Paseo agent id (36-char UUID; a short id is a warning, or a rejection under "prioritizer":"enforce"). skill and brief are paths of the skill and brief files; ens computes skill_hash and brief_hash (sha256) from them. arm, trait_set, ch_id, p_arm and rule_version are rejected: the tool sets them (trait_set, ch_id and rule_version are copied from the run\'s BriefSealed line; a sealed run needs brief, and its hash must match the seal)',
  BriefSealed: 'written only by "ens seal-brief <task>/<run> --class c --model m --brief <path>"; "ens append" refuses it. No line carries arm or p_arm',
  RunEnded: 'give session (the Claude Code session id) and ens reads cost, api_ms, tokens and lines from the transcript named in ens.config.json "transcripts"; no cost line there: cost_missing. Those fields are set by the tool only. agent, if given, must equal the TaskStarted agent',
  OwnerItemQueued: 'unless ens.config.json sets "prioritizer":"off", class is required and kind "decision" is refused (a warning under the default "warn", a rejection under "enforce"): only what only the owner can give waits on them. A preference takes the recommended default: Note {"kind":"decision","basis":"recommended","choice":"..","why":".."}. With for, the item serves a sub-program (goal = its program goal here)',
  TaskWaiting: 'on may be {"item":"I3","ledger":"<abs ENS_DIR of the ledger that holds the item>"}: a tap queued in the top ledger',
  LineageSet: 'lineage is <task>/<run> of a started run. Each LineageSet merges over the earlier ones; give at least one key. Read the effective config with "ens lineage show <lineage> --json". Prefer "ens lineage set"',
  RespawnRequested: 'written by "ens respawn <lineage> [--traits <id>|none] --why TEXT": only the backend or the lead, never the lineage\'s own agent (a rule for callers; ens cannot tell who calls). v1: traits must equal the sealed trait_set or none',
  InstanceStarted: 'written only by "ens ingest-lineage" from pcic\'s lineage log; "ens append" refuses it. The row\'s fields are kept as given (a row ts becomes row_ts)',
  InstanceEnded: 'written only by "ens ingest-lineage"; "ens append" refuses it. reason respawn or killed closes the matching request in "ens lineage requests"',
  LineageParked: 'written only by "ens ingest-lineage"; "ens append" refuses it. Lifted by ClearResumed with unpark true',
  TamperAcknowledged: 'the lead or the backend writes it: it clears the ledger-tampered error once the cause is known and the lost lines are recovered or written off',
  Note: 'a default taken: {"kind":"decision","basis":"recommended","choice":"..","why":".."} (no item, no rule); {"kind":"default-taken",...} is accepted too',
};
const TYPES = "types: s string, s+ non-empty string, n number, int integer, int+ positive integer, b boolean, o object, any any value, [x] array of x, at ISO time with offset, e:a|b one of a,b, goal G1, task G1.T1, run r1, item I1, milestone M1, agent backend|backend:G1|leader:<name>, rate 1-10, wait typed wait object(s), for {ledger,goal?,task?}, tests {passed,failed}, produces {pin}|{sitting_step}, path a file path without .., sha lowercase sha256, uuid 36-char session id, tokens {in,out,cache_read,cache_write}, lines {added,removed}";
