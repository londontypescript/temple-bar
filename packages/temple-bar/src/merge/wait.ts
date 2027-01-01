// The two waits in a merge, both bounded so merge always ends: for GitHub
// to show the pushed commit as the pull request's head, then for every
// check and workflow run on that exact commit to finish. With them, the
// words for what failed and what is still going. Time comes from the clock
// seam and pauses from the injected sleep, so tests run them instantly.

import type { Context } from "../context.ts";
import type { Check } from "./check-runs.ts";
import {
  readVerdict,
  type Commit,
  type FailedRun,
  type Verdict,
} from "./commit-checks.ts";
import { oneLine, readPullRequest, type PullRequest } from "./github.ts";
import { refuse } from "./refusal.ts";
import type { WorkflowRun } from "./workflow-runs.ts";

export interface Timing {
  /** Pause between two reads of the pull request or its checks. */
  readonly pollMs: number;
  /** How many times to read the pull request's head before giving up. */
  readonly headAttempts: number;
  /** How long to wait for the checks before giving up. */
  readonly checksTimeoutMs: number;
  /** How long to wait for any check at all to appear, when the ruleset
   * requires none by name, before deciding the repository has no CI. */
  readonly noChecksMs: number;
}

export const DEFAULT_TIMING: Timing = {
  pollMs: 15_000,
  headAttempts: 8,
  checksTimeoutMs: 45 * 60_000,
  noChecksMs: 3 * 60_000,
};

export type Sleep = (ms: number) => Promise<void>;

/** GitHub has been seen to keep a pull request's head on an older commit
 * after a push, and the old commit's green checks then look like the new
 * one's. So the head must equal the local tip before any check is trusted. */
export async function waitForHead(
  ctx: Context,
  sleep: Sleep,
  timing: Timing,
  expected: {
    readonly prNumber: number;
    readonly sha: string;
    readonly branch: string;
  },
  cwd: string,
): Promise<PullRequest> {
  let seen = "";
  for (let attempt = 1; attempt <= timing.headAttempts; attempt++) {
    const pullRequest = await readPullRequest(ctx, expected.prNumber, cwd);
    if (pullRequest.headRefOid === expected.sha) {
      return pullRequest;
    }
    seen = pullRequest.headRefOid;
    if (attempt < timing.headAttempts) {
      await sleep(timing.pollMs);
    }
  }
  return refuse(
    `pull request #${String(expected.prNumber)}'s head on GitHub is ${seen}, ` +
      `but the local branch ${expected.branch} is at ${expected.sha}. ` +
      "Push the branch if you haven't. If you have, GitHub hasn't synced the " +
      "pull request: close and reopen it, then run merge again.",
  );
}

function runName(run: WorkflowRun): string {
  return `workflow run "${oneLine(run.name)}" on ${oneLine(run.event)}`;
}

/** Built from the id, so the link is never text a pull request chose. */
function runLink(commit: Commit, run: WorkflowRun): string {
  return `https://github.com/${commit.repository.nameWithOwner}/actions/runs/${String(run.id)}`;
}

function withDetail(check: Check): string {
  return `${oneLine(check.name)} (${oneLine(check.detail)})`;
}

/** Only a failed run is rerun with `--failed`: in a cancelled one, other
 * jobs never ran to an end, and they have to run too. */
function rerun(run: WorkflowRun, checks: readonly Check[]): string {
  const when = run.status === "completed" ? "Run" : "Once it finishes, run";
  const cancelled =
    run.conclusion === "cancelled" ||
    checks.some((check) => check.detail === "cancelled");
  const flag = cancelled ? "" : " --failed";
  return `${when} it again with \`gh run rerun ${String(run.id)}${flag}\`; if GitHub won't, push a new commit.`;
}

const BURIED =
  "Only a success clears it, and what ran after it was skipped or cancelled: push a new commit.";

function wayOutOfChecks(run: WorkflowRun, checks: readonly Check[]): string {
  if (checks.some((check) => check.stuck === "shared")) {
    return "Jobs in it share a name, and GitHub's results for that name don't divide evenly into the run's attempts, so merge can't tell whether the failure was cleared: push a new commit.";
  }
  if (checks.some((check) => check.stuck === "buried")) {
    return BURIED;
  }
  return rerun(run, checks);
}

function wayOutOfRun({ run, buried, hasChecks }: FailedRun): string {
  if (buried) {
    return BURIED;
  }
  return hasChecks || run.conclusion === "cancelled"
    ? rerun(run, [])
    : "It made no check, so it most likely couldn't start, and GitHub won't run it again: push a new commit.";
}

/** What failed on the commit, then one line for each workflow run behind it
 * with its link and the way out; undefined when nothing failed. */
