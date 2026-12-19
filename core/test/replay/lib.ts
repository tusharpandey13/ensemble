// Replay harness core: read a ledger, walk it forward, run `ens wakes --json` on each prefix, record what opened and closed.
// Read-only on its inputs. No clock reads: every run gets an injected ENS_NOW, and the report carries no wall-clock time.
// Spec: .private/ens-core/WAKE-GATE-SPEC.md r2, section 5 "Replay gate".
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const IST_MS = 19_800_000;
export const ymd = (ms: number): string => new Date(ms + IST_MS).toISOString().slice(0, 10);
export const isoIst = (ms: number): string => new Date(ms + IST_MS).toISOString().replace("Z", "").replace(/\.\d+$/, "") + "+05:30";

export type Line = { n: number; raw: string; ts: number | null; ev: string; by: string; d: any; bad: boolean };

/** Read a ledger file into lines. Never writes. */
export function readLedger(file: string): Line[] {
  const text = fs.readFileSync(file, "utf8");
  const out: Line[] = [];
  let n = 0;
  for (const raw of text.split("\n")) {
    if (raw === "") continue;
    n++;
    let o: any = null;
    try { o = JSON.parse(raw); } catch { /* bad line */ }
    const ts = o && typeof o.ts === "string" ? Date.parse(o.ts) : NaN;
    out.push({ n, raw, ts: Number.isFinite(ts) ? ts : null, ev: o?.ev ?? "", by: o?.by ?? "", d: o?.d ?? {}, bad: o === null });
  }
  return out;
}

export type Wake = { key: string; kind: string; to: string; subject: string; since: string | null; severity?: string; parked: string | null; reason?: string };
export type WakesOut = { mode: string; wakes: Wake[]; now?: string; next_deadline?: string | null; verify?: string; lines?: number };
export type RunRes = { code: number; out: WakesOut | null; ms: number; err: string };

export type EnsRunner = { ensTs: string; node: string; shim?: string };
const pre = (r: EnsRunner): string[] => (r.shim ? ["--import", r.shim] : []);

/** Run `ens wakes --json` once in `dir` with the injected clock. `agents` goes through --agents-file when given. */
export function runWakes(r: EnsRunner, dir: string, nowMs: number, agents: { [id: string]: string } | null, extra: string[] = []): Promise<RunRes> {
  return new Promise((resolve) => {
    const args = [r.ensTs, "wakes", "--json", "--now", String(Math.floor(nowMs / 1000)), "--dir", dir, ...extra];
    if (agents && Object.keys(agents).length > 0) {
      const f = path.join(dir, "..", path.basename(dir) + ".agents.json");
      fs.writeFileSync(f, JSON.stringify(agents));
      args.push("--agents-file", f);
    }
    const env: NodeJS.ProcessEnv = { ...process.env, TZ: "Asia/Kolkata", ENS_DIR: dir, ENS_NOW: String(Math.floor(nowMs / 1000)) };
    const t0 = process.hrtime.bigint();
    const ch = spawn(r.node, args, { env, stdio: ["ignore", "pipe", "pipe"] });
    let so = "", se = "";
    ch.stdout.on("data", (b) => (so += b));
    ch.stderr.on("data", (b) => (se += b));
    ch.on("close", (code) => {
      const ms = Number((process.hrtime.bigint() - t0) / 1_000_000n);
      let out: WakesOut | null = null;
      try { out = JSON.parse(so); } catch { /* not JSON */ }
      resolve({ code: code ?? -1, out, ms, err: se.slice(0, 400) });
    });
  });
}

/** Run a plain ens command (verify, append) in dir, sync-style via a promise. */
export function runEns(r: EnsRunner, dir: string, args: string[], nowMs?: number): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const env: NodeJS.ProcessEnv = { ...process.env, TZ: "Asia/Kolkata", ENS_DIR: dir };
    if (nowMs !== undefined) env.ENS_NOW = String(Math.floor(nowMs / 1000));
    const ch = spawn(r.node, [...pre(r), r.ensTs, ...args, "--dir", dir], { env, stdio: ["ignore", "pipe", "pipe"] });
    let so = "", se = "";
    ch.stdout.on("data", (b) => (so += b));
    ch.stderr.on("data", (b) => (se += b));
    ch.on("close", (code) => resolve({ code: code ?? -1, out: so, err: se }));
  });
}

