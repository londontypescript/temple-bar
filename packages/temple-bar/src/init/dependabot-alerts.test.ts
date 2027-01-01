// Dependabot alerts in setup: offered in the one question about GitHub,
// turned on only on that yes, read back, and reported apart from the
// verdict. However they end up, the rulesets, the other settings and setup's
// exit code come out as they would have with alerts already on. Through the
// stateful GitHub fake.

import assert from "node:assert/strict";
import test from "node:test";

import {
  defaultGhScript,
  makeFixture,
  runInitFor,
} from "./testing/command-fixture.ts";
import {
  afterSetupMergeWorld,
  finishedWorld,
  newOrgRepoWorld,
  protect,
  writeTargets,
  type RunOptions,
} from "./testing/github-world-presets.ts";
import {
  failure,
  GRAPHQL,
  ok,
  REPO,
  worldGh,
  type GithubWorld,
  type WorldHooks,
} from "./testing/github-world.ts";

const PAGE = "Settings > Advanced Security on GitHub";
const BY_HAND = `To turn them on yourself, enable "Dependabot alerts" under ${PAGE}.`;
const CHECK = `To check, look under ${PAGE}, and enable "Dependabot alerts" if they're off.`;
const SUMMARY =
  "turn on Dependabot alerts, which warn of dependencies with known " +
  "security problems and never stop a merge";
const ALREADY_ON = "Dependabot alerts are already on; left them alone.";
const DECLINED = `Dependabot alerts are off, and setup left them off.\n${BY_HAND}`;
const REFUSED =
  "Dependabot alerts were off, and turning them on failed:\n" +
  `gh: Must have admin rights to Repository. (HTTP 403)\n${BY_HAND}`;

const PUT = `PUT ${REPO}/vulnerability-alerts`;

const off = (world: GithubWorld): GithubWorld => ({
  ...world,
  dependabotAlerts: false,
});

const refusedPut: WorldHooks = {
  override: (call) =>
    call.path === `${REPO}/vulnerability-alerts`
      ? failure("gh: Must have admin rights to Repository. (HTTP 403)")
      : undefined,
};

/** A whole setup run at the command, over `world`. */
async function init(
  world: GithubWorld,
  answer: "yes" | "no" | "no-terminal",
  hooks: WorldHooks = {},
  args: readonly string[] = [],
) {
  const fixture = makeFixture(
    { gh: worldGh(world, hooks, defaultGhScript) },
    answer,
  );
  const code = await runInitFor(fixture, args);
  return {
    code,
    out: fixture.stdout.lines.join(""),
    err: fixture.stderr.lines.join(""),
  };
}

void test("alerts off and nothing else to do: one question names only them, and a yes turns them on and reads them back", async () => {
  const result = await protect(off(finishedWorld()));
  assert.deepEqual(result.questions, [`On GitHub now, ${SUMMARY}?`]);
  assert.deepEqual(writeTargets(result), [PUT]);
  assert.equal(result.outcome.alerts, "Turned on Dependabot alerts.");
  assert.equal(result.outcome.verdict.kind, "finished");
  const putAt = result.gh.calls.findIndex((call) => call.args.includes("PUT"));
  assert.equal(result.gh.calls[putAt + 1]?.args[1], GRAPHQL);
});

void test("alerts off on a first run: the one question names them last, and they are turned on after the rest", async () => {
  const result = await protect(off(newOrgRepoWorld()));
  assert.equal(result.questions.length, 1);
  assert.match(
    result.questions[0] ?? "",
    /^On GitHub now, create the `main` ruleset/,
  );
  assert.ok(result.questions[0]?.endsWith(`, and ${SUMMARY}?`));
  assert.equal(writeTargets(result).at(-1), PUT);
  assert.equal(result.outcome.alerts, "Turned on Dependabot alerts.");
  const withAlertsOn = await protect(newOrgRepoWorld());
  assert.deepEqual(result.outcome.verdict, withAlertsOn.outcome.verdict);
});

