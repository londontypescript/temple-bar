// The verdict's rows about the rules GitHub enforces and the workflows
// behind them (N8, N8b, N9, N17a to N17d, N19, N22), through the stateful
// fake. Each test asserts the row's exact item, and that no write touches a
// rule setup reports.

import assert from "node:assert/strict";
import test from "node:test";

import { JUDGE_WORKFLOW_PATH } from "../judge/workflow.ts";
import { codeScanningRule } from "./code-scanning.ts";
import { rulesetBody, type RulesetRule } from "./github-ruleset.ts";
import { REQUIRED_CHECKS, requiredChecksRule } from "./required-checks.ts";
import { RERUN_INIT } from "./requirements.ts";
import { GATE_WORKFLOW_PATH } from "./workflows.ts";
import {
  finishedWorld,
  JUDGE_ID,
  judgeRuleset,
  mainRuleset,
  MAIN_ID,
  protect,
  writeTargets,
} from "./testing/github-world-presets.ts";
import { ok, type GithubWorld } from "./testing/github-world.ts";

type Result = Awaited<ReturnType<typeof protect>>;

function items(result: Result): readonly string[] {
  const verdict = result.outcome.verdict;
  return verdict.kind === "finished" ? [] : verdict.items;
}

function unfinished(result: Result, expected: readonly string[]): void {
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.deepEqual(items(result), expected);
}

const ASK =
  "ask the maintainer to review the pull request and, if they agree, to " +
  "merge it themselves as a repository admin.";
const withoutGate = finishedWorld().files.filter(
  (f) => f !== GATE_WORKFLOW_PATH,
);
const scanning = (alerts: string, security: string): RulesetRule => ({
  type: "code_scanning",
  parameters: {
    code_scanning_tools: [
      {
        tool: "CodeQL",
        alerts_threshold: alerts,
        security_alerts_threshold: security,
      },
    ],
  },
});

/** Finished, with setup's `main` ruleset holding `rules` instead. */
function withMainRules(rules: RulesetRule[]): GithubWorld {
  return {
    ...finishedWorld(),
    rulesets: [{ ...mainRuleset("none"), rules }, judgeRuleset()],
  };
}

const CHECKS = requiredChecksRule(REQUIRED_CHECKS);

void test("N8: the gate workflow missing while the judge's is there, neither check required yet: land it through a pull request", async () => {
  const own = {
    ...mainRuleset("none"),
    rules: [...rulesetBody().rules, codeScanningRule()],
  };
  const world = { ...finishedWorld(), files: withoutGate, rulesets: [own] };
  const result = await protect(world, { answer: "no" });
  assert.equal(
    items(result)[0],
    `${GATE_WORKFLOW_PATH} isn't on the default branch, though the judge ` +
      'workflow is, so the "temple-bar gate" check can\'t be required. Run ' +
      `${RERUN_INIT} to write it and land it through a pull request, then ` +
      "run setup again.",
  );
});

void test("N8: the gate's check required and the judge's too: the pull request needs the maintainer's review", async () => {
  unfinished(await protect({ ...finishedWorld(), files: withoutGate }), [
    `${GATE_WORKFLOW_PATH} isn't on the default branch, though the judge ` +
      'workflow is, so the "temple-bar gate" check never reports. Run ' +
      `${RERUN_INIT} to write it and open a pull request for it: the judge ` +
      `refuses a change to a workflow, so ${ASK} Then run setup again.`,
  ]);
});

void test("N8b: the judge's check required with its workflow gone is never the bootstrap state", async () => {
  const world = {
    ...finishedWorld(),
    files: finishedWorld().files.filter((f) => f !== JUDGE_WORKFLOW_PATH),
  };
  unfinished(await protect(world), [
    "The judge's check is required on the default branch, but " +
      `${JUDGE_WORKFLOW_PATH} isn't there, so no pull request can pass it. ` +
      `Run ${RERUN_INIT} to write it and open a pull request. ` +
      "Ask the maintainer to review the pull request and, if they agree, to " +
      "merge it themselves as a repository admin.",
  ]);
});

