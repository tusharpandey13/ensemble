// The only module that touches the clock or the disk. Everything stays inside ENS_DIR.
import * as fs from "node:fs";
import { createHash } from "node:crypto";
import * as path from "node:path";
import { parsePins } from "./pins.ts";
import { CHECK_NAMES, NON_SKIPPABLE, RETIRED_CHECKS } from "./check-names.ts";

const warnedRetired = new Set<string>();
import { buildLine, parseTs } from "./events.ts";
import * as guard from "./guard.ts";
import { anchorWarning, ensureAnchorIgnored } from "./gitignore.ts";
import type { Io } from "./tree.ts";

export class LedgerError extends Error {
  /** Set only when there is no usable ENS_DIR: the reason the refusal log records. */
  why?: "unset" | "no-ledger";
  constructor(message: string, why?: "unset" | "no-ledger") {
    super(message);
    this.why = why;
  }
}
/** Thrown by an append builder (under the lock) to refuse the line: the CLI reports it as a rejection (exit 2). */
export class AppendRefused extends Error {}

const LOCK_WAIT_MS = 5000;
const LOCK_RETRY_MS = 20;
const LOCK_STALE_MS = 10_000;

/** A clock override (`--now`, `ENS_NOW`): epoch seconds, or an ISO time with offset. Returns epoch ms, or null when it is neither. */
export function parseNow(v: string): number | null {
  if (/^\d{1,13}(\.\d+)?$/.test(v)) return Number(v) * 1000;
  return parseTs(v);
}

