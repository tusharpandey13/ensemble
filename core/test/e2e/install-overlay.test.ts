// bootstrap/install.sh --overlay DIR and --check [--overlay DIR]: the overlay lands on top of the
// public files, the manifest records it, and --check reports drift against the tag plus the overlay.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { tmp } from "../helpers.ts";

const INSTALL = path.resolve(import.meta.dirname, "../../../bootstrap/install.sh");

function run(args: string[], cwd?: string) {
  const r = spawnSync("bash", [INSTALL, ...args], { encoding: "utf8", timeout: 60000, cwd });
  return { code: r.status, out: r.stdout ?? "", err: r.stderr ?? "" };
}
function write(root: string, rel: string, text: string, mode = 0o644) {
  const f = path.join(root, rel);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
  fs.chmodSync(f, mode);
}
const sha = (text: string) => crypto.createHash("sha256").update(text).digest("hex");

/** An overlay with one added tool (executable), one replaced public skill and one replaced core file. */
function makeOverlay() {
  const o = tmp("ovl");
  write(o, "ens-core/extra-tool.sh", "#!/bin/sh\necho extra\n", 0o755);
  write(o, "ens-worker/SKILL.md", "overlay worker skill\n");
  write(o, "ens-owner/SKILL.md", "overlay owner skill\n");
  return o;
}

describe("install.sh", () => {
  it("installs no ens-core skill file, and --check expects none", () => {
    const t = tmp("plain-target");
    const r = run(["--target", t]);
    assert.equal(r.code, 0, r.err);
    assert.equal(fs.existsSync(path.join(t, "ens-core/SKILL.md")), false);
    assert.equal(run(["--check", "--target", t]).code, 0);
  });
});

describe("install.sh --overlay", () => {
  it("adds files, replaces public files, keeps modes, writes the manifest", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    const r = run(["--target", t, "--overlay", o]);
    assert.equal(r.code, 0, r.err);
    assert.equal(fs.readFileSync(path.join(t, "ens-core/extra-tool.sh"), "utf8"), "#!/bin/sh\necho extra\n");
    assert.equal(fs.statSync(path.join(t, "ens-core/extra-tool.sh")).mode & 0o777, 0o755);
    assert.equal(fs.readFileSync(path.join(t, "ens-worker/SKILL.md"), "utf8"), "overlay worker skill\n");
    assert.equal(fs.readFileSync(path.join(t, "ens-owner/SKILL.md"), "utf8"), "overlay owner skill\n");
    assert.ok(fs.existsSync(path.join(t, "ens-lead/SKILL.md")), "public skills still installed");
    assert.equal(fs.statSync(path.join(t, "ens-core/ens")).mode & 0o111, 0o111, "public launcher stays executable");

    const lines = fs.readFileSync(path.join(t, "ens-core/OVERLAY"), "utf8").trimEnd().split("\n");
    assert.match(lines[0], /^# ens overlay manifest v1/);
    assert.deepEqual(lines.slice(1), [
      `${sha("#!/bin/sh\necho extra\n")} added ens-core/extra-tool.sh`,
      `${sha("overlay owner skill\n")} added ens-owner/SKILL.md`,
      `${sha("overlay worker skill\n")} replaced ens-worker/SKILL.md`,
    ]);
  });

  it("works together with the other flags", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    const r = run(["--target", t, "--overlay", o, "--changes-tool", "/abs/tool.mjs", "--changes-root", "/abs/root", "--ship-tool", "/abs/ship", "--changes-file", "/abs/file"]);
    assert.equal(r.code, 0, r.err);
    const cfg = JSON.parse(fs.readFileSync(path.join(t, "ens-core/ens.install.json"), "utf8"));
    assert.equal(cfg.changes_tool, "/abs/tool.mjs");
    assert.deepEqual(cfg.changes_roots, ["/abs/root"]);
    assert.equal(cfg.ship_tool, "/abs/ship");
    assert.equal(cfg.changes_file, "/abs/file");
    assert.ok(fs.existsSync(path.join(t, "ens-core/OVERLAY")));
    assert.equal(run(["--check", "--target", t, "--overlay", o]).code, 0, "ens.install.json is not drift");
  });

  it("refuses a bad overlay: missing dir, symlink, installer-owned files", () => {
    const t = tmp("ovl-target");
    assert.equal(run(["--target", t, "--overlay", path.join(t, "nope")]).code, 2);
    const o1 = tmp("ovl");
    fs.symlinkSync("/etc/hostname", path.join(o1, "link"));
    assert.equal(run(["--target", t, "--overlay", o1]).code, 2);
    const o2 = tmp("ovl");
    write(o2, "ens-core/ens.install.json", "{}");
    const r = run(["--target", t, "--overlay", o2]);
    assert.equal(r.code, 2);
    assert.match(r.err, /written by the installer/);
    assert.equal(fs.existsSync(path.join(t, "ens-core")), false, "nothing installed on refusal");
  });

  it("a reinstall without --overlay drops the manifest", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    assert.equal(run(["--target", t, "--overlay", o]).code, 0);
    assert.equal(run(["--target", t]).code, 0);
    assert.equal(fs.existsSync(path.join(t, "ens-core/OVERLAY")), false);
    assert.notEqual(fs.readFileSync(path.join(t, "ens-worker/SKILL.md"), "utf8"), "overlay worker skill\n");
    assert.equal(run(["--check", "--target", t]).code, 0);
  });
});

