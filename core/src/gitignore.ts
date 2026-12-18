// Keeps ENS_DIR/.ledger-anchor out of git. A versioned anchor would be restored together with an old ledger by a checkout or reset,
// and the guard would then miss exactly that loss. Plain file reads and writes only; no git process.
import * as fs from "node:fs";
import * as path from "node:path";
import { ANCHOR_FILE } from "./guard.ts";

export const CURSOR_FILE = ".lineage-cursor";
const WANTED = [ANCHOR_FILE, `${ANCHOR_FILE}.*`, CURSOR_FILE];
const ACCEPT = new Set([ANCHOR_FILE, `${ANCHOR_FILE}*`, `/${ANCHOR_FILE}`]);

/** The nearest folder from `root` upward that holds a `.git` entry (folder or file), or null. */
export function gitRoot(root: string): string | null {
  let d = root;
  for (;;) {
    if (fs.existsSync(path.join(d, ".git"))) return d;
    const up = path.dirname(d);
    if (up === d) return null;
    d = up;
  }
}

function linesOf(file: string): string[] | null {
  try { return fs.readFileSync(file, "utf8").split(/\r?\n/).map((l) => l.trim()); } catch { return null; }
}

/** Inside a git work tree, make ENS_DIR/.gitignore list the anchor and its temp files. Returns what it did, or null when nothing was needed. */
export function ensureAnchorIgnored(root: string): string | null {
  if (!gitRoot(root)) return null;
  const file = path.join(root, ".gitignore");
  const have = linesOf(file);
  const missing = WANTED.filter((w) => !(have ?? []).includes(w));
  if (missing.length === 0) return null;
  let text = "";
  try { text = fs.readFileSync(file, "utf8"); } catch { /* new file */ }
  const add = (text === "" || text.endsWith("\n") ? "" : "\n") + missing.join("\n") + "\n";
  fs.writeFileSync(file, text + add);
  return `${have === null ? "created" : "appended to"} ${file}: ${missing.join(", ")}`;
}

/** A warning text when ENS_DIR is in a git work tree and no .gitignore from ENS_DIR up to the work tree root ignores the anchor; else null. */
export function anchorWarning(root: string): string | null {
  const top = gitRoot(root);
  if (!top) return null;
  let d = root;
  for (;;) {
    if ((linesOf(path.join(d, ".gitignore")) ?? []).some((l) => ACCEPT.has(l))) return null;
    if (d === top) break;
    const up = path.dirname(d);
    if (up === d) break;
    d = up;
  }
  return `anchor-not-ignored: ${path.join(root, ANCHOR_FILE)} is inside a git work tree and no .gitignore ignores it; a checkout or reset could restore an old ledger together with its matching anchor and hide the loss. Fix: add the lines ${[ANCHOR_FILE, `${ANCHOR_FILE}.*`].join(" and ")} to ${path.join(root, ".gitignore")} (or run 'ens init').`;
}
