// Guards found in the second review, through the stateful fake: CodeQL off
// after a change that only added a language, a judge's ruleset that
// enforces nothing, a folder at a workflow's path, the CodeQL step keeping
// to its yes and to GitHub's latest list, a repository renamed under its
// origin, setup's ruleset listed without an id, a failed verification
// listing, and a run id as evidence on its own.

import assert from "node:assert/strict";
import test from "node:test";

import { JUDGE_WORKFLOW_PATH } from "../judge/workflow.ts";
import { judgeRulesetBody } from "./judge-ruleset.ts";
import { couldntRead } from "./protection-items.ts";
import { RERUN_INIT } from "./requirements.ts";
import {
  afterSetupMergeWorld,
  analysis,
  finishedWorld,
  JUDGE_ID,
  judgeRuleset,
  mainRuleset,
  MAIN_ID,
  protect,
  run,
  RUN_URL,
  writeTargets,
} from "./testing/github-world-presets.ts";
import {
  failure,
  ok,
  type GithubWorld,
  type WorldCall,
} from "./testing/github-world.ts";

type Result = Awaited<ReturnType<typeof protect>>;

function items(result: Result): readonly string[] {
  const verdict = result.outcome.verdict;
  return verdict.kind === "finished" ? [] : verdict.items;
}

const patchOf = (result: Result) =>
  result.writes.find((call) =>
    String(call.args[3]).endsWith("/code-scanning/default-setup"),
  );

/** `actions` missing beside GitHub's own aliases, everything else set. */
function actionsMissing(): GithubWorld {
  return {
    ...afterSetupMergeWorld(),
    rulesets: [mainRuleset("all"), judgeRuleset()],
  };
}