describe("install.sh --check with an overlay", () => {
  it("clean install: exit 0, including a replaced public file", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    assert.equal(run(["--target", t, "--overlay", o]).code, 0);
    const r = run(["--check", "--target", t, "--overlay", o]);
    assert.equal(r.code, 0, r.out + r.err);
  });

  it("a hand edit of an overlay-replaced file is drift, named", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    run(["--target", t, "--overlay", o]);
    fs.appendFileSync(path.join(t, "ens-worker/SKILL.md"), "hand edit\n");
    const r = run(["--check", "--target", t, "--overlay", o]);
    assert.equal(r.code, 1);
    assert.match(r.out, /ens-worker\/SKILL\.md/);
  });

  it("a hand edit of a public file not in the overlay is drift, named", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    run(["--target", t, "--overlay", o]);
    fs.appendFileSync(path.join(t, "ens-lead/SKILL.md"), "hand edit\n");
    const r = run(["--check", "--target", t, "--overlay", o]);
    assert.equal(r.code, 1);
    assert.match(r.out, /ens-lead\/SKILL\.md/);
  });

  it("a public file silently replaced by the overlay's content, with no overlay given, is drift", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    run(["--target", t, "--overlay", o]);
    const r = run(["--check", "--target", t]);
    assert.equal(r.code, 1);
    assert.match(r.out, /ens-worker\/SKILL\.md/);
  });

  it("a changed or removed overlay-added file, and a stray file, are drift", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    run(["--target", t, "--overlay", o]);
    fs.appendFileSync(path.join(t, "ens-core/extra-tool.sh"), "# edit\n");
    fs.rmSync(path.join(t, "ens-owner/SKILL.md"));
    write(t, "ens-core/stray.txt", "x");
    const r = run(["--check", "--target", t, "--overlay", o]);
    assert.equal(r.code, 1);
    assert.match(r.out, /extra-tool\.sh/);
    assert.match(r.out, /ens-owner/);
    assert.match(r.out, /stray\.txt/);
  });

  it("--check never changes the target", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    run(["--target", t, "--overlay", o]);
    run(["--check", "--target", t]);
    assert.ok(fs.existsSync(path.join(t, "ens-core/OVERLAY")));
  });
});

describe("install.sh overlay edge cases", () => {
  it("a file at the top of the overlay is refused, nothing installed", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    write(o, "stray.txt", "x");
    const r = run(["--target", t, "--overlay", o]);
    assert.equal(r.code, 2);
    assert.match(r.err, /inside a directory/);
    assert.equal(fs.existsSync(path.join(t, "ens-core")), false);
  });

  it("a file name with a newline is refused", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    write(o, "ens-core/a\nb.txt", "x");
    const r = run(["--target", t, "--overlay", o]);
    assert.equal(r.code, 2);
    assert.match(r.err, /newline/);
    assert.equal(fs.existsSync(path.join(t, "ens-core")), false);
  });

  it("--check reports a lost executable bit as drift, naming the file", () => {
    const t = tmp("ovl-target");
    const o = makeOverlay();
    assert.equal(run(["--target", t, "--overlay", o]).code, 0);
    fs.chmodSync(path.join(t, "ens-core/extra-tool.sh"), 0o644);
    const r = run(["--check", "--target", t, "--overlay", o]);
    assert.equal(r.code, 1);
    assert.match(r.out, /modes differ/);
    assert.match(r.out, /extra-tool\.sh/);
  });
});

describe("install.sh install config and paths", () => {
  it("a relative --target prints an absolute PATH line", () => {
    const base = tmp("rel-target");
    const r = run(["--target", "skills"], base);
    assert.equal(r.code, 0, r.err);
    const line = r.out.split("\n").find((l) => l.includes("export PATH="));
    assert.ok(line, r.out);
    assert.ok(line.includes(`"${fs.realpathSync(path.join(base, "skills/ens-core"))}:`), line);
    assert.ok(fs.existsSync(path.join(base, "skills/ens-core/ens")));
  });

  it("--ship-test is written as ship_test", () => {
    const t = tmp("ovl-target");
    const r = run(["--target", t, "--changes-tool", "/abs/tool.mjs", "--ship-test", "npm test -- --quiet"]);
    assert.equal(r.code, 0, r.err);
    const cfg = JSON.parse(fs.readFileSync(path.join(t, "ens-core/ens.install.json"), "utf8"));
    assert.equal(cfg.ship_test, "npm test -- --quiet");
  });

  it("--main-repo and --main-ref are written as main_repo and main_ref; a bad value is refused", () => {
    const t = tmp("ovl-target");
    const r = run(["--target", t, "--changes-tool", "/abs/tool.mjs", "--main-repo", "/abs/repo", "--main-ref", "release/1"]);
    assert.equal(r.code, 0, r.err);
    const cfg = JSON.parse(fs.readFileSync(path.join(t, "ens-core/ens.install.json"), "utf8"));
    assert.equal(cfg.main_repo, "/abs/repo");
    assert.equal(cfg.main_ref, "release/1");
    const t2 = tmp("ovl-target");
    for (const args of [["--main-repo", "rel/repo"], ["--main-repo", "/abs/a\nb"], ["--main-repo", "/abs/a\"b"], ["--main-ref", "-x"], ["--main-ref", "a b"], ["--main-ref", "a\nb"], ["--main-ref", "a\"b"]]) {
      assert.equal(run(["--target", t2, ...args]).code, 2, JSON.stringify(args));
    }
    assert.equal(fs.existsSync(path.join(t2, "ens-core")), false);
  });

  it("a control character, quote or backslash in a path or the test command is refused", () => {
    const t = tmp("ovl-target");
    for (const args of [["--changes-tool", "/abs/a\nb"], ["--ship-tool", "/abs/a\tb"], ["--changes-file", "/abs/a\"b"], ["--ship-test", "a\nb"], ["--ship-test", "a\\b"], ["--ship-test", ""]]) {
      const r = run(["--target", t, ...args]);
      assert.equal(r.code, 2, JSON.stringify(args));
    }
    assert.equal(fs.existsSync(path.join(t, "ens-core")), false);
  });
});

