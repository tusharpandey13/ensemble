// The prioritizer's alarms and the clock that arms them. Pure: the inputs are one reduced ledger, `now`, and (optionally) the tree of
// sub-ledgers and other ledgers an item wait points at. Spec: core/SPEC.md "Alarms".
//
// Edge-triggered without stored state: an alarm's wake times are worked out from the ledger alone. A no-outcome alarm opens when its
// goal's window since the last outcome (or since the last PriorityReviewed) runs out; it wakes once then, and again only after another
// full window with neither an outcome nor a review. So two runs of `check` an hour apart agree on what has already woken.
import { isObj, parseTs, waitParts } from "./events.ts";
import { isSeat } from "./reduce.ts";
import type { State } from "./reduce.ts";
import { FIXED_WINDOW_H, NO_OUTCOME_H, fmtIso, goalEdges, goalOfTask, runStarts, isHeld, lastReachedAt, offsetMin, score, waitChain, waitingByGoal } from "./priority.ts";
import type { Ranking } from "./priority.ts";
import { neglectOverrides, subNeglect } from "./tree.ts";
import type { Sub, Tree } from "./tree.ts";

const H = 3_600_000;
const MIN = 60_000;
export const TOP_NO_OUTCOME_H = 6;
export const LEADER_DELAY_H = 3;
export const SHARE_WINDOW_H = 12;
export const SHARE_MIN = 0.5;
const SHARE_LOOKBACK_DAYS = 7;
export const SHARE_MIN_STARTS = 10; // under this many starts in the window there is no share to speak of
export const WAKE_DUE_MIN = 60; // without a stored previous check, a wake is due when it fell inside this many minutes
export const TAP_UNSENT_MIN = 30;
export const TAP_GRACE_H = 12;
export const LOWERED_OPEN_H = 24;
export const LOWERED_TWICE_DAYS = 7;
export const WAKE_CAP_PER_HOUR = 3;
const SCAN_STEP = 15 * MIN;
const OWNER_ORDER_EVENTS = 32; // events looked back over for an owner-order opening

/** Rows are in order of severity (PRIORITIZER §6.3): the first open one is the worst. */
export const ALARM_ORDER = ["program-unreadable", "no-outcome", "top-share", "owner-order", "lowered-under-alarm", "owner-tap"];

export type Wake = { ms: number; at: string; who: string };
export type Alarm = {
  code: string;
  goal: string; // the goal it is about ("" when none)
  subject: string;
  detail: string;
  openedMs: number;
  wakes: Wake[]; // every wake due by now, oldest first
  observed?: boolean; // its opening is not in the ledger (a failed read); the first run that sees it is its edge
};
export type Ctx = {
  tauHours?: number;
  tree?: Tree;
  /** Other ledgers that item waits point at, by ENS_DIR; null when unreadable. */
  remote?: { [ledger: string]: State | null };
  /** The ledger's `prioritizer` setting; "off" computes no alarms. */
  prioritizer?: "off" | "warn" | "enforce";
  /** The caller knows when the previous check ran: an alarm seen only on read (not dated in the ledger) may then wake. */
  since?: number;
};
export type Deadline = { ms: number; why: string };
export type AlarmSet = { alarms: Alarm[]; deadlines: Deadline[] };

const str = (s: string, n = 120) => (s.length > n ? s.slice(0, n) + "…" : s);

/** Wake times of an alarm that repeats after a window. `mk(fire)` gives the wakes one firing makes (they may fall after `now`). */
function schedule(startMs: number, windowH: number, reviews: number[], nowMs: number, mk: (fire: number) => { ms: number; who: string }[]): { wakes: { ms: number; who: string }[]; next: number | null } {
  const wakes: { ms: number; who: string }[] = [];
  let start = startMs;
  let next: number | null = null;
  const min = (x: number) => { if (x > nowMs && (next === null || x < next)) next = x; };
  const reviewIn = (a: number, b: number) => reviews.some((r) => r > a && r <= b);
  for (let i = 0; i < 200; i++) {
    const fire = start + windowH * H;
    const rv = reviews.filter((r) => r > start && r <= fire).sort((a, b) => a - b)[0];
    if (rv !== undefined) { start = rv; continue; }
    if (fire > nowMs) { min(fire); break; }
    for (const w of mk(fire)) {
      if (w.ms !== fire && reviewIn(fire, w.ms)) continue; // a delayed wake is dropped when the leader has already answered
      if (w.ms <= nowMs) wakes.push(w); else min(w.ms);
    }
    start = fire;
  }
  return { wakes, next };
}

