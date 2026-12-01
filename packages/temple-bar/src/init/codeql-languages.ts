// Which languages CodeQL should scan on the default branch, read from what
// is there at one commit: `actions` when it has GitHub Actions workflows,
// `javascript-typescript` when GitHub's language list or the branch's files
// show TypeScript or JavaScript. Either source is enough, so a language is
// never missed. Setup sets only these two; any other language GitHub adds
// itself must still be analysed (codeql-analyses.ts).

import type { Context } from "../context.ts";
import type { GithubOrigin } from "./requirements.ts";
import { field, readJson } from "./ruleset-update.ts";
import {
  couldntRead,
  failedRead,
  repoPath,
  unexpectedReply,
  type Read,
} from "./protection-items.ts";

const ACTIONS = "actions";
const JAVASCRIPT_TYPESCRIPT = "javascript-typescript";

/** CodeQL's alternative names for a language, from its documentation:
 * each is the same extractor as its standard name. GitHub's default setup
 * read lists them (after a TypeScript merge it listed `javascript` and
 * `typescript` beside `javascript-typescript`), but its PATCH accepts only
 * the standard names and refuses the rest with a 422. A Map, so a name
 * GitHub lists can never match an object's own properties. */
const ALTERNATIVE_NAMES: ReadonlyMap<string, readonly string[]> = new Map([
  ["c-cpp", ["c", "cpp"]],
  ["java-kotlin", ["java", "kotlin"]],
  [JAVASCRIPT_TYPESCRIPT, ["javascript", "typescript"]],
]);

/** A language's standard name: an alternative name maps to it, and every
 * other name, standard or unknown, is left as it is. */
export function canonicalLanguage(name: string): string {
  for (const [standard, alternatives] of ALTERNATIVE_NAMES) {
    if (alternatives.includes(name)) {
      return standard;
    }
  }
  return name;
}

/** Each language once, under its standard name, in the order first listed. */
export function canonicalLanguages(names: readonly string[]): string[] {
  return [...new Set(names.map(canonicalLanguage))];
}

/** Every name a language goes by: its standard name, then its alternatives. */
export function languageNames(language: string): string[] {
  return [language, ...(ALTERNATIVE_NAMES.get(language) ?? [])];
}

const WORKFLOW_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$/;
const SCRIPT_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

/** The branch's files, as one read of its tree lists them. */
export interface BranchFiles {
  readonly paths: readonly string[];
  /** GitHub cut the list short, so a file missing from it proves nothing. */
  readonly truncated: boolean;
}

export interface MainLanguages {
  /** What the default branch is shown to hold: `actions` first. */
  readonly languages: readonly string[];
  /** The tree was cut short and neither it nor GitHub's language list
   * showed TypeScript or JavaScript, so setup can't tell. */
  readonly unsure: boolean;
}

/** Pure: which languages the branch holds. `files` is undefined for an
 * empty repository. */
export function detectLanguages(input: {
  readonly workflowPresent: boolean;
  readonly languages: Readonly<Record<string, unknown>>;
  readonly files: BranchFiles | undefined;
}): MainLanguages {
  const paths = input.files?.paths ?? [];
  const actions =
    input.workflowPresent || paths.some((path) => WORKFLOW_FILE.test(path));
  const scripts =
    "TypeScript" in input.languages ||
    "JavaScript" in input.languages ||
    paths.some((path) =>
      SCRIPT_EXTENSIONS.some((extension) => path.endsWith(extension)),
    );
  return {
    languages: [
      ...(actions ? [ACTIONS] : []),
      ...(scripts ? [JAVASCRIPT_TYPESCRIPT] : []),
    ],
    unsure: !scripts && input.files?.truncated === true,
  };
}

/** GitHub's answer for a repository with no commits at all: nothing is on
 * the default branch. */
export function isEmptyRepository(error: string): boolean {
  return /\bHTTP 409\b/.test(error) && /repository is empty/i.test(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** GitHub's language list: name to bytes. */
export async function readLanguageList(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
): Promise<Read<Record<string, unknown>>> {
  const what = "the repository's languages";
  const path = `${repoPath(origin)}/languages`;
  const read = await readJson(ctx, repoRoot, path);
  if (!read.ok) {
    return failedRead("N1", couldntRead(what, read.error));
  }
  return isRecord(read.value) &&
    Object.values(read.value).every((bytes) => typeof bytes === "number")
    ? { ok: true, value: read.value }
    : failedRead("N2", couldntRead(what, unexpectedReply(path)));
}

/** Every blob in the tree at `sha`, read in one request. */
export async function readBranchFiles(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  sha: string,
): Promise<Read<BranchFiles>> {
  const what = "the default branch's files";
  const path = `${repoPath(origin)}/git/trees/${encodeURIComponent(sha)}?recursive=1`;
  const read = await readJson(ctx, repoRoot, path);
  if (!read.ok) {
    return isEmptyRepository(read.error)
      ? { ok: true, value: { paths: [], truncated: false } }
      : failedRead("N1", couldntRead(what, read.error));
  }
  const tree = field(read.value, "tree");
  const truncated = field(read.value, "truncated");
  const entries = Array.isArray(tree) ? tree : undefined;
  if (
    entries === undefined ||
    typeof truncated !== "boolean" ||
    !entries.every(
      (entry: unknown) =>
        typeof field(entry, "path") === "string" &&
        typeof field(entry, "type") === "string",
    )
  ) {
    return failedRead("N2", couldntRead(what, unexpectedReply(path)));
  }
  return {
    ok: true,
    value: {
      paths: entries
        .filter((entry: unknown) => field(entry, "type") === "blob")
        .map((entry: unknown) => String(field(entry, "path"))),
      truncated,
    },
  };
}
