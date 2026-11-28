// Whether CodeQL has analysed the default branch, language by language, and
// what its runs there say. GitHub's `code_scanning` rule passes when no
// analysis exists at all, so a required rule proves nothing by itself: setup
// is finished only when every language has an analysis that didn't fail,
// and no newer CodeQL run failed after it.
//
// Lists are read conservatively: a language absent from the one page of
// analyses counts as unanalysed, and runs come from CodeQL's own workflow
// (a list of every run is crowded by Dependabot's), ignoring forks' runs.

import type { Context } from "../context.ts";
import {
  canonicalLanguage,
  JAVASCRIPT_TYPESCRIPT,
} from "./codeql-languages.ts";
import {
  couldntRead,
  failedRead,
  repoPath,
  unexpectedReply,
  unreadableMessage,
  type Read,
} from "./protection-items.ts";
import type { GithubOrigin } from "./requirements.ts";
import { field, readJson } from "./ruleset-update.ts";

export interface Analysis {
  readonly category: string;
  readonly error: string;
  readonly createdAt: number;
}

export interface CompletedRun {
  readonly conclusion: string;
  readonly startedAt: number;
  readonly url: string;
}

export interface CodeQlRuns {
  /** The newest run still going, by its page: none when undefined. */
  readonly underWay?: string;
  readonly newestCompleted?: CompletedRun;
}

/** GitHub's answer when a repository has no analyses at all: that 404 and
 * its text, never any reply that merely mentions 404. */
function isNoAnalysis(error: string): boolean {
  return /^gh: no analysis found \(HTTP 404\)$/im.test(error);
}

function time(value: unknown): number | undefined {
  const parsed = typeof value === "string" ? Date.parse(value) : Number.NaN;
  return Number.isNaN(parsed) ? undefined : parsed;
}

const PAGE = 100;

/** The default branch's CodeQL analyses, newest first. */
export async function readAnalyses(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  branch: string,
): Promise<Read<Analysis[]>> {
  const ref = encodeURIComponent(`refs/heads/${branch}`);
  const path =
    `${repoPath(origin)}/code-scanning/analyses?ref=${ref}&tool_name=CodeQL` +
    `&sort=created&direction=desc&per_page=${String(PAGE)}`;
  const read = await readJson(ctx, repoRoot, path);
  if (!read.ok) {
    return isNoAnalysis(read.error)
      ? { ok: true, value: [] }
      : failedRead("N1", unreadableMessage(read.error));
  }
  const entries: unknown[] = Array.isArray(read.value) ? read.value : [];
  const analyses = entries.map((entry) => {
    const category = field(entry, "category");
    const error = field(entry, "error");
    const createdAt = time(field(entry, "created_at"));
    return typeof category === "string" &&
      typeof error === "string" &&
      createdAt !== undefined
      ? { category, error, createdAt }
      : undefined;
  });
  return Array.isArray(read.value) &&
    analyses.every((entry) => entry !== undefined)
    ? { ok: true, value: analyses }
    : failedRead("N2", unreadableMessage(unexpectedReply(path)));
}

/** Where GitHub lists the workflow behind CodeQL's default setup. */
const CODEQL_WORKFLOW = "dynamic/github-code-scanning/codeql";

const UNDER_WAY = new Set([
  "queued",
  "in_progress",
  "waiting",
  "requested",
  "pending",
]);

function fullPage(what: string, count: number): string | undefined {
  return count >= PAGE
    ? `GitHub listed ${String(PAGE)} ${what}, the most one read returns, so the list may be incomplete`
    : undefined;
}

interface Run {
  readonly status: string;
  readonly conclusion: unknown;
  readonly startedAt: number;
  readonly url: string;
  readonly ours: boolean;
}

function asRun(entry: unknown, fullName: string): Run | undefined {
  const status = field(entry, "status");
  const url = field(entry, "html_url");
  // A finished run is dated by its latest attempt only: falling back to
  // when it was first created could put a failed rerun behind an older
  // good analysis.
  const startedAt =
    time(field(entry, "run_started_at")) ??
    (status === "completed" ? undefined : time(field(entry, "created_at")));
  const head = field(entry, "head_repository");
  const name = head === null ? null : field(head, "full_name");
  if (name !== null && typeof name !== "string") {
    return undefined;
  }
  // GitHub names are case-insensitive. A fork's branch can be called the
  // same, and a deleted fork leaves no head repository at all; a fork's run
  // decides nothing, so only this repository's runs must be well formed.
  const ours = typeof name === "string" && name.toLowerCase() === fullName;
  const known =
    typeof status === "string" &&
    (status === "completed" || UNDER_WAY.has(status));
  if (ours && (!known || typeof url !== "string" || startedAt === undefined)) {
    return undefined;
  }
  return {
    status: String(status),
    conclusion: field(entry, "conclusion"),
    startedAt: startedAt ?? 0,
    url: String(url),
    ours,
  };
}

