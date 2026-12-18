// The prioritizer: score(state, now), focus(state, agent, now), nextDeadline(state, now). Pure: no clock, no disk.
// Spec: core/SPEC.md "Prioritizer". Inputs are the reduced state and `now` (ISO time with offset).
import { RE_GOAL, parseTs, waitParts, isObj } from "./events.ts";
import type { State, Task } from "./reduce.ts";

export const DEFAULT_TAU_H = 12;
export const DEFAULT_RATE = 1;
export const FIXED_WINDOW_H = 48;
export const FIXED_MULT = 5;
export const NO_OUTCOME_H = 12;
export const NO_OUTCOME_TOP_H = 6;

const H = 3_600_000;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export type Scored = {
  rank: number; // 1-based position in the ranking
  goal: string;
  text: string | null;
  kind: "owner" | "internal";
  owner: string; // backend that owns the goal: "backend" (the remainder backend) or "backend:<goal>"
  rate: number | null; // base rate now; null for an internal goal
  rate_source: "set" | "default" | "none";
  profile: "standard" | "expedite" | "fixed_date";
  date: string | null;
  owner_rank: number | null;
  neglect_h: number; // hours since the last MilestoneReached, else since the goal opened
  last_outcome: string | null; // ts of the last MilestoneReached
  r: number; // rate x (1 + neglect/tau), x5 inside a fixed_date window; 0 for an internal goal
  r_eff: number; // r plus the r_eff of every goal this one serves or blocks
  via: string | null; // the goal the inherited part comes from (largest), when there is one
  expedite: boolean;
};
export type Ranking = { ranked: Scored[]; held: string[]; tau_hours: number; expedite: string | null };
export type Opts = { tauHours?: number };

const goalNum = (id: string) => Number(id.slice(1)) || 0;
const goalOfTask = (state: State, id: string): string | null => {
  const t = state.tasks[id];
  if (t?.goal) return t.goal;
  const i = id.indexOf(".");
  return i > 0 && RE_GOAL.test(id.slice(0, i)) ? id.slice(0, i) : null;
};

/** Is the goal held now: a hold on its id or on `all` that has not reached its end. */
function isHeld(state: State, goal: string, nowMs: number): boolean {
  for (const scope of [goal, "all"]) {
    const h = state.holds[scope];
    if (!h) continue;
    const end = parseTs(h.end);
    if (end === null || nowMs < end) return true;
  }
  return false;
}

type Prio = { rate?: number; profile: "standard" | "expedite" | "fixed_date"; date?: string };

/** Per goal: the latest rate and profile. An expedite is superseded by any later expedite on any goal, and then reads as if never written. */
function priorities(state: State): { by: { [g: string]: Prio }; expedite: string | null } {
  const sets = state.prio.sets;
  let newestExp = -1;
  for (const p of sets) if (p.profile === "expedite" && p.line > newestExp) newestExp = p.line;
  const by: { [g: string]: Prio } = Object.create(null);
  for (const p of sets) {
    if (p.profile === "expedite" && p.line < newestExp) continue;
    const cur = (by[p.goal] ??= { profile: "standard" });
    if (p.rate !== undefined) cur.rate = p.rate;
    if (p.profile === "standard" || p.profile === "expedite") { cur.profile = p.profile; cur.date = undefined; }
    else if (p.profile === "fixed_date") { cur.profile = "fixed_date"; cur.date = p.date; }
  }
  let expedite: string | null = null;
  for (const [g, p] of Object.entries(by)) if (p.profile === "expedite") expedite = g;
  return { by, expedite };
}