export function describeFailures(
  commit: Commit,
  { failed, failedRuns }: Verdict,
): string | undefined {
  const summary: string[] = [];
  const runs: string[] = [];
  if (failed.length > 0) {
    summary.push(
      `checks failed on ${commit.sha}: ${failed.map(withDetail).join(", ")}`,
    );
  }
  for (const [run, checks] of Map.groupBy(failed, (check) => check.run)) {
    if (run !== undefined) {
      const names = checks.map((check) => oneLine(check.name)).join(", ");
      runs.push(
        `${names}: ${runName(run)}, ${runLink(commit, run)}. ${wayOutOfChecks(run, checks)}`,
      );
    }
  }
  if (failedRuns.length > 0) {
    const names = failedRuns.map(
      ({ run }) => `${oneLine(run.name)} (${oneLine(run.conclusion ?? "")})`,
    );
    summary.push(`workflow runs failed on ${commit.sha}: ${names.join(", ")}`);
  }
  for (const decision of failedRuns) {
    const { run } = decision;
    runs.push(
      `${runName(run)}, ${runLink(commit, run)}. ${wayOutOfRun(decision)}`,
    );
  }
  return summary.length === 0
    ? undefined
    : [summary.join("; "), ...runs.map((line) => `   ${line}`)].join("\n");
}

const STILL_CHANGING =
  "GitHub's list of workflow runs, which is still changing";

/** What merge waits for, each thing once: a run only when no check it holds
 * up is named. `detailed` adds GitHub's word for where each one is. */
export function waitingFor(verdict: Verdict, detailed = false): string[] {
  if (verdict.stillChanging) {
    return [STILL_CHANGING];
  }
  const { pending, missing, pendingRuns } = verdict;
  const named = new Set(pending.map((check) => check.run?.id));
  const runs = pendingRuns.filter((run) => !named.has(run.id));
  const list = [
    ...pending.map((check) =>
      detailed ? withDetail(check) : oneLine(check.name),
    ),
    ...missing.map((name) => `${oneLine(name)} (not started)`),
    ...runs.map((run) =>
      detailed ? `${runName(run)} (${oneLine(run.status)})` : runName(run),
    ),
  ];
  return [...new Set(list)];
}

/** What a timeout says is unfinished. It names every run, with its event and
 * status, so one waiting for a deployment approval can be recognised, and
 * says when a check waited for a workflow run GitHub never listed. */
function describeTimeout(commit: Commit, verdict: Verdict): string {
  if (verdict.stillChanging) {
    return STILL_CHANGING;
  }
  const list = [
    ...verdict.pending.map(
      (check) =>
        oneLine(check.name) +
        (check.unlisted === true ? " (its workflow run was never listed)" : ""),
    ),
    ...verdict.missing.map((name) => `${oneLine(name)} (not started)`),
    ...verdict.pendingRuns.map(
      (run) =>
        `${runName(run)} (${oneLine(run.status)}, ${runLink(commit, run)})`,
    ),
  ];
  return [...new Set(list)].join(", ") || "none started";
}

/** Waits until every check and workflow run on the commit has finished and
 * each required check has appeared, and returns the checks. Refuses at the
 * first failure, naming it. */
export async function waitForChecks(
  ctx: Context,
  sleep: Sleep,
  timing: Timing,
  commit: Commit,
  cwd: string,
): Promise<readonly Check[]> {
  const started = ctx.clock.now().getTime();
  const deadline = started + timing.checksTimeoutMs;
  let lastProgress = "";
  for (;;) {
    const verdict = await readVerdict(ctx, commit, cwd);
    const failures = describeFailures(commit, verdict);
    if (failures !== undefined) {
      refuse(failures);
    }
    const waiting = waitingFor(verdict);
    if (waiting.length === 0 && verdict.passed.length > 0) {
      return verdict.passed;
    }

    // A repository with no CI reports no checks at all, ever. Waiting the full
    // timeout for that would hang a merge for most of an hour. A run that is
    // going may still make the first check.
    if (
      waiting.length === 0 &&
      !verdict.anyRunGoing &&
      ctx.clock.now().getTime() - started >= timing.noChecksMs
    ) {
      const minutes = Math.round(timing.noChecksMs / 60_000);
      refuse(
        `no checks reported on ${commit.sha} after ${String(minutes)} minutes, and the ruleset requires none. ` +
          "temple-bar merge only merges a pull request that CI has checked: add a CI workflow, or check that it ran.",
      );
    }

    if (ctx.clock.now().getTime() >= deadline) {
      const minutes = Math.round(timing.checksTimeoutMs / 60_000);
      refuse(
        `timed out after ${String(minutes)} minutes waiting for checks on ${commit.sha}: ${describeTimeout(commit, verdict)}. Run merge again once they finish.`,
      );
    }
    const progress =
      waiting.length === 0
        ? "merge: waiting for checks to start\n"
        : `merge: waiting for ${waiting.join(", ")}\n`;
    if (progress !== lastProgress) {
      ctx.stdout.write(progress);
      lastProgress = progress;
    }
    await sleep(timing.pollMs);
  }
}
