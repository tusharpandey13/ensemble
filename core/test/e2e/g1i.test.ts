// G1i: the ledger anchor must never be versioned: init writes the ignore lines, verify and check warn when they are missing.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";
import { L, check, ens, skip, tmp, writeLedger } from "../helpers.ts";

const gi = (d: string) => path.join(d, ".gitignore");
const gitDir = (label: string) => { const d = tmp(label); fs.mkdirSync(path.join(d, ".git")); return d; };
/** A git work tree with the ENS_DIR one folder below its root. */
const nested = () => { const top = gitDir("g1i-top"); const d = path.join(top, "sub"); fs.mkdirSync(d); return { top, d }; };

describe("g1i the anchor stays out of git", { skip }, () => {
  it("init in a git work tree creates the ignore lines and says so on stderr", () => {
    const d = gitDir("g1i");
    const r = ens(d, ["init"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /\.gitignore/);
    const lines = fs.readFileSync(gi(d), "utf8").split("\n");
    assert.ok(lines.includes(".ledger-anchor"));
    assert.ok(lines.includes(".ledger-anchor.*"));
  });

  it("a second init does not duplicate the lines", () => {
    const d = gitDir("g1i");
    ens(d, ["init"]);
    const first = fs.readFileSync(gi(d), "utf8");
    const r = ens(d, ["init"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(fs.readFileSync(gi(d), "utf8"), first);
    assert.doesNotMatch(r.err, /\.gitignore/);
  });

  it("init appends to an existing .gitignore and keeps its lines", () => {
    const d = gitDir("g1i");
    fs.writeFileSync(gi(d), "BOARD.md");
    assert.equal(ens(d, ["init"]).code, 0);
    const lines = fs.readFileSync(gi(d), "utf8").split("\n");
    assert.deepEqual(lines.slice(0, 3), ["BOARD.md", ".ledger-anchor", ".ledger-anchor.*"]);
  });

  it("init outside a git work tree writes no .gitignore", () => {
    const d = tmp("g1i");
    const r = ens(d, ["init"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(fs.existsSync(gi(d)), false);
  });

  it("verify and check warn when the anchor is not ignored, and keep their exit codes", () => {
    const d = gitDir("g1i");
    writeLedger(d, [L(5, "GoalAdded", { goal: "G1" })]);
    const v = ens(d, ["verify"]);
    assert.equal(v.code, 0, v.err);
    assert.match(v.err, /anchor-not-ignored/);
    assert.match(v.err, /\.ledger-anchor/);
    const c = check(d);
    assert.notEqual(c.code, 3, c.err);
    assert.match(c.err, /anchor-not-ignored/);
    assert.doesNotMatch(c.out, /anchor-not-ignored/);
  });

  it("verify and check stay quiet when the anchor is ignored, here or in a parent .gitignore", () => {
    const d = gitDir("g1i");
    assert.equal(ens(d, ["init"]).code, 0);
    assert.doesNotMatch(ens(d, ["verify"]).err, /anchor-not-ignored/);
    assert.doesNotMatch(check(d).err, /anchor-not-ignored/);
    for (const rule of [".ledger-anchor*", "/.ledger-anchor"]) {
      const { top, d: sub } = nested();
      fs.writeFileSync(gi(top), `${rule}\n`);
      assert.equal(ens(sub, ["init"], {}).code, 0);
      fs.writeFileSync(gi(sub), "");
      assert.doesNotMatch(ens(sub, ["verify"]).err, /anchor-not-ignored/, rule);
      assert.doesNotMatch(check(sub).err, /anchor-not-ignored/, rule);
    }
  });

  it("verify and check say nothing outside a git work tree", () => {
    const d = tmp("g1i");
    assert.equal(ens(d, ["init"]).code, 0);
    assert.doesNotMatch(ens(d, ["verify"]).err, /anchor-not-ignored/);
    assert.doesNotMatch(check(d).err, /anchor-not-ignored/);
  });
});
