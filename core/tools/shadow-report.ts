// shadow-report: the code's first cut of the wake gate's shadow classification (WAKE-GATE-SPEC r2, 6.1 items 4-5, 6.3).
//   node core/tools/shadow-report.ts --log <wake.log> --ledger <ledger.jsonl> [--since <ISO>] [--now <ISO>] [--ledger-id <ENS_DIR>] [--core <dir holding ens.ts>] [--json]
// Read-only: the log and the ledger are only read; prefixes of the ledger go to fresh temp directories, which are removed at the end.
// Not part of the `ens` CLI. It re-runs `ens wakes --now` on ledger prefixes (the replay harness's runner).
// Exit: 0 no "code wrong", 1 any "code wrong", 2 bad input.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isoIst, mkTemp, readLedger, runWakes } from "../test/replay/lib.ts";
import type { EnsRunner, Line, Wake } from "../test/replay/lib.ts";

const MIN = 60_000;
export const AGREE_MIN = 10;
export const OPEN_CLASS_MIN = 60; // an open key is classed once it has been open this long
export const KEYS_NEEDED = 30;
const REFIRE_GRACE_MS = 2 * MIN; // a wait that cleared less than this before its Ready/Started is not a missed reason

export type ShadowRec = { ev: "shadow"; key: string; to: string; agent: string | null; target: string | null; ledger?: string; since: string | null; first_seen: string; parked: string | null; closed_at: string | null; closed_by_line: number | null; agent_turns_between: number | null };
export type Cls = "agree" | "agent-wrong" | "parked" | "code-wrong" | "ambiguous" | "pending";
export type Row = {
  key: string; kind: string; to: string; target: string | null; since: string | null; first_seen: string; closed_at: string | null; parked: string | null;
  turns: number | null; open_min: number | null; class: Cls; why: string; evidence: string[]; closed_by_line: number | null;
};
export type Report = {
  now: string; since: string | null; keys: number; classed: number; needed: number; enough: boolean;
  counts: { [c: string]: number }; code_wrong: Row[]; ambiguous: Row[]; rows: Row[]; missing_reason: Row[];
};

class BadInput extends Error {}
const ms = (v: string | null | undefined): number | null => { const n = v ? Date.parse(v) : NaN; return Number.isFinite(n) ? n : null; };
const cite = (l: Line | undefined): string => (l ? `L${l.n} ${l.ts !== null ? isoIst(l.ts) : "?"} ${l.ev} by ${l.by} ${JSON.stringify(l.d).slice(0, 160)}` : "no such ledger line");
const kindOf = (key: string): string => key.split(":")[0];
const hashOf = (raw: string): string => createHash("sha256").update(raw).digest("hex").slice(0, 12);

// ---------------------------------------------------------------------------------------------------------------- the log

export function parseLog(text: string, ledgerId?: string): ShadowRec[] {
  const out: ShadowRec[] = [];
  let n = 0;
  for (const raw of text.split("\n")) {
    if (raw.trim() === "") continue;
    n++;
    let o: any;
    try { o = JSON.parse(raw); } catch { throw new BadInput(`wake.log line ${n} is not JSON`); }
    if (o === null || typeof o !== "object" || o.ev !== "shadow") continue;
    if (typeof o.key !== "string" || typeof o.first_seen !== "string" || ms(o.first_seen) === null) throw new BadInput(`wake.log line ${n}: a shadow line needs key and first_seen`);
    if (ledgerId !== undefined && o.ledger !== undefined && path.resolve(String(o.ledger)) !== path.resolve(ledgerId)) continue;
    out.push({ ev: "shadow", key: o.key, to: String(o.to ?? ""), agent: o.agent ?? null, target: o.target ?? null, ledger: o.ledger, since: o.since ?? null, first_seen: o.first_seen, parked: o.parked ?? null, closed_at: o.closed_at ?? null, closed_by_line: null, agent_turns_between: typeof o.agent_turns_between === "number" ? o.agent_turns_between : null });
  }
  return out;
}

