// C2 torn writes, C3 locks, C5 I/O failures, C6 clock. All through the CLI.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { L, ago, append, check, codes, ens, ensAsync, find, ledgerBytes, ledgerPath, must, noCrash, readLedger, skip, tmp, wipe, withLedger } from "../helpers.ts";

const isRoot = typeof process.getuid === "function" && process.getuid() === 0;

describe("C2 torn last line", { skip }, () => {
  const base = () => [L(10, "GoalAdded", { goal: "G1" }), L(9, "TaskAdded", { task: "G1.A", goal: "G1", state: "running" }), L(8, "Note", { kind: "base" })];
  const tornLine = L(5, "Note", { kind: "k", text: "a longer payload that will be cut" }); // one clock read, so every torn() is identical
  const torn = (cut = 40) => tornLine.slice(0, cut);

  it("state and check report one bad-line and keep going", () => {
    const d = tmp();
    fs.writeFileSync(ledgerPath(d), base().join("\n") + "\n" + torn());
    const s = ens(d, ["state", "--json"]);
    assert.equal(s.code, 0, s.err);
    const j = JSON.parse(s.out);
    assert.ok(JSON.stringify(j.bad).includes("4"), "bad keeps the torn line's number");
    assert.ok(JSON.stringify(j).includes("G1.A"), "earlier lines still reduced");
    const r = check(d);
    assert.ok(r.code === 0 || r.code === 1, r.err);
    assert.equal(find(r, "bad-line").length, 1, r.out);
    assert.ok(noCrash(r));
    assert.equal(ens(d, ["board"]).code, 0);
  });

  it("the next append starts on a new line; the torn bytes stay on their own line", () => {
    const d = tmp();
    const before = base().join("\n") + "\n" + torn();
    fs.writeFileSync(ledgerPath(d), before);
    const w = must(d, "GoalAdded", { goal: "G2" });
    const text = fs.readFileSync(ledgerPath(d), "utf8");
    assert.ok(text.startsWith(before), "existing bytes untouched");
    const lines = text.slice(0, -1).split("\n");
    assert.equal(lines.length, 5);
    assert.equal(lines[3], torn(), "torn line alone on its line");
    assert.deepEqual(JSON.parse(lines[4]), w);
    assert.equal(find(check(d), "bad-line").length, 1, "still exactly one bad line");
  });

  it("a cut inside a multi-byte character is survived", () => {
    const d = tmp();
    const full = Buffer.from(L(5, "Note", { kind: "k", text: "café € \u{1F600} end" }));
    const cut = full.indexOf(Buffer.from("€")) + 1; // one byte into the euro sign
    fs.writeFileSync(ledgerPath(d), Buffer.concat([Buffer.from(base().join("\n") + "\n"), full.subarray(0, cut)]));
    const r = check(d);
    assert.ok(r.code === 0 || r.code === 1);
    assert.ok(noCrash(r));
    assert.equal(find(r, "bad-line").length, 1);
    assert.equal(append(d, "GoalAdded", { goal: "G2" }).code, 0);
    assert.equal(readLedger(d).length, 5);
  });

  it("an empty file and a file holding only a torn line are fine", () => {
    const e = tmp();
    fs.writeFileSync(ledgerPath(e), "");
    assert.equal(ens(e, ["state"]).code, 0);
    assert.equal(check(e).code, 0);
    assert.equal(append(e, "GoalAdded", { goal: "G1" }).code, 0);
    const t = tmp();
    fs.writeFileSync(ledgerPath(t), '{"ts":"2026-12-18T10:');
    assert.equal(find(check(t), "bad-line").length, 1);
    assert.equal(append(t, "GoalAdded", { goal: "G1" }).code, 0);
    assert.equal(readLedger(t).length, 2);
  });

  it("blank lines and a CRLF ledger do not crash the readers", () => {
    const d = tmp();
    fs.writeFileSync(ledgerPath(d), base().join("\r\n") + "\r\n\n\n");
    for (const args of [["state"], ["check"], ["board"]]) {
      const r = ens(d, args);
      assert.ok(r.code === 0 || r.code === 1, `${args[0]}: ${r.code} ${r.err}`);
      assert.ok(noCrash(r));
    }
  });
});