const mkWake = (now: string, w: { ms: number; who: string }): Wake => ({ ms: w.ms, who: w.who, at: fmtIso(w.ms, offsetMin(now)) });

function reviewsOf(state: State, goal: string): number[] {
  const out: number[] = [];
  for (const r of state.prio.reviews) if (r.goal === goal) { const m = parseTs(r.ts); if (m !== null) out.push(m); }
  return out;
}

/** Items still open: queued or sent. */
const openItem = (st: string | undefined) => st === "queued" || st === "sent";


/**
 * Looks back without rescoring per ledger line: the ranking can change only at an event (a goal added, a rate or profile set, a milestone
 * reached, a fixed_date window opening) or by drift between events, so the past is sampled once per segment between such events.
 * The goal graph does not depend on time and is built once.
 */
class History {
  readonly bounds: number[];
  private cache = new Map<number, Ranking>();
  private state: State;
  private now: string;
  private ctx: Ctx;
  private edges: ReturnType<typeof goalEdges>;
  constructor(state: State, now: string, ctx: Ctx, edges: ReturnType<typeof goalEdges>) {
    this.state = state; this.now = now; this.ctx = ctx; this.edges = edges;
    const nowMs = parseTs(now) ?? 0;
    const set = new Set<number>();
    const add = (ts: string | null | undefined) => { const m = parseTs(ts); if (m !== null && m <= nowMs) set.add(m); };
    for (const g of Object.values(state.goals)) add(g.opened ?? g.ts);
    for (const p of state.prio.sets) {
      add(p.ts);
      if (p.profile === "fixed_date") { const d = parseTs(p.date); if (d !== null && d - FIXED_WINDOW_H * H <= nowMs) set.add(d - FIXED_WINDOW_H * H); }
    }
    for (const l of Object.values(state.prio.reachedAt)) for (const t of l) add(t);
    this.bounds = [...set].sort((a, b) => a - b);
  }
  /** The ranking as it stood at `ms` (memoized). */
  rank(ms: number): Ranking {
    let r = this.cache.get(ms);
    if (!r) { r = score(this.state, fmtIso(ms, offsetMin(this.now)), { tauHours: this.ctx.tauHours, asOf: true, edges: this.edges }); this.cache.set(ms, r); }
    return r;
  }
  /** The last instant of the segment that holds `t`: just before the next event, or now. */
  segEnd(t: number): number {
    let lo = 0, hi = this.bounds.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (this.bounds[m] <= t) lo = m + 1; else hi = m; }
    return lo < this.bounds.length ? this.bounds[lo] - 1 : parseTs(this.now) ?? 0;
  }
  topAt(t: number): string | null { return this.rank(this.segEnd(t)).ranked[0]?.goal ?? null; }
  /** Since when `goal` has been the top goal without a break, as an event time (-Infinity: since the ledger began). At most 40 segments are looked at. */
  topSince(goal: string): number {
    const nowMs = parseTs(this.now) ?? 0;
    let since = nowMs;
    for (let i = this.bounds.length - 1, n = 0; i >= 0 && n < 40; i--, n++) {
      const end = i === this.bounds.length - 1 ? nowMs : this.bounds[i + 1] - 1;
      if ((this.rank(end).ranked[0]?.goal ?? null) !== goal) return since;
      since = this.bounds[i];
    }
    return this.bounds.length === 0 || since === this.bounds[0] ? -Infinity : since;
  }
}

