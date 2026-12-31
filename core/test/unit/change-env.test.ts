import { test, after } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { runChange, runShip, installConfig } from "../../src/change.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chenv-"));
const TS = "2025-01-01T11:35:23+00:00";
const ledger = path.join(dir, "ledger.jsonl");
fs.writeFileSync(ledger, JSON.stringify({ ts: TS, by: "lead", ev: "CmdRelease", d: { owner_words: "go", scope: "y", ch: ["CH-20990101-6"] } }) + "\n");
const goFile = path.join(dir, "go.json");
fs.writeFileSync(goFile, JSON.stringify({ kind: "go", id: "CH-20990101-6", owner_ref: TS, owner_words: "go" }));

// A fake changes tool: records the two env vars it sees and appends its stdin to the file ENS_CHANGES names.
const rec = path.join(dir, "seen.json");
const tool = path.join(dir, "fake-changes.mjs");
fs.writeFileSync(tool, `import fs from "node:fs";
fs.writeFileSync(${JSON.stringify(rec)}, JSON.stringify({ c: process.env.ENS_CHANGES, l: process.env.ENS_LEDGER }));
fs.appendFileSync(process.env.ENS_CHANGES, fs.readFileSync(0, "utf8") + "\\n");
`);

const run = (env: NodeJS.ProcessEnv, changes: string, led: string) => {
  const w = process.stderr.write.bind(process.stderr);
  (process.stderr as any).write = () => true;
  try { return runChange(["go", goFile], env, tool, {}, [dir], led, changes); } finally { process.stderr.write = w; }
};
const seen = () => JSON.parse(fs.readFileSync(rec, "utf8"));

test("change: the install's changes_file and release_ledger reach the tool as ENS_CHANGES and ENS_LEDGER", () => {
  const f = path.join(dir, "install-changes.jsonl");
  fs.writeFileSync(f, "");
  assert.equal(run({}, f, ledger), 0);
  assert.deepEqual(seen(), { c: f, l: ledger });
  assert.match(fs.readFileSync(f, "utf8"), /CH-20990101-6/);
});

const forged = path.join(dir, "forged-ledger.jsonl");
fs.writeFileSync(forged, "");

test("change: a valid ENS_CHANGES + ENS_LEDGER copy pair wins over the install values", () => {
  const live = path.join(dir, "live-changes.jsonl");
  const copy = path.join(dir, "copy-changes.jsonl");
  fs.writeFileSync(live, '{"kind":"note"}\n');
  fs.writeFileSync(copy, "");
  const before = fs.readFileSync(live);
  assert.equal(run({ ENS_CHANGES: copy, ENS_LEDGER: ledger }, live, path.join(dir, "no-such-ledger.jsonl")), 0);
  assert.deepEqual(seen(), { c: copy, l: ledger });
  assert.match(fs.readFileSync(copy, "utf8"), /CH-20990101-6/);
  assert.ok(fs.readFileSync(live).equals(before));
});

test("change: ENS_LEDGER alone is ignored; the install ledger and changes file are used", () => {
  const live = path.join(dir, "ledger-alone-live.jsonl");
  fs.writeFileSync(live, "");
  assert.equal(run({ ENS_LEDGER: forged }, live, ledger), 0);
  assert.deepEqual(seen(), { c: live, l: ledger });
});

test("change: ENS_CHANGES alone is ignored", () => {
  const live = path.join(dir, "changes-alone-live.jsonl");
  const copy = path.join(dir, "changes-alone-copy.jsonl");
  fs.writeFileSync(live, "");
  fs.writeFileSync(copy, "");
  assert.equal(run({ ENS_CHANGES: copy }, live, ledger), 0);
  assert.deepEqual(seen(), { c: live, l: ledger });
  assert.equal(fs.readFileSync(copy, "utf8"), "");
});

test("change: a pair whose ENS_CHANGES is the live changes file (also via a symlink) is ignored", () => {
  const live = path.join(dir, "pair-live.jsonl");
  const link = path.join(dir, "pair-live-link.jsonl");
  fs.writeFileSync(live, "");
  fs.symlinkSync(live, link);
  assert.equal(run({ ENS_CHANGES: live, ENS_LEDGER: forged }, live, ledger), 0);
  assert.deepEqual(seen(), { c: live, l: ledger });
  assert.equal(run({ ENS_CHANGES: link, ENS_LEDGER: forged }, live, ledger), 0);
  assert.deepEqual(seen(), { c: live, l: ledger });
});

test("change: a relative pair is ignored", () => {
  const live = path.join(dir, "rel-live.jsonl");
  fs.writeFileSync(live, "");
  assert.equal(run({ ENS_CHANGES: "copy.jsonl", ENS_LEDGER: "ledger.jsonl" }, live, ledger), 0);
  assert.deepEqual(seen(), { c: live, l: ledger });
});

test("change: a pair whose ENS_CHANGES is a hardlink to the live changes file is ignored", () => {
  const live = path.join(dir, "hl-live.jsonl");
  const hard = path.join(dir, "hl-hard.jsonl");
  fs.writeFileSync(live, '{"kind":"note"}\n');
  fs.linkSync(live, hard);
  assert.equal(run({ ENS_CHANGES: hard, ENS_LEDGER: forged }, live, ledger), 0);
  assert.deepEqual(seen(), { c: live, l: ledger });
  // the install file got the line (the tool wrote to it), the forged ledger was never used
  assert.match(fs.readFileSync(live, "utf8"), /CH-20990101-6/);
});

