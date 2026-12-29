// bootstrap/drift-check.sh: one JSON line, exit 0 clean / 1 drift / 2 usage, and the target is never written.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { tmp } from "../helpers.ts";

const BOOT = path.resolve(import.meta.dirname, "../../../bootstrap");
const REPO = path.resolve(BOOT, "..");

function sh(script: string, args: string[]) {
  const r = spawnSync("bash", [path.join(BOOT, script), ...args], { encoding: "utf8", timeout: 120000 });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function install(target: string, overlay?: string) {
  const r = sh("install.sh", ["--target", target, ...(overlay ? ["--overlay", overlay] : [])]);
  assert.equal(r.code, 0, r.err);
}
const drift = (target: string, extra: string[] = []) => sh("drift-check.sh", ["--target", target, "--ref", "HEAD", ...extra]);

/** Every file under root: path, mode and content hash. */
function snapshot(root: string): string {
  const rows: string[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else rows.push(`${path.relative(root, f)} ${fs.statSync(f).mode & 0o777} ${crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex")}`);
    }
  };
  walk(root);
  return rows.join("\n");
}
function json(r: { out: string }) {
  const lines = r.out.trimEnd().split("\n");
  assert.equal(lines.length, 1, "exactly one line on stdout");
  return JSON.parse(lines[0]);
}

describe("drift-check.sh", () => {
  it("a clean install gives drift false", () => {
    const t = tmp("dc");
    install(t);
    const r = drift(t);
    assert.equal(r.code, 0, r.err);
    const j = json(r);
    assert.equal(j.drift, false);
    assert.equal(j.count, 0);
    assert.deepEqual(j.files, []);
    assert.equal(j.target, t);
    assert.equal(j.ref, "HEAD");
    assert.equal(j.overlay, null);
    assert.match(j.ts, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  });

  it("other skills in the target are ignored", () => {
    const t = tmp("dc");
    install(t);
    fs.mkdirSync(path.join(t, "other-skill"));
    fs.writeFileSync(path.join(t, "other-skill/SKILL.md"), "not ours\n");
    assert.equal(drift(t).code, 0);
  });

  it("a changed byte is drift and names the path", () => {
    const t = tmp("dc");
    install(t);
    fs.appendFileSync(path.join(t, "ens-worker/SKILL.md"), "x");
    const r = drift(t);
    assert.equal(r.code, 1);
    const j = json(r);
    assert.equal(j.drift, true);
    assert.deepEqual(j.files, ["ens-worker/SKILL.md"]);
    assert.equal(j.count, 1);
    assert.match(r.err, /ens-worker\/SKILL\.md/);
  });

  it("a changed mode is drift and names the path", () => {
    const t = tmp("dc");
    install(t);
    fs.chmodSync(path.join(t, "ens-core/ens"), 0o644);
    const r = drift(t);
    assert.equal(r.code, 1);
    assert.deepEqual(json(r).files, ["ens-core/ens"]);
  });

  it("an extra file is drift and names the path", () => {
    const t = tmp("dc");
    install(t);
    fs.writeFileSync(path.join(t, "ens-lead/extra.txt"), "hi\n");
    const r = drift(t);
    assert.equal(r.code, 1);
    assert.deepEqual(json(r).files, ["ens-lead/extra.txt"]);
  });

  it("a missing file is drift and names the path", () => {
    const t = tmp("dc");
    install(t);
    fs.unlinkSync(path.join(t, "ens-seat/SKILL.md"));
    const r = drift(t);
    assert.equal(r.code, 1);
    assert.deepEqual(json(r).files, ["ens-seat/SKILL.md"]);
  });

  it("an overlay install is clean with the overlay and drifts without it", () => {
    const t = tmp("dc");
    const o = tmp("dc-ovl");
    fs.mkdirSync(path.join(o, "ens-core"), { recursive: true });
    fs.writeFileSync(path.join(o, "ens-core/extra-tool.sh"), "#!/bin/sh\necho extra\n");
    fs.chmodSync(path.join(o, "ens-core/extra-tool.sh"), 0o755);
    install(t, o);
    const ok = drift(t, ["--overlay", o]);
    assert.equal(ok.code, 0, ok.err);
    assert.equal(json(ok).overlay, o);
    const bad = drift(t);
    assert.equal(bad.code, 1);
    assert.deepEqual(json(bad).files, ["ens-core/OVERLAY", "ens-core/extra-tool.sh"]);
  });

  it("lists at most 50 paths but counts all of them", () => {
    const t = tmp("dc");
    install(t);
    for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(t, "ens-lead", `extra-${String(i).padStart(2, "0")}.txt`), "x");
    const r = drift(t);
    assert.equal(r.code, 1);
    const j = json(r);
    assert.equal(j.count, 60);
    assert.equal(j.files.length, 50);
  });

  it("never writes to the target", () => {
    const t = tmp("dc");
    install(t);
    fs.appendFileSync(path.join(t, "ens-worker/SKILL.md"), "x");
    fs.writeFileSync(path.join(t, "ens-lead/extra.txt"), "hi\n");
    const before = snapshot(t);
    assert.equal(drift(t).code, 1);
    assert.equal(snapshot(t), before);
  });

  it("bad arguments exit 2 with nothing on stdout", () => {
    const t = tmp("dc");
    install(t);
    const cases: string[][] = [
      [],
      ["--target"],
      ["--target", path.join(t, "missing")],
      ["--target", t, "--bogus"],
      ["--target", t, "--overlay", path.join(t, "missing")],
      ["--target", t, "--ref", "no-such-ref-xyz"],
      ["--target", t, "--ref", "-bad"],
      ["--target", t, "--repo", path.join(t, "missing")],
    ];
    for (const a of cases) {
      const r = sh("drift-check.sh", a);
      assert.equal(r.code, 2, `${a.join(" ")}: ${r.err}`);
      assert.equal(r.out, "", a.join(" "));
    }
  });

  it("a bad ref is exit 2 with no JSON line", () => {
    const t = tmp("dc");
    install(t);
    const r = drift(t, ["--ref", "no-such-ref-xyz"]);
    assert.equal(r.code, 2, r.err);
    assert.equal(r.out, "");
    assert.match(r.err, /ref not found/);
  });

  it("an unexpected failure (no usable temp directory) is exit 2, never 1", () => {
    const t = tmp("dc");
    install(t);
    const r = spawnSync("bash", [path.join(BOOT, "drift-check.sh"), "--target", t, "--ref", "HEAD"], { encoding: "utf8", timeout: 120000, env: { ...process.env, TMPDIR: path.join(t, "no-such-dir") } });
    assert.equal(r.status, 2, r.stderr);
    assert.equal(r.stdout, "");
  });
});