describe("C3 locks", { skip }, () => {
  const lockDir = (d: string) => path.join(d, ".ledger.lock");
  const deadPid = () => spawnSync(process.execPath, ["-e", ""]).pid as number;
  /** Make a lock dir that claims `pid`, with mtimes `ageSec` seconds old. File names inside are not fixed by the contract: write the likely ones. */
  function makeLock(d: string, pid: number, ageSec: number) {
    const lk = lockDir(d);
    fs.mkdirSync(lk);
    const started = Date.now() - ageSec * 1000;
    fs.writeFileSync(path.join(lk, "pid"), String(pid));
    fs.writeFileSync(path.join(lk, "owner"), `${pid} ${started}\n`);
    fs.writeFileSync(path.join(lk, "info"), JSON.stringify({ pid, started, start: started }));
    const t = new Date(started);
    for (const f of ["pid", "owner", "info"]) fs.utimesSync(path.join(lk, f), t, t);
    fs.utimesSync(lk, t, t);
  }

  it("a stale lock (dead pid, older than 10 s) is broken, logged to stderr, and the append succeeds", () => {
    const d = tmp();
    ens(d, ["init"]); // append no longer creates the ledger, and init would take the lock first
    makeLock(d, deadPid(), 60);
    const r = append(d, "GoalAdded", { goal: "G1" });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /lock/i, "breaking the lock is logged to stderr");
    assert.equal(readLedger(d).length, 1);
    assert.ok(!fs.existsSync(lockDir(d)), "lock released afterwards");
    // no wall-clock bound: a stale lock is broken at once, but host load decides how long that takes.
    // The exit code 0 (not 3 "lock busy" after the 5 s deadline) is the proof it did not wait.
  });

  it("a lock held by a live pid makes append wait, then exit 3 after about 5 s, writing nothing", async () => {
    const d = tmp();
    makeLock(d, process.pid, 60); // older than 10 s, but its holder is alive
    const r = await ensAsync(d, ["append", "GoalAdded", '{"goal":"G1"}']);
    assert.equal(r.code, 3, r.err);
    assert.ok(r.ms >= 4000, `gave up after only ${r.ms} ms`); // lower bound only: load can stretch the wait, never shrink it
    assert.match(r.err, /lock/i);
    assert.equal(ledgerBytes(d), 0);
    assert.ok(fs.existsSync(lockDir(d)), "a live holder's lock is left alone");
  });

  it("a lock released while append waits lets it through", async () => {
    const d = tmp();
    ens(d, ["init"]);
    makeLock(d, process.pid, 1);
    setTimeout(() => wipe(lockDir(d)), 700);
    const r = await ensAsync(d, ["append", "GoalAdded", '{"goal":"G1"}']);
    assert.equal(r.code, 0, r.err);
    assert.ok(r.ms >= 500, `did not wait (${r.ms} ms)`);
    // exit 0 means it got through before the busy deadline; no absolute wall bound, host load varies
    assert.equal(readLedger(d).length, 1);
  });

  it("read commands ignore the lock entirely", () => {
    const d = withLedger([L(5, "GoalAdded", { goal: "G1" }), L(5, "TaskAdded", { task: "G1.A", goal: "G1", state: "running" })]);
    makeLock(d, process.pid, 60);
    for (const args of [["state"], ["check"], ["board"]]) assert.equal(ens(d, args).code, 0, args[0]);
  });

  it("no lock or temp file is left behind after normal use", () => {
    const d = tmp();
    must(d, "GoalAdded", { goal: "G1" });
    append(d, "GoalAdded", { goal: "bad" });
    ens(d, ["board", "--write"]);
    assert.deepEqual(fs.readdirSync(d).sort(), [".ledger-anchor", "BOARD.md", "ledger.jsonl"]);
  });
});

describe("C5 I/O failures", { skip }, () => {
  it("missing ENS_DIR: every command exits 3 with a message, and nothing is created", () => {
    const parent = tmp();
    const gone = path.join(parent, "does", "not", "exist");
    for (const args of [["append", "GoalAdded", '{"goal":"G1"}'], ["state"], ["check"], ["board"], ["board", "--write"]]) {
      const r = ens(gone, args, { cwd: parent });
      assert.equal(r.code, 3, `${args[0]}: exit ${r.code} ${r.err}`);
      assert.ok(r.err.trim().length > 0, "clear message on stderr");
      assert.ok(noCrash(r));
    }
    assert.deepEqual(fs.readdirSync(parent), [], "no directory or file created");
  });

  it("ENS_DIR that is a file exits 3", () => {
    const parent = tmp();
    const f = path.join(parent, "afile");
    fs.writeFileSync(f, "x");
    const r = ens(f, ["check"], { cwd: parent });
    assert.equal(r.code, 3, r.err);
  });

  it("missing ledger: every command but init exits 3 and creates nothing; init then append works", () => {
    const d = tmp();
    for (const args of [["state"], ["check"], ["board"]]) {
      const r = ens(d, args);
      assert.equal(r.code, 3, `${args[0]}: exit ${r.code}`);
      assert.ok(r.err.trim().length > 0);
    }
    const a = append(d, "GoalAdded", { goal: "G1" }, undefined, { noInit: true });
    assert.equal(a.code, 3, a.err);
    assert.match(a.err, /no ledger at .*ledger\.jsonl; run 'ens init' in that ENS_DIR if this is a new program/);
    assert.deepEqual(fs.readdirSync(d), [], "reads and a refused append create nothing");
    assert.equal(ens(d, ["init"]).code, 0);
    assert.equal(append(d, "GoalAdded", { goal: "G1" }).code, 0);
    assert.equal(readLedger(d).length, 1);
  });

  it("read-only ledger: append exits 3 and leaves the file untouched; readers still work", { skip: isRoot && "running as root: permissions do not bind" }, () => {
    const d = withLedger([L(5, "GoalAdded", { goal: "G1" }), L(5, "TaskAdded", { task: "G1.A", goal: "G1", state: "running" })]);
    const before = fs.readFileSync(ledgerPath(d));
    fs.chmodSync(ledgerPath(d), 0o444);
    const r = append(d, "GoalAdded", { goal: "G2" });
    assert.equal(r.code, 3, r.err);
    assert.ok(r.err.trim().length > 0);
    assert.deepEqual(fs.readFileSync(ledgerPath(d)), before);
    assert.ok(!fs.existsSync(path.join(d, ".ledger.lock")), "lock released on failure");
    assert.equal(ens(d, ["state"]).code, 0);
    assert.equal(check(d).code, 0);
  });

  it("read-only directory: append and board --write exit 3 with nothing partial", { skip: isRoot && "running as root" }, () => {
    const d = withLedger([L(5, "GoalAdded", { goal: "G1" })]);
    fs.chmodSync(d, 0o555);
    try {
      const a = append(d, "GoalAdded", { goal: "G2" });
      assert.equal(a.code, 3, a.err);
      const b = ens(d, ["board", "--write"]);
      assert.equal(b.code, 3, b.err);
      assert.deepEqual(fs.readdirSync(d).sort(), ["ledger.jsonl"]);
      assert.equal(readLedger(d).length, 1);
    } finally {
      fs.chmodSync(d, 0o755);
    }
  });

  it("unreadable ledger: readers exit 3", { skip: isRoot && "running as root" }, () => {
    const d = withLedger([L(5, "GoalAdded", { goal: "G1" })]);
    fs.chmodSync(ledgerPath(d), 0o000);
    for (const args of [["state"], ["check"], ["board"]]) assert.equal(ens(d, args).code, 3, args[0]);
    fs.chmodSync(ledgerPath(d), 0o644);
  });

  it("ledger path is a directory: exit 3, not a crash", () => {
    const d = tmp();
    fs.mkdirSync(ledgerPath(d));
    for (const args of [["state"], ["check"], ["append", "GoalAdded", '{"goal":"G1"}']]) {
      const r = ens(d, args);
      assert.equal(r.code, 3, `${args[0]}: ${r.code} ${r.err}`);
      assert.ok(noCrash(r));
    }
  });
});

