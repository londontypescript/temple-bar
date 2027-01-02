// Which run decides a check when one commit carries several runs of it.
// The ids, states and order of events come from runs recorded on real
// GitHub, written up on londontypescript/temple-bar#303.

import assert from "node:assert/strict";
import test from "node:test";

import { decideChecks, type CheckRun } from "./check-runs.ts";
import type { WorkflowRun } from "./workflow-runs.ts";

// GitHub Actions' app id, as check runs report it.
const ACTIONS = 15368;
const WORKFLOW = 10;
const TITLE = "temple-bar pr-title";

function checkRun(
  id: number,
  suite: number,
  status: string,
  conclusion?: string,
): CheckRun {
  return { id, suite, app: ACTIONS, name: TITLE, status, conclusion };
}

/** A first attempt of the title workflow on a pull request. */
function workflowRun(
  id: number,
  suite: number,
  status: string,
  more: Partial<WorkflowRun> = {},
): WorkflowRun {
  return {
    id,
    suite,
    workflow: WORKFLOW,
    name: "title",
    event: "pull_request",
    attempt: 1,
    status,
    conclusion: status === "completed" ? "success" : undefined,
    ...more,
  };
}

function outcome(
  checkRuns: readonly CheckRun[],
  workflowRuns: readonly WorkflowRun[],
): unknown[][] {
  return decideChecks(checkRuns, workflowRuns).map((check) => [
    check.name,
    check.state,
    check.detail,
  ]);
}

void test("a newer workflow run that hasn't made the check's run yet keeps the check pending", () => {
  // A description edit a few seconds after opening the pull request. The
  // edit's workflow run waits, listed as pending, until the first run is
  // cancelled; its check run appears only after that. A read in between
  // sees the cancelled run alone.
  const runs = [checkRun(120919572397, 1, "completed", "cancelled")];
  const workflowRuns = [
    workflowRun(40110011804, 1, "completed"),
    workflowRun(40110024834, 2, "pending"),
  ];
  assert.deepEqual(outcome(runs, workflowRuns), [
    [TITLE, "pending", "pending"],
  ]);
});

void test("a run cancelled in an older workflow run doesn't count", () => {
  // Start times play no part: a queued run reports its creation time and
  // resets it when it leaves the queue, so they can be in either order.
  const runs = [
    checkRun(120918405226, 2, "completed", "success"),
    checkRun(120918275598, 1, "completed", "cancelled"),
  ];
  const workflowRuns = [
    workflowRun(40109572401, 1, "completed"),
    workflowRun(40109616026, 2, "completed"),
  ];
  assert.deepEqual(outcome(runs, workflowRuns), [[TITLE, "passed", "success"]]);
});

void test("a re-run's later attempt counts over its first", () => {
  // A re-run keeps the workflow run and its check suite; only the new
  // attempt's check run, with a higher id, tells them apart.
  const runs = [
    checkRun(113163229660, 1, "completed", "success"),
    checkRun(113161302643, 1, "completed", "cancelled"),
  ];
  const workflowRuns = [
    workflowRun(37731467421, 1, "completed", { attempt: 2 }),
  ];
  assert.deepEqual(outcome(runs, workflowRuns), [[TITLE, "passed", "success"]]);
});

void test("a re-run of an older workflow run doesn't replace the newer workflow run's run", () => {
  // The re-run's check run has the highest id, being created last, but it
  // belongs to the older workflow run, so the newer workflow run's run
  // still decides.
  const runs = [
    checkRun(120918405226, 2, "completed", "success"),
    checkRun(120918676092, 1, "completed", "failure"),
    checkRun(120918275598, 1, "completed", "cancelled"),
  ];
  const workflowRuns = [
    workflowRun(40109572401, 1, "completed", { attempt: 2 }),
    workflowRun(40109616026, 2, "completed"),
  ];
  assert.deepEqual(outcome(runs, workflowRuns), [[TITLE, "passed", "success"]]);
});

void test("a later Actions run whose workflow run isn't listed yet keeps a check of its name pending", () => {
  // GitHub listed the replacement's check run about two seconds before it
  // listed the workflow run that made it.
  const runs = [
    checkRun(120918275598, 1, "completed", "cancelled"),
    checkRun(120918405226, 2, "queued"),
  ];
  const workflowRuns = [workflowRun(40109572401, 1, "completed")];
  assert.deepEqual(outcome(runs, workflowRuns), [
    [TITLE, "pending", "queued"],
    // The unplaced run itself is still judged on its own, within its suite.
    [TITLE, "pending", "queued"],
  ]);
});

void test("an unlisted Actions run that finished still only makes the check pending", () => {
  const runs = [
    checkRun(120918275598, 1, "completed", "cancelled"),
    checkRun(120918405226, 2, "completed", "success"),
  ];
  const workflowRuns = [workflowRun(40109572401, 1, "completed")];
  assert.deepEqual(outcome(runs, workflowRuns), [
    [TITLE, "pending", "pending"],
    [TITLE, "passed", "success"],
  ]);
});

