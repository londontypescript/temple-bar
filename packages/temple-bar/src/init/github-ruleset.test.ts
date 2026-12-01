import assert from "node:assert/strict";
import test from "node:test";

import { rulesetBody } from "./github-ruleset.ts";
import {
  mainRuleset,
  newOrgRepoWorld,
  protect,
  writeTargets,
} from "./testing/github-world-presets.ts";
import { failure, ok, type GithubWorld } from "./testing/github-world.ts";
import type { GhResult } from "../seams/gh.ts";

/** No rulesets yet, nothing for the gate, title or judge checks to wait
 * for, no CodeQL analysis, squash defaults already set: a yes creates the
 * bare `main` ruleset. */
function noRulesets(): GithubWorld {
  return {
    ...newOrgRepoWorld(),
    squash: { title: "PR_TITLE", message: "PR_BODY" },
  };
}

type Result = Awaited<ReturnType<typeof protect>>;

function items(result: Result): readonly string[] {
  const verdict = result.outcome.verdict;
  return verdict.kind === "finished" ? [] : verdict.items;
}

void test("rulesetBody: the pull_request rule itself requires 0 approvals, and force-push and deletion are blocked on the default branch with no bypass", () => {
  const body = rulesetBody() as {
    bypass_actors: unknown[];
    conditions: { ref_name: { include: string[]; exclude: string[] } };
    rules: { type: string; parameters?: Record<string, unknown> }[];
  };

  assert.deepEqual(body.bypass_actors, []);
  assert.deepEqual(body.conditions.ref_name, {
    include: ["~DEFAULT_BRANCH"],
    exclude: [],
  });
  assert.deepEqual(body.rules.map((rule) => rule.type).sort(), [
    "deletion",
    "non_fast_forward",
    "pull_request",
    "required_linear_history",
    "required_signatures",
  ]);
  const pullRequest = body.rules.find((rule) => rule.type === "pull_request");
  assert.equal(pullRequest?.parameters?.required_approving_review_count, 0);
});

void test("rulesetBody: squash is the only merge method", () => {
  const body = rulesetBody() as {
    rules: { type: string; parameters?: Record<string, unknown> }[];
  };
  const pullRequest = body.rules.find((rule) => rule.type === "pull_request");
  assert.deepEqual(pullRequest?.parameters?.allowed_merge_methods, ["squash"]);
});

void test("offerRuleset: approved (--create-ruleset) creates with no prompt, even with no terminal", async () => {
  const result = await protect(noRulesets(), {
    approved: true,
    answer: "no-terminal",
  });
  assert.deepEqual(result.questions, []);
  assert.deepEqual(writeTargets(result), ["POST repos/acme/widgets/rulesets"]);
  assert.equal(result.outcome.verdict.kind, "pending");
});

void test("offerRuleset: no terminal names the flag an agent passes after asking the user", async () => {
  const result = await protect(noRulesets(), { answer: "no-terminal" });
  // The flag sits inside the quote, so copying the command copies the flag.
  assert.ok(
    items(result).some((item) =>
      item.includes("`pnpm exec temple-bar init --create-ruleset`"),
    ),
  );
});

void test("offerRuleset: an existing branch ruleset is left alone, no prompt asked", async () => {
  const project = { ...mainRuleset("none"), id: 9, name: "project" };
  const result = await protect({ ...noRulesets(), rulesets: [project] });
  assert.deepEqual(result.questions, []);
  assert.deepEqual(writeTargets(result), []);
  assert.equal(result.outcome.verdict.kind, "pending");
});

void test("offerRuleset: an explicit yes sends the ruleset body as JSON on stdin", async () => {
  const result = await protect(noRulesets());
  const [create] = result.writes;
  assert.deepEqual(create?.args, [
    "api",
    "--method",
    "POST",
    "repos/acme/widgets/rulesets",
    "--input",
    "-",
  ]);
  assert.deepEqual(JSON.parse(create.input ?? "null"), rulesetBody());
  assert.match(
    result.outcome.said,
    /^Created the "main: pull requests only" ruleset on GitHub\.$/,
  );
});

void test("offerRuleset: a no prints the steps, never creates, and ends non-zero", async () => {
  const result = await protect(noRulesets(), { answer: "no" });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.match(
    items(result)[0] ?? "",
    /^OK, nothing was changed on GitHub.*\n.*Settings > Rules > Rulesets/,
  );
  assert.deepEqual(writeTargets(result), []);
});

void test("offerRuleset: no terminal ends non-zero and never creates", async () => {
  const result = await protect(noRulesets(), { answer: "no-terminal" });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.match(items(result)[0] ?? "", /Settings > Rules > Rulesets/);
  assert.deepEqual(writeTargets(result), []);
});

void test("offerRuleset: a failed create (e.g. not an admin) ends non-zero and shows gh's error", async () => {
  const result = await protect(noRulesets(), {
    override: (call) =>
      call.method === "POST" ? failure("HTTP 404: Not Found") : undefined,
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  const [failed] = items(result);
  assert.match(
    failed ?? "",
    /^Creating "main: pull requests only" failed:\nHTTP 404: Not Found/,
  );
  assert.match(failed ?? "", /Settings > Rules > Rulesets/);
});

// A listing GitHub didn't give is not an empty one: setup would otherwise
// offer to create rulesets that may already exist, or report a repository
// protected that it never looked at. A full page may hide the judge's.
const unreadableListings: readonly [string, GhResult][] = [
  ["a server error", failure("gh: Service Unavailable (HTTP 503)")],
  ["a refusal", failure("gh: Forbidden (HTTP 403)")],
  ["a reply that isn't JSON", { ...ok(), stdout: "<html>" }],
  ["a reply that isn't a list", ok({ message: "nope" })],
  ["an entry that isn't an object", ok([null])],
  ["an entry with no name or target", ok([{ id: 1, target: "branch" }, {}])],
  [
    "a full page of 100",
    ok(
      Array.from({ length: 100 }, (_, id) => ({
        id,
        name: `r${String(id)}`,
        target: "branch",
      })),
    ),
  ],
];

for (const [what, listing] of unreadableListings) {
  void test(`offerRuleset: a ruleset listing that fails with ${what} fails setup, asking and changing nothing`, async () => {
    const result = await protect(noRulesets(), {
      override: (call) =>
        call.method === "GET" && call.path.endsWith("/rulesets")
          ? listing
          : undefined,
    });
    assert.equal(result.outcome.verdict.kind, "unfinished");
    assert.equal(items(result).length, 1);
    assert.match(
      items(result)[0] ?? "",
      /^Couldn't list the rulesets on GitHub, so setup changed nothing there/,
    );
    assert.match(items(result)[0] ?? "", /`pnpm exec temple-bar init` again/);
    assert.deepEqual(result.questions, []);
    assert.deepEqual(writeTargets(result), []);
  });
}

void test("offerRuleset: the listing asks for a full page, and an unreadable one names GitHub's error", async () => {
  const result = await protect(noRulesets(), {
    override: (call) =>
      call.method === "GET" && call.path.endsWith("/rulesets")
        ? failure("gh: Service Unavailable (HTTP 503)")
        : undefined,
  });
  assert.match(items(result)[0] ?? "", /HTTP 503/);
  assert.equal(
    result.gh.calls[0]?.args.join(" "),
    "api repos/acme/widgets/rulesets?per_page=100",
  );
});
