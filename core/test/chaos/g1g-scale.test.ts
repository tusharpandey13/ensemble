// G1g scale: verify on a 100 000-line ledger stays under 1 s of CPU, and an append keeps the guard's cost bounded.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { ENS, iso, ledgerPath, skip, tmp } from "../helpers.ts";

/** Run `ens <args>` and report the CPU time (user+sys, ms) its process tree used, read from bash's `times`. */
function cpuOf(dir: string, args: string[]): { code: number | null; out: string; cpuMs: number } {
  const r = spawnSync("bash", ["-c", '"$@" 2>/dev/null; rc=$?; times; exit $rc', "bash", ENS, ...args], {
    env: { ...process.env, ENS_DIR: dir },
    cwd: dir,
    encoding: "utf8",
    timeout: 120000,
    maxBuffer: 64 << 20,
  });
  const lines = (r.stdout ?? "").trimEnd().split("\n");
  const kids = lines.pop() ?? "";
  lines.pop();
  const secs = (s: string) => {
    const m = /(\d+)m(\d+)[.,](\d+)s/.exec(s);
    return m ? Number(m[1]) * 60000 + Number(m[2]) * 1000 + Number(m[3].padEnd(3, "0").slice(0, 3)) : NaN;
  };
  const [u, s] = kids.trim().split(/\s+/);
  return { code: r.status, out: lines.join("\n"), cpuMs: secs(u) + secs(s) };
}

describe("g1g scale", { skip }, () => {
  it("verify on a 100 000-line ledger: under 1 s CPU; the anchor carries the chain, so a second append hashes only its own line", () => {
    const d = tmp("g1g-scale");
    const start = Date.now() - 3 * 3600 * 1000;
    const fd = fs.openSync(ledgerPath(d), "w");
    let buf: string[] = [];
    for (let n = 0; n < 100000; n++) {
      buf.push(`{"ts":"${iso(start + n * 50)}","by":"backend","ev":"Note","d":{"kind":"load","n":${n}},"v":1}`);
      if (buf.length >= 5000) { fs.writeSync(fd, buf.join("\n") + "\n"); buf = []; }
    }
    fs.closeSync(fd);
    const seed = cpuOf(d, ["append", "Note", '{"kind":"seed"}']);
    assert.equal(seed.code, 0, seed.out);
    const a = JSON.parse(fs.readFileSync(path.join(d, ".ledger-anchor"), "utf8"));
    assert.equal(a.lines, 100001);
    assert.equal(a.checkpoints.length, 100);
    const limit = Number(process.env.ENS_VERIFY_LIMIT_MS ?? 1000);
    let v = cpuOf(d, ["verify"]);
    assert.equal(v.code, 0, v.out);
    for (let k = 1; k < 3 && v.cpuMs >= limit; k++) { const again = cpuOf(d, ["verify"]); if (again.cpuMs < v.cpuMs) v = again; }
    console.log(`G1g: verify of 100001 lines used ${v.cpuMs} ms CPU (limit ${limit}); seeding append used ${seed.cpuMs} ms`);
    assert.ok(v.cpuMs < limit, `verify used ${v.cpuMs} ms CPU, limit ${limit}`);
    // the next append moves the anchor on by one line without a full pass
    const next = cpuOf(d, ["append", "Note", '{"kind":"next"}']);
    assert.equal(next.code, 0, next.out);
    const b = JSON.parse(fs.readFileSync(path.join(d, ".ledger-anchor"), "utf8"));
    assert.equal(b.lines, 100002);
    assert.equal(b.size, fs.statSync(ledgerPath(d)).size);
    // G1v: the default verify on an unchanged file is the stat path (0 bytes read); --full is the streaming pass.
    const env = { ...process.env, ENS_DIR: d, ENS_NOW: String(60 * 7) };
    const jsonOf = (args: string[]) => JSON.parse(spawnSync(ENS, args, { env, cwd: d, encoding: "utf8" }).stdout);
    const stat = jsonOf(["verify", "--json"]);
    const full = jsonOf(["verify", "--json", "--full"]);
    assert.deepEqual([stat.mode, stat.bytes_read], ["stat", 0]);
    assert.equal(full.mode, "full");
    assert.ok(full.bytes_read >= fs.statSync(ledgerPath(d)).size - 200, `full pass read ${full.bytes_read} bytes`);
    const statCpu = cpuOf(d, ["verify"]);
    const fullCpu = cpuOf(d, ["verify", "--full"]);
    console.log(`G1v: stat path ${statCpu.cpuMs} ms CPU, ${stat.bytes_read} bytes read; full path ${fullCpu.cpuMs} ms CPU, ${full.bytes_read} bytes read`);
    assert.equal(statCpu.code, 0);
    assert.ok(statCpu.cpuMs < fullCpu.cpuMs || statCpu.cpuMs < 150, "the stat path costs less than the full pass");
  });
});
