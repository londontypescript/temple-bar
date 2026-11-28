// What setup's verdict on GitHub protection lists: one item per state that
// isn't finished, each tagged with its row so the list prints in a fixed
// order (problems first, then what is only pending), and the text a read
// that failed gives. See docs/adr/0004-github-settings-temple-bar-applies.md,
// decision 25.

import { RERUN_INIT, type GithubOrigin } from "./requirements.ts";

/** Every row, in the order items print. Problems end setup non-zero; the
 * last five are the only states it ends 0 in without finishing. */
const ROWS = [
  "N1",
  "N2",
  "N3",
  "N4",
  "N5",
  "N6",
  "N6b",
  "N7",
  "N8",
  "N8b",
  "N9",
  "N10",
  "N10q",
  "N11",
  "N12",
  "N13",
  "N14",
  "N15",
  "N16",
  "N17a",
  "N17b",
  "N17c",
  "N17d",
  "N19",
  "N20",
  "N21",
  "N22",
  "P1",
  "P1b",
  "P2a",
  "P2b",
  "P2c",
] as const;

export type Row = (typeof ROWS)[number];

export interface Item {
  readonly row: Row;
  readonly text: string;
}

export function isPending(item: Item): boolean {
  return item.row.startsWith("P");
}

/** Problems in row order, then pending items; items of one row keep the
 * order they were found in. */
export function inRowOrder(items: readonly Item[]): Item[] {
  return [...items].sort((a, b) => ROWS.indexOf(a.row) - ROWS.indexOf(b.row));
}

/** A read of GitHub: its value, or the item saying why it failed. */
export type Read<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly item: Item };

/** The text for a read, new with this verdict, that GitHub refused or
 * answered in a shape setup doesn't know. */
export function couldntRead(what: string, reason: string): string {
  return (
    `Couldn't read ${what} from GitHub, so setup can't tell whether ` +
    `protection is finished:\n${reason}\nRun ${RERUN_INIT} again once GitHub answers.`
  );
}

/** The text for a CodeQL read setup made before this verdict existed:
 * default setup, or the analyses. */
export function unreadableMessage(reason: string): string {
  return (
    "Couldn't read CodeQL's state from GitHub, so setup didn't turn it on " +
    `or require it:\n${reason}\nRun ${RERUN_INIT} again once GitHub answers.`
  );
}

export function failedRead<T>(row: Row, text: string): Read<T> {
  return { ok: false, item: { row, text } };
}

export function unexpectedReply(path: string): string {
  return `unexpected reply from ${path}`;
}

/** Names joined for a sentence: "a", "a and b", "a, b and c". */
export function listed(names: readonly string[]): string {
  const last = names.at(-1) ?? "";
  return names.length <= 1
    ? last
    : `${names.slice(0, -1).join(", ")} and ${last}`;
}

/** The repository's API path. Names come from the remote URL, so they are
 * encoded rather than trusted to be path-safe. */
export function repoPath(origin: GithubOrigin): string {
  return `repos/${encodeURIComponent(origin.owner)}/${encodeURIComponent(origin.repo)}`;
}

/** gh's message for a failed call: stderr, or stdout when stderr is empty. */
export function ghError(result: {
  readonly stdout: string;
  readonly stderr: string;
}): string {
  return (result.stderr || result.stdout).trim();
}
