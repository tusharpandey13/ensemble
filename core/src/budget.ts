// Rework-loop budget: how many runs a task family has had, and whether a judge or a budget lift covers the latest ones.
import { isSeat } from "./reduce.ts";
import type { State } from "./reduce.ts";

/** A family allows this many runs with no lift. */
export const FREE_RUNS = 3;
/** A lift allows this many more starts after its line. */
export const LIFT_RUNS = 3;

/** The family of a task id: the trailing lowercase letters are dropped when the id has a digit before them (G2.T3b -> G2.T3, G15.F44CMPcrit -> G15.F44CMP). */
export function taskFamily(task: string): string {
  return task.replace(/^(.*\d[^a-z]*)[a-z]+$/, "$1");
}

/** Lines that lift a family's budget: a JudgeChose on any task of it, or a Note {"kind":"budget-lift","task":<task of it>}. */
function liftLines(state: State, family: string): number[] {
  const out: number[] = [];
  for (const j of state.marks.judged) if (taskFamily(j.task) === family) out.push(j.line);
  for (const n of state.marks.notes) if (n.d.kind === "budget-lift" && typeof n.d.task === "string" && taskFamily(n.d.task) === family) out.push(n.line);
  return out.sort((a, b) => a - b);
}

/** Start lines of the distinct (task, run) pairs of each family, ascending. Seat runs are not counted. */
export function familyStarts(state: State): { [family: string]: number[] } {
  const out: { [family: string]: number[] } = Object.create(null);
  for (const r of Object.values(state.runs)) {
    if (isSeat(r)) continue;
    (out[taskFamily(r.task)] ??= []).push(r.line ?? 0);
  }
  for (const v of Object.values(out)) v.sort((a, b) => a - b);
  return out;
}

/** Is a start at `line` (the run-th of its family, counting from 1) covered? Runs 1..3 always are; later ones need a lift before `line` with at most LIFT_RUNS starts after it, up to and including `line`. Infinity asks about the family as it stands now. */
function covered(lifts: number[], starts: number[], line: number, run: number): boolean {
  if (run <= FREE_RUNS) return true;
  let lift = -1;
  for (const l of lifts) if (l < line) lift = l;
  if (lift < 0) return false;
  const after = starts.filter((s) => s > lift && s <= line).length;
  return after <= LIFT_RUNS;
}

/** Families whose latest run is run 4 or later with no covering lift: [family, run count]. */
export function reworkLoops(state: State): [string, number][] {
  const out: [string, number][] = [];
  for (const [fam, starts] of Object.entries(familyStarts(state))) {
    const n = starts.length;
    if (n > FREE_RUNS && !covered(liftLines(state, fam), starts, Infinity, n)) out.push([fam, n]);
  }
  return out.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
}

/** For a new TaskStarted of (task, run): the family's run count with it, when it would be run 4 or later with no covering lift; else null. A start that repeats a known (task, run) is not a new run. */
export function startOverBudget(state: State, task: string, run: string): { family: string; runs: number } | null {
  const family = taskFamily(task);
  const starts = familyStarts(state)[family] ?? [];
  if (state.runs[`${task}/${run}`]) return null;
  const n = starts.length + 1;
  return covered(liftLines(state, family), [...starts, Infinity], Infinity, n) ? null : { family, runs: n };
}