/** CodeQL's runs on the default branch: one still going, and the newest
 * that finished, by when its latest attempt started (so a rerun counts from
 * when it ran). `fullName` is the repository's name as GitHub gives it now:
 * after a rename, origin's old name would make every run look like a
 * fork's.
 *
 * Known limit: GitHub lists runs by when they were created, so a rerun of
 * a run older than the newest 100 isn't seen. */
export async function readCodeQlRuns(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  branch: string,
  fullName: string,
): Promise<Read<CodeQlRuns>> {
  const what = "CodeQL's runs";
  const listPath = `${repoPath(origin)}/actions/workflows?per_page=${String(PAGE)}`;
  const list = await readJson(ctx, repoRoot, listPath);
  if (!list.ok) {
    return failedRead("N1", couldntRead(what, list.error));
  }
  const workflows = field(list.value, "workflows");
  if (
    !Array.isArray(workflows) ||
    !workflows.every(
      (entry: unknown) =>
        typeof field(entry, "path") === "string" &&
        typeof field(entry, "id") === "number",
    )
  ) {
    return failedRead("N2", couldntRead(what, unexpectedReply(listPath)));
  }
  const codeQl: unknown = workflows.find(
    (entry: unknown) => field(entry, "path") === CODEQL_WORKFLOW,
  );
  if (codeQl === undefined) {
    const cut = fullPage("workflows", workflows.length);
    return cut === undefined
      ? { ok: true, value: {} }
      : failedRead("N1", couldntRead(what, cut));
  }
  const id = field(codeQl, "id");
  if (typeof id !== "number") {
    return failedRead("N2", couldntRead(what, unexpectedReply(listPath)));
  }
  const runsPath =
    `${repoPath(origin)}/actions/workflows/${String(id)}/runs?branch=` +
    `${encodeURIComponent(branch)}&per_page=${String(PAGE)}`;
  const read = await readJson(ctx, repoRoot, runsPath);
  if (!read.ok) {
    return failedRead("N1", couldntRead(what, read.error));
  }
  const listed = field(read.value, "workflow_runs");
  const runs = Array.isArray(listed)
    ? listed.map((entry: unknown) => asRun(entry, fullName.toLowerCase()))
    : [undefined];
  if (!runs.every((run) => run !== undefined)) {
    return failedRead("N2", couldntRead(what, unexpectedReply(runsPath)));
  }
  const ours = runs.filter((run) => run.ours);
  const newest = (list: readonly Run[]) =>
    list.reduce<Run | undefined>(
      (best, run) =>
        best === undefined || run.startedAt > best.startedAt ? run : best,
      undefined,
    );
  const going = newest(ours.filter((run) => UNDER_WAY.has(run.status)));
  const done = newest(ours.filter((run) => run.status === "completed"));
  const cut = done === undefined ? fullPage("runs", runs.length) : undefined;
  if (cut !== undefined) {
    return failedRead("N1", couldntRead(what, cut));
  }
  return {
    ok: true,
    value: {
      ...(going === undefined ? {} : { underWay: going.url }),
      ...(done === undefined
        ? {}
        : {
            newestCompleted: {
              conclusion: String(done.conclusion),
              startedAt: done.startedAt,
              url: done.url,
            },
          }),
    },
  };
}

export type LanguageStatus =
  | { readonly kind: "not-covered" }
  | { readonly kind: "failed-analysis"; readonly error: string }
  | { readonly kind: "failed-run"; readonly run: CompletedRun }
  | { readonly kind: "analysed" }
  | { readonly kind: "none" };

const GOOD_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

function categoriesOf(language: string): string[] {
  return language === JAVASCRIPT_TYPESCRIPT
    ? [JAVASCRIPT_TYPESCRIPT, "javascript", "typescript"].map(
        (name) => `/language:${name}`,
      )
    : [`/language:${language}`];
}

/** Whether default setup's list covers a language, its aliases counted. */
export function isCovered(
  scanned: readonly string[],
  language: string,
): boolean {
  return scanned.some((name) => canonicalLanguage(name) === language);
}

/** One language's state. A newer failed run is never hidden by an older
 * good analysis: its latest attempt's start is compared with that
 * analysis. */
export function languageStatus(
  language: string,
  covered: boolean,
  analyses: readonly Analysis[],
  runs: CodeQlRuns,
): LanguageStatus {
  if (!covered) {
    return { kind: "not-covered" };
  }
  const categories = categoriesOf(language);
  const mine = analyses
    .filter((analysis) => categories.includes(analysis.category))
    .sort((a, b) => b.createdAt - a.createdAt);
  const [latest] = mine;
  if (latest !== undefined && latest.error !== "") {
    return { kind: "failed-analysis", error: latest.error };
  }
  const run = runs.newestCompleted;
  if (
    run !== undefined &&
    !GOOD_CONCLUSIONS.has(run.conclusion) &&
    (latest === undefined || run.startedAt > latest.createdAt)
  ) {
    return { kind: "failed-run", run };
  }
  return latest === undefined ? { kind: "none" } : { kind: "analysed" };
}
