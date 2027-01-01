// What GitHub says about one commit: its workflow runs, the check runs inside
// them and the older commit statuses, read through the gh seam and turned
// into the one verdict merge acts on.
//
// A list that is short, broken or missing what the verdict needs is refused
// with its reason: "couldn't tell" must never pass for "nothing failed".

import type { Context } from "../context.ts";
import { decideChecks, type Check, type CheckRun } from "./check-runs.ts";
import { apiLines, describeGhFailure, type Repository } from "./github.ts";
import { refuse } from "./refusal.ts";
import {
  decideRuns,
  type RunDecision,
  type WorkflowRun,
} from "./workflow-runs.ts";

/** The commit merge is about to merge, and what must have run on it. */
export interface Commit {
  readonly repository: Repository;
  readonly sha: string;
  /** The checks the ruleset requires by name. */
  readonly required: readonly string[];
}

/** One item of a list, as the query's --jq filter prints it. */
type Row = Readonly<Record<string, unknown>>;

interface Fields {
  /** An id or a count, which GitHub numbers from 1. */
  number(key: string): number;
  word(key: string): string;
  /** A field merge only prints, so GitHub may leave it out. */
  text(key: string): string;
  /** How a finished item ended; undefined for one that hasn't. */
  conclusion(): string | undefined;
}

/** Reads the fields a verdict can't do without, and refuses an item that
 * lacks a usable one: dropping it could drop the failure. */
function fieldsOf(row: Row, what: string): Fields {
  const missing = (key: string): never =>
    refuse(
      `could not trust ${what}: GitHub listed one (id ${typeof row.id === "number" ? String(row.id) : "missing"}) without a valid ${key}. Run merge again.`,
    );
  const text = (key: string): string => {
    const value = row[key];
    return typeof value === "string" ? value : "";
  };
  const word = (key: string): string => text(key) || missing(key);
  return {
    text,
    word,
    number: (key) => {
      const value = row[key];
      return Number.isSafeInteger(value) && Number(value) > 0
        ? Number(value)
        : missing(key);
    },
    conclusion: () =>
      row.status === "completed" ? word("conclusion") : undefined,
  };
}

interface ListQuery<T> {
  /** What the list holds, for a refusal. */
  readonly what: string;
  readonly endpoint: string;
  /** Prints each page as one line: `{total, items}`. */
  readonly jq: string;
  /** Where GitHub stops listing, however many there are. */
  readonly most?: number;
  readonly parse: (fields: Fields) => T;
}

function parsePages(stdout: string): { total: number; items: Row[] }[] {
  return stdout
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const page = JSON.parse(line) as { total: unknown; items: unknown };
      if (
        typeof page.total !== "number" ||
        !Array.isArray(page.items) ||
        !page.items.every((item) => typeof item === "object" && item !== null)
      ) {
        throw new TypeError("not a page of a list");
      }
      return { total: page.total, items: page.items as Row[] };
    });
}

/** Reads every page of a list and returns each item once. GitHub says on
 * each page how many items there are. When that isn't how many it listed,
 * the whole list is read once more before merge gives up, because a run can
 * start between two pages. */
async function readWholeList<T extends { readonly id: number }>(
  ctx: Context,
  query: ListQuery<T>,
  cwd: string,
): Promise<T[]> {
  const { what, endpoint, jq, most = Infinity } = query;
  let counts = "";
  for (let read = 1; read <= 2; read++) {
    const result = await ctx.gh.run(
      ["api", "--paginate", endpoint, "--jq", jq],
      cwd,
    );
    if (result.code !== 0) {
      refuse(`could not read ${what}: ${describeGhFailure(result)}`);
    }
    let pages: ReturnType<typeof parsePages> = [];
    try {
      pages = parsePages(result.stdout);
    } catch {
      // Not the JSON asked for: no pages, refused below.
    }
    if (pages.length === 0) {
      refuse(`could not read ${what}: gh returned something unexpected`);
    }
    // A run that starts while the pages are read pushes an item onto the
    // next page, where it is listed again; that later copy is the newer one.
    const items = new Map<number, T>();
    for (const item of pages.flatMap((page) => page.items)) {
      const parsed = query.parse(fieldsOf(item, what));
      items.set(parsed.id, parsed);
    }
    const totals = pages.map((page) => page.total);
    if (Math.max(...totals) > most) {
      refuse(
        `could not read all of ${what}: there are ${String(Math.max(...totals))}, and GitHub lists only the first ${String(most)}. Push a new commit.`,
      );
    }
    if (totals.every((total) => total === items.size)) {
      return [...items.values()];
    }
    counts = `GitHub listed ${String(items.size)} and counted ${[...new Set(totals)].join(", then ")}`;
  }
  return refuse(
    `could not read all of ${what}: ${counts}, on a second read too. Run merge again.`,
  );
}

function workflowRunsQuery(commit: Commit): ListQuery<WorkflowRun> {
  return {
    what: `the workflow runs on ${commit.sha}`,
    endpoint: `repos/${commit.repository.nameWithOwner}/actions/runs?head_sha=${commit.sha}&per_page=100`,
    jq: "{total: .total_count, items: [.workflow_runs[] | {id, suite: .check_suite_id, workflow: .workflow_id, name, event, attempt: .run_attempt, status, conclusion}]}",
    most: 1_000,
    parse: (fields) => ({
      id: fields.number("id"),
      suite: fields.number("suite"),
      workflow: fields.number("workflow"),
      name: fields.text("name"),
      event: fields.word("event"),
      attempt: fields.number("attempt"),
      status: fields.word("status"),
      conclusion: fields.conclusion(),
    }),
  };
}

