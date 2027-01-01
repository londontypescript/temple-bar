// The rule for which result counts, as one table applied to workflow runs, to
// checks in separate runs and to checks in the attempts of one run. Then the
// lists GitHub gives for it, which are refused when they can't be trusted.

import assert from "node:assert/strict";
import test from "node:test";

import { createFakeContext, createFakeGh } from "../testing/fakes.ts";
import { decideChecks } from "./check-runs.ts";
import { readVerdict } from "./commit-checks.ts";
import {
  checkRunRow,
  listPages,
  workflowRunRow,
} from "./testing/default-world.ts";
import { decideRuns, type WorkflowRun } from "./workflow-runs.ts";

const GOING = "in_progress";

function workflowRun(
  id: number,
  word: string,
  more: Partial<WorkflowRun> = {},
): WorkflowRun {
  return {
    id,
    suite: id,
    workflow: 10,
    name: "CI",
    event: "pull_request",
    attempt: 1,
    status: word === GOING ? GOING : "completed",
    conclusion: word === GOING ? undefined : word,
    ...more,
  };
}

function checkRun(id: number, suite: number, word: string) {
  const { status, conclusion } = workflowRun(id, word);
  return { id, suite, app: 15368, name: "gate", status, conclusion };
}

// Each history is oldest first; the last word is the result that decides.
const RULE = [
  ["failure, skipped, success", "passed", "success"],
  ["failure, neutral, success", "passed", "success"],
  ["failure, skipped", "failed", "failure"],
  ["failure, neutral", "failed", "failure"],
  ["skipped", "passed", "skipped"],
  ["neutral, skipped", "passed", "skipped"],
  ["cancelled, success", "passed", "success"],
  ["cancelled, skipped", "failed", "cancelled"],
  ["failure, cancelled, skipped", "failed", "failure"],
  ["success, cancelled, skipped", "passed", "success"],
  ["cancelled", "failed", "cancelled"],
  ["success, cancelled", "failed", "cancelled"],
  ["failure, in_progress, skipped", "failed", "failure"],
  ["failure, in_progress", "pending", GOING],
  ["success, in_progress", "pending", GOING],
  ["success, failure", "failed", "failure"],
  ["success, a_word_added_later", "failed", "a_word_added_later"],
  ["timed_out, skipped", "failed", "timed_out"],
  ["action_required", "failed", "action_required"],
  ["startup_failure", "failed", "startup_failure"],
  ["stale", "failed", "stale"],
] as const;

for (const [history, state, decidedBy] of RULE) {
  const words = history.split(", ");

  void test(`workflow runs: ${history}: ${state}`, () => {
    // GitHub promises no order, so the list is given oldest first.
    const runs = words.map((word, i) => workflowRun(i + 1, word));
    const decided = decideRuns(runs).map((decision) => [
      decision.state,
      decision.run.conclusion ?? decision.run.status,
    ]);
    assert.deepEqual(decided, [[state, decidedBy]]);
  });

  void test(`checks in separate workflow runs: ${history}: ${state}`, () => {
    const decided = decideChecks(
      words.map((word, i) => checkRun(i + 1, i + 1, word)),
      words.map((word, i) => workflowRun(i + 1, word)),
    ).map((check) => [check.state, check.detail]);
    assert.deepEqual(decided, [[state, decidedBy]]);
  });

  // An attempt starts only once the one before it has finished.
  if (!words.slice(0, -1).includes(GOING)) {
    void test(`checks in the attempts of one workflow run: ${history}: ${state}`, () => {
      const attempt = words.length;
      const decided = decideChecks(
        words.map((word, i) => checkRun(i + 1, 1, word)),
        [workflowRun(1, words.at(-1) ?? "", { attempt })],
      ).map((check) => [check.state, check.detail]);
      assert.deepEqual(decided, [[state, decidedBy]]);
    });
  }
}

for (const [failedOn, passedOn] of [
  ["push", "pull_request"],
  ["pull_request", "push"],
] as const) {
  void test(`a workflow run that failed on ${failedOn} isn't cleared by a newer one that passed on ${passedOn}`, () => {
    const decided = decideRuns([
      workflowRun(1, "failure", { event: failedOn }),
      workflowRun(2, "success", { event: passedOn }),
    ]);
    assert.deepEqual(
      decided
        .filter(({ state }) => state === "failed")
        .map(({ run }) => run.id),
      [1],
    );
  });
}

void test("a workflow run never counts for another workflow", () => {
  const decided = decideRuns([
    workflowRun(1, "failure"),
    workflowRun(2, "success", { workflow: 11 }),
  ]);
  assert.deepEqual(
    decided.map(({ run, state }) => [run.id, state]),
    [
      [2, "passed"],
      [1, "failed"],
    ],
  );
});

void test("an older run being rerun is waited for when nothing newer decides, and ignored when something does", () => {
  // What the run said before its rerun is no longer listed, so passing over
  // it could pass over a failure.
  const rerunning = workflowRun(1, GOING, { attempt: 2 });
  const [afterSkip] = decideRuns([rerunning, workflowRun(2, "skipped")]);
  assert.deepEqual([afterSkip?.state, afterSkip?.run.id], ["pending", 1]);
  const [afterPass] = decideRuns([rerunning, workflowRun(2, "success")]);
  assert.deepEqual([afterPass?.state, afterPass?.run.id], ["passed", 2]);
});

