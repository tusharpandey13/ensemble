import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { criticMismatch, parseCriticLine } from "./critic.ts";
import { LedgerError, readConfig, reviewRecordingMode } from "./ledger.ts";
import type { PrioMode } from "./ledger.ts";

/** `ens change alloc <to> | add <json> | note <file> | go <json> | ship merge|revert ... | check`: a fixed, argv-only front for the changes tool. */
/** The tool path, the allowed roots, the release ledger, the ship tool, the ship test command and the changes file come from `ens.install.json` beside ens.ts, written by the install. The caller's environment never sets them, except that a matched ENS_CHANGES + ENS_LEDGER pair pointing away from the live changes file redirects `add`, `go` and `check` to copies (a shadow run). */
export const INSTALL_CONFIG = fileURLToPath(new URL("../ens.install.json", import.meta.url));
export type InstallConfig = { tool: string | null; roots: string[]; releaseLedger: string | null; shipTool: string | null; changesFile: string | null; shipTest: string | null; mainRepo: string | null; mainRef: string; mainCheck: "warn" | "enforce" };
const REF_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]{0,127}$/;
function installJson(file: string): Record<string, unknown> {
  try { const x = JSON.parse(fs.readFileSync(file, "utf8")); if (x && typeof x === "object" && !Array.isArray(x)) return x; } catch { /* absent or unreadable: not configured */ }
  return {};
}
/** `max_workers`: the host's limit on running workers, a whole number of at least 1. `bad` says the key is there with any other value. */
export function hostLimit(file: string = INSTALL_CONFIG): { max: number | null; bad: boolean } {
  const v = installJson(file).max_workers;
  const ok = typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
  return { max: ok ? v : null, bad: v !== undefined && !ok };
}
export function installConfig(file: string = INSTALL_CONFIG): InstallConfig {
  const j = installJson(file);
  const abs = (v: unknown): string | null => (typeof v === "string" && path.isAbsolute(v) ? v : null);
  return { tool: abs(j.changes_tool), roots: Array.isArray(j.changes_roots) ? j.changes_roots.filter((x): x is string => typeof x === "string" && path.isAbsolute(x)) : [], releaseLedger: abs(j.release_ledger), shipTool: abs(j.ship_tool), changesFile: abs(j.changes_file), shipTest: typeof j.ship_test === "string" && j.ship_test !== "" && !/[\0\r\n]/.test(j.ship_test) ? j.ship_test : null, mainRepo: abs(j.main_repo), mainRef: typeof j.main_ref === "string" && REF_RE.test(j.main_ref) ? j.main_ref : "main", mainCheck: j.main_repo_check === "enforce" ? "enforce" : "warn" };
}
export const changesTool = (cfg: InstallConfig = installConfig()): string | null => cfg.tool;
export const changesRoots = (cfg: InstallConfig = installConfig()): string[] => cfg.roots;
export const notConfigured = (key: string, flag: string, verb = "ens change") => `${verb}: not configured on this install (no ${key} in ens.install.json next to ens.ts; run install.sh ${flag} <path>)`;
export const NOT_CONFIGURED = "ens change: not configured on this install (no changes_tool in ens.install.json next to ens.ts; run install.sh --changes-tool <path>)";
// Agent scratchpad: /tmp/claude-<uid>/<project>/<session>/scratchpad
const SCRATCH = /^\/tmp\/claude-\d+\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/scratchpad$/;
const CH_RE = /^CH-\d{8}-\d+$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const SWITCHED_RE = /^[0-9a-f]{7,40}$/;
const TO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const GO_FIELDS = ["owner_ref", "owner_verbatim", "owner_words", "window", "owner_window", "go"];
/** The only fields `ens change go` copies from the input go object (the fields go lines in the changes record carry). Any other field is refused. */
export const GO_LINE_FIELDS: readonly string[] = ["kind", "id", "by", "ts", "sha", "commit", "scope", "evidence", "owner_ref", "owner_verbatim", "owner_words", "window", "finding_ids", "harm_fix", "note", "text", "critic", "condition", "verdict"];
/** The only kinds a backend writes with `add`. go, declined, reviewed, reverted, and stage "shipped" are refused. */
const ADD_KINDS = ["record", "switched", "status"];
/** Variables the caller must not steer the changes tool with. */
const SCRUB = ["ENS_CHANGES", "ENS_LEDGER", "ENS_ALLOCATED", "ENS_INBOX", "ENS_SHIP_WINDOW", "ENS_FINDINGS", "ENS_METRICS", "ENS_CHANGE_MJS", "ENS_CHANGES_TOOL", "ENS_CHANGES_ROOTS", "NODE_OPTIONS", "SHIP_LIVE", "SHIP_CHANGES", "SHIP_WORK", "SHIP_ENS", "SHIP_ENS_DIR"];

