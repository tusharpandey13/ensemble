// Coordinator handoff files stay under 5,000 tokens; 20,000 bytes is the proxy.
import * as fs from "node:fs";
import * as path from "node:path";

export const HANDOFF_CAP_BYTES = 20_000;

/**
 * Handoff files and their sizes: every *.md in ENS_DIR/handover, and HANDOFF-*.md directly inside each configured root
 * (and its handover/ subdirectory). Unreadable entries are skipped: the size check must never make a command fail.
 */
export function handoffSizes(dir: string, roots: string[]): { [path: string]: number } {
  const out: { [path: string]: number } = Object.create(null);
  const scan = (d: string, re: RegExp) => {
    let names: string[];
    try { names = fs.readdirSync(d); } catch { return; }
    for (const n of names) {
      if (!re.test(n)) continue;
      const p = path.join(d, n);
      try { const st = fs.statSync(p); if (st.isFile()) out[p] = st.size; } catch { /* skip */ }
    }
  };
  scan(path.join(dir, "handover"), /\.md$/);
  for (const r of roots) { scan(r, /^HANDOFF-.*\.md$/); scan(path.join(r, "handover"), /^HANDOFF-.*\.md$/); }
  return out;
}
