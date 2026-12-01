// The verdict's read failures (N1, N2), the judge ruleset's bypass list
// (N10, N10q, N20) and several problems at once (N18), through the stateful
// fake. A read that fails or answers in an unknown shape is never empty.

import assert from "node:assert/strict";
import test from "node:test";

import { rulesetBody } from "./github-ruleset.ts";
import { couldntRead } from "./protection-items.ts";
import { REQUIRED_CHECKS, requiredChecksRule } from "./required-checks.ts";
import { RERUN_INIT } from "./requirements.ts";
import {
  finishedWorld,
  JUDGE_ID,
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
import type { GhResult } from "../seams/gh.ts";

type Result = Awaited<ReturnType<typeof protect>>;

function items(result: Result): readonly string[] {
  const verdict = result.outcome.verdict;
  return verdict.kind === "finished" ? [] : verdict.items;
}

const SERVER = "gh: Server Error (HTTP 500)";

/** Each read new with this verdict: what it is called, its path's end,
 * and a reply in a shape setup doesn't know with the reason it gives. */
const READS: readonly (readonly [
  string,
  (call: WorldCall) => boolean,
  GhResult,
  string,
])[] = [
  [
    "the default branch's tip",
    (c) => c.path.includes("/git/ref/heads/"),
    ok({}),
    "unexpected reply from repos/acme/widgets/git/ref/heads/main",
  ],
  [
    "the default branch's files",
    (c) => c.path.includes("/git/trees/"),
    ok({ tree: 1 }),
    "unexpected reply from repos/acme/widgets/git/trees/5e7a9d0?recursive=1",
  ],
  [
    "the repository's languages",
    (c) => c.path.endsWith("/languages"),
    ok([]),
    "unexpected reply from repos/acme/widgets/languages",
  ],
  [
    "CodeQL's runs",
    (c) => c.path.endsWith("/actions/workflows"),
    ok({}),
    "unexpected reply from repos/acme/widgets/actions/workflows?per_page=100",
  ],
  [
    "the rules on the default branch",
    (c) => c.path.includes("/rules/branches/"),
    ok({}),
    "unexpected reply from repos/acme/widgets/rules/branches/main?per_page=100",
  ],
  [
    "the judge's ruleset",
    (c) => c.path.endsWith(`/rulesets/${String(JUDGE_ID)}`),
    ok(null),
    "unexpected reply from repos/acme/widgets/rulesets/7",
  ],
  [
    "setup's `main` ruleset",
    (c) => c.path.endsWith(`/rulesets/${String(MAIN_ID)}`),
    ok({}),
    "unexpected reply from repos/acme/widgets/rulesets/42",
  ],
];

for (const [what, matches, malformed, reason] of READS) {
  for (const [kind, reply, why] of [
    ["N1: refused", failure(SERVER), SERVER],
    ["N2: in an unknown shape", malformed, reason],
  ] as const) {
    void test(`${kind}, ${what} is never taken as empty, and setup ends non-zero naming it`, async () => {
      const result = await protect(finishedWorld(), {
        override: (call) =>
          call.method === "GET" && matches(call) ? reply : undefined,
      });
      assert.equal(result.outcome.verdict.kind, "unfinished");
      assert.ok(
        items(result).includes(couldntRead(what, why)),
        items(result).join("\n---\n"),
      );
      assert.deepEqual(writeTargets(result), []);
    });
  }
}

/** Finished, with the judge's ruleset letting `actors` past it. */
function bypass(actors: unknown[] | undefined, admin = true): GithubWorld {
  return {
    ...finishedWorld(),
    admin,
    rulesets: [
      mainRuleset("all"),
      { ...judgeRuleset(), bypass_actors: actors },
    ],
  };
}

const ADMIN = {
  actor_id: 5,
  actor_type: "RepositoryRole",
  bypass_mode: "pull_request",
};

const differs = (actual: string) =>
  `The judge's ruleset, "main: the judge", lets ${actual} merge past it, but ` +
  "setup made it let only the repository admin role past, through pull " +
  "requests only. Setup puts that back only when a repository admin says " +
  "yes to it at a terminal. To fix it by hand: on GitHub, under Settings > " +
  'Rules > Rulesets, edit "main: the judge" so that its bypass list holds ' +
  'only the Repository admin role, set to "For pull requests only".';

for (const [what, actors, actual] of [
  ["emptied by a transfer", [], "nobody"],
  [
    "the admin role, always",
    [{ ...ADMIN, bypass_mode: "always" }],
    "RepositoryRole 5 (always)",
  ],
  [
    "an extra actor",
    [ADMIN, { actor_id: 3, actor_type: "Team", bypass_mode: "pull_request" }],
    "RepositoryRole 5 (pull_request), Team 3 (pull_request)",
  ],
] as const) {
  void test(`N10: a bypass list ${what} ends non-zero, and a "no" changes nothing`, async () => {
    const result = await protect(bypass([...actors]));
    assert.deepEqual(items(result), [differs(actual)]);
    assert.deepEqual(writeTargets(result), []);
  });
}

void test("N10q: the question names the repository and the actor; a yes puts back the list alone, and setup finishes", async () => {
  const result = await protect(bypass([]), { putBack: "yes" });
  assert.deepEqual(result.questions, [
    "The judge's ruleset on acme/widgets lets nobody merge past it. Put back " +
      "setup's list, so that only the repository admin role can, through " +
      "pull requests only?",
  ]);
  assert.deepEqual(writeTargets(result), [
    `PUT repos/acme/widgets/rulesets/${String(JUDGE_ID)}`,
  ]);
  assert.deepEqual(JSON.parse(result.writes[0]?.input ?? "null"), {
    bypass_actors: [ADMIN],
  });
  const judge = result.world.rulesets.find((r) => r.id === JUDGE_ID);
  assert.deepEqual(
    judge?.rules,
    judgeRuleset().rules,
    "its rules are unchanged",
  );
  assert.equal(
    result.outcome.said,
    "The rulesets for the default branch already exist; left them alone.\n" +
      "Put back the bypass list of acme/widgets's judge ruleset: the " +
      "repository admin role, through pull requests only.",
  );
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("N10q: a PUT accepted but not applied reads back as still differing", async () => {
  const result = await protect(bypass([]), {
    putBack: "yes",
    override: (call) => (call.method === "PUT" ? ok({}) : undefined),
  });
  assert.deepEqual(items(result), [
    differs("nobody"),
    "GitHub accepted the judge ruleset's bypass list, but reading it back shows nobody.",
  ]);
});

void test("N10q: a PUT that fails says so with GitHub's text", async () => {
  const result = await protect(bypass([]), {
    putBack: "yes",
    override: (call) =>
      call.method === "PUT" ? failure("gh: Forbidden (HTTP 403)") : undefined,
  });
  assert.deepEqual(items(result), [
    differs("nobody"),
    "Putting back the judge ruleset's bypass list failed:\ngh: Forbidden (HTTP 403)",
  ]);
});

for (const [what, world, options] of [
  ["without admin permission", bypass([], false), {}],
  ["on --create-ruleset", bypass([]), { approved: true }],
  ["with no terminal", bypass([]), { answer: "no-terminal" as const }],
] as const) {
  void test(`N10q: ${what}, nothing is asked and nothing is put back`, async () => {
    const result = await protect(world, { putBack: "yes", ...options });
    assert.deepEqual(result.questions, []);
    assert.deepEqual(writeTargets(result), []);
    assert.deepEqual(items(result), [differs("nobody")]);
  });
}

void test("N20: a bypass list GitHub hides is never taken as setup's", async () => {
  const result = await protect(bypass(undefined));
  assert.deepEqual(items(result), [
    "Couldn't read the bypass list of the judge's ruleset: GitHub shows it " +
      "only to repository admins, so setup can't tell whether protection is " +
      `finished. A repository admin: run ${RERUN_INIT} again.`,
  ]);
});

void test("N18: a weak CodeQL entry and a changed bypass list are both listed, in row order", async () => {
  const weak = {
    type: "code_scanning",
    parameters: {
      code_scanning_tools: [
        {
          tool: "CodeQL",
          alerts_threshold: "none",
          security_alerts_threshold: "high_or_higher",
        },
      ],
    },
  };
  const world = bypass([]);
  world.rulesets = [
    {
      ...mainRuleset("none"),
      rules: [
        ...rulesetBody().rules,
        requiredChecksRule(REQUIRED_CHECKS),
        weak,
      ],
    },
    { ...judgeRuleset(), bypass_actors: [] },
  ];
  const result = await protect(world);
  assert.deepEqual(items(result), [
    "The default branch requires CodeQL's results more loosely than setup " +
      'does: CodeQL\'s results must block a merge on alerts_threshold "errors" ' +
      'or stricter and security_alerts_threshold "high_or_higher" or stricter. ' +
      "Setup never changes an existing CodeQL entry. To fix it by hand:\nOn " +
      "GitHub, under Settings > Rules > Rulesets, edit the `main` ruleset so " +
      "that it:\n  - requires code scanning results from CodeQL, blocking a " +
      'merge on\n    alerts at "Errors" and security alerts at "High or higher"',
    differs("nobody"),
  ]);
});

void test("setup's ruleset read without its enforcement is an unknown shape, never an inactive ruleset", async () => {
  const result = await protect(finishedWorld(), {
    override: (call, world) => {
      if (
        call.method !== "GET" ||
        !call.path.endsWith(`/rulesets/${String(MAIN_ID)}`)
      ) {
        return undefined;
      }
      const main = world.rulesets.find((r) => r.id === MAIN_ID);
      return ok({ id: MAIN_ID, rules: main?.rules ?? [] });
    },
  });
  assert.deepEqual(items(result), [
    couldntRead(
      "setup's `main` ruleset",
      `unexpected reply from repos/acme/widgets/rulesets/${String(MAIN_ID)}`,
    ),
  ]);
});
