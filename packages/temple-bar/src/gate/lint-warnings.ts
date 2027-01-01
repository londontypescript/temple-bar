// Whether a package's `lint` script lets warnings pass. A linter that finds
// only warnings exits 0, so without its deny-warnings flag a warning would
// pass the gate, `ready` and CI. The project still picks its tools: only
// ESLint, oxlint and Biome are read, and only their flag counts, never a
// config file, so the rule is easy to check and to fix.
//
// The script is read by a small, fixed grammar, not a shell parser:
// anything outside it that names one of the three tools is refused as
// unreadable rather than guessed at. See
// docs/adr/0015-every-package-checked-and-guarded.md.
//
// A script that hands off to a pnpm workspace run, turbo or nx is refused
// too: what then runs is in other packages, where the gate doesn't follow.

import {
  ASSIGNMENT,
  handOffs,
  referenced,
  scriptText,
  splitWords,
  type HandOff,
  type Scripts,
  type Word,
} from "./lint-script.ts";

const TOOLS = ["eslint", "oxlint", "biome"] as const;
export type LintTool = (typeof TOOLS)[number];

/** The flag each tool needs before a warning fails it. */
export const DENY_WARNINGS_FLAG: Readonly<Record<LintTool, string>> = {
  eslint: "--max-warnings 0",
  oxlint: "--deny-warnings",
  biome: "--error-on-warnings",
};

/** Biome only lints through these subcommands. */
const BIOME_COMMANDS = new Set(["lint", "check", "ci"]);

export type LintFinding =
  /** One tool call without its flag; `from` is the script that holds it. */
  | {
      readonly kind: "no-flag";
      readonly tool: LintTool;
      readonly command: string;
      readonly from: string;
    }
  /** The script names a tool but steps outside the grammar. */
  | {
      readonly kind: "unreadable";
      readonly tools: readonly LintTool[];
      readonly reason: string;
    }
  /** A tool sits more than one script below `lint`; `chain` is the way down. */
  | {
      readonly kind: "too-deep";
      readonly tool: LintTool;
      readonly chain: readonly string[];
    }
  /** A command hands the linting to something the gate can't follow. */
  | ({ readonly kind: "hand-off" } & HandOff);

/** One command of the script, and the script it came from. */
interface Piece {
  readonly text: string;
  readonly from: string;
}

function namedTools(text: string): LintTool[] {
  return TOOLS.filter((tool) => text.includes(tool));
}

function piecesOf(text: string, from: string): Piece[] {
  return text.split("&&").map((part) => ({ text: part, from }));
}

/** The script's commands, each one that runs another script of the
 * package replaced by that script's commands, one level down only. */
function expand(scripts: Scripts, name: string, text: string): Piece[] {
  return piecesOf(text, name).flatMap((piece) => {
    const target = referenced(piece.text, scripts);
    const targetText =
      target === undefined ? undefined : scriptText(scripts, target);
    if (target === undefined || targetText === undefined) {
      return [piece];
    }
    const replaced = piecesOf(targetText, target);
    return typeof wordsOf(piece.text) === "string"
      ? [piece, ...replaced]
      : replaced;
  });
}

/** A tool reached through a script any deeper than `expand` reads, and the
 * way down to it. Each script is visited once, so a loop ends. */
function deeperTool(
  scripts: Scripts,
  pieces: readonly Piece[],
  chain: readonly string[],
  seen: Set<string>,
): { tool: LintTool; chain: string[] } | undefined {
  for (const piece of pieces) {
    const target = referenced(piece.text, scripts);
    const text = target === undefined ? undefined : scriptText(scripts, target);
    if (target === undefined || text === undefined || seen.has(target)) {
      continue;
    }
    seen.add(target);
    const way =
      chain.at(-1) === piece.from
        ? [...chain, target]
        : [...chain, piece.from, target];
    const [tool] = namedTools(text);
    if (tool !== undefined) {
      return { tool, chain: way };
    }
    const deeper = deeperTool(scripts, piecesOf(text, target), way, seen);
    if (deeper !== undefined) {
      return deeper;
    }
  }
  return undefined;
}

/** Characters the grammar never reads, anywhere in the script, with how a
 * message names each. `&` is only read as half of `&&`, which splits
 * commands before this runs. */
