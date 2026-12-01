// The judge's ruleset: created under the same yes once the judge workflow
// is on the default branch, through the stateful GitHub fake.

import assert from "node:assert/strict";
import test from "node:test";

import { rulesetBody } from "./github-ruleset.ts";
import { judgeRulesetBody, JUDGE_RULESET_NAME } from "./judge-ruleset.ts";
import { protectionQuestion } from "./protection-question.ts";
import {
  GITHUB_ACTIONS_APP_ID,
  JUDGE_CHECK,
  JUDGE_WORKFLOW_PATH,
} from "../judge/workflow.ts";
import {
  finishedWorld,
  judgeRuleset,
  mainRuleset,
  protect,
  writeTargets,
} from "./testing/github-world-presets.ts";
import {
  failure,
  NOT_FOUND,
  type GithubWorld,
} from "./testing/github-world.ts";

type Result = Awaited<ReturnType<typeof protect>>;

function createdBodies(result: Result): unknown[] {
  return result.writes
    .filter((call) => call.args.includes("POST"))
    .map((call) => JSON.parse(call.input ?? "null") as unknown);
}

function items(result: Result): readonly string[] {
  const verdict = result.outcome.verdict;
  return verdict.kind === "finished" ? [] : verdict.items;
}

/** Finished, with only `rulesets`, and the judge workflow on the branch or
 * not. With no `main` ruleset its rules are offered bare, as the gate and
 * title checks wait on the judge's. */
function world(
  rulesets: GithubWorld["rulesets"],
  judgeOnMain: boolean,
): GithubWorld {
  const base = finishedWorld();
  return {
    ...base,
    files: judgeOnMain
      ? base.files
      : base.files.filter((file) => file !== JUDGE_WORKFLOW_PATH),
    rulesets,
  };
}

void test("judgeRulesetBody: requires the judge's check from GitHub Actions on up-to-date branches, and lets only the admin role past it, through a pull request", () => {
  const body = judgeRulesetBody();
  assert.equal(body.name, JUDGE_RULESET_NAME);
  assert.deepEqual(body.conditions, {
    ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] },
  });
  assert.deepEqual(body.rules, [
    {
      type: "required_status_checks",
      parameters: {
        strict_required_status_checks_policy: true,
        do_not_enforce_on_create: false,
        required_status_checks: [
          { context: JUDGE_CHECK, integration_id: GITHUB_ACTIONS_APP_ID },
        ],
      },
    },
  ]);
  assert.deepEqual(body.bypass_actors, [
    { actor_id: 5, actor_type: "RepositoryRole", bypass_mode: "pull_request" },
  ]);
  // The `main` ruleset keeps nobody past it.
  assert.deepEqual(rulesetBody().bypass_actors, []);
});

void test("offerRuleset: with the judge on the default branch, one yes creates the `main` ruleset, then the judge's", async () => {
  const result = await protect(world([], true), { approved: true });
  const [main, judge] = createdBodies(result);
  assert.equal((main as { name?: unknown }).name, "main: pull requests only");
  assert.deepEqual(judge, judgeRulesetBody());
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("offerRuleset: the judge not on the default branch yet: only the `main` ruleset, and setup is pending on its merge", async () => {
  const result = await protect(world([], false), { approved: true });
  assert.equal(createdBodies(result).length, 1);
  assert.equal(result.outcome.verdict.kind, "pending");
  assert.match(
    items(result)[0] ?? "",
    /^The judge workflow \(.*\) isn't on the default branch yet/,
  );
  assert.match(
    items(result)[0] ?? "",
    /run `pnpm exec temple-bar init` again\.$/,
  );
});

void test("offerRuleset: a run after the setup pull request merged adds only the judge's ruleset, asking about it alone", async () => {
  const result = await protect(world([mainRuleset("all")], true));
  assert.deepEqual(result.questions, [
    protectionQuestion({ main: false, judge: true, requireCodeQl: false }),
  ]);
  assert.deepEqual(createdBodies(result), [judgeRulesetBody()]);
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("offerRuleset: both rulesets there: nothing asked or created", async () => {
  const result = await protect(finishedWorld());
  assert.deepEqual(createdBodies(result), []);
  assert.deepEqual(result.questions, []);
});

void test("offerRuleset: the judge's ruleset alone doesn't count as the `main` ruleset", async () => {
  const result = await protect(world([judgeRuleset()], true), {
    approved: true,
  });
  const [main] = createdBodies(result);
  assert.equal(createdBodies(result).length, 1);
  assert.equal((main as { name?: unknown }).name, "main: pull requests only");
});

void test("offerRuleset: the judge's ruleset failing to create says what was created and how to add the rest", async () => {
  let posts = 0;
  const result = await protect(world([], true), {
    approved: true,
    override: (call) => {
      if (call.method !== "POST") return undefined;
      posts += 1;
      return posts === 2 ? NOT_FOUND : undefined;
    },
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  const [failed] = items(result);
  assert.match(failed ?? "", /^Created "main: pull requests only", but/);
  assert.match(failed ?? "", /HTTP 404/);
  assert.match(failed ?? "", /requires the status check "temple-bar judge"/);
});

// Only GitHub's "not found" means the workflow hasn't arrived yet. Any other
// failure leaves setup not knowing, so it fails rather than reporting the
// rulesets in place: everything else here is already set up.
for (const [what, stderr] of [
  ["a server error", "gh: Service Unavailable (HTTP 503)"],
  ["a refusal", "gh: Forbidden (HTTP 403)"],
  ["no answer at all", "error connecting to api.github.com"],
] as const) {
  void test(`offerRuleset: the judge workflow unreadable with ${what} fails setup with its own message, and never creates the judge's ruleset`, async () => {
    const result = await protect(world([mainRuleset("all")], true), {
      override: (call) =>
        call.path.endsWith(JUDGE_WORKFLOW_PATH) ? failure(stderr) : undefined,
    });
    assert.equal(result.outcome.verdict.kind, "unfinished");
    assert.equal(
      items(result)[0],
      "Couldn't read .github/workflows/temple-bar-judge.yml from GitHub, so " +
        "setup can't tell whether protection is finished:\n" +
        `.github/workflows/temple-bar-judge.yml: ${stderr}\nRun ` +
        "`pnpm exec temple-bar init` again once GitHub answers.",
    );
    assert.deepEqual(writeTargets(result), []);
    assert.deepEqual(result.questions, []);
  });
}

void test("offerRuleset: the judge workflow not found is still only waiting for the merge, not a failure", async () => {
  const base = world([mainRuleset("all")], false);
  const result = await protect({
    ...base,
    files: base.files.filter((file) => !file.startsWith(".github/")),
    defaultSetup: { state: "configured", languages: ["javascript-typescript"] },
    analyses: base.analyses.filter(
      (entry) => entry.category !== "/language:actions",
    ),
  });
  assert.deepEqual(result.outcome.verdict, {
    kind: "pending",
    items: [
      `The judge workflow (${JUDGE_WORKFLOW_PATH}) isn't on the default ` +
        "branch yet, so the judge's check isn't required yet: requiring a " +
        "check that never runs would block every pull request. Merge " +
        "setup's pull request, then run `pnpm exec temple-bar init` again.",
    ],
  });
});