describe("install.sh reinstall over an install config", () => {
  const configOf = (t: string) => path.join(t, "ens-core/ens.install.json");
  const read = (t: string) => JSON.parse(fs.readFileSync(configOf(t), "utf8"));

  it("a first install writes the file as before", () => {
    const t = tmp("cfg-target");
    const r = run(["--target", t, "--ship-tool", "/abs/ship"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(fs.readFileSync(configOf(t), "utf8"), '{"changes_tool":"","changes_roots":[],"ship_tool":"/abs/ship"}\n');
  });

  it("one flag keeps max_workers, the earlier keys and unknown keys; a given key replaces the old value", () => {
    const t = tmp("cfg-target");
    assert.equal(run(["--target", t, "--changes-tool", "/abs/tool.mjs", "--changes-root", "/abs/root", "--ship-test", "npm test"]).code, 0);
    const before = { ...read(t), max_workers: 6, other: { list: [1] } };
    fs.writeFileSync(configOf(t), JSON.stringify(before, null, 2));
    const r = run(["--target", t, "--ship-tool", "/abs/ship"]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(read(t), { ...before, ship_tool: "/abs/ship" });
    assert.equal(run(["--target", t, "--changes-root", "/abs/other"]).code, 0);
    assert.deepEqual(read(t), { ...before, ship_tool: "/abs/ship", changes_roots: ["/abs/other"] });
  });

  it("a new config is written next to the old file and moved over it, never into it", () => {
    const t = tmp("cfg-target");
    assert.equal(run(["--target", t, "--ship-tool", "/abs/ship"]).code, 0);
    const old = fs.readFileSync(configOf(t), "utf8");
    fs.linkSync(configOf(t), path.join(t, "config-before")); // a second name for the old file
    assert.equal(run(["--target", t, "--ship-tool", "/abs/other"]).code, 0);
    assert.equal(read(t).ship_tool, "/abs/other");
    assert.equal(fs.readFileSync(path.join(t, "config-before"), "utf8"), old, "the old file was not truncated");
    assert.equal(fs.existsSync(path.join(t, "ens-core/.ens.install.json.new")), false);
  });

  it("a config that cannot be written fails the install and leaves the old file", () => {
    const t = tmp("cfg-target");
    assert.equal(run(["--target", t, "--ship-tool", "/abs/ship"]).code, 0);
    const old = fs.readFileSync(configOf(t), "utf8");
    fs.mkdirSync(path.join(t, "ens-core/.ens.install.json.new")); // blocks the write
    assert.notEqual(run(["--target", t, "--ship-tool", "/abs/other"]).code, 0);
    assert.equal(fs.readFileSync(configOf(t), "utf8"), old);
  });

  it("a file that is not a JSON object stops the install and is left as it is", () => {
    for (const broken of ['{"max_workers": 6', "[]", ""]) {
      const t = tmp("cfg-target");
      write(t, "ens-core/ens.install.json", broken);
      const r = run(["--target", t, "--ship-tool", "/abs/ship"]);
      assert.equal(r.code, 2, JSON.stringify(broken));
      assert.ok(r.err.includes(configOf(t)), r.err);
      assert.equal(fs.readFileSync(configOf(t), "utf8"), broken);
      assert.deepEqual(fs.readdirSync(path.join(t, "ens-core")), ["ens.install.json"], "nothing installed");
    }
  });
});

describe("install.sh without an overlay", () => {
  it("installs and checks clean as before", () => {
    const t = tmp("ovl-target");
    assert.equal(run(["--target", t]).code, 0);
    assert.equal(run(["--check", "--target", t]).code, 0);
    fs.appendFileSync(path.join(t, "ens-seat/SKILL.md"), "hand edit\n");
    const r = run(["--check", "--target", t]);
    assert.equal(r.code, 1);
    assert.match(r.out, /ens-seat/);
  });
});