export function alarmSet(state: State, now: string, ctx: Ctx = {}): AlarmSet {
  if (ctx.prioritizer === "off") return { alarms: [], deadlines: [] };
  const nowMs = parseTs(now) ?? 0;
  const out: Alarm[] = [];
  const deadlines: Deadline[] = [];
  const dl = (ms: number, why: string) => { if (ms > nowMs) deadlines.push({ ms, why }); };
  const tree = ctx.tree;
  const over = tree ? neglectOverrides(state, tree, nowMs) : undefined;
  const edges = goalEdges(state);
  const hist = new History(state, now, ctx, edges);
  const rk = score(state, now, { tauHours: ctx.tauHours, neglectHours: over, edges });
  const topGoal = rk.ranked[0]?.goal ?? null;
  const ownerOf = (g: string) => state.prio.owners[g]?.agent ?? "backend";

  // --- program-unreadable (and the structural states of a sub-ledger)
  if (tree) {
    for (const sub of Object.values(tree.subs)) {
      if (state.goals[sub.goal]?.state !== "open" || (sub.status !== "unreadable" && sub.status !== "outside")) continue;
      out.push({ code: "program-unreadable", goal: sub.goal, subject: sub.goal, detail: `sub-ledger ${str(sub.ledger, 80)} cannot be read (${sub.status === "outside" ? "outside the configured roots" : str(sub.error ?? "read failed", 60)}); its neglect counts from when ${sub.goal} opened`, openedMs: nowMs, observed: true, wakes: ctx.since !== undefined ? [{ ms: nowMs, at: now, who: "leader" }] : [] });
    }
  }

  // --- no-outcome
  const waitIndex = waitingByGoal(state);
  for (const s of rk.ranked) {
    if (s.kind === "internal") continue;
    const sub = tree?.subs[s.goal];
    const isTop = s.goal === topGoal;
    const W = isTop ? TOP_NO_OUTCOME_H : NO_OUTCOME_H;
    const sinceMs = nowMs - s.neglect_h * H;
    if (s.neglect_h < W) { dl(sinceMs + W * H, `no-outcome opens on ${s.goal}`); continue; }
    const reviews = reviewsOf(state, s.goal);
    let worst: string | null = null;
    if (sub?.status === "ok" && sub.state) {
      const n = subNeglect(sub, nowMs);
      worst = n.goal;
      if (n.goal) reviews.push(...reviewsOf(sub.state, n.goal));
    }
    // The window in force when it ran out: a goal that is top now was top for the 6 h limit only from the moment it became top.
    const t12 = sinceMs + NO_OUTCOME_H * H;
    const opening = isTop ? Math.min(t12, Math.max(sinceMs + TOP_NO_OUTCOME_H * H, hist.topSince(s.goal))) : t12;
    const first = ownerOf(s.goal);
    const sc = schedule(opening - W * H, W, reviews, nowMs, (fire) => {
      const ws = [{ ms: fire, who: first }];
      if (isTop || first === "leader") ws.push({ ms: fire, who: "leader" });
      else ws.push({ ms: fire + LEADER_DELAY_H * H, who: "leader" });
      return ws.filter((w, i, a) => a.findIndex((x) => x.who === w.who && x.ms === w.ms) === i);
    });
    const chain = waitChain(state, s.goal, waitIndex);
    const detail = `no outcome for ${Math.floor(s.neglect_h)}h (limit ${W}h${isTop ? ", top goal" : ""})${worst ? `; neglected in the sub-ledger: ${worst}` : ""}${chain ? `; waits: ${chain}` : ""}`;
    out.push({ code: "no-outcome", goal: s.goal, subject: s.goal, detail, openedMs: opening, wakes: sc.wakes.map((w) => mkWake(now, w)) });
    if (sc.next !== null) dl(sc.next, `next wake on ${s.goal}`);
  }

  // --- top-share
  const top = rk.ranked[0];
  if (top && top.kind === "owner") {
    const all = runStarts(state);
    const lo7 = nowMs - SHARE_LOOKBACK_DAYS * 24 * H;
    const starts: number[] = [];
    const mineMs: number[] = [];
    for (const r of all) {
      if (r.ms > nowMs || r.ms < lo7) continue;
      starts.push(r.ms);
      if (r.goal === top.goal) mineMs.push(r.ms);
    }
    const upTo = (arr: number[], x: number) => { let lo = 0, hi = arr.length; while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] <= x) lo = m + 1; else hi = m; } return lo; };
    // The share is taken over the time the goal has been the top goal, at most 12 h: a goal that only just became top has not yet been
    // given the chance to get half of anything, so nothing is said until it has been top for half the window (6 h).
    let histStart = Infinity;
    for (const g of Object.values(state.goals)) histStart = Math.min(histStart, parseTs(g.opened ?? g.ts) ?? Infinity);
    if (all.length > 0) histStart = Math.min(histStart, all[0].ms);
    const added = parseTs(state.goals[top.goal]?.opened ?? state.goals[top.goal]?.ts) ?? 0;
    const from = Math.max(histStart, added, hist.topSince(top.goal));
    const shareAt = (t: number): { n: number; share: number } => {
      const lo = Math.max(t - SHARE_WINDOW_H * H, from);
      const n = upTo(starts, t) - upTo(starts, lo);
      const mine = upTo(mineMs, t) - upTo(mineMs, lo);
      return { n, share: n === 0 ? 1 : mine / n };
    };
    const startable = Object.values(state.tasks).some((t) => t.goal === top.goal && (t.state === "ready" || (t.state === "added" && t.deps.every((d) => state.tasks[d]?.state === "done"))));
    const bad = (t: number) => { if (t - from < (SHARE_WINDOW_H / 2) * H) return false; const x = shareAt(t); return x.n >= SHARE_MIN_STARTS && x.share < SHARE_MIN; };
    for (const ms of starts) if (ms > nowMs - SHARE_WINDOW_H * H) dl(ms + SHARE_WINDOW_H * H, "a start leaves the top-share window");
    if (from + (SHARE_WINDOW_H / 2) * H > nowMs) dl(from + (SHARE_WINDOW_H / 2) * H, `${top.goal} has been top long enough for top-share`);
    if (startable && bad(nowMs)) {
      let t = nowMs;
      for (let i = 0; i < SHARE_LOOKBACK_DAYS * 96 && bad(t - SCAN_STEP); i++) t -= SCAN_STEP;
      const x = shareAt(nowMs);
      const wakes = leaderRepeats(t, reviewsOf(state, top.goal), nowMs, (ms, why) => dl(ms, `${why} on ${top.goal}`), "top-share wakes again");
      out.push({ code: "top-share", goal: top.goal, subject: top.goal, detail: `top goal ${top.goal} got ${Math.round(x.share * 100)}% of the last ${x.n} task starts in ${Math.round(Math.min(SHARE_WINDOW_H, (nowMs - from) / H))}h as top goal (limit ${SHARE_MIN * 100}%) while it had startable work`, openedMs: t, wakes: wakes.map((w) => mkWake(now, w)) });
    }
  }

  // --- owner-order: the ranking contradicts what the owner stated, with no inheritance path
  ownerOrder(state, now, ctx, rk, out, dl, hist);

  // --- lowered-under-alarm (this ledger's goals; a parent reads each readable sub-ledger the same way)
  loweredAlarms(state, now, "", out);
  if (tree) {
    const walk = (t: Tree, prefix: string) => {
      for (const sub of Object.values(t.subs)) {
        if (sub.status !== "ok" || !sub.state) continue;
        loweredAlarms(sub.state, now, `${prefix}${sub.goal}/`, out);
        walk(sub.tree, `${prefix}${sub.goal}/`);
      }
    };
    walk(tree, "");
  }

  // --- owner-tap
  ownerTaps(state, now, ctx, out, dl);

  // One wake per program goal: only its worst alarm wakes.
  for (const g of Object.values(state.goals)) {
    if (g.kind !== "program") continue;
    const mine = out.filter((a) => a.goal === g.id);
    if (mine.length < 2) continue;
    mine.sort((a, b) => ALARM_ORDER.indexOf(a.code) - ALARM_ORDER.indexOf(b.code));
    for (const a of mine.slice(1)) a.wakes = [];
  }
  out.sort((a, b) => ALARM_ORDER.indexOf(a.code) - ALARM_ORDER.indexOf(b.code) || a.subject.localeCompare(b.subject));
  return { alarms: out, deadlines };
}