describe("C6 clock", { skip }, () => {
  it("a line 10 minutes earlier than its predecessor is a time-backwards warning", () => {
    const d = withLedger([L(30, "GoalAdded", { goal: "G1" }), L(20, "GoalAdded", { goal: "G2" }), L(30, "GoalAdded", { goal: "G3" }),
      ...["G1", "G2", "G3"].map((g) => L(30, "TaskAdded", { task: `${g}.A`, goal: g, state: "running" }))]);
    const r = check(d);
    assert.equal(r.code, 0, "a warning does not fail check");
    const hit = find(r, "time-backwards");
    assert.equal(hit.length, 1, r.out);
    assert.equal(hit[0].severity, "warn");
  });

  it("a small step back (3 minutes) is tolerated; equal and forward timestamps are fine", () => {
    const d = withLedger([L(30, "GoalAdded", { goal: "G1" }), L(30, "GoalAdded", { goal: "G2" }), L(27, "GoalAdded", { goal: "G3" }), L(29, "GoalAdded", { goal: "G4" })]);
    assert.ok(!codes(check(d)).includes("time-backwards"));
  });

  it("only the line after the jump is flagged, not every later line", () => {
    const d = withLedger([L(40, "GoalAdded", { goal: "G1" }), L(60, "GoalAdded", { goal: "G2" }), L(59, "GoalAdded", { goal: "G3" }), L(58, "GoalAdded", { goal: "G4" })]);
    assert.equal(find(check(d), "time-backwards").length, 1);
  });

  it("at waits compare instants, so the same instant in any offset behaves the same", () => {
    const tasks = [L(100, "TaskAdded", { task: "G1.A", goal: "G1" })];
    for (const off of [-480, 330, 765]) {
      const past = withLedger([...tasks, L(50, "TaskWaiting", { task: "G1.A", on: { at: ago(1, off) } })]);
      assert.equal(find(check(past), "cleared-wait", "G1.A").length, 1, `past, offset ${off}`);
      const future = withLedger([...tasks, L(50, "TaskWaiting", { task: "G1.A", on: { at: ago(-45, off) } })]);
      assert.equal(find(check(future), "cleared-wait").length, 0, `future, offset ${off}`);
    }
  });

  it("append stamps with the tool's own clock even when a caller supplies a time", () => {
    const d = tmp();
    const r = append(d, "GoalAdded", { goal: "G1", ts: "1999-01-01T00:00:00+00:00" });
    assert.equal(r.code, 2, "ts in d is rejected");
    const ok = must(d, "GoalAdded", { goal: "G1" });
    assert.ok(Math.abs(Date.parse(ok.ts) - Date.now()) < 10000);
  });

  it("a ledger whose last line is far in the future does not crash anything", () => {
    const d = withLedger([L(-600, "GoalAdded", { goal: "G1" })]);
    for (const args of [["state"], ["check"], ["board"]]) {
      const r = ens(d, args);
      assert.ok(r.code === 0 || r.code === 1, `${args[0]}: ${r.code}`);
      assert.ok(noCrash(r));
    }
  });
});