/** Asks for every attempt. By default GitHub lists only each job's latest
 * check run, which hides a failure once a rerun has skipped that job. */
function checkRunsQuery(commit: Commit): ListQuery<CheckRun> {
  return {
    what: `the checks on ${commit.sha}`,
    endpoint: `repos/${commit.repository.nameWithOwner}/commits/${commit.sha}/check-runs?filter=all&per_page=100`,
    jq: "{total: .total_count, items: [.check_runs[] | {id, suite: .check_suite.id, app: .app.id, name, status, conclusion}]}",
    parse: (fields) => ({
      id: fields.number("id"),
      suite: fields.number("suite"),
      app: fields.number("app"),
      name: fields.word("name"),
      status: fields.word("status"),
      conclusion: fields.conclusion(),
    }),
  };
}

/** The older commit statuses. GitHub already gives only the newest status
 * of each context. */
async function readStatuses(
  ctx: Context,
  { repository, sha }: Commit,
  cwd: string,
): Promise<Check[]> {
  const { result, items } = await apiLines(
    ctx,
    `repos/${repository.nameWithOwner}/commits/${sha}/status?per_page=100`,
    ".statuses[] | {context, state}",
    cwd,
  );
  if (result.code !== 0) {
    refuse(
      `could not read the statuses on ${sha}: ${describeGhFailure(result)}`,
    );
  }
  return items.map(({ context, state }) => ({
    name: typeof context === "string" ? context : "",
    state:
      state === "success"
        ? "passed"
        : state === "pending"
          ? "pending"
          : "failed",
    detail: typeof state === "string" ? state : "",
  }));
}

export interface FailedRun extends RunDecision {
  /** Whether GitHub lists any check made by the run. One that couldn't
   * start made none. */
  readonly hasChecks: boolean;
}

/** Everything merge needs to know about a commit at one moment. Workflow
 * runs stay apart from checks: a run never stands in for a required check,
 * or for the rule that some check must have run. */
export interface Verdict {
  readonly failed: readonly Check[];
  readonly pending: readonly Check[];
  readonly passed: readonly Check[];
  /** Required checks GitHub doesn't list yet. */
  readonly missing: readonly string[];
  /** Runs that failed without a failed check to show for it. */
  readonly failedRuns: readonly FailedRun[];
  readonly pendingRuns: readonly WorkflowRun[];
  /** Whether any run at all is unfinished, replaced or not. */
  readonly anyRunGoing: boolean;
  /** True when the runs never held still long enough to judge. Everything
   * above is then empty: nothing failed and nothing passed. */
  readonly stillChanging: boolean;
}

const STILL_CHANGING: Verdict = {
  failed: [],
  pending: [],
  passed: [],
  missing: [],
  failedRuns: [],
  pendingRuns: [],
  anyRunGoing: false,
  stillChanging: true,
};

/** How often the checks are read before merge leaves it to the next poll. */
const MOST_ROUNDS = 3;

/** What a verdict takes from the runs: which there are, their attempts, and
 * how each ended, if it has. Going from one unfinished status to another
 * changes nothing. */
function stateOf(runs: readonly WorkflowRun[]): string {
  return JSON.stringify(
    runs
      .toSorted((a, b) => a.id - b.id)
      .map(({ id, attempt, conclusion }) => [id, attempt, conclusion ?? null]),
  );
}

/** Reads and judges everything GitHub lists for the commit. Read by commit,
 * never by pull request, because a pull request's head can lag behind the
 * pushed commit.
 *
 * The runs are read before the checks and again after them, and nothing is
 * judged unless both reads agree. A rerun that starts and finishes between
 * the two lists would otherwise add an attempt's checks that the run's
 * attempt number doesn't count, and a new run would show checks that belong
 * to no listed run. Either could hide a failure. */
export async function readVerdict(
  ctx: Context,
  commit: Commit,
  cwd: string,
): Promise<Verdict> {
  let runs = await readWholeList(ctx, workflowRunsQuery(commit), cwd);
  for (let round = 1; round <= MOST_ROUNDS; round++) {
    const checkRuns = await readWholeList(ctx, checkRunsQuery(commit), cwd);
    const before = stateOf(runs);
    runs = await readWholeList(ctx, workflowRunsQuery(commit), cwd);
    if (stateOf(runs) === before) {
      const statuses = await readStatuses(ctx, commit, cwd);
      return judge(commit, runs, checkRuns, statuses);
    }
  }
  return STILL_CHANGING;
}

function judge(
  commit: Commit,
  workflowRuns: readonly WorkflowRun[],
  checkRuns: readonly CheckRun[],
  statuses: readonly Check[],
): Verdict {
  const checks = [...decideChecks(checkRuns, workflowRuns), ...statuses];
  const inState = (state: Check["state"]) =>
    checks.filter((check) => check.state === state);
  const failed = inState("failed");
  const runs = decideRuns(workflowRuns);
  const present = new Set(checks.map((check) => check.name));
  const alreadyNamed = new Set(failed.map((check) => check.run?.id));
  const suitesWithChecks = new Set(checkRuns.map((row) => row.suite));
  return {
    failed,
    pending: inState("pending"),
    passed: inState("passed"),
    missing: commit.required.filter((name) => !present.has(name)),
    failedRuns: runs
      .filter(
        ({ state, run }) => state === "failed" && !alreadyNamed.has(run.id),
      )
      .map((decision) => ({
        ...decision,
        hasChecks: suitesWithChecks.has(decision.run.suite),
      })),
    pendingRuns: runs
      .filter(({ state }) => state === "pending")
      .map(({ run }) => run),
    anyRunGoing: workflowRuns.some((run) => run.status !== "completed"),
    stillChanging: false,
  };
}
