// The data side of merge's fake world: what the scripted repository and
// GitHub start out as, before a test changes the one thing it is about.
// Plain data with no state of its own, so each test gets a fresh copy from
// defaultWorld(); world.ts turns it into git and gh answers.

import type { GhResult } from "../../seams/gh.ts";

export const HEAD = "a".repeat(40);
export const MERGED_IN = "b".repeat(40);
/** Where the branch left main, and main's tip in the primary checkout. */
export const BASE = "c".repeat(40);
/** What a push made after GitHub accepted the merge moved origin's branch to. */
export const REMOTE_NEWER = "9".repeat(40);
/** A commit made on the local branch after GitHub accepted the merge. */
export const LOCAL_NEWER = "8".repeat(40);
/** A commit the gate made in the branch's worktree while it ran. */
export const GATE_COMMIT = "7".repeat(40);

/** A check run as merge's query of GitHub's API prints it. What a test
 * leaves out is filled in by `checkRunRow`. */
export interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  /** Higher for each new check run; its place in the list by default. */
  id?: number;
  /** The check suite (one per workflow run) the run belongs to; by default
   * the default world's one workflow run's. */
  suite?: number;
  /** GitHub Actions by default. */
  app?: number;
}

/** A workflow run as merge's query prints it: by default the first attempt
 * of workflow 10 on a pull request, finished and passed. */
export interface WorkflowRun {
  id: number;
  suite: number;
  workflow?: number;
  name?: string;
  event?: string;
  attempt?: number;
  status?: string;
  conclusion?: string | null;
}

const ACTIONS = 15368;

export function checkRunRow(run: CheckRun, index: number) {
  return { id: index + 1, suite: 1, app: ACTIONS, ...run };
}

export function workflowRunRow(run: WorkflowRun) {
  const defaults = { workflow: 10, name: "CI", event: "pull_request" };
  const { status = "completed" } = run;
  const conclusion = status === "completed" ? "success" : null;
  return { ...defaults, attempt: 1, status, conclusion, ...run };
}

/** A list as gh prints it for merge's --jq filters: a line for each page of
 * 100, each with the count of the whole list. An empty list is one page. */
export function listPages(
  rows: readonly object[],
  total = rows.length,
): string {
  const pages = Math.max(1, Math.ceil(rows.length / 100));
  return Array.from({ length: pages }, (_, page) =>
    JSON.stringify({
      total,
      items: rows.slice(page * 100, (page + 1) * 100),
    }),
  ).join("\n");
}

/** What GitHub lists when it isn't asked for every attempt, as recorded for
 * a job that failed and was skipped on the rerun: the newest check run of
 * the name alone, so the failure is gone. */
export function latestOnly<
  T extends { id: number; suite: number; name: string },
>(rows: readonly T[]): T[] {
  return rows.filter(
    (row) =>
      !rows.some(
        (other) =>
          other.suite === row.suite &&
          other.name === row.name &&
          other.id > row.id,
      ),
  );
}

export interface World {
  pr: {
    number: number;
    title: string;
    body: string;
    state: string;
    isDraft: boolean;
    baseRefName: string;
    headRefName: string;
    isCrossRepository: boolean;
  };
  /** headRefOid on each read of the pull request; the last one repeats. */
  heads: string[];
  /** Local branch tip, or undefined for no local branch. */
  localTip: string | undefined;
  behind: boolean;
  /** Exit code of the gate merge runs after bringing a branch up to date. */
  gateExit: number;
  /** What the gate leaves behind in the worktree once it has run: nothing,
   * a new commit (GATE_COMMIT), or a changed tracked file. */
  gateEffect: "none" | "commits" | "dirties";
  dirty: boolean;
  /** Extra worktree entries after the primary one, in porcelain form. */
  worktrees: string;
  /** Check runs on each read; the last one repeats. */
  checkRuns: CheckRun[][];
  /** Workflow runs on each read; the last one repeats. */
  workflowRuns: WorkflowRun[][];
  statuses: { context: string; state: string }[];
  required: string[];
  alertsForPr: { number: number; rule: string; path: string }[] | "not-set-up";
  alertsOnDefault: { number: number; rule: string; path: string }[];
  /** GitHub's comparison of the dependencies at the pull request's base and
   * head, and its open Dependabot alerts: each list whole, a page a line. */
  dependencyComparison: GhResult;
  dependabotAlerts: GhResult;
  changedFiles: string[];
  packageBefore: string;
  packageAfter: string;
  /** Other files' contents where the branched-off commit and the head have
   * them; a missing side doesn't exist there. A changed file not named here
   * is on both sides, with different text. */
  otherFiles: Record<string, { before?: string; after?: string }>;
  coAuthors: string;
  /** How many merge requests GitHub refuses before it accepts one. */
  mergeRefusals: number;
  /** origin's branch once GitHub has merged: deleted with the merge, still
   * at the head GitHub accepted, or moved on to REMOTE_NEWER by a push. */
  remoteAfterMerge: "deleted" | "accepted" | "moved";
  /** The local branch gains LOCAL_NEWER once GitHub has merged. */
  localCommitAfterMerge: boolean;
  /** stderr of a deletion push that fails for a reason other than its lease
   * (a rule or a permission, say); undefined when origin applies the lease. */
  deletionError: string | undefined;
  incidents: number;
  /** Bypassed rule suites on the default branch, one JSON object a line, as
   * the listing's --jq prints them. Each one went past the judge. */
  bypasses: string;
}

const NO_ITEMS: GhResult = {
  code: 0,
  stdout: "[]\n",
  stderr: "",
  notFound: false,
};

export function defaultWorld(): World {
  return {
    pr: {
      number: 7,
      title: "feat(x): add x",
      body: "Adds x.\n\n- add the x command\n- document x\n",
      state: "OPEN",
      isDraft: false,
      baseRefName: "main",
      headRefName: "feat/x",
      isCrossRepository: false,
    },
    heads: [HEAD],
    localTip: HEAD,
    behind: false,
    gateExit: 0,
    gateEffect: "none",
    dirty: false,
    worktrees: `worktree /wt/x\nHEAD ${HEAD}\nbranch refs/heads/feat/x\n`,
    checkRuns: [[{ name: "gate", status: "completed", conclusion: "success" }]],
    workflowRuns: [[{ id: 100, suite: 1 }]],
    statuses: [],
    required: [],
    alertsForPr: [],
    alertsOnDefault: [],
    dependencyComparison: NO_ITEMS,
    dependabotAlerts: NO_ITEMS,
    changedFiles: ["src/x.ts"],
    packageBefore:
      '{"devDependencies":{"@londontypescript/temple-bar":"0.0.4"}}',
    packageAfter:
      '{"devDependencies":{"@londontypescript/temple-bar":"0.0.4"}}',
    otherFiles: {},
    coAuthors:
      "Co-authored-by: Ada <ada@example.com>\n\nCo-Authored-By: ada <ADA@example.com>\nCo-authored-by: Bob <bob@example.com>\n",
    mergeRefusals: 0,
    remoteAfterMerge: "deleted",
    localCommitAfterMerge: false,
    deletionError: undefined,
    incidents: 3,
    bypasses: "",
  };
}
