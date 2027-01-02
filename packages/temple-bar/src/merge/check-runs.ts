// What each check on a commit says. GitHub lists every check run, including
// those of attempts and workflow runs that later ones replaced, so merge
// works out which belong together and judges them by the one rule in
// workflow-runs.ts.
//
// How GitHub records several runs on one commit (a cancelled run, its
// replacement, a re-run) was measured on real GitHub; the tables are on
// londontypescript/temple-bar#303.

import { GITHUB_ACTIONS_APP_ID } from "../judge/workflow.ts";
import {
  decide,
  isRerunning,
  outcomeOf,
  runHistories,
  workflowAndEvent,
  type Outcome,
  type WorkflowRun,
} from "./workflow-runs.ts";

/** One check run, as GitHub's list gives it. */
export interface CheckRun {
  /** GitHub gives each new check run a higher id. Start times are no use for
   * ordering: a queued run reports its creation time as its start, and
   * resets it when it leaves the queue. */
  readonly id: number;
  readonly suite: number;
  /** The app that made it, such as GitHub Actions. */
  readonly app: number;
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | undefined;
}

export interface Check {
  /** As GitHub gives it: names are compared raw, and cleaned to print. */
  readonly name: string;
  readonly state: "pending" | "passed" | "failed";
  /** GitHub's own word for the outcome, e.g. "failure" or "in_progress". */
  readonly detail: string;
  /** The workflow run whose result this is, or that the check waits for;
   * undefined for a check from outside GitHub Actions. */
  readonly run?: WorkflowRun;
  /** Why the failure isn't an ordinary one: newer results didn't clear it
   * ("buried"), or jobs share the name ("shared"). */
  readonly stuck?: "buried" | "shared";
  /** True while the check waits for GitHub to list the workflow run that a
   * newer check run of its name belongs to. */
  readonly unlisted?: true;
}

interface RowResult {
  readonly outcome: Outcome;
  readonly detail: string;
}

/** One attempt of one workflow run, as far as one check name goes. */
interface AttemptResult extends RowResult {
  readonly run: WorkflowRun;
  readonly shared?: true;
}

// An unfinished row can only make an attempt's result worse, so one that
// failed or was cancelled already settles it.
const WORST_FIRST: readonly Outcome[] = [
  "failed",
  "cancelled",
  "unfinished",
  "skipped",
  "passed",
];

function worstOf(rows: readonly CheckRun[]): RowResult {
  const results = rows.map((row) => ({
    outcome: outcomeOf(row.status, row.conclusion),
    detail: row.conclusion ?? row.status,
  }));
  return results.reduce((worst, result) =>
    WORST_FIRST.indexOf(result.outcome) < WORST_FIRST.indexOf(worst.outcome)
      ? result
      : worst,
  );
}

/** A workflow run's results for one check name, newest attempt first, from
 * its check runs, newest first.
 *
 * A check run doesn't say which attempt or job it belongs to. One row for
 * each attempt is one job and its reruns. Any other number means that jobs
 * share the name, where one job's pass could clear another's failure, or
 * that GitHub's attempt number is behind its checks. Then the name passes
 * only if two sets of rows are all successes:
 * - the newest of as many equal shares as there are attempts, because one of
 *   the newest attempt's jobs may have failed. An attempt number that is
 *   behind only makes the share larger.
 * - every row newer than the newest failure, because a job that failed and
 *   was then skipped is listed again, as skipped, in each later attempt.
 *   With no failure here, one may be in an earlier run, so that is them all. */
function attemptResults(
  run: WorkflowRun,
  rows: readonly CheckRun[],
): AttemptResult[] {
  if (isRerunning(run)) {
    return [{ outcome: "rerunning", detail: run.status, run }];
  }
  const going = rows.find((row) => row.status !== "completed");
  if (run.status === "completed" && going !== undefined) {
    // A finished run has no unfinished check, so a new attempt has started
    // that GitHub's list of runs didn't show yet.
    return [{ outcome: "rerunning", detail: going.status, run }];
  }
  if (rows.length === run.attempt) {
    return rows.map((row) => ({ ...worstOf([row]), run }));
  }
  const failure = rows.findIndex((row) =>
    ["failed", "cancelled"].includes(worstOf([row]).outcome),
  );
  // With fewer rows than attempts, any of them could be in the newest. And
  // when the run didn't pass, the newest failure may be in its newest attempt,
  // listed before the other jobs of its name.
  const needed =
    failure === -1 || rows.length < run.attempt || run.conclusion !== "success"
      ? rows.length
      : Math.max(failure, Math.ceil(rows.length / run.attempt));
  const newest = worstOf(rows.slice(0, needed));
  const result = newest.outcome === "passed" ? newest : worstOf(rows);
  return result.outcome === "failed" || result.outcome === "cancelled"
    ? [{ ...result, outcome: "failed", run, shared: true }]
    : [{ ...result, run }];
}

