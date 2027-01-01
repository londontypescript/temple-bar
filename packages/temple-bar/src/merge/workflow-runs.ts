// The one rule for which result counts when GitHub holds several for the
// same piece of work, and the workflow runs on a commit judged by it.
// check-runs.ts judges the checks inside the runs by the same rule.
//
// How GitHub lists a rerun, a cancelled run, a run that couldn't start and
// one workflow on two events was recorded on real GitHub, not assumed.

/** What one result tells the rule. "rerunning" is a second or later attempt
 * that hasn't finished: GitHub can still be listing only what the attempt
 * before it did, so nothing it lists for that run can be judged yet. */
export type Outcome =
  "passed" | "skipped" | "cancelled" | "failed" | "unfinished" | "rerunning";

/** What GitHub's two words for a result mean. Anything that finished with a
 * word not named here failed, so a word GitHub adds later can't pass. */
export function outcomeOf(
  status: string,
  conclusion: string | undefined,
): Outcome {
  if (status !== "completed") {
    return "unfinished";
  }
  switch (conclusion) {
    case "success":
      return "passed";
    case "skipped":
    case "neutral":
      return "skipped";
    case "cancelled":
      return "cancelled";
    default:
      return "failed";
  }
}

interface Result {
  readonly outcome: Outcome;
}

interface Decision<T extends Result> {
  readonly state: "pending" | "passed" | "failed";
  /** The result that decided. */
  readonly by: T;
  /** Whether a failure has newer results that didn't clear it. Running the
   * same thing again would most likely skip it again. */
  readonly buried: boolean;
}

/** Decides a piece of work from its results, newest first.
 *
 * A skipped or neutral result never clears an earlier failure: GitHub calls
 * a run a success when its failed job was skipped the second time. So the
 * look back goes past it to the last result that says something. A cancelled
 * one that something newer replaced doesn't count by itself either, but it
 * is remembered: when nothing before it decides, that work was meant to run
 * and never ran to an end, which is a failure. */
export function decide<T extends Result>(
  newest: T,
  older: readonly T[],
): Decision<T> {
  if (newest.outcome === "unfinished") {
    return { state: "pending", by: newest, buried: false };
  }
  let cancelled: T | undefined;
  for (const result of [newest, ...older]) {
    switch (result.outcome) {
      case "passed":
        return { state: "passed", by: result, buried: false };
      case "rerunning":
        return { state: "pending", by: result, buried: false };
      case "failed":
        return { state: "failed", by: result, buried: result !== newest };
      case "cancelled":
        if (result === newest) {
          return { state: "failed", by: result, buried: false };
        }
        cancelled ??= result;
        break;
      case "skipped":
      case "unfinished":
        break;
    }
  }
  return cancelled === undefined
    ? { state: "passed", by: newest, buried: false }
    : { state: "failed", by: cancelled, buried: true };
}

/** One GitHub Actions workflow run on the commit. */
export interface WorkflowRun {
  /** GitHub numbers workflow runs in the order it creates them, and a rerun
   * keeps the number. */
  readonly id: number;
  /** The check suite holding the run's check runs: each run has its own,
   * which is how a check run is traced back to the run that made it. */
  readonly suite: number;
  /** The workflow (one YAML file) this is a run of. */
  readonly workflow: number;
  /** The workflow's name, or its file's path when GitHub couldn't start it.
   * A pull request can choose it, so it is only ever printed cleaned. */
  readonly name: string;
  readonly event: string;
  /** 1 for the first attempt, one more for each rerun. */
  readonly attempt: number;
  readonly status: string;
  /** How the latest attempt ended; undefined until it has. */
  readonly conclusion: string | undefined;
}

/** Whether a second or later attempt of the run is still going. */
export function isRerunning(run: WorkflowRun): boolean {
  return run.attempt > 1 && run.status !== "completed";
}

/** Runs are compared only within one workflow and one event. The event keeps
 * a run for a push from hiding the failure of one for a pull request. */
export function workflowAndEvent(run: WorkflowRun): string {
  return `${String(run.workflow)} ${run.event}`;
}

/** The runs of each workflow on each event, newest first. */
export function runHistories(
  runs: readonly WorkflowRun[],
): Map<string, WorkflowRun[]> {
  return Map.groupBy(
    runs.toSorted((a, b) => b.id - a.id),
    workflowAndEvent,
  );
}

export interface RunDecision {
  readonly run: WorkflowRun;
  readonly state: Decision<Result>["state"];
  readonly buried: boolean;
}

/** The run that decides each workflow on each event, and what it says. */
export function decideRuns(runs: readonly WorkflowRun[]): RunDecision[] {
  const decisions: RunDecision[] = [];
  for (const history of runHistories(runs).values()) {
    const [newest, ...older] = history.map((run) => ({
      run,
      outcome: isRerunning(run)
        ? ("rerunning" as const)
        : outcomeOf(run.status, run.conclusion),
    }));
    if (newest !== undefined) {
      const { by, state, buried } = decide(newest, older);
      decisions.push({ run: by.run, state, buried });
    }
  }
  return decisions;
}
