// Replay a ledger through `ens wakes` and score it against WAKE-GATE-SPEC section 5.
//   node replay.ts --core <dir holding ens.ts> --ledger <file> --name <label> [--incidents <json>] [--grid 1] [--jobs 4] [--limit N]
// Prints JSON lines on stdout: {"t":"key",...} per reason, then one {"t":"result",...}. Read-only on the ledger. No clock reads.
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { isoIst, planSteps, readLedger, trackKeys, walk, ymd } from "./lib.ts";
import type { KeyRec, Line, StepRes } from "./lib.ts";
import { simulate } from "./sim.ts";

function arg(name: string, dflt?: string): string | undefined {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 ? process.argv[i + 1] : dflt;
}
const MIN = 60_000;
const cite = (l: Line | undefined): string => (l ? `L${l.n} ${l.ts !== null ? isoIst(l.ts) : "?"} ${l.ev} ${l.d.task ?? l.d.scope ?? l.d.goal ?? ""}`.trim() : "?");
const pct = (a: number[], p: number): number | null => (a.length ? a.slice().sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((a.length * p) / 100))] : null);

/** Lines that decide a parked wait: the goal's open runs and the holds that cover it, at the prefix n. */
function explainPark(lines: Line[], n: number, goal: string, task: string): string[] {
  const out: string[] = [];
  const open = new Map<string, Line>();
  const holds = new Map<string, Line>();
  for (const l of lines.slice(0, n)) {
    const t = typeof l.d.task === "string" ? l.d.task : "";
    if (l.ev === "TaskStarted" && t.split(".")[0] === goal) open.set(`${t}/${l.d.run}`, l);
    else if (/^Run(Ended|Lost|Error|Stopped)$/.test(l.ev)) open.delete(`${t}/${l.d.run}`);
    else if (l.ev === "HoldSet") holds.set(String(l.d.scope), l);
    else if (l.ev === "HoldEnded") holds.delete(String(l.d.scope));
  }
  for (const l of open.values()) out.push(`open run: ${cite(l)}`);
  for (const [scope, l] of holds) if (scope === "all" || scope === goal || scope === `goal:${goal}` || scope === task || scope === `task:${task}`) out.push(`hold: ${cite(l)} end ${l.d.end}`);
  return out;
}

type Inc = { id: string | number; title: string; kind: string; expect?: string; subjects: string[]; from?: string; to?: string; at?: string; spanMin?: number; line?: number; why?: string; reminder?: boolean };

