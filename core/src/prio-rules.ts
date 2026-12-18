// Append-time rules of the prioritizer that need the ledger as it stands. Pure over the reduced state.
import { RE_GOAL, quote, sideOf } from "./events.ts";
import type { Obj, By } from "./events.ts";
import type { State } from "./reduce.ts";
import { DEFAULT_RATE } from "./priority.ts";

const PRIO_EVENTS = new Set(["MilestoneSet", "MilestoneReached", "GoalOwnerSet", "PriorityReviewed"]);
const RUN_TASK_EVENTS = new Set(["TaskAdded", "TaskReady", "TaskStarted", "TaskWaiting", "TaskDone", "TaskFailed", "TaskCancelled", "RunEnded", "RunLost", "RunError", "RunStopped", "RunInterrupted", "PlanningMiss"]);

/** Does `append` need the reduced ledger to check this event? Old events from a plain backend or the old lead never do. */
export function needsState(by: By, name: string, d: Obj): boolean {
  if (PRIO_EVENTS.has(name)) return true;
  if (name === "GoalAdded") return d.kind !== undefined || d.serves !== undefined || d.owner_rank !== undefined;
  if (name === "PrioritySet") return d.rate !== undefined || d.profile !== undefined;
  return by.startsWith("backend:") && (RUN_TASK_EVENTS.has(name) || name.startsWith("Milestone"));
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

/** Returns a rejection message or null. `by` is the --by value as written. */
export function prioCheck(by: By, name: string, d: Obj, state: State): string | null {
  // A backend:<goal> writes task, run and milestone events only for goals the leader gave it.
  if (by.startsWith("backend:") && sideOf(by) === "backend") {
    const goal = name.startsWith("Milestone") ? (d.goal as string) : RUN_TASK_EVENTS.has(name) ? (name === "TaskAdded" ? goalOf(state, d.task) ?? (d.goal as string) : goalOf(state, d.task)) : null;
    if (goal && state.prio.owners[goal]?.agent !== by) {
      const owner = state.prio.owners[goal]?.agent ?? "backend (the remainder backend; no GoalOwnerSet for it)";
      return `by: ${by} does not own ${goal}; its owner is ${owner}. Only the owner writes ${name} for it`;
    }
  }

  switch (name) {
    case "GoalAdded": {
      for (const h of Array.isArray(d.serves) ? d.serves : []) {
        const g = state.goals[h];
        if (!g) return `d.serves: ${quote(h)} is not a goal in the ledger`;
        if (g.kind === "internal") return `d.serves: ${quote(h)} is an internal goal; an internal goal serves owner goals`;
        if (g.state !== "open") return `d.serves: ${quote(h)} is ${g.state}, not open`;
      }
      if (d.owner_rank !== undefined) {
        const cmd = typeof d.cmd_ts === "string" ? state.commands.find((c) => c.ev === "CmdGoal" && c.ts === d.cmd_ts) : undefined;
        if (!cmd) return "d.owner_rank: only the owner's words set it; give cmd_ts of the CmdGoal that carries the order";
      }
      return null;
    }
    case "PrioritySet": {
      if (d.rate === undefined && d.profile === undefined) return null; // legacy shape: nothing to enforce
      const e = openGoal(state, "goal", d.goal);
      if (e) return e;
      const g = state.goals[d.goal as string];
      if (g.kind === "internal") return `d.goal: ${quote(d.goal)} is internal; only owner goals have a rate or a profile (it ranks through the goals it serves)`;
      if (d.profile === "expedite") {
        const cmd = state.commands.find((c) => (c.ev === "CmdPriority" || c.ev === "CmdGoal") && c.ts === d.cmd_ts);
        if (!cmd) return "d.cmd_ts: expedite rests on the owner's words; give the cmd_ts of the CmdPriority that says so";
      }
      if (typeof d.rate === "number") {
        // The owner's order is a hard constraint on base rates: a goal the owner ranked lower never gets a higher rate than one ranked above it.
        const mine = g.ownerRank;
        if (mine !== undefined) {
          for (const o of Object.values(state.goals)) {
            if (o.id === g.id || o.state !== "open" || o.kind === "internal" || o.ownerRank === undefined || o.ownerRank === mine) continue;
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
    case "GoalOwnerSet":
      return openGoal(state, "goal", d.goal);
    case "PriorityReviewed": {
      if (!state.goals[d.goal as string]) return `d.goal: ${quote(d.goal)} is not a goal in the ledger`;
      if (d.outcome === "owner_item" && d.item === undefined) return 'd.item: an owner_item review names the item, like {"item":"I23"}';
      if (d.item !== undefined && !state.items[d.item as string]) return `d.item: ${quote(d.item)} is not an item in the ledger`;
      if (d.outcome === "next_step" && !(typeof d.what === "string" && d.what.trim() !== "")) return "d.what: a next_step review says what happens next (and agent, who does it)";
      return null;
    }
    default:
      return null;
  }
}
