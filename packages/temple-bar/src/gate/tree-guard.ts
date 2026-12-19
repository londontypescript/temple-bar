// The gate's guard over the files it judges. The checks read them from disk
// for minutes, so an edit made and undone meanwhile can make a broken check
// pass, and the same files afterwards prove nothing. The guard takes a
// snapshot of every file git lists before the checks and another after them,
// and any difference fails the run.
//
// It compares what the disk keeps about each file, not the contents: an edit
// put back restores the contents, but moves the file's ctime. What it can't
// see, an edit undone within one tick of the disk's clock included, is in
// docs/enforcement.md.

import path from "node:path";

import type { Context } from "../context.ts";
import { splitNul, undecodable } from "../leftovers/paths.ts";
import type { EntryStamp } from "../seams/fs.ts";
import type { PlanRun } from "./plan-run.ts";
import type { CheckOutcome } from "./report.ts";

const TREE_CHECK = "unchanged tree";

/** How many lines of paths a message holds. */
const MOST_LINES = 10;

/** How many entries are read from the disk at a time. */
const AT_ONCE = 64;

/** "absent": git lists it, but nothing is there, as after a deletion that
 * isn't staged. */
type Entry = EntryStamp | "absent";

/** Every path git lists, as git writes it, with what is there. */
type Tree = ReadonlyMap<string, Entry>;

export interface TreeGuard {
  /** Takes the second snapshot and compares it with the first. When they
   * differ, or it can't be read, says so on stderr and returns the failure
   * to count with the run's outcomes. Never throws. Only the first call does
   * any of that; the others return its result. */
  settle(): Promise<CheckOutcome | undefined>;
}

/** Why a snapshot couldn't be taken, one line for each cause. */
class UnreadableTree extends Error {
  readonly causes: readonly string[];
  constructor(causes: readonly string[]) {
    super(causes.join("\n"));
    this.causes = causes;
  }
}

/** `text` in quotes, safe inside any line of a message, and still JSON that
 * reads back as it was. A line break in a name can't start a line of its
 * own, and no name can hold `##[`, which GitHub's runner obeys as a command
 * anywhere in a line. */
function quoted(text: string): string {
  return JSON.stringify(text).replaceAll("##[", "#\\u0023[");
}

/** At most MOST_LINES of `lines`, indented, and how many were left out. */
function firstLines(lines: readonly string[]): string {
  const more = lines.length - MOST_LINES;
  return [
    ...lines.slice(0, MOST_LINES),
    ...(more > 0 ? [`...and ${String(more)} more`] : []),
  ]
    .map((line) => `  ${line}`)
    .join("\n");
}

function causesOf(error: unknown): string {
  return firstLines(
    error instanceof UnreadableTree ? error.causes : [quoted(String(error))],
  );
}

/**
 * Whether a line git printed while listing leaves the list whole. Both kinds
 * appear on every run inside an agent's macOS sandbox:
 *
 * - `git: ...` comes from Apple's wrapper around git, never from git.
 * - The user's own ignore file can't be opened. It ranks below every other,
 *   so without it git can only list more. Its path is always absolute, and a
 *   path in the checkout never is, so no name in it can pass for this one.
 */
