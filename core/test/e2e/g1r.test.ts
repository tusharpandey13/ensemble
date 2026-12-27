// G1r: when ens refuses (exit 3) for lack of a usable ENS_DIR, it leaves one line in the refusal log.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { ens, skip, tmp } from "../helpers.ts";

const lines = (f: string) => fs.readFileSync(f, "utf8").split("\n").filter(Boolean);

describe("g1r refusal log", { skip }, () => {
  it("unset ENS_DIR writes one line with the fields", () => {
    const d = tmp("g1r");
    const log = path.join(d, "refused.log");
    const r = ens(d, ["board"], { noDir: true, cwd: d, env: { ENS_REFUSED_LOG: log, PASEO_AGENT_ID: "agent-x" } });
    assert.equal(r.code, 3);
    assert.match(r.err, /ENS_DIR is not set/);
    const l = lines(log);
    assert.equal(l.length, 1);
    const j = JSON.parse(l[0]);
    assert.deepEqual(Object.keys(j), ["at", "cwd", "cmd", "agent", "ens_dir", "why"]);
    assert.match(j.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/);
    assert.ok(fs.realpathSync(d).startsWith(j.cwd) && j.cwd.length > 0);
    assert.equal(j.cmd, "board");
    assert.equal(j.agent, "agent-x");
    assert.equal(j.ens_dir, null);
    assert.equal(j.why, "unset");
    assert.equal(fs.statSync(log).mode & 0o777, 0o600);
  });

  it("a dir with no ledger gives why no-ledger and the raw ENS_DIR", () => {
    const d = tmp("g1r");
    const empty = path.join(d, "empty");
    fs.mkdirSync(empty);
    const log = path.join(d, "refused.log");
    const r = ens(empty, ["board"], { noInit: true, cwd: d, env: { ENS_REFUSED_LOG: log, PASEO_AGENT_ID: undefined } });
    assert.equal(r.code, 3);
    const j = JSON.parse(lines(log)[0]);
    assert.equal(j.why, "no-ledger");
    assert.ok(empty.startsWith(j.ens_dir) && j.ens_dir.length > 0);
    assert.equal(j.agent, null);
  });

  it("with no ENS_REFUSED_LOG, the default is $XDG_STATE_HOME/ens/refused.log (dir created), one extra stderr line at most", () => {
    const d = tmp("g1r");
    const state = path.join(d, "state");
    const r = ens(d, ["board"], { noDir: true, cwd: d, env: { HOME: path.join(d, "home"), XDG_STATE_HOME: state, ENS_REFUSED_LOG: undefined } });
    assert.equal(r.code, 3);
    assert.equal(lines(path.join(state, "ens", "refused.log")).length, 1);
    assert.equal(r.err.split("\n").filter((x) => x.startsWith("ens:")).length, 1);
  });

  it("with no XDG_STATE_HOME the default is ~/.local/state/ens/refused.log", () => {
    const d = tmp("g1r");
    const home = path.join(d, "home");
    fs.mkdirSync(home);
    const r = ens(d, ["board"], { noDir: true, cwd: d, env: { HOME: home, XDG_STATE_HOME: undefined, ENS_REFUSED_LOG: undefined } });
    assert.equal(r.code, 3);
    assert.equal(lines(path.join(home, ".local", "state", "ens", "refused.log")).length, 1);
  });

  it("an existing ENS_DIR without a ledger is never written to; the line goes to the state dir", () => {
    const d = tmp("g1r");
    const empty = path.join(d, "empty");
    fs.mkdirSync(empty);
    const state = path.join(d, "state");
    const r = ens(empty, ["board"], { noInit: true, cwd: d, env: { HOME: path.join(d, "home"), XDG_STATE_HOME: state, ENS_REFUSED_LOG: undefined } });
    assert.equal(r.code, 3);
    assert.deepEqual(fs.readdirSync(empty), []);
    assert.equal(lines(path.join(state, "ens", "refused.log")).length, 1);
  });

  it("a relative ENS_REFUSED_LOG is ignored", () => {
    const d = tmp("g1r");
    const r = ens(d, ["board"], { noDir: true, cwd: d, env: { ENS_REFUSED_LOG: "rel.log", HOME: path.join(d, "nohome"), XDG_STATE_HOME: path.join(d, "state") } });
    assert.equal(r.code, 3);
    assert.equal(fs.existsSync(path.join(d, "rel.log")), false);
  });

  it("a symlinked log path: nothing written, exit still 3", () => {
    const d = tmp("g1r");
    const target = path.join(d, "target.txt");
    fs.writeFileSync(target, "keep\n");
    const log = path.join(d, "refused.log");
    fs.symlinkSync(target, log);
    const r = ens(d, ["board"], { noDir: true, cwd: d, env: { ENS_REFUSED_LOG: log } });
    assert.equal(r.code, 3);
    assert.equal(fs.readFileSync(target, "utf8"), "keep\n");
  });

  it("append with a long secret-looking payload logs only the verb and event name", () => {
    const d = tmp("g1r");
    const log = path.join(d, "refused.log");
    const secret = "sk-live-" + "S3cr3t".repeat(40);
    const r = ens(d, ["append", "TaskAdded", JSON.stringify({ task: "G1.T1", note: secret }), "--file", "/etc/hostname"], { noDir: true, cwd: d, env: { ENS_REFUSED_LOG: log } });
    assert.equal(r.code, 3);
    const raw = fs.readFileSync(log, "utf8");
    assert.ok(!raw.includes("S3cr3t") && !raw.includes("hostname") && !raw.includes("G1.T1"));
    assert.equal(JSON.parse(raw).cmd, "append TaskAdded");
    assert.ok(raw.trimEnd().length <= 200, `${raw.length} chars`);
  });

  it("a long cwd keeps the line within 200 characters", () => {
    const d = tmp("g1r");
    let deep = d;
    for (let i = 0; i < 12; i++) {
      deep = path.join(deep, "x".repeat(60));
      try { fs.mkdirSync(deep); } catch { break; }
    }
    const log = path.join(d, "refused.log");
    const r = ens(d, ["board"], { noDir: true, cwd: deep, env: { ENS_REFUSED_LOG: log } });
    assert.equal(r.code, 3);
    const raw = fs.readFileSync(log, "utf8");
    assert.ok(raw.trimEnd().length <= 200, `${raw.length} chars`);
    assert.equal(JSON.parse(raw).why, "unset");
  });

  it("a long ENS_DIR value is capped too", () => {
    const d = tmp("g1r");
    const log = path.join(d, "refused.log");
    const r = ens(d, ["board"], { noInit: true, cwd: d, env: { ENS_DIR: "/nonexistent/" + "y".repeat(3000), ENS_REFUSED_LOG: log } });
    assert.equal(r.code, 3);
    const raw = fs.readFileSync(log, "utf8");
    assert.ok(raw.trimEnd().length <= 200);
    assert.equal(JSON.parse(raw).why, "no-ledger");
  });

  it("a normal run writes no refusal line", () => {
    const d = tmp("g1r");
    const log = path.join(d, "refused.log");
    assert.equal(ens(d, ["init"], { env: { ENS_REFUSED_LOG: log } }).code, 0);
    assert.equal(ens(d, ["board"], { env: { ENS_REFUSED_LOG: log } }).code, 0);
    assert.equal(fs.existsSync(log), false);
  });
});