/** Wakes that fell in the hour up to `now`, per goal (an alarm whose opening is only observed does not count). */
export function wakesLastHour(alarms: Alarm[], nowMs: number): { [goal: string]: Wake[] } {
  const by: { [goal: string]: Wake[] } = Object.create(null);
  for (const a of alarms) {
    if (a.observed || !a.goal) continue;
    for (const w of a.wakes) if (w.ms > nowMs - H && w.ms <= nowMs) (by[a.goal] ??= []).push(w);
  }
  return by;
}

// ---- owner-order --------------------------------------------------------------------------------------------------------

function ownerOrder(state: State, now: string, ctx: Ctx, rk: ReturnType<typeof score>, out: Alarm[], dl: (ms: number, why: string) => void, hist: History) {
  const nowMs = parseTs(now) ?? 0;
  type Pair = { a: string; b: string; why: string };
  /** Is some pair ranked against the owner's order? rows[i] ranks above rows[j]; the owner said the other way and rows[i] has no inherited part to excuse it. */
  const contradicted = (r: Ranking): Pair | null => {
    const rows = r.ranked.filter((s) => s.owner_rank !== null && s.kind !== "internal");
    for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i], b = rows[j];
      if ((a.owner_rank as number) > (b.owner_rank as number) && a.via === null && !a.expedite) return { a: a.goal, b: b.goal, why: `${a.goal} (owner rank ${a.owner_rank}) ranks above ${b.goal} (owner rank ${b.owner_rank})` };
    }
    return null;
  };
  const cur = rk.ranked.filter((s) => s.owner_rank !== null && s.kind !== "internal").length >= 2 ? contradicted(rk) : null;
  if (cur) {
    // The opening: walk back one event at a time (the ranking changes at events, and drifts linearly between them), at most one rescore
    // per event side; inside the segment where the order flipped, the crossing of the pair's two scores is solved, not scanned.
    const gap = (r: Ranking) => { const x = r.ranked.find((s) => s.goal === cur.a), y = r.ranked.find((s) => s.goal === cur.b); return x && y ? x.r_eff - y.r_eff : null; };
    const floor = Math.max(parseTs(state.goals[cur.a]?.opened ?? state.goals[cur.a]?.ts) ?? 0, parseTs(state.goals[cur.b]?.opened ?? state.goals[cur.b]?.ts) ?? 0);
    let opening = floor;
    let hi = nowMs;
    let hiGap = gap(rk) ?? 0;
    for (let i = hist.bounds.length - 1, n = 0; i >= 0 && n < OWNER_ORDER_EVENTS; i--, n++) {
      const b = hist.bounds[i];
      if (b <= floor) { opening = floor; break; }
      const at = hist.rank(b);
      if (!contradicted(at)) {
        const lo = gap(at);
        opening = lo !== null && hiGap > lo && lo < 0 ? Math.min(hi, Math.max(b, b + (hi - b) * (-lo / (hiGap - lo)))) : b;
        break;
      }
      const before = hist.rank(b - 1);
      if (!contradicted(before)) { opening = b; break; }
      hi = b - 1;
      hiGap = gap(before) ?? hiGap;
      opening = b;
    }
    opening = Math.max(opening, floor);
    const lead = rk.ranked[0].goal;
    const wakes = leaderRepeats(opening, reviewsOf(state, lead), nowMs, dl, `owner-order wakes again`);
    out.push({ code: "owner-order", goal: lead, subject: lead, detail: `ranking contradicts the owner's order: ${cur.why}, and no inheritance explains it`, openedMs: opening, wakes: wakes.map((w) => mkWake(now, w)) });
  }
  // A program goal's sub_order: the sub-ledger's ranking must not contradict it.
  const tree = ctx.tree;
  if (!tree) return;
  const orders: { [g: string]: string[] } = Object.create(null);
  for (const p of state.prio.sets) if (p.subOrder) orders[p.goal] = p.subOrder;
  for (const [g, order] of Object.entries(orders)) {
    const sub = tree.subs[g];
    if (!sub || sub.status !== "ok" || !sub.state || state.goals[g]?.state !== "open") continue;
    const sr = score(sub.state, now, { tauHours: sub.tauHours, neglectHours: neglectOverrides(sub.state, sub.tree, nowMs) });
    const pos = (id: string) => sr.ranked.findIndex((s) => s.goal === id);
    let bad: string | null = null;
    for (let i = 0; i < order.length && !bad; i++) for (let j = i + 1; j < order.length && !bad; j++) {
      const a = pos(order[i]), b = pos(order[j]);
      if (a >= 0 && b >= 0 && a > b) bad = `${order[j]} ranks above ${order[i]} in the sub-ledger`;
    }
    if (bad) out.push({ code: "owner-order", goal: g, subject: g, detail: `sub-ledger ranking contradicts sub_order [${order.join(" ")}]: ${bad}`, openedMs: nowMs, observed: true, wakes: ctx.since !== undefined ? [{ ms: nowMs, at: now, who: /^leader:/.test(state.prio.owners[g]?.agent ?? "") ? (state.prio.owners[g]?.agent as string) : "leader" }] : [] });
  }
}

