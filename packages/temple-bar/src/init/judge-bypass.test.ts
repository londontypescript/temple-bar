// The judge ruleset's bypass list: compared with setup's one entry on all
// three fields, described as GitHub names it, read with "hidden" kept apart
// from "empty", and put back by sending the list alone after a re-read.

import assert from "node:assert/strict";
import test from "node:test";

import {
  describeActors,
  matchesSetup,
  putBackBypass,
  readBypassList,
} from "./judge-bypass.ts";
import { createFakeContext, createFakeGh } from "../testing/fakes.ts";
import { failure, ok } from "./testing/github-world.ts";
import type { GhResult } from "../seams/gh.ts";

const origin = { owner: "acme", repo: "widgets" };
const ADMIN = {
  actor_id: 5,
  actor_type: "RepositoryRole",
  bypass_mode: "pull_request",
};

const listed = (
  ...actors: (
    | typeof ADMIN
    | { actor_id: number | null; actor_type: string; bypass_mode: string }
  )[]
) => ({ kind: "listed", actors }) as const;

void test("only exactly setup's one entry matches, on all three fields", () => {
  assert.ok(matchesSetup(listed(ADMIN)));
  assert.ok(!matchesSetup(listed()), "an empty list, as after a transfer");
  assert.ok(!matchesSetup(listed({ ...ADMIN, bypass_mode: "always" })));
  assert.ok(!matchesSetup(listed({ ...ADMIN, actor_id: 4 })));
  assert.ok(!matchesSetup(listed({ ...ADMIN, actor_type: "Team" })));
  assert.ok(
    !matchesSetup(
      listed(ADMIN, {
        actor_id: 9,
        actor_type: "Team",
        bypass_mode: "pull_request",
      }),
    ),
  );
  assert.ok(
    !matchesSetup(listed(ADMIN, ADMIN)),
    "a second copy is an extra entry",
  );
  assert.ok(!matchesSetup({ kind: "hidden" }));
});

void test("the actors are described as GitHub names them, or nobody", () => {
  assert.equal(describeActors([]), "nobody");
  assert.equal(
    describeActors([
      { ...ADMIN, bypass_mode: "always" },
      { actor_id: null, actor_type: "DeployKey", bypass_mode: "always" },
    ]),
    "RepositoryRole 5 (always), DeployKey (always)",
  );
});

function context(...replies: GhResult[]) {
  const gh = createFakeGh(() => replies.shift() ?? failure("no more replies"));
  return { gh, ctx: createFakeContext({ gh }) };
}

void test("a ruleset read without bypass_actors is hidden, never empty; an odd list is a failure", async () => {
  const { ctx } = context(
    ok({ id: 7, rules: [] }),
    ok({ id: 7, bypass_actors: [] }),
    ok({
      id: 7,
      bypass_actors: [
        { actor_id: "5", actor_type: "RepositoryRole", bypass_mode: "x" },
      ],
    }),
    ok({ id: 7, bypass_actors: {} }),
    failure("gh: Forbidden (HTTP 403)"),
  );
  assert.deepEqual(await readBypassList(ctx, "/repo", origin, 7), {
    ok: true,
    value: { kind: "hidden" },
  });
  assert.deepEqual(await readBypassList(ctx, "/repo", origin, 7), {
    ok: true,
    value: { kind: "listed", actors: [] },
  });
  for (let index = 0; index < 3; index += 1) {
    const read = await readBypassList(ctx, "/repo", origin, 7);
    assert.equal(read.ok, false);
    assert.match(
      read.item.text,
      /^Couldn't read the judge's ruleset from GitHub/,
    );
  }
});

void test("putting back re-reads the ruleset and sends the bypass list alone", async () => {
  const { gh, ctx } = context(ok({ id: 7, bypass_actors: [] }), ok({}));
  const outcome = await putBackBypass(ctx, "/repo", origin, 7);
  assert.deepEqual(outcome, {
    kind: "done",
    message:
      "Put back the bypass list of acme/widgets's judge ruleset: the " +
      "repository admin role, through pull requests only.",
  });
  const put = gh.calls[1];
  assert.deepEqual(put?.args, [
    "api",
    "--method",
    "PUT",
    "repos/acme/widgets/rulesets/7",
    "--input",
    "-",
  ]);
  assert.deepEqual(JSON.parse(put.input ?? "null"), { bypass_actors: [ADMIN] });
});

void test("a list already put back by the time of the yes is left alone; a failed re-read or PUT says so", async () => {
  const fixed = context(ok({ id: 7, bypass_actors: [ADMIN] }));
  assert.deepEqual(await putBackBypass(fixed.ctx, "/repo", origin, 7), {
    kind: "unchanged",
  });
  assert.equal(fixed.gh.calls.length, 1, "no PUT");
  const refused = context(
    ok({ id: 7, bypass_actors: [] }),
    failure("gh: Forbidden (HTTP 403)"),
  );
  assert.deepEqual(await putBackBypass(refused.ctx, "/repo", origin, 7), {
    kind: "failed",
    message:
      "Putting back the judge ruleset's bypass list failed:\ngh: Forbidden (HTTP 403)",
  });
  const unread = context(failure("gh: Server Error (HTTP 500)"));
  const outcome = await putBackBypass(unread.ctx, "/repo", origin, 7);
  assert.equal(outcome.kind, "failed");
  assert.equal(unread.gh.calls.length, 1, "no PUT without a fresh read");
});
