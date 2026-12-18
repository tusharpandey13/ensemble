// The append-only guard: a hash chain over the ledger lines, kept in ENS_DIR/.ledger-anchor.
// Disk access stays inside the directory of the ledger. No shell, no network, no child process.
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, hash } from "node:crypto";

export const ANCHOR_FILE = ".ledger-anchor";
export const ALARM_LOG = "LEDGER-ALARM.log";
/** A checkpoint of the chain every this many lines, so a mismatch can be placed. */
export const CHECKPOINT_EVERY = 1000;
const CHUNK = 1 << 20;
const ALARM_TAIL = 256 * 1024;

export type Checkpoint = { i: number; h: string };
export type Anchor = {
  lines: number; // complete lines the chain covers
  bytes: number; // offset just after the last of them
  chain: string; // h_lines, hex
  at: string; // when the anchor was last written
  size: number; // file size when the anchor was last written
  mtime_ms: number; // file mtime when the anchor was last written
  checkpoints: Checkpoint[];
  seeded?: string; // trust on first use: the anchor was built from a ledger that already existed
  reanchored?: string; // the anchor was rebuilt after a mismatch
};
export type Tamper = { kind: "shrunk" | "altered" | "missing" | "anchor-damaged"; detail: string; first_bad_line: number };
export type Loaded = { anchor: Anchor | null; damaged?: string };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const GENESIS = sha("ens-ledger");
/** h_i = sha256(h_{i-1} as hex text + the line's bytes). One-shot hashing from a reused buffer is about twice as fast as a Hash object per line. */
let scratch = Buffer.allocUnsafe(64 * 1024);
function step(prev: string, line: Buffer): string {
  const need = 64 + line.length;
  if (scratch.length < need) scratch = Buffer.allocUnsafe(need * 2);
  scratch.write(prev, 0, 64, "latin1");
  line.copy(scratch, 64);
  return hash("sha256", scratch.subarray(0, need), "hex");
}
const RE_HEX = /^[0-9a-f]{64}$/;

/** Calls each(line, endOffset) for every newline-terminated line from byte `from`; stops when it returns false. A torn tail is not a line. */
function scanLines(fd: number, from: number, each: (line: Buffer, end: number) => boolean, stats?: { bytes: number }): void {
  const buf = Buffer.allocUnsafe(CHUNK);
  let pos = from;
  let carry: Buffer = Buffer.alloc(0);
  let carryStart = from;
  for (;;) {
    const n = fs.readSync(fd, buf, 0, CHUNK, pos);
    if (n === 0) return;
    pos += n;
    if (stats) stats.bytes += n;
    const data = carry.length > 0 ? Buffer.concat([carry, buf.subarray(0, n)]) : buf.subarray(0, n);
    let s = 0;
    for (;;) {
      const nl = data.indexOf(10, s);
      if (nl < 0) break;
      if (!each(data.subarray(s, nl), carryStart + nl + 1)) return;
      s = nl + 1;
    }
    carry = Buffer.from(data.subarray(s));
    carryStart += s;
  }
}