export type Episode = { open: ShadowRec; close: ShadowRec | null; n: number };
/** Pair open and close lines by key + ledger, in order. A second open of a key (closed or not) is a further episode. */
export function episodes(recs: ShadowRec[]): Episode[] {
  const byKey = new Map<string, Episode[]>();
  const all: Episode[] = [];
  for (const r of recs) {
    const id = `${r.ledger ?? ""}\u0000${r.key}`;
    const list = byKey.get(id) ?? byKey.set(id, []).get(id)!;
    if (r.closed_at === null) { const e = { open: r, close: null, n: list.length + 1 }; list.push(e); all.push(e); continue; }
    const e = [...list].reverse().find((x) => x.close === null);
    if (e) e.close = r;
    else { const x = { open: { ...r, closed_at: null, agent_turns_between: null }, close: r, n: list.length + 1 }; list.push(x); all.push(x); } // a close with no open line (log rotated)
  }
  return all;
}

// ---------------------------------------------------------------------------------------------------------------- replay helpers

class Replayer {
  dir = mkTemp("shadow-report-");
  runs = 0;
  r: EnsRunner;
  lines: Line[];
  constructor(r: EnsRunner, lines: Line[]) { this.r = r; this.lines = lines; fs.writeFileSync(path.join(this.dir, "ens.config.json"), JSON.stringify({ wake: "shadow" })); }
  /** `ens wakes` over the first n ledger lines at time nowMs. null when the run failed or the ledger holds. */
  async at(n: number, nowMs: number): Promise<Wake[] | null> {
    fs.writeFileSync(path.join(this.dir, "ledger.jsonl"), this.lines.slice(0, n).map((l) => l.raw).join("\n") + (n > 0 ? "\n" : ""));
    this.runs++;
    const res = await runWakes(this.r, this.dir, nowMs, null);
    if (res.code !== 0 || !res.out || res.out.mode === "hold") return null;
    return res.out.wakes;
  }
  done() { fs.rmSync(this.dir, { recursive: true, force: true }); fs.rmSync(this.dir + ".agents.json", { force: true }); }
}

/** Lines with ts at or before t (the ledger is appended in time order; a stray earlier ts does not move the cut). */
function countUpTo(lines: Line[], t: number): number {
  let n = 0;
  for (let i = 0; i < lines.length; i++) if (lines[i].ts !== null && lines[i].ts! <= t) n = i + 1;
  return n;
}

const CLOSERS: { [kind: string]: (l: Line, subject: string) => boolean } = {
  "cleared-wait": (l, s) => /^Task(Ready|Started|Waiting|Cancelled|Done|Failed)$/.test(l.ev) && l.d.task === s,
  "cmd": (l) => l.ev === "CmdDone" || l.ev === "CmdRefused",
  "run-finished": (l, s) => /^Run(Ended|Lost|Error|Stopped)$/.test(l.ev) && `${l.d.task}/${l.d.run}` === s,
  "deadline": (l, s) => l.ev === "HoldEnded" && (l.d.scope === s || s === "all" || s === "all/leader"),
};

/** The ledger line that opened a key: the line whose text hashes to the key's last segment. */
function openerOf(lines: Line[], key: string): Line | undefined {
  const k = kindOf(key);
  if (k === "alarm") return undefined;
  const h = key.slice(key.lastIndexOf(":") + 1);
  return lines.find((l) => hashOf(l.raw) === h);
}

const isRole = (s: string) => /^backend:G\d+$/.test(s);
/** The role a ledger `by` names: lead -> leader; backend and backend:<goal> as written. */
const roleOf = (by: string): string => (by === "lead" ? "leader" : by);

// ---------------------------------------------------------------------------------------------------------------- classify

type Ctx = { lines: Line[]; rep: Replayer; nowMs: number };

