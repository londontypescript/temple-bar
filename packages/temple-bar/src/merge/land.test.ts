import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_CONFIG } from "../config/project-config.ts";
import type { GhResult } from "../seams/gh.ts";
import {
  createFakeContext,
  createFakeGh,
  createFakeGit,
  createFakeWriter,
} from "../testing/fakes.ts";
import { createMergeCommand } from "./command.ts";
import type { PullRequest } from "./github.ts";
import { checkAndMerge, type Landing } from "./land.ts";
import { checkRunRow, listPages } from "./testing/default-world.ts";
import { defaultWorld, harness, type World } from "./testing/world.ts";

const SHA = "a".repeat(40);
const ONE_CONCERN = "\n\nOne concern: one rename across every file.\n";

function ok(stdout = ""): GhResult {
  return { code: 0, stdout, stderr: "", notFound: false };
}

/** A numstat entry changing `lines` lines (all added) in `file`. */
function entry(file: string, lines: number): string {
  return `${String(lines)}\t0\t${file}\0`;
}

// Just over each default limit, read from the defaults so no number is
// repeated here.
const OVER_SOURCE = entry("src/a.ts", DEFAULT_CONFIG.maxPullRequestLines + 1);
const OVER_TESTS = entry(
  "src/a.test.ts",
  DEFAULT_CONFIG.maxPullRequestTestLines + 1,
);
const OVER_FILES = Array.from(
  { length: DEFAULT_CONFIG.maxPullRequestFiles + 1 },
  (_, i) => entry(`src/f${String(i)}.ts`, 1),
).join("");

/** A scripted git and GitHub on which the checks pass and the merge goes
 * through, so whatever stops `checkAndMerge` is the size step. `numstat`
 * undefined makes `git diff` fail. */