export class ChangeRefused extends Error {}
/** The changes record has no record or go line the route needs: exit 3, as the ship tool does. */
class ChangeNoRoute extends ChangeRefused {}

export const CHANGE_USAGE = "usage: ens change alloc <to> | add <abs-json-path> | note <abs-file-path> | go <abs-json-path> | ship merge CH-ID BRANCH SHA | ship revert CH-ID SHA | check";

const real = (p: string): string | null => { try { return fs.realpathSync(p); } catch { return null; } };

/** An absolute, normalized path under one of the install config's changes_roots, an agent scratchpad dir, or ENS_DIR when ENS_DIR itself resolves under one of those roots (N2). Symlinks resolved. `roots` is a test parameter. */
export function checkPath(p: string, env: NodeJS.ProcessEnv = process.env, roots0: string[] = changesRoots()): string {
  if (!path.isAbsolute(p)) throw new ChangeRefused(`path must be absolute: ${JSON.stringify(p)}`);
  if (p !== path.normalize(p) || p.split("/").includes("..")) throw new ChangeRefused(`path must be normalized, no '..': ${JSON.stringify(p)}`);
  const r = real(p);
  if (r === null) throw new ChangeRefused(`no such file: ${JSON.stringify(p)}`);
  const ok = roots0.map((x) => real(x) ?? x);
  const roots = [...ok];
  if (env.ENS_DIR) {
    const d = real(env.ENS_DIR);
    if (d && ok.some((o) => d === o || d.startsWith(o + "/"))) roots.push(d);
  }
  const under = (x: string) => r === x || r.startsWith(x.endsWith("/") ? x : x + "/");
  const scratch = SCRATCH.test(r.split("/").slice(0, 6).join("/"));
  if (!roots.some(under) && !scratch) throw new ChangeRefused(`path must be under ${roots0.join(":") || "(no changes_roots in ens.install.json)"}, an agent scratchpad dir, or a valid ENS_DIR: ${JSON.stringify(p)}`);
  if (!fs.statSync(r).isFile()) throw new ChangeRefused(`not a file: ${JSON.stringify(p)}`);
  return r;
}

/** Refuse any record that is not a record/switched/status line or carries a go/owner field. Accepts one JSON object, an array, or JSONL. */
export function goRefusal(text: string): string | null {
  const recs: unknown[] = [];
  try { recs.push(JSON.parse(text)); } catch {
    for (const l of text.split("\n")) { if (!l.trim()) continue; try { recs.push(JSON.parse(l)); } catch { return "record is not valid JSON"; } }
  }
  for (const r of recs.flat()) {
    if (typeof r !== "object" || r === null || Array.isArray(r)) return "record must be a JSON object";
    const o = r as Record<string, unknown>;
    if (o.kind === "go" || o.type === "go") return "go lines are not written through ens change add (a go line goes through ens change go, which checks the coordinator's release)";
    const f = GO_FIELDS.find((k) => k in o);
    if (f) return `record carries '${f}'; go/owner fields are not written through ens change`;
    if (typeof o.kind !== "string" || !ADD_KINDS.includes(o.kind)) return `kind ${JSON.stringify(o.kind)} is not written through ens change add (allowed: ${ADD_KINDS.join(", ")})`;
    if (o.kind === "record" && o.stage === "shipped") return "a record with stage shipped is not written through ens change add";
  }
  return null;
}

