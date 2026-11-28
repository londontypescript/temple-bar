// Setup's verdict and the gate judge CodeQL's rule with one predicate, the
// gate's findCodeScanningProblem, imported by setup rather than copied. One
// table of rule lists runs through what setup decides with and through the
// gate's own outcome, so the two can't drift apart.

import assert from "node:assert/strict";
import test from "node:test";

import {
  codeScanningOutcome,
  findCodeScanningProblem,
} from "../gate/code-scanning-rule.ts";
import { codeScanningRule, requiresCodeQl } from "./code-scanning.ts";
import type { RulesetRule } from "./github-ruleset.ts";
import { createFakeContext } from "../testing/fakes.ts";

const scanning = (...tools: object[]): RulesetRule => ({
  type: "code_scanning",
  parameters: { code_scanning_tools: tools },
});
const codeQl = (alerts: string, security: string) => ({
  tool: "CodeQL",
  alerts_threshold: alerts,
  security_alerts_threshold: security,
});

const TABLE: readonly (readonly [
  string,
  RulesetRule[],
  "pass" | "fail",
  boolean,
])[] = [
  ["no entry", [{ type: "deletion" }], "fail", false],
  ["setup's thresholds", [codeScanningRule()], "pass", true],
  ["stricter", [scanning(codeQl("all", "all"))], "pass", true],
  ["weaker alerts", [scanning(codeQl("none", "high_or_higher"))], "fail", true],
  [
    "weaker security alerts",
    [scanning(codeQl("errors", "critical"))],
    "fail",
    true,
  ],
  [
    "another tool only",
    [scanning({ tool: "Semgrep", alerts_threshold: "all" })],
    "fail",
    false,
  ],
  [
    "two entries, one strong",
    [
      scanning(codeQl("none", "none")),
      scanning(codeQl("errors", "high_or_higher")),
    ],
    "pass",
    true,
  ],
];

for (const [name, rules, expected, hasEntry] of TABLE) {
  void test(`CodeQL rule agreement: ${name} ${expected === "pass" ? "passes" : "fails"} for setup and for the gate alike`, async () => {
    const setupSays =
      findCodeScanningProblem(rules) === undefined ? "pass" : "fail";
    const gate = await codeScanningOutcome(createFakeContext(), rules, () =>
      Promise.resolve({ ok: true, place: "default-branch" }),
    );
    assert.equal(setupSays, expected);
    assert.equal(gate.status === "passed" ? "pass" : "fail", expected);
    // Whether setup offers its rule: only when no CodeQL entry exists at
    // all; a weak one is reported, never rewritten.
    assert.equal(requiresCodeQl(rules), hasEntry);
  });
}