/** Local time with offset, seconds precision: 2026-12-18T10:59:37+05:30. */
export function nowIso(date: Date = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const a = Math.abs(off);
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}T${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}${sign}${p(Math.floor(a / 60))}:${p(a % 60)}`;
}

function realDir(dir: string): string {
  try {
    const r = fs.realpathSync(dir);
    if (!fs.statSync(r).isDirectory()) throw new Error("not a directory");
    return r;
  } catch (e) {
    throw new LedgerError(`ENS_DIR ${JSON.stringify(dir)} is not a usable directory`, "no-ledger");
  }
}

function inside(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Resolve the ledger path; refuse a ledger that is a symlink (dangling or not). */
function ledgerPath(dir: string): string {
  const root = realDir(dir);
  const p = path.join(root, "ledger.jsonl");
  let st: fs.Stats | null = null;
  try { st = fs.lstatSync(p); } catch { /* missing file: fine */ }
  if (st && st.isSymbolicLink()) throw new LedgerError("ledger.jsonl is a symlink; refused (it must be a regular file inside ENS_DIR)");
  return p;
}

/** Throws LedgerError (exit 3) when the ledger file does not exist; only `append` creates it. */
export function requireLedger(dir: string): void {
  if (!fs.existsSync(ledgerPath(dir))) throw new LedgerError(`no ledger at ${path.join(realDir(dir), "ledger.jsonl")}; run 'ens init' in that ENS_DIR if this is a new program`, "no-ledger");
}

/** Lines of the ledger (no trailing empty element). A missing ledger is empty. */
export function readLines(dir: string): string[] {
  const p = ledgerPath(dir);
  let text: string;
  try {
    text = fs.readFileSync(p, "utf8");
  } catch (e: any) {
    if (e?.code === "ENOENT") return [];
    throw new LedgerError(`cannot read ledger: ${e?.code ?? e}`);
  }
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export type PrioMode = "off" | "warn" | "enforce";
export type Config = { wake?: "off" | "shadow" | "deliver"; pins?: string; roots: string[]; transcripts: string[]; tau_hours?: number; cmd_expiry_h?: number; prioritizer?: PrioMode; model_policy?: PrioMode; owner_cards?: PrioMode; class_recording?: PrioMode; retires_recording?: PrioMode; budget_recording?: PrioMode; review_recording?: PrioMode; floors?: string; lineage_log?: string; results_dir?: string; seed_rules_ref?: string; checks_off?: string[] };
/** The prioritizer setting of a ledger: "warn" when the config or the key is missing. */
export const prioMode = (cfg: Config | null | undefined): PrioMode => cfg?.prioritizer ?? "warn";
/** The model_policy setting: "warn" when the config or the key is missing. */
export const modelMode = (cfg: Config | null | undefined): PrioMode => cfg?.model_policy ?? "warn";
/** The owner_cards setting: "warn" when the config or the key is missing. */
/** The class_recording setting: "warn" when the config or the key is missing. */
export const classRecordingMode = (cfg: Config | null | undefined): PrioMode => cfg?.class_recording ?? "warn";
/** The retires_recording setting: "warn" when the config or the key is missing. */
export const retiresRecordingMode = (cfg: Config | null | undefined): PrioMode => cfg?.retires_recording ?? "warn";
/** The budget_recording setting: "warn" when the config or the key is missing. */
export const budgetRecordingMode = (cfg: Config | null | undefined): PrioMode => cfg?.budget_recording ?? "warn";
/** The review_recording setting: "warn" when the config or the key is missing. */
export const reviewRecordingMode = (cfg: Config | null | undefined): PrioMode => cfg?.review_recording ?? "warn";
export const cardsMode = (cfg: Config | null | undefined): PrioMode => cfg?.owner_cards ?? "warn";

/** ENS_DIR/ens.config.json: {"pins": "<abs path>", "roots": ["<abs dir>", ...]}. Missing: null. Anything else wrong: LedgerError. */
export function readConfig(dir: string): Config | null {
  const p = path.join(realDir(dir), "ens.config.json");
  let st: fs.Stats;
  try { st = fs.lstatSync(p); } catch { return null; }
  if (st.isSymbolicLink() || !st.isFile()) throw new LedgerError("ens.config.json must be a regular file inside ENS_DIR");
  if (st.size > 64 * 1024) throw new LedgerError("ens.config.json is larger than 64 KiB");
  let o: unknown;
  try { o = JSON.parse(fs.readFileSync(p, "utf8")); } catch { throw new LedgerError("ens.config.json is not valid JSON"); }
  if (typeof o !== "object" || o === null || Array.isArray(o)) throw new LedgerError('ens.config.json must be an object like {"pins":"/abs/PINS.md","roots":["/abs/dir"]}');
  for (const k of Object.keys(o)) if (k !== "wake" && k !== "pins" && k !== "roots" && k !== "tau_hours" && k !== "cmd_expiry_h" && k !== "prioritizer" && k !== "model_policy" && k !== "owner_cards" && k !== "class_recording" && k !== "retires_recording" && k !== "budget_recording" && k !== "review_recording" && k !== "transcripts" && k !== "floors" && k !== "lineage_log" && k !== "results_dir" && k !== "seed_rules_ref" && k !== "checks_off") throw new LedgerError(`ens.config.json: unknown key ${JSON.stringify(k.slice(0, 40))}; allowed: wake, pins, roots, transcripts, tau_hours, cmd_expiry_h, prioritizer, model_policy, owner_cards, class_recording, retires_recording, budget_recording, review_recording, floors, lineage_log, results_dir, seed_rules_ref, checks_off`);
  const cfg: Config = { roots: [], transcripts: [] };
  if (Object.hasOwn(o, "pins")) {
    const v = (o as any).pins;
    if (typeof v !== "string" || !path.isAbsolute(v)) throw new LedgerError("ens.config.json: pins must be an absolute path");
    cfg.pins = v;
  }
  if (Object.hasOwn(o, "floors")) {
    const v = (o as any).floors;
    if (typeof v !== "string" || !path.isAbsolute(v)) throw new LedgerError("ens.config.json: floors must be an absolute path");
    cfg.floors = v;
  }
  for (const k of ["lineage_log", "results_dir"] as const) {
    if (!Object.hasOwn(o, k)) continue;
    const v = (o as any)[k];
    if (typeof v !== "string" || !path.isAbsolute(v) || v.includes("\0")) throw new LedgerError(`ens.config.json: ${k} must be an absolute path`);
    cfg[k] = v;
  }
  if (Object.hasOwn(o, "checks_off")) {
    const v = (o as any).checks_off;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new LedgerError("ens.config.json: checks_off must be an array of check names");
    for (const x of v as string[]) if (NON_SKIPPABLE.includes(x)) throw new LedgerError(`ens.config.json: checks_off cannot name ${x}: it guards the ledger's integrity and is never skipped; non-skippable: ${NON_SKIPPABLE.join(", ")}`);
    for (const x of v as string[]) if (!CHECK_NAMES.includes(x) && !RETIRED_CHECKS.includes(x)) throw new LedgerError(`ens.config.json: checks_off names an unknown check ${JSON.stringify(x.slice(0, 40))}; known: ${CHECK_NAMES.join(", ")}`);
    for (const x of v as string[]) if (RETIRED_CHECKS.includes(x) && !warnedRetired.has(x)) { warnedRetired.add(x); process.stderr.write(`ens: warning: ens.config.json: checks_off names ${x}, a retired check; it does nothing, remove it\n`); }
    cfg.checks_off = v as string[];
  }
  if (Object.hasOwn(o, "seed_rules_ref")) {
    const v = (o as any).seed_rules_ref;
    if (typeof v !== "string" || v.length > 300 || /[\r\n\0]/.test(v)) throw new LedgerError("ens.config.json: seed_rules_ref must be one line of at most 300 characters");
    cfg.seed_rules_ref = v;
  }
  if (Object.hasOwn(o, "tau_hours")) {
    const v = (o as any).tau_hours;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 1000) throw new LedgerError("ens.config.json: tau_hours must be a number above 0 and at most 1000");
    cfg.tau_hours = v;
  }
  if (Object.hasOwn(o, "cmd_expiry_h")) {
    const v = (o as any).cmd_expiry_h;
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 100000) throw new LedgerError("ens.config.json: cmd_expiry_h must be a number of hours above 0 and at most 100000");
    cfg.cmd_expiry_h = v;
  }
  if (Object.hasOwn(o, "wake")) {
    const v = (o as any).wake;
    if (v !== "off" && v !== "shadow" && v !== "deliver") throw new LedgerError('ens.config.json: wake must be "off", "shadow" or "deliver"');
    cfg.wake = v;
  }
  if (Object.hasOwn(o, "prioritizer")) {
    const v = (o as any).prioritizer;
    if (v !== "off" && v !== "warn" && v !== "enforce") throw new LedgerError('ens.config.json: prioritizer must be "off", "warn" or "enforce"');
    cfg.prioritizer = v;
  }
  if (Object.hasOwn(o, "model_policy")) {
    const v = (o as any).model_policy;
    if (v !== "off" && v !== "warn" && v !== "enforce") throw new LedgerError('ens.config.json: model_policy must be "off", "warn" or "enforce"');
    cfg.model_policy = v;
  }
  if (Object.hasOwn(o, "class_recording")) {
    const v = (o as any).class_recording;
    if (v !== "off" && v !== "warn" && v !== "enforce") throw new LedgerError('ens.config.json: class_recording must be "off", "warn" or "enforce"');
    cfg.class_recording = v;
  }
  if (Object.hasOwn(o, "retires_recording")) {
    const v = (o as any).retires_recording;
    if (v !== "off" && v !== "warn" && v !== "enforce") throw new LedgerError('ens.config.json: retires_recording must be "off", "warn" or "enforce"');
    cfg.retires_recording = v;
  }
  if (Object.hasOwn(o, "budget_recording")) {
    const v = (o as any).budget_recording;
    if (v !== "off" && v !== "warn" && v !== "enforce") throw new LedgerError('ens.config.json: budget_recording must be "off", "warn" or "enforce"');
    cfg.budget_recording = v;
  }
  if (Object.hasOwn(o, "review_recording")) {
    const v = (o as any).review_recording;
    if (v !== "off" && v !== "warn" && v !== "enforce") throw new LedgerError('ens.config.json: review_recording must be "off", "warn" or "enforce"');
    cfg.review_recording = v;
  }
  if (Object.hasOwn(o, "owner_cards")) {
    const v = (o as any).owner_cards;
    if (v !== "off" && v !== "warn" && v !== "enforce") throw new LedgerError('ens.config.json: owner_cards must be "off", "warn" or "enforce"');
    cfg.owner_cards = v;
  }
  if (Object.hasOwn(o, "roots")) {
    const v = (o as any).roots;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && path.isAbsolute(x))) throw new LedgerError("ens.config.json: roots must be an array of absolute directory paths");
    cfg.roots = v.map((x: string) => { try { return fs.realpathSync(x); } catch { return x; } }); // a symlinked root works: its real path is the root
  }
  if (Object.hasOwn(o, "transcripts")) {
    const v = (o as any).transcripts;
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string" && path.isAbsolute(x))) throw new LedgerError("ens.config.json: transcripts must be an array of absolute directory paths");
    cfg.transcripts = v;
  }
  return cfg;
}

