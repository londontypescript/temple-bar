// What setup's verdict on GitHub protection lists: one item per state that
// isn't finished, each tagged with its row so the list prints in a fixed
// order (problems first, then what is only pending), and the text a read
// that failed gives. See docs/adr/0004-github-settings-temple-bar-applies.md,
// decision 25.

import { RERUN_INIT, type GithubOrigin } from "./requirements.ts";

/** Every row, in the order items print, each with what it is. The codes
 * are only sort keys: no message prints them. Problems (N) end setup
 * non-zero; the pending rows (P) are the only states it ends 0 in without
 * finishing. */
const ROWS = [
  "N1", // a read GitHub refused, or a page that may be incomplete
  "N2", // a read GitHub answered in a shape setup doesn't know
  "N3", // the CodeQL change failed
  "N4", // a language's latest analysis, or a newer CodeQL run, failed
  "N5", // CodeQL scans a language but hasn't analysed it, and isn't running
  "N6", // CodeQL doesn't scan a language the branch has; or setup can't confirm
  "N6b", // GitHub accepted the CodeQL change but shows no sign of it
  "N7", // CodeQL code scanning is off
  "N8", // the gate or title workflow is missing beside the judge's
  "N8b", // the judge's check is required but its workflow is missing
  "N9", // a CodeQL entry weaker than setup's
  "N10", // the judge's ruleset: its bypass list, enforcement or source
  "N10q", // putting the judge's bypass list back failed or didn't take
  "N11", // the user's "no", or no terminal to ask in
  "N12", // the branch's ruleset isn't setup's
  "N13", // setup's `main` ruleset isn't active
  "N14", // another change on GitHub failed
  "N15", // the squash merge defaults are unreadable or differ
  "N16", // the repository is private
  "N17a", // the `main` ruleset's rules are missing or weakened
  "N17b", // the judge's check is required loosely
  "N17c", // the gate or title check is required loosely
  "N17d", // a rule is missing for no reason of its own
  "N19", // a full page of effective rules
  "N20", // the judge's bypass list is hidden from this user
  "N21", // a truncated tree that can't show TypeScript or JavaScript
  "N22", // the default branch or the judge changed while setup ran
  "P1", // the judge workflow isn't on the default branch yet
  "P1b", // nothing for CodeQL to scan yet, while P1 holds
  "P2a", // setup has just changed CodeQL and its analysis is coming
  "P2b", // CodeQL's run is under way for a language it scans
  "P2c", // a language not scanned yet while a CodeQL run is under way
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

/** The most entries one read of a GitHub list returns. */
export const PAGE = 100;

/** Why a list GitHub filled to the page is never read as the whole list:
 * undefined when it isn't full. */
export function fullPage(what: string, count: number): string | undefined {
  return count >= PAGE
    ? `GitHub listed ${String(PAGE)} ${what}, the most one read returns, so the list may be incomplete`
    : undefined;
}

export function lowerFirst(text: string): string {
  return `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

/** gh's message for a failed call: stderr, or stdout when stderr is empty. */
export function ghError(result: {
  readonly stdout: string;
  readonly stderr: string;
}): string {
  return (result.stderr || result.stdout).trim();
}