/** Edges g -> h meaning "g serves h" (declared) or "g blocks h" (a task of h waits on, or depends on, an open task of g). */
function edges(state: State): { [g: string]: Set<string> } {
  const out: { [g: string]: Set<string> } = Object.create(null);
  const add = (g: string | null, h: string | null) => {
    if (!g || !h || g === h) return;
    (out[g] ??= new Set()).add(h);
  };
  for (const g of Object.values(state.goals)) for (const h of g.serves ?? []) add(g.id, h);
  const producers: { [k: string]: string[] } = Object.create(null);
  for (const t of Object.values(state.tasks)) {
    if (t.state === "done" || t.state === "cancelled" || t.state === "failed") continue;
    const p = t.produces;
    if (isObj(p)) for (const k of ["pin", "sitting_step"]) if (typeof p[k] === "string") (producers[`${k}:${p[k]}`] ??= []).push(t.id);
  }
  const open = (id: string | undefined) => {
    const t = id ? state.tasks[id] : undefined;
    return t !== undefined && t.state !== "done" && t.state !== "cancelled" && t.state !== "failed";
  };
  for (const t of Object.values(state.tasks)) {
    if (!t.goal || !(t.state === "added" || t.state === "ready" || t.state === "running" || t.state === "waiting")) continue;
    for (const d of t.deps) if (open(d)) add(goalOfTask(state, d), t.goal);
    if (t.state !== "waiting") continue;
    for (const w of waitParts(t.wait)) {
      if (!isObj(w)) continue;
      if (typeof w.task === "string" && open(w.task)) add(goalOfTask(state, w.task), t.goal);
      else if (typeof w.run === "string") { const id = w.run.split("/")[0]; if (open(id)) add(goalOfTask(state, id), t.goal); }
      else if (typeof w.pin === "string") for (const id of producers[`pin:${w.pin}`] ?? []) add(goalOfTask(state, id), t.goal);
      else if (typeof w.sitting_step === "string") for (const id of producers[`sitting_step:${w.sitting_step}`] ?? []) add(goalOfTask(state, id), t.goal);
    }
  }
  return out;
}

/** The goal graph's cycles (serves and blocks edges among open goals): one goal list per cycle found. Used by `check`. */
export function goalCycles(state: State): string[][] {
  const e = edges(state);
  const open = (g: string) => state.goals[g]?.state === "open";
  const cycles: string[][] = [];
  const color: { [g: string]: number } = Object.create(null);
  const stack: string[] = [];
  const seen = new Set<string>();
  const visit = (g: string) => {
    color[g] = 1;
    stack.push(g);
    for (const h of e[g] ?? []) {
      if (!open(h)) continue;
      if (color[h] === 1) {
        const cyc = stack.slice(stack.indexOf(h));
        const key = [...cyc].sort().join(",");
        if (!seen.has(key)) { seen.add(key); cycles.push(cyc); }
      } else if (!color[h]) visit(h);
    }
    stack.pop();
    color[g] = 2;
  };
  for (const g of Object.keys(e)) if (open(g) && !color[g]) visit(g);
  return cycles;
}

/** Score every open, unheld goal at `now`. Pure. */
export function score(state: State, now: string, opts: Opts = {}): Ranking {
  const nowMs = parseTs(now) ?? 0;
  const tau = opts.tauHours !== undefined && opts.tauHours > 0 ? opts.tauHours : DEFAULT_TAU_H;
  const { by: prios, expedite: exp } = priorities(state);
  const e = edges(state);

  const live = Object.values(state.goals).filter((g) => g.state === "open");
  const held: string[] = [];
  const base: { [g: string]: Omit<Scored, "rank" | "r_eff" | "via" | "expedite"> } = Object.create(null);
  for (const g of live) {
    if (isHeld(state, g.id, nowMs)) { held.push(g.id); continue; }
    const internal = g.kind === "internal";
    const p = prios[g.id];
    const last = state.prio.lastReached[g.id] ?? null;
    const sinceMs = parseTs(last) ?? parseTs(g.opened ?? g.ts) ?? nowMs;
    const neglect = Math.max(0, (nowMs - sinceMs) / H);
    const profile = internal ? "standard" : p?.profile ?? "standard";
    const dateMs = profile === "fixed_date" ? parseTs(p?.date) : null;
    const rate = internal ? null : p?.rate ?? DEFAULT_RATE;
    let r = rate === null ? 0 : rate * (1 + neglect / tau);
    if (dateMs !== null && nowMs >= dateMs - FIXED_WINDOW_H * H) r *= FIXED_MULT;
    base[g.id] = {
      goal: g.id, text: g.text ?? null, kind: internal ? "internal" : "owner",
      owner: state.prio.owners[g.id]?.agent ?? "backend",
      rate, rate_source: internal ? "none" : p?.rate !== undefined ? "set" : "default",
      profile, date: p?.date ?? null, owner_rank: g.ownerRank ?? null,
      neglect_h: neglect, last_outcome: last, r,
    };
  }

  // r_eff(g) = r(g) + sum of r_eff(h) over the goals h that g serves or blocks. A cycle is cut where it closes.
  const memo: { [g: string]: { v: number; via: string | null } } = Object.create(null);
  const onStack = new Set<string>();
  const eff = (g: string): { v: number; via: string | null } => {
    if (memo[g]) return memo[g];
    onStack.add(g);
    let v = base[g].r;
    let via: string | null = null;
    let best = 0;
    for (const h of e[g] ?? []) {
      if (!base[h] || onStack.has(h)) continue;
      const x = eff(h).v;
      v += x;
      if (x > best || (x === best && via !== null && goalNum(h) < goalNum(via))) { best = x; via = h; }
    }
    onStack.delete(g);
    return (memo[g] = { v, via: best > 0 ? via : null });
  };

  const openedMs = (id: string) => parseTs(state.goals[id].opened ?? state.goals[id].ts) ?? 0;
  const rows = Object.keys(base).map((g) => {
    const x = eff(g);
    return { ...base[g], r_eff: x.v, via: x.via, expedite: g === exp, rank: 0 } as Scored;
  });
  rows.sort((a, b) => {
    if (a.expedite !== b.expedite) return a.expedite ? -1 : 1;
    if (Math.abs(a.r_eff - b.r_eff) > 1e-9) return b.r_eff - a.r_eff;
    return openedMs(a.goal) - openedMs(b.goal) || goalNum(a.goal) - goalNum(b.goal);
  });
  rows.forEach((r, i) => (r.rank = i + 1));
  held.sort((a, b) => goalNum(a) - goalNum(b));
  return { ranked: rows, held, tau_hours: tau, expedite: exp && base[exp] ? exp : null };
}

