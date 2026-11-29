// The verdict's CodeQL rows that end setup non-zero (N4 to N7, N21), and
// the CodeQL step's own guards: no PATCH when GitHub finished its own setup
// or started a run while the question was open, and evidence before an
// accepted PATCH reads as pending. Each test asserts the row's exact item.

import assert from "node:assert/strict";
import test from "node:test";

import { RERUN_INIT } from "./requirements.ts";
import {
  afterSetupMergeWorld,
  analysis,
  finishedWorld,
  judgeRuleset,
  mainRuleset,
  protect,
  run,
  RUN_URL,
  TS_ALIASES,
  writeTargets,
} from "./testing/github-world-presets.ts";
import { failure, ok, type GithubWorld } from "./testing/github-world.ts";

type Result = Awaited<ReturnType<typeof protect>>;

function items(result: Result): readonly string[] {
  const verdict = result.outcome.verdict;
  return verdict.kind === "finished" ? [] : verdict.items;
}

function unfinished(result: Result, expected: readonly string[]): void {
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.deepEqual(items(result), expected);
}

const patches = (result: Result) =>
  writeTargets(result).filter((target) => target.endsWith("/default-setup"));

void test("N4: a language whose newest analysis failed ends non-zero with GitHub's error", async () => {
  const world = {
    ...finishedWorld(),
    analyses: [
      analysis("actions"),
      analysis(
        "javascript-typescript",
        "2026-11-21T10:00:00Z",
        "extraction failed",
      ),
    ],
  };
  unfinished(await protect(world), [
    "CodeQL's latest analysis of the default branch for javascript-typescript " +
      "failed: extraction failed. Fix what it reports (the CodeQL run in the " +
      `repository's Actions tab), then run ${RERUN_INIT} again.`,
  ]);
});

const FAILED_RUN =
  `CodeQL's latest run on the default branch ended "failure", after its ` +
  `last good analysis for actions and javascript-typescript: ${RUN_URL}2. ` +
  `Fix what it reports, then run ${RERUN_INIT} again.`;

void test("N4: an older success never hides a newer failed run", async () => {
  const world = {
    ...finishedWorld(),
    runs: [run(1), run(2, "completed", "failure", "2026-11-21T09:00:00Z")],
  };
  unfinished(await protect(world), [FAILED_RUN]);
});

void test("N4: a run that succeeded, then failed on a rerun, counts from the rerun's start", async () => {
  const rerun = {
    ...run(2, "completed", "failure", "2026-11-19T09:00:00Z"),
    run_started_at: "2026-11-21T09:00:00Z",
  };
  unfinished(await protect({ ...finishedWorld(), runs: [rerun] }), [
    FAILED_RUN,
  ]);
});

void test("N5: CodeQL scanning, never analysed, and no run going ends non-zero", async () => {
  const world = {
    ...finishedWorld(),
    analyses: [analysis("actions")],
    runs: [],
  };
  unfinished(await protect(world), [
    "CodeQL scans javascript-typescript but hasn't analysed the default " +
      "branch for it, and no CodeQL run is under way. Check CodeQL's runs " +
      "in the repository's Actions tab and its setup under Settings > " +
      `Advanced Security, then run ${RERUN_INIT} again.`,
  ]);
});

void test("N6 (#292): configured with no languages, workflows on main, and a no: the missing languages are named", async () => {
  const world: GithubWorld = {
    ...afterSetupMergeWorld(),
    languages: {},
    files: afterSetupMergeWorld().files.filter((file) => !file.endsWith(".ts")),
    defaultSetup: { state: "configured", languages: [] },
    analyses: [],
    runs: [],
    rulesets: [mainRuleset("checks"), judgeRuleset()],
  };
  const result = await protect(world, { answer: "no" });
  assert.deepEqual(patches(result), []);
  assert.equal(
    items(result)[0],
    "CodeQL scans no language, though the default branch has actions.",
  );
});

void test("N6: one language scanned, another the branch has not, and no run going", async () => {
  const world = {
    ...finishedWorld(),
    defaultSetup: { state: "configured", languages: [...TS_ALIASES] },
  };
  const result = await protect(world, { answer: "no" });
  assert.equal(
    items(result)[0],
    "CodeQL doesn't scan actions, which the default branch has.",
  );
});

void test("N6: `actions` added, while TypeScript arrived during the question: TypeScript isn't excused by the PATCH", async () => {
  const world: GithubWorld = {
    ...afterSetupMergeWorld(),
    files: afterSetupMergeWorld().files.filter((file) => !file.endsWith(".ts")),
    languages: {},
    defaultSetup: { state: "configured", languages: [] },
    analyses: [],
    runs: [],
    patchRunId: 77,
    rulesets: [mainRuleset("checks"), judgeRuleset()],
  };
  const result = await protect(world, {
    onQuestion: (live) => {
      live.files.push("src/index.ts");
      live.languages = { TypeScript: 10 };
    },
  });
  assert.deepEqual(result.world.defaultSetup.languages, ["actions"]);
  unfinished(result, [
    "CodeQL doesn't scan javascript-typescript, which the default branch has.",
    "CodeQL hasn't analysed the default branch yet: setup has just added " +
      "actions to the languages it scans. Once that analysis has finished " +
      "(the CodeQL run in the repository's Actions tab), run " +
      `${RERUN_INIT} again.`,
  ]);
});