function setup(numstat: string | undefined, body: string) {
  const stdout = createFakeWriter();
  const git = createFakeGit((args) => {
    if (args[0] === "diff") {
      return numstat === undefined
        ? { code: 128, stdout: "", stderr: "fatal: bad revision 'origin/main'" }
        : { code: 0, stdout: numstat, stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  });
  const gh = createFakeGh((args) => {
    const joined = args.join(" ");
    if (joined.includes("/check-runs")) {
      const gate = { name: "gate", status: "completed", conclusion: "success" };
      return ok(listPages([checkRunRow(gate, 0)]));
    }
    if (joined.includes("/actions/runs?")) {
      return ok(listPages([]));
    }
    return ok();
  });
  const pullRequest: PullRequest = {
    number: 7,
    title: "feat(x): add x",
    body: `Closes #1.${body}`,
    state: "OPEN",
    isDraft: false,
    baseRefName: "main",
    headRefName: "feat/x",
    headRefOid: SHA,
    isCrossRepository: false,
  };
  const landing: Landing = {
    repository: { nameWithOwner: "o/r", defaultBranch: "main" },
    prNumber: 7,
    sha: SHA,
    upstream: "origin/main",
    message: { subject: "feat(x): add x (#7)", body: "" },
    pullRequest,
  };
  const ctx = createFakeContext({ git, gh, stdout });
  const deps = { sleep: () => Promise.resolve() };
  return {
    land: () => checkAndMerge(ctx, deps, landing, "/repo"),
    gh,
    out: () => stdout.lines.join(""),
  };
}

for (const [name, numstat, limit] of [
  ["source lines", OVER_SOURCE, /lines of source changed, limit/],
  ["test lines", OVER_TESTS, /lines of tests changed, limit/],
  ["files", OVER_FILES, /files touched, limit/],
] as const) {
  void test(`too many ${name} without a One concern line refuses before any check is read`, async () => {
    const { land, gh } = setup(numstat, "");
    await assert.rejects(
      land(),
      (error: Error) => {
        assert.match(
          error.message,
          /^pull request #7 is over the size limits \(.*\) but its description has no `One concern:` line\. Add a line to the description starting `One concern:`/,
        );
        assert.match(error.message, limit);
        return true;
      },
      `an oversized pull request with no One concern line must be refused (${name})`,
    );
    assert.deepEqual(
      gh.calls.map((call) => call.args.join(" ")),
      [],
      "nothing asked of GitHub: no ruleset, no checks, no merge",
    );
  });
}

void test("an oversized pull request with a One concern line goes on to the checks, saying so in one line", async () => {
  const { land, gh, out } = setup(OVER_SOURCE, ONE_CONCERN);
  await land();
  assert.match(
    out(),
    /^pr-size: over the size limits \(.* lines of source changed, limit .*\); its `One concern:` line says why it is one change\n/,
  );
  const asked = gh.calls.map((call) => call.args.join(" "));
  assert.ok(asked.some((call) => call.includes("/rules/branches/")));
  assert.ok(asked.some((call) => call.includes("/check-runs")));
  assert.ok(asked.some((call) => call.startsWith("pr merge")));
});

void test("a size that can't be measured refuses, before any check is read", async () => {
  const { land, gh } = setup(undefined, "");
  await assert.rejects(
    land(),
    /^MergeRefusal: could not measure pull request #7's size: git diff origin\/main\.\.\.a+ failed: fatal: bad revision 'origin\/main'\. Merge needs the size/,
    "a failed measurement must refuse the merge, not be printed and ignored",
  );
  assert.equal(gh.calls.length, 0);
});

void test("test lines over the source limit but under their own don't need the line", async () => {
  const { land, out } = setup(
    entry("src/a.test.ts", DEFAULT_CONFIG.maxPullRequestLines + 1),
    "",
  );
  await land();
  assert.match(out(), /^pr-size: ok: 0 source lines and .* test lines changed/);
});

void test("closing two issues without the line refuses on the snapshot that merges", async () => {
  const { land, gh } = setup(entry("src/a.ts", 1), "\nCloses #2.");
  await assert.rejects(
    land(),
    /closes 2 issues \(#1, #2\) but its description has no `One concern:` line/,
    "the snapshot that merges must be checked for several closed issues",
  );
  assert.equal(gh.calls.length, 0);
});

// A description edit starts new CI runs, but GitHub takes a moment to
// create them. Merge run straight after the edit sees only the finished
// runs from before it, all green, while GitHub's ruleset is already
// waiting on the new ones and refuses the merge.
const OLD = { id: 100, suite: 1 };
const NEW = { id: 200, suite: 2 };
const GOING = { status: "in_progress", conclusion: null };
const FAILED = { status: "completed", conclusion: "failure" };
const PASSED = { status: "completed", conclusion: "success" };

/** Merges in a world where GitHub refuses the first merge request, and the
 * edit's workflow run and its check are in each of `states` in turn. */
async function mergeAfterEdit(
  states: readonly (typeof GOING | typeof PASSED)[],
  change: (world: World) => void = () => undefined,
) {
  const world = defaultWorld();
  world.mergeRefusals = 1;
  const gate = { name: "gate", ...PASSED, id: 1, suite: 1 };
  world.workflowRuns = [[OLD], ...states.map((s) => [OLD, { ...NEW, ...s }])];
  world.checkRuns = [
    [gate],
    ...states.map((s) => [gate, { ...gate, ...s, id: 2, suite: 2 }]),
  ];
  change(world);
  const h = harness(world);
  const code = await createMergeCommand(h.deps).run(["7"], h.ctx);
  const requests = h.gh.calls.filter(
    (c) => c.args[0] === "pr" && c.args[1] === "merge",
  ).length;
  return { code, h, requests };
}

void test("when GitHub refuses because it started new runs, waits for them and merges", async () => {
  const { code, h, requests } = await mergeAfterEdit([GOING, GOING, PASSED]);
  assert.equal(code, 0, h.err());
  assert.match(
    h.out(),
    /GitHub refused the merge while checks it started after merge read them were running: gate \(in_progress\)\. Waiting for them, then trying again/,
  );
  assert.match(h.out(), /merged #7/);
  assert.equal(requests, 2);
});

void test("waits for a new run of another workflow that has no check yet", async () => {
  const { code, h } = await mergeAfterEdit([GOING, PASSED], (world) => {
    const other = { ...NEW, workflow: 20, name: "Other" };
    world.workflowRuns = [[OLD], [OLD, { ...other, ...GOING }], [OLD, other]];
    world.checkRuns = [[{ name: "gate", ...PASSED }]];
  });
  assert.equal(code, 0, h.err());
  assert.match(
    h.out(),
    /were running: workflow run "Other" on pull_request \(in_progress\)\. Waiting/,
  );
});

void test("when GitHub refuses while its list of runs is still changing, waits and tries again", async () => {
  const { code, h, requests } = await mergeAfterEdit([PASSED], (world) => {
    world.workflowRuns.splice(1, 0, "changing");
    world.checkRuns.splice(1, 0, []);
  });
  assert.equal(code, 0, h.err());
  assert.match(
    h.out(),
    /were running: GitHub's list of workflow runs, which is still changing\. Waiting for them, then trying again/,
  );
  assert.equal(requests, 2);
});

void test("when the new run fails while merge waits for it, refuses naming it", async () => {
  const { code, h, requests } = await mergeAfterEdit([GOING, FAILED]);
  assert.equal(code, 1);
  assert.match(h.err(), /refused: checks failed on a+: gate \(failure\)\n/);
  assert.equal(requests, 1);
});

void test("when the new run has already failed, refuses naming it beside GitHub's own refusal", async () => {
  const { code, h, requests } = await mergeAfterEdit([FAILED]);
  assert.equal(code, 1);
  assert.match(
    h.err(),
    /refused: GitHub refused the merge: Repository rule violations found\. Since merge read them, checks failed on a+: gate \(failure\)\n {3}gate: .*actions\/runs\/200\. Run it again/,
  );
  assert.equal(requests, 1);
});

void test("a refusal with no new runs in sight is reported as GitHub gave it", async () => {
  const { code, h, requests } = await mergeAfterEdit([]);
  assert.equal(code, 1);
  assert.match(
    h.err(),
    /refused: GitHub refused the merge: Repository rule violations found\n/,
  );
  assert.equal(requests, 1, "no retry without new runs");
});

void test("stops after a bounded number of tries, naming the checks still running", async () => {
  // Every wait ends green, but each refusal shows another new run.
  const { code, h, requests } = await mergeAfterEdit([], (world) => {
    world.mergeRefusals = Number.POSITIVE_INFINITY;
    world.checkRuns = Array.from({ length: 12 }, (_, i) => [
      { name: "gate", ...(i % 2 === 0 ? PASSED : GOING), id: i + 1 },
    ]);
  });
  assert.equal(code, 1);
  assert.match(
    h.err(),
    /GitHub refused the merge: Repository rule violations found\. GitHub is still running checks it started after merge read them: gate \(in_progress\)\. Run merge again once they finish\./,
  );
  assert.equal(requests, 3);
});
