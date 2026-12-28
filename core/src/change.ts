import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

/** `ens change alloc <to> | add <json> | note <file> | check`: a fixed, argv-only front for changes.mjs (B202, B203). */
/** The tool path, the allowed roots and the release ledger come from `ens.install.json` beside ens.ts, written by the install. The caller's environment never sets them (N4, N5). */
export const INSTALL_CONFIG = fileURLToPath(new URL("../ens.install.json", import.meta.url));
export type InstallConfig = { tool: string | null; roots: string[]; releaseLedger: string | null };
export function installConfig(file: string = INSTALL_CONFIG): InstallConfig {
  let j: Record<string, unknown> = {};
  try { const x = JSON.parse(fs.readFileSync(file, "utf8")); if (x && typeof x === "object" && !Array.isArray(x)) j = x; } catch { /* absent or unreadable: not configured */ }
  const abs = (v: unknown): string | null => (typeof v === "string" && path.isAbsolute(v) ? v : null);
  return { tool: abs(j.changes_tool), roots: Array.isArray(j.changes_roots) ? j.changes_roots.filter((x): x is string => typeof x === "string" && path.isAbsolute(x)) : [], releaseLedger: abs(j.release_ledger) };
}
export const changesTool = (cfg: InstallConfig = installConfig()): string | null => cfg.tool;
export const changesRoots = (cfg: InstallConfig = installConfig()): string[] => cfg.roots;
export const NOT_CONFIGURED = "ens change: not configured on this install (no changes_tool in ens.install.json next to ens.ts; run install.sh --changes-tool <path>)";
// Agent scratchpad: /tmp/claude-<uid>/<project>/<session>/scratchpad
const SCRATCH = /^\/tmp\/claude-\d+\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/scratchpad$/;
const TO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const GO_FIELDS = ["owner_ref", "owner_verbatim", "owner_words", "window", "owner_window", "go"];
/** The only kinds a backend writes with `add` (N3). go, declined, reviewed, reverted, and stage "shipped" are refused. */
const ADD_KINDS = ["record", "switched", "status"];
/** Variables the caller must not steer changes.mjs with (N5). */
const SCRUB = ["ENS_CHANGES", "ENS_LEDGER", "ENS_ALLOCATED", "ENS_INBOX", "ENS_SHIP_WINDOW", "ENS_FINDINGS", "ENS_METRICS", "ENS_CHANGE_MJS", "ENS_CHANGES_TOOL", "ENS_CHANGES_ROOTS", "NODE_OPTIONS"];

export class ChangeRefused extends Error {}

export const CHANGE_USAGE = "usage: ens change alloc <to> | add <abs-json-path> | note <abs-file-path> | check";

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
    if (o.kind === "go" || o.type === "go") return "go lines are not written through ens change (go lines go through the worker/ship route)";
    const f = GO_FIELDS.find((k) => k in o);
    if (f) return `record carries '${f}'; go/owner fields are not written through ens change`;
    if (typeof o.kind !== "string" || !ADD_KINDS.includes(o.kind)) return `kind ${JSON.stringify(o.kind)} is not written through ens change add (allowed: ${ADD_KINDS.join(", ")})`;
    if (o.kind === "record" && o.stage === "shipped") return "a record with stage shipped is not written through ens change add";
  }
  return null;
}

export type Plan = { argv: string[]; input?: string };

/** The exact argv for node (plus stdin text for add/note), or a refusal. */
export function planChange(args: string[], env: NodeJS.ProcessEnv = process.env, mjs: string, roots?: string[]): string[] {
  return plan(args, env, mjs, roots).argv;
}

export function plan(args: string[], env: NodeJS.ProcessEnv = process.env, mjs: string, roots?: string[]): Plan {
  const [sub, ...rest] = args;
  switch (sub) {
    case "alloc":
      if (rest.length !== 1 || !TO_RE.test(rest[0])) throw new ChangeRefused(`alloc takes one <to> (letters, digits, . _ -)`);
      return { argv: [mjs, "alloc", rest[0]] };
    case "check":
      if (rest.length !== 0) throw new ChangeRefused("check takes no arguments");
      return { argv: [mjs, "check"] };
    case "add": case "note": {
      if (rest.length !== 1) throw new ChangeRefused(`${sub} takes one absolute file path`);
      const p = checkPath(rest[0], env, roots);
      const input = fs.readFileSync(p, "utf8"); // read once (N1): what is checked is what is fed
      if (sub === "add") {
        const why = goRefusal(input);
        if (why) throw new ChangeRefused(why);
      }
      return { argv: [mjs, sub, "-"], input };
    }
    default:
      throw new ChangeRefused(sub ? `unknown subcommand ${JSON.stringify(sub)}; ${CHANGE_USAGE}` : CHANGE_USAGE);
  }
}

/** The caller's env without the variables that steer changes.mjs (N5). `extra` is a test parameter. */
export function childEnv(env: NodeJS.ProcessEnv, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...env };
  for (const k of SCRUB) delete e[k];
  return { ...e, ...extra };
}

/** Run it: node + argv array, no shell; stdout/stderr pass through; returns the exit code. `mjs`, `extraEnv` and `roots` are test parameters; roots default to the install config's. */
export function runChange(args: string[], env: NodeJS.ProcessEnv = process.env, mjs: string | null = changesTool(), extraEnv: Record<string, string> = {}, roots?: string[]): number {
  if (mjs === null) { process.stderr.write(`${NOT_CONFIGURED}\n`); return 3; }
  let p: Plan;
  try { p = plan(args, env, mjs, roots ?? changesRoots()); } catch (e) {
    if (e instanceof ChangeRefused) { process.stderr.write(`ens: change: ${e.message}\n`); return 2; }
    throw e;
  }
  const r = spawnSync(process.execPath, p.argv, { stdio: [p.input === undefined ? "ignore" : "pipe", "inherit", "inherit"], input: p.input, env: childEnv(env, extraEnv), shell: false });
  return r.status ?? 1;
}
