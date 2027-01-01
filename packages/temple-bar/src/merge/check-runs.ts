// What each check on a commit says. GitHub lists every check run, including
// those of attempts and workflow runs that later ones replaced, so merge
// works out which belong together and judges them by the one rule in
// workflow-runs.ts.
//
// How GitHub records several runs on one commit (a cancelled run, its
// replacement, a re-run) was measured on real GitHub; the tables are on
// londontypescript/temple-bar#303.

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
  /** Why running that run again wouldn't clear the failure: newer results
   * didn't ("buried"), or jobs share the name ("shared"). */
  readonly stuck?: "buried" | "shared";
  /** True while the check waits for GitHub to list the workflow run that a
   * newer check run of its name belongs to. */
  readonly unlisted?: true;
}

/** One attempt of one workflow run, as far as one check name goes. */
interface AttemptResult {
  readonly outcome: Outcome;
  readonly detail: string;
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

function worstOf(run: WorkflowRun, rows: readonly CheckRun[]): AttemptResult {
  const results = rows.map((row) => ({
    outcome: outcomeOf(row.status, row.conclusion),
    detail: row.conclusion ?? row.status,
    run,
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
 * A check run doesn't say which attempt or job it belongs to, and two jobs
 * can share a name. But every attempt lists each job of the run again, so in
 * id order the rows divide evenly into the attempts. An attempt counts as
 * its worst row: otherwise one job's pass could clear the failure of another
 * of the same name. */
function attemptResults(
  run: WorkflowRun,
  rows: readonly CheckRun[],
): AttemptResult[] {
  if (isRerunning(run)) {
    return [{ outcome: "rerunning", detail: run.status, run }];
  }
  const going = rows.find((row) => row.status !== "completed");
  if (run.status === "completed" && going !== undefined) {
    // The runs are read before the checks, so a new attempt has started
    // in between. The next read lists the run as going again.
    return [{ outcome: "rerunning", detail: going.status, run }];
  }
  const jobs = rows.length / run.attempt;
  if (Number.isInteger(jobs)) {
    return Array.from({ length: run.attempt }, (_, attempt) =>
      worstOf(run, rows.slice(attempt * jobs, (attempt + 1) * jobs)),
    );
  }
  const worst = worstOf(run, rows);
  return worst.outcome === "failed" || worst.outcome === "cancelled"
    ? [{ ...worst, outcome: "failed", shared: true }]
    : [worst];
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
  const [newest = worstOf(latest.run, [latest.row]), ...older] = attempts;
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
 * compared only within its own suite, and its newest result alone counts:
 * its workflow isn't known, so one in another suite might be a copycat's. */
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
  // A check run is known to come from GitHub Actions by its app, which is
  // the one that made the check runs of the listed workflow runs.
  const actionsApps = new Set(placed.map(({ row }) => row.app));
  const unlisted = unplaced.filter((row) => actionsApps.has(row.app));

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
      const row = rest.reduce(newer, first);
      const outcome = outcomeOf(row.status, row.conclusion);
      checks.push({
        name: row.name,
        state: decide({ outcome }, []).state,
        detail: row.conclusion ?? row.status,
        ...(unlisted.includes(row) ? { unlisted: true } : {}),
      });
    }
  }
  return checks;
}