void test("alerts already on: not asked about, not written, and setup says so", async () => {
  const finished = await protect(finishedWorld());
  assert.deepEqual(finished.questions, []);
  assert.deepEqual(writeTargets(finished), []);
  assert.equal(finished.outcome.alerts, ALREADY_ON);

  const first = await protect(newOrgRepoWorld());
  assert.doesNotMatch(first.questions[0] ?? "", /Dependabot/);
  assert.ok(!writeTargets(first).includes(PUT));
  assert.equal(first.outcome.alerts, ALREADY_ON);
});

void test("the --create-ruleset yes covers alerts without asking", async () => {
  const result = await protect(off(finishedWorld()), {
    answer: "no-terminal",
    approved: true,
  });
  assert.deepEqual(result.questions, []);
  assert.deepEqual(writeTargets(result), [PUT]);
  assert.equal(result.outcome.alerts, "Turned on Dependabot alerts.");
});

void test("a yes that turns alerts on never touches Dependabot's update pull requests", async () => {
  const result = await protect(off(afterSetupMergeWorld()));
  assert.ok(writeTargets(result).includes(PUT));
  const updates = result.gh.calls
    .map((call) => call.args.join(" "))
    .filter((call) => /automated-security-fixes|dependabot/i.test(call));
  assert.deepEqual(updates, []);
});

const LEFT_OFF: {
  name: string;
  options: RunOptions;
  admin?: boolean;
  message: string;
  writes: string[];
  questions: number;
}[] = [
  {
    name: "declined",
    options: { answer: "no" },
    message: DECLINED,
    writes: [],
    questions: 1,
  },
  {
    name: "no terminal",
    options: { answer: "no-terminal" },
    message:
      "Dependabot alerts are off, and there was no terminal to ask in, so " +
      "setup left them off. An agent: ask the user to approve whatever is " +
      "still missing of the rulesets, CodeQL and Dependabot alerts, and only " +
      "if they say yes run `pnpm exec temple-bar init --create-ruleset`.\n" +
      BY_HAND,
    writes: [],
    questions: 1,
  },
  {
    name: "the user isn't an admin",
    options: {},
    admin: false,
    message:
      "GitHub says Dependabot alerts are off, and only a repository admin " +
      `can turn them on. Ask one to enable "Dependabot alerts" under ${PAGE}.`,
    writes: [],
    questions: 0,
  },
  {
    name: "GitHub refuses the change",
    options: refusedPut,
    message: REFUSED,
    writes: [PUT],
    questions: 1,
  },
  {
    name: "accepted, but still off when read back",
    options: {
      override: (call) => (call.method === "PUT" ? ok({}) : undefined),
    },
    message:
      "GitHub accepted turning on Dependabot alerts, but reading the " +
      `setting back shows they are still off.\n${BY_HAND}`,
    writes: [PUT],
    questions: 1,
  },
  {
    name: "accepted, but the read back fails",
    options: {
      override: (call, world) =>
        call.path === GRAPHQL && world.dependabotAlerts
          ? failure("gh: Bad Gateway (HTTP 502)")
          : undefined,
    },
    message:
      "GitHub accepted turning on Dependabot alerts, but setup couldn't " +
      `read the setting back:\ngh: Bad Gateway (HTTP 502)\n${CHECK}`,
    writes: [PUT],
    questions: 1,
  },
];

for (const { name, options, admin, message, writes, questions } of LEFT_OFF) {
  void test(`alerts left off (${name}): setup says so and is still finished`, async () => {
    const world = (): GithubWorld => ({
      ...off(finishedWorld()),
      admin: admin ?? true,
    });
    const result = await protect(world(), options);
    assert.equal(result.outcome.alerts, message);
    assert.deepEqual(writeTargets(result), writes);
    assert.equal(result.questions.length, questions);
    assert.equal(result.outcome.verdict.kind, "finished");

    const run = await init(world(), options.answer ?? "yes", options);
    assert.equal(run.code, 0);
    assert.ok(run.out.includes(`${message}\n`));
    assert.match(run.out, /^temple-bar is set up\.$/m);
    assert.equal(run.err, "");
  });
}

