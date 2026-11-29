// Setup's CodeQL step, under the same yes as the rulesets: its languages
// set from what is on the default branch, its results required in the
// `main` ruleset only once CodeQL has analysed the default branch, through
// the stateful GitHub fake.

import assert from "node:assert/strict";
import test from "node:test";

import { codeScanningRule } from "./code-scanning.ts";
import { rulesetBody } from "./github-ruleset.ts";
import { protectionQuestion } from "./protection-question.ts";
import { REQUIRED_CHECKS, withRequiredChecks } from "./required-checks.ts";
import { RERUN_INIT } from "./requirements.ts";
import {
  afterSetupMergeWorld,
  finishedWorld,
  judgeRuleset,
  mainRuleset,
  MAIN_ID,
  protect,
  run,
  RUN_URL,
  WORKFLOWS,
  writeTargets,
} from "./testing/github-world-presets.ts";
import { failure, type GithubWorld } from "./testing/github-world.ts";

const BOTH = ["actions", "javascript-typescript"];

/** Everything else finished, CodeQL off and never run. */
function codeQlOff(): GithubWorld {
  return {
    ...finishedWorld(),
    defaultSetup: { state: "not-configured", languages: [] },
    analyses: [],
    runs: [],
    codeQlWorkflowId: undefined,
  };
}

function items(result: Awaited<ReturnType<typeof protect>>): readonly string[] {
  const verdict = result.outcome.verdict;
  return verdict.kind === "finished" ? [] : verdict.items;
}

void test("codeScanningRule: CodeQL, blocking on errors and on high or critical security alerts, as temple-bar's own `main` ruleset has", () => {
  assert.deepEqual(codeScanningRule(), {
    type: "code_scanning",
    parameters: {
      code_scanning_tools: [
        {
          tool: "CodeQL",
          alerts_threshold: "errors",
          security_alerts_threshold: "high_or_higher",
        },
      ],
    },
  });
});

void test("CodeQL off: the one question names the branch's languages, and a yes turns default setup on for them", async () => {
  const result = await protect(codeQlOff());
  assert.deepEqual(result.questions, [
    protectionQuestion({
      main: false,
      judge: false,
      codeQl: { kind: "turn-on", languages: BOTH, scan: BOTH },
      requireCodeQl: false,
      checks: [],
      squashDefaults: false,
    }),
  ]);
  assert.match(
    result.questions[0] ?? "",
    /turn on CodeQL code scanning for actions and javascript-typescript/,
  );
  const [patch] = result.writes;
  assert.deepEqual(patch?.args, [
    "api",
    "--method",
    "PATCH",
    "repos/acme/widgets/code-scanning/default-setup",
    "--input",
    "-",
  ]);
  assert.deepEqual(JSON.parse(patch.input ?? "null"), {
    state: "configured",
    languages: BOTH,
  });
  assert.equal(
    result.outcome.said,
    "Turned on CodeQL code scanning for actions and javascript-typescript.",
  );
  assert.equal(result.outcome.verdict.kind, "pending");
  assert.equal(
    result.writes.length,
    1,
    "its rule isn't required before analysing",
  );
});

void test("CodeQL on with its first run under way: nothing asked or changed, and setup is pending", async () => {
  const world = {
    ...finishedWorld(),
    analyses: [],
    runs: [run(3, "in_progress")],
    rulesets: [mainRuleset("checks"), judgeRuleset()],
  };
  const result = await protect(world);
  assert.deepEqual(result.questions, []);
  assert.deepEqual(writeTargets(result), []);
  assert.deepEqual(items(result), [
    "CodeQL hasn't analysed the default branch for actions and " +
      `javascript-typescript yet, and its run is under way: ${RUN_URL}3. ` +
      `Once it has finished, run ${RERUN_INIT} again.`,
  ]);
});

