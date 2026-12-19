// `gate --verify-parts`, on each report's contents: it must come from this
// run, commit, leg, Node, pnpm and gate; every outcome must be one the whole
// gate accepts; and the outcomes must be exactly the part's, from the check
// plan, never from the reports.

import assert from "node:assert/strict";
import test from "node:test";

import { readOwnVersion } from "../package-info.ts";
import { ACTIONS_ENV, HEAD } from "./testing/parts-fixture.ts";
import { edit, everyPartReported } from "./testing/verify-fixture.ts";

function problems(stderr: { lines: string[] }): string[] {
  return stderr.lines
    .join("")
    .split("\n")
    .filter((line) => line.startsWith("  "))
    .map((line) => line.trim());
}

const RERUN_HINT =
  'gate: re-run with "Re-run all jobs", not only the failed ones: a split leg\'s parts must all come from one attempt';

/** The output's lines, without its final newline. */
function outputLines(stderr: { lines: string[] }): string[] {
  return stderr.lines.join("").trimEnd().split("\n");
}

interface Outcome {
  name: string;
  status: string;
  detail?: string;
}

function outcomesOf(report: Record<string, unknown>): Outcome[] {
  return report.outcomes as Outcome[];
}

void test("verify-parts: each identity field that differs from this run's is mismatched, by name", async () => {
  const fields: [string, string, string][] = [
    ["repository", "someone/else", '"owner/project"'],
    ["commit", "b".repeat(40), JSON.stringify(HEAD)],
    ["run", "1", '"4242"'],
    ["attempt", "2", '"1"'],
    ["leg", "linux", '"windows"'],
    ["node", "v1.0.0", JSON.stringify(process.version)],
    ["pnpm", "native", '"javascript"'],
    ["gate", "0.0.1", JSON.stringify(readOwnVersion())],
  ];
  for (const [field, theirs, ours] of fields) {
    const leg = await everyPartReported();
    edit(leg.files, "packages-a.json", (report) => {
      report[field] = theirs;
    });

    const { code, stderr } = await leg.verify();

    assert.equal(code, 1, field);
    const [problem, ...rest] = problems(stderr);
    assert.deepEqual(rest, [], field);
    assert.equal(
      problem,
      `mismatched: packages-a.json (part packages/a): ${field} is ${JSON.stringify(theirs)}, but this run's is ${ours}`,
    );
    assert.equal(
      outputLines(stderr).includes(RERUN_HINT),
      field === "attempt",
      `${field}: only another attempt is fixed by re-running all jobs`,
    );
  }
});

void test("verify-parts: reports from another attempt are refused, ending with one line saying to re-run all jobs", async () => {
  // What "Re-run failed jobs" leaves: the passing parts' reports are older.
  const leg = await everyPartReported({
    env: { ...ACTIONS_ENV, GITHUB_RUN_ATTEMPT: "2" },
  });
  for (const file of ["repo.json", "packages-a.json"]) {
    edit(leg.files, file, (report) => {
      report.attempt = "1";
    });
  }
  // A later problem of another kind mustn't push the hint off the end.
  edit(leg.files, "root.json", (report) => {
    report.exitCode = 1;
  });

  const { code, stderr } = await leg.verify();

  assert.equal(code, 1);
  assert.deepEqual(problems(stderr), [
    'mismatched: packages-a.json (part packages/a): attempt is "1", but this run\'s is "2"',
    'mismatched: repo.json (part repo): attempt is "1", but this run\'s is "2"',
    "outcome not accepted: root.json (part root): exit code 1",
  ]);
  const lines = outputLines(stderr);
  assert.equal(lines.at(-1), RERUN_HINT);
  assert.equal(lines.filter((line) => line.includes("Re-run")).length, 1);
});

void test("verify-parts: matching attempts give no re-run hint, even alongside another refusal", async () => {
  const passing = await (await everyPartReported()).verify();
  assert.equal(passing.code, 0);
  assert.doesNotMatch(passing.stderr.lines.join(""), /Re-run/);

  const leg = await everyPartReported();
  edit(leg.files, "root.json", (report) => {
    report.exitCode = 1;
  });
  const refused = await leg.verify();
  assert.equal(refused.code, 1);
  assert.doesNotMatch(refused.stderr.lines.join(""), /Re-run/);
});

void test("verify-parts: a non-zero exit code, or any outcome the whole gate counts as failing, is not accepted", async () => {
  const exit = await everyPartReported();
  edit(exit.files, "root.json", (report) => {
    report.exitCode = 1;
  });
  const exited = await exit.verify();
  assert.equal(exited.code, 1);
  assert.deepEqual(problems(exited.stderr), [
    "outcome not accepted: root.json (part root): exit code 1",
  ]);

  for (const status of ["failed", "missing", "no-op", "not-run"]) {
    const leg = await everyPartReported();
    edit(leg.files, "packages-b.json", (report) => {
      const [first] = outcomesOf(report);
      if (first !== undefined) {
        first.status = status;
      }
    });

    const { code, stderr } = await leg.verify();

    assert.equal(code, 1, status);
    assert.deepEqual(problems(stderr), [
      `outcome not accepted: packages-b.json (part packages/b): typecheck (packages/b) ${status}`,
    ]);
  }
});

void test("verify-parts: a skipped outcome is accepted, as the whole gate accepts it", async () => {
  const leg = await everyPartReported();
  edit(leg.files, "repo.json", (report) => {
    const links = outcomesOf(report).find(
      (outcome) => outcome.name === "local links",
    );
    if (links !== undefined) {
      links.status = "skipped";
    }
  });

  assert.equal((await leg.verify()).code, 0);
});

void test("verify-parts: outcomes must be exactly the part's, each once: one coverage or ruleset outcome removed, one repeated, one added", async () => {
  const cases: [string, (outcomes: Outcome[]) => Outcome[], string][] = [
    [
      "a coverage outcome removed",
      (outcomes) => outcomes.filter((o) => o.name !== "test coverage"),
      "outcomes not exact: repo.json (part repo): test coverage is absent",
    ],
    [
      "a ruleset outcome removed",
      (outcomes) => outcomes.filter((o) => o.name !== "judge ruleset"),
      "outcomes not exact: repo.json (part repo): judge ruleset is absent",
    ],
    [
      "an outcome repeated",
      (outcomes) => [
        ...outcomes,
        ...outcomes.filter((o) => o.name === "core setup"),
      ],
      "outcomes not exact: repo.json (part repo): core setup is reported 2 times",
    ],
    [
      "an outcome added",
      (outcomes) => [...outcomes, { name: "extra check", status: "passed" }],
      "outcomes not exact: repo.json (part repo): extra check isn't expected",
    ],
    [
      "a script's outcome moved in from another part",
      (outcomes) => [...outcomes, { name: "lint", status: "passed" }],
      "outcomes not exact: repo.json (part repo): lint isn't expected",
    ],
  ];
  for (const [what, change, expected] of cases) {
    const leg = await everyPartReported();
    edit(leg.files, "repo.json", (report) => {
      report.outcomes = change(outcomesOf(report));
    });

    const { code, stderr } = await leg.verify();

    assert.equal(code, 1, what);
    assert.deepEqual(problems(stderr), [expected], what);
  }
});
