import * as fs from "node:fs";
import * as path from "node:path";
import { spawnSync } from "node:child_process";

/** `ens change alloc <to> | add <json> | note <file> | check`: a fixed, argv-only front for changes.mjs (B202, B203). */
export const CHANGES_MJS = "/var/lib/paseo/platform/opspecs/platform/ens-observe/changes.mjs";
export const PRIVATE_ROOT = "/Users/t/src/ensemble/.private";
export const ENS_DIR_ROOT = "/var/lib/paseo/ens";
// Agent scratchpad: /tmp/claude-<uid>/<project>/<session>/scratchpad
const SCRATCH = /^\/tmp\/claude-\d+\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/scratchpad$/;
const TO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const GO_FIELDS = ["owner_ref", "owner_verbatim", "owner_words", "window", "owner_window", "go"];
/** The only kinds a backend writes with `add` (N3). go, declined, reviewed, reverted, and stage "shipped" are refused. */
const ADD_KINDS = ["record", "switched", "status"];
/** Variables the caller must not steer changes.mjs with (N5). */
const SCRUB = ["ENS_CHANGES", "ENS_LEDGER", "ENS_ALLOCATED", "ENS_INBOX", "ENS_SHIP_WINDOW", "ENS_FINDINGS", "ENS_METRICS", "ENS_CHANGE_MJS", "NODE_OPTIONS"];

export class ChangeRefused extends Error {}

export const CHANGE_USAGE = "usage: ens change alloc <to> | add <abs-json-path> | note <abs-file-path> | check";

const real = (p: string): string | null => { try { return fs.realpathSync(p); } catch { return null; } };

/** An absolute, normalized path under .private, an agent scratchpad dir, or ENS_DIR when ENS_DIR itself resolves under .private or /var/lib/paseo/ens (N2). Symlinks resolved. */
export function checkPath(p: string, env: NodeJS.ProcessEnv = process.env, priv: string = PRIVATE_ROOT): string {
  if (!path.isAbsolute(p)) throw new ChangeRefused(`path must be absolute: ${JSON.stringify(p)}`);
  if (p !== path.normalize(p) || p.split("/").includes("..")) throw new ChangeRefused(`path must be normalized, no '..': ${JSON.stringify(p)}`);
  const r = real(p);
  if (r === null) throw new ChangeRefused(`no such file: ${JSON.stringify(p)}`);
  const roots = [real(priv) ?? priv];
  if (env.ENS_DIR) {
    const d = real(env.ENS_DIR);
    const ok = [real(priv) ?? priv, real(ENS_DIR_ROOT) ?? ENS_DIR_ROOT];
    if (d && ok.some((o) => d === o || d.startsWith(o + "/"))) roots.push(d);
  }
  const under = (x: string) => r === x || r.startsWith(x.endsWith("/") ? x : x + "/");
  const scratch = SCRATCH.test(r.split("/").slice(0, 6).join("/"));
  if (!roots.some(under) && !scratch) throw new ChangeRefused(`path must be under ${PRIVATE_ROOT}, an agent scratchpad dir, or a valid ENS_DIR: ${JSON.stringify(p)}`);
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

/** The exact argv for node (plus stdin text for add/note), or a refusal. `mjs` is a test parameter only. */
export function planChange(args: string[], env: NodeJS.ProcessEnv = process.env, mjs: string = CHANGES_MJS, priv: string = PRIVATE_ROOT): string[] {
  return plan(args, env, mjs, priv).argv;
}

export function plan(args: string[], env: NodeJS.ProcessEnv = process.env, mjs: string = CHANGES_MJS, priv: string = PRIVATE_ROOT): Plan {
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
      const p = checkPath(rest[0], env, priv);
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

/** Run it: node + argv array, no shell; stdout/stderr pass through; returns the exit code. `mjs`, `extraEnv` and `priv` are test parameters. */
export function runChange(args: string[], env: NodeJS.ProcessEnv = process.env, mjs: string = CHANGES_MJS, extraEnv: Record<string, string> = {}, priv: string = PRIVATE_ROOT): number {
  let p: Plan;
  try { p = plan(args, env, mjs, priv); } catch (e) {
    if (e instanceof ChangeRefused) { process.stderr.write(`ens: change: ${e.message}\n`); return 2; }
    throw e;
  }
  const r = spawnSync(process.execPath, p.argv, { stdio: [p.input === undefined ? "ignore" : "pipe", "inherit", "inherit"], input: p.input, env: childEnv(env, extraEnv), shell: false });
  return r.status ?? 1;
}