/** Real paths of ENS_DIR and every configured root that exists. */
function allowedRoots(dir: string, cfg: Config | null): string[] {
  const out = [realDir(dir)];
  for (const r of cfg?.roots ?? []) {
    try { out.push(fs.realpathSync(r)); } catch { /* a missing root allows nothing */ }
  }
  return out;
}
const insideAny = (roots: string[], p: string) => roots.some((r) => inside(r, p));

/** mtime in ms of a file inside ENS_DIR or a configured root, or null when absent or outside. A relative path is relative to ENS_DIR. */
export function statFile(dir: string, rel: string, cfg: Config | null = null): number | null {
  try {
    const roots = allowedRoots(dir, cfg);
    const r = fs.realpathSync(path.resolve(roots[0], rel));
    if (!insideAny(roots, r)) return null;
    return fs.statSync(r).mtimeMs;
  } catch {
    return null;
  }
}

/** The pins file named by the config: step -> sha256 of each table row, or null (no config, no pins path, unreadable). */
export function readPinsFile(cfg: Config | null): { [step: string]: string[] } | null {
  if (!cfg?.pins) return null;
  try {
    const fd = fs.openSync(cfg.pins, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); // never block on a FIFO; fstat then refuses it
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile() || st.size > 4 * 1024 * 1024) return null;
      return parsePins(fs.readFileSync(fd, "utf8"));
    } finally { fs.closeSync(fd); }
  } catch {
    return null;
  }
}

export const PAYLOAD_MAX = 64 * 1024;

/**
 * The `d` text of `ens append` from a file (`--file`) or stdin (`-`). Input only, so the path may be anywhere readable.
 * A plain file only (fstat after a non-blocking open: a FIFO or device is refused, never a hang); at most 64 KiB.
 * Throws AppendRefused (exit 2) for anything wrong with the input.
 */
export function readPayload(file: string | null): string {
  const over = () => new AppendRefused(`payload: longer than ${PAYLOAD_MAX} bytes (64 KiB)`);
  const own = file !== null;
  const who = own ? "--file" : "stdin";
  let fd = 0;
  if (own) {
    try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK); } catch (e: any) {
      throw new AppendRefused(`--file: cannot read ${JSON.stringify(file)}: ${e?.code ?? "error"}`);
    }
  }
  try {
    const st = fs.fstatSync(fd);
    if (own && !st.isFile()) throw new AppendRefused(`--file: ${JSON.stringify(file)} is not a plain file`);
    if (st.isDirectory()) throw new AppendRefused("stdin: is a directory");
    if (st.isFile() && st.size > PAYLOAD_MAX) throw over();
    const buf = Buffer.alloc(PAYLOAD_MAX + 1);
    let n = 0;
    while (n < buf.length) {
      let r: number;
      try { r = fs.readSync(fd, buf, n, buf.length - n, null); } catch (e: any) {
        if (e?.code === "EAGAIN") { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); continue; }
        if (e?.code === "EOF") break;
        throw new AppendRefused(`${who}: read failed: ${e?.code ?? "error"}`);
      }
      if (r === 0) break;
      n += r;
    }
    if (n > PAYLOAD_MAX) throw over();
    let text: string;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, n)); } catch {
      throw new AppendRefused(`${who}: not valid UTF-8`);
    }
    return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  } finally { if (own) fs.closeSync(fd); }
}

/** True when a file wait path stays inside ENS_DIR or a configured root after resolving `..` and symlinks (absent file: nearest parent checked). */
export function confined(dir: string, rel: string, cfg: Config | null = null): boolean {
  try {
    const roots = allowedRoots(dir, cfg);
    const full = path.resolve(roots[0], rel);
    let probe = full;
    for (;;) {
      try { return insideAny(roots, fs.realpathSync(probe)); } catch (e: any) {
        if (e?.code !== "ENOENT") return false;
        try { if (fs.lstatSync(probe).isSymbolicLink()) return false; } catch { /* absent: go up */ }
        const up = path.dirname(probe);
        if (up === probe) return false;
        probe = up;
      }
    }
  } catch {
    return false;
  }
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e: any) { return e?.code === "EPERM"; }
}

function ownerOf(lock: string): number {
  try { return Number(fs.readFileSync(path.join(lock, "owner"), "utf8").split(/\s+/)[0]); } catch { return NaN; }
}

/** True: retry the mkdir now. False: the lock is live (or fresh); wait. Throws on a lock that is not a real directory. */
export function breakIfStale(lock: string, afterLook: () => void = () => {}): boolean {
  let st: fs.Stats;
  try { st = fs.lstatSync(lock); } catch { return true; } // vanished: retry
  if (st.isSymbolicLink() || !st.isDirectory()) throw new LedgerError(".ledger.lock is not a real directory; refused (remove it by hand)");
  if (Date.now() - st.mtimeMs < LOCK_STALE_MS) return false;
  const pid = ownerOf(lock);
  if (Number.isInteger(pid) && pid > 0 && pidAlive(pid)) return false;
  afterLook(); // test seam: a rival may act here
  const aside = `${lock}.stale.${process.pid}.${Date.now()}`;
  try {
    fs.renameSync(lock, aside); // atomic: only one breaker wins
  } catch {
    return true;
  }
  // Another breaker may have replaced the stale lock between our look and the rename: check what we took.
  let moved: fs.Stats | null = null;
  try { moved = fs.lstatSync(aside); } catch { /* gone */ }
  if (!moved || !moved.isDirectory() || moved.isSymbolicLink()) throw new LedgerError(".ledger.lock changed type while breaking it; refused");
  const now = ownerOf(aside);
  const same = (Number.isNaN(pid) ? Number.isNaN(now) : now === pid) && Date.now() - moved.mtimeMs >= LOCK_STALE_MS;
  if (!same) {
    try { fs.renameSync(aside, lock); } catch { /* a newer lock exists; leave the aside folder */ }
    return true;
  }
  try {
    for (const f of fs.readdirSync(aside)) fs.unlinkSync(path.join(aside, f));
    fs.rmdirSync(aside);
  } catch { /* leftover is harmless */ }
  process.stderr.write(`ens: broke stale ledger lock (holder pid ${Number.isInteger(pid) ? pid : "unknown"})\n`);
  return true;
}