/** First wake at `startMs`, then one per full window with no review. */
function leaderRepeats(startMs: number, reviews: number[], nowMs: number, dl: (ms: number, why: string) => void, why: string): { ms: number; who: string }[] {
  const wakes: { ms: number; who: string }[] = [{ ms: startMs, who: "leader" }];
  let at = startMs;
  for (let i = 0; i < 100; i++) {
    const nx = at + SHARE_WINDOW_H * H;
    const r = reviews.filter((q) => q > at && q <= nx).sort((a, b) => a - b)[0];
    if (r !== undefined) { at = r; continue; }
    if (nx > nowMs) { dl(nx, why); break; }
    wakes.push({ ms: nx, who: "leader" });
    at = nx;
  }
  return wakes;
}

// ---- lowered-under-alarm -----------------------------------------------------------------------------------------------

/** Did the goal have an open no-outcome alarm at `ms`? The window is the plain 12 h (the top-goal 6 h is not known back then without a rescore). */
function alarmOpenAt(state: State, goal: string, ms: number): number | null {
  const g = state.goals[goal];
  if (!g) return null;
  const since = parseTs(lastReachedAt(state, goal, ms)) ?? parseTs(g.opened ?? g.ts);
  if (since === null) return null;
  const h = (ms - since) / H;
  return h >= NO_OUTCOME_H ? h : null;
}

