// The squash merge defaults inside setup's one question about GitHub: asked
// with everything else the yes covers, set only on that yes, read back, and
// "not finished" whenever they can't be read or didn't take. Through the
// stateful GitHub fake.

import assert from "node:assert/strict";
import test from "node:test";

import { manualSquashDefaultsSteps } from "./repo-settings.ts";
import {
  finishedWorld,
  judgeRuleset,
  protect,
  type RunOptions,
} from "./testing/github-world-presets.ts";
import { failure, ok, REPO, type GithubWorld } from "./testing/github-world.ts";

const origin = { owner: "acme", repo: "widgets" };

const SQUASH_QUESTION =
  "On GitHub now, set squash merges to default to the pull request's " +
  "title and description as the commit message?";

/** Every ruleset, CodeQL and required check already in place, with GitHub's
 * own squash defaults, so those are the only thing left. */
function githubsDefaults(): GithubWorld {
  return {
    ...finishedWorld(),
    squash: { title: "COMMIT_OR_PR_TITLE", message: "COMMIT_MESSAGES" },
  };
}

type Result = Awaited<ReturnType<typeof protect>>;

function items(result: Result): readonly string[] {
  const verdict = result.outcome.verdict;
  return verdict.kind === "finished" ? [] : verdict.items;
}

const isSquashPatch = (call: { args: readonly string[] }) =>
  call.args.includes("PATCH") && call.args[3] === REPO;

function patches(result: Result) {
  return result.gh.calls.filter(isSquashPatch);
}

async function run(world: GithubWorld, options: RunOptions = {}) {
  return protect(world, options);
}

void test("squash defaults already set: no question, nothing changed", async () => {
  const result = await run(finishedWorld());
  assert.deepEqual(result.questions, []);
  assert.equal(patches(result).length, 0);
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("GitHub's own defaults: the one question names them, and a yes sets and reads them back", async () => {
  const result = await run(githubsDefaults());
  assert.deepEqual(result.questions, [SQUASH_QUESTION]);
  assert.equal(patches(result).length, 1);
  assert.equal(
    result.outcome.said,
    "Squash merges now default to the pull request's title and description.",
  );
  assert.equal(result.outcome.verdict.kind, "finished");
  // Read once to plan, once after the write to check it took.
  const isRead = (call: { args: readonly string[] }) =>
    call.args.length === 2 && call.args[1] === REPO;
  const patchAt = result.gh.calls.findIndex(isSquashPatch);
  assert.ok(
    result.gh.calls[patchAt + 1] !== undefined &&
      isRead(result.gh.calls[patchAt + 1] ?? { args: [] }),
  );
});

void test("with the main ruleset missing too, one question covers both, and the ruleset is created first", async () => {
  const result = await run({
    ...githubsDefaults(),
    rulesets: [judgeRuleset()],
  });
  assert.equal(result.questions.length, 1);
  assert.match(
    result.questions[0] ?? "",
    /^On GitHub now, create the `main` ruleset/,
  );
  assert.match(
    result.questions[0] ?? "",
    /, and set squash merges to default to the pull request's title and description as the commit message\?$/,
  );
  const post = result.gh.calls.findIndex((call) => call.args.includes("POST"));
  assert.ok(post !== -1 && post < result.gh.calls.findIndex(isSquashPatch));
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("the --create-ruleset yes covers the squash defaults without asking", async () => {
  const result = await run(githubsDefaults(), {
    answer: "no-terminal",
    approved: true,
  });
  assert.deepEqual(result.questions, []);
  assert.equal(patches(result).length, 1);
  assert.equal(result.outcome.verdict.kind, "finished");
});

void test("a no changes nothing, gives the manual step, and ends non-zero", async () => {
  const result = await run(githubsDefaults(), { answer: "no" });
  assert.equal(patches(result).length, 0);
  assert.deepEqual(items(result), [
    `OK, nothing was changed on GitHub. To do it yourself:\n${manualSquashDefaultsSteps(origin)}`,
  ]);
});

void test("no terminal changes nothing, names the flag, and gives the manual step", async () => {
  const result = await run(githubsDefaults(), { answer: "no-terminal" });
  assert.equal(patches(result).length, 0);
  const [item] = items(result);
  assert.match(item ?? "", /--create-ruleset/);
  assert.ok(item?.includes(manualSquashDefaultsSteps(origin)));
});

void test("unreadable squash settings: nothing asked or changed for them, and setup isn't finished", async () => {
  for (const reply of [
    failure("gh: Service Unavailable (HTTP 503)"),
    ok({
      private: false,
      default_branch: "main",
      permissions: { admin: true },
    }),
  ]) {
    const result = await run(githubsDefaults(), {
      override: (call) =>
        call.method === "GET" && call.path === REPO ? reply : undefined,
    });
    assert.equal(
      result.outcome.verdict.kind,
      "unfinished",
      reply.stdout || reply.stderr,
    );
    assert.deepEqual(result.questions, []);
    assert.equal(patches(result).length, 0);
    assert.ok(
      items(result).some((item) =>
        item.includes("couldn't read the repository's squash merge settings"),
      ),
    );
  }
});

void test("a write that fails, or a read-back that still differs, isn't finished", async () => {
  for (const reply of [failure("gh: Validation Failed (HTTP 422)"), ok({})]) {
    const result = await run(githubsDefaults(), {
      override: (call) =>
        call.method === "PATCH" && call.path === REPO ? reply : undefined,
    });
    assert.equal(result.outcome.verdict.kind, "unfinished");
    assert.ok(items(result)[0]?.includes(manualSquashDefaultsSteps(origin)));
  }
});
