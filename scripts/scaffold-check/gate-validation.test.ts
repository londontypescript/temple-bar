import assert from "node:assert/strict";
import { test } from "node:test";
import { check } from "./check.ts";
import { validateGate } from "./gate-validation.ts";
import {
  gateReport as report,
  judgeGate,
  MISSING_IN_REPORT as missing,
  minimalFiles,
  REPORT_FILES,
  tempProject,
  withoutTypeScript,
  world,
} from "./testing.ts";

function judge(output = report, code = 2, timedOut = false): string[] {
  const project = tempProject(minimalFiles);
  try {
    return validateGate(
      project.snapshot,
      { code, timedOut, output, stdout: "" },
      missing,
      "unchecked",
      REPORT_FILES,
    );
  } finally {
    project.close();
  }
}

void test("strict scaffold compatibility accepts only expected missing scripts and the complete report", () => {
  assert.deepEqual(judge(), []);
  assert.deepEqual(judge(report.replaceAll("\n", "\r\n")), []);
  assert.ok(judge(report, 1).some((line) => line.includes("unexpected exit")));
  assert.ok(judge(report, 2, true).some((line) => line.includes("deadline")));
});

for (const name of [
  "workspace packages",
  "lint",
  "core setup",
  "gate and title workflows",
  "file-length cap",
  "AGENTS.md size",
  "markdown lint",
  "local links",
  "unused code (knip)",
  "regex shapes in tests",
]) {
  for (const status of ["failed", "no-op", "missing", "skipped"]) {
    void test(`strict scaffold checker rejects ${status} ${name} despite expected missing scripts`, () => {
      const changed = report.replace(`passed   ${name}`, `${status}  ${name}`);
      assert.ok(
        judge(changed).some((line) =>
          line.includes("unexpected check outcome"),
        ),
        name,
      );
    });
  }
}

void test("incomplete, duplicate, unknown and contradictory reports fail closed", () => {
  for (const changed of [
    "",
    "gate: repo missing script(s): typecheck, format:check, test\n",
    report + report,
    report.replace("  passed   lint\n", ""),
    report.replace("  passed   lint", "  passed   lint\n  passed   lint"),
    report.replace("  passed   lint", "  passed   unexpected"),
    report.replace("  passed   lint", "  unknown  lint"),
    report.replace(
      "gate: failed: typecheck, format:check, test, type-check coverage",
      "gate: passed",
    ),
    report.replace("missing  typecheck", "passed   typecheck"),
    report.replace("origin is not on GitHub", "unreachable API"),
    report + "gate: unexpected runtime error\n",
    report.replace(
      "missing script(s): typecheck, format:check, test",
      "missing script(s): test, typecheck, format:check",
    ),
  ])
    assert.notDeepEqual(judge(changed), [], changed);
});

void test("script expectations are fixed fixture data, never learned from the live scaffold", () => {
  const project = tempProject({
    "package.json": '{"scripts":{"lint":"lint-tool","test":"test-tool"}}',
  });
  try {
    assert.ok(
      validateGate(
        project.snapshot,
        { code: 2, output: report, stdout: "", timedOut: false },
        missing,
        "unchecked",
        REPORT_FILES,
      ).some((line) => line.includes("scaffold script expectation changed")),
    );
  } finally {
    project.close();
  }
});

void test("a scaffold with all scripts needs real gate success", () => {
  const project = tempProject({
    "package.json":
      '{"scripts":{"typecheck":"tsc","lint":"eslint --max-warnings 0","format:check":"prettier","test":"node --test"}}',
  });
  const complete = withoutTypeScript(report)
    .split("\n")
    .slice(1)
    .join("\n")
    .replaceAll(
      /missing {2}(typecheck|format:check|test) \(not in package.json\)/g,
      "passed   $1",
    )
    .replace("gate: failed: typecheck, format:check, test", "gate: passed");
  try {
    assert.deepEqual(
      validateGate(
        project.snapshot,
        { code: 0, output: complete, stdout: "", timedOut: false },
        [],
        "no TypeScript files",
        [],
      ),
      [],
    );
    assert.notDeepEqual(
      validateGate(
        project.snapshot,
        { code: 1, output: complete, stdout: "", timedOut: false },
        [],
        "no TypeScript files",
        [],
      ),
      [],
    );
  } finally {
    project.close();
  }
});