function loweredAlarms(state: State, now: string, prefix: string, out: Alarm[]) {
  if (!state.prio.used) return;
  const nowMs = parseTs(now) ?? 0;
  const seen = new Set<string>();
  const add = (goal: string, at: number, detail: string, key: string) => {
    if (seen.has(key) || nowMs - at > LOWERED_OPEN_H * H || at > nowMs) return;
    seen.add(key);
    out.push({ code: "lowered-under-alarm", goal: prefix === "" ? goal : "", subject: `${prefix}${goal}`, detail, openedMs: at, wakes: [] });
  };
  // What the owner ordered (a command with owner_words) is not shelving: the owner knows. A hold's alarm closes when the hold ends.
  const lowered = state.prio.lowered.filter((x) => x.owner !== true);
  for (const l of lowered) {
    const at = parseTs(l.ts);
    if (at === null) continue;
    const h = alarmOpenAt(state, l.goal, at);
    if (h !== null) add(l.goal, at, `${l.goal} rate lowered ${l.from}→${l.to} at ${l.ts} with no outcome for ${Math.floor(h)}h`, `rate:${l.line}`);
    const twice = lowered.filter((x) => x.goal === l.goal && (parseTs(x.ts) ?? 0) <= at && at - (parseTs(x.ts) ?? 0) <= LOWERED_TWICE_DAYS * 24 * H);
    if (twice.length >= 2) add(l.goal, at, `${l.goal} rate lowered ${twice.length} times in ${LOWERED_TWICE_DAYS} days (latest ${l.from}→${l.to} at ${l.ts})`, `twice:${l.line}`);
  }
  for (const sh of state.prio.shelved) {
    const at = parseTs(sh.ts);
    if (at === null || sh.owner === true || (sh.how === "hold" && !isHeld(state, sh.goal, nowMs))) continue;
    const h = alarmOpenAt(state, sh.goal, at);
    if (h !== null) add(sh.goal, at, `${sh.goal} ${sh.how === "hold" ? "held" : sh.how === "cancel" ? "cancelled" : "closed without its final milestone"} at ${sh.ts} with no outcome for ${Math.floor(h)}h`, `shelf:${sh.line}`);
  }
}