export function mkTemp(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ---------------------------------------------------------------------------------------------------------------- agent statuses

const END_EVS = new Set(["RunEnded", "RunLost", "RunError", "RunStopped"]);
type RunInfo = { agent: string; startIdx: number; endIdx: number | null; endTs: number | null };

/** The runs of a ledger: start line, end line. Used to synthesize worker statuses: the agent shows idle 30 s before its run's end line. */
export function runTable(lines: Line[]): RunInfo[] {
  const open = new Map<string, RunInfo>();
  const all: RunInfo[] = [];
  lines.forEach((l, i) => {
    if (l.ev === "TaskStarted" && typeof l.d.task === "string" && typeof l.d.run === "string" && typeof l.d.agent === "string") {
      const r: RunInfo = { agent: l.d.agent, startIdx: i, endIdx: null, endTs: null };
      open.set(`${l.d.task}/${l.d.run}`, r);
      all.push(r);
    } else if (END_EVS.has(l.ev) && typeof l.d.task === "string" && typeof l.d.run === "string") {
      const r = open.get(`${l.d.task}/${l.d.run}`);
      if (r && r.endIdx === null) { r.endIdx = i; r.endTs = l.ts; open.delete(`${l.d.task}/${l.d.run}`); }
    }
  });
  return all;
}

/** Statuses at a step that exposes the first `n` lines at time nowMs. Only agents of runs open in the prefix. */
export function agentsAt(runs: RunInfo[], n: number, nowMs: number): { [id: string]: string } {
  const res: { [id: string]: string } = {};
  for (const r of runs) {
    if (r.startIdx >= n) continue;
    if (r.endIdx !== null && r.endIdx < n) continue; // closed inside the prefix
    const idle = r.endTs !== null && nowMs >= r.endTs - 30_000;
    if (res[r.agent] !== "running") res[r.agent] = idle ? "idle" : "running";
  }
  return res;
}

// ---------------------------------------------------------------------------------------------------------------- the walk

export type StepPlan = { n: number; nowMs: number; tick: boolean };

/** One step per ledger line (now = that line's ts, never going backwards), plus one clock step per `gridMin` minutes between lines. */
export function planSteps(lines: Line[], gridMin: number): StepPlan[] {
  const plan: StepPlan[] = [];
  let prev = lines.find((l) => l.ts !== null)?.ts ?? 0;
  const now: number[] = [];
  for (const l of lines) { prev = l.ts !== null && l.ts > prev ? l.ts : prev; now.push(prev); }
  for (let i = 0; i < lines.length; i++) {
    plan.push({ n: i + 1, nowMs: now[i], tick: false });
    const next = i + 1 < lines.length ? now[i + 1] : now[i];
    if (gridMin > 0) for (let t = now[i] + gridMin * 60_000; t < next; t += gridMin * 60_000) plan.push({ n: i + 1, nowMs: t, tick: true });
  }
  return plan;
}

export type StepRes = StepPlan & { mode: string; wakes: Wake[]; code: number; ms: number; err: string; clockOk: boolean };

/** Walk the plan with `jobs` parallel workers, each with its own temp ENS_DIR. Results come back in plan order. */
export async function walk(r: EnsRunner, lines: Line[], plan: StepPlan[], opts: { jobs: number; config: any; progress?: (done: number, total: number) => void; extra?: string[] }): Promise<StepRes[]> {
  const offs: number[] = [0];
  let acc = 0;
  for (const l of lines) { acc += Buffer.byteLength(l.raw) + 1; offs.push(acc); }
  const full = Buffer.from(lines.map((l) => l.raw).join("\n") + "\n");
  const runs = runTable(lines);
  const results: StepRes[] = new Array(plan.length);
  let next = 0, done = 0;
  const worker = async () => {
    const dir = mkTemp("ens-replay-");
    fs.writeFileSync(path.join(dir, "ens.config.json"), JSON.stringify(opts.config));
    let lastN = -1;
    for (;;) {
      const i = next++;
      if (i >= plan.length) break;
      const p = plan[i];
      if (p.n !== lastN) { fs.writeFileSync(path.join(dir, "ledger.jsonl"), full.subarray(0, offs[p.n])); lastN = p.n; }
      const res = await runWakes(r, dir, p.nowMs, agentsAt(runs, p.n, p.nowMs), opts.extra ?? []);
      const nowOut = res.out?.now ? Date.parse(res.out.now) : NaN;
      const clockOk = res.out?.mode === "hold" || (Number.isFinite(nowOut) && Math.abs(nowOut - Math.floor(p.nowMs / 1000) * 1000) < 1000);
      results[i] = { ...p, mode: res.out?.mode ?? "none", wakes: res.out?.wakes ?? [], code: res.code, ms: res.ms, err: res.err, clockOk };
      if (++done % 250 === 0) opts.progress?.(done, plan.length);
    }
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(dir + ".agents.json", { force: true });
  };
  await Promise.all(Array.from({ length: Math.max(1, opts.jobs) }, worker));
  return results;
}

// ---------------------------------------------------------------------------------------------------------------- reason tracking

export type KeyRec = {
  key: string; kind: string; to: string; subject: string; since: string | null; sinceMs: number | null; parked: string | null; parkedEver: string | null;
  openedMs: number; openedN: number; openedTick: boolean; closedMs: number | null; closedN: number | null; closedByLine: number | null; closedByClock: boolean;
  reason?: string; severity?: string; parkedN: number | null;
};

/** Track opens and closes across the walk. A key that disappears closes at the step where it is absent; the closer is that step's newest ledger line. */
export function trackKeys(steps: StepRes[]): KeyRec[] {
  const open = new Map<string, KeyRec>();
  const all: KeyRec[] = [];
  let prevN = 0;
  for (const s of steps) {
    if (s.mode === "hold") { prevN = s.n; continue; } // a held ledger opens and closes nothing
    const here = new Map(s.wakes.map((w) => [w.key, w]));
    for (const [k, rec] of open) {
      if (!here.has(k)) { rec.closedMs = s.nowMs; rec.closedN = s.n; rec.closedByClock = s.tick || s.n === prevN; rec.closedByLine = rec.closedByClock ? null : s.n; open.delete(k); }
    }
    for (const w of s.wakes) {
      let rec = open.get(w.key);
      if (!rec) {
        const sm = w.since ? Date.parse(w.since) : NaN;
        rec = { key: w.key, kind: w.kind, to: w.to, subject: w.subject, since: w.since, sinceMs: Number.isFinite(sm) ? sm : null, parked: w.parked, parkedEver: w.parked, openedMs: s.nowMs, openedN: s.n, openedTick: s.tick, closedMs: null, closedN: null, closedByLine: null, closedByClock: false, reason: w.reason, severity: w.severity, parkedN: w.parked ? s.n : null };
        open.set(w.key, rec);
        all.push(rec);
      } else {
        rec.parked = w.parked;
        if (w.parked) { rec.parkedEver = w.parked; if (rec.parkedN === null) rec.parkedN = s.n; }
      }
    }
    prevN = s.n;
  }
  return all;
}
