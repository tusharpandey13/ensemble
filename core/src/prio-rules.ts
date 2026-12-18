// Append-time rules of the prioritizer that need the ledger as it stands. Pure over the reduced state.
import { RE_GOAL, quote } from "./events.ts";
import type { Obj, By } from "./events.ts";
import type { State } from "./reduce.ts";
import type { Tree } from "./tree.ts";
import { DEFAULT_RATE, hasRate } from "./priority.ts";

/** Task, run and milestone events: written only by the goal's owner, and never on a program goal. */
const OWNED_EVENTS = new Set(["TaskAdded", "TaskReady", "TaskStarted", "TaskWaiting", "TaskDone", "TaskFailed", "TaskCancelled", "PlanningMiss", "RunEnded", "RunLost", "RunError", "RunStopped", "RunInterrupted", "MilestoneSet", "MilestoneReached"]);
/** What a previous owner may still write to close out work it started: it ends runs and records the task's outcome while the task is `running`. */
const DRAIN_EVENTS = new Set(["RunEnded", "RunLost", "RunError", "RunStopped", "RunInterrupted", "TaskDone", "TaskFailed", "TaskWaiting"]);

export type Need = "no" | "scan" | "yes";

/**
 * Does `append` need the reduced ledger to check this event?
 * "scan": only when the ledger holds a GoalOwnerSet or a program goal (the caller checks with `ledgerUsesOwnership`); until then these events are unrestricted.
 */
export function needsState(by: By, name: string, d: Obj): Need {
  if (name === "GoalOwnerSet" || name === "PriorityReviewed" || name === "MilestoneSet" || name === "MilestoneReached") return "yes";
  if (name === "OwnerItemQueued") return d.for !== undefined ? "yes" : "no";
  if (name === "GoalAdded") return d.kind !== undefined || d.serves !== undefined || d.owner_rank !== undefined ? "yes" : "no";
  if (name === "PrioritySet") return d.rate !== undefined || d.profile !== undefined || d.sub_order !== undefined ? "yes" : "no";
  if (OWNED_EVENTS.has(name)) return by.startsWith("backend:") ? "yes" : "scan";
  return "no";
}

/** Cheap pre-scan for the "scan" events: does any line name an owner or a program goal? */
export function ledgerUsesOwnership(lines: string[]): boolean {
  return lines.some((l) => l.includes('"GoalOwnerSet"') || l.includes('"program"'));
}

const goalOf = (state: State, id: unknown): string | null => {
  if (typeof id !== "string") return null;
  const t = state.tasks[id];
  if (t?.goal) return t.goal;
  const i = id.indexOf(".");
  return i > 0 && RE_GOAL.test(id.slice(0, i)) ? id.slice(0, i) : null;
};

function openGoal(state: State, field: string, id: unknown): string | null {
  const g = typeof id === "string" ? state.goals[id] : undefined;
  if (!g) return `d.${field}: ${quote(id)} is not a goal in the ledger`;
  if (g.state !== "open") return `d.${field}: ${quote(id)} is ${g.state}, not open`;
  return null;
}

/** Base rate a goal has now, for the owner-order constraint: its latest rate, else the default. */
function baseRate(state: State, goal: string): number {
  let r: number | undefined;
  for (const p of state.prio.sets) if (p.goal === goal && p.rate !== undefined) r = p.rate;
  return r ?? DEFAULT_RATE;
}

/** The lead's command at `ts` for this event, or an explanation. */
function command(state: State, d: Obj, ev: string, keys: string[] = []): { c?: Obj; err?: string } {
  const same = typeof d.cmd_ts === "string" ? state.commands.filter((x) => x.ev === ev && x.ts === d.cmd_ts) : [];
  if (same.length === 0) return { err: `d.cmd_ts: names no ${ev} in the ledger, got ${quote(d.cmd_ts)}; this event settles the lead's ${ev}` };
  const ofGoal = same.filter((x) => x.d.goal === d.goal);
  if (ofGoal.length === 0) return { err: `d.goal: ${quote(d.goal)} differs from the ${ev}'s goal ${quote(same[0].d.goal)}` };
  // Commands stamped in the same second are told apart by the fields the event copies.
  const c = ofGoal.find((x) => keys.every((k) => d[k] === undefined || JSON.stringify(d[k]) === JSON.stringify(x.d[k]))) ?? ofGoal[0];
  return { c: c.d };
}

