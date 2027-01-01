// The gate report's two coverage rows: what each scaffold is expected to get,
// and that any other result fails with its own message.

import assert from "node:assert/strict";
import { test } from "node:test";
import { check } from "./check.ts";
import { typeScriptFiles, validateGate } from "./gate-validation.ts";
import type { TypeCheckCoverage } from "./recipes.ts";
import {
  fixture,
  gateReport as report,
  judgeGate,
  MISSING_IN_REPORT as missing,
  REPORT_FILES,
  tempProject,
  uncheckedMessage,
  withoutTypeScript,
  world,
} from "./testing.ts";

const LINT_ONLY = '{"scripts":{"lint":"lint-tool"}}';
const TYPE_ROW = "  failed   type-check coverage (2 file(s) unchecked)\n";
const TEST_ROW = "  skipped  test coverage (no test files)\n";

interface Scaffold {
  readonly pkg?: string;
  readonly missing?: readonly string[];
  readonly coverage?: TypeCheckCoverage;
  readonly files?: readonly string[];
  readonly code?: number;
}

/** Asserts that judging `output` gives exactly one finding per pattern. */
function assertFindings(
  output: string,
  expected: readonly RegExp[],
  scaffold: Scaffold = {},
): void {
  const findings = judgeGate(
    output,
    scaffold.code ?? 2,
    scaffold.pkg ?? LINT_ONLY,
    scaffold.missing ?? missing,
    scaffold.coverage,
    scaffold.files,
  );
  assert.equal(findings.length, expected.length, findings.join("\n"));
  for (const [index, pattern] of expected.entries())
    assert.match(findings[index] ?? "", pattern);
}

void test("a coverage row that is missing or extra fails, naming it", () => {
  for (const [row, name] of [
    [TYPE_ROW, "type-check coverage"],
    [TEST_ROW, "test coverage"],
  ] as const) {
    const without = judgeGate(report.replace(row, ""), 2, LINT_ONLY);
    assert.ok(
      without.includes("gate: expected 19 check rows; got 18"),
      without.join("\n"),
    );
    assert.ok(
      without.some((line) =>
        line.startsWith(`gate: missing or malformed check row: ${name}: `),
      ),
      without.join("\n"),
    );
  }
  assertFindings(
    report.replace(
      "gate: failed:",
      "  passed   a check added later\ngate: failed:",
    ),
    [/^gate: expected 19 check rows; got 20$/],
  );
});

void test("a scaffold with TypeScript files and no typecheck script expects every one unchecked", () => {
  assertFindings(report, []);
  const wrong =
    /^gate: expected type-check coverage to be failed \(2 file\(s\) unchecked\); got /;
  for (const row of [
    "  passed   type-check coverage (all 2 TypeScript file(s) checked by 1 listing(s))\n",
    "  failed   type-check coverage (unsupported script form)\n",
    "  failed   type-check coverage (listing failed)\n",
    "  failed   type-check coverage (1 file(s) unchecked)\n",
    "  skipped  type-check coverage (no TypeScript files)\n",
  ])
    assertFindings(report.replace(TYPE_ROW, row), [wrong]);
});