async function classify(ep: Episode, ctx: Ctx): Promise<Row> {
  const { lines, rep, nowMs } = ctx;
  const o = ep.open, c = ep.close;
  const kind = kindOf(o.key);
  const first = ms(o.first_seen)!;
  const sinceMs = ms(o.since) ?? first;
  const closedMs = c ? ms(c.closed_at) : null;
  const turns = c ? c.agent_turns_between : null;
  const end = closedMs ?? nowMs;
  const openMin = (end - sinceMs) / MIN;
  const evidence: string[] = [`log open: ${JSON.stringify({ key: o.key, to: o.to, target: o.target, since: o.since, first_seen: o.first_seen, parked: o.parked })}`];
  if (c) evidence.push(`log close: closed_at ${c.closed_at}, agent_turns_between ${c.agent_turns_between}`);
  const row: Row = { key: o.key, kind, to: o.to, target: o.target, since: o.since, first_seen: o.first_seen, closed_at: c?.closed_at ?? null, parked: o.parked ?? c?.parked ?? null, turns, open_min: Math.round(openMin * 10) / 10, class: "ambiguous", why: "", evidence, closed_by_line: null };
  const fin = (cls: Cls, why: string): Row => { row.class = cls; row.why = why; return row; };

  const opener = openerOf(lines, o.key);
  if (kind !== "alarm" && !opener) return fin("code-wrong", "never true: no ledger line hashes to this key, so the reason has no opening line");

  // Replay `ens wakes` over [first_seen .. closed_at] to check the key was true and to derive closed_by_line. Kinds that need facts the tool lacks (agent statuses, pins, files) skip it.
  const on: any = opener?.d?.on;
  const needsOutside = kind === "run-finished" || (kind === "cleared-wait" && JSON.stringify(on ?? "").match(/"(pin|file)"/) !== null);
  if (!needsOutside) {
    const n0 = countUpTo(lines, first);
    const here = await rep.at(n0, first);
    if (here !== null && !here.some((w) => w.key === o.key)) return fin("code-wrong", `never true: \`ens wakes --now ${isoIst(first)}\` over the first ${n0} ledger lines does not list the key at its own first_seen`) && (row.evidence.push(`opening line: ${cite(opener)}`), row);
    if (c && closedMs !== null) {
      const n1 = countUpTo(lines, closedMs);
      const steps: { n: number; t: number }[] = [];
      for (let n = Math.max(n0, 1); n <= n1; n++) { const t = lines[n - 1].ts; if (n > n0) steps.push({ n, t: Math.max(first, Math.min(t ?? first, closedMs)) }); }
      steps.push({ n: n1, t: closedMs });
      // binary search for the first step where the key is absent (a key closes once)
      const lastW = await rep.at(steps[steps.length - 1].n, steps[steps.length - 1].t);
      if (lastW !== null && lastW.some((w) => w.key === o.key)) evidence.push(`replay still lists the key at closed_at ${c.closed_at}; the module closed it for a reason the tool cannot see`);
      else {
        let lo = 0, hi = steps.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          const w = await rep.at(steps[mid].n, steps[mid].t);
          if (w !== null && !w.some((x) => x.key === o.key)) hi = mid; else lo = mid + 1;
        }
        const s = steps[lo];
        // the closer is the newest line of that prefix when a new line made the difference; otherwise the clock did
        const prevN = lo > 0 ? steps[lo - 1].n : n0;
        if (s.n > prevN) { row.closed_by_line = s.n; evidence.push(`closed by ${cite(lines[s.n - 1])}`); }
        else evidence.push("closed by the clock (no new ledger line)");
      }
    }
  }
  if (row.closed_by_line === null && c && closedMs !== null && opener && CLOSERS[kind]) {
    const f = CLOSERS[kind];
    const idx = lines.findIndex((l) => l.n > opener.n && l.ts !== null && l.ts <= closedMs + 2 * MIN && f(l, o.key.split(":")[1]));
    if (idx >= 0 && !evidence.some((e) => e.startsWith("closed by"))) { row.closed_by_line = lines[idx].n; evidence.push(`closed by ${cite(lines[idx])}`); }
  }
  if (opener) evidence.push(`opening line: ${cite(opener)}`);

  // wrong target: the closing line came from a different backend than the one named
  const closer = row.closed_by_line !== null ? lines[row.closed_by_line - 1] : undefined;
  if (closer && isRole(o.to) && isRole(roleOf(closer.by)) && roleOf(closer.by) !== o.to) return fin("code-wrong", `wrong target: the key names ${o.to} but ${closer.by} closed it`);

  if (o.parked || c?.parked) return fin("parked", `parked (${row.parked}) while open: not a lost wake`);
  if (!c) {
    if (openMin < OPEN_CLASS_MIN) return fin("pending", `still open, ${row.open_min} min < ${OPEN_CLASS_MIN} min`);
    return fin("ambiguous", `open ${row.open_min} min with no close line: the log has no turn count for an open key`);
  }
  if (openMin <= AGREE_MIN) return fin("agree", `closed in ${row.open_min} min (≤ ${AGREE_MIN})`);
  if (first - sinceMs > AGREE_MIN * MIN) return fin("ambiguous", `opened ${Math.round((first - sinceMs) / MIN)} min before the module first saw it (backfill): idle time before first_seen is unknown`);
  if (o.target === null) return fin("ambiguous", "the owner could not be resolved (target null)");
  if (turns === 0) return fin("agent-wrong", `open ${row.open_min} min while ${o.target} had 0 turns: a lost wake`);
  if (turns === null) return fin("ambiguous", "close line has no agent_turns_between");
  return fin("ambiguous", `open ${row.open_min} min but ${o.target} had ${turns} turn(s): busy the whole time, or acted on something else; the log cannot tell`);
}