/** Counts reads of paths ending `end`; on read `nth`, runs `change`. */
function onRead(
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

void test("CodeQL off after a change that only added a language is never pending", async () => {
  const result = await protect(
    { ...actionsMissing(), patchRunId: 77 },
    {
      override: (call, world) => {
        if (call.method === "PATCH" && call.path.endsWith("/default-setup")) {
          world.defaultSetup = { state: "not-configured", languages: [] };
          return ok({ run_id: 77 });
        }
        return undefined;
      },
    },
  );
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.equal(items(result)[0], "CodeQL code scanning is off.");
});

void test("a judge's ruleset that enforces nothing is never finished, even with another ruleset carrying the check", async () => {
  const world = {
    ...finishedWorld(),
    rulesets: [
      mainRuleset("all"),
      { ...judgeRuleset(), enforcement: "disabled" },
    ],
    orgRules: judgeRulesetBody().rules,
  };
  const result = await protect(world);
  assert.deepEqual(items(result), [
    'The judge\'s ruleset, "main: the judge", has enforcement "disabled", ' +
      "so it enforces nothing and its bypass list says nothing about who can " +
      "merge past the judge. Set it to active under Settings > Rules > " +
      `Rulesets, then run ${RERUN_INIT} again.`,
  ]);
});

void test("a folder at the judge workflow's path is no workflow", async () => {
  const world = {
    ...finishedWorld(),
    files: [
      ...finishedWorld().files.filter((file) => file !== JUDGE_WORKFLOW_PATH),
      `${JUDGE_WORKFLOW_PATH}/inside.yml`,
    ],
  };
  const result = await protect(world);
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.match(
    items(result)[0] ?? "",
    /^The judge's check is required on the default branch, but/,
  );
});

void test("a yes to adding a language never turns CodeQL back on after someone turned it off", async () => {
  const result = await protect(actionsMissing(), {
    onQuestion: (world) => {
      world.defaultSetup = { state: "not-configured", languages: [] };
    },
  });
  assert.equal(patchOf(result), undefined);
  assert.equal(items(result)[0], "CodeQL code scanning is off.");
});

void test("the CodeQL step sends GitHub's list as read last, keeping a language GitHub added during the step", async () => {
  const result = await protect(actionsMissing(), {
    // The step reads the runs (the second read of the workflow list),
    // then default setup; GitHub adds Python in between.
    override: onRead(2, "/actions/workflows", (world) => {
      world.defaultSetup.languages.push("python");
    }),
  });
  const sent = JSON.parse(patchOf(result)?.input ?? "null") as {
    languages: string[];
  };
  assert.ok(sent.languages.includes("python"), JSON.stringify(sent));
  assert.ok(sent.languages.includes("actions"));
});

void test("a repository renamed under its origin still has its own CodeQL runs counted", async () => {
  const world = {
    ...finishedWorld(),
    fullName: "acme/gadgets",
    runs: [
      run(1, "completed", "success", "2026-11-20T09:55:00Z", "acme/gadgets"),
      run(2, "completed", "failure", "2026-11-21T09:00:00Z", "acme/gadgets"),
    ],
  };
  const result = await protect(world);
  assert.match(
    items(result)[0] ?? "",
    new RegExp(`ended "failure".*${RegExp.escape(RUN_URL)}2`),
  );
});

void test("setup's own ruleset listed without an id is unreadable, so a weak entry in it can't hide", async () => {
  const result = await protect(finishedWorld(), {
    override: (call, world) =>
      call.method === "GET" && call.path.endsWith("/rulesets")
        ? ok(
            world.rulesets.map((r) =>
              r.id === MAIN_ID
                ? { name: r.name, target: r.target }
                : { id: r.id, name: r.name, target: r.target },
            ),
          )
        : undefined,
  });
  assert.ok(
    items(result).includes(
      couldntRead(
        "setup's `main` ruleset",
        "unexpected reply from repos/acme/widgets/rulesets",
      ),
    ),
    items(result).join("\n---\n"),
  );
});

void test("a verification listing that fails says it couldn't read, never that nothing was changed", async () => {
  const world = { ...finishedWorld(), rulesets: [judgeRuleset()] };
  let listings = 0;
  const result = await protect(world, {
    override: (call) => {
      if (call.method !== "GET" || !call.path.endsWith("/rulesets"))
        return undefined;
      listings += 1;
      return listings === 2
        ? failure("gh: Service Unavailable (HTTP 503)")
        : undefined;
    },
  });
  assert.deepEqual(writeTargets(result), ["POST repos/acme/widgets/rulesets"]);
  assert.deepEqual(items(result), [
    couldntRead("the rulesets", "gh: Service Unavailable (HTTP 503)"),
  ]);
});

void test("the judge's check carried by another ruleset, while the judge's ruleset targets something else, is never finished", async () => {
  const world = {
    ...finishedWorld(),
    rulesets: [mainRuleset("all"), { ...judgeRuleset(), target: "tag" }],
    orgRules: judgeRulesetBody().rules,
  };
  const result = await protect(world);
  assert.equal(items(result).length, 1);
  assert.match(
    items(result)[0] ?? "",
    /^The judge's check on the default branch doesn't come from the judge's ruleset/,
  );
});

void test("a yes to adding one language adds only that one, even if another went missing while the question was open", async () => {
  const result = await protect(actionsMissing(), {
    onQuestion: (world) => {
      world.defaultSetup.languages = [];
    },
  });
  const sent = JSON.parse(patchOf(result)?.input ?? "null") as {
    languages: string[];
  };
  assert.deepEqual(sent.languages, ["actions"]);
});

void test("CodeQL turned on for actions, then off, with TypeScript arriving meanwhile: TypeScript is still named", async () => {
  const world: GithubWorld = {
    ...actionsMissing(),
    files: actionsMissing().files.filter((file) => !file.endsWith(".ts")),
    languages: {},
    defaultSetup: { state: "not-configured", languages: [] },
  };
  const result = await protect(world, {
    onQuestion: (live) => {
      live.files.push("src/index.ts");
      live.languages = { TypeScript: 10 };
    },
    override: (call) =>
      call.method === "PATCH" && call.path.endsWith("/default-setup")
        ? ok({ run_id: 91 })
        : undefined,
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.ok(
    items(result).some((item) => item.includes("javascript-typescript")),
  );
});

void test("an entry at a workflow's path that is neither a file nor a folder is unreadable, never absent", async () => {
  const result = await protect(finishedWorld(), {
    override: (call) =>
      call.path.endsWith(JUDGE_WORKFLOW_PATH)
        ? { code: 0, stdout: "symlink\n", stderr: "", notFound: false }
        : undefined,
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.match(
    items(result)[0] ?? "",
    /^Couldn't read \.github\/workflows\/temple-bar-judge\.yml from GitHub.*\n.*unexpected entry type "symlink"/,
  );
});

void test("turning CodeQL on sends only the languages the yes named, never what an off default setup still lists", async () => {
  const world: GithubWorld = {
    ...actionsMissing(),
    defaultSetup: { state: "not-configured", languages: ["python"] },
    analyses: [],
    runs: [],
    codeQlWorkflowId: undefined,
    patchRunId: 5,
  };
  const result = await protect(world);
  assert.match(
    result.questions[0] ?? "",
    /turn on CodeQL code scanning for actions and javascript-typescript/,
  );
  assert.deepEqual(JSON.parse(patchOf(result)?.input ?? "null"), {
    state: "configured",
    languages: ["actions", "javascript-typescript"],
  });
});

const ELSEWHERE =
  "The judge's check on the default branch doesn't come from the judge's " +
  'ruleset, "main: the judge" (it targets another branch, or another ' +
  "ruleset carries the check), so its bypass list isn't the one GitHub " +
  'applies. Make "main: the judge" target the default branch under ' +
  `Settings > Rules > Rulesets, then run ${RERUN_INIT} again.`;

/** Finished, but for `actions` still being analysed, with the judge's
 * check also carried by an organisation ruleset. */
function analysingWithJudgeElsewhere(): GithubWorld {
  return {
    ...finishedWorld(),
    analyses: [analysis("javascript-typescript")],
    runs: [run(1), run(2, "in_progress", null, "2026-11-21T09:00:00Z")],
    orgRules: judgeRulesetBody().rules,
  };
}

void test("the judge's ruleset accepted but not made, its check carried elsewhere, never reads as pending", async () => {
  const world = {
    ...analysingWithJudgeElsewhere(),
    rulesets: [mainRuleset("all")],
  };
  const result = await protect(world, {
    override: (call) => (call.method === "POST" ? ok({ id: 1 }) : undefined),
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.equal(items(result)[0], ELSEWHERE);
});

void test("the judge's ruleset deleted while the question was open, its check carried elsewhere, never reads as pending", async () => {
  const world = {
    ...analysingWithJudgeElsewhere(),
    squash: { title: "COMMIT_OR_PR_TITLE", message: "COMMIT_MESSAGES" },
  };
  const result = await protect(world, {
    onQuestion: (live) => {
      live.rulesets = live.rulesets.filter((r) => r.id !== JUDGE_ID);
    },
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.equal(items(result)[0], ELSEWHERE);
});

void test("P2a: an accepted PATCH whose reply names a run is pending before GitHub shows the change", async () => {
  const result = await protect(actionsMissing(), {
    override: (call) =>
      call.method === "PATCH" && call.path.endsWith("/default-setup")
        ? ok({ run_id: 88 })
        : undefined,
  });
  assert.equal(result.world.defaultSetup.languages.includes("actions"), false);
  assert.deepEqual(result.outcome.verdict, {
    kind: "pending",
    items: [
      "CodeQL hasn't analysed the default branch yet: setup has just added " +
        "actions to the languages it scans. Once that analysis has finished " +
        "(the CodeQL run in the repository's Actions tab), run " +
        `${RERUN_INIT} again.`,
    ],
  });
});