// ---- deadlines -------------------------------------------------------------------------------------------------

export type Deadline = { at: string; code: string; subject: string };

function offsetMin(now: string): number {
  const m = /([+-])(\d\d):(\d\d)$/.exec(now);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}
/** ISO time with offset for an instant, written in the given offset (minutes east of UTC). */
export function fmtIso(ms: number, offMin: number): string {
  const d = new Date(ms + offMin * 60_000);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  const a = Math.abs(offMin);
  return `${p(d.getUTCFullYear(), 4)}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}T${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}${offMin < 0 ? "-" : "+"}${p(Math.floor(a / 60))}:${p(a % 60)}`;
}

/** The earliest future time at which something the prioritizer watches changes: a goal's no-outcome window closes, a fixed_date window opens, a hold ends. */
export function nextDeadline(state: State, now: string, opts: Opts = {}): Deadline | null {
  const nowMs = parseTs(now);
  if (nowMs === null) return null;
  const rk = score(state, now, opts);
  const off = offsetMin(now);
  let best: { ms: number; code: string; subject: string } | null = null;
  const offer = (ms: number | null, code: string, subject: string) => {
    if (ms === null || ms <= nowMs) return;
    if (best === null || ms < best.ms) best = { ms, code, subject };
  };
  const { by: prios } = priorities(state);
  rk.ranked.forEach((s, i) => {
    const since = parseTs(s.last_outcome) ?? parseTs(state.goals[s.goal].opened ?? state.goals[s.goal].ts);
    if (since !== null) offer(since + (i === 0 ? NO_OUTCOME_TOP_H : NO_OUTCOME_H) * H, "no-outcome", s.goal);
    const p = prios[s.goal];
    if (p?.profile === "fixed_date" && s.kind === "owner") { const d = parseTs(p.date); if (d !== null) offer(d - FIXED_WINDOW_H * H, "fixed-date-window", s.goal); }
  });
  for (const h of Object.values(state.holds)) offer(parseTs(h.end), "hold-end", h.scope);
  const b = best as { ms: number; code: string; subject: string } | null;
  return b ? { at: fmtIso(b.ms, off), code: b.code, subject: b.subject } : null;
}

// ---- focus: the turn header ------------------------------------------------------------------------------------

function asOf(now: string): string {
  const m = /^\d{4}-(\d\d)-(\d\d)T(\d\d:\d\d)/.exec(now);
  return m ? `${m[2]}-${MON[Number(m[1]) - 1] ?? m[1]} ${m[3]}` : now;
}
function hours(h: number): string {
  return h < 10 ? `${Math.round(h * 10) / 10}h` : `${Math.round(h)}h`;
}
function short(s: string | null, n: number): string {
  const c = [...(s ?? "").replace(/\s+/g, " ").trim()];
  return c.length > n ? c.slice(0, n - 1).join("") + "…" : c.join("");
}
const fix1 = (x: number) => (Math.round(x * 10) / 10).toFixed(1);