const LINT_MESSAGE = `gate: package.json has a "lint" script that lets warnings pass
  "eslint ." runs eslint without --max-warnings 0: add --max-warnings 0 to it
`;
/** The report for a scaffold whose `lint` is `eslint .`, as the gate
 * refuses it, beside the three missing scripts. */
const refused = report
  .replace("gate: checks:", `${LINT_MESSAGE}gate: checks:`)
  .replace("  passed   lint", "  failed   lint (lets warnings pass)")
  .replace(
    "gate: failed: typecheck, format:check, test",
    "gate: failed: typecheck, lint, format:check, test",
  );

const ESLINT_ONLY = '{"scripts":{"lint":"eslint ."}}';

void test("a scaffold lint script without its tool's flag expects the gate's lint finding, not a pass", () => {
  assert.deepEqual(judgeGate(refused, 2, ESLINT_ONLY), []);
  for (const [changed, finding] of [
    [report, "expected the lint finding"],
    [refused.replace(LINT_MESSAGE, ""), "expected the lint message"],
    [
      refused.replace("(lets warnings pass)", "(lets warnings pass; exit 1)"),
      "expected the lint finding",
    ],
    [
      refused.replace(
        "gate: failed: typecheck, lint, format:check, test",
        "gate: failed: typecheck, format:check, test",
      ),
      "unexpected verdict",
    ],
  ] as const) {
    assert.ok(
      judgeGate(changed, 2, ESLINT_ONLY).some((line) => line.includes(finding)),
      finding,
    );
  }
  // With the flag, the same scaffold needs the lint check to pass.
  assert.ok(
    judgeGate(
      refused,
      2,
      '{"scripts":{"lint":"eslint . --max-warnings 0"}}',
    ).some((line) => line.includes("unexpected check outcome: failed   lint")),
  );
});

void test("a scaffold with every script but an unflagged lint expects exit 1 and lint alone failed", () => {
  const scripts =
    '{"scripts":{"typecheck":"tsc","lint":"oxlint","format:check":"prettier","test":"node --test"}}';
  const complete = withoutTypeScript(refused)
    .replace(LINT_MESSAGE, "")
    .replace(
      "gate: checks:",
      `gate: package.json has a "lint" script that lets warnings pass\n  "oxlint" runs oxlint without --deny-warnings: add --deny-warnings to it\ngate: checks:`,
    )
    .split("\n")
    .slice(1)
    .join("\n")
    .replaceAll(
      /missing {2}(typecheck|format:check|test) \(not in package.json\)/g,
      "passed   $1",
    )
    .replace(
      "gate: failed: typecheck, lint, format:check, test",
      "gate: failed: lint",
    );
  assert.deepEqual(
    judgeGate(complete, 1, scripts, [], "no TypeScript files"),
    [],
  );
  assert.ok(
    judgeGate(complete, 0, scripts, [], "no TypeScript files").some((line) =>
      line.includes("unexpected exit 0"),
    ),
  );
});

void test("unexpected analyzer failure becomes setup failed in the real checker orchestration", async () => {
  const fake = world();
  fake.override = (call) =>
    call.args[0] === "run" && call.args[1] === "gate"
      ? {
          code: 2,
          output: report.replace(
            "passed   unused code (knip)",
            "failed   unused code (knip)",
          ),
          stdout: "",
          timedOut: false,
        }
      : undefined;
  try {
    const result = await check({
      update: false,
      runner: fake.runner,
      resources: fake.resources,
      fixtures: fake.fixtures,
      tempRoot: fake.root,
    });
    assert.equal(result.code, 1);
    assert.deepEqual(result.results[0]?.statuses, ["setup failed"]);
    assert.match(
      result.report,
      /finding: gate: unexpected check outcome: failed +unused code/,
    );
  } finally {
    fake.close();
  }
});
