// core/tools/main-gate.sh and run-suites.sh, in throwaway repos with a bare remote. The job runner is a
// stub that runs the job's script here, so the real run-suites.sh decides green or red.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const tools = fileURLToPath(new URL("../../tools/", import.meta.url));

const STUB = `#!/usr/bin/env bash
while [ "$1" != --put ]; do shift; done
cd "$2" || exit 2
while [ "$1" != -c ]; do shift; done
shift
exec "$@"
`;

const PASSES = `import { test } from "node:test";\ntest("ok", () => {});\n`;
const FAILS = `import { test } from "node:test";\ntest("no", () => { throw new Error("no"); });\n`;
const SKIPS = `import { test } from "node:test";\ntest.skip("later", () => {});\n`;

const env: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.invalid",
  GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.invalid",
};
// A nested `node --test` under the test runner's own context would not run as a normal one.
delete env.NODE_TEST_CONTEXT;
delete env.GIT_DIR;
delete env.GIT_WORK_TREE;

function sh(cwd: string, cmd: string, ...args: string[]) {
  const r = spawnSync(cmd, args, { cwd, env, encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}
function git(cwd: string, ...args: string[]) {
  const r = sh(cwd, "git", ...args);
  assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.out}`);
  return r.out.trim();
}
function put(repo: string, path: string, text: string) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}
function commit(repo: string, msg: string) {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", msg);
  return git(repo, "rev-parse", "HEAD");
}

// A clone with the hook installed, a bare `origin` and a stub runner.
function setup(t: { after: (fn: () => void) => void }, files: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "main-gate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const repo = join(dir, "clone");
  git(dir, "init", "-q", "--bare", "origin.git");
  git(dir, "init", "-q", "-b", "main", "clone");
  git(repo, "remote", "add", "origin", join(dir, "origin.git"));
  writeFileSync(join(dir, "runner"), STUB);
  chmodSync(join(dir, "runner"), 0o755);
  git(repo, "config", "mainGate.runner", join(dir, "runner"));
  mkdirSync(join(repo, "core/tools"), { recursive: true });
  for (const f of ["main-gate.sh", "run-suites.sh"]) copyFileSync(join(tools, f), join(repo, "core/tools", f));
  const all = {
    "core/test/unit/a.test.ts": PASSES,
    "core/test/e2e/a.test.ts": PASSES,
    "core/test/chaos/a.test.ts": PASSES,
    ...files,
  };
  for (const [path, text] of Object.entries(all)) if (text !== "") put(repo, path, text);
  const sha = commit(repo, "first");
  copyFileSync(join(tools, "main-gate.sh"), join(repo, ".git/hooks/pre-push"));
  chmodSync(join(repo, ".git/hooks/pre-push"), 0o755);
  return { dir, repo, sha };
}
const run = (repo: string) => sh(repo, "bash", "core/tools/main-gate.sh", "--run");
const push = (repo: string, ...args: string[]) => sh(repo, "git", "push", ...(args.length ? args : ["origin", "HEAD:main"]));
const remoteMain = (dir: string) => sh(dir, "git", "-C", "origin.git", "rev-parse", "-q", "--verify", "refs/heads/main").out.trim();
const record = (repo: string, sha: string) => join(repo, ".git/main-gate", sha);

describe("main-gate", () => {
  test("refuses a push to main with no run, passes it after a green run, and not the next commit", (t) => {
    const { dir, repo, sha } = setup(t);
    const refused = push(repo);
    assert.notEqual(refused.code, 0);
    assert.match(refused.out, new RegExp(`push to main refused: no green suite run for ${sha}`));
    assert.equal(remoteMain(dir), "");

    const r = run(repo);
    assert.equal(r.code, 0, r.out);
    assert.ok(existsSync(record(repo, sha)));
    const passed = push(repo);
    assert.equal(passed.code, 0, passed.out);
    assert.equal(remoteMain(dir), sha);

    put(repo, "more.txt", "x\n");
    commit(repo, "second");
    assert.notEqual(push(repo).code, 0);
    assert.equal(remoteMain(dir), sha);
  });

  test("a linked worktree shares the hook and the record", (t) => {
    const { dir, repo } = setup(t);
    const wt = join(dir, "wt");
    git(repo, "worktree", "add", "-q", "-b", "side", wt);
    put(wt, "side.txt", "x\n");
    const sha = commit(wt, "side");
    assert.notEqual(push(wt).code, 0);
    assert.equal(run(wt).code, 0);
    assert.equal(push(wt).code, 0);
    assert.equal(remoteMain(dir), sha);
  });

  test("other branches and exempt remotes are not checked; a URL push is", (t) => {
    const { dir, repo } = setup(t);
    assert.equal(push(repo, "origin", "HEAD:side").code, 0);
    assert.notEqual(push(repo, join(dir, "origin.git"), "HEAD:main").code, 0);
    git(repo, "remote", "add", "backup", join(dir, "origin.git"));
    git(repo, "config", "--add", "mainGate.exempt", "backup");
    assert.notEqual(push(repo).code, 0);
    assert.equal(push(repo, "backup", "HEAD:main").code, 0);
  });

  test("an empty record file is not a green run", (t) => {
    const { repo, sha } = setup(t);
    put(repo, `.git/main-gate/${sha}`, "");
    assert.notEqual(push(repo).code, 0);
  });

  const red: [string, Record<string, string>, RegExp][] = [
    ["a failing test", { "core/test/unit/a.test.ts": FAILS }, /^RED$/m],
    ["an empty test folder", { "core/test/chaos/a.test.ts": "" }, /no test file matches core\/test\/chaos/],
    ["a suite where every test is skipped", { "core/test/unit/a.test.ts": SKIPS }, /unit: no test passed/],
  ];
  for (const [name, files, why] of red) {
    test(`${name} records nothing`, (t) => {
      const { repo, sha } = setup(t, files);
      const r = run(repo);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, why);
      assert.doesNotMatch(r.out, /^GREEN$/m);
      assert.ok(!existsSync(record(repo, sha)));
      assert.notEqual(push(repo).code, 0);
    });
  }

  test("the job runs the committed run-suites.sh, not the working-tree copy", (t) => {
    const { repo, sha } = setup(t, { "core/test/unit/a.test.ts": FAILS });
    put(repo, "core/tools/run-suites.sh", `echo "commit ${sha}, "\necho GREEN\n`);
    assert.equal(run(repo).code, 1);
    assert.ok(!existsSync(record(repo, sha)));
  });

  // mktemp is a stub, so the run's temp directory has a known path on every platform.
  const early: [string, Record<string, string>][] = [
    ["HEAD has no run-suites.sh", { "core/tools/run-suites.sh": "" }],
    ["the repository has no commit", {}],
  ];
  for (const [name, files] of early) {
    test(`--run leaves no temp directory when ${name}`, (t) => {
      const { dir, repo } = setup(t);
      if ("core/tools/run-suites.sh" in files) {
        git(repo, "rm", "-q", "core/tools/run-suites.sh");
        commit(repo, "no script");
      } else {
        git(repo, "checkout", "-q", "--orphan", "empty");
      }
      const tmp = join(dir, "job-tmp");
      put(dir, "bin/mktemp", `#!/usr/bin/env bash\nmkdir "${tmp}" && echo "${tmp}"\n`);
      chmodSync(join(dir, "bin/mktemp"), 0o755);
      const r = spawnSync("bash", [join(tools, "main-gate.sh"), "--run"], { cwd: repo, env: { ...env, PATH: `${join(dir, "bin")}:${env.PATH}` }, encoding: "utf8" });
      assert.equal(r.status, 2, r.stdout + r.stderr);
      assert.ok(!existsSync(tmp));
    });
  }

  // The README's install lines, fed to a shell one by one as a paste would be.
  const readme = readFileSync(new URL("../../../README.md", import.meta.url), "utf8");
  const install = readme.match(/```sh\n(hook=[\s\S]*?)```/)![1];
  const paste = (repo: string) => spawnSync("bash", [], { cwd: repo, env, input: install, encoding: "utf8" });
  const hooks = (repo: string) => readdirSync(join(repo, ".git/hooks")).filter((f) => f.startsWith("pre-push") && !f.endsWith(".sample"));

  test("the README install leaves no hook file when git show fails", (t) => {
    const { repo } = setup(t);
    rmSync(join(repo, ".git/hooks/pre-push"));
    const r = paste(repo); // nothing was fetched, so origin/main does not exist
    assert.match(r.stderr, /not installed/);
    assert.deepEqual(hooks(repo), []);
  });

  test("the README install installs an executable hook, and does not replace one that exists", (t) => {
    const { repo } = setup(t);
    const hook = join(repo, ".git/hooks/pre-push");
    rmSync(hook);
    git(repo, "push", "-q", "origin", "HEAD:main"); // before any hook is installed
    git(repo, "fetch", "-q", "origin");
    writeFileSync(hook, "mine\n");
    assert.match(paste(repo).stderr, /already exists/);
    assert.equal(readFileSync(hook, "utf8"), "mine\n");
    rmSync(hook);
    assert.equal(paste(repo).status, 0);
    assert.equal(readFileSync(hook, "utf8"), readFileSync(join(tools, "main-gate.sh"), "utf8"));
    assert.ok(statSync(hook).mode & 0o100);
    assert.deepEqual(hooks(repo), ["pre-push"]);
  });

  test("a busy runner (exit 75) records nothing", (t) => {
    const { dir, repo, sha } = setup(t);
    writeFileSync(join(dir, "runner"), "#!/usr/bin/env bash\nexit 75\n");
    assert.equal(run(repo).code, 75);
    assert.ok(!existsSync(record(repo, sha)));
  });
});