const WEAK_CODEQL =
  "The default branch requires CodeQL's results more loosely than setup " +
  'does: CodeQL\'s results must block a merge on alerts_threshold "errors" ' +
  'or stricter and security_alerts_threshold "high_or_higher" or stricter. ' +
  "Setup never changes an existing CodeQL entry. To fix it by hand:\nOn " +
  "GitHub, under Settings > Rules > Rulesets, edit the `main` ruleset so " +
  "that it:\n  - requires code scanning results from CodeQL, blocking a " +
  'merge on\n    alerts at "Errors" and security alerts at "High or higher"';

void test("N9: a CodeQL entry weaker than setup's ends non-zero, and is never written", async () => {
  const world = withMainRules([
    ...rulesetBody().rules,
    CHECKS,
    scanning("none", "high_or_higher"),
  ]);
  const result = await protect(world);
  unfinished(result, [WEAK_CODEQL]);
  assert.deepEqual(writeTargets(result), []);
});

void test("N9: weak in setup's own ruleset, strict in another: still reported, still never written", async () => {
  const world = {
    ...withMainRules([
      ...rulesetBody().rules,
      CHECKS,
      scanning("errors", "critical"),
    ]),
    orgRules: [codeScanningRule()],
  };
  const result = await protect(world);
  unfinished(result, [WEAK_CODEQL]);
  assert.deepEqual(writeTargets(result), []);
});

void test("N17a: a merge method added to the `main` ruleset is a weakening, named", async () => {
  const rules = rulesetBody().rules.map((rule) =>
    rule.type === "pull_request"
      ? {
          ...rule,
          parameters: {
            ...rule.parameters,
            allowed_merge_methods: ["squash", "merge"],
          },
        }
      : rule,
  );
  const result = await protect(
    withMainRules([...rules, CHECKS, codeScanningRule()]),
  );
  unfinished(result, [
    "The rules GitHub enforces on the default branch don't match setup's " +
      '`main` ruleset: pull_request: allowed_merge_methods is ["squash","merge"], ' +
      'must be only ["squash"]. Setup leaves an existing ruleset alone, so edit ' +
      "it by hand under Settings > Rules > Rulesets, active (not evaluate), so " +
      "that it matches:\n  - requires a pull request before merging, with 0 " +
      "required approvals,\n    and allows squash merges only\n  - requires " +
      "linear history and signed commits\n  - blocks force pushes\n  - " +
      "restricts deletions\n  - has no bypass list",
  ]);
});

void test("N17b: the judge's check required loosely is reported with the manual steps", async () => {
  const judge = judgeRuleset();
  judge.rules = judge.rules.map((rule) => ({
    ...rule,
    parameters: {
      ...rule.parameters,
      strict_required_status_checks_policy: false,
    },
  }));
  const result = await protect({
    ...finishedWorld(),
    rulesets: [mainRuleset("all"), judge],
  });
  unfinished(result, [
    "The judge's check is required more loosely than setup requires it: " +
      'the "temple-bar judge" check must come from GitHub Actions, on ' +
      "branches up to date before merging. Edit it by hand to match:\nOn " +
      'GitHub, under Settings > Rules > Rulesets, add a ruleset named "main: ' +
      'the judge" targeting the default branch that:\n  - requires the status ' +
      'check "temple-bar judge" from GitHub Actions\n  - requires branches to ' +
      "be up to date before merging",
  ]);
});