/** A go line is accepted only for a release that exists in the release ledger: a CmdRelease written by `lead` whose `ch` holds the line's id, whose ts equals the line's owner_ref and is not after now, whose owner_words is non-empty and, when the line carries owner_words, equals it (a line without owner_words is accepted with a warning, refused under review_recording enforce), not ended and not refused. `by` is never taken from the input: the accepted line carries one ens sets from the verified release. Returns `{ line }` (the text to record) or `{ why }` (the refusal). */
export function goRelease(text: string, ledgerFile: string, now: number = Date.now(), changesFile: string | null = null, review: PrioMode = "warn"): { line: string; warnings?: string[] } | { why: string } {
  let rec: unknown;
  try { rec = JSON.parse(text); } catch { return { why: "go record is not valid JSON (one object)" }; }
  if (typeof rec !== "object" || rec === null || Array.isArray(rec)) return { why: "go record must be one JSON object" };
  const o = rec as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!GO_LINE_FIELDS.includes(k)) return { why: `go record field ${JSON.stringify(k.slice(0, 40))} is not allowed; allowed: ${GO_LINE_FIELDS.join(", ")}` };
  if (o.kind !== "go") return { why: `kind must be "go", got ${JSON.stringify(o.kind)}` };
  if (typeof o.id !== "string" || !CH_RE.test(o.id)) return { why: `id must be a CH id, got ${JSON.stringify(o.id)}` };
  if (o.sha !== undefined && (typeof o.sha !== "string" || !SHA_RE.test(o.sha))) return { why: "sha must be 40 lowercase hex characters" };
  if (changesFile !== null) {
    const b = recordBinding(changesFile, o.id);
    if (b.shas.size > 0 && !(typeof o.sha === "string" && b.shas.has(o.sha))) return { why: `the record for ${o.id} names the sha(s) ${[...b.shas].join(", ")}; the go sha must be one of them` };
  }
  if (typeof o.owner_ref !== "string" || !o.owner_ref) return { why: "owner_ref must be the release's ts" };
  const hasWords = o.owner_words !== undefined;
  if (hasWords && (typeof o.owner_words !== "string" || !o.owner_words)) return { why: "owner_words must be the release's owner_words" };
  const warnings: string[] = [];
  if (!hasWords) {
    const msg = `review recording: go line has no owner_words; copy the release's owner_words exactly into the go line (refused under "review_recording":"enforce")`;
    if (review === "enforce") return { why: "owner_words must be the release's owner_words (review_recording is enforce)" };
    warnings.push(msg);
  }
  let ledger: string;
  try { ledger = fs.readFileSync(ledgerFile, "utf8"); } catch { return { why: `cannot read the release ledger ${ledgerFile}` }; }
  let sameCh = false;
  let found: { end?: unknown; words?: unknown } | null = null;
  let refused = false;
  for (const l of ledger.split("\n")) {
    if (!l.trim()) continue;
    let e: { ts?: unknown; by?: unknown; ev?: unknown; d?: { ch?: unknown; end?: unknown; cmd_ts?: unknown; owner_words?: unknown } };
    try { e = JSON.parse(l); } catch { continue; }
    if (e.ev === "CmdRefused" && e.d?.cmd_ts === o.owner_ref) { refused = true; continue; }
    if (e.ev !== "CmdRelease" || e.by !== "lead" || !Array.isArray(e.d?.ch) || !e.d.ch.includes(o.id)) continue;
    sameCh = true;
    if (e.ts === o.owner_ref) found = { end: e.d?.end, words: e.d?.owner_words };
  }
  if (found && refused) return { why: `release ${JSON.stringify(o.owner_ref)} for ${o.id} was refused (a CmdRefused names it)` };
  if (found) {
    if (!(Date.parse(o.owner_ref) <= now)) return { why: `release ${JSON.stringify(o.owner_ref)} for ${o.id} is dated after now` };
    if (found.end != null && !(Date.parse(String(found.end)) > now)) return { why: `release for ${o.id} ended at ${JSON.stringify(found.end)}` };
    if (typeof found.words !== "string" || !found.words) return { why: `release ${JSON.stringify(o.owner_ref)} for ${o.id} has no owner_words` };
    if ((hasWords && o.owner_words !== found.words) || ("owner_verbatim" in o && o.owner_verbatim !== found.words)) return { why: `owner_words does not equal the owner_words of release ${JSON.stringify(o.owner_ref)}` };
    return { line: JSON.stringify({ ...Object.fromEntries(GO_LINE_FIELDS.filter((k) => k in o).map((k) => [k, o[k]])), by: `lead release ${o.owner_ref}` }), warnings };
  }
  return { why: sameCh
    ? `owner_ref ${JSON.stringify(o.owner_ref)} does not equal the ts of any lead CmdRelease for ${o.id}`
    : `no CmdRelease for ${o.id} in the release ledger` };
}