void test("an unreadable setting: said, not asked about or written, and setup is still finished", async () => {
  const reply = (repository: unknown) => ok({ data: { repository } });
  const unclear = "the reply doesn't say whether they are on";
  for (const [answer, reason] of [
    [
      failure("gh: Bad credentials (HTTP 401)"),
      "gh: Bad credentials (HTTP 401)",
    ],
    [{ ...ok(), stdout: "not JSON" }, unclear],
    [reply(null), unclear],
    [reply({ viewerPermission: "ADMIN" }), unclear],
    [reply({ hasVulnerabilityAlertsEnabled: "false" }), unclear],
  ] as const) {
    const hooks: WorldHooks = {
      override: (call) => (call.path === GRAPHQL ? answer : undefined),
    };
    const message =
      "Couldn't read from GitHub whether Dependabot alerts are on, so setup " +
      `left them alone:\n${reason}\n${CHECK}`;
    const result = await protect(off(finishedWorld()), hooks);
    assert.equal(result.outcome.alerts, message);
    assert.deepEqual(result.questions, []);
    assert.deepEqual(writeTargets(result), []);

    const run = await init(off(finishedWorld()), "yes", hooks);
    assert.equal(run.code, 0);
    assert.ok(run.out.includes(`${message}\n`));
    assert.match(run.out, /^temple-bar is set up\.$/m);
  }
});

void test("alerts that can't be read or turned on never skip a ruleset or another setting", async () => {
  const wanted = await protect(afterSetupMergeWorld());
  for (const hooks of [
    refusedPut,
    {
      override: (call) =>
        call.path === GRAPHQL ? failure("gh: no (HTTP 502)") : undefined,
    } satisfies WorldHooks,
  ]) {
    const result = await protect(off(afterSetupMergeWorld()), hooks);
    assert.deepEqual(
      writeTargets(result).filter((target) => target !== PUT),
      writeTargets(wanted),
    );
    assert.deepEqual(result.outcome.verdict, wanted.outcome.verdict);
    assert.equal(result.outcome.said, wanted.outcome.said);
  }
});

void test("a protection step that fails still turns alerts on and reports them", async () => {
  const hooks: WorldHooks = {
    override: (call) =>
      call.method === "POST" ? failure("gh: no (HTTP 422)") : undefined,
  };
  const result = await protect(off(newOrgRepoWorld()), hooks);
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.ok(writeTargets(result).includes(PUT));
  assert.equal(result.outcome.alerts, "Turned on Dependabot alerts.");
});

void test("rulesets that can't be listed: nothing is asked or changed, and alerts are still reported", async () => {
  const hooks: WorldHooks = {
    override: (call) =>
      call.path === `${REPO}/rulesets`
        ? failure("gh: Bad Gateway (HTTP 502)")
        : undefined,
  };
  const result = await protect(off(finishedWorld()), {
    ...hooks,
    approved: true,
  });
  assert.equal(result.outcome.verdict.kind, "unfinished");
  assert.deepEqual(writeTargets(result), []);
  assert.equal(result.outcome.alerts, DECLINED);
});

void test("a no to rulesets and alerts together changes neither, and each says how to do it by hand", async () => {
  const run = await init(off(newOrgRepoWorld()), "no");
  assert.equal(run.code, 1);
  assert.match(run.err, /^- OK, nothing was changed on GitHub\./m);
  assert.doesNotMatch(run.err, /Dependabot/);
  assert.ok(run.out.includes(`${DECLINED}\n`));
});

void test("every alerts call names github.com, and the repository's name travels only as a variable or an encoded path", async () => {
  const result = await protect(off(finishedWorld()));
  const calls = result.gh.calls.filter(
    (call) =>
      call.args[1] === GRAPHQL ||
      call.args.some((arg) => arg.endsWith("/vulnerability-alerts")),
  );
  assert.equal(calls.length, 3);
  for (const { args } of calls) {
    assert.deepEqual(args.slice(-2), ["--hostname", "github.com"]);
    const query = args.find((arg) => arg.startsWith("query="));
    assert.doesNotMatch(query ?? "", /acme|widgets/);
  }
});
