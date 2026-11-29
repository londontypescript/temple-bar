// The verdict as a pure function, for states no consistent GitHub reaches:
// every rule passing with no language to analyse must still not read as
// finished, and items always print problems first, in row order.

import assert from "node:assert/strict";
import test from "node:test";

import { JUDGE_WORKFLOW_PATH } from "../judge/workflow.ts";
import { codeScanningRule } from "./code-scanning.ts";
import { rulesetBody } from "./github-ruleset.ts";
import { judgeRulesetBody } from "./judge-ruleset.ts";
import type { ProtectionState } from "./protection-state.ts";
import {
  protectionVerdict,
  unfinishedOrPending,
} from "./protection-verdict.ts";
import { REQUIRED_CHECKS, requiredChecksRule } from "./required-checks.ts";
import { RERUN_INIT } from "./requirements.ts";
import type { Carried } from "./rules-verdict.ts";

const origin = { owner: "acme", repo: "widgets" };
const RULES = [
  ...rulesetBody().rules,
  codeScanningRule(),
  requiredChecksRule(REQUIRED_CHECKS),
  // GitHub names the ruleset each effective rule comes from.
  ...judgeRulesetBody().rules.map((rule) => ({ ...rule, ruleset_id: 7 })),
];
const present = { kind: "present" } as const;

/** Every rule passing, every workflow there, setup's bypass list and
 * squash defaults, and CodeQL configured: only the languages vary. */
function state(languages: string[], scanned: string[]): ProtectionState {
  return {
    items: [],
    listing: [],
    repository: {
      private: false,
      defaultBranch: "main",
      admin: true,
      fullName: "acme/widgets",
    },
    squash: { kind: "set" },
    workflows: {
      [JUDGE_WORKFLOW_PATH]: present,
      ...Object.fromEntries(
        REQUIRED_CHECKS.map((check) => [check.path, present]),
      ),
    },
    languages: { languages, unsure: false },
    defaultSetup: { state: "configured", languages: scanned },
    analyses: scanned.map((name) => ({
      category: `/language:${name}`,
      error: "",
      createdAt: 1,
    })),
    runs: {},
    judge: {
      id: 7,
      name: "main: the judge",
      enforcement: "active",
      bypass: {
        kind: "listed",
        actors: [
          {
            actor_id: 5,
            actor_type: "RepositoryRole",
            bypass_mode: "pull_request",
          },
        ],
      },
    },
    effective: RULES,
  };
}

const carried: Carried = {
  done: new Set(),
  items: [],
  before: { defaultBranch: "main", judgeWorkflow: true, judgeCheck: true },
};

void test("F0: every rule passing and every language analysed is finished", () => {
  assert.deepEqual(
    protectionVerdict(state(["actions"], ["actions"]), carried, origin),
    {
      kind: "finished",
      languages: ["actions"],
    },
  );
});

void test("F0 (c): every rule passing with no language at all still isn't finished", () => {
  assert.deepEqual(protectionVerdict(state([], []), carried, origin), {
    kind: "unfinished",
    items: [
      "CodeQL has no language to analyse on the default branch, so setup " +
        "can't tell that it covers it. Check its setup under Settings > " +
        `Advanced Security, then run ${RERUN_INIT} again.`,
    ],
  });
});

const UNCONFIRMED = `Setup couldn't confirm that GitHub protection is finished. Run ${RERUN_INIT} again.`;

void test("a state missing a fact finished needs, with no row for it, still isn't finished", () => {
  const withoutWorkflows = {
    ...state(["actions"], ["actions"]),
    workflows: undefined,
  };
  assert.deepEqual(protectionVerdict(withoutWorkflows, carried, origin), {
    kind: "unfinished",
    items: [UNCONFIRMED],
  });
});

void test("an unexplained gap beside a pending item never ends 0 as pending", () => {
  const analysing: ProtectionState = {
    ...state(["actions", "javascript-typescript"], ["actions"]),
    defaultSetup: {
      state: "configured",
      languages: ["actions", "javascript-typescript"],
    },
    runs: { underWay: "https://github.com/acme/widgets/actions/runs/9" },
    // Read in part: the gate workflow's entry is absent, though its check
    // is required.
    workflows: { [JUDGE_WORKFLOW_PATH]: present },
  };
  assert.deepEqual(protectionVerdict(analysing, carried, origin), {
    kind: "unfinished",
    items: [
      UNCONFIRMED,
      "CodeQL hasn't analysed the default branch for javascript-typescript " +
        "yet, and its run is under way: " +
        "https://github.com/acme/widgets/actions/runs/9. Once it has " +
        `finished, run ${RERUN_INIT} again.`,
    ],
  });
});

void test("with no judge's ruleset, a judge's check another ruleset carries is never setup's", () => {
  const withoutJudge = { ...state(["actions"], ["actions"]), judge: undefined };
  const verdict = protectionVerdict(withoutJudge, carried, origin);
  assert.equal(verdict.kind, "unfinished");
  assert.match(
    "items" in verdict ? (verdict.items[0] ?? "") : "",
    /^The judge's check on the default branch comes from another ruleset, and the judge's ruleset, "main: the judge", is missing/,
  );
});

void test("items print problems first in row order, then pending ones; only pending items are pending", () => {
  assert.deepEqual(
    unfinishedOrPending([
      { row: "P1", text: "p1" },
      { row: "N22", text: "n22" },
      { row: "N4", text: "n4" },
      { row: "N4", text: "n4 again" },
    ]),
    { kind: "unfinished", items: ["n4", "n4 again", "n22", "p1"] },
  );
  assert.deepEqual(
    unfinishedOrPending([
      { row: "P2b", text: "b" },
      { row: "P1b", text: "a" },
    ]),
    { kind: "pending", items: ["a", "b"] },
  );
});
