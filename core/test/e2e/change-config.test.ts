// `ens change` is configured by ens.install.json next to ens.ts, never by the caller's environment.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { ENS, ens, skip, tmp } from "../helpers.ts";
import { installConfig } from "../../src/change.ts";

const CORE = path.dirname(ENS);

/** A private copy of the CLI, so a test can put an ens.install.json beside its ens.ts. */
function copyInstall(config?: object): string {
  const root = tmp("chg-install");
  for (const f of ["ens", "ens.ts", "src"]) fs.cpSync(path.join(CORE, f), path.join(root, f), { recursive: true });
  if (config) fs.writeFileSync(path.join(root, "ens.install.json"), JSON.stringify(config));
  return root;
}
function run(root: string, dir: string, args: string[], env: Record<string, string> = {}) {
  const r = spawnSync("bash", [path.join(root, "ens"), ...args], { env: { ...process.env, ENS_DIR: dir, ...env }, encoding: "utf8", timeout: 60000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}

describe("ens change not configured", { skip }, () => {
  it("no install config: message on stderr, exit 3", () => {
    const d = tmp("chg");
    const r = ens(d, ["change", "check"], { env: { ENS_CHANGES_TOOL: undefined, ENS_CHANGES_ROOTS: undefined } });
    assert.equal(r.code, 3);
    assert.match(r.err, /ens change: not configured on this install/);
    assert.equal(r.out, "");
  });

  it("caller environment is ignored: ENS_CHANGES_TOOL and ENS_CHANGES_ROOTS set, still exit 3, tool not run", () => {
    const d = tmp("chg");
    const mark = path.join(d, "ran");
    const tool = path.join(d, "tool.mjs");
    fs.writeFileSync(tool, `import * as fs from "node:fs"; fs.writeFileSync(${JSON.stringify(mark)}, "x");\n`);
    const r = ens(d, ["change", "check"], { env: { ENS_CHANGES_TOOL: tool, ENS_CHANGES_ROOTS: d } });
    assert.equal(r.code, 3);
    assert.match(r.err, /not configured/);
    assert.equal(fs.existsSync(mark), false);
  });
});

describe("ens change configured by the install", { skip }, () => {
  it("config set: the tool named in ens.install.json runs", () => {
    const d = tmp("chg");
    const tool = path.join(d, "tool.mjs");
    fs.writeFileSync(tool, `console.log("tool:" + process.argv.slice(2).join(","));\n`);
    const root = copyInstall({ changes_tool: tool, changes_roots: [d] });
    const r = run(root, d, ["change", "check"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.trim(), "tool:check");
  });

  it("config set: the caller's ENS_CHANGES_TOOL does not replace it", () => {
    const d = tmp("chg");
    const good = path.join(d, "good.mjs");
    const evil = path.join(d, "evil.mjs");
    fs.writeFileSync(good, `console.log("good");\n`);
    fs.writeFileSync(evil, `console.log("evil");\n`);
    const root = copyInstall({ changes_tool: good, changes_roots: [d] });
    const r = run(root, d, ["change", "check"], { ENS_CHANGES_TOOL: evil, ENS_CHANGES_ROOTS: "/" });
    assert.equal(r.out.trim(), "good");
  });

  it("config set: only the config's roots count for add", () => {
    const d = tmp("chg");
    const other = tmp("chg-other");
    const tool = path.join(d, "tool.mjs");
    fs.writeFileSync(tool, `console.log("ok");\n`);
    const f = path.join(other, "rec.json");
    fs.writeFileSync(f, JSON.stringify({ kind: "record", ch: "CH-20990101-1" }));
    const root = copyInstall({ changes_tool: tool, changes_roots: [d] });
    const r = run(root, tmp("chg-cwd"), ["change", "add", f], { ENS_CHANGES_ROOTS: other });
    assert.equal(r.code, 2);
    assert.match(r.err, /path must be under/);
  });
});

const NONE = { tool: null, roots: [], releaseLedger: null, shipTool: null, changesFile: null, shipTest: null, mainRepo: null, mainRef: "main", mainCheck: "warn" };
describe("installConfig", () => {
  it("reads the five keys and drops non-absolute values", () => {
    const d = tmp("chg");
    const f = path.join(d, "ens.install.json");
    fs.writeFileSync(f, JSON.stringify({ changes_tool: "/opt/t.mjs", changes_roots: ["/a", "rel", 3, "/b"], release_ledger: "/l/ledger", ship_tool: "/opt/ship", changes_file: "/c/CHANGES" }));
    assert.deepEqual(installConfig(f), { tool: "/opt/t.mjs", roots: ["/a", "/b"], releaseLedger: "/l/ledger", shipTool: "/opt/ship", changesFile: "/c/CHANGES", shipTest: null, mainRepo: null, mainRef: "main", mainCheck: "warn" });
    fs.writeFileSync(f, JSON.stringify({ changes_tool: "t.mjs" }));
    assert.deepEqual(installConfig(f), NONE);
  });
  it("absent or unreadable file: nothing configured", () => {
    const d = tmp("chg");
    assert.deepEqual(installConfig(path.join(d, "none.json")), NONE);
    fs.writeFileSync(path.join(d, "bad.json"), "{not json");
    assert.deepEqual(installConfig(path.join(d, "bad.json")), NONE);
  });
});
