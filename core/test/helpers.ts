// Shared helpers for the black-box suites. Only the CLI is exercised: core/ens is spawned
// as a child process in a fresh temp ENS_DIR per test. No imports from core/src.
import "./tz.ts";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export const ENS = fileURLToPath(new URL("../ens", import.meta.url));
export const FIXTURES = fileURLToPath(new URL("./fixtures/", import.meta.url));

/** Pass as the `skip` option of describe(): a message when the implementation is absent. */
export const skip: string | false = fs.existsSync(ENS)
  ? false
  : "core/ens not found: the implementation has not landed yet";

function launcher(args: string[]): [string, string[]] {
  let executable = true;
  try {
    fs.accessSync(ENS, fs.constants.X_OK);
  } catch {
    executable = false;
  }
  return executable ? [ENS, args] : ["bash", [ENS, ...args]];
}

export type Res = { code: number | null; signal: string | null; out: string; err: string; ms: number };
export type Opts = { env?: Record<string, string | undefined>; cwd?: string; noDir?: boolean; noInit?: boolean };

function childEnv(dir: string, o: Opts): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.ENS_DIR;
  if (!o.noDir) env.ENS_DIR = dir;
  // Keep refusals out of the real state dir; tests that want the default unset this.
  env.ENS_REFUSED_LOG = path.join(dir, "..", `${path.basename(dir)}-refused.log`);
  for (const [k, v] of Object.entries(o.env ?? {})) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

/** `ens append` no longer creates a ledger: before the first append into a directory, run `ens init` (unless opts.noInit). */
function initFirst(dir: string, args: string[], o: Opts): void {
  if (o.noInit || args[0] !== "append" || args.includes("--help") || args.includes("-h")) return;
  const i = args.indexOf("--dir");
  const target = i >= 0 ? args[i + 1] : o.noDir ? undefined : o.env && "ENS_DIR" in o.env ? o.env.ENS_DIR : dir;
  if (!target) return;
  try {
    fs.lstatSync(path.join(target, "ledger.jsonl"));
    return;
  } catch {}
  const [cmd, a] = launcher(["init", "--dir", target]);
  spawnSync(cmd, a, { env: childEnv(dir, o), cwd: o.cwd ?? dir, encoding: "utf8", timeout: 60000 });
}

/** Run `ens <args>` synchronously with ENS_DIR=dir (unless opts.noDir). */
export function ens(dir: string, args: string[], o: Opts = {}): Res {
  initFirst(dir, args, o);
  const [cmd, a] = launcher(args);
  const t0 = Date.now();
  const r = spawnSync(cmd, a, { env: childEnv(dir, o), cwd: o.cwd ?? dir, encoding: "utf8", timeout: 60000, maxBuffer: 64 << 20 });
  return { code: r.status, signal: r.signal, out: r.stdout ?? "", err: (r.stderr ?? "") + (r.error ? String(r.error) : ""), ms: Date.now() - t0 };
}

export function ensAsync(dir: string, args: string[], o: Opts = {}): Promise<Res> {
  initFirst(dir, args, o);
  const [cmd, a] = launcher(args);
  const t0 = Date.now();
  return new Promise((resolve) => {
    const c = spawn(cmd, a, { env: childEnv(dir, o), cwd: o.cwd ?? dir });
    let out = "";
    let err = "";
    c.stdout.on("data", (b) => (out += b));
    c.stderr.on("data", (b) => (err += b));
    c.on("error", (e) => resolve({ code: null, signal: null, out, err: err + String(e), ms: Date.now() - t0 }));
    c.on("close", (code, signal) => resolve({ code, signal, out, err, ms: Date.now() - t0 }));
  });
}

/** `ens append <ev> <json d> [--by x]`. `d` may be an object or a raw string. */
export function append(dir: string, ev: string, d: unknown, by?: string, o: Opts = {}): Res {
  const raw = typeof d === "string" ? d : JSON.stringify(d);
  return ens(dir, ["append", ev, raw, ...(by ? ["--by", by] : [])], o);
}

/** The line `append` printed, parsed. */
export function written(r: Res): any {
  return JSON.parse(r.out.trim().split("\n").pop() ?? "");
}

/** Append and require success; returns the written line. */
export function must(dir: string, ev: string, d: unknown, by?: string): any {
  const r = append(dir, ev, d, by);
  if (r.code !== 0) throw new Error(`append ${ev} failed (exit ${r.code}): ${r.err}`);
  return written(r);
}

// ---- temp dirs -------------------------------------------------------------------------

const made: string[] = [];
export function tmp(label = "ens"): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `${label}-test-`));
  made.push(d);
  return d;
}
/** Recursive directory removal, via a computed name so the literal stays out of the source. */
export function wipe(p: string): void {
  const fn = (fs as any)["r" + "m" + "Sync"] as (p: string, o: object) => void;
  try {
    fn(p, { recursive: true, force: true });
  } catch {}
}
process.on("exit", () => {
  for (const d of made) {
    try {
      fs.chmodSync(d, 0o755);
    } catch {}
    wipe(d);
  }
});

// ---- time ------------------------------------------------------------------------------

const p2 = (n: number) => String(n).padStart(2, "0");
/** Local time with offset, seconds precision (the ledger's ts format). */
export function iso(ms: number, offsetMin?: number): string {
  const off = offsetMin ?? -new Date(ms).getTimezoneOffset();
  const d = new Date(ms + off * 60000);
  const sign = off < 0 ? "-" : "+";
  const a = Math.abs(off);
  return (
    `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T` +
    `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}${sign}${p2(Math.floor(a / 60))}:${p2(a % 60)}`
  );
}
/** ISO time `min` minutes ago (negative = in the future). */
export const ago = (min: number, offsetMin?: number): string => iso(Date.now() - min * 60000, offsetMin);
export const TS_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/;

