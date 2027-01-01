// What GitHub lists for one commit: its workflow runs, the check runs inside
// them and the older commit statuses, read through the gh seam.

import type { Context } from "../context.ts";
import { newestRunPerCheck, type WorkflowRun } from "./check-runs.ts";
import { apiLines, describeGhFailure, type Repository } from "./github.ts";
import { refuse } from "./refusal.ts";

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

type CheckState = "pending" | "passed" | "failed";

export interface Check {
  readonly name: string;
  readonly state: CheckState;
  /** GitHub's own word for the outcome, e.g. "failure" or "in_progress". */
  readonly detail: string;
}

// A check run that ended in one of these didn't find a problem. Anything
// else that finished (failure, cancelled, timed_out, action_required,
// stale) did, or never really ran.
const PASSING_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

/** Every check on exactly `sha`: GitHub Actions check runs and the older
 * commit statuses, the newest run of each. Read by commit, never by pull
 * request, because a pull request's head can lag behind the pushed
 * commit. */
export async function readChecks(
  ctx: Context,
  repository: Repository,
  sha: string,
  cwd: string,
): Promise<Check[]> {
  const base = `repos/${repository.nameWithOwner}/commits/${sha}`;
  const runs = await apiLines(
    ctx,
    `${base}/check-runs?per_page=100`,
    ".check_runs[] | {name, status, conclusion, id, started_at, suite: .check_suite.id, app: .app.id}",
    cwd,
  );
  if (runs.result.code !== 0) {
    refuse(
      `could not read the checks on ${sha}: ${describeGhFailure(runs.result)}`,
    );
  }
  // The workflow runs on the commit. Each check suite's workflow keeps runs
  // compared only with runs of the same workflow; each workflow run's id
  // and status tell which run is newer, and whether a newer one is still to
  // make its check runs.
  const workflowRuns = await apiLines(
    ctx,
    `repos/${repository.nameWithOwner}/actions/runs?head_sha=${sha}&per_page=100`,
    ".workflow_runs[] | {suite: .check_suite_id, workflow: .workflow_id, run: .id, status}",
    cwd,
  );
  if (workflowRuns.result.code !== 0) {
    refuse(
      `could not read the workflow runs on ${sha}: ${describeGhFailure(workflowRuns.result)}`,
    );
  }
  const allWorkflowRuns: WorkflowRun[] = [];
  for (const item of workflowRuns.items) {
    if (typeof item.suite === "number" && typeof item.workflow === "number") {
      allWorkflowRuns.push({
        suite: item.suite,
        workflow: item.workflow,
        run: typeof item.run === "number" ? item.run : undefined,
        status: typeof item.status === "string" ? item.status : undefined,
      });
    }
  }
  const statuses = await apiLines(
    ctx,
    `${base}/status?per_page=100`,
    ".statuses[] | {context, state}",
    cwd,
  );
  if (statuses.result.code !== 0) {
    refuse(
      `could not read the statuses on ${sha}: ${describeGhFailure(statuses.result)}`,
    );
  }

  // The combined status endpoint already gives only the newest status of
  // each context, so only the check runs need narrowing.
  const checks: Check[] = newestRunPerCheck(runs.items, allWorkflowRuns).map(
    (run) => {
      const status = text(run.status);
      const conclusion = text(run.conclusion);
      if (status !== "completed") {
        return { name: text(run.name), state: "pending", detail: status };
      }
      return {
        name: text(run.name),
        state: PASSING_CONCLUSIONS.has(conclusion) ? "passed" : "failed",
        detail: conclusion,
      };
    },
  );
  for (const status of statuses.items) {
    const state = text(status.state);
    checks.push({
      name: text(status.context),
      state:
        state === "success"
          ? "passed"
          : state === "pending"
            ? "pending"
            : "failed",
      detail: state,
    });
  }
  return checks;
}