void test("an unlisted Actions run older than the check's newest run changes nothing", () => {
  const runs = [
    checkRun(120918405226, 2, "completed", "cancelled"),
    checkRun(120918275598, 1, "completed", "success"),
  ];
  const workflowRuns = [workflowRun(40109616026, 2, "completed")];
  assert.deepEqual(outcome(runs, workflowRuns), [
    [TITLE, "failed", "cancelled"],
    [TITLE, "passed", "success"],
  ]);
});

void test("a later run from an app outside GitHub Actions doesn't hold a check back", () => {
  const runs = [
    checkRun(120918275598, 1, "completed", "cancelled"),
    { ...checkRun(120918405226, 2, "queued"), app: 999 },
  ];
  const workflowRuns = [workflowRun(40109572401, 1, "completed")];
  assert.deepEqual(outcome(runs, workflowRuns), [
    [TITLE, "failed", "cancelled"],
    [TITLE, "pending", "queued"],
  ]);
});

void test("a newer workflow run that finished without the check changes nothing", () => {
  // A newer run that failed to start, or left the job out, will never make
  // a run of this check.
  const runs = [checkRun(120919572397, 1, "completed", "cancelled")];
  const workflowRuns = [
    workflowRun(40110011804, 1, "completed"),
    workflowRun(40110024834, 2, "completed"),
  ];
  assert.deepEqual(outcome(runs, workflowRuns), [
    [TITLE, "failed", "cancelled"],
  ]);
});

void test("a newer workflow run of a different workflow doesn't hold a check back", () => {
  const runs = [checkRun(120919572397, 1, "completed", "cancelled")];
  const workflowRuns = [
    workflowRun(40110011804, 1, "completed"),
    workflowRun(40110024834, 2, "pending", { workflow: WORKFLOW + 1 }),
  ];
  assert.deepEqual(outcome(runs, workflowRuns), [
    [TITLE, "failed", "cancelled"],
  ]);
});

void test("unlisted runs in different check suites never replace each other", () => {
  // With no workflow run listed, which workflow a run belongs to isn't
  // known. A copycat workflow's passing run, created later, must not hide
  // the real check's failure in another suite.
  const runs = [
    checkRun(120918275598, 1, "completed", "failure"),
    checkRun(120918405226, 2, "completed", "success"),
  ];
  assert.deepEqual(outcome(runs, []), [
    [TITLE, "failed", "failure"],
    [TITLE, "passed", "success"],
  ]);
});

void test("a re-run from an app outside GitHub Actions replaces its earlier run in the same suite", () => {
  const runs = [
    { ...checkRun(120918275598, 1, "completed", "failure"), app: 999 },
    { ...checkRun(120918405226, 1, "completed", "success"), app: 999 },
  ];
  assert.deepEqual(outcome(runs, []), [[TITLE, "passed", "success"]]);
});

void test("an outside app's old failure followed by its neutral result passes, as its newest result alone counts", () => {
  const runs = [
    { ...checkRun(1, 1, "completed", "failure"), app: 999 },
    { ...checkRun(2, 1, "completed", "neutral"), app: 999 },
  ];
  assert.deepEqual(outcome(runs, []), [[TITLE, "passed", "neutral"]]);
});

void test("only the newest run of the workflow and event holds a check back", () => {
  // Run 11 is still going, but run 12 has finished without this check, so
  // nothing will replace the cancelled one.
  const runs = [checkRun(1, 1, "completed", "cancelled")];
  const workflowRuns = [
    workflowRun(10, 1, "completed"),
    workflowRun(11, 2, "in_progress"),
    workflowRun(12, 3, "completed"),
  ];
  assert.deepEqual(outcome(runs, workflowRuns), [
    [TITLE, "failed", "cancelled"],
  ]);
});

for (const [failedOn, passedOn] of [
  ["push", "pull_request"],
  ["pull_request", "push"],
] as const) {
  void test(`a check that failed on ${failedOn} isn't cleared by a newer one that passed on ${passedOn}`, () => {
    const runs = [
      checkRun(1, 1, "completed", "failure"),
      checkRun(2, 2, "completed", "success"),
    ];
    const workflowRuns = [
      workflowRun(10, 1, "completed", { event: failedOn }),
      workflowRun(11, 2, "completed", { event: passedOn }),
    ];
    assert.deepEqual(outcome(runs, workflowRuns), [
      [TITLE, "failed", "failure"],
      [TITLE, "passed", "success"],
    ]);
  });
}

void test("while a rerun is going, a check that still shows only its old result is pending", () => {
  for (const old of ["failure", "success"]) {
    assert.deepEqual(
      outcome(
        [checkRun(1, 1, "completed", old)],
        [workflowRun(10, 1, "queued", { attempt: 2 })],
      ),
      [[TITLE, "pending", "queued"]],
      old,
    );
  }
});