void test("N17c: the gate and title checks listed loosely in a ruleset setup didn't make are reported, one item each", async () => {
  const loose = {
    ...CHECKS,
    parameters: {
      ...CHECKS.parameters,
      strict_required_status_checks_policy: false,
    },
  };
  const project = {
    ...mainRuleset("none"),
    id: 9,
    name: "project",
    rules: [...rulesetBody().rules, codeScanningRule(), loose],
  };
  const result = await protect({
    ...finishedWorld(),
    rulesets: [project, judgeRuleset()],
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.equal(items(result).length, 2);
  assert.equal(
    items(result)[0],
    'The "temple-bar gate" check is required more loosely than setup ' +
      "requires it: it must come from GitHub Actions, on branches up to date " +
      "before merging. Edit it by hand:\nOn GitHub, under Settings > Rules > " +
      "Rulesets, edit the `main` ruleset so that it:\n  - requires the status " +
      'check "temple-bar gate" from GitHub Actions\n  - requires branches to ' +
      "be up to date before merging",
  );
});

void test("N17d: checks GitHub accepted but didn't apply aren't excused by the judge still waiting for its workflow", async () => {
  const world = {
    ...finishedWorld(),
    files: finishedWorld().files.filter((f) => f !== JUDGE_WORKFLOW_PATH),
    rulesets: [
      {
        ...mainRuleset("none"),
        rules: [...rulesetBody().rules, codeScanningRule()],
      },
    ],
  };
  const result = await protect(world, {
    override: (call) => (call.method === "PUT" ? ok({}) : undefined),
  });
  unfinished(result, [
    "The rules GitHub enforces on the default branch still lack the " +
      '"temple-bar gate" check and the "temple-bar pr-title" check. Check ' +
      "under Settings > Rules > Rulesets that the rulesets holding them are " +
      `active, then run ${RERUN_INIT} again.`,
    `The judge workflow (${JUDGE_WORKFLOW_PATH}) isn't on the default ` +
      "branch yet, so the judge's check isn't required yet: requiring a " +
      "check that never runs would block every pull request. Merge setup's " +
      `pull request, then run ${RERUN_INIT} again.`,
  ]);
});

void test("N19: a full page of effective rules is never read as the whole list", async () => {
  const world = {
    ...finishedWorld(),
    orgRules: Array.from({ length: 100 }, () => ({ type: "deletion" })),
  };
  const result = await protect(world);
  assert.equal(
    items(result)[0],
    "Couldn't read the rules on the default branch from GitHub, so setup " +
      "can't tell whether protection is finished:\nGitHub listed 100 rules, " +
      "the most one read returns, so the list may be incomplete\nRun " +
      `${RERUN_INIT} again once GitHub answers.`,
  );
});

/** Finished but for GitHub's own squash defaults, so a question opens. */
function asking(): GithubWorld {
  return {
    ...finishedWorld(),
    squash: { title: "COMMIT_OR_PR_TITLE", message: "COMMIT_MESSAGES" },
  };
}

void test("N22: the default branch renamed while the question was open", async () => {
  const result = await protect(asking(), {
    onQuestion: (live) => {
      live.defaultBranch = "trunk";
    },
  });
  unfinished(result, [
    "The default branch changed while setup ran (from main to trunk), so " +
      `setup can't tell whether protection is finished. Run ${RERUN_INIT} again.`,
  ]);
});

void test("N22: the judge workflow and its rule removed during the question never read as the bootstrap state", async () => {
  const result = await protect(asking(), {
    onQuestion: (live) => {
      live.files = live.files.filter((f) => f !== JUDGE_WORKFLOW_PATH);
      live.rulesets = live.rulesets.filter((r) => r.id !== JUDGE_ID);
    },
  });
  const tail = `was on the default branch when setup started and isn't now, so setup can't tell whether protection is finished. Run ${RERUN_INIT} again.`;
  // The rule still lacking is listed with where to look: a removal is no
  // cause for it to be missing.
  unfinished(result, [
    "The rules GitHub enforces on the default branch still lack the " +
      "judge's check. Check under Settings > Rules > Rulesets that the " +
      `rulesets holding them are active, then run ${RERUN_INIT} again.`,
    `The judge workflow ${tail}`,
    `The judge's check ${tail}`,
  ]);
  assert.ok(result.world.rulesets.some((r) => r.id === MAIN_ID));
});
