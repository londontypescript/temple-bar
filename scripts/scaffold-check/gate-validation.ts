import { readdirSync } from "node:fs";
import path from "node:path";
import { lintScriptFindings } from "../../packages/temple-bar/src/gate/lint-warnings.ts";
import {
  isNoOpScript,
  REQUIRED_SCRIPTS,
} from "../../packages/temple-bar/src/gate/stack.ts";
import { manifest, object } from "./expectation.ts";
import type { TypeCheckCoverage } from "./recipes.ts";
import type { RunResult } from "./runner.ts";
import type { Snapshot } from "./snapshot.ts";

// This is the packed gate's report contract, independently enumerated so a
// missing check cannot disappear from scaffold acceptance with its producer.
const INVENTORY_CHECK = "workspace packages";
const TYPE_COVERAGE_CHECK = "type-check coverage";
const TEST_COVERAGE_CHECK = "test coverage";
const COVERAGE_CHECKS = [TYPE_COVERAGE_CHECK, TEST_COVERAGE_CHECK];
const BASE_CHECKS = [
  "core setup",
  "gate and title workflows",
  "file-length cap",
  "AGENTS.md size",
  "markdown lint",
  "local links",
  "unused code (knip)",
  "regex shapes in tests",
];
const LINT_MESSAGE = 'package.json has a "lint" script that lets warnings pass';
const REMOTE_CHECKS = [
  "branch ruleset",
  "judge ruleset",
  "code scanning rule",
  "gate and title checks rule",
];

const PRETYPECHECK_FIX = `  fix: if a separate command only generates files before tsc runs (as react-router typegen does), move it into a "pretypecheck" script, which pnpm runs first; a cd can't move, nor can anything else tsc's own shell needs`;

/** The TypeScript files in `project` that the gate must account for,
 * "/"-separated and sorted. Worked out here, without the gate's own code, so
 * the two can disagree. Declaration files are left out, as the gate means
 * to; everything else a scaffolder writes is committed and counts. */
export function typeScriptFiles(project: string): string[] {
  const found: string[] = [];
  const visit = (folder: string) => {
    const entries = readdirSync(path.join(project, folder), {
      withFileTypes: true,
    });
    for (const entry of entries) {
      const relative = path.posix.join(folder, entry.name);
      if (entry.isDirectory()) {
        if (![".git", "node_modules"].includes(entry.name)) visit(relative);
      } else if (
        /\.(?:tsx?|mts|cts)$/.test(entry.name) &&
        !/\.d\.(?:ts|mts|cts)$/.test(entry.name)
      )
        found.push(relative);
    }
  };
  visit("");
  return found.sort();
}

/** What is wrong with the type-check coverage row, or with the message that
 * must explain it before the report. */
function typeCheckCoverageFindings(
  expected: TypeCheckCoverage,
  typecheck: unknown,
  files: readonly string[],
  row: string,
  before: readonly string[],
): string[] {
  const findings: string[] = [];
  const outcome = {
    "no TypeScript files": "skipped (no TypeScript files)",
    "unsupported script form": "failed (unsupported script form)",
    unchecked: `failed (${String(files.length)} file(s) unchecked)`,
  }[expected];
  const [status = "", detail = ""] = outcome.split(/ (.*)/);
  if (row !== `  ${status.padEnd(7)}  ${TYPE_COVERAGE_CHECK} ${detail}`)
    findings.push(
      `gate: expected ${TYPE_COVERAGE_CHECK} to be ${outcome}; got ${row.trim()}`,
    );
  if ((expected === "no TypeScript files") !== (files.length === 0))
    findings.push(
      `gate: scaffold TypeScript files changed: expected ${expected === "no TypeScript files" ? "none" : "some"}; got ${files.join(", ") || "none"}`,
    );
  if (expected === "unsupported script form") {
    const message = `gate: the root's typecheck script isn't a form the gate can list: ${JSON.stringify(typecheck)}`;
    if (!before.includes(message))
      findings.push(`gate: expected the unsupported form message: ${message}`);
    if (!before.includes(PRETYPECHECK_FIX))
      findings.push(
        `gate: expected the unsupported form message's fix: ${PRETYPECHECK_FIX.trim()}`,
      );
  }
  if (expected === "unchecked") {
    const headline = before.findIndex((line) =>
      /^gate: \d+ TypeScript file\(s\) that no typecheck script checks:$/.test(
        line,
      ),
    );
    const rest = headline < 0 ? [] : before.slice(headline);
    const end = rest.findIndex((line) => line.startsWith("  listings made:"));
    const printed = rest.slice(0, Math.max(end, 0));
    const message = [
      `gate: ${String(files.length)} TypeScript file(s) that no typecheck script checks:`,
      "  the root:",
      "    the root has no typecheck script (reported above)",
      ...files.map((file) => `    ${file}`),
    ];
    if (JSON.stringify(printed) !== JSON.stringify(message))
      findings.push(
        `gate: expected the unchecked files listed: ${JSON.stringify(message)}; got ${JSON.stringify(printed)}`,
      );
  }
  return findings;
}