function withLock<T>(root: string, fn: () => T): T {
  const lock = path.join(root, ".ledger.lock");
  // The 5 s budget is for a lock that does not move: it restarts whenever the holder changes, so a long
  // queue of writers on a slow disk is served in turn while a stuck holder still ends in exit 3.
  let deadline = Date.now() + LOCK_WAIT_MS;
  let seen = "";
  for (;;) {
    try {
      fs.mkdirSync(lock, { mode: 0o755 });
      break;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw new LedgerError(`cannot create lock: ${e?.code ?? e}`);
      if (breakIfStale(lock)) continue;
      let holder = "";
      try { holder = fs.readFileSync(path.join(lock, "owner"), "utf8"); } catch { /* none yet */ }
      if (holder !== seen) { seen = holder; deadline = Date.now() + LOCK_WAIT_MS; }
      if (Date.now() >= deadline) throw new LedgerError("ledger lock busy for 5 s");
      sleep(LOCK_RETRY_MS);
    }
  }
  try {
    try { fs.writeFileSync(path.join(lock, "owner"), `${process.pid} ${Date.now()}\n`, { mode: 0o644 }); } catch { /* best effort */ }
    return fn();
  } finally {
    try { fs.unlinkSync(path.join(lock, "owner")); } catch { /* ignore */ }
    try { fs.rmdirSync(lock); } catch { /* ignore */ }
  }
}

export type AppendOpts = {
  /** false (the CLI): a missing ledger is an error, never created. Default true (library use). */
  create?: boolean;
  /** Filled in: the ledger path written and the number of its last line. */
  info?: { path: string; n: number };
};

