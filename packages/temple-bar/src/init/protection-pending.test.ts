// The verdict's finished and pending rows, through the stateful fake: the
// only states setup ends 0 in are finished, the judge workflow not on the
// default branch yet, and CodeQL not having analysed yet. Each test
// asserts the row's exact item and the writes.

import assert from "node:assert/strict";
import test from "node:test";

import { JUDGE_WORKFLOW_PATH } from "../judge/workflow.ts";
import { finishedLine } from "./protection-verdict.ts";
import { RERUN_INIT } from "./requirements.ts";
import {
  afterSetupMergeWorld,
  afterTsMergeWorld,
  analysis,
  finishedWorld,
  JUDGE_ID,
  MAIN_ID,
  newOrgRepoWorld,
  protect,
  run,
  RUN_URL,
  TS_ALIASES,
  writeTargets,
} from "./testing/github-world-presets.ts";
import {
  ok,
  type GithubWorld,
  type WorldCall,
} from "./testing/github-world.ts";

const NOTHING_TO_SCAN =
  "CodeQL has nothing to scan on the default branch yet (no workflows, " +
  "TypeScript or JavaScript), so setup left it alone. Once setup's pull " +
  "request has merged, run `pnpm exec temple-bar init` again to set the " +
  "languages it scans.";

const P1_ALL =
  `The judge workflow (${JUDGE_WORKFLOW_PATH}) isn't on the default branch ` +
  'yet, so the judge\'s check, the "temple-bar gate" check and the ' +
  '"temple-bar pr-title" check aren\'t required yet: requiring a check ' +
  "that never runs would block every pull request. Merge setup's pull " +
  `request, then run ${RERUN_INIT} again.`;

void test("F0: a finished world reads finished, asks nothing and writes nothing", async () => {
  const result = await protect(finishedWorld());
  assert.deepEqual(result.outcome.verdict, {
    kind: "finished",
    languages: ["actions", "javascript-typescript"],
  });
  assert.equal(
    finishedLine(["actions", "javascript-typescript"]),
    "GitHub protection is finished: the rules GitHub enforces on the " +
      "default branch pass the gate's checks, and CodeQL has analysed it " +
      "for actions and javascript-typescript.",
  );
  assert.deepEqual(result.questions, []);
  assert.deepEqual(writeTargets(result), []);
});

void test("F0 (a): the rule enforced and CodeQL configured, but no analysis, isn't finished (phase P's finding)", async () => {
  const world = { ...finishedWorld(), analyses: [], runs: [] };
  const result = await protect(world);
  assert.equal(result.outcome.verdict.kind, "unfinished");
});

