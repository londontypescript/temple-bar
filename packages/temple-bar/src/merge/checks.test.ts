// How merge reads a commit's checks and workflow runs when GitHub has run
// them more than once, or ran something that left no check: after a
// description edit, a rerun, a run that couldn't start, or a run that
// started after merge first looked.

import assert from "node:assert/strict";
import test from "node:test";

import { createMergeCommand } from "./command.ts";
import {
  defaultWorld,
  harness,
  HEAD,
  type CheckRun,
  type Harness,
  type WorkflowRun,
  type World,
} from "./testing/world.ts";

const LINK = "https://github.com/o/r/actions/runs/";
const NEW_COMMIT = "if GitHub won't, push a new commit.";

/** A check run of workflow run 100 by default, whose suite is 1. */
function run(
  name: string,
  conclusion: string | null,
  id: number,
  suite = 1,
): CheckRun {
  const status = conclusion === null ? "in_progress" : "completed";
  return { name, status, conclusion, id, suite };
}

const FIRST: WorkflowRun = { id: 100, suite: 1 };
const GOING = { status: "in_progress", conclusion: null };

async function merge(
  change: (world: World) => void,
): Promise<{ code: number; h: Harness }> {
  const world = defaultWorld();
  change(world);
  const h = harness(world);
  return { code: await createMergeCommand(h.deps).run(["7"], h.ctx), h };
}

/** Runs a merge that must be refused before GitHub is asked to merge, and
 * returns the refusal. */
async function refusal(change: (world: World) => void): Promise<string> {
  const { code, h } = await merge(change);
  assert.equal(code, 1, h.out());
  assert.equal(h.ran("gh", "pr", "merge"), false, "nothing merged");
  return h.err().replace("merge: refused: ", "");
}

void test("a superseded cancelled run doesn't fail the merge, and each check counts once", async () => {
  // A description edit started a second run on the same commit, which
  // cancelled the first; the second passed.
  const { code, h } = await merge((world) => {
    world.workflowRuns = [
      [
        { ...FIRST, conclusion: "cancelled" },
        { id: 200, suite: 2 },
      ],
    ];
    world.checkRuns = [
      [
        run("check (ubuntu)", "success", 20, 2),
        run("check (ubuntu)", "cancelled", 10),
        { ...run("CodeQL", "success", 11, 9), app: 57789 },
      ],
    ];
  });
  assert.equal(code, 0, h.err());
  assert.match(h.out(), /all 2 checks passed/);
});

void test("refuses when a check's newest run failed, though an older one passed, naming its run and the way out", async () => {
  const error = await refusal((world) => {
    world.workflowRuns = [
      [FIRST, { id: 200, suite: 2, conclusion: "failure" }],
    ];
    world.checkRuns = [
      [run("gate", "success", 1), run("gate", "failure", 2, 2)],
    ];
  });
  // The run failed too, but its check already says so.
  assert.equal(
    error,
    `checks failed on ${HEAD}: gate (failure)\n` +
      `   gate: workflow run "CI" on pull_request, ${LINK}200. Run it again with \`gh run rerun 200 --failed\`; ${NEW_COMMIT}\n`,
  );
});

void test("a job that failed and was skipped on the rerun is refused, though GitHub calls the run a success", async () => {
  const error = await refusal((world) => {
    world.workflowRuns = [[{ ...FIRST, attempt: 2 }]];
    world.checkRuns = [
      [
        run("once", "failure", 1),
        run("steady", "success", 2),
        run("once", "skipped", 3),
        run("steady", "success", 4),
      ],
    ];
  });
  assert.equal(
    error,
    `checks failed on ${HEAD}: once (failure)\n` +
      `   once: workflow run "CI" on pull_request, ${LINK}100. Only a success clears it, and what ran after it was skipped or cancelled: push a new commit.\n`,
  );
});

void test("a run that couldn't start is refused by name, alone and beside green checks", async () => {
  const file = ".github/workflows/ci.yml";
  const noStart = { id: 200, suite: 2, workflow: 20, name: file };
  for (const checkRuns of [[], [run("gate", "success", 1)]]) {
    const error = await refusal((world) => {
      world.workflowRuns = [[FIRST, { ...noStart, conclusion: "failure" }]];
      world.checkRuns = [checkRuns];
    });
    assert.equal(
      error,
      `workflow runs failed on ${HEAD}: ${file} (failure)\n` +
        `   workflow run "${file}" on pull_request, ${LINK}200. It made no check, so it most likely couldn't start, and GitHub won't run it again: push a new commit.\n`,
    );
  }
});