/** The refusal for a go line, or null (see goRelease). */
export function goReleaseRefusal(text: string, ledgerFile: string, now: number = Date.now(), changesFile: string | null = null): string | null {
  const r = goRelease(text, ledgerFile, now, changesFile);
  return "why" in r ? r.why : null;
}

/** What the changes record's `record` lines for a CH say about the code to ship: the shas (`sha`, `shas`) and the branches (`branch`) they carry. Empty sets mean the record binds nothing. */
export function recordBinding(changesFile: string, ch: string): { shas: Set<string>; branches: Set<string> } {
  const shas = new Set<string>(), branches = new Set<string>();
  let text = "";
  try { text = fs.readFileSync(changesFile, "utf8"); } catch { return { shas, branches }; }
  for (const l of text.split("\n")) {
    if (!l.includes(ch)) continue;
    let o: Record<string, unknown>;
    try { o = JSON.parse(l); } catch { continue; }
    if (o.id !== ch || o.kind !== "record") continue;
    if (typeof o.sha === "string") shas.add(o.sha);
    if (Array.isArray(o.shas)) for (const s of o.shas) if (typeof s === "string") shas.add(s);
    if (typeof o.branch === "string") branches.add(o.branch);
  }
  return { shas, branches };
}

export type Plan = { argv: string[]; input?: string; warnings?: string[] };
/** Settings `plan` takes besides the arguments: the ENS_DIR review_recording mode and the install's main repo and ref. */
export type PlanOpts = { review?: PrioMode; mainRepo?: string | null; mainRef?: string; mainCheck?: "warn" | "enforce" };

/** The 40-hex shas that switched records in a go/add text name (`sha`, `shas`). Accepts one object, an array or JSONL; what is not parseable is left to goRefusal. */
export function switchedShas(text: string): string[] {
  return switchedRefs(text).shas;
}

/** The shas (`sha`, `shas`, `commit`) of the switched lines in a text, and how many switched lines name none. */
export function switchedRefs(text: string): { shas: string[]; noSha: number } {
  const recs: unknown[] = [];
  try { recs.push(JSON.parse(text)); } catch {
    for (const l of text.split("\n")) { if (!l.trim()) continue; try { recs.push(JSON.parse(l)); } catch { return { shas: [], noSha: 0 }; } }
  }
  const shas: string[] = [];
  let noSha = 0;
  for (const r of recs.flat()) {
    if (typeof r !== "object" || r === null) continue;
    const o = r as Record<string, unknown>;
    if (o.kind !== "switched") continue;
    const before = shas.length;
    if (typeof o.sha === "string") shas.push(o.sha);
    if (Array.isArray(o.shas)) for (const s of o.shas) if (typeof s === "string") shas.push(s);
    if (typeof o.commit === "string") shas.push(o.commit);
    if (shas.length === before) noSha++;
  }
  return { shas, noSha };
}

/** Is `sha` an ancestor of `ref` in the repo at `repo`? git runs with no shell and without the GIT_* variables of the caller. */
export function onMain(repo: string, ref: string, sha: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const e = childEnv(env);
  for (const k of Object.keys(e)) if (k.startsWith("GIT_")) delete e[k];
  const r = spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", sha, ref], { stdio: "ignore", env: e, shell: false });
  return r.status === 0;
}

/** The exact argv for node (plus stdin text for add/note), or a refusal. */
export function planChange(args: string[], env: NodeJS.ProcessEnv = process.env, mjs: string, roots?: string[], ledger: string | null = null, changesFile: string | null = null): string[] {
  return plan(args, env, mjs, roots, ledger, changesFile).argv;
}