void test("a rerun that started after the workflow runs were read keeps the check pending", () => {
  const runs = [
    checkRun(1, 1, "completed", "failure"),
    checkRun(2, 1, "in_progress"),
  ];
  assert.deepEqual(outcome(runs, [workflowRun(10, 1, "completed")]), [
    [TITLE, "pending", "in_progress"],
  ]);
});

void test("in an Actions suite whose run isn't listed, a job's failure isn't hidden by another of its name", () => {
  const failed = checkRun(1, 1, "completed", "failure");
  const passed = checkRun(2, 1, "completed", "success");
  const other = [workflowRun(10, 2, "completed")];
  for (const workflowRuns of [[], other]) {
    assert.deepEqual(outcome([failed, passed], workflowRuns), [
      [TITLE, "failed", "failure"],
    ]);
  }
});

const WORDS = { S: "success", F: "failure", K: "skipped", C: "cancelled" };
// Three jobs of one name in four attempts. The one that failed was skipped
// from then on, but the middle one of three equal shares is all successes.
const TWELVE = "F S S K S S S S K K S S";
// A matrix of three beside the job that failed. GitHub lists a matrix that is
// skipped as a whole once, so the second attempt has more than half the rows.
const MATRIX = "F K K S S S";

// Jobs of one workflow run can share a name, and a check run doesn't say
// which job or attempt it belongs to. Each run is its attempt number, which
// can be behind, and its results in id order.
for (const [what, expected, ...history] of [
  ["one failed and the other passed after it", "failed", [1, "F S"]],
  [
    "a later run skips the one that failed and passes the other",
    "failed",
    [1, "F S"],
    [1, "K S"],
  ],
  ["both pass in a rerun", "passed", [2, "F S S S"]],
  ["a rerun skips the one that failed", "failed", [2, "F S K S"]],
  ["a rerun cancels the other one", "failed", [2, "F S S C"]],
  ["three jobs, attempt number right", "failed", [4, TWELVE]],
  ["three jobs, attempt number behind", "failed", [3, TWELVE]],
  [
    "three jobs, attempt number behind, the failure in an earlier run",
    "failed",
    [1, "F S S"],
    [3, TWELVE.replace("F", "S")],
  ],
  ["a matrix skipped at first, attempt number right", "failed", [2, MATRIX]],
  ["a matrix skipped at first, attempt number behind", "failed", [1, MATRIX]],
  ["a matrix skipped at first, then all pass", "passed", [2, "K F S S S S"]],
  // Merge can't tell that the skipped one wasn't the job that failed.
  ["a skip after the failure, then all pass", "failed", [2, "F K S S S S"]],
  [
    "a matrix skipped at first, the failure in an earlier run",
    "failed",
    [1, "F K"],
    [2, MATRIX.replace("F", "K")],
  ],
  ["all pass, attempt number behind", "passed", [2, "F S S S S S"]],
  ["uneven, all pass since the failure", "passed", [2, "F S S"]],
  ["uneven, the failure in the newest share", "failed", [2, "S F S"]],
  ["uneven, none failed", "passed", [2, "S S S"]],
  ["fewer results than attempts, one failed", "failed", [3, "F S"]],
] as const) {
  void test(`jobs sharing a name: ${what}: ${expected}`, () => {
    let id = 1;
    const runs = history.flatMap(([, letters], run) =>
      letters
        .split(" ")
        .map((letter) =>
          checkRun(
            id++,
            run + 1,
            "completed",
            WORDS[letter as keyof typeof WORDS],
          ),
        ),
    );
    const workflowRuns = history.map(([attempt], run) =>
      workflowRun(10 + run, run + 1, "completed", { attempt }),
    );
    const [check, ...others] = decideChecks(runs, workflowRuns);
    assert.equal(check?.state, expected);
    assert.equal(check.stuck, expected === "failed" ? "shared" : undefined);
    assert.deepEqual(others, []);
  });
}

void test("jobs sharing a name: a failure in a run that failed isn't cleared by the others, nor by a newer skip", () => {
  // A matrix of three, skipped whole in two attempts and run in the third:
  // the newest two of the five results are successes.
  const runs = ["skipped", "skipped", "failure", "success", "success"].map(
    (conclusion, i) => checkRun(i + 1, 1, "completed", conclusion),
  );
  const workflowRuns = [
    workflowRun(10, 1, "completed", { attempt: 3, conclusion: "failure" }),
    workflowRun(11, 2, "completed"),
  ];
  const skipped = checkRun(6, 2, "completed", "skipped");
  assert.deepEqual(outcome([...runs, skipped], workflowRuns), [
    [TITLE, "failed", "failure"],
  ]);
});

void test("jobs sharing a name on a first attempt: a failure counts while the other job is still going", () => {
  const runs = [
    checkRun(1, 1, "completed", "failure"),
    checkRun(2, 1, "in_progress"),
  ];
  assert.deepEqual(outcome(runs, [workflowRun(10, 1, "in_progress")]), [
    [TITLE, "failed", "failure"],
  ]);
});