const RUN = workflowRunRow({ id: 1, suite: 1 });
const CHECK = checkRunRow(
  { name: "gate", status: "completed", conclusion: "success" },
  0,
);

/** What GitHub answers on each read of a list; the last one repeats. A
 * string is printed as it is, and "!" before it makes gh fail with it. */
type Answers = readonly string[];

/** Reads the verdict on a commit from scripted lists. `reads` says which
 * list each call asked for. */
function verdictFrom(lists: { runs?: Answers; checks?: Answers }) {
  const reads: string[] = [];
  const answer = (list: string, answers: Answers) => {
    const n = reads.filter((read) => read === list).length;
    reads.push(list);
    const stdout = answers[n] ?? answers.at(-1) ?? "";
    return stdout.startsWith("!")
      ? { code: 1, stdout: "", stderr: stdout.slice(1), notFound: false }
      : { code: 0, stdout, stderr: "", notFound: false };
  };
  const gh = createFakeGh((args) => {
    const joined = args.join(" ");
    if (joined.includes("/actions/runs?")) {
      return answer("runs", lists.runs ?? [listPages([RUN])]);
    }
    return joined.includes("/check-runs?")
      ? answer("checks", lists.checks ?? [listPages([CHECK])])
      : answer("statuses", []);
  });
  const repository = { nameWithOwner: "o/r", defaultBranch: "main" };
  const commit = { repository, sha: "abc", required: [] };
  const verdict = readVerdict(createFakeContext({ gh }), commit, "/repo");
  return { verdict, reads, gh };
}

void test("reads the workflow runs before the checks, and asks for every attempt's checks", async () => {
  const { verdict, reads, gh } = verdictFrom({});
  assert.equal((await verdict).passed.length, 1);
  assert.deepEqual(reads, ["runs", "checks", "statuses"]);
  assert.ok(gh.calls[1]?.args.some((arg) => arg.includes("filter=all")));
});

void test("a list whose count disagrees with its items is read whole once more, then refused", async () => {
  const short = listPages([RUN], 2);
  const again = verdictFrom({ runs: [short, listPages([RUN])] });
  assert.equal((await again.verdict).passed.length, 1);
  assert.deepEqual(again.reads, ["runs", "runs", "checks", "statuses"]);

  await assert.rejects(verdictFrom({ runs: [short] }).verdict, {
    message:
      "could not read all of the workflow runs on abc: GitHub listed 1 and counted 2, on a second read too. Run merge again.",
  });
  // A run that started between two pages: the first page's count is old,
  // and the item it pushed onto the second page is listed twice.
  const pages = `${listPages([CHECK], 1)}\n${listPages([CHECK], 2)}`;
  await assert.rejects(verdictFrom({ checks: [pages] }).verdict, {
    message:
      "could not read all of the checks on abc: GitHub listed 1 and counted 1, then 2, on a second read too. Run merge again.",
  });
});

void test("more workflow runs than GitHub lists are refused", async () => {
  const rows = Array.from({ length: 1_000 }, (_, i) => ({ ...RUN, id: i + 1 }));
  assert.ok(await verdictFrom({ runs: [listPages(rows)] }).verdict);
  await assert.rejects(
    verdictFrom({ runs: [listPages(rows, 1_001)] }).verdict,
    {
      message:
        "could not read all of the workflow runs on abc: there are 1001, and GitHub lists only the first 1000. Push a new commit.",
    },
  );
});

void test("a read that fails, or an answer that isn't the list asked for, is refused", async () => {
  for (const [list, what] of [
    ["runs", "the workflow runs on abc"],
    ["checks", "the checks on abc"],
  ] as const) {
    await assert.rejects(verdictFrom({ [list]: ["!HTTP 502\nBad"] }).verdict, {
      message: `could not read ${what}: HTTP 502 Bad`,
    });
    for (const odd of [
      "",
      "<html>",
      "{}",
      "[]",
      '{"total":1,"items":[null]}',
    ]) {
      await assert.rejects(
        verdictFrom({ [list]: [odd] }).verdict,
        { message: `could not read ${what}: gh returned something unexpected` },
        odd,
      );
    }
  }
});

void test("an item without a usable field the verdict needs is refused, not dropped", async () => {
  for (const [list, row, fields] of [
    ["runs", RUN, "id suite workflow event attempt status conclusion"],
    ["checks", CHECK, "id suite app name status conclusion"],
  ] as const) {
    for (const field of fields.split(" ")) {
      const isNumber = typeof row[field as keyof typeof row] === "number";
      for (const value of isNumber ? [null, "1", 0, -1, 1.5] : [null, "", 1]) {
        const broken = listPages([{ ...row, [field]: value }]);
        await assert.rejects(
          verdictFrom({ [list]: [broken] }).verdict,
          (error: Error) =>
            / on abc: GitHub listed one \(id [^)]+\) without a valid /.test(
              error.message,
            ) && error.message.endsWith(` valid ${field}. Run merge again.`),
          `${list}: ${field}: ${String(value)}`,
        );
      }
    }
  }
  const unnamed = listPages([{ ...RUN, name: null }]);
  assert.ok(await verdictFrom({ runs: [unnamed] }).verdict);
});
