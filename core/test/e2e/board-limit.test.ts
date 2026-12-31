// `max_workers` in ens.install.json next to ens.ts: the board shows it on RUNNING, and a bad value warns once.
import "../tz.ts";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { ENS, L, LEAD, skip, tmp, withLedger } from "../helpers.ts";
import { hostLimit, installConfig } from "../../src/change.ts";

const CORE = path.dirname(ENS);
const WARNING = /max_workers in ens\.install\.json is not a whole number of at least 1; ignored/g;

/** A private copy of the CLI, so a test can put an ens.install.json beside its ens.ts. */
function copyInstall(config?: object): string {
  const root = tmp("limit-install");
  for (const f of ["ens", "ens.ts", "src"]) fs.cpSync(path.join(CORE, f), path.join(root, f), { recursive: true });
  if (config) fs.writeFileSync(path.join(root, "ens.install.json"), JSON.stringify(config));
  return root;
}
function run(root: string, dir: string, args: string[]) {
  const r = spawnSync("bash", [path.join(root, "ens"), ...args], { env: { ...process.env, ENS_DIR: dir }, encoding: "utf8", timeout: 60000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
const ledger = () => withLedger([L(3, "TaskStarted", { task: "G1.A", run: "r1", agent: "w" }), LEAD(2, "CmdGoal", { text: "a sample ask" })]);

describe("hostLimit", () => {
  const file = (body: string) => {
    const f = path.join(tmp("limit"), "ens.install.json");
    fs.writeFileSync(f, body);
    return f;
  };
  it("takes a whole number of at least 1; an absent key or file is no limit; other values are bad", () => {
    assert.deepEqual(hostLimit(file('{"max_workers":6}')), { max: 6, bad: false });
    assert.deepEqual(hostLimit(file("{}")), { max: null, bad: false });
    assert.deepEqual(hostLimit(file("not json")), { max: null, bad: false });
    assert.deepEqual(hostLimit(path.join(tmp("limit"), "none.json")), { max: null, bad: false });
    for (const v of ["0", "-1", "1.5", '"6"', "null", "true"]) assert.deepEqual(hostLimit(file(`{"max_workers":${v}}`)), { max: null, bad: true }, v);
  });
  it("the key does not disturb the other install settings", () => {
    assert.equal(installConfig(file('{"max_workers":6,"changes_tool":"/opt/t.mjs"}')).tool, "/opt/t.mjs");
  });
});

describe("board with an install limit", { skip }, () => {
  it("shows the limit on RUNNING and the asked goal under GOALS, in the output and in BOARD.md", () => {
    const root = copyInstall({ max_workers: 6 });
    const d = ledger();
    const r = run(root, d, ["board"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /## RUNNING 1 of 6\n\n- G1\.A\/r1 · running 3 min\n/);
    assert.match(r.out, /## GOALS\n\n- \*\*a sample ask\*\* · asked, not accepted · 2 min ago · for backend to accept\n/);
    assert.equal(run(root, d, ["append", "Note", '{"kind":"k"}']).code, 0);
    assert.match(fs.readFileSync(path.join(d, "BOARD.md"), "utf8"), /## RUNNING 1 of 6\n/);
  });

  it("without the key RUNNING is unchanged and nothing is said", () => {
    const r = run(copyInstall(), ledger(), ["board"]);
    assert.match(r.out, /## RUNNING\n\n- G1\.A\/r1/);
    assert.doesNotMatch(r.err, /max_workers/);
  });

  it("an invalid value is ignored with one warning", () => {
    const r = run(copyInstall({ max_workers: "six" }), ledger(), ["board"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /## RUNNING\n\n- G1\.A\/r1/);
    assert.equal(r.err.match(WARNING)?.length, 1, r.err);
  });
});