/** One O_APPEND write of text (after a "\n" when the file ends mid-line), then fsync. */
function writeText(p: string, text: string): void {
  let prefix = "";
  try {
    const st = fs.statSync(p);
    if (st.size > 0) {
      const rfd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
      try {
        const b = Buffer.alloc(1);
        fs.readSync(rfd, b, 0, 1, st.size - 1);
        if (b[0] !== 0x0a) prefix = "\n";
      } finally { fs.closeSync(rfd); }
    }
  } catch (e: any) {
    if (e?.code !== "ENOENT") throw new LedgerError(`cannot stat ledger: ${e?.code ?? e}`);
  }
  const buf = Buffer.from(prefix + text + "\n", "utf8");
  let fd: number;
  try {
    fd = fs.openSync(p, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o644);
  } catch (e: any) {
    throw new LedgerError(`cannot open ledger: ${e?.code ?? e}`);
  }
  try {
    const n = fs.writeSync(fd, buf);
    if (n !== buf.length) throw new LedgerError("short write to ledger");
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

const warn = (m: string) => process.stderr.write(`ens: warning: ${m.slice(0, 300)}\n`);

/**
 * Append one line under the lock: check the anchor, repair a torn tail, one O_APPEND write, fsync, move the anchor on.
 * A mismatch with the anchor writes the alarm, a LedgerTampered event and a fresh anchor first; the caller's line is still written.
 */
export function appendLine(dir: string, lineOrBuild: string | ((lines: string[]) => string), afterWrite?: () => void, opts: AppendOpts = {}): string {
  let line = "";
  const p = ledgerPath(dir);
  const root = path.dirname(p);
  withLock(root, () => {
    if (opts.create === false && !fs.existsSync(p)) throw new LedgerError(`no ledger at ${p}; run 'ens init' in that ENS_DIR if this is a new program`, "no-ledger");
    let anchor = guardBefore(root, p);
    // A builder runs under the lock on the ledger as it is now: it may fill in an id or throw to refuse the line.
    line = typeof lineOrBuild === "string" ? lineOrBuild : lineOrBuild(readLines(dir));
    writeText(p, line);
    let advanced = false;
    try {
      anchor = guard.advance(root, p, anchor, nowIso());
      advanced = true;
    } catch (e: any) { warn(`ledger anchor not updated: ${e?.code ?? e?.message ?? e}`); }
    if (opts.info) {
      opts.info.path = p;
      // The anchor is stale when its update failed: count the lines of the file instead.
      let n = anchor.lines;
      if (!advanced) { try { n = readLines(dir).length; } catch { n = 0; } } // 0: no line number to print
      opts.info.n = n;
    }
    if (afterWrite) {
      // Still under the lock. The line is already written: a failure here warns and never fails the append.
      try { afterWrite(); } catch (e: any) { process.stderr.write(`ens: warning: board not updated: ${String(e?.message ?? e).slice(0, 200)}\n`); }
    }
  });
  return line;
}

/** Under the lock: the anchor to extend. Verifies first when the file is not as the anchor last saw it; a mismatch is recorded and re-anchored. */
function guardBefore(root: string, p: string): guard.Anchor {
  const now = nowIso();
  const loaded = guard.load(root);
  let st: fs.Stats | null = null;
  try { st = fs.statSync(p); } catch { /* new ledger */ }
  let tamper: guard.Tamper | null = null;
  if (loaded.damaged) tamper = guard.damagedTamper(loaded);
  else if (loaded.anchor && !(st && st.size === loaded.anchor.size && st.mtimeMs === loaded.anchor.mtime_ms)) tamper = guard.compare(p, loaded.anchor);
  if (!tamper) return loaded.anchor ?? guard.build(p, now, "seeded"); // first use: trust the ledger as it is
  try { guard.alarmOnce(root, guard.brokenId(loaded), tamper, now); } catch (e: any) { warn(`ledger alarm log not written: ${e?.code ?? e}`); }
  writeText(p, buildLine(now, "backend", "LedgerTampered", { kind: tamper.kind, detail: tamper.detail, first_bad_line: tamper.first_bad_line }));
  warn(`ledger tampered: ${tamper.kind}: ${tamper.detail}; recorded as LedgerTampered, re-anchored`);
  return guard.build(p, now, "reanchored");
}

export type VerifyMode = { mode: "stat" | "full"; bytes_read: number; forced: boolean };
export type VerifyResult =
  | ({ status: "ok"; lines: number } & VerifyMode)
  | ({ status: "unanchored"; lines: number } & VerifyMode)
  | ({ status: "tampered"; kind: guard.Tamper["kind"]; detail: string; first_bad_line: number; alarmed: boolean } & VerifyMode);

export type VerifyOpts = {
  /** Always do the full pass. */
  full?: boolean;
  /** Force the full pass on the minutes where floor(epoch_seconds / 60) % fullEvery == 0. Default 10. */
  fullEvery?: number;
  /** The clock in epoch seconds. Tests only; the CLI reads ENS_NOW. */
  nowSec?: number;
  /** Write nothing: a mismatch is reported but not logged to LEDGER-ALARM.log (`ens wakes` is read-only). */
  readOnly?: boolean;
};

export const DEFAULT_FULL_EVERY = 10;

/**
 * Read-only check of the ledger against its anchor. When the file's size and mtime equal what the anchor recorded and this is not a forced
 * minute, nothing is read (mode "stat"); otherwise one streaming pass (mode "full"). A mismatch is logged once to LEDGER-ALARM.log.
 */
export function verifyLedger(dir: string, opts: VerifyOpts = {}): VerifyResult {
  const p = ledgerPath(dir);
  const root = path.dirname(p);
  const loaded = guard.load(root);
  const exists = fs.existsSync(p);
  const every = opts.fullEvery ?? DEFAULT_FULL_EVERY;
  const nowSec = opts.nowSec ?? Date.now() / 1000;
  const forced = Math.floor(nowSec / 60) % every === 0;
  if (!loaded.anchor && !loaded.damaged) {
    if (!exists) throw new LedgerError(`no ledger at ${p}; run 'ens init' in that ENS_DIR if this is a new program`, "no-ledger");
    const n = readLines(dir).length;
    return { status: "unanchored", lines: n, mode: "full", bytes_read: fs.statSync(p).size, forced };
  }
  if (!opts.full && !forced && loaded.anchor) {
    let st: fs.Stats | null = null;
    try { st = fs.statSync(p); } catch { /* gone: the full pass reports it */ }
    if (st && st.size === loaded.anchor.size && st.mtimeMs === loaded.anchor.mtime_ms) {
      return { status: "ok", lines: loaded.anchor.lines, mode: "stat", bytes_read: 0, forced };
    }
  }
  const stats = { bytes: 0 };
  const t = loaded.damaged ? guard.damagedTamper(loaded) : guard.compare(p, loaded.anchor!, stats);
  const m: VerifyMode = { mode: "full", bytes_read: stats.bytes, forced };
  if (!t) return { status: "ok", lines: loaded.anchor!.lines, ...m };
  let alarmed = false;
  if (!opts.readOnly) try { alarmed = guard.alarmOnce(root, guard.brokenId(loaded), t, nowIso()); } catch (e: any) { warn(`ledger alarm log not written: ${e?.code ?? e}`); }
  return { status: "tampered", ...t, alarmed, ...m };
}

/** `ens init`: create the empty ledger and its anchor, only when the ledger is missing. Returns false when a ledger already exists. */
export function initLedger(dir: string): { path: string; created: boolean } {
  const p = ledgerPath(dir);
  const root = path.dirname(p);
  let created = false;
  withLock(root, () => {
    if (fs.existsSync(p)) return;
    const l = guard.load(root);
    if (l.anchor || l.damaged) throw new LedgerError(`ledger.jsonl is missing but ${path.join(root, guard.ANCHOR_FILE)} exists: the ledger may have been removed. Restore it; if you are sure, move the anchor away and run 'ens init' again`);
    try {
      fs.closeSync(fs.openSync(p, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o644));
    } catch (e: any) { throw new LedgerError(`cannot create ledger: ${e?.code ?? e}`); }
    guard.advance(root, p, guard.build(p, nowIso()), nowIso());
    created = true;
  });
  return { path: p, created };
}

/** `ens init`: keep the anchor out of git. Returns what it did, or null. */
export function ignoreAnchor(dir: string): string | null {
  try { return ensureAnchorIgnored(realDir(dir)); } catch (e: any) { throw new LedgerError(`cannot write .gitignore: ${e?.code ?? e}`); }
}

/** `ens verify` and `ens check`: a warning text when the anchor is not ignored by git, else null. Never fails. */
export function anchorNote(dir: string): string | null {
  try { return anchorWarning(realDir(dir)); } catch { return null; }
}

/** Replace BOARD.md atomically: temp file in the same folder, then rename. */
export function writeBoard(dir: string, text: string): string {
  const root = realDir(dir);
  const target = path.join(root, "BOARD.md");
  const tmp = path.join(root, `.BOARD.md.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode: 0o644, flag: "wx" });
    fs.renameSync(tmp, target);
  } catch (e: any) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw new LedgerError(`cannot write board: ${e?.code ?? e}`);
  }
  return target;
}

/** The reader the tree uses on the disk: sub-ledgers stay inside ENS_DIR or the configured roots, are read-only, and a symlinked or missing ledger is an error. */
export function treeIo(topDir: string, cfg: Config | null): Io {
  const realOr = (p: string) => { try { return fs.realpathSync(p); } catch { return p; } };
  return {
    read(d: string): string[] {
      requireLedger(d);
      return readLines(d);
    },
    confined: (d: string) => confined(topDir, d, cfg),
    real: realOr,
    tau(d: string): number | undefined { try { return readConfig(d)?.tau_hours; } catch { return undefined; } },
    sleep,
  };
}

/** One read of a ledger an item wait points at: its reduced lines, or null when it cannot be read or lies outside the roots. */
export function readOther(topDir: string, d: string, cfg: Config | null): string[] | null {
  try {
    if (!confined(topDir, d, cfg)) return null;
    requireLedger(d);
    return readLines(d);
  } catch {
    return null;
  }
}

const HASH_MAX = 1024 * 1024;
const TAIL_MAX = 64 * 1024; // one read chunk of the cost scan
const SCAN_MAX = 32 * 1024 * 1024; // most bytes the cost scan reads

/** Open a regular file without following a final symlink and without blocking on a FIFO. Returns the fd and its stat, or null. */
function openPlain(p: string): { fd: number; size: number } | null {
  let fd: number;
  try { fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch { return null; }
  try {
    const st = fs.fstatSync(fd);
    if (st.isFile()) return { fd, size: st.size };
  } catch { /* fall through */ }
  fs.closeSync(fd);
  return null;
}

/** sha256 hex of a brief or skill file inside ENS_DIR or a configured root: a regular file of at most 1 MiB. Throws AppendRefused otherwise. */
export function hashConfined(dir: string, rel: string, cfg: Config | null, field: string): string {
  if (!confined(dir, rel, cfg)) throw new AppendRefused(`d.${field}: must stay inside ENS_DIR or a root listed in ENS_DIR/ens.config.json, got ${JSON.stringify(rel.slice(0, 200))}`);
  const full = path.resolve(realDir(dir), rel);
  const f = openPlain(full);
  if (!f) throw new AppendRefused(`d.${field}: ${JSON.stringify(rel.slice(0, 200))} is not a readable plain file (no symlink, FIFO or directory)`);
  try {
    if (f.size > HASH_MAX) throw new AppendRefused(`d.${field}: file is larger than 1 MiB`);
    const buf = Buffer.alloc(HASH_MAX + 1);
    let n = 0;
    while (n < buf.length) {
      const r = fs.readSync(f.fd, buf, n, buf.length - n, null);
      if (r === 0) break;
      n += r;
    }
    if (n > HASH_MAX) throw new AppendRefused(`d.${field}: file is larger than 1 MiB`);
    return createHash("sha256").update(buf.subarray(0, n)).digest("hex");
  } catch (e: any) {
    if (e instanceof AppendRefused) throw e;
    throw new AppendRefused(`d.${field}: cannot read the file: ${e?.code ?? "error"}`);
  } finally { fs.closeSync(f.fd); }
}

export type RunNumbers = { cost_partial?: boolean; cost?: number; api_ms?: number; tokens?: { in?: number; out?: number; cache_read?: number; cache_write?: number }; lines?: { added?: number; removed?: number } };
const goodNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * The `cost-state` line with the highest `totalCostUSD` of `<root>/<session>.jsonl` whose `sessionId` equals `session`, for the first configured root that has the file.
 * The maximum defeats a forged low line appended later. Scans backwards in 64 KiB chunks, at most 32 MiB; lines that straddle a chunk boundary are joined. A cost-state line of another session is skipped.
 * Past the cap the maximum found so far is used and `cost_partial` is set. Tokens, lines and api_ms come from that same line.
 * Never throws: null means no usable cost-state (no root, no file, not a plain file, no such line within the cap).
 * Each number is present only when the transcript has it.
 */
export function readCostState(cfg: Config | null, session: string): RunNumbers | null {
  for (const root of cfg?.transcripts ?? []) {
    const f = openPlain(path.join(root, `${session}.jsonl`));
    if (!f) continue;
    try {
      let pos = f.size, scanned = 0;
      let best: any = null; // the matching line with the highest totalCostUSD
      let carry: Buffer = Buffer.alloc(0); // the start of a line whose beginning is in an earlier chunk
      while (pos > 0 && scanned < SCAN_MAX) {
        const len = Math.min(TAIL_MAX, pos, SCAN_MAX - scanned);
        pos -= len; scanned += len;
        const chunk = Buffer.alloc(len);
        let n = 0;
        while (n < len) {
          let r: number;
          try { r = fs.readSync(f.fd, chunk, n, len - n, pos + n); } catch (e: any) {
            if (e?.code === "EAGAIN") { sleep(5); continue; }
            break;
          }
          if (r === 0) break;
          n += r;
        }
        const buf = Buffer.concat([chunk.subarray(0, n), carry]);
        let from = 0;
        if (pos > 0) { // the first piece may start in an earlier chunk: keep it for the next round
          const first = buf.indexOf(0x0a);
          if (first < 0) { carry = buf; continue; }
          carry = buf.subarray(0, first);
          from = first + 1;
        }
        const text = buf.subarray(from).toString("utf8");
        const lines = text.split("\n");
        for (let i = lines.length - 1; i >= 0; i--) {
          if (!lines[i].includes('"cost-state"')) continue;
          let o: any;
          try { o = JSON.parse(lines[i]); } catch { continue; }
          if (o === null || typeof o !== "object" || o.type !== "cost-state" || o.sessionId !== session) continue;
          const c = o.totalCostUSD;
          if (!best || (goodNum(c) && (!goodNum(best.totalCostUSD) || c > best.totalCostUSD))) best = o;
        }
      }
      if (best) {
        const r = costNumbers(best);
        if (pos > 0) r.cost_partial = true; // the cap stopped the scan before the file start
        return r;
      }
    } finally { fs.closeSync(f.fd); }
  }
  return null;
}

function costNumbers(o: any): RunNumbers {
  const out: RunNumbers = {};
  if (goodNum(o.totalCostUSD)) out.cost = o.totalCostUSD;
  if (goodNum(o.totalAPIDuration)) out.api_ms = o.totalAPIDuration;
  const sum = (key: string) => {
    let total: number | undefined;
    const mu = o.modelUsage;
    if (mu !== null && typeof mu === "object") for (const m of Object.values(mu) as any[]) if (m && goodNum(m[key])) total = (total ?? 0) + m[key];
    return total;
  };
  const tokens: NonNullable<RunNumbers["tokens"]> = {};
  const buckets: [keyof typeof tokens, string][] = [["in", "inputTokens"], ["out", "outputTokens"], ["cache_read", "cacheReadInputTokens"], ["cache_write", "cacheCreationInputTokens"]];
  for (const [k, src] of buckets) { const v = sum(src); if (v !== undefined) tokens[k] = v; }
  if (Object.keys(tokens).length > 0) out.tokens = tokens;
  const lines: NonNullable<RunNumbers["lines"]> = {};
  if (goodNum(o.totalLinesAdded)) lines.added = o.totalLinesAdded;
  if (goodNum(o.totalLinesRemoved)) lines.removed = o.totalLinesRemoved;
  if (Object.keys(lines).length > 0) out.lines = lines;
  return out;
}

const SEAL_MAX = 1024 * 1024;

/** A plain file's bytes (no final symlink, no FIFO), at most `max`; null when absent, not plain or too large. */
function readPlain(p: string, max: number): Buffer | null {
  const f = openPlain(p);
  if (!f) return null;
  try {
    if (f.size > max) return null;
    const buf = Buffer.alloc(f.size);
    let n = 0;
    while (n < buf.length) {
      const r = fs.readSync(f.fd, buf, n, buf.length - n, n);
      if (r === 0) break;
      n += r;
    }
    return buf.subarray(0, n);
  } catch { return null; } finally { fs.closeSync(f.fd); }
}

/** ENS_DIR/evolve/active.json as text: null when the file is absent, "" when it exists but cannot be read as a plain file. */
export function readActiveText(dir: string): string | null {
  const p = path.join(realDir(dir), "evolve", "active.json");
  try { fs.lstatSync(p); } catch { return null; }
  const b = readPlain(p, SEAL_MAX);
  return b ? b.toString("utf8") : "";
}

/** The floors and principles file the config names: its text, or null (not set, or unreadable). */
export function readFloors(cfg: Config | null): string | null {
  if (!cfg?.floors) return null;
  const b = readPlain(cfg.floors, 256 * 1024);
  if (!b) return null;
  try { return new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { return null; }
}

/** A brief to seal: its real path must be inside ENS_DIR with no symlink on the way (a relative path is relative to ENS_DIR). Throws AppendRefused. */
export function sealTarget(dir: string, rel: string): { full: string; text: string; mode: number } {
  const root = realDir(dir);
  const full = path.resolve(root, rel);
  let real: string;
  try { real = fs.realpathSync(full); } catch { throw new AppendRefused(`--brief: ${JSON.stringify(rel.slice(0, 200))} does not exist`); }
  if (real !== full || !inside(root, real) || real === root) throw new AppendRefused(`--brief: must be a file inside ENS_DIR with no symlink on the way, got ${JSON.stringify(rel.slice(0, 200))}`);
  const b = readPlain(full, SEAL_MAX);
  if (!b) throw new AppendRefused(`--brief: ${JSON.stringify(rel.slice(0, 200))} is not a readable plain file of at most 1 MiB`);
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(b); } catch { throw new AppendRefused("--brief: not valid UTF-8"); }
  return { full, text, mode: fs.statSync(full).mode & 0o777 };
}

/** Replace a file's content atomically: a temp file next to it, then rename. */
export function replaceFile(full: string, text: string, mode: number): void {
  if (Buffer.byteLength(text, "utf8") > SEAL_MAX) throw new AppendRefused("--brief: the sealed brief would be larger than 1 MiB");
  const tmp = path.join(path.dirname(full), `.${path.basename(full)}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, text, { mode, flag: "wx" });
    fs.renameSync(tmp, full);
  } catch (e: any) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw new LedgerError(`cannot write the sealed brief: ${e?.code ?? e}`);
  }
}

