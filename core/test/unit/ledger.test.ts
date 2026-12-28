import "../tz.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { AppendRefused, appendLine, breakIfStale, readLines, nowIso, statFile, confined, writeBoard } from "../../src/ledger.ts";
import { parseTs } from "../../src/events.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ens-ledger-"));

test("nowIso is local time with offset, seconds precision", () => {
  const s = nowIso();
  assert.match(s, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
  assert.ok(parseTs(s) !== null);
  assert.equal(nowIso(new Date(2026, 11, 18, 9, 5, 7)).slice(0, 19), "2026-12-18T09:05:07");
});

test("append and read back; missing ledger is empty", () => {
  const d = tmp();
  assert.deepEqual(readLines(d), []);
  appendLine(d, '{"a":1}');
  appendLine(d, '{"a":2}');
  assert.deepEqual(readLines(d), ['{"a":1}', '{"a":2}']);
  assert.equal(fs.existsSync(path.join(d, ".ledger.lock")), false);
});

test("a torn tail never joins the next line", () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, "ledger.jsonl"), '{"a":1}\n{"torn":');
  appendLine(d, '{"b":2}');
  assert.deepEqual(readLines(d), ['{"a":1}', '{"torn":', '{"b":2}']);
});

test("a stale lock from a dead holder is broken", () => {
  const d = tmp();
  const lock = path.join(d, ".ledger.lock");
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, "owner"), "2147483646 0\n");
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  appendLine(d, '{"a":1}');
  assert.deepEqual(readLines(d), ['{"a":1}']);
});

test("a ledger symlinked outside ENS_DIR is refused", () => {
  const d = tmp();
  const other = tmp();
  fs.writeFileSync(path.join(other, "x.jsonl"), "");
  fs.symlinkSync(path.join(other, "x.jsonl"), path.join(d, "ledger.jsonl"));
  assert.throws(() => appendLine(d, "{}"), /symlink/);
  assert.throws(() => readLines(d), /symlink/);
});

test("missing ENS_DIR is an error", () => {
  assert.throws(() => readLines(path.join(tmp(), "nope")), /not a usable directory/);
});

test("statFile and confined respect the directory and symlinks", () => {
  const d = tmp();
  const other = tmp();
  fs.writeFileSync(path.join(d, "in.txt"), "x");
  fs.writeFileSync(path.join(other, "out.txt"), "x");
  fs.symlinkSync(other, path.join(d, "link"));
  fs.symlinkSync(path.join(other, "out.txt"), path.join(d, "file-link"));
  assert.equal(typeof statFile(d, "in.txt"), "number");
  assert.equal(statFile(d, "missing.txt"), null);
  assert.equal(statFile(d, "../x"), null);
  assert.equal(statFile(d, "link/out.txt"), null);
  assert.equal(statFile(d, "file-link"), null);
  assert.equal(confined(d, "in.txt"), true);
  assert.equal(confined(d, "later/new.txt"), true);
  assert.equal(confined(d, "../x"), false);
  assert.equal(confined(d, "link/out.txt"), false);
  assert.equal(confined(d, "link/new.txt"), false);
  assert.equal(confined(d, "file-link"), false);
});

test("writeBoard replaces atomically and leaves no temp file", () => {
  const d = tmp();
  writeBoard(d, "one\n");
  writeBoard(d, "two\n");
  assert.equal(fs.readFileSync(path.join(d, "BOARD.md"), "utf8"), "two\n");
  assert.deepEqual(fs.readdirSync(d).sort(), ["BOARD.md"]);
});

test("F1: a dangling ledger symlink is refused and nothing is created outside", () => {
  const d = tmp();
  const outside = path.join(tmp(), "stolen.jsonl");
  fs.symlinkSync(outside, path.join(d, "ledger.jsonl"));
  assert.throws(() => appendLine(d, "{}"), /symlink/);
  assert.equal(fs.existsSync(outside), false);
});

test("F2: a lock that is a symlink is refused and the target stays untouched", () => {
  const d = tmp();
  const victim = tmp();
  fs.writeFileSync(path.join(victim, "keep.txt"), "precious");
  const old = new Date(Date.now() - 3_600_000);
  fs.utimesSync(victim, old, old);
  fs.symlinkSync(victim, path.join(d, ".ledger.lock"));
  assert.throws(() => appendLine(d, "{}"), /not a real directory/);
  assert.equal(fs.readFileSync(path.join(victim, "keep.txt"), "utf8"), "precious");
});

test("stale-lock race: a lock swapped in by a rival is put back, not destroyed", () => {
  const d = tmp();
  const lock = path.join(d, ".ledger.lock");
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, "owner"), "2147483646 0\n");
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(lock, old, old);
  const retry = breakIfStale(lock, () => {
    // rival breaker takes the stale lock; a writer creates a live one
    fs.renameSync(lock, `${lock}.rival`);
    fs.mkdirSync(lock);
    fs.writeFileSync(path.join(lock, "owner"), `${process.pid} ${Date.now()}\n`);
  });
  assert.equal(retry, true);
  assert.equal(fs.readFileSync(path.join(lock, "owner"), "utf8").split(" ")[0], String(process.pid));
});

test("appendLine with a builder runs under the lock on the current lines, returns the line, and a throw writes nothing", () => {
  const d = tmp();
  appendLine(d, '{"a":1}');
  const line = appendLine(d, (lines) => `{"n":${lines.length}}`);
  assert.equal(line, '{"n":1}');
  assert.deepEqual(readLines(d), ['{"a":1}', '{"n":1}']);
  assert.throws(() => appendLine(d, () => { throw new AppendRefused("no"); }), AppendRefused);
  assert.equal(readLines(d).length, 2);
  assert.equal(fs.existsSync(path.join(d, ".ledger.lock")), false);
});