void test("the unchecked files the gate lists must be the scaffold's own TypeScript files", () => {
  const listed = uncheckedMessage(REPORT_FILES);
  const wrong = /^gate: expected the unchecked files listed: .*src\/App\.tsx/;
  for (const message of [
    "",
    // The headline alone, with no list under it.
    `${listed.split("\n")[0] ?? ""}\n`,
    listed.replace("    src/App.tsx\n", ""),
    listed.replace("src/App.tsx", "src/Other.tsx"),
    listed.replace("gate: 2 ", "gate: 3 "),
  ])
    assertFindings(report.replace(listed, message), [wrong]);
  // A gate that stops counting .tsx files agrees with itself throughout.
  assertFindings(
    report
      .replace(listed, uncheckedMessage(["vite.config.ts"]))
      .replace("(2 file(s) unchecked)", "(1 file(s) unchecked)"),
    [/^gate: expected type-check coverage to be failed \(2 /, wrong],
  );
});

void test("the scaffold's TypeScript files are found in every folder, declarations and dependencies aside", () => {
  const files = ["a.ts", "src/b.tsx", "src/deep/c.mts", "src/deep/d.cts"];
  const project = tempProject(
    Object.fromEntries(
      [
        ...files,
        "env.d.ts",
        "src/types.d.mts",
        "src/page.astro",
        "config.mjs",
        "node_modules/x/index.ts",
      ].map((file) => [file, ""]),
    ),
  );
  try {
    assert.deepEqual(typeScriptFiles(project.dir), files);
  } finally {
    project.close();
  }
});

void test("a scaffold with no TypeScript files expects type-check coverage skipped, and anything else fails", () => {
  const coverage = "no TypeScript files";
  const expected = withoutTypeScript(report);
  assertFindings(expected, [], { coverage });
  assertFindings(
    report,
    [
      /^gate: expected type-check coverage to be skipped \(no TypeScript files\); got failed/,
      /^gate: unexpected verdict/,
    ],
    { coverage },
  );
  // The scaffolder now writes one, and the gate missed it.
  assertFindings(
    expected,
    [
      /^gate: scaffold TypeScript files changed: expected none; got src\/a\.ts$/,
    ],
    { coverage, files: ["src/a.ts"] },
  );
});

const MESSAGE = `gate: the root's typecheck script isn't a form the gate can list: "react-router typegen && tsc"\n`;
const FIX = `  fix: if a separate command only generates files before tsc runs (as react-router typegen does), move it into a "pretypecheck" script, which pnpm runs first; a cd can't move, nor can anything else tsc's own shell needs\n`;
const REFUSED_ROW =
  "  failed   type-check coverage (unsupported script form)\n";
const ROUTER: Scaffold = {
  pkg: '{"scripts":{"typecheck":"react-router typegen && tsc"}}',
  missing: ["lint", "format:check", "test"],
  coverage: "unsupported script form",
};
const routerReport = report
  .replaceAll("typecheck, format:check, test", "lint, format:check, test")
  .replace("missing  typecheck (not in package.json)", "passed   typecheck")
  .replace("passed   lint", "missing  lint (not in package.json)")
  .replace(uncheckedMessage(REPORT_FILES), MESSAGE + FIX)
  .replace(TYPE_ROW, REFUSED_ROW);

void test("a typecheck script the gate can't list must be refused for that reason, and says so if it starts passing", () => {
  const wrong =
    /^gate: expected type-check coverage to be failed \(unsupported script form\); got /;
  assertFindings(routerReport, [], ROUTER);
  assertFindings(
    routerReport
      .replace(MESSAGE + FIX, "")
      .replace(
        REFUSED_ROW,
        "  passed   type-check coverage (all 6 TypeScript file(s) checked by 1 listing(s))\n",
      )
      .replace(", type-check coverage\n", "\n"),
    [
      wrong,
      /^gate: expected the unsupported form message: /,
      /^gate: expected the unsupported form message's fix: /,
      /^gate: unexpected verdict/,
    ],
    ROUTER,
  );
  for (const reason of [
    "listing failed",
    "6 file(s) unchecked",
    "unsupported script form, listing failed",
  ])
    assertFindings(
      routerReport.replace("unsupported script form", reason),
      [wrong],
      ROUTER,
    );
});

void test("the refusal must name the script and say how to fix it", () => {
  assertFindings(
    routerReport.replace("react-router typegen && tsc", "another script"),
    [/^gate: expected the unsupported form message: /],
    ROUTER,
  );
  for (const fix of ["", FIX.replace("a cd can't move", "a cd can move")])
    assertFindings(
      routerReport.replace(FIX, fix),
      [
        /^gate: expected the unsupported form message's fix: fix: if a separate/,
      ],
      ROUTER,
    );
});

void test("test coverage must be skipped for having no test files", () => {
  for (const row of [
    "  failed   test coverage (1 file(s) not run)\n",
    "  failed   test coverage (unsupported script form)\n",
    "  passed   test coverage (all 1 test file(s) run by 1 listing(s))\n",
    "  skipped  test coverage (all 1 test file(s) excluded)\n",
  ])
    assertFindings(report.replace(TEST_ROW, row), [
      /^gate: expected test coverage to be skipped \(no test files\); got /,
    ]);
});

void test("a failed coverage check alone expects exit 1", () => {
  const scaffold: Scaffold = {
    ...ROUTER,
    pkg: '{"scripts":{"typecheck":"react-router typegen && tsc","lint":"lint-tool","format:check":"prettier","test":"node --test"}}',
    missing: [],
  };
  const complete = routerReport
    .split("\n")
    .slice(1)
    .join("\n")
    .replaceAll(
      /missing {2}(lint|format:check|test) \(not in package.json\)/g,
      "passed   $1",
    )
    .replace("failed: lint, format:check, test, ", "failed: ");
  assertFindings(complete, [], { ...scaffold, code: 1 });
  assertFindings(complete, [/^gate: unexpected exit 0$/], {
    ...scaffold,
    code: 0,
  });
});

void test("a scaffold that reaches the gate with no coverage expectation fails", () => {
  const project = tempProject({ "package.json": LINT_ONLY });
  try {
    assert.ok(
      validateGate(
        project.snapshot,
        { code: 2, timedOut: false, output: report, stdout: "" },
        missing,
        undefined,
        REPORT_FILES,
      ).includes(
        "gate: this scaffold reached the gate, but its recipe has no type-check coverage expectation",
      ),
    );
  } finally {
    project.close();
  }
});

void test("each recipe's own coverage expectation reaches the checker", async () => {
  // All three get the same files and the same gate report, which is right
  // for vite alone.
  const fake = world([fixture("vite"), fixture("astro"), fixture("angular")]);
  try {
    const result = await check({
      update: false,
      runner: fake.runner,
      resources: fake.resources,
      fixtures: fake.fixtures,
      tempRoot: fake.root,
    });
    const details = result.results.map((entry) => entry.details.join("\n"));
    assert.doesNotMatch(details[0] ?? "", /finding: .*coverage/);
    assert.match(
      details[1] ?? "",
      /finding: gate: scaffold TypeScript files changed: expected none; got eslint\.config\.ts/,
    );
    assert.match(
      details[2] ?? "",
      /finding: gate: this scaffold reached the gate, but its recipe has no/,
    );
  } finally {
    fake.close();
  }
});