/** A brief or other text file inside ENS_DIR or a configured root, read for the seed: a plain file of at most 1 MiB, valid UTF-8. Throws LedgerError. */
export function readConfinedText(dir: string, rel: string, cfg: Config | null, what: string): { text: string; sha256: string } {
  if (!confined(dir, rel, cfg)) throw new LedgerError(`${what}: ${JSON.stringify(rel.slice(0, 200))} is outside ENS_DIR and the configured roots`);
  const b = readPlain(path.resolve(realDir(dir), rel), SEAL_MAX);
  if (!b) throw new LedgerError(`${what}: ${JSON.stringify(rel.slice(0, 200))} is not a readable plain file of at most 1 MiB`);
  try { return { text: new TextDecoder("utf-8", { fatal: true }).decode(b), sha256: createHash("sha256").update(b).digest("hex") }; } catch { throw new LedgerError(`${what}: not valid UTF-8`); }
}

/** The one brief comparison, shared by `ens seed` and `ens check`: a brief_hash was recorded and the file, as read by readConfinedText, no longer has it. */
export const briefHashDiffers = (recorded: unknown, sha: string): boolean => typeof recorded === "string" && recorded !== sha;

/** The latest result file of a run: `<results_dir>/<task>-<run>.json`, a plain file of at most `max` bytes; null when there is none (or no results_dir). */
export function readResultFile(cfg: Config | null, task: string, run: string, max: number): { name: string; text: string } | null {
  if (!cfg?.results_dir) return null;
  const name = `${task}-${run}.json`;
  const b = readPlain(path.join(cfg.results_dir, name), max);
  if (!b) return null;
  try { return { name, text: new TextDecoder("utf-8", { fatal: true }).decode(b) }; } catch { return null; }
}