void test("F0 (b): a ruleset POST GitHub accepted but didn't apply is never finished", async () => {
  const world = { ...finishedWorld(), rulesets: [] };
  const result = await protect(world, {
    override: (call) => (call.method === "POST" ? ok({ id: 1 }) : undefined),
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.ok(writeTargets(result).includes("POST repos/acme/widgets/rulesets"));
});

void test("F0 (b): CodeQL turned off while the question was open is never finished", async () => {
  const world = {
    ...finishedWorld(),
    squash: { title: "COMMIT_OR_PR_TITLE", message: "COMMIT_MESSAGES" },
  };
  const result = await protect(world, {
    onQuestion: (live) => {
      live.defaultSetup = { state: "not-configured", languages: [] };
    },
  });
  assert.deepEqual(result.outcome.verdict, {
    kind: "unfinished",
    items: ["CodeQL code scanning is off."],
  });
});

void test("F0: a list holding only a language's alternative names covers it, so nothing is missing", async () => {
  const world = {
    ...finishedWorld(),
    defaultSetup: {
      state: "configured",
      languages: ["actions", "javascript", "typescript"],
    },
  };
  const result = await protect(world);
  assert.deepEqual(result.outcome.verdict, {
    kind: "finished",
    languages: ["actions", "javascript-typescript"],
  });
  assert.deepEqual(result.questions, [], "nothing offered");
  assert.deepEqual(writeTargets(result), []);
});

/** Runs `change` on the world just before the read numbered `nth` of a
 * path ending `end`: with no question asked, the second read of any path is
 * the verification read. */
function before(
  nth: number,
  end: string,
  change: (world: GithubWorld) => void,
) {
  let reads = 0;
  return (call: WorldCall, world: GithubWorld) => {
    if (call.method === "GET" && call.path.endsWith(end)) {
      reads += 1;
      if (reads === nth) change(world);
    }
    return undefined;
  };
}

void test("F0 (b): finished when planned, but CodeQL turned off before the verification read, is never finished", async () => {
  const result = await protect(finishedWorld(), {
    override: before(2, "/code-scanning/default-setup", (world) => {
      world.defaultSetup = { state: "not-configured", languages: [] };
    }),
  });
  assert.deepEqual(result.questions, []);
  assert.deepEqual(result.outcome.verdict, {
    kind: "unfinished",
    items: ["CodeQL code scanning is off."],
  });
});

void test("F0 (b): finished when planned, but the judge's bypass list emptied before the verification read, is never finished", async () => {
  const result = await protect(finishedWorld(), {
    override: before(2, `/rulesets/${String(JUDGE_ID)}`, (world) => {
      const judge = world.rulesets.find((entry) => entry.id === JUDGE_ID);
      if (judge !== undefined) judge.bypass_actors = [];
    }),
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
});

void test("P1 and P1b: a new organisation repository gets the `main` ruleset and squash defaults, CodeQL left alone, and ends pending", async () => {
  const result = await protect(newOrgRepoWorld());
  assert.deepEqual(result.outcome.verdict, {
    kind: "pending",
    items: [P1_ALL, NOTHING_TO_SCAN],
  });
  assert.deepEqual(writeTargets(result), [
    "POST repos/acme/widgets/rulesets",
    "PATCH repos/acme/widgets",
  ]);
  assert.ok(
    !writeTargets(result).some((target) => target.includes("default-setup")),
    "no PATCH with no languages",
  );
});

void test("P1: a gate check already required isn't listed as waiting", async () => {
  const world = afterTsMergeWorld();
  world.orgRules = [
    {
      type: "required_status_checks",
      parameters: {
        strict_required_status_checks_policy: true,
        required_status_checks: [
          { context: "temple-bar gate", integration_id: 15368 },
        ],
      },
    },
  ];
  const result = await protect(world);
  assert.deepEqual(result.outcome.verdict, {
    kind: "pending",
    items: [
      `The judge workflow (${JUDGE_WORKFLOW_PATH}) isn't on the default ` +
        'branch yet, so the judge\'s check and the "temple-bar pr-title" ' +
        "check aren't required yet: requiring a check that never runs would " +
        "block every pull request. Merge setup's pull request, then run " +
        `${RERUN_INIT} again.`,
    ],
  });
});

void test("P2a: setup turns CodeQL on for the branch's languages, and the reply's run makes it pending", async () => {
  const world = {
    ...afterSetupMergeWorld(),
    defaultSetup: { state: "not-configured", languages: [] },
    analyses: [],
    runs: [],
    codeQlWorkflowId: undefined,
    patchRunId: 77,
    rulesets: [],
  };
  const result = await protect(world);
  const verdict = result.outcome.verdict;
  assert.equal(verdict.kind, "pending");
  assert.deepEqual("items" in verdict ? verdict.items : [], [
    "CodeQL hasn't analysed the default branch yet: setup has just turned " +
      "it on for actions and javascript-typescript. Once that analysis has " +
      "finished (the CodeQL run in the repository's Actions tab), run " +
      `${RERUN_INIT} again.`,
  ]);
  const patch = result.writes.find((call) =>
    String(call.args[3]).endsWith("/code-scanning/default-setup"),
  );
  assert.deepEqual(JSON.parse(patch?.input ?? "null"), {
    state: "configured",
    languages: ["actions", "javascript-typescript"],
  });
});

const ACTIONS_ADDED =
  "CodeQL hasn't analysed the default branch yet: setup has just added " +
  "actions to the languages it scans. Once that analysis has finished " +
  "(the CodeQL run in the repository's Actions tab), run " +
  `${RERUN_INIT} again.`;

function sentLanguages(result: Awaited<ReturnType<typeof protect>>) {
  const patch = result.writes.find((call) =>
    String(call.args[3]).endsWith("/code-scanning/default-setup"),
  );
  return JSON.parse(patch?.input ?? "null") as unknown;
}

// The live trial's step 8: after a TypeScript pull request merged, GitHub
// set default setup's languages itself to its three names for one
// extractor, and its PATCH refuses two of them with a 422, as the fake
// world does.
void test("P2a: `actions` added beside GitHub's own aliases, sent under the one name GitHub accepts", async () => {
  const world = {
    ...afterSetupMergeWorld(),
    rulesets: [],
    analyses: [analysis("javascript-typescript")],
  };
  assert.deepEqual(world.defaultSetup.languages, TS_ALIASES);
  const result = await protect(world, { approved: true });
  assert.deepEqual(result.outcome.verdict, {
    kind: "pending",
    items: [ACTIONS_ADDED],
  });
  assert.deepEqual(sentLanguages(result), {
    state: "configured",
    languages: ["javascript-typescript", "actions"],
  });
  assert.equal(result.world.rulesets.length, 2, "both rulesets created");
});

void test("P2a: every language GitHub lists under alternative names is sent once, under its standard name, and analysed under any of them", async () => {
  const world = {
    ...afterSetupMergeWorld(),
    rulesets: [],
    defaultSetup: {
      state: "configured",
      languages: ["java", "java-kotlin", "kotlin", "cpp", ...TS_ALIASES],
    },
    analyses: [
      analysis("java"),
      analysis("cpp"),
      analysis("javascript-typescript"),
    ],
  };
  const result = await protect(world, { approved: true });
  assert.deepEqual(result.outcome.verdict, {
    kind: "pending",
    items: [ACTIONS_ADDED],
  });
  assert.deepEqual(sentLanguages(result), {
    state: "configured",
    languages: ["java-kotlin", "c-cpp", "javascript-typescript", "actions"],
  });
});

void test("P2b: a covered language with no analysis and a run under way is pending, naming the run", async () => {
  const world = {
    ...finishedWorld(),
    analyses: [analysis("javascript-typescript")],
    runs: [run(1), run(2, "in_progress", null, "2026-11-21T09:00:00Z")],
  };
  const result = await protect(world);
  assert.deepEqual(result.outcome.verdict, {
    kind: "pending",
    items: [
      "CodeQL hasn't analysed the default branch for actions yet, and its " +
        `run is under way: ${RUN_URL}2. Once it has finished, run ` +
        `${RERUN_INIT} again.`,
    ],
  });
  assert.deepEqual(writeTargets(result), []);
});

void test("P2c: a language not covered while a run is under way: no PATCH, pending", async () => {
  const world = {
    ...afterSetupMergeWorld(),
    rulesets: [],
    runs: [run(1), run(2, "queued", null, "2026-11-21T09:00:00Z")],
  };
  const result = await protect(world);
  assert.ok(
    !writeTargets(result).some((target) => target.includes("default-setup")),
    "no PATCH while a run is under way",
  );
  const verdict = result.outcome.verdict;
  assert.equal(verdict.kind, "pending");
  assert.deepEqual("items" in verdict ? verdict.items : [], [
    `CodeQL doesn't scan actions yet, but a CodeQL run is under way ` +
      `(${RUN_URL}2) and GitHub may be setting its languages itself, so ` +
      `setup left them alone. Once the run has finished, run ${RERUN_INIT} ` +
      "again: it offers to add any that are still missing.",
  ]);
});

void test("two exit-0 states at once stay pending, with both items", async () => {
  const world = {
    ...afterTsMergeWorld(),
    analyses: [],
    runs: [run(2, "in_progress", null, "2026-11-21T09:00:00Z")],
  };
  const result = await protect(world);
  assert.deepEqual(result.outcome.verdict, {
    kind: "pending",
    items: [
      P1_ALL,
      "CodeQL hasn't analysed the default branch for javascript-typescript " +
        `yet, and its run is under way: ${RUN_URL}2. Once it has finished, ` +
        `run ${RERUN_INIT} again.`,
    ],
  });
  assert.equal(result.world.rulesets[0]?.id, MAIN_ID);
});