/** `lowered-under-alarm` alone: for tests and for a caller that reads one ledger. */
export function loweredUnderAlarm(state: State, now: string): Alarm[] {
  const out: Alarm[] = [];
  loweredAlarms(state, now, "", out);
  return out;
}

// ---- owner-tap -----------------------------------------------------------------------------------------------------------

function itemOf(state: State, ctx: Ctx, w: unknown): { id: string; it: State["items"][string] | undefined } | null {
  if (!isObj(w) || typeof w.item !== "string") return null;
  if (typeof w.ledger === "string") {
    const r = ctx.remote?.[w.ledger];
    return { id: w.item, it: r ? r.items[w.item] : { id: w.item, state: "queued", ts: "" } }; // an unreadable ledger leaves the tap open
  }
  return { id: w.item, it: state.items[w.item] };
}

function ownerTaps(state: State, now: string, ctx: Ctx, out: Alarm[], dl: (ms: number, why: string) => void) {
  if (!state.prio.used) return;
  const nowMs = parseTs(now) ?? 0;
  const ownerOf = (g: string | undefined) => (g ? state.prio.owners[g]?.agent ?? "backend" : "backend");
  const itemGoal = (it: State["items"][string]) => it.goal ?? (it.task ? goalOfTask(state, it.task) ?? undefined : undefined);
  // One alarm per goal (or per item with no goal): a batch of taps is one wake, not one per item.
  const byKey: { [k: string]: { goal: string; reasons: string[]; openedMs: number; who: Set<string>; first: number } } = Object.create(null);
  const note = (key: string, goal: string, reason: string, openedMs: number, who: string) => {
    const x = (byKey[key] ??= { goal, reasons: [], openedMs, who: new Set(), first: openedMs });
    x.reasons.push(reason);
    x.who.add(who);
    x.openedMs = Math.max(x.openedMs, openedMs);
    x.first = Math.min(x.first, openedMs);
  };
  for (const it of Object.values(state.items)) {
    if (!openItem(it.state) || !it.v) continue; // a legacy item is not judged by rules it was written before
    const at = parseTs(it.ts);
    if (at === null) continue;
    const g = itemGoal(it);
    const reasons: string[] = [];
    let openedMs = at;
    let who = ownerOf(g);
    if (it.class === undefined) reasons.push("no class (only identity, root_host, secret, physical, money, message_to_people or deploy_publish_irreversible waits on the owner)");
    else if (!it.check || !(it.command || it.place)) reasons.push("not prepared (needs place or command, and check)");
    if (it.state === "queued") {
      if (nowMs - at > TAP_UNSENT_MIN * MIN) { reasons.push(`queued ${Math.floor((nowMs - at) / MIN)} min and not sent`); who = "leader"; openedMs = Math.max(openedMs, at + TAP_UNSENT_MIN * MIN); }
      else dl(at + TAP_UNSENT_MIN * MIN, `tap ${it.id} goes stale unsent`);
    } else {
      const sent = parseTs(it.sentTs);
      if (sent !== null) {
        const limit = sent + ((it.minutes ?? 0) * MIN) + TAP_GRACE_H * H;
        if (nowMs > limit) { reasons.push(`sent ${Math.floor((nowMs - sent) / H)}h ago and unanswered (${it.minutes ?? 0} min + ${TAP_GRACE_H}h allowed)`); who = "leader"; openedMs = Math.max(openedMs, limit); }
        else dl(limit, `tap ${it.id} goes stale unanswered`);
      }
    }
    if (reasons.length === 0) continue;
    note(g ?? it.id, g ?? "", `${it.id} ${str(it.title ?? "", 40)}: ${reasons.join("; ")}`, openedMs, who);
  }
  // A goal whose only open work is a tap.
  const byGoal: { [g: string]: { open: number; tapped: number; since: number } } = Object.create(null);
  for (const t of Object.values(state.tasks)) {
    if (!t.goal || isSeat(t) || !(t.state === "added" || t.state === "ready" || t.state === "running" || t.state === "waiting")) continue;
    const x = (byGoal[t.goal] ??= { open: 0, tapped: 0, since: 0 });
    x.open++;
    if (t.state !== "waiting") continue;
    const leaves = waitParts(t.wait).map((w) => itemOf(state, ctx, w)).filter((q): q is NonNullable<typeof q> => q !== null);
    if (leaves.length > 0 && leaves.every((q) => !q.it || openItem(q.it.state))) { x.tapped++; x.since = Math.max(x.since, parseTs(t.waitTs) ?? 0); }
  }
  for (const [g, x] of Object.entries(byGoal)) {
    const goal = state.goals[g];
    if (!goal || goal.state !== "open" || isHeld(state, g, nowMs) || x.open === 0 || x.tapped !== x.open) continue;
    note(g, g, `its only open work is waiting on an owner tap; route around it or take the default`, x.since, ownerOf(g));
  }
  for (const [key, x] of Object.entries(byKey)) {
    const reviews = x.goal ? reviewsOf(state, x.goal) : [];
    const who = [...x.who];
    const sc = schedule(x.first - TAP_GRACE_H * H, TAP_GRACE_H, reviews, nowMs, (fire) => who.map((w) => ({ ms: fire, who: w })));
    if (sc.next !== null) dl(sc.next, `owner-tap wakes again on ${key}`);
    out.push({ code: "owner-tap", goal: x.goal, subject: key, detail: str(x.reasons.slice(0, 4).join(" | ") + (x.reasons.length > 4 ? ` | +${x.reasons.length - 4} more` : ""), 400), openedMs: x.first, wakes: sc.wakes.map((w) => mkWake(now, w)) });
  }
}