/** A check run with the workflow run that made it. */
interface Placed {
  readonly row: CheckRun;
  readonly run: WorkflowRun;
}

/** Judges one check from its check runs, newest first. `newestRun` is the
 * newest run of their workflow and event, whether or not it has this check. */
function decideCheck(
  latest: Placed,
  placed: readonly Placed[],
  newestRun: WorkflowRun,
  unlisted: readonly CheckRun[],
): Check {
  const { name } = latest.row;
  // While a newer workflow run waits for the old one to be cancelled, GitHub
  // lists it but hasn't made its check runs yet, so what is listed is about
  // to be replaced. Once the newest run has finished without this check (it
  // couldn't start, or left the job out), the check stands as it is.
  if (newestRun.id > latest.run.id && newestRun.status !== "completed") {
    return { name, state: "pending", detail: newestRun.status, run: newestRun };
  }
  // GitHub can list a check run a moment before the workflow run that made
  // it, so merge can't tell yet whether it is this check's replacement. The
  // wait only ever delays: the unlisted run never makes this check pass.
  const replacement = unlisted
    .filter((row) => row.name === name && row.id > latest.row.id)
    .reduce<CheckRun | undefined>(newer, undefined);
  if (replacement !== undefined) {
    const { status } = replacement;
    const detail = status === "completed" ? "pending" : status;
    return { name, state: "pending", detail, unlisted: true };
  }
  const attempts = [...Map.groupBy(placed, ({ run }) => run)].flatMap(
    ([run, inRun]) =>
      attemptResults(
        run,
        inRun.map(({ row }) => row),
      ),
  );
  const [newest = { ...worstOf([latest.row]), run: latest.run }, ...older] =
    attempts;
  const { state, by, buried } = decide(newest, older);
  const stuck = by.shared === true ? "shared" : buried ? "buried" : undefined;
  return {
    name,
    state,
    detail: by.detail,
    run: by.run,
    ...(stuck === undefined ? {} : { stuck }),
  };
}

function newer(seen: CheckRun | undefined, row: CheckRun): CheckRun {
  return seen === undefined || row.id > seen.id ? row : seen;
}

/** Every check on the commit, where a check is a name within one workflow
 * and one event. Runs from different workflows never replace each other,
 * even with the same name: a pull request can add a workflow whose job
 * copies a required check's name, and GitHub still holds the real check's
 * failure against it.
 *
 * A check run whose suite belongs to no listed workflow run (any from
 * outside GitHub Actions, or one GitHub listed a moment too early) is
 * compared only within its own suite: its workflow isn't known, so one in
 * another suite might be a copycat's. An outside app's newest result alone
 * counts. From GitHub Actions the worst does, because jobs can share the
 * name and no run says how many attempts there were. */
export function decideChecks(
  checkRuns: readonly CheckRun[],
  workflowRuns: readonly WorkflowRun[],
): Check[] {
  const bySuite = new Map(workflowRuns.map((run) => [run.suite, run]));
  const histories = runHistories(workflowRuns);
  const placed: Placed[] = [];
  const unplaced: CheckRun[] = [];
  for (const row of checkRuns) {
    const run = bySuite.get(row.suite);
    if (run === undefined) {
      unplaced.push(row);
    } else {
      placed.push({ row, run });
    }
  }
  const unlisted = unplaced.filter((row) => row.app === GITHUB_ACTIONS_APP_ID);

  const checks: Check[] = [];
  for (const group of Map.groupBy(
    placed,
    ({ row, run }) => `${workflowAndEvent(run)}\n${row.name}`,
  ).values()) {
    const [latest, ...rest] = group.toSorted(
      (a, b) => b.run.id - a.run.id || b.row.id - a.row.id,
    );
    if (latest !== undefined) {
      const [newestRun = latest.run] =
        histories.get(workflowAndEvent(latest.run)) ?? [];
      checks.push(decideCheck(latest, [latest, ...rest], newestRun, unlisted));
    }
  }
  for (const [first, ...rest] of Map.groupBy(
    unplaced,
    (row) => `${String(row.app)} ${String(row.suite)}\n${row.name}`,
  ).values()) {
    if (first !== undefined) {
      const isActions = first.app === GITHUB_ACTIONS_APP_ID;
      const result = worstOf(
        isActions ? [first, ...rest] : [rest.reduce(newer, first)],
      );
      checks.push({
        name: first.name,
        state: decide(result, []).state,
        detail: result.detail,
        ...(isActions ? { unlisted: true } : {}),
      });
    }
  }
  return checks;
}