/** Missing reasons: on each TaskReady/TaskStarted at time T inside the observed window, `ens wakes --now T` over the lines before it lists a cleared wait for the task that held for over 2 min, yet the log has no record of that key. */
async function missingReasons(lines: Line[], recs: ShadowRec[], ctx: Ctx, sinceMs: number | null): Promise<Row[]> {
  const out: Row[] = [];
  if (recs.length === 0) return out;
  const observedFrom = Math.min(...recs.map((r) => ms(r.first_seen)!));
  const seen = new Set(recs.map((r) => r.key));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!/^Task(Ready|Started)$/.test(l.ev) || l.ts === null || typeof l.d.task !== "string") continue;
    if (l.ts < observedFrom || l.ts > ctx.nowMs || (sinceMs !== null && l.ts < sinceMs)) continue;
    const w = await ctx.rep.at(i, l.ts);
    const hit = w?.find((x) => x.kind === "cleared-wait" && x.subject === l.d.task && x.since !== null && ms(x.since)! <= l.ts - REFIRE_GRACE_MS);
    if (!hit || seen.has(hit.key)) continue;
    out.push({ key: hit.key, kind: "cleared-wait", to: hit.to, target: null, since: hit.since, first_seen: "", closed_at: isoIst(l.ts), parked: hit.parked, turns: null, open_min: null, class: "code-wrong", closed_by_line: l.n,
      why: `missing reason: ${l.d.task}'s wait held since ${hit.since} and ${l.ev} came at ${isoIst(l.ts)}, but the module logged no key`, evidence: [`closing line: ${cite(l)}`, `ens wakes at that time listed ${hit.key}`] });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------- the report

export async function buildReport(o: { log: string; ledger: string; since?: string; now?: string; ledgerId?: string; core?: string }): Promise<Report> {
  let logText: string, lines: Line[];
  try { logText = fs.readFileSync(o.log, "utf8"); } catch { throw new BadInput(`cannot read --log ${o.log}`); }
  try { lines = readLedger(o.ledger); } catch { throw new BadInput(`cannot read --ledger ${o.ledger}`); }
  const sinceMs = o.since !== undefined ? ms(o.since) : null;
  if (o.since !== undefined && sinceMs === null) throw new BadInput(`--since ${o.since} is not an ISO time`);
  const nowMs = o.now !== undefined ? ms(o.now) : Date.now();
  if (nowMs === null) throw new BadInput(`--now ${o.now} is not an ISO time`);
  const ensTs = path.join(o.core ? path.resolve(o.core) : fileURLToPath(new URL("..", import.meta.url)), "ens.ts");
  if (!fs.existsSync(ensTs)) throw new BadInput(`no ens.ts at ${ensTs}`);

  const all = parseLog(logText, o.ledgerId).filter((r) => sinceMs === null || ms(r.first_seen)! >= sinceMs);
  const eps = episodes(all);
  const rep = new Replayer({ ensTs, node: process.execPath }, lines);
  const ctx: Ctx = { lines, rep, nowMs };
  try {
    const rows: Row[] = [];
    for (const ep of eps) {
      const r = await classify(ep, ctx);
      if (ep.n > 1) { r.class = "code-wrong"; r.why = `re-fire: the key opened again (episode ${ep.n}) after it was ${ep.close ? "closed" : "open"}; ${r.why}`; }
      rows.push(r);
    }
    const missing = await missingReasons(lines, all, ctx, sinceMs);
    const counts: { [c: string]: number } = { agree: 0, "agent-wrong": 0, parked: 0, "code-wrong": 0, ambiguous: 0, pending: 0 };
    for (const r of rows) counts[r.class]++;
    counts["code-wrong"] += missing.length;
    const classed = rows.length - counts.pending + missing.length;
    return { now: isoIst(nowMs), since: o.since ?? null, keys: rows.length, classed, needed: KEYS_NEEDED, enough: classed >= KEYS_NEEDED, counts, code_wrong: [...rows.filter((r) => r.class === "code-wrong"), ...missing], ambiguous: rows.filter((r) => r.class === "ambiguous"), rows, missing_reason: missing };
  } finally { rep.done(); }
}