// ---- the clock -----------------------------------------------------------------------------------------------------------

/** The earliest time after `now` that any alarm of this ledger can open or wake again. Whoever runs `check` arms a wake for it. */
export function nextDeadline(state: State, now: string, ctx: Ctx = {}): { at: string | null; why: string | null } {
  const nowMs = parseTs(now) ?? 0;
  if (!state.prio.used || ctx.prioritizer === "off") return { at: null, why: null }; // alarms are off in a ledger that never used the prioritizer, or that turned it off
  const set = alarmSet(state, now, ctx);
  const all = [...set.deadlines];
  for (const h of Object.values(state.holds)) { const e = parseTs(h.end); if (e !== null && e > nowMs) all.push({ ms: e, why: `hold on ${h.scope} ends` }); }
  for (const p of state.prio.sets) if (p.profile === "fixed_date") { const d = parseTs(p.date); if (d !== null && d - 48 * H > nowMs) all.push({ ms: d - 48 * H, why: `fixed_date window opens on ${p.goal}` }); }
  let best: Deadline | null = null;
  for (const d of all) if (d.ms > nowMs && (best === null || d.ms < best.ms)) best = d;
  return best ? { at: fmtIso(best.ms, offsetMin(now)), why: best.why } : { at: null, why: null };
}