function evalIncident(inc: Inc, keys: KeyRec[], lines: Line[], sim: ReturnType<typeof simulate>, graceMs: number): any {
  const base = { id: inc.id, title: inc.title, expected: inc.expect ?? inc.kind };
  const lineAt = (k: number | null) => (k ? lines[k - 1] : undefined);
  if (inc.kind === "known-miss") {
    const at = Date.parse(inc.at!), span = (inc.spanMin ?? 60) * MIN;
    const hit = keys.filter((k) => inc.subjects.includes(k.subject) && k.openedMs >= at && k.openedMs <= at + span);
    const l = inc.line ? lines[inc.line - 1] : undefined;
    return { ...base, status: "known-miss", ok: true, why: inc.why, line: inc.line ? cite(l) : null,
      confirmed: hit.length === 0, note: hit.length === 0 ? "no reason opened for the subject in the window, as expected" : `a reason did open: ${hit.map((k) => k.key).join(", ")} (better than the spec expected)` };
  }
  const from = Date.parse(inc.from!), to = Date.parse(inc.to!);
  const bySubject = keys.filter((k) => k.kind === inc.kind && inc.subjects.some((s) => k.subject === s || k.subject.endsWith(s) || k.subject.includes(s)));
  let k = bySubject.filter((x) => x.sinceMs !== null && x.sinceMs >= from && x.sinceMs <= to).sort((a, b) => a.openedMs - b.openedMs)[0];
  let method = "since in window";
  if (!k) { k = bySubject.filter((x) => x.openedMs <= to && (x.closedMs === null || x.closedMs >= from)).sort((a, b) => a.openedMs - b.openedMs)[0]; method = "open at the incident time"; }
  if (!k) return { ...base, status: "missed", ok: false, why: "no reason of this kind and subject was open in the window", candidates: bySubject.slice(0, 5).map((x) => `${x.key} since ${x.since}`) };
  const lateMs = k.openedMs - (k.sinceMs ?? from);
  const onTime = lateMs <= graceMs;
  const parked = k.parkedEver;
  const goal = k.subject.split(".")[0];
  const deciding = parked ? explainPark(lines, k.parkedN ?? k.openedN, goal, k.subject) : [];
  const ks = sim.keys.get(k.key);
  let status = !onTime ? "late" : parked && inc.expect === "caught-or-parked" ? "parked" : "caught";
  let ok = status === "caught" || status === "parked";
  const o: any = { ...base, status, ok, key: k.key, method, since: k.since, opened: isoIst(k.openedMs), opened_after_s: Math.round(lateMs / 1000), parked: parked, parked_deciding_lines: deciding,
    opening_step_line: cite(lines[k.openedN - 1]), closed_by: k.closedMs === null ? "still open at the end of the ledger" : k.closedByClock ? `clock at ${isoIst(k.closedMs)}` : cite(lineAt(k.closedByLine)),
    pickup_minutes: k.closedMs !== null && k.sinceMs !== null ? Math.round((k.closedMs - k.sinceMs) / MIN) : null };
  if (inc.reminder) {
    const open = (k.closedMs ?? Infinity) - k.openedMs;
    o.sim = { first_sent: ks?.firstSentMs ? isoIst(ks.firstSentMs) : null, reminder: ks?.reminderMs ? isoIst(ks.reminderMs) : null, leader_line: ks?.escalationMs ? isoIst(ks.escalationMs) : null };
    const need = parked || open < 30 * MIN || (ks?.reminderMs !== null && (open < 60 * MIN || ks?.escalationMs !== null));
    o.reminder_ok = !!need; if (!need) { o.ok = false; o.status = "caught-without-reminder"; }
  }
  return o;
}