function leafText(state: State, w: unknown): string {
  if (!isObj(w)) return "a wait";
  if (typeof w.task === "string") return w.task;
  if (typeof w.item === "string") return `owner item ${w.item}${state.items[w.item]?.title ? ` (${short(state.items[w.item].title ?? null, 30)})` : ""}`;
  if (typeof w.run === "string") return `run ${w.run}`;
  if (typeof w.at === "string") return `time ${w.at}`;
  if (typeof w.file === "string") return `file ${short(w.file, 30)}`;
  if (typeof w.pin === "string") return `pin ${w.pin}`;
  if (typeof w.sitting_step === "string") return `sitting step ${w.sitting_step}`;
  if (isObj(w.note)) return `note ${short(String(w.note.kind), 20)}`;
  if (typeof w.owner === "string") return `owner: ${short(w.owner, 30)}`;
  return "a wait";
}

/** The wait chain that blocks a goal: its longest-waiting task, then what that waits on, following task waits. Null when no task of the goal waits. */
export function waitChain(state: State, goal: string): string | null {
  const waiting = Object.values(state.tasks).filter((t) => t.goal === goal && t.state === "waiting" && t.wait !== null);
  if (waiting.length === 0) return null;
  waiting.sort((a, b) => (parseTs(a.waitTs) ?? 0) - (parseTs(b.waitTs) ?? 0));
  const nodes: string[] = [];
  const seen = new Set<string>();
  let t: Task | undefined = waiting[0];
  while (t && !seen.has(t.id) && nodes.length < 5) {
    seen.add(t.id);
    nodes.push(t.id);
    const parts = waitParts(t.wait);
    const w = parts.find((p) => isObj(p) && !("owner" in p)) ?? parts[0];
    const next = isObj(w) && typeof w.task === "string" ? state.tasks[w.task] : undefined;
    if (next && next.state === "waiting") { t = next; continue; }
    nodes.push(leafText(state, w));
    const tg = isObj(w) && typeof w.task === "string" ? goalOfTask(state, w.task) : null;
    if (tg && tg !== goal) nodes.push(tg);
    break;
  }
  return nodes.join(" → ");
}

function nextMilestone(state: State, goal: string): string | null {
  const m = state.prio.milestones[goal]?.find((x) => !x.reached);
  return m ? (m.outcome ?? m.id) : null;
}

/** Starts per goal in the 12 h before `now`: the top goal's share, or null when there were none. */
function topShare(state: State, top: string, nowMs: number): number | null {
  let all = 0, mine = 0;
  for (const r of Object.values(state.runs)) {
    const ms = parseTs(r.ts);
    if (ms === null || ms < nowMs - 12 * H || ms > nowMs) continue;
    all++;
    if (goalOfTask(state, r.task) === top) mine++;
  }
  return all === 0 ? null : mine / all;
}

export const FOCUS_MAX_LINES = 6;