void test("the way out of a cancelled run reruns all of it, once it has finished", async () => {
  const cancelled = { ...FIRST, conclusion: "cancelled" };
  const rerun = `un it again with \`gh run rerun 100\`; ${NEW_COMMIT}\n`;
  for (const [runs, checks, expected] of [
    [
      cancelled,
      [],
      `   workflow run "CI" on pull_request, ${LINK}100. R${rerun}`,
    ],
    [
      { ...FIRST, ...GOING },
      [run("gate", "cancelled", 1)],
      `   gate: workflow run "CI" on pull_request, ${LINK}100. Once it finishes, r${rerun}`,
    ],
    // One job failed before the run was cancelled, so others never finished.
    [
      cancelled,
      [run("gate", "failure", 1)],
      `   gate: workflow run "CI" on pull_request, ${LINK}100. R${rerun}`,
    ],
  ] as const) {
    const error = await refusal((world) => {
      world.workflowRuns = [[runs]];
      world.checkRuns = [[...checks]];
    });
    assert.equal(error.slice(error.indexOf("\n") + 1), expected);
  }
});

void test("a failure among jobs that share a name says so", async () => {
  const error = await refusal((world) => {
    world.workflowRuns = [[{ ...FIRST, attempt: 2 }]];
    world.checkRuns = [
      [
        run("gate", "failure", 1),
        run("gate", "success", 2),
        run("gate", "success", 3),
      ],
    ];
  });
  assert.match(
    error,
    /gate \(failure\)\n {3}gate: .* Jobs in it share a name, .*: push a new commit\.\n$/,
  );
});

void test("waits for a run with no jobs yet, past the wait for a first check", async () => {
  const waiting = { ...FIRST, name: "Slow", status: "queued" };
  const { code, h } = await merge((world) => {
    world.workflowRuns = [[waiting], [waiting], [waiting], [waiting], [FIRST]];
    world.checkRuns = [[], [], [], [], [run("gate", "success", 1)]];
  });
  assert.equal(code, 0, h.err());
  assert.equal(h.sleeps.length, 4, "longer than the 2 polls of that wait");
  assert.match(
    h.out(),
    /merge: waiting for workflow run "Slow" on pull_request\nmerge: all 1 checks passed/,
  );
});

void test("a run that is going holds off the no-CI refusal even when a newer one has replaced it", async () => {
  const replaced = [
    { ...FIRST, status: "queued" },
    { id: 200, suite: 2, conclusion: "skipped" },
  ];
  const { code, h } = await merge((world) => {
    world.workflowRuns = [replaced, replaced, replaced, replaced, [FIRST]];
    world.checkRuns = [[], [], [], [], [run("gate", "success", 1)]];
  });
  assert.equal(code, 0, h.err());
  assert.match(h.out(), /waiting for checks to start\nmerge: all 1 checks/);
});

void test("a run that never finishes times out, named with its event, status and link", async () => {
  // A run waiting for a deployment approval, beside a green check.
  const error = await refusal((world) => {
    world.workflowRuns = [
      [
        FIRST,
        { id: 200, suite: 2, workflow: 20, name: "Deploy", status: "waiting" },
      ],
    ];
  });
  assert.equal(
    error,
    `timed out after 0 minutes waiting for checks on ${HEAD}: workflow run "Deploy" on pull_request (waiting, ${LINK}200). Run merge again once they finish.\n`,
  );
});

void test("waits for a rerun that is going while only the old failure is listed", async () => {
  const { code, h } = await merge((world) => {
    world.workflowRuns = [
      [{ ...FIRST, attempt: 2, status: "queued" }],
      [{ ...FIRST, attempt: 2 }],
    ];
    world.checkRuns = [
      [run("gate", "failure", 1)],
      [run("gate", "failure", 1), run("gate", "success", 2)],
    ];
  });
  assert.equal(code, 0, h.err());
  assert.match(h.out(), /waiting for gate\nmerge: all 1 checks passed/);
});

void test("waits while a newer workflow run hasn't made its check run yet, then merges", async () => {
  // Merge refused a pull request on a cancelled title check: a description
  // edit's workflow run was listed, waiting for the first run's
  // cancellation, but its check run didn't exist yet. GitHub creates it
  // once the first run is cancelled; the second read sees it passed.
  const old = { ...FIRST, conclusion: "cancelled" };
  const cancelled = run("title", "cancelled", 10);
  const { code, h } = await merge((world) => {
    world.checkRuns = [
      [cancelled],
      [cancelled, run("title", "success", 20, 2)],
    ];
    world.workflowRuns = [
      [old, { id: 200, suite: 2, status: "pending" }],
      [old, { id: 200, suite: 2 }],
    ];
  });
  assert.equal(code, 0, h.err());
  assert.match(h.out(), /waiting for title\n/);
  assert.match(h.out(), /all 1 checks passed/);
});