void test("CodeQL analysed: a yes adds its rule to setup's `main` ruleset, keeping the rules it has, and setup finishes", async () => {
  const world = {
    ...finishedWorld(),
    rulesets: [mainRuleset("checks"), judgeRuleset()],
  };
  const result = await protect(world);
  assert.match(
    result.questions[0] ?? "",
    /add to the `main` ruleset: CodeQL's/,
  );
  const [put] = result.writes;
  assert.equal(put?.args[3], `repos/acme/widgets/rulesets/${String(MAIN_ID)}`);
  assert.deepEqual(JSON.parse(put.input ?? "null"), {
    rules: [...mainRuleset("checks").rules, codeScanningRule()],
  });
  assert.match(result.outcome.said, /Required CodeQL's results/);
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("CodeQL analysed and no `main` ruleset yet: its rule goes into the ruleset being created", async () => {
  const world = { ...finishedWorld(), rulesets: [judgeRuleset()] };
  const result = await protect(world);
  assert.match(
    result.questions[0] ?? "",
    /create the `main` ruleset \(.*CodeQL's results required/,
  );
  const [post] = result.writes;
  const body = rulesetBody();
  assert.deepEqual(JSON.parse(post?.input ?? "null"), {
    ...body,
    rules: withRequiredChecks(
      [...body.rules, codeScanningRule()],
      REQUIRED_CHECKS,
    ),
  });
  assert.deepEqual(writeTargets(result), ["POST repos/acme/widgets/rulesets"]);
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("CodeQL analysed but the branch's ruleset isn't setup's: left alone, with the steps, and setup ends non-zero", async () => {
  const ours = { ...mainRuleset("checks"), id: 9, name: "ours" };
  const world = { ...finishedWorld(), rulesets: [ours, judgeRuleset()] };
  const result = await protect(world);
  assert.deepEqual(result.questions, []);
  assert.deepEqual(writeTargets(result), []);
  assert.deepEqual(items(result), [
    "CodeQL has analysed the default branch, but its ruleset isn't one " +
      "setup created, so setup leaves it alone. To require CodeQL's " +
      "results:\nOn GitHub, under Settings > Rules > Rulesets, edit the " +
      "`main` ruleset so that it:\n  - requires code scanning results from " +
      'CodeQL, blocking a merge on\n    alerts at "Errors" and security ' +
      'alerts at "High or higher"',
  ]);
});

void test("CodeQL already required and analysed: nothing asked, and setup is finished", async () => {
  const result = await protect(finishedWorld());
  assert.deepEqual(result.questions, []);
  assert.equal(
    result.outcome.said,
    "The rulesets for the default branch already exist; left them alone.",
  );
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("a private repository: CodeQL is left off, never asked about, and setup ends non-zero", async () => {
  const result = await protect({ ...codeQlOff(), private: true });
  assert.deepEqual(result.questions, []);
  assert.deepEqual(writeTargets(result), []);
  assert.ok(
    items(result).includes(
      "The repository is private, so setup can't protect it: Temple Bar " +
        "sets up only public repositories.",
    ),
  );
});

void test("one yes covers everything at once, and the question names it all", async () => {
  const world = { ...codeQlOff(), rulesets: [] };
  const result = await protect(world);
  assert.equal(result.questions.length, 1);
  assert.equal(
    result.questions[0],
    "On GitHub now, create the `main` ruleset (pull request required, " +
      "squash merges only, linear history, signed commits, no force-push, " +
      'no deletion, no bypass, the "temple-bar gate" and "temple-bar ' +
      'pr-title" checks required from GitHub Actions, on branches up to ' +
      "date with `main`), create the judge's ruleset (the judge's check " +
      "required, and branches up to date with `main`), and turn on CodeQL " +
      "code scanning for actions and javascript-typescript (GitHub's " +
      "default setup; its results are required on a later run, once it " +
      "has analysed the default branch)?",
  );
  assert.deepEqual(writeTargets(result), [
    "POST repos/acme/widgets/rulesets",
    "POST repos/acme/widgets/rulesets",
    "PATCH repos/acme/widgets/code-scanning/default-setup",
  ]);
  assert.match(
    result.outcome.said,
    /Created the "main: pull requests only" and "main: the judge" rulesets/,
  );
  assert.match(result.outcome.said, /Turned on CodeQL/);
});

void test("a no changes nothing, says how to set CodeQL up by hand, and ends non-zero", async () => {
  const result = await protect(codeQlOff(), { answer: "no" });
  assert.deepEqual(writeTargets(result), []);
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.ok(
    items(result).includes(
      "OK, nothing was changed on GitHub. To do it yourself:\nOn GitHub, " +
        "under Settings > Advanced Security, set up CodeQL analysis with " +
        'the "Default" setup, scanning actions and javascript-typescript.',
    ),
  );
});

void test("no terminal changes nothing and names the flag an agent passes after asking", async () => {
  const result = await protect(codeQlOff(), { answer: "no-terminal" });
  assert.deepEqual(writeTargets(result), []);
  assert.deepEqual(items(result), [
    "CodeQL code scanning is off.",
    "No terminal to ask in, so nothing was changed on GitHub. An agent: " +
      "ask the user, and only if they say yes run `pnpm exec temple-bar " +
      "init --create-ruleset`. Or do it yourself:\nOn GitHub, under " +
      "Settings > Advanced Security, set up CodeQL analysis with the " +
      '"Default" setup, scanning actions and javascript-typescript.',
  ]);
});

for (const [what, stderr] of [
  ["a 422", "gh: not in the required state (HTTP 422)"],
  ["a 403", "gh: Must have admin rights (HTTP 403)"],
] as const) {
  void test(`turning CodeQL on refused with ${what} is reported with GitHub's text and the steps, and ends non-zero`, async () => {
    const result = await protect(codeQlOff(), {
      override: (call) =>
        call.method === "PATCH" ? failure(stderr) : undefined,
    });
    assert.equal(result.outcome.verdict.kind, "unfinished");
    assert.equal(
      items(result)[0],
      "GitHub refused to turn on CodeQL for actions and " +
        `javascript-typescript:\n${stderr}\nTo do the rest yourself:\n` +
        "On GitHub, under Settings > Advanced Security, set up CodeQL " +
        'analysis with the "Default" setup, scanning actions and ' +
        "javascript-typescript.",
    );
  });
}

void test("CodeQL's state unreadable: the rulesets still go ahead, and setup ends non-zero saying why", async () => {
  const world = { ...codeQlOff(), rulesets: [] };
  const result = await protect(world, {
    override: (call) =>
      call.method === "GET" &&
      call.path.endsWith("/code-scanning/default-setup")
        ? failure("gh: Bad credentials (HTTP 401)")
        : undefined,
  });
  assert.deepEqual(writeTargets(result), [
    "POST repos/acme/widgets/rulesets",
    "POST repos/acme/widgets/rulesets",
  ]);
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.equal(
    items(result)[0],
    "Couldn't read CodeQL's state from GitHub, so setup can't tell whether " +
      "protection is finished:\ngh: Bad credentials (HTTP 401)\nRun " +
      `${RERUN_INIT} again once GitHub answers.`,
  );
});

const SEMGREP = { tool: "Semgrep", alerts_threshold: "all" };
const scanning = (...tools: unknown[]) => ({
  type: "code_scanning",
  parameters: { code_scanning_tools: tools },
});

void test("CodeQL analysed and the `main` ruleset already scans with another tool: CodeQL joins that rule, not a second one", async () => {
  const main = { ...mainRuleset("checks") };
  main.rules = [...main.rules, scanning(SEMGREP)];
  const result = await protect({
    ...finishedWorld(),
    rulesets: [main, judgeRuleset()],
  });
  const [put] = result.writes;
  const codeQl = codeScanningRule().parameters?.code_scanning_tools as [];
  assert.deepEqual(JSON.parse(put?.input ?? "null"), {
    rules: [...mainRuleset("checks").rules, scanning(SEMGREP, ...codeQl)],
  });
});

// Planning reads the ruleset with no CodeQL in it; by the reread at the
// user's yes, someone has required CodeQL, more or less strictly than setup.
for (const [strength, alerts] of [
  ["stronger", "all"],
  ["weaker", "none"],
] as const) {
  for (const checksLanded of [false, true]) {
    const write = checksLanded ? "with the ready checks" : "alone";
    void test(`a ${strength} CodeQL entry added to the \`main\` ruleset after setup asked is kept as it is, written ${write}, beside the other tool and rules`, async () => {
      const codeQl = { tool: "CodeQL", alerts_threshold: alerts };
      const reread = [{ type: "deletion" }, scanning(codeQl, SEMGREP)];
      const world = {
        ...finishedWorld(),
        files: checksLanded
          ? finishedWorld().files
          : finishedWorld().files.filter(
              (file) => file === WORKFLOWS[0] || !WORKFLOWS.includes(file),
            ),
        rulesets: [mainRuleset("none"), judgeRuleset()],
      };
      const result = await protect(world, {
        onQuestion: (live) => {
          const main = live.rulesets.find((entry) => entry.id === MAIN_ID);
          if (main !== undefined) main.rules = reread;
        },
      });
      const put = result.writes.find((call) => call.args.includes("PUT"));
      const { rules } = JSON.parse(put?.input ?? "null") as {
        rules: { type: string }[];
      };
      const checks = (rule: { type: string }) =>
        rule.type === "required_status_checks";
      assert.deepEqual(
        rules.filter((rule) => !checks(rule)),
        reread,
        "the existing CodeQL entry was rewritten",
      );
      assert.equal(rules.some(checks), checksLanded);
    });
  }
}

void test("the combined existing-main question has one addition naming CodeQL and the ready checks", () => {
  const question = protectionQuestion({
    main: false,
    judge: false,
    requireCodeQl: true,
    checks: REQUIRED_CHECKS,
  });
  assert.equal(question.match(/add to the `main` ruleset:/g)?.length, 1);
  assert.match(
    question,
    /CodeQL's results required.*the "temple-bar gate" and "temple-bar pr-title" checks required from GitHub Actions, on branches up to date with `main`/,
  );
});

void test("adding a language is its own part of the question", () => {
  assert.equal(
    protectionQuestion({
      main: false,
      judge: false,
      codeQl: { kind: "add", languages: ["actions"], scan: BOTH },
      requireCodeQl: false,
    }),
    "On GitHub now, have CodeQL also scan actions?",
  );
});

void test("the world's files: setup's pull request merged means all three workflows are on the branch", () => {
  assert.ok(
    WORKFLOWS.every((file) => afterSetupMergeWorld().files.includes(file)),
  );
});