function openRead(p: string): number {
  return fs.openSync(p, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
}

/** Carry the chain forward over the lines after anchor.bytes, and refresh size and mtime from the open file. */
function extend(fd: number, a: Anchor): void {
  scanLines(fd, a.bytes, (line, end) => {
    a.chain = step(a.chain, line);
    a.lines++;
    a.bytes = end;
    if (a.lines % CHECKPOINT_EVERY === 0) a.checkpoints.push({ i: a.lines, h: a.chain });
    return true;
  });
  const st = fs.fstatSync(fd);
  a.size = st.size;
  a.mtime_ms = st.mtimeMs;
}

const blank = (now: string): Anchor => ({ lines: 0, bytes: 0, chain: GENESIS, at: now, size: 0, mtime_ms: 0, checkpoints: [] });

/** An anchor built from the ledger as it is (an absent ledger gives the empty anchor). */
export function build(p: string, now: string, mark?: "seeded" | "reanchored"): Anchor {
  const a = blank(now);
  let fd: number;
  try { fd = openRead(p); } catch (e: any) {
    if (e?.code === "ENOENT") return a;
    throw e;
  }
  try { extend(fd, a); } finally { fs.closeSync(fd); }
  if (mark && a.lines > 0) a[mark] = now;
  return a;
}

/** Read what a ledger has gained since the anchor (lines other writers added, or the line just written) and store the anchor. */
export function advance(root: string, p: string, a: Anchor, now: string): Anchor {
  const fd = openRead(p);
  try { extend(fd, a); } finally { fs.closeSync(fd); }
  a.at = now;
  save(root, a);
  return a;
}

export function save(root: string, a: Anchor): void {
  const target = path.join(root, ANCHOR_FILE);
  const tmp = path.join(root, `.ledger-anchor.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(a) + "\n", { mode: 0o644, flag: "wx" });
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw e;
  }
}

function shapeOk(o: any): o is Anchor {
  const int = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0;
  return typeof o === "object" && o !== null && int(o.lines) && int(o.bytes) && typeof o.chain === "string" && RE_HEX.test(o.chain) &&
    int(o.size) && typeof o.mtime_ms === "number" && Array.isArray(o.checkpoints) &&
    o.checkpoints.every((c: any) => c && int(c.i) && c.i > 0 && typeof c.h === "string" && RE_HEX.test(c.h)) && (o.lines > 0 || o.bytes === 0);
}

/** The anchor of a ledger directory: none yet, a good one, or a damaged one (its id names the damaged bytes). */
export function load(root: string): Loaded {
  const p = path.join(root, ANCHOR_FILE);
  let raw: string;
  try {
    const st = fs.lstatSync(p);
    if (!st.isFile()) return { anchor: null, damaged: "not-a-file" };
    if (st.size > 16 * 1024 * 1024) return { anchor: null, damaged: "too-large" };
    raw = fs.readFileSync(p, "utf8");
  } catch (e: any) {
    if (e?.code === "ENOENT") return { anchor: null };
    return { anchor: null, damaged: "unreadable" };
  }
  try {
    const o = JSON.parse(raw);
    if (shapeOk(o)) return { anchor: o };
  } catch { /* damaged */ }
  return { anchor: null, damaged: sha(raw).slice(0, 16) };
}

/** The anchor against the ledger: one streaming pass over the first anchor.lines lines. null when they agree (the file may have grown). */
export function compare(p: string, a: Anchor, stats?: { bytes: number }): Tamper | null {
  let fd: number;
  try { fd = openRead(p); } catch (e: any) {
    if (e?.code === "ENOENT") return a.lines > 0 ? { kind: "missing", detail: `the ledger file is gone; the anchor holds ${a.lines} lines`, first_bad_line: 1 } : null;
    throw e;
  }
  try {
    if (a.lines === 0) return fs.fstatSync(fd).size >= a.bytes ? null : { kind: "shrunk", detail: "the ledger is smaller than the anchor", first_bad_line: 1 };
    const want = new Map<number, string>(a.checkpoints.map((c) => [c.i, c.h]));
    let chain = GENESIS;
    let n = 0;
    let end = 0;
    let okTo = 0; // last checkpoint that matched
    let badAt = 0; // checkpoint that did not
    scanLines(fd, 0, (line, e) => {
      chain = step(chain, line);
      n++;
      end = e;
      if (n % CHECKPOINT_EVERY === 0) {
        const w = want.get(n);
        if (w !== undefined && w !== chain) { badAt = n; return false; }
        okTo = n;
      }
      return n < a.lines;
    }, stats);
    if (badAt > 0) return { kind: "altered", detail: `a line between ${okTo + 1} and ${badAt} was altered, inserted or removed`, first_bad_line: okTo + 1 };
    if (n < a.lines) {
      const k = a.lines - n;
      return { kind: "shrunk", detail: `shrank by ${k} line${k === 1 ? "" : "s"}: the anchor holds ${a.lines}, the file has ${n}`, first_bad_line: n + 1 };
    }
    if (chain !== a.chain || end !== a.bytes) return { kind: "altered", detail: `a line between ${okTo + 1} and ${a.lines} was altered, inserted or removed`, first_bad_line: okTo + 1 };
    return null;
  } finally { fs.closeSync(fd); }
}

/** An id for the broken anchor, so the same break is logged once. */
export const brokenId = (l: Loaded): string => (l.anchor ? `${l.anchor.lines}:${l.anchor.chain}` : `damaged:${l.damaged ?? "?"}`);

export function damagedTamper(l: Loaded): Tamper {
  return { kind: "anchor-damaged", detail: `.ledger-anchor cannot be read (${l.damaged ?? "unknown"}); it is rebuilt from the ledger as it is`, first_bad_line: 0 };
}

/** Append one alarm line to LEDGER-ALARM.log unless this broken anchor is already in it. True when a line was written. */
export function alarmOnce(root: string, id: string, t: Tamper, now: string): boolean {
  const p = path.join(root, ALARM_LOG);
  const needle = `"anchor":${JSON.stringify(id)}`;
  try {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink() || !st.isFile()) return false;
    const fd = openRead(p);
    try {
      const from = Math.max(0, st.size - ALARM_TAIL);
      const b = Buffer.alloc(st.size - from);
      fs.readSync(fd, b, 0, b.length, from);
      if (b.toString("utf8").includes(needle)) return false;
    } finally { fs.closeSync(fd); }
  } catch (e: any) {
    if (e?.code !== "ENOENT") return false;
  }
  const line = JSON.stringify({ at: now, kind: t.kind, detail: t.detail, first_bad_line: t.first_bad_line, anchor: id }) + "\n";
  const fd = fs.openSync(p, fs.constants.O_WRONLY | fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_NOFOLLOW, 0o644);
  try { fs.writeSync(fd, line); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  return true;
}