const LOG_MAX = 32 * 1024 * 1024;
const CURSOR_FILE = ".lineage-cursor";
type Cursor = { file: string; dev: number; ino: number; offset: number; tail: string };

/** Open a lineage log: an absolute regular file, no final symlink, never blocking. Throws LedgerError naming what is wrong. */
function openLog(p: string): { fd: number; st: fs.Stats } {
  let l: fs.Stats;
  try { l = fs.lstatSync(p); } catch (e: any) { throw new LedgerError(`lineage_log ${JSON.stringify(p)}: cannot stat: ${e?.code ?? "error"}`); }
  if (l.isSymbolicLink()) throw new LedgerError(`lineage_log ${JSON.stringify(p)} is a symlink; refused`);
  if (!l.isFile()) throw new LedgerError(`lineage_log ${JSON.stringify(p)} is not a regular file; refused`);
  let fd: number;
  try { fd = fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); } catch (e: any) { throw new LedgerError(`lineage_log ${JSON.stringify(p)}: cannot open: ${e?.code ?? "error"}`); }
  const st = fs.fstatSync(fd);
  if (!st.isFile()) { fs.closeSync(fd); throw new LedgerError(`lineage_log ${JSON.stringify(p)} is not a regular file; refused`); }
  return { fd, st };
}