async function main() {
  const core = arg("core")!;
  const ledgerFile = arg("ledger")!;
  const name = arg("name", path.basename(path.dirname(ledgerFile)))!;
  const grid = Number(arg("grid", "1"));
  const jobs = Number(arg("jobs", "4"));
  const limit = arg("limit") ? Number(arg("limit")) : Infinity;
  const incFile = arg("incidents");
  const ensTs = path.join(core, "ens.ts");
  if (!fs.existsSync(ensTs)) throw new Error(`no ens.ts in ${core}`);
  let lines = readLedger(ledgerFile);
  if (lines.length > limit) lines = lines.slice(0, limit);
  const plan = planSteps(lines, grid);
  process.stderr.write(`${name}: ${lines.length} lines, ${plan.length} steps (grid ${grid} min), ${jobs} jobs\n`);
  const steps: StepRes[] = await walk({ ensTs, node: process.execPath, shim: fileURLToPath(new URL("./clock-shim.mjs", import.meta.url)) }, lines, plan, { jobs, config: { wake: "deliver" }, progress: (d, t) => process.stderr.write(`  ${d}/${t}\n`) });
  const keys = trackKeys(steps);
  const sim = simulate(steps, lines);

  const firstTs = lines.find((l) => l.ts !== null)?.ts ?? 0;
  const lastTs = [...lines].reverse().find((l) => l.ts !== null)?.ts ?? 0;
  const hours = Math.max(1 / 60, (lastTs - firstTs) / 3_600_000);

  // closing actions: distinct ledger lines that closed a key, per target and day
  const closers = new Map<string, Set<number>>();
  for (const k of keys) if (k.closedByLine !== null) { const c = `${k.to}|${ymd(k.closedMs!)}`; (closers.get(c) ?? closers.set(c, new Set()).get(c)!).add(k.closedByLine); }
  const msgsBy = new Map<string, number>();
  for (const m of sim.msgs) if (m.to !== "leader") { const c = `${m.to}|${ymd(m.ms)}`; msgsBy.set(c, (msgsBy.get(c) ?? 0) + 1); }
  const cells = [...new Set([...closers.keys(), ...msgsBy.keys()])].sort().map((c) => ({ cell: c, messages: msgsBy.get(c) ?? 0, closing_actions: closers.get(c)?.size ?? 0 }));
  const totM = cells.reduce((a, c) => a + c.messages, 0), totC = cells.reduce((a, c) => a + c.closing_actions, 0);
  const violators = cells.filter((c) => c.messages > 1.2 * c.closing_actions);

  const bad = steps.filter((s) => s.code !== 0 || s.mode === "none");
  const exit3 = steps.filter((s) => s.code === 3).length;
  const clockBad = steps.filter((s) => !s.clockOk).length;
  const kinds: { [k: string]: number } = {};
  for (const k of keys) kinds[k.kind] = (kinds[k.kind] ?? 0) + 1;
  const parkedKeys = keys.filter((k) => k.parkedEver).length;
  const modes: { [m: string]: number } = {};
  for (const s of steps) modes[s.mode] = (modes[s.mode] ?? 0) + 1;
  const pickups = keys.filter((k) => k.kind === "cleared-wait" && k.closedMs !== null && k.sinceMs !== null).map((k) => (k.closedMs! - k.sinceMs!) / MIN);
  const legacyKeys = keys.filter((k) => /legacy|untyped/i.test(k.reason ?? "")).length;

  let incidents: any[] = [];
  if (incFile) {
    const spec = JSON.parse(fs.readFileSync(incFile, "utf8"));
    incidents = spec.incidents.map((i: Inc) => evalIncident(i, keys, lines, sim, grid * MIN + 1000));
  }

  for (const k of keys) process.stdout.write(JSON.stringify({ t: "key", ledger: name, key: k.key, kind: k.kind, to: k.to, subject: k.subject, since: k.since, opened: isoIst(k.openedMs), parked: k.parkedEver, closed: k.closedMs ? isoIst(k.closedMs) : null, closed_by_line: k.closedByLine }) + "\n");
  const ms = steps.map((s) => s.ms);
  const result = {
    t: "result", ledger: name, lines: lines.length, steps: steps.length, grid_min: grid, first: isoIst(firstTs), last: isoIst(lastTs), hours: Math.round(hours * 10) / 10,
    modes, crashes: bad.length, crash_samples: bad.slice(0, 3).map((s) => ({ n: s.n, code: s.code, err: s.err })), exit3, clock_unhonored_steps: clockBad,
    keys_total: keys.length, keys_by_kind: kinds, keys_parked: parkedKeys, keys_open_at_end: keys.filter((k) => k.closedMs === null).length, legacy_untyped_keys: legacyKeys,
    reasons_per_hour: Math.round((keys.length / hours) * 100) / 100,
    sim: { messages: sim.msgs.length, messages_per_hour: Math.round((sim.msgs.length / hours) * 100) / 100, by_kind: sim.msgs.reduce((a: any, m) => ((a[m.kind] = (a[m.kind] ?? 0) + 1), a), {}),
      hold_lines: sim.msgs.filter((m) => m.kind === "hold").length },
    volume: { backend_messages: totM, closing_actions: totC, ratio: totC ? Math.round((totM / totC) * 100) / 100 : null, limit: 1.2, backend_days: cells.length, cells_over_limit: violators.length, worst_cells: violators.sort((a, b) => b.messages - b.closing_actions * 1.2 - (a.messages - a.closing_actions * 1.2)).slice(0, 6) },
    pickup_minutes_cleared_wait: { n: pickups.length, p50: pct(pickups, 50), p90: pct(pickups, 90), max: pickups.length ? Math.max(...pickups) : null, over_30: pickups.filter((x) => x > 30).length },
    wakes_ms_on_this_host: { mean: Math.round(ms.reduce((a, b) => a + b, 0) / Math.max(1, ms.length)), p95: pct(ms, 95), max: Math.max(0, ...ms) },
    incidents,
  };
  process.stdout.write(JSON.stringify(result) + "\n");
}
main().catch((e) => { process.stderr.write(String(e?.stack ?? e) + "\n"); process.exit(1); });
