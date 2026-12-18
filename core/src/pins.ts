// Pure: parse a pins file (a Markdown table whose rows start with a step name and hold a sha256).
import { RE_SHA, RE_STEP } from "./events.ts";

const DEAD_ROW = /superseded|retired|void/i;

/** step -> [sha256 of the live row for that step] (one element). A row: `| STEP | ... | <64 hex> ... |`; the first 64-hex word in the row is its hash.
 *  A row marked SUPERSEDED, RETIRED or VOID (any case, anywhere in the row) is not live; with several live rows for a step the last one in the file wins. */
export function parsePins(text: string): { [step: string]: string[] } {
  const out: { [step: string]: string[] } = Object.create(null);
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) continue;
    const step = (line.split("|")[1] ?? "").replace(/[`*]/g, "").trim().split(/\s+/)[0] ?? "";
    if (!RE_STEP.test(step)) continue;
    if (DEAD_ROW.test(line)) continue;
    const m = /(?<![0-9a-fA-F])[0-9a-fA-F]{64}(?![0-9a-fA-F])/.exec(line);
    if (!m) continue;
    const sha = m[0].toLowerCase();
    if (!RE_SHA.test(sha)) continue;
    out[step] = [sha];
  }
  return out;
}
