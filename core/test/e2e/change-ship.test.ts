// `ens change ship`: arguments and the go route are checked by ens, the install's ship tool does the work.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { ENS, skip, tmp } from "../helpers.ts";

const CORE = path.dirname(ENS);
const CH = "CH-20990101-1";
const SHA = "a".repeat(40);
const OTHER = "b".repeat(40);

function setup(opts: { record?: boolean; go?: string | null; exit?: number; config?: boolean } = {}) {
  const d = tmp("ship");
  const root = path.join(d, "install");
  fs.mkdirSync(root);
  for (const f of ["ens", "ens.ts", "src"]) fs.cpSync(path.join(CORE, f), path.join(root, f), { recursive: true });
  const changes = path.join(d, "CHANGES.jsonl");
  const rows: object[] = [];
  if (opts.record !== false) rows.push({ kind: "record", id: CH });
  if (opts.go !== null && opts.go !== undefined) rows.push({ kind: "go", id: CH, sha: opts.go });
  fs.writeFileSync(changes, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  const tool = path.join(d, "ship-tool.sh");
  fs.writeFileSync(tool, `#!/bin/sh\necho '{"args":"'"$*"'","hook":"'"$NODE_OPTIONS$ENS_CHANGES_TOOL"'"}'\nexit ${opts.exit ?? 0}\n`, { mode: 0o755 });
  if (opts.config !== false) fs.writeFileSync(path.join(root, "ens.install.json"), JSON.stringify({ ship_tool: tool, changes_file: changes }));
  return { d, root };
}
function run(s: { d: string; root: string }, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync("bash", [path.join(s.root, "ens"), "change", "ship", ...args], { env: { ...process.env, ENS_DIR: s.d, ...env }, encoding: "utf8", timeout: 60000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("ens change ship", { skip }, () => {
  it("merge with a record and a go for the sha: the tool runs with exactly those args, stdout passes through", () => {
    const s = setup({ go: SHA });
    const r = run(setup({ go: SHA }), ["merge", CH, "feat/x", SHA]);
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out).args, `merge ${CH} feat/x ${SHA}`);
  });

  it("the install's ship_test is passed as --test; a caller's --test is refused", () => {
    const s = setup({ go: SHA });
    const cfg = path.join(s.root, "ens.install.json");
    fs.writeFileSync(cfg, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfg, "utf8")), ship_test: "npm test" }));
    const r = run(s, ["merge", CH, "feat/x", SHA]);
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out).args, `merge ${CH} feat/x ${SHA} --test npm test`);
    const x = run(s, ["merge", CH, "feat/x", SHA, "--test", "id"]);
    assert.equal(x.code, 2);
    assert.equal(x.out, "");
  });

  it("revert needs the record and a go line for that sha", () => {
    const r = run(setup({ go: SHA }), ["revert", CH, SHA]);
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out).args, `revert ${CH} ${SHA}`);
    const n = run(setup({ go: null }), ["revert", CH, SHA]);
    assert.equal(n.code, 3);
    assert.match(n.err, /no go line/);
    assert.equal(n.out, "");
    assert.equal(run(setup({ go: OTHER }), ["revert", CH, SHA]).code, 3);
  });

  it("the caller's NODE_OPTIONS and ENS_CHANGES_TOOL do not reach the tool", () => {
    const s = setup({ go: SHA });
    const r = run(s, ["merge", CH, "b", SHA], { NODE_OPTIONS: "--no-warnings", ENS_CHANGES_TOOL: "/x" });
    assert.equal(JSON.parse(r.out).hook, "");
  });

  for (const code of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
    it(`the tool's exit code ${code} is passed through`, () => {
      const s = setup({ go: SHA, exit: code });
      const r = run(s, ["merge", CH, "b", SHA]);
      assert.equal(r.code, code);
      assert.equal(JSON.parse(r.out).args.startsWith("merge"), true);
    });
  }

  it("no record line: exit 3, tool not run", () => {
    const s = setup({ record: false, go: SHA });
    const r = run(s, ["merge", CH, "b", SHA]);
    assert.equal(r.code, 3);
    assert.match(r.err, /no record line/);
    assert.equal(r.out, "");
  });

  it("no go line for merge: exit 3", () => {
    const r = run(setup({ go: null }), ["merge", CH, "b", SHA]);
    assert.equal(r.code, 3);
    assert.match(r.err, /no go line/);
  });

  it("go line for another sha: exit 3", () => {
    const r = run(setup({ go: OTHER }), ["merge", CH, "b", SHA]);
    assert.equal(r.code, 3);
    assert.match(r.err, /no go line/);
  });

  it("bad arguments: exit 2, tool not run", () => {
    const s = setup({ go: SHA });
    for (const args of [
      [], ["push"], ["merge", CH, "b"], ["merge", "CH-bad", "b", SHA], ["merge", CH, "b", "abc"], ["merge", CH, "b", SHA.toUpperCase()],
      ["merge", CH, "-rf", SHA], ["merge", CH, "b", SHA, "--force"], ["merge", CH, "b", SHA, "--test", "x"], ["merge", CH, "b", SHA, "--test"], ["revert", CH], ["revert", CH, SHA, "extra"],
    ]) {
      const r = run(s, args);
      assert.equal(r.code, 2, JSON.stringify(args));
      assert.equal(r.out, "");
    }
  });

  it("no ship_tool configured: exit 3, not configured", () => {
    const r = run(setup({ go: SHA, config: false }), ["merge", CH, "b", SHA]);
    assert.equal(r.code, 3);
    assert.match(r.err, /not configured.*ship_tool/);
  });

  it("ship_tool without changes_file: exit 3, not configured", () => {
    const s = setup({ go: SHA, config: false });
    fs.writeFileSync(path.join(s.root, "ens.install.json"), JSON.stringify({ ship_tool: path.join(s.d, "ship-tool.sh") }));
    const r = run(s, ["merge", CH, "b", SHA]);
    assert.equal(r.code, 3);
    assert.match(r.err, /not configured.*changes_file/);
  });
});