function leavesListWhole(line: string): boolean {
  const unopened = /^warning: unable to access '(.+)': [^']*$/.exec(line)?.[1];
  return (
    line.startsWith("git: ") ||
    (unopened !== undefined &&
      path.isAbsolute(unopened) &&
      unopened.endsWith("/git/ignore"))
  );
}

/** The paths git lists, each once. Throws unless the list is certainly
 * whole: git exits 0 having left out a folder it couldn't open, or files
 * that a .gitignore it couldn't read brings back, and only warns. Any other
 * line is taken for such a warning, since git translates them. */
async function listTree(ctx: Context): Promise<string[]> {
  const { code, stdout, stderr } = await ctx.git.run(
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    ctx.cwd,
  );
  if (code !== 0) {
    const said = stderr.trim();
    throw new UnreadableTree([
      `git ls-files failed in ${quoted(ctx.cwd)}: ${said === "" ? "no output" : quoted(said)}`,
    ]);
  }
  const warnings = stderr
    .split(/\r?\n/)
    .filter((line) => line !== "" && !leavesListWhole(line));
  if (warnings.length > 0) {
    throw new UnreadableTree(
      warnings.map((line) => `git ls-files said ${quoted(line)}`),
    );
  }
  const names = splitNul(stdout);
  if (names === undefined) {
    throw new UnreadableTree([
      "git ls-files printed a list that was cut short",
    ]);
  }
  // Two such names could have become the same one.
  const unnamed = names.filter(undecodable);
  if (unnamed.length > 0) {
    throw new UnreadableTree(
      unnamed.map((name) => `${quoted(name)} (not a UTF-8 name)`),
    );
  }
  // git repeats a path that is in a merge conflict.
  return [...new Set(names)];
}

/** An error's code, never its message, which repeats the path as it is. */
function codeOf(error: unknown): string {
  return error instanceof Error && "code" in error
    ? String(error.code)
    : "unknown error";
}

async function readTree(ctx: Context): Promise<Tree> {
  const names = await listTree(ctx);
  const tree = new Map<string, Entry>();
  const unreadable = new Map<string, string>();
  const read = async (name: string): Promise<void> => {
    // git ends a nested repository's name with a slash, and with the slash
    // the system would follow a link put in its place.
    const entry = path.join(ctx.cwd, name.replace(/\/$/, ""));
    try {
      tree.set(name, (await ctx.fs.stamp(entry)) ?? "absent");
    } catch (error) {
      unreadable.set(name, codeOf(error));
    }
  };
  for (let start = 0; start < names.length; start += AT_ONCE) {
    await Promise.all(names.slice(start, start + AT_ONCE).map(read));
  }
  if (unreadable.size > 0) {
    throw new UnreadableTree(
      [...unreadable.keys()]
        .sort()
        .map((name) => `${quoted(name)} (${unreadable.get(name) ?? ""})`),
    );
  }
  return tree;
}

/** What differs between two stamps, in the message's words. */
function differing(before: EntryStamp, after: EntryStamp): string[] {
  // A folder here is a submodule or a nested repository. Its size and times
  // move whenever anything inside it is built.
  const folder = before.kind === "directory" && after.kind === "directory";
  const fields: [string, boolean][] = [
    ["type", before.kind !== after.kind],
    [
      "identity",
      before.device !== after.device || before.inode !== after.inode,
    ],
    ["size", !folder && before.size !== after.size],
    ["mtime", !folder && before.mtimeNs !== after.mtimeNs],
    ["ctime", !folder && before.ctimeNs !== after.ctimeNs],
  ];
  return fields.filter(([, differs]) => differs).map(([name]) => name);
}

/** What happened to the entry at one path, or undefined when nothing did. */
function changeOf(
  before: Entry | undefined,
  after: Entry | undefined,
): { readonly what: string; readonly fields: string } | undefined {
  if (before === after) return undefined;
  if (before === undefined) return { what: "added", fields: "" };
  if (after === undefined) return { what: "removed", fields: "" };
  if (before === "absent") return { what: "added", fields: "" };
  if (after === "absent") return { what: "removed", fields: "" };
  const fields = differing(before, after).join(", ");
  return fields === "" ? undefined : { what: "changed", fields };
}

/** A line for every path that differs, sorted by path. */
function changesBetween(before: Tree, after: Tree): string[] {
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  return names.flatMap((name) => {
    const change = changeOf(before.get(name), after.get(name));
    if (change === undefined) return [];
    const { what, fields } = change;
    const also =
      fields === "ctime"
        ? "; a permission change, a rename or a hard link does that too"
        : "";
    const line = `${what.padEnd(7)}  ${quoted(name)}`;
    return [fields === "" ? line : `${line} (${fields}${also})`];
  });
}

/** Takes the first snapshot. Throws, saying no check ran, when the tree
 * can't be read: nothing could vouch for the checks afterwards. */
export async function guardTree(ctx: Context): Promise<TreeGuard> {
  let before: Tree;
  try {
    before = await readTree(ctx);
  } catch (error) {
    throw new Error(
      `the tree could not be read, so no check ran:\n${causesOf(error)}`,
      { cause: error },
    );
  }

  const compare = async (): Promise<CheckOutcome | undefined> => {
    let changes: string[];
    try {
      changes = changesBetween(before, await readTree(ctx));
    } catch (error) {
      ctx.stderr.write(
        `gate: the tree could not be read again after the checks, so it may have changed while the gate ran and this result can't be trusted:\n${causesOf(error)}\n`,
      );
      return {
        name: TREE_CHECK,
        status: "failed",
        detail: "could not be read again",
      };
    }
    if (changes.length === 0) return undefined;
    ctx.stderr.write(
      [
        "gate: the tree changed while the gate ran, so this result can't be trusted:",
        firstLines(changes),
        "  Leave this checkout alone while the gate runs, then run it again. If a script the gate runs wrote these files, have git ignore them, or write them before the gate.",
        "",
      ].join("\n"),
    );
    return {
      name: TREE_CHECK,
      status: "failed",
      detail: `${String(changes.length)} path(s)`,
    };
  };
  let settled: Promise<CheckOutcome | undefined> | undefined;
  return { settle: () => (settled ??= compare()) };
}

/** `run` with the guard's failure, if there is one, among its outcomes. The
 * closing report and the exit code both have to come from this run: from
 * the original, a report that says failed could come with exit 0. */
export function withTreeOutcome(
  run: PlanRun,
  failure: CheckOutcome | undefined,
): PlanRun {
  return failure === undefined
    ? run
    : { ...run, outcomes: [...run.outcomes, failure] };
}