/** Is `ledger` (a real path) the sub-ledger of the program goal, or one below it in the loaded tree? Pure over the tree. */
export function inGoalTree(tree: Tree, goal: string, ledger: string, real: (p: string) => string): boolean {
  const sub = tree.subs[goal];
  if (!sub) return false;
  const want = real(ledger);
  const walk = (s: Tree["subs"][string]): boolean => real(s.ledger) === want || Object.values(s.tree.subs).some(walk);
  return walk(sub);
}

/** Returns a rejection message or null. `by` is the --by value as written. */
export function prioCheck(by: By, name: string, d: Obj, state: State): string | null {
  if (OWNED_EVENTS.has(name)) {
    const goal = name.startsWith("Milestone") || name === "TaskAdded" ? (name === "TaskAdded" ? ((d.goal as string) ?? goalOf(state, d.task)) : (d.goal as string)) : goalOf(state, d.task);
    if (goal) {
      if (state.goals[goal]?.kind === "program") return `d.${name.startsWith("Milestone") || name === "TaskAdded" ? "goal" : "task"}: ${goal} is a program goal; its tasks and milestones live in its own ledger`;
      const owner = state.prio.owners[goal]?.agent;
      const restricted = owner !== undefined || by.startsWith("backend:");
      const owns = (owner ?? "backend") === by;
      const t = typeof d.task === "string" ? state.tasks[d.task] : undefined;
      const handedOver = state.prio.owners[goal]?.line;
      // The previous owner closes out only a task whose latest run it started: before the hand-over line.
      const draining = DRAIN_EVENTS.has(name) && t?.state === "running" && t.runLine !== undefined && handedOver !== undefined && t.runLine < handedOver;
      if (restricted && !owns && !draining) {
        return `by: ${quote(by)} does not own ${goal}; its owner is ${owner ?? "backend (the remainder backend; no GoalOwnerSet for it)"}. Only the owner writes ${name} for it`;
      }
    }
  }

  switch (name) {
    case "OwnerItemQueued": {
      // A tap queued for a sub-program lives in this (the top) ledger, under the program goal on the chain.
      const g = typeof d.goal === "string" ? state.goals[d.goal] : undefined;
      if (!g || g.kind !== "program" || g.state !== "open" || !g.ledger) return `d.goal: ${quote(d.goal)} must be an open program goal of this ledger when "for" is given`;
      // Whether d.for.ledger lies in this goal's ledger tree is checked by the caller against the tree it loads (realpaths).
      return null;
    }
    case "GoalAdded": {
      for (const h of Array.isArray(d.serves) ? d.serves : []) {
        const g = state.goals[h];
        if (!g) return `d.serves: ${quote(h)} is not a goal in the ledger`;
        if (g.kind === "internal") return `d.serves: ${quote(h)} is an internal goal; an internal goal serves owner goals`;
        if (g.state !== "open") return `d.serves: ${quote(h)} is ${g.state}, not open`;
      }
      if (d.owner_rank !== undefined) {
        const cmd = typeof d.cmd_ts === "string" ? state.commands.find((c) => (c.ev === "CmdGoal" || c.ev === "CmdPriority") && c.ts === d.cmd_ts) : undefined;
        if (!cmd || typeof cmd.d.owner_words !== "string" || cmd.d.owner_words.trim() === "") return "d.owner_rank: only the owner's words set it; give cmd_ts of a CmdGoal or CmdPriority that carries owner_words";
      }
      return null;
    }
    case "PrioritySet": {
      if (d.rate === undefined && d.profile === undefined && d.sub_order === undefined) return null; // old shape: nothing to enforce
      const e = openGoal(state, "goal", d.goal);
      if (e) return e;
      const g = state.goals[d.goal as string];
      const cmd = command(state, d, "CmdPriority", ["rate", "profile", "date", "sub_order"]);
      if (cmd.err) return cmd.err;
      for (const k of ["rate", "profile", "date"]) if (d[k] !== undefined && d[k] !== cmd.c![k]) return `d.${k}: ${quote(d[k])} differs from the CmdPriority's ${quote(cmd.c![k])}; write what the lead commanded`;
      if (d.sub_order !== undefined && JSON.stringify(d.sub_order) !== JSON.stringify(cmd.c!.sub_order)) return "d.sub_order: differs from the CmdPriority's sub_order; write what the lead commanded";
      if ((d.profile === "expedite" || d.sub_order !== undefined) && !(typeof cmd.c!.owner_words === "string" && cmd.c!.owner_words.trim() !== "")) return "d.cmd_ts: expedite and sub_order rest on the owner's words; that CmdPriority has no owner_words";
      if ((d.rate !== undefined || d.profile !== undefined) && !hasRate(g)) return `d.goal: ${quote(d.goal)} has no rate of its own (an internal goal, or a program goal that serves others, ranks through the goals it serves)`;
      if (d.sub_order !== undefined && g.kind !== "program") return `d.sub_order: only a program goal has a sub-program order; ${d.goal} is not one`;
      if (typeof d.rate === "number") {
        // The owner's order is a hard constraint on base rates: a goal the owner ranked lower never gets a higher rate than one ranked above it.
        const mine = g.ownerRank;
        if (mine !== undefined) {
          for (const o of Object.values(state.goals)) {
            if (o.id === g.id || o.state !== "open" || !hasRate(o) || o.ownerRank === undefined || o.ownerRank === mine) continue;
            const r = baseRate(state, o.id);
            if (o.ownerRank < mine && d.rate > r) return `d.rate: ${d.goal} is ranked ${mine} by the owner, below ${o.id} (rank ${o.ownerRank}, rate ${r}); it cannot be rated ${d.rate}. Raise ${o.id} first, or lower this rate`;
            if (o.ownerRank > mine && d.rate < r) return `d.rate: ${d.goal} is ranked ${mine} by the owner, above ${o.id} (rank ${o.ownerRank}, rate ${r}); it cannot be rated ${d.rate}. Lower ${o.id} first, or raise this rate`;
          }
        }
      }
      return null;
    }
    case "MilestoneSet": {
      const e = openGoal(state, "goal", d.goal);
      if (e) return e;
      const m = state.prio.milestones[d.goal as string]?.find((x) => x.id === d.milestone);
      if (m?.reached) return `d.milestone: ${d.milestone} of ${d.goal} is already reached; add a new milestone id`;
      return null;
    }
    case "MilestoneReached": {
      const e = openGoal(state, "goal", d.goal);
      if (e) return e;
      const m = state.prio.milestones[d.goal as string]?.find((x) => x.id === d.milestone);
      if (!m) return `d.milestone: ${quote(d.milestone)} was never set for ${d.goal}; write MilestoneSet first`;
      if (m.reached) return `d.milestone: ${d.milestone} of ${d.goal} is already reached`;
      return null;
    }
    case "GoalOwnerSet": {
      const e = openGoal(state, "goal", d.goal);
      if (e) return e;
      const cmd = command(state, d, "CmdGoalOwner", ["agent"]);
      if (cmd.err) return cmd.err;
      if (cmd.c!.agent !== d.agent) return `d.agent: ${quote(d.agent)} differs from the CmdGoalOwner's ${quote(cmd.c!.agent)}; write what the lead commanded`;
      const isLeader = typeof d.agent === "string" && d.agent.startsWith("leader:");
      const program = state.goals[d.goal as string].kind === "program";
      if (isLeader !== program) return isLeader ? `d.agent: ${quote(d.agent)} is a sub-program's leader; only a program goal has one` : `d.agent: a program goal is owned by its sub-leader (leader:<name>), got ${quote(d.agent)}`;
      return null;
    }
    case "PriorityReviewed": {
      if (!state.goals[d.goal as string]) return `d.goal: ${quote(d.goal)} is not a goal in the ledger`;
      const cmd = command(state, d, "CmdReview", ["outcome"]);
      if (cmd.err) return cmd.err;
      if (cmd.c!.outcome !== d.outcome) return `d.outcome: ${quote(d.outcome)} differs from the CmdReview's ${quote(cmd.c!.outcome)}; write what the lead commanded`;
      if (d.outcome === "owner_item" && d.item === undefined) return 'd.item: an owner_item review names the item, like {"item":"I23"}';
      if (d.item !== undefined && !state.items[d.item as string]) return `d.item: ${quote(d.item)} is not an item in the ledger`;
      if (d.outcome === "next_step" && !(typeof d.what === "string" && d.what.trim() !== "")) return "d.what: a next_step review says what happens next (and agent, who does it)";
      return null;
    }
    default:
      return null;
  }
}