/** The turn header for an agent: `leader`, `backend` (the remainder backend) or `backend:<goal>`. At most 6 lines. Null when the agent id is not one of those. */
export function focus(state: State, agent: string, now: string, opts: Opts = {}): string[] | null {
  const leader = agent === "leader" || agent === "lead";
  if (!leader && !/^backend(:G\d+)?$/.test(agent)) return null;
  const rk = score(state, now, opts);
  const nowMs = parseTs(now) ?? 0;
  const out: string[] = [];

  if (leader) {
    out.push(`PRIORITIES · ${asOf(now)}`);
    const rows = rk.ranked;
    const reserve = rows.length > 0 && topShare(state, rows[0].goal, nowMs) !== null ? 1 : 0;
    const wc = rows.length > 0 ? waitChain(state, rows[0].goal) : null;
    const blocks = rows.map((s) => {
      const name = short(s.text ?? "", 12).padEnd(12);
      const owner = s.owner === "backend" ? "remainder" : s.owner;
      const mark = s.expedite ? "!" : " ";
      let line: string;
      if (s.kind === "internal") line = `${s.rank} ${s.goal}${mark}${name} via ${s.via ?? "-"}`.padEnd(46) + owner;
      else {
        const stale = s.last_outcome === null || s.neglect_h >= NO_OUTCOME_H;
        const age = stale ? `no outcome ${hours(s.neglect_h)}` : `outcome ${hours(s.neglect_h)} ago`;
        line = `${s.rank} ${s.goal}${mark}${name} ${fix1(s.r_eff).padStart(5)}  ${age}`.padEnd(46) + (s.via ? `via ${s.via}  ` : "") + owner;
      }
      return s.rank === 1 && wc ? [line.trimEnd(), `     waits: ${wc}`] : [line.trimEnd()];
    });
    const avail = FOCUS_MAX_LINES - 1 - reserve;
    const total = blocks.reduce((n, b) => n + b.length, 0);
    let shown = 0;
    let used = 0;
    for (const b of blocks) {
      if (used + b.length > (total <= avail ? avail : avail - 1)) break;
      out.push(...b);
      used += b.length;
      shown++;
    }
    if (rows.length > shown) out.push(`+${rows.length - shown} more: ens rank`);
    if (reserve && rows.length > 0) {
      const sh = topShare(state, rows[0].goal, nowMs);
      if (sh !== null) out.push(`Top goal share of starts, last 12h: ${Math.round(sh * 100)}%`);
    }
    if (rows.length === 0) out.push("no open goals" + (rk.held.length ? `; held: ${rk.held.join(" ")}` : ""));
    return out.slice(0, FOCUS_MAX_LINES);
  }

  const mine = rk.ranked.filter((s) => (agent === "backend" ? s.owner === "backend" : s.owner === agent));
  if (mine.length === 0) return [`YOU OWN no open goals · ${agent}`];
  const ahead = score(state, fmtIso(nowMs + H, offsetMin(now)), opts);
  const perGoal = mine.length === 1 ? 3 : 2;
  let used = 0;
  for (const s of mine) {
    if (used + perGoal > FOCUS_MAX_LINES - (mine.length > 1 ? 1 : 0)) break;
    const rise = (ahead.ranked.find((x) => x.goal === s.goal)?.r_eff ?? s.r_eff) - s.r_eff;
    const name = short(s.text ?? "", 20);
    const rank = s.expedite ? `rank ${s.rank} (expedite)` : `rank ${s.rank}`;
    out.push(`YOU OWN ${s.goal}${name ? " " + name : ""} · ${rank} · ${fix1(s.r_eff)}${s.via ? ` via ${s.via}` : ""}, rising ${fix1(rise)}/h`);
    const nm = nextMilestone(state, s.goal);
    const age = s.last_outcome === null || s.neglect_h >= NO_OUTCOME_H ? `No outcome for ${hours(s.neglect_h)}` : `Last outcome ${hours(s.neglect_h)} ago`;
    out.push(`${age} · ${nm ? `next milestone: "${short(nm, 60)}"` : state.prio.milestones[s.goal]?.length ? "all milestones reached" : "no milestones set"}`);
    used += 2;
    if (perGoal === 3) {
      const wc = waitChain(state, s.goal);
      if (wc) { out.push(`Blocked: ${wc}`); used++; }
    }
  }
  const shownGoals = out.filter((l) => l.startsWith("YOU OWN")).length;
  if (mine.length > shownGoals) out.push(`+${mine.length - shownGoals} more owned goals: ens rank`);
  return out.slice(0, FOCUS_MAX_LINES);
}

/** The ranking as a table, one line per goal. */
export function rankText(r: Ranking): string {
  const lines = ["rank goal  kind      rate  neglect  r      r_eff  via   owner       name"];
  for (const s of r.ranked) {
    lines.push([
      String(s.rank).padEnd(4), s.goal.padEnd(5), s.kind.padEnd(9),
      (s.rate === null ? "-" : fix1(s.rate) + (s.rate_source === "default" ? "*" : "")).padEnd(5),
      hours(s.neglect_h).padEnd(8), fix1(s.r).padEnd(6), fix1(s.r_eff).padEnd(6), (s.via ?? "").padEnd(5),
      (s.owner === "backend" ? "remainder" : s.owner).padEnd(11),
      (s.expedite ? "EXPEDITE " : s.profile === "fixed_date" ? "FIXED " : "") + short(s.text, 40),
    ].join(" ").trimEnd());
  }
  if (r.held.length) lines.push(`held (no score): ${r.held.join(" ")}`);
  if (r.ranked.some((s) => s.rate_source === "default")) lines.push(`* no rate set: default ${DEFAULT_RATE}`);
  return lines.join("\n");
}