const CHANGING = "GitHub's list of workflow runs, which is still changing";

void test("while GitHub's list of runs keeps changing, merge waits for the next poll, then goes on", async () => {
  const { code, h } = await merge((world) => {
    world.workflowRuns = ["changing", "changing", "changing", [FIRST]];
  });
  assert.equal(code, 0, h.err());
  assert.ok(
    h.out().includes(`waiting for ${CHANGING}\nmerge: all 1 checks passed`),
  );
});

void test("a list of runs that never stops changing times out saying so", async () => {
  const error = await refusal((world) => {
    world.workflowRuns = ["changing"];
  });
  assert.equal(
    error,
    `timed out after 0 minutes waiting for checks on ${HEAD}: ${CHANGING}. Run merge again once they finish.\n`,
  );
});

void test("a check whose workflow run is never listed times out saying so", async () => {
  const error = await refusal((world) => {
    world.checkRuns = [
      [run("gate", "success", 1), run("gate", "success", 2, 2)],
    ];
  });
  assert.match(
    error,
    /waiting for checks on a+: gate \(its workflow run was never listed\)\. Run merge again/,
  );
});

void test("a workflow run never satisfies a required check of its name", async () => {
  const error = await refusal((world) => {
    world.required = ["CI"];
  });
  assert.match(error, /waiting for checks on a+: CI \(not started\)\. /);
});

void test("sees a failure on the second page of workflow runs and of checks", async () => {
  const many = Array.from({ length: 100 }, (_, i) => i + 1);
  const runs = [
    ...many.map((n) => ({ id: n, suite: n, workflow: n })),
    { id: 101, suite: 101, workflow: 101, conclusion: "failure" },
  ];
  const checks = many.map((n) => run(`c${String(n)}`, "success", n, n));
  const ofRuns = await refusal((world) => {
    world.workflowRuns = [runs];
    world.checkRuns = [checks];
  });
  assert.match(ofRuns, /^workflow runs failed on a+: CI \(failure\)\n/);
  const ofChecks = await refusal((world) => {
    world.workflowRuns = [runs];
    world.checkRuns = [[...checks, run("last", "failure", 101, 101)]];
  });
  assert.match(ofChecks, /^checks failed on a+: last \(failure\)\n/);
});

void test("names from GitHub are printed on one line without control or formatting characters, and compared raw", async () => {
  const name = "ga\u001b[31mte\nmerge: merged\u202E #7";
  const error = await refusal((world) => {
    world.workflowRuns = [
      [{ ...FIRST, name: `C\u001bI\n${name}`, conclusion: "failure" }],
    ];
    world.checkRuns = [[run(name, "failure", 1), run("gate", "success", 2)]];
    world.required = ["ga[31mte merge: merged #7"];
  });
  assert.equal(
    error,
    `checks failed on ${HEAD}: ga[31mte merge: merged #7 (failure)\n` +
      `   ga[31mte merge: merged #7: workflow run "CI ga[31mte merge: merged #7" on pull_request, ${LINK}100. Run it again with \`gh run rerun 100 --failed\`; ${NEW_COMMIT}\n`,
  );
  // A name that only looks like the required one once cleaned isn't it.
  const missing = await refusal((world) => {
    world.checkRuns = [[run("gate\u200B", "success", 1)]];
    world.required = ["gate"];
  });
  assert.match(missing, /waiting for checks on a+: gate \(not started\)\. /);
});

void test("a job in another workflow that copies a check's name can't replace its failure", async () => {
  // Seen on a real repository: a pull request added a workflow whose job is
  // named like the judge and passed after the real judge failed. GitHub
  // still blocks the merge, so merge must report the failure too.
  const error = await refusal((world) => {
    world.checkRuns = [
      [
        run("temple-bar judge", "failure", 1),
        run("temple-bar judge", "success", 2, 2),
      ],
    ];
    world.workflowRuns = [
      [
        { ...FIRST, conclusion: "failure" },
        { id: 200, suite: 2, workflow: 20 },
      ],
    ];
  });
  assert.match(error, /^checks failed on .*temple-bar judge \(failure\)\n/);
});