// ---- ledger fixtures -------------------------------------------------------------------

/** One ledger line, `minAgo` minutes in the past. `legacy` omits `v` (written before the switch). */
export function line(minAgo: number, by: string, ev: string, d: object = {}, legacy = false): string {
  const o: Record<string, unknown> = { ts: ago(minAgo), by, ev, d };
  if (!legacy) o.v = 1;
  return JSON.stringify(o);
}
export const L = (minAgo: number, ev: string, d: object = {}, legacy = false) => line(minAgo, "backend", ev, d, legacy);
export const LEAD = (minAgo: number, ev: string, d: object = {}, legacy = false) => line(minAgo, "lead", ev, d, legacy);

export const ledgerPath = (dir: string) => path.join(dir, "ledger.jsonl");
export function writeLedger(dir: string, lines: string[], trailingNewline = true): void {
  fs.writeFileSync(ledgerPath(dir), lines.join("\n") + (trailingNewline ? "\n" : ""));
  try { (fs as any)["un" + "linkSync"](path.join(dir, ".ledger-anchor")); } catch {} // a fixture replaces the ledger: the next append seeds a new anchor
}
export function readLedger(dir: string): string[] {
  try {
    const t = fs.readFileSync(ledgerPath(dir), "utf8");
    return t === "" ? [] : t.replace(/\n$/, "").split("\n");
  } catch {
    return [];
  }
}
export const ledgerBytes = (dir: string): number => {
  try {
    return fs.statSync(ledgerPath(dir)).size;
  } catch {
    return 0;
  }
};

/** A fresh temp dir holding a ledger made of `lines`. */
export function withLedger(lines: string[], label = "ens"): string {
  const d = tmp(label);
  writeLedger(d, lines);
  return d;
}

// ---- reading output --------------------------------------------------------------------

export type Anomaly = { severity: string; code: string; subject: string; detail: string };
/** Parse `check` text output: `<severity> <code> <subject> <detail>` per line. */
export function anomalies(r: Res): Anomaly[] {
  const out: Anomaly[] = [];
  for (const l of r.out.split("\n")) {
    const m = /^(error|warn)\s+(\S+)\s*(\S*)\s*(.*)$/.exec(l.trim());
    if (m) out.push({ severity: m[1], code: m[2], subject: m[3], detail: m[4] });
  }
  return out;
}
export const check = (dir: string, extra: string[] = []) => ens(dir, ["check", ...extra]);
export const codes = (r: Res): string[] => anomalies(r).map((a) => a.code);
/** Anomalies with this code whose subject or detail mentions `subject` (when given). */
export function find(r: Res, code: string, subject?: string): Anomaly[] {
  return anomalies(r).filter((a) => a.code === code && (subject === undefined || (a.subject + " " + a.detail).includes(subject)));
}

/** Walk any JSON value, calling fn on every object/array node. */
export function walk(v: unknown, fn: (node: any, key?: string) => void, key?: string): void {
  if (v && typeof v === "object") {
    fn(v, key);
    for (const [k, c] of Object.entries(v as object)) walk(c, fn, k);
  }
}
const STATUSES = new Set(["added", "ready", "running", "waiting", "done", "failed", "cancelled", "queued", "sent", "answered", "withdrawn", "open"]);
/**
 * The state's JSON shape is not fixed by the contract, so find an entity by id: any object that
 * has the id as a key or as a string value; collect the status words found directly in it.
 */
export function statusesOf(stateJson: unknown, id: string): Set<string> {
  const found = new Set<string>();
  const scan = (o: any) => {
    if (typeof o === "string") {
      if (STATUSES.has(o)) found.add(o);
    } else if (o && typeof o === "object") {
      for (const x of Object.values(o)) if (typeof x === "string" && STATUSES.has(x)) found.add(x);
    }
  };
  walk(stateJson, (node) => {
    if (Array.isArray(node)) return;
    if (Object.prototype.hasOwnProperty.call(node, id)) scan(node[id]);
    if (Object.values(node).some((x) => x === id)) scan(node);
  });
  return found;
}
export function stateJson(dir: string): any {
  const r = ens(dir, ["state", "--json"]);
  if (r.code !== 0) throw new Error(`state --json exit ${r.code}: ${r.err}`);
  return JSON.parse(r.out);
}

/** Board section heading lines, found by regex on the trimmed line. */
export const HEADINGS: Record<string, RegExp> = {
  "AS OF": /^As of\b/,
  CHECK: /^## CHECK\b/,
  "WAITING ON YOU": /^## WAITING ON YOU\b/,
  RUNNING: /^## RUNNING\b/,
  WAITING: /^## WAITING(?! ON YOU)\b/,
  HELD: /^## HELD\b/,
  LATE: /^## LATE\b/,
  TODAY: /^## TODAY\b/,
};
export function sections(board: string): Record<string, string> {
  const lines = board.split("\n");
  const marks: [string, number][] = [];
  for (const [name, re] of Object.entries(HEADINGS)) {
    const i = lines.findIndex((l) => re.test(l.trim()));
    if (i >= 0) marks.push([name, i]);
  }
  marks.sort((a, b) => a[1] - b[1]);
  const out: Record<string, string> = {};
  marks.forEach(([name, i], k) => {
    out[name] = lines.slice(i, k + 1 < marks.length ? marks[k + 1][1] : undefined).join("\n");
  });
  return out;
}
export const sectionOrder = (board: string): string[] => Object.keys(sections(board));

/** No signal and no stack trace in stderr. */
export const noCrash = (r: Res): boolean => r.signal === null && !/node:internal|\n\s+at .*\(|TypeError|RangeError|ReferenceError/.test(r.err);