function readAt(fd: number, pos: number, len: number): Buffer {
  const buf = Buffer.alloc(len);
  let n = 0;
  while (n < len) {
    const r = fs.readSync(fd, buf, n, len - n, pos + n);
    if (r === 0) break;
    n += r;
  }
  return buf.subarray(0, n);
}

const tailHash = (fd: number, offset: number) => {
  const len = Math.min(256, offset);
  return createHash("sha256").update(readAt(fd, offset - len, len)).digest("hex");
};

function readCursor(dir: string): Cursor | null {
  try {
    const p = path.join(realDir(dir), CURSOR_FILE);
    const st = fs.lstatSync(p);
    if (!st.isFile() || st.size > 4096) return null;
    const o = JSON.parse(fs.readFileSync(p, "utf8"));
    if (o && typeof o.file === "string" && Number.isInteger(o.dev) && Number.isInteger(o.ino) && Number.isInteger(o.offset) && o.offset >= 0 && typeof o.tail === "string") return o as Cursor;
  } catch { /* none, or damaged: read from 0 */ }
  return null;
}

function writeCursor(dir: string, c: Cursor): void {
  try {
    const root = realDir(dir);
    const tmp = path.join(root, `.${CURSOR_FILE}.${process.pid}.${Date.now()}.tmp`);
    try {
      fs.writeFileSync(tmp, JSON.stringify(c) + "\n", { mode: 0o644, flag: "wx" });
      fs.renameSync(tmp, path.join(root, CURSOR_FILE));
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      throw e;
    }
  } catch { /* the cursor is only an optimisation */ }
}

export type LogRead = { rows: string[]; next: Cursor; fresh: boolean };

/**
 * The new complete lines of the configured lineage log. Starts at the cursor when the cursor still matches this file (same device, inode and the
 * bytes just before its offset), else at 0. Reads at most 32 MiB; a last line with no newline yet is left for the next run.
 */
export function readLineageLog(dir: string, file: string): LogRead {
  const { fd, st } = openLog(file);
  try {
    const c = readCursor(dir);
    let from = 0;
    if (c && c.file === file && c.dev === st.dev && c.ino === st.ino && c.offset <= st.size && (c.offset === 0 || tailHash(fd, c.offset) === c.tail)) from = c.offset;
    const len = Math.min(st.size - from, LOG_MAX);
    const buf = readAt(fd, from, len);
    const end = buf.lastIndexOf(0x0a) + 1; // bytes up to the last newline
    const text = buf.subarray(0, end).toString("utf8");
    const rows = text === "" ? [] : text.split("\n").filter((l) => l.trim() !== "");
    const offset = from + end;
    return { rows, next: { file, dev: st.dev, ino: st.ino, offset, tail: offset === 0 ? "" : tailHash(fd, offset) }, fresh: from === 0 };
  } finally { fs.closeSync(fd); }
}

/** Remember how far the log was read (best effort). */
export function saveLineageCursor(dir: string, c: Cursor): void { writeCursor(dir, c); }

/** Thrown by an append builder when there is nothing to write. */
export class NothingToWrite extends Error {}

const REFUSAL_LINE_MAX = 200;

/** The one write outside ENS_DIR: when there is no usable ENS_DIR, append one JSON line (at most 200 characters) to the refusal log (ENS_REFUSED_LOG, else $XDG_STATE_HOME/ens/refused.log, else ~/.local/state/ens/refused.log). Never writes into ENS_DIR; every error is ignored. */
export function logRefusal(why: "unset" | "no-ledger", argv: string[]): void {
  try {
    const envLog = process.env.ENS_REFUSED_LOG;
    let file: string | null = null;
    if (envLog && path.isAbsolute(envLog)) file = envLog;
    const raw = process.env.ENS_DIR;
    if (!file) {
      // Default: the user's state dir, never ENS_DIR.
      const xdg = process.env.XDG_STATE_HOME;
      const home = process.env.HOME;
      const base = xdg && path.isAbsolute(xdg) ? xdg : home && path.isAbsolute(home) ? path.join(home, ".local", "state") : null;
      if (!base) return;
      const dir = path.join(base, "ens");
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      file = path.join(dir, "refused.log");
    }
    // The verb, plus the event name for append: never a payload, a path or any other argument.
    const verb = argv[0] !== undefined && /^[a-z][a-z-]{0,31}$/.test(argv[0]) ? argv[0] : null;
    const cmd = verb === null ? null : verb === "append" && argv[1] !== undefined && /^[A-Z][A-Za-z]{0,63}$/.test(argv[1]) ? `${verb} ${argv[1]}` : verb;
    const make = (cut: number): string => JSON.stringify({
      at: nowIso(),
      cwd: process.cwd().slice(0, cut),
      cmd,
      agent: process.env.PASEO_AGENT_ID ? process.env.PASEO_AGENT_ID.slice(0, 36) : null,
      ens_dir: raw === undefined ? null : raw.slice(0, cut),
      why,
    }) + "\n";
    let line = "";
    for (const cut of [80, 50, 30, 15, 6, 0]) {
      line = make(cut);
      if (Buffer.byteLength(line) <= REFUSAL_LINE_MAX) break;
    }
    if (Buffer.byteLength(line) > REFUSAL_LINE_MAX) return;
    const fd = fs.openSync(file, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o600);
    try { fs.writeSync(fd, line); } finally { fs.closeSync(fd); }
  } catch { /* ignored on purpose */ }
}