export function plan(args: string[], env: NodeJS.ProcessEnv = process.env, mjs: string, roots?: string[], ledger: string | null = null, changesFile: string | null = null, opts: PlanOpts = {}): Plan {
  const [sub, ...rest] = args;
  const review = opts.review ?? "warn";
  const warnings: string[] = [];
  switch (sub) {
    case "alloc":
      if (rest.length !== 1 || !TO_RE.test(rest[0])) throw new ChangeRefused(`alloc takes one <to> (letters, digits, . _ -)`);
      return { argv: [mjs, "alloc", rest[0]] };
    case "check":
      if (rest.length !== 0) throw new ChangeRefused("check takes no arguments");
      return { argv: [mjs, "check"] };
    case "add": case "note": case "go": {
      if (rest.length !== 1) throw new ChangeRefused(`${sub} takes one absolute file path`);
      const p = checkPath(rest[0], env, roots);
      const input = fs.readFileSync(p, "utf8"); // read once: what is checked is what is fed
      if (sub === "go") {
        if (ledger === null) throw new ChangeRefused(notConfigured("release_ledger", "--release-ledger"));
        const r = goRelease(input, ledger, Date.now(), changesFile, review);
        if ("why" in r) throw new ChangeRefused(r.why);
        warnings.push(...(r.warnings ?? []));
        const go = JSON.parse(r.line) as Record<string, unknown>;
        if (typeof go.critic === "string" && go.critic.startsWith("/")) {
          let cp: string;
          try { cp = checkPath(go.critic, env, roots); } catch (e) { throw new ChangeNoRoute(`critic file: ${(e as Error).message}`); }
          const first = fs.readFileSync(cp, "utf8").split("\n", 1)[0];
          const pc = parseCriticLine(first);
          if (pc && pc.ch === null && pc.verdict !== "FAIL" && review !== "enforce" && typeof go.sha === "string" && pc.sha === go.sha) {
            // compat: critic files written before the CH-bound form still clear their own sha, with a warning
            warnings.push(`review recording: old critic line form "${pc.verdict} <sha>" accepted because the sha matches; write "${pc.verdict} ${String(go.id)} <sha>" (refused under "review_recording":"enforce")`);
          } else {
            const why = criticMismatch(first, String(go.id), typeof go.sha === "string" ? go.sha : undefined);
            if (why) throw new ChangeNoRoute(why);
          }
        } else if (review !== "off") {
          const msg = `review recording: the go line for ${String(go.id)} has no critic file; give "critic" as the absolute path of a critic result whose first line is "PASS|PASS-WITH-FIXES <CH-id> <sha>"`;
          if (review === "enforce") throw new ChangeNoRoute(msg);
          warnings.push(`${msg} (the line is recorded; set "review_recording":"enforce" in ens.config.json to refuse it)`);
        }
        return { argv: [mjs, "add", "-"], input: r.line, warnings };
      }
      if (sub === "add") {
        const why = goRefusal(input);
        if (why) throw new ChangeRefused(why);
        const { shas, noSha } = switchedRefs(input);
        if (noSha > 0) {
          if (opts.mainRepo) {
            const msg = `a switched line names no sha, shas or commit, so it cannot be checked against ${opts.mainRef ?? "main"}; add one`;
            if (opts.mainCheck === "enforce") throw new ChangeNoRoute(msg);
            warnings.push(`main check: ${msg} (the line is recorded; set "main_repo_check":"enforce" in ens.install.json to refuse it)`);
          } else warnings.push(`main check: a switched line names no sha, shas or commit and no main_repo is set in ens.install.json, so it was not checked against the main branch`);
        }
        if (shas.length > 0) {
          if (!opts.mainRepo) warnings.push(`main check: no main_repo in ens.install.json, so the switched sha ${shas[0]} was not checked against the main branch (run install.sh --main-repo <path>)`);
          else for (const s of shas) {
            const ref = opts.mainRef ?? "main";
            if (!SWITCHED_RE.test(s)) throw new ChangeNoRoute(`switched sha must be 7 to 40 lowercase hex characters, got ${JSON.stringify(s.slice(0, 50))}`);
            if (!onMain(opts.mainRepo, ref, s, env)) {
              const msg = `the switched sha ${s} is not on ${ref} of the main repo; merge it first`;
              if (opts.mainCheck === "enforce") throw new ChangeNoRoute(msg);
              warnings.push(`main check: ${msg} (the line is recorded; set "main_repo_check":"enforce" in ens.install.json to refuse it)`);
            }
          }
        }
      }
      return { argv: [mjs, sub, "-"], input, warnings };
    }
    default:
      throw new ChangeRefused(sub ? `unknown subcommand ${JSON.stringify(sub)}; ${CHANGE_USAGE}` : CHANGE_USAGE);
  }
}

export type ShipPlan = { argv: string[] };