const UNREADABLE: readonly (readonly [RegExp, string])[] = [
  [/[\n\r]/, "a line break"],
  [/;/, '";"'],
  [/\|/, '"|"'],
  [/&/, 'an "&" outside "&&"'],
  [/#/, '"#"'],
  [/\\/, "a backslash"],
  [/\$/, '"$"'],
  [/`/, "a backtick"],
  [/[<>]/, "a redirection"],
];

/** The command's words, or why the grammar can't read it. */
function wordsOf(text: string): Word[] | string {
  for (const [pattern, name] of UNREADABLE) {
    if (pattern.test(text)) {
      return `it holds ${name}`;
    }
  }
  if (text.trim() === "") {
    return 'it has an empty command around "&&"';
  }
  return splitWords(text, /[ \t]/) ?? "it has an unclosed quote";
}

function toolOf(word: string | undefined): LintTool | undefined {
  return TOOLS.find(
    (tool) =>
      word === tool ||
      word === `node_modules/.bin/${tool}` ||
      word?.endsWith(`/node_modules/.bin/${tool}`),
  );
}

/** Where the tool's word is: past leading assignments, then `cross-env`
 * and its assignments, then one runner and its own options. */
function toolIndex(words: readonly Word[]): number {
  let index = 0;
  const at = (offset = 0): string | undefined => words[index + offset]?.value;
  const skipAssignments = (): void => {
    while (ASSIGNMENT.test(words[index]?.raw ?? "")) {
      index += 1;
    }
  };
  skipAssignments();
  if (at() === "cross-env") {
    index += 1;
    skipAssignments();
  }
  if (at() === "pnpm" && (at(1) === "exec" || at(1) === "dlx")) {
    index += 2;
  } else if (at() === "npx") {
    index += 1;
    while (at() === "-y" || at() === "--yes") {
      index += 1;
    }
  }
  return index;
}

function hasFlag(tool: LintTool, args: readonly string[]): boolean {
  if (tool === "oxlint") {
    return args.includes("--deny-warnings");
  }
  if (tool === "biome") {
    return args.includes("--error-on-warnings");
  }
  // The last --max-warnings wins, as it does for ESLint. One whose next word
  // is another option has no value, and leaves that option to be read.
  let limit: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? "";
    if (arg === "--max-warnings") {
      const next = args[index + 1];
      limit = next?.startsWith("--") === false ? next : undefined;
      index += limit === undefined ? 0 : 1;
    } else if (arg.startsWith("--max-warnings=")) {
      limit = arg.slice("--max-warnings=".length);
    }
  }
  return limit === "0";
}

/** One command's finding, if it has one. */
function commandFinding(
  piece: Piece,
  words: readonly Word[],
): LintFinding | undefined {
  const command = piece.text.trim();
  const index = toolIndex(words);
  const tool = toolOf(words[index]?.value);
  const tools = namedTools(command);
  if (tool === undefined) {
    return tools.length === 0
      ? undefined
      : {
          kind: "unreadable",
          tools,
          reason: `"${command}" names ${tools.join(", ")} but doesn't call it in a form the gate reads`,
        };
  }
  let first = index + 1;
  if (tool === "biome") {
    if (!BIOME_COMMANDS.has(words[first]?.value ?? "")) {
      return {
        kind: "unreadable",
        tools,
        reason: `"${command}" runs biome without lint, check or ci`,
      };
    }
    first += 1;
  }
  // Arguments after `--` are passed on, not read by the tool.
  const args = words.slice(first).map((word) => word.value);
  const end = args.indexOf("--");
  const own = end === -1 ? args : args.slice(0, end);
  return hasFlag(tool, own)
    ? undefined
    : { kind: "no-flag", tool, command, from: piece.from };
}

/**
 * What lets warnings pass in the package's `lint` script (`name`), given
 * its scripts, or what hides whether it does: empty when nothing does, or
 * when the script calls none of ESLint, oxlint and Biome and hands off to
 * nothing the gate can't follow.
 */
export function lintScriptFindings(
  scripts: Scripts,
  name = "lint",
): LintFinding[] {
  const text = scriptText(scripts, name);
  if (text === undefined) {
    return [];
  }
  // Before the tools are looked for: a hand-off usually names none of them.
  const unfollowed = handOffs(scripts, name);
  if (unfollowed.length > 0) {
    return unfollowed.map((handOff) => ({ kind: "hand-off", ...handOff }));
  }
  const pieces = expand(scripts, name, text);
  // The script's own commands that run another script were read in place
  // already; only what those scripts run is any deeper.
  const below = pieces.filter((piece) => piece.from !== name);
  const deep = deeperTool(scripts, below, [name], new Set([name]));
  if (deep !== undefined) {
    return [{ kind: "too-deep", ...deep }];
  }
  const tools = namedTools(pieces.map((piece) => piece.text).join("&&"));
  if (tools.length === 0) {
    return [];
  }
  const read: { piece: Piece; words: Word[] }[] = [];
  for (const piece of pieces) {
    const words = wordsOf(piece.text);
    if (typeof words === "string") {
      return [{ kind: "unreadable", tools, reason: words }];
    }
    read.push({ piece, words });
  }
  const findings: LintFinding[] = [];
  for (const { piece, words } of read) {
    const finding = commandFinding(piece, words);
    if (finding?.kind === "unreadable") {
      return [finding];
    }
    // The same call twice (`pnpm lint && eslint .` reads the script's own
    // commands once more) is said once.
    if (
      finding !== undefined &&
      !findings.some((seen) => JSON.stringify(seen) === JSON.stringify(finding))
    ) {
      findings.push(finding);
    }
  }
  return findings;
}
