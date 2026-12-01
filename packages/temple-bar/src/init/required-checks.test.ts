// Setup requires the gate and title checks in its `main` ruleset once their
// workflows are on the default branch, through the stateful GitHub fake.

import assert from "node:assert/strict";
import test from "node:test";

import { codeScanningRule } from "./code-scanning.ts";
import { rulesetBody, type RulesetRule } from "./github-ruleset.ts";
import { REQUIRED_CHECKS, requiredChecksRule } from "./required-checks.ts";
import { RERUN_INIT } from "./requirements.ts";
import {
  GATE_CHECK,
  GATE_WORKFLOW_PATH,
  PR_TITLE_CHECK,
  PR_TITLE_WORKFLOW_PATH,
} from "./workflows.ts";
import {
  finishedWorld,
  judgeRuleset,
  mainRuleset,
  MAIN_ID,
  protect,
  writeTargets,
} from "./testing/github-world-presets.ts";
import {
  failure,
  ok,
  type GithubWorld,
  type WorldCall,
} from "./testing/github-world.ts";

const CHECKS = requiredChecksRule(REQUIRED_CHECKS);
const OWN = [...rulesetBody().rules, codeScanningRule()];
const MAIN_PATH = `repos/acme/widgets/rulesets/${String(MAIN_ID)}`;

/** Finished, except that setup's `main` ruleset holds `rules`. */
function world(rules: RulesetRule[] = OWN, files?: string[]): GithubWorld {
  const base = finishedWorld();
  return {
    ...base,
    files: files ?? base.files,
    rulesets: [{ ...mainRuleset("none"), rules }, judgeRuleset()],
  };
}

const withoutTitle = finishedWorld().files.filter(
  (file) => file !== PR_TITLE_WORKFLOW_PATH,
);
const withoutBoth = withoutTitle.filter((file) => file !== GATE_WORKFLOW_PATH);
const other = (rules: RulesetRule[]) => ({
  ...mainRuleset("none"),
  id: 9,
  name: "project",
  rules,
});

type Result = Awaited<ReturnType<typeof protect>>;

function items(result: Result): readonly string[] {
  const verdict = result.outcome.verdict;
  return verdict.kind === "finished" ? [] : verdict.items;
}

function writtenRules(result: Result): RulesetRule[] {
  const puts = result.writes.filter((call) => call.args.includes("PUT"));
  assert.equal(puts.length, 1, "one PUT applies the entire ruleset addition");
  assert.equal(puts[0]?.args[3], MAIN_PATH);
  return (JSON.parse(puts[0].input ?? "null") as { rules: RulesetRule[] })
    .rules;
}

/** The read just before the PUT is a fresh read of the same ruleset. */
function rereadBeforeWrite(result: Result): boolean {
  const calls = result.gh.calls;
  const put = calls.findIndex((call) => call.args.includes("PUT"));
  return calls[put - 1]?.args.join(" ") === `api ${MAIN_PATH}`;
}

const N8_TITLE =
  `${PR_TITLE_WORKFLOW_PATH} isn't on the default branch, though the judge ` +
  `workflow is, so the "${PR_TITLE_CHECK}" check can't be required. Run ` +
  `${RERUN_INIT} to write it and open a pull request for it: the judge ` +
  "refuses a change to a workflow, so ask the maintainer to review the " +
  "pull request and, if they agree, to merge it themselves as a repository " +
  "admin. Then run setup again.";