/** The arguments for the ship tool, or a refusal. The changes record must hold a record line for CH-ID and a go line for CH-ID whose sha equals SHA (merge and revert alike: only a sha that was released can be shipped or reverted). When the record line names a sha or a branch, SHA and BRANCH must match it. `shipTest` is the install's ship_test command, passed on as `--test`; the caller never supplies one. */
export function planShip(args: string[], changesFile: string, shipTest: string | null = null): ShipPlan {
  const [verb, ...rest] = args;
  if (verb !== "merge" && verb !== "revert") throw new ChangeRefused(`ship takes merge or revert; ${CHANGE_USAGE}`);
  const nPos = verb === "merge" ? 3 : 2;
  const pos = rest;
  if (pos.length !== nPos) throw new ChangeRefused(`usage: ens change ship ${verb === "merge" ? "merge CH-ID BRANCH SHA" : "revert CH-ID SHA"}`);
  const [ch, branch] = [pos[0], verb === "merge" ? pos[1] : null];
  const sha = pos[nPos - 1];
  if (!CH_RE.test(ch)) throw new ChangeRefused(`CH-ID must look like CH-YYYYMMDD-N, got ${JSON.stringify(ch)}`);
  if (branch !== null && !/^[A-Za-z0-9][A-Za-z0-9._\/-]{0,127}$/.test(branch)) throw new ChangeRefused(`BRANCH must be a plain branch name, got ${JSON.stringify(branch)}`);
  if (!SHA_RE.test(sha)) throw new ChangeRefused(`SHA must be 40 lowercase hex characters, got ${JSON.stringify(sha)}`);
  let text: string;
  try { text = fs.readFileSync(changesFile, "utf8"); } catch { throw new ChangeNoRoute(`cannot read the changes record ${changesFile}`); }
  let hasRecord = false, hasGo = false;
  for (const l of text.split("\n")) {
    if (!l.includes(ch)) continue;
    let o: Record<string, unknown>;
    try { o = JSON.parse(l); } catch { continue; }
    if (o.id !== ch) continue;
    if (o.kind === "record") hasRecord = true;
    if (o.kind === "go" && o.sha === sha) hasGo = true;
  }
  if (!hasRecord) throw new ChangeNoRoute(`no record line for ${ch} in the changes record`);
  if (!hasGo) throw new ChangeNoRoute(`no go line for ${ch} with sha ${sha} in the changes record`);
  if (verb === "merge") {
    const b = recordBinding(changesFile, ch);
    if (b.shas.size > 0 && !b.shas.has(sha)) throw new ChangeRefused(`the record for ${ch} names the sha(s) ${[...b.shas].join(", ")}; ${sha} is not one of them`);
    if (b.branches.size > 0 && !b.branches.has(branch as string)) throw new ChangeRefused(`the record for ${ch} names the branch ${[...b.branches].join(", ")}; ${JSON.stringify(branch)} is not it`);
  }
  return { argv: [verb, ...pos, ...(shipTest === null ? [] : ["--test", shipTest])] };
}

/** Ship a change: check the args and the go route, run the install's ship tool with exactly those args, pass its stdout through, return its exit code. */
export function runShip(args: string[], env: NodeJS.ProcessEnv = process.env, cfg: InstallConfig = installConfig()): number {
  if (cfg.shipTool === null) { process.stderr.write(`${notConfigured("ship_tool", "--ship-tool", "ens change ship")}\n`); return 3; }
  // Under an honoured ENS_CHANGES + ENS_LEDGER copy pair the record is read from the copy, never from the install's file.
  const pair = overridePair(env, cfg.changesFile);
  // The ship tool decides on the live changes file and acts for real, so a shadow pair cannot be honoured: refuse before running it.
  if (pair) { process.stderr.write("ens: change ship: ship has no shadow mode; unset ENS_CHANGES/ENS_LEDGER\n"); return 3; }
  const changesFile = cfg.changesFile;
  if (changesFile === null) { process.stderr.write(`${notConfigured("changes_file", "--changes-file", "ens change ship")}\n`); return 3; }
  let p: ShipPlan;
  try { p = planShip(args, changesFile, cfg.shipTest); } catch (e) {
    if (e instanceof ChangeNoRoute) { process.stderr.write(`ens: change ship: ${e.message}\n`); return 3; }
    if (e instanceof ChangeRefused) { process.stderr.write(`ens: change ship: ${e.message}\n`); return 2; }
    throw e;
  }
  const r = spawnSync(cfg.shipTool, p.argv, { stdio: ["ignore", "inherit", "inherit"], env: childEnv(env), shell: false });
  if (r.error) { process.stderr.write(`ens: change ship: cannot run the ship tool: ${r.error.message}\n`); return 1; }
  return r.status ?? 1;
}