export function markdown(r: Report): string {
  const out: string[] = [];
  out.push(`# Wake gate shadow report`, "", `Now ${r.now}${r.since ? `, since ${r.since}` : ""}. Spec: WAKE-GATE-SPEC §6.1 items 4-5, §6.3.`, "");
  out.push(`## Classes`, "", "| Class | Keys |", "|---|---|");
  for (const c of ["agree", "agent-wrong", "parked", "code-wrong", "ambiguous", "pending"]) out.push(`| ${c} | ${r.counts[c]} |`);
  out.push("", `**Keys classed: ${r.classed} of ${r.needed} needed** (${r.enough ? "enough" : "not enough yet"}). Pending keys, still open under ${OPEN_CLASS_MIN} min, are not counted. Total keys in the log: ${r.keys}.`);
  out.push("", `**Takeover test (0 code wrong, ≥ ${r.needed} classed): ${r.counts["code-wrong"] === 0 && r.enough ? "PASS" : r.counts["code-wrong"] > 0 ? "FAIL (code wrong)" : "NOT YET (too few keys)"}**`);
  out.push("", `## Code wrong (${r.code_wrong.length})`, "");
  if (r.code_wrong.length === 0) out.push("None.");
  for (const x of r.code_wrong) { out.push(`### ${x.key}`, `- to ${x.to}, target ${x.target ?? "unresolved"}, since ${x.since ?? "?"}`, `- ${x.why}`); for (const e of x.evidence) out.push(`  - ${e}`); out.push(""); }
  out.push(`## Ambiguous, for the observer (${r.ambiguous.length})`, "");
  if (r.ambiguous.length === 0) out.push("None.");
  for (const x of r.ambiguous) out.push(`- ${x.key} → ${x.to}: ${x.why}`);
  out.push("");
  return out.join("\n");
}

// ---------------------------------------------------------------------------------------------------------------- main

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const val = (n: string): string | undefined => { const i = argv.indexOf("--" + n); return i >= 0 ? argv[i + 1] : undefined; };
  try {
    const known = new Set(["log", "ledger", "since", "now", "ledger-id", "core", "json"]);
    for (let i = 0; i < argv.length; i++) if (argv[i].startsWith("--")) { if (!known.has(argv[i].slice(2))) throw new BadInput(`unknown flag ${argv[i]}`); if (argv[i] !== "--json") { if (argv[i + 1] === undefined || argv[i + 1].startsWith("--")) throw new BadInput(`${argv[i]} needs a value`); i++; } } else throw new BadInput(`unexpected argument ${argv[i]}`);
    const log = val("log"), ledger = val("ledger");
    if (!log || !ledger) throw new BadInput("usage: shadow-report.ts --log <wake.log> --ledger <ledger.jsonl> [--since <ISO>] [--now <ISO>] [--ledger-id <dir>] [--core <dir>] [--json]");
    const rep = await buildReport({ log, ledger, since: val("since"), now: val("now"), ledgerId: val("ledger-id"), core: val("core") });
    process.stdout.write(argv.includes("--json") ? JSON.stringify(rep) + "\n" : markdown(rep));
    process.exit(rep.counts["code-wrong"] > 0 ? 1 : 0);
  } catch (e) {
    if (e instanceof BadInput) { process.stderr.write(`shadow-report: ${e.message}\n`); process.exit(2); }
    throw e;
  }
}