void test("N6b: a PATCH GitHub accepted but didn't apply, with no run and no run id, isn't pending", async () => {
  const world = {
    ...afterSetupMergeWorld(),
    rulesets: [mainRuleset("checks"), judgeRuleset()],
  };
  const result = await protect(world, {
    override: (call) =>
      call.method === "PATCH" && call.path.endsWith("/default-setup")
        ? ok({ run_id: 0 })
        : undefined,
  });
  unfinished(result, [
    "GitHub accepted setup's change to CodeQL, but it still doesn't scan " +
      "actions and no CodeQL run is under way. Check its setup under " +
      `Settings > Advanced Security, then run ${RERUN_INIT} again.`,
  ]);
});

void test("N7: a no while CodeQL is off ends non-zero saying it is off", async () => {
  const world = {
    ...finishedWorld(),
    defaultSetup: { state: "not-configured", languages: [] },
  };
  const result = await protect(world, { answer: "no" });
  assert.equal(items(result)[0], "CodeQL code scanning is off.");
  assert.match(items(result)[1] ?? "", /^OK, nothing was changed on GitHub/);
});

void test("N21: a truncated tree with no TypeScript seen can't tell, and ends non-zero", async () => {
  const world = {
    ...finishedWorld(),
    files: finishedWorld().files.filter((file) => !file.endsWith(".ts")),
    languages: {},
    truncated: true,
  };
  unfinished(await protect(world), [
    "The default branch has more files than GitHub returns in one read, so " +
      "setup can't tell whether it holds TypeScript or JavaScript for CodeQL " +
      'to scan. If it does, add "JavaScript/TypeScript" under Settings > ' +
      `Advanced Security > CodeQL analysis, then run ${RERUN_INIT} again.`,
  ]);
});

void test("the CodeQL step sends nothing when GitHub added the languages itself while the question was open", async () => {
  const world = {
    ...afterSetupMergeWorld(),
    rulesets: [mainRuleset("checks"), judgeRuleset()],
  };
  const result = await protect(world, {
    onQuestion: (live) => {
      live.defaultSetup.languages.push("actions");
    },
  });
  assert.deepEqual(patches(result), []);
  assert.match(
    items(result)[0] ?? "",
    /^CodeQL scans actions but hasn't analysed/,
  );
});

void test("the CodeQL step sends nothing when a CodeQL run started while the question was open", async () => {
  const world = {
    ...afterSetupMergeWorld(),
    rulesets: [mainRuleset("checks"), judgeRuleset()],
  };
  const result = await protect(world, {
    onQuestion: (live) => {
      live.runs.push(run(9, "queued", null, "2026-11-22T09:00:00Z"));
    },
  });
  assert.deepEqual(patches(result), []);
  assert.deepEqual(result.outcome.verdict, {
    kind: "pending",
    items: [
      `CodeQL doesn't scan actions yet, but a CodeQL run is under way ` +
        `(${RUN_URL}9) and GitHub may be setting its languages itself, so ` +
        `setup left them alone. Once the run has finished, run ${RERUN_INIT} ` +
        "again: it offers to add any that are still missing.",
    ],
  });
});

void test("a 409 from GitHub's own setup run racing the PATCH is a failed step with its text", async () => {
  const world = {
    ...afterSetupMergeWorld(),
    rulesets: [mainRuleset("all"), judgeRuleset()],
  };
  const result = await protect(world, {
    override: (call) =>
      call.method === "PATCH" && call.path.endsWith("/default-setup")
        ? {
            code: 1,
            stdout: "",
            stderr: "gh: Conflict (HTTP 409)",
            notFound: false,
          }
        : undefined,
  });
  assert.equal(
    items(result)[0],
    "GitHub refused to add actions to the languages CodeQL scans:\n" +
      "gh: Conflict (HTTP 409)\nTo do the rest yourself:\nOn GitHub, under " +
      "Settings > Advanced Security, set up CodeQL analysis with the " +
      '"Default" setup, scanning javascript-typescript and actions.',
  );
});

void test("the CodeQL step's own read failing says just that, never that setup didn't require CodeQL", async () => {
  let reads = 0;
  const result = await protect(
    {
      ...afterSetupMergeWorld(),
      rulesets: [mainRuleset("all"), judgeRuleset()],
    },
    {
      override: (call) => {
        if (call.method !== "GET" || !call.path.endsWith("/default-setup")) {
          return undefined;
        }
        reads += 1;
        return reads === 2 ? failure("gh: Server Error (HTTP 500)") : undefined;
      },
    },
  );
  assert.equal(
    items(result)[0],
    "Reading CodeQL's setup again before changing it failed:\n" +
      "gh: Server Error (HTTP 500)\nTo do the rest yourself:\nOn GitHub, " +
      "under Settings > Advanced Security, set up CodeQL analysis with the " +
      '"Default" setup, scanning javascript-typescript and actions.',
  );
});