const resolved = (p: string): string => real(p) ?? p;
/** True when both files exist and are the same file by device and inode (catches a hardlink, which a realpath compare misses). */
const sameFile = (a: string, b: string): boolean => {
  try { const x = fs.statSync(a), y = fs.statSync(b); return x.dev === y.dev && x.ino === y.ino; } catch { return false; }
};
/** The ENS_CHANGES + ENS_LEDGER copy pair from ens's own env, or null: both must be set and absolute, and ENS_CHANGES must not resolve to the install's changes file. */
export function overridePair(env: NodeJS.ProcessEnv, installChanges: string | null): { changes: string; ledger: string } | null {
  const c = env.ENS_CHANGES, l = env.ENS_LEDGER;
  if (!c || !l || !path.isAbsolute(c) || !path.isAbsolute(l)) return null;
  if (installChanges !== null) {
    // Fail closed: when the identity check cannot run, use the install values.
    try { fs.statSync(installChanges); } catch { return null; }
    try { if (fs.lstatSync(c, { throwIfNoEntry: false })?.isSymbolicLink()) fs.statSync(c); } catch { return null; }
    if (resolved(c) === resolved(installChanges) || sameFile(c, installChanges)) return null;
  }
  return { changes: c, ledger: l };
}

/** The caller's env without the variables that steer the changes tool (including ENS_CHANGES and ENS_LEDGER; runChange re-adds them from the install or a valid copy pair). `extra` is a test parameter. */
export function childEnv(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...env };
  for (const k of SCRUB) delete e[k];
  return { ...e, ...extra };
}

/** Run it: node + argv array, no shell; stdout/stderr pass through; returns the exit code. `mjs`, `extraEnv` and `roots` are test parameters; roots default to the install config's. */
export function runChange(args: string[], env: NodeJS.ProcessEnv = process.env, mjs: string | null = changesTool(), extraEnv: Record<string, string> = {}, roots?: string[], ledger0: string | null = installConfig().releaseLedger, changesFile0: string | null = installConfig().changesFile): number {
  if (args[0] === "ship") return runShip(args.slice(1), env);
  // The tool writes its own default files unless told; hand it the install's files. An ENS_CHANGES + ENS_LEDGER pair in ens's own env (a shadow or test run) wins only when both are absolute and ENS_CHANGES is not the install's changes file; a lone variable is ignored.
  const pair = overridePair(env, changesFile0);
  const ledger = pair ? pair.ledger : ledger0;
  const changesFile = pair ? pair.changes : changesFile0;
  extraEnv = { ...(changesFile !== null ? { ENS_CHANGES: changesFile } : {}), ...(ledger !== null ? { ENS_LEDGER: ledger } : {}), ...extraEnv };
  if (args[0] === "go" && ledger === null) { process.stderr.write(`${notConfigured("release_ledger", "--release-ledger")}\n`); return 3; }
  if (args[0] === "go" && changesFile === null) { process.stderr.write(`${notConfigured("changes_file", "--changes-file")}\n`); return 3; }
  if (mjs === null) { process.stderr.write(`${NOT_CONFIGURED}\n`); return 3; }
  let review: PrioMode = "warn";
  if ((args[0] === "go" || args[0] === "add") && env.ENS_DIR) {
    try { review = reviewRecordingMode(readConfig(env.ENS_DIR)); } catch (e) {
      if (e instanceof LedgerError) { process.stderr.write(`ens: change: ${e.message}\n`); return 3; }
      throw e;
    }
  }
  const icfg = installConfig();
  let p: Plan;
  try { p = plan(args, env, mjs, roots ?? changesRoots(), ledger, changesFile, { review, mainRepo: icfg.mainRepo, mainRef: icfg.mainRef, mainCheck: icfg.mainCheck }); } catch (e) {
    if (e instanceof ChangeNoRoute) { process.stderr.write(`ens: change: ${e.message}\n`); return 3; }
    if (e instanceof ChangeRefused) { process.stderr.write(`ens: change: ${e.message}\n`); return 2; }
    throw e;
  }
  for (const w of p.warnings ?? []) process.stderr.write(`ens: warning: ${w}\n`);
  const r = spawnSync(process.execPath, p.argv, { stdio: [p.input === undefined ? "ignore" : "pipe", "inherit", "inherit"], input: p.input, env: childEnv(env, extraEnv), shell: false });
  return r.status ?? 1;
}