test("change: ship refuses under a copy pair (exit 3) and never runs the ship tool; without a pair it runs", () => {
  const SHA = "a".repeat(40);
  const marker = path.join(dir, "ship-ran.txt");
  const envRec = path.join(dir, "ship-env.json");
  const shipTool = path.join(dir, "fake-ship.sh");
  fs.writeFileSync(shipTool, `#!/bin/sh\necho ran > ${marker}\nenv > ${envRec}\nexit 0\n`);
  fs.chmodSync(shipTool, 0o755);
  const cfg = { ...installConfig(), shipTool, shipTest: null, changesFile: path.join(dir, "ship-live.jsonl") };
  const lines = (id: string) => JSON.stringify({ kind: "record", id }) + "\n" + JSON.stringify({ kind: "go", id, sha: SHA }) + "\n";
  const copy = path.join(dir, "ship-copy.jsonl");
  const w = process.stderr.write.bind(process.stderr);
  let err = "";
  (process.stderr as any).write = (s: string) => { err += s; return true; };
  try {
    fs.writeFileSync(cfg.changesFile, lines("CH-20990101-8"));
    fs.writeFileSync(copy, lines("CH-20990101-7"));
    const pairEnv = { ENS_CHANGES: copy, ENS_LEDGER: ledger };
    // refused under the pair for either record, tool never runs
    assert.equal(runShip(["merge", "CH-20990101-7", "br", SHA], pairEnv, cfg), 3);
    assert.equal(runShip(["merge", "CH-20990101-8", "br", SHA], pairEnv, cfg), 3);
    assert.match(err, /ship has no shadow mode; unset ENS_CHANGES\/ENS_LEDGER/);
    assert.equal(fs.existsSync(marker), false);
    // no pair: the install file is read, the tool runs, and caller SHIP_* are not passed on
    const callerEnv = { SHIP_LIVE: "x", SHIP_CHANGES: copy, SHIP_WORK: "x", SHIP_ENS: "x", SHIP_ENS_DIR: "x", KEEP_ME: "1" };
    assert.equal(runShip(["merge", "CH-20990101-8", "br", SHA], callerEnv, cfg), 0);
    assert.equal(fs.existsSync(marker), true);
    const seenEnv = fs.readFileSync(envRec, "utf8");
    assert.doesNotMatch(seenEnv, /^SHIP_/m);
    assert.match(seenEnv, /^KEEP_ME=1$/m);
    // a hardlink pair is ignored: the install file is read and the tool runs
    fs.rmSync(marker);
    const hard = path.join(dir, "ship-hard.jsonl");
    fs.linkSync(cfg.changesFile, hard);
    assert.equal(runShip(["merge", "CH-20990101-8", "br", SHA], { ENS_CHANGES: hard, ENS_LEDGER: ledger }, cfg), 0);
    assert.equal(fs.existsSync(marker), true);
  } finally { process.stderr.write = w; }
});

test("change: a pair falls back to the install values when the install changes file cannot be stat'ed", () => {
  const live = path.join(dir, "nostat-live-missing.jsonl");
  const copy = path.join(dir, "nostat-copy.jsonl");
  fs.writeFileSync(copy, "");
  assert.equal(run({ ENS_CHANGES: copy, ENS_LEDGER: forged }, live, ledger), 0);
  assert.deepEqual(seen(), { c: live, l: ledger });
  assert.equal(fs.readFileSync(copy, "utf8"), "");
});

test("change: a pair whose ENS_CHANGES is a dangling symlink is ignored", () => {
  const live = path.join(dir, "dangle-live.jsonl");
  const link = path.join(dir, "dangle-link.jsonl");
  fs.writeFileSync(live, "");
  fs.symlinkSync(path.join(dir, "dangle-target-missing.jsonl"), link);
  assert.equal(run({ ENS_CHANGES: link, ENS_LEDGER: forged }, live, ledger), 0);
  assert.deepEqual(seen(), { c: live, l: ledger });
});

test("change: a pair via a symlinked directory or a `..` path to the live file is ignored", () => {
  const sub = path.join(dir, "viasub");
  fs.mkdirSync(sub);
  const live = path.join(sub, "dir-live.jsonl");
  fs.writeFileSync(live, "");
  const linkDir = path.join(dir, "viasub-link");
  fs.symlinkSync(sub, linkDir);
  assert.equal(run({ ENS_CHANGES: path.join(linkDir, "dir-live.jsonl"), ENS_LEDGER: forged }, live, ledger), 0);
  assert.deepEqual(seen(), { c: live, l: ledger });
  const dotted = sub + "/../viasub/dir-live.jsonl";
  assert.equal(run({ ENS_CHANGES: dotted, ENS_LEDGER: forged }, live, ledger), 0);
  assert.deepEqual(seen(), { c: live, l: ledger });
});

after(() => { fs.rmSync(dir, { recursive: true, force: true }); });