void test("setup requires both workflows' checks in its main ruleset, keeping every other rule, with one PUT", async () => {
  const result = await protect(world());
  assert.deepEqual(writtenRules(result), [...OWN, CHECKS]);
  assert.ok(rereadBeforeWrite(result));
  for (const path of [GATE_WORKFLOW_PATH, PR_TITLE_WORKFLOW_PATH]) {
    assert.ok(
      result.gh.calls.some(
        (call) =>
          call.args.includes(
            `repos/acme/widgets/contents/${path}?ref=5e7a9d0`,
          ) && call.args.includes("--jq"),
      ),
    );
  }
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("setup retains project checks, replaces stale contexts and makes their one rule strict", async () => {
  const build = { context: "build", integration_id: 99 };
  const result = await protect(
    world([
      ...OWN,
      {
        type: "required_status_checks",
        parameters: {
          strict_required_status_checks_policy: false,
          required_status_checks: [build, { context: GATE_CHECK }],
          project_setting: "kept",
        },
      },
    ]),
  );
  assert.deepEqual(
    writtenRules(result),
    [
      ...OWN,
      {
        ...CHECKS,
        parameters: {
          ...CHECKS.parameters,
          project_setting: "kept",
          required_status_checks: [
            build,
            ...(CHECKS.parameters?.required_status_checks as unknown[]),
          ],
        },
      },
    ],
    "the project's existing required checks must survive the merge",
  );
});

void test("setup requires only the workflow on the default branch; the other missing while the judge's is there ends non-zero", async () => {
  const result = await protect(world(OWN, withoutTitle));
  const rule = writtenRules(result).find(
    (entry) => entry.type === "required_status_checks",
  );
  assert.deepEqual(rule?.parameters?.required_status_checks, [
    { context: GATE_CHECK, integration_id: 15368 },
  ]);
  assert.match(
    result.questions[0] ?? "",
    /the "temple-bar gate" check required/,
  );
  assert.doesNotMatch(result.questions[0] ?? "", /temple-bar pr-title/);
  assert.deepEqual(items(result), [N8_TITLE]);
});

void test("a 404 only on stdout is not GitHub's not-found: setup fails rather than wait", async () => {
  const result = await protect(world(OWN, withoutTitle), {
    override: (call: WorldCall) =>
      call.path.endsWith(PR_TITLE_WORKFLOW_PATH)
        ? { code: 1, stdout: "HTTP 404", stderr: "HTTP 502", notFound: false }
        : undefined,
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.equal(
    items(result)[0],
    `Couldn't read ${PR_TITLE_WORKFLOW_PATH} from GitHub, so setup can't tell ` +
      `whether protection is finished:\n${PR_TITLE_WORKFLOW_PATH}: HTTP 502\nRun ${RERUN_INIT} ` +
      "again once GitHub answers.",
  );
});

void test("neither workflow there while the judge's is: no question, no write, and setup ends non-zero naming both", async () => {
  const result = await protect(world(OWN, withoutBoth));
  assert.deepEqual(result.questions, []);
  assert.deepEqual(writeTargets(result), []);
  assert.equal(items(result).length, 2);
  assert.match(
    items(result)[0] ?? "",
    /^\.github\/workflows\/temple-bar-gate\.yml isn't on/,
  );
});

void test("setup creates the main ruleset with both checks and CodeQL when analysed, under one yes", async () => {
  const files = finishedWorld().files.filter(
    (file) => !file.endsWith("temple-bar-judge.yml"),
  );
  const result = await protect({ ...world(OWN, files), rulesets: [] });
  assert.equal(result.questions.length, 1);
  assert.deepEqual(writeTargets(result), ["POST repos/acme/widgets/rulesets"]);
  const body = rulesetBody();
  assert.deepEqual(JSON.parse(result.writes[0]?.input ?? "null"), {
    ...body,
    rules: [...body.rules, codeScanningRule(), CHECKS],
  });
  assert.match(
    result.questions[0] ?? "",
    /create the `main` ruleset \(.*CodeQL's results required.*"temple-bar gate" and "temple-bar pr-title" checks required.*up to date with `main`\)/,
  );
  assert.equal(result.outcome.verdict.kind, "pending");
});

void test("setup leaves already required checks alone in its own main ruleset", async () => {
  const result = await protect(world([...OWN, CHECKS]));
  assert.deepEqual(writeTargets(result), []);
  assert.deepEqual(result.questions, []);
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("checks required only elsewhere still get added to setup's main ruleset", async () => {
  const result = await protect({ ...world(), orgRules: [CHECKS] });
  assert.deepEqual(writtenRules(result), [...OWN, CHECKS]);
});

void test("a ruleset setup did not create is left alone with manual steps for ready checks only", async () => {
  const result = await protect({
    ...world(OWN, withoutTitle),
    rulesets: [other(OWN), judgeRuleset()],
  });
  assert.deepEqual(writeTargets(result), []);
  assert.deepEqual(result.questions, []);
  assert.deepEqual(items(result), [
    N8_TITLE,
    `${GATE_WORKFLOW_PATH} is on the default branch, but its ruleset isn't ` +
      "one setup created, so setup leaves it alone. To require the " +
      '"temple-bar gate" check:\nOn GitHub, under Settings > Rules > ' +
      "Rulesets, edit the `main` ruleset so that it:\n  - requires the " +
      'status check "temple-bar gate" from GitHub Actions\n  - requires ' +
      "branches to be up to date before merging",
  ]);
});

void test("setup can accept effective checks in a ruleset it did not create", async () => {
  const result = await protect({
    ...world(),
    rulesets: [other([...OWN, CHECKS]), judgeRuleset()],
  });
  assert.deepEqual(writeTargets(result), []);
  assert.deepEqual(result.questions, []);
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("a foreign ruleset missing both ready checks gets manual steps and no write", async () => {
  const result = await protect({
    ...world(),
    rulesets: [other(OWN), judgeRuleset()],
  });
  assert.deepEqual(writeTargets(result), []);
  assert.match(
    items(result)[0] ?? "",
    /"temple-bar gate" and "temple-bar pr-title" from GitHub Actions/,
  );
});

void test("CodeQL and the two checks share one PUT, including failure and manual steps for both", async () => {
  for (const put of [ok(), failure("HTTP 403: forbidden")]) {
    const result = await protect(world(rulesetBody().rules), {
      override: (call) =>
        call.method === "PUT" && put.code !== 0 ? put : undefined,
    });
    assert.deepEqual(writtenRules(result), [
      ...rulesetBody().rules,
      codeScanningRule(),
      CHECKS,
    ]);
    assert.ok(rereadBeforeWrite(result));
    if (put.code === 0) {
      assert.equal(result.outcome.verdict.kind, "finished");
    } else {
      assert.equal(result.outcome.verdict.kind, "unfinished");
      const [failed] = items(result);
      assert.match(failed ?? "", /HTTP 403/);
      assert.match(failed ?? "", /requires code scanning results from CodeQL/);
      assert.match(
        failed ?? "",
        /requires the status checks "temple-bar gate" and "temple-bar pr-title"/,
      );
    }
  }
});

void test("an unreadable workflow is a setup failure, never a waiting success or a requirement for that check", async () => {
  const result = await protect(world(OWN, withoutTitle), {
    override: (call) =>
      call.path.endsWith(GATE_WORKFLOW_PATH)
        ? failure("gh: server error (HTTP 500)")
        : undefined,
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.equal(
    items(result)[0],
    `Couldn't read ${GATE_WORKFLOW_PATH} from GitHub, so setup can't tell ` +
      `whether protection is finished:\n${GATE_WORKFLOW_PATH}: gh: server error (HTTP 500)\nRun ` +
      `${RERUN_INIT} again once GitHub answers.`,
  );
  assert.deepEqual(writeTargets(result), []);
});

void test("unreadable or malformed own and effective rules are setup failures, not empty rules", async () => {
  for (const id of [MAIN_ID, 9]) {
    for (const answer of [
      failure("gh: server error (HTTP 500)"),
      ok({}),
      { ...ok(), stdout: "<html>" },
    ]) {
      const base = world();
      const rulesets =
        id === MAIN_ID ? base.rulesets : [other(OWN), judgeRuleset()];
      const result = await protect(
        { ...base, rulesets },
        {
          override: (call) =>
            call.method === "GET" &&
            (call.path.endsWith(`/rulesets/${String(id)}`) ||
              call.path.includes("/rules/branches/"))
              ? answer
              : undefined,
        },
      );
      assert.equal(result.outcome.verdict.kind, "unfinished");
      assert.match(items(result)[0] ?? "", /^Couldn't read/);
      assert.deepEqual(writeTargets(result), []);
    }
  }
});

void test("declining or having no terminal still names only ready checks in the manual steps, and ends non-zero", async () => {
  for (const answer of ["no", "no-terminal"] as const) {
    const result = await protect(world(OWN, withoutTitle), { answer });
    const declined = items(result).find((item) =>
      item.includes("nothing was changed"),
    );
    assert.match(declined ?? "", /requires the status check "temple-bar gate"/);
    assert.doesNotMatch(declined ?? "", /"temple-bar pr-title"/);
    assert.ok(items(result).includes(N8_TITLE));
    assert.deepEqual(writeTargets(result), []);
  }
});

void test("setup's main ruleset not active: checks listed there don't count, and setup says to activate it", async () => {
  const base = world([...OWN, CHECKS]);
  const [main, judge] = base.rulesets;
  assert.ok(main !== undefined && judge !== undefined);
  const result = await protect({
    ...base,
    rulesets: [{ ...main, enforcement: "evaluate" }, judge],
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.ok(
    items(result).some((item) =>
      /enforcement is "evaluate".*Set it to active/s.test(item),
    ),
  );
  assert.deepEqual(writeTargets(result), []);
});

void test("a strict rule with the wrong integration id in setup's ruleset doesn't count as required", async () => {
  const wrongApp = {
    ...CHECKS,
    parameters: {
      ...CHECKS.parameters,
      required_status_checks: [
        { context: GATE_CHECK, integration_id: 1 },
        { context: PR_TITLE_CHECK },
      ],
    },
  };
  const result = await protect(world([...OWN, wrongApp]));
  assert.deepEqual(writtenRules(result), [...OWN, CHECKS]);
});

void test("the write reads the ruleset again, keeping an edit made while the question was open", async () => {
  const edited = [...OWN, { type: "non_fast_forward" }];
  const result = await protect(world(), {
    onQuestion: (live) => {
      const main = live.rulesets.find((entry) => entry.id === MAIN_ID);
      if (main !== undefined) main.rules = edited;
    },
  });
  assert.deepEqual(writtenRules(result), [...edited, CHECKS]);
});