export function validateGate(
  snapshot: Snapshot,
  result: RunResult,
  expectedMissing: readonly string[],
  typeCheckCoverage: TypeCheckCoverage | undefined,
  typeScript: readonly string[],
): string[] {
  const findings: string[] = [];
  const scripts =
    object(manifest(snapshot.files["package.json"])?.scripts) ?? {};
  const missing = REQUIRED_SCRIPTS.filter(
    (name) => !Object.hasOwn(scripts, name),
  );
  if (JSON.stringify(missing) !== JSON.stringify(expectedMissing))
    findings.push(
      `gate: scaffold script expectation changed: expected ${expectedMissing.join(", ") || "none"}; got ${missing.join(", ") || "none"}`,
    );
  const reported = [
    ...result.output.matchAll(/^gate: .*missing script\(s\): ([^\r\n]+)\r?$/gm),
  ].map((match) => match[1]);
  const expected =
    expectedMissing.length > 0 ? [expectedMissing.join(", ")] : [];
  if (JSON.stringify(reported) !== JSON.stringify(expected))
    findings.push(
      `gate: expected missing script(s): ${expectedMissing.join(", ") || "none"}; got ${JSON.stringify(reported)}`,
    );
  // A scaffold lint script that runs ESLint, oxlint or Biome without its
  // deny-warnings flag is the gate's intended refusal (#496), not a
  // compatibility break: its row fails and its message comes first.
  const lint = scripts.lint;
  const lintRefused =
    typeof lint === "string" &&
    !isNoOpScript(lint) &&
    lintScriptFindings(scripts).length > 0;
  if (typeCheckCoverage === undefined)
    findings.push(
      `gate: this scaffold reached the gate, but its recipe has no ${TYPE_COVERAGE_CHECK} expectation`,
    );
  const failing: string[] = REQUIRED_SCRIPTS.filter(
    (name) =>
      expectedMissing.includes(name) || (name === "lint" && lintRefused),
  );
  if (
    typeCheckCoverage === "unchecked" ||
    typeCheckCoverage === "unsupported script form"
  )
    failing.push(TYPE_COVERAGE_CHECK);
  const expectedCode =
    expectedMissing.length > 0 ? 2 : failing.length > 0 ? 1 : 0;
  if (result.timedOut || result.code !== expectedCode)
    findings.push(
      `gate: unexpected exit ${String(result.code)}${result.timedOut ? " (deadline)" : ""}`,
    );

  const lines = result.output.split(/\r?\n/);
  const headers = lines.flatMap((line, index) =>
    line === "gate: checks:" ? [index] : [],
  );
  const verdicts = lines.flatMap((line, index) =>
    /^gate: (?:passed|failed:.*)$/.test(line) ? [index] : [],
  );
  const start = headers[0];
  const end = verdicts[0];
  if (
    headers.length !== 1 ||
    verdicts.length !== 1 ||
    start === undefined ||
    end === undefined ||
    end <= start
  ) {
    findings.push("gate: missing, duplicate or incomplete closing report");
    return findings;
  }
  if (lintRefused && !lines.slice(0, start).includes(`gate: ${LINT_MESSAGE}`))
    findings.push(`gate: expected the lint message: ${LINT_MESSAGE}`);
  const names = [
    INVENTORY_CHECK,
    ...REQUIRED_SCRIPTS,
    ...COVERAGE_CHECKS,
    ...BASE_CHECKS,
    ...REMOTE_CHECKS,
  ];
  const rows = lines.slice(start + 1, end);
  if (rows.length !== names.length)
    findings.push(
      `gate: expected ${String(names.length)} check rows; got ${String(rows.length)}`,
    );
  for (const [index, name] of names.entries()) {
    const row = rows[index] ?? "";
    const parsed = /^ {2}(passed|failed|missing|no-op|skipped) +(.+)$/.exec(
      row,
    );
    const label = parsed?.[2] ?? "";
    if (
      parsed === null ||
      !(
        label === name ||
        (label.startsWith(`${name} (`) && label.endsWith(")"))
      )
    ) {
      findings.push(`gate: missing or malformed check row: ${name}: ${row}`);
      continue;
    }
    const status = parsed[1];
    if (REMOTE_CHECKS.includes(name)) {
      // Setup intentionally uses a non-GitHub origin to isolate local
      // compatibility. Only this explicit non-applicability is expected.
      if (status !== "skipped" || label !== `${name} (origin is not on GitHub)`)
        findings.push(`gate: unexpected remote check outcome: ${row.trim()}`);
    } else if (name === TYPE_COVERAGE_CHECK) {
      if (typeCheckCoverage !== undefined)
        findings.push(
          ...typeCheckCoverageFindings(
            typeCheckCoverage,
            scripts.typecheck,
            typeScript,
            row,
            lines.slice(0, start),
          ),
        );
    } else if (name === TEST_COVERAGE_CHECK) {
      // No scaffold that reaches the gate comes with a test file, whatever
      // its `test` script.
      if (status !== "skipped" || label !== `${name} (no test files)`)
        findings.push(
          `gate: expected ${name} to be skipped (no test files); got ${row.trim()}`,
        );
    } else if (expectedMissing.includes(name)) {
      if (status !== "missing" || label !== `${name} (not in package.json)`)
        findings.push(
          `gate: expected missing check: ${name}; got ${row.trim()}`,
        );
    } else if (name === "lint" && lintRefused) {
      if (status !== "failed" || label !== "lint (lets warnings pass)")
        findings.push(`gate: expected the lint finding; got ${row.trim()}`);
    } else if (status !== "passed") {
      findings.push(`gate: unexpected check outcome: ${row.trim()}`);
    }
  }
  const verdict =
    failing.length === 0
      ? "gate: passed"
      : `gate: failed: ${failing.join(", ")}`;
  if (lines[end] !== verdict)
    findings.push(
      `gate: unexpected verdict: ${lines[end] ?? ""}; expected ${verdict}`,
    );
  // Gate diagnostics belong before the report. A second gate diagnostic
  // after it cannot be silently accepted as package-manager chatter.
  if (lines.slice(end + 1).some((line) => line.startsWith("gate:")))
    findings.push("gate: unexpected diagnostic after the closing report");
  return findings;
}
