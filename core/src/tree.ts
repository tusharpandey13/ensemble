// A program goal reads its sub-ledger read-only. This module builds the tree of reduced ledgers from an injected reader, so the same
// code runs against the disk (ens.ts) and against scripted fixtures. It reads nothing itself: no files, no clock, no processes.
import { parseTs } from "./events.ts";
import { isHeld, reduce } from "./reduce.ts";
import type { State } from "./reduce.ts";

export const MAX_LEDGER_DEPTH = 3;
const H = 3_600_000;

/** What the tree needs from the outside. `read` throws when the ledger cannot be read. */
export type Io = {
  read(dir: string): string[];
  /** A ledger path lies inside ENS_DIR or a configured root (checked with realpath by the real reader). */
  confined(dir: string): boolean;
  /** The identity of a ledger, for cycle detection (realpath for the real reader). */
  real(dir: string): string;
  tau(dir: string): number | undefined;
  sleep(ms: number): void;
};

export type SubStatus = "ok" | "unreadable" | "cycle" | "depth" | "outside";
export type Sub = { goal: string; ledger: string; status: SubStatus; error?: string; state?: State; tauHours?: number; tree: Tree };
export type Tree = { subs: { [goal: string]: Sub } };
export const emptyTree = (): Tree => ({ subs: Object.create(null) });

/** One failed read is retried once after 1 s (when `retry`): a ledger being replaced is not an alarm. The turn header reads once and never sleeps. */
function readTwice(io: Io, dir: string, retry: boolean): { lines?: string[]; error?: string } {
  let err = "";
  for (let i = 0; i < (retry ? 2 : 1); i++) {
    try { return { lines: io.read(dir) }; } catch (e) { err = String((e as Error)?.message ?? e).slice(0, 120); }
    if (retry && i === 0) io.sleep(1000);
  }
  return { error: err };
}

/** Read every open program goal's sub-ledger, recursively. `ancestors` are the identities of the ledgers above (the top first). */
export function loadTree(state: State, io: Io, ancestors: string[], retry = true): Tree {
  const tree = emptyTree();
  const depth = ancestors.length; // this ledger is number `depth`
  for (const g of Object.values(state.goals)) {
    if (g.kind !== "program" || g.state !== "open" || !g.ledger) continue;
    const sub: Sub = { goal: g.id, ledger: g.ledger, status: "ok", tree: emptyTree() };
    tree.subs[g.id] = sub;
    if (!io.confined(g.ledger)) { sub.status = "outside"; sub.error = "outside ENS_DIR and the configured roots"; continue; }
    const id = io.real(g.ledger);
    if (ancestors.includes(id)) { sub.status = "cycle"; continue; }
    if (depth + 1 > MAX_LEDGER_DEPTH) { sub.status = "depth"; continue; }
    const r = readTwice(io, g.ledger, retry);
    if (!r.lines) { sub.status = "unreadable"; sub.error = r.error; continue; }
    sub.state = reduce(r.lines);
    // A file that is not a ledger (nothing but unparseable lines) reads as unreadable, not as an empty program.
    if (r.lines.length === 0 || sub.state.bad.length * 2 >= r.lines.length) { sub.status = "unreadable"; sub.error = r.lines.length === 0 ? "the ledger is empty" : `${sub.state.bad.length} of ${r.lines.length} lines are not valid ledger lines`; sub.state = undefined; continue; }
    sub.tauHours = io.tau(g.ledger);
    sub.tree = loadTree(sub.state, io, [...ancestors, id], retry);
  }
  return tree;
}

const own = (state: State, g: string, nowMs: number): number => {
  const s = state.goals[g];
  const since = parseTs(state.prio.lastReached[g]) ?? parseTs(s?.opened ?? s?.ts) ?? nowMs;
  return Math.max(0, (nowMs - since) / H);
};

/** Neglect of a sub-ledger: the maximum over its open, unheld owner and program goals (an internal goal has no outcome of its own). `goal` names the worst. */
export function subNeglect(sub: Sub, nowMs: number): { hours: number; goal: string | null; eligible: number } {
  const st = sub.state;
  if (!st) return { hours: 0, goal: null, eligible: 0 };
  const deeper = neglectOverrides(st, sub.tree, nowMs);
  let hours = 0;
  let goal: string | null = null;
  let eligible = 0;
  for (const g of Object.values(st.goals)) {
    if (g.state !== "open" || g.kind === "internal" || isHeld(st, g.id, nowMs)) continue;
    eligible++;
    const h = deeper[g.id] ?? own(st, g.id, nowMs);
    if (goal === null || h > hours) { hours = h; goal = g.id; }
  }
  return { hours, goal, eligible };
}

/** Neglect hours to feed `score` for each readable program goal of `state`. An unreadable one has none: its own clock (since the goal opened) runs. */
export function neglectOverrides(state: State, tree: Tree, nowMs: number): { [goal: string]: number } {
  const out: { [goal: string]: number } = Object.create(null);
  for (const [g, sub] of Object.entries(tree.subs)) {
    if (sub.status !== "ok" || !sub.state) continue;
    if (state.goals[g]?.state !== "open") continue;
    out[g] = subNeglect(sub, nowMs).hours;
  }
  return out;
}
