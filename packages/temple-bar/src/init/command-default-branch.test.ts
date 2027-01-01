// How `init` records origin's default branch: which of GitHub's answers it
// uses on each path, and that the step never stops a run.

import assert from "node:assert/strict";
import test from "node:test";

import {
  defaultGhScript,
  runInitFor,
  setUpFiles,
  worldFixture,
  type Fixture,
} from "./testing/command-fixture.ts";
import { newWorld, type World } from "./testing/creation-world.ts";

const ORIGIN = "git@github.com:acme/widgets.git";
/** This step's read of the repository, and the plan's. The protection steps
 * read it for themselves, without naming the host. */
const REPOSITORY_READ = "gh api repos/acme/widgets --hostname github.com";

interface Run {
  readonly code: number;
  readonly stderr: string;
  readonly fixture: Fixture;
}

/** Runs setup over a repository whose files and GitHub protection are
 * finished, so only the default branch is in question. */
async function setUp(
  world: World,
  args: readonly string[] = [],
  overrides: Parameters<typeof worldFixture>[2] = {},
): Promise<Run> {
  const fixture = worldFixture(world, "yes", {
    fs: setUpFiles(),
    ...overrides,
  });
  const code = await runInitFor(fixture, args);
  // It opens a connection of Git's own, which over SSH has no time limit.
  assert.ok(!world.calls.some((call) => call.includes("set-head")));
  return { code, stderr: fixture.stderr.lines.join(""), fixture };
}

function positions(world: World, wanted: (call: string) => boolean): number[] {
  return world.calls.flatMap((call, index) => (wanted(call) ? [index] : []));
}

const reads = (world: World) =>
  positions(world, (call) => call === REPOSITORY_READ);
const pushes = (world: World) =>
  positions(world, (call) => call.includes(" push origin "));
const isWrite = (call: string): boolean =>
  /^git symbolic-ref (?!--quiet)/.test(call);

/** The code setup shows for the identities a first push would publish. */
async function agreedCode(world: World): Promise<string> {
  const { stderr } = await setUp(world, ["--create-repo", "--owner", "acme"]);
  const code = /--identities ([0-9a-f]{12})/.exec(stderr)?.[1];
  assert.ok(code, stderr);
  return code;
}

const emptyOnGitHub = (overrides: Partial<World> = {}) =>
  newWorld({ origin: ORIGIN, remoteHasBranches: false, ...overrides });

void test("init: an existing repository's default branch comes from the read setup already made", async () => {
  const world = newWorld({
    origin: ORIGIN,
    defaultBranch: "master",
    originHead: "refs/remotes/origin/main",
    tracking: ["main", "master"],
  });
  const { code, stderr } = await setUp(world);
  assert.equal(code, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(world.originHead, "refs/remotes/origin/master");
  assert.equal(reads(world).length, 1);
});

void test("init: a repository setup creates is read after the push, and its default branch recorded", async () => {
  const world = newWorld({ branch: "master", defaultBranch: "master" });
  const { code, stderr } = await setUp(world, ["--owner", "acme"]);
  assert.equal(code, 0, stderr);
  assert.equal(stderr, "");
  assert.equal(world.originHead, "refs/remotes/origin/master");
  const [pushed = Infinity] = pushes(world);
  assert.equal(reads(world).length, 1);
  assert.ok((reads(world)[0] ?? 0) > pushed, world.calls.join("\n"));
});

void test("init: a finished first push is read again, and the answer from before it isn't used", async () => {
  const branches = { branch: "master", defaultBranch: "main" };
  const code = await agreedCode(emptyOnGitHub(branches));
  const world = emptyOnGitHub(branches);
  const base = worldFixture(world).ctx.git;
  const run = await setUp(
    world,
    ["--create-repo", "--owner", "acme", "--identities", code],
    {
      git: {
        run: (args, cwd) => {
          // GitHub makes the first branch pushed the default one.
          if (args.includes("push")) {
            world.defaultBranch = "master";
          }
          return base.run(args, cwd);
        },
      },
    },
  );
  assert.equal(run.code, 0, run.stderr);
  assert.equal(run.stderr, "");
  assert.equal(world.originHead, "refs/remotes/origin/master");
  const [pushed = Infinity] = pushes(world);
  const [before = Infinity, after = 0, ...more] = reads(world);
  assert.ok(before < pushed && pushed < after, world.calls.join("\n"));
  assert.deepEqual(more, []);
});

void test("init: when GitHub still names the old default after the first push, setup records nothing and carries on", async () => {
  const world = newWorld({ branch: "master", unlisted: ["main"] });
  const { code, stderr, fixture } = await setUp(world, ["--owner", "acme"]);
  assert.equal(code, 0, stderr);
  assert.match(
    stderr,
    /^The push succeeded\. GitHub names main as the default branch but doesn't list it yet, so setup recorded nothing and the hooks protect main as things stand\./,
  );
  assert.equal(world.originHead, undefined);
  assert.equal(fixture.hookCalls.calls, 1);
});

void test("init: an existing repository with no branches records nothing, says so, and the run goes on", async () => {
  const world = emptyOnGitHub();
  const { code, stderr, fixture } = await setUp(world);
  assert.equal(code, 0, stderr);
  assert.match(
    stderr,
    /^GitHub names main as the default branch but doesn't list it yet, so setup recorded nothing and the hooks protect main as things stand\. Run `pnpm exec temple-bar init` again once main is on GitHub/,
  );
  assert.ok(!world.calls.some(isWrite));
  assert.equal(reads(world).length, 1);
  assert.equal(fixture.hookCalls.calls, 1);
});

void test("init: a first push GitHub refuses records nothing, adds nothing to the stop's message and installs no hooks", async () => {
  const pushAnswer = { code: 1, stdout: "", stderr: "remote: denied" };
  const finish = emptyOnGitHub({ pushAnswer });
  const code = await agreedCode(emptyOnGitHub());
  const runs: [World, string[]][] = [
    [newWorld({ pushAnswer }), ["--owner", "acme"]],
    [finish, ["--create-repo", "--owner", "acme", "--identities", code]],
  ];
  for (const [world, args] of runs) {
    const run = await setUp(world, args);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /didn't complete.*remote: denied/s);
    assert.doesNotMatch(run.stderr, /default branch/);
    assert.equal(pushes(world).length, 1);
    assert.ok(reads(world).every((read) => read < (pushes(world)[0] ?? 0)));
    assert.ok(!world.calls.some(isWrite));
    assert.ok(!world.calls.some((call) => call.includes("/git/ref/")));
    assert.equal(world.originHead, undefined);
    assert.equal(run.fixture.hookCalls.calls, 0);
  }
});

void test("init: a default branch GitHub leaves out, gives oddly or can't show never changes the exit code or the later steps", async () => {
  const said: [unknown, RegExp][] = [
    [
      undefined,
      /^Couldn't read the default branch from GitHub \(its answer named none\)/,
    ],
    [
      42,
      /^Couldn't read the default branch from GitHub \(its answer named none\)/,
    ],
    ["two words", /^GitHub's default branch has a name the hooks can't guard/],
    [
      "broken",
      /^Couldn't read the default branch from GitHub \(gh: HTTP 502\)/,
    ],
  ];
  for (const [name, expected] of said) {
    const world = newWorld({ origin: ORIGIN });
    const base = worldFixture(world, "yes", {}, defaultGhScript).ctx.gh;
    const { code, stderr, fixture } = await setUp(world, [], {
      gh: {
        run: async (args, cwd) => {
          const answer = await base.run(args, cwd);
          if (args[1]?.includes("/git/ref/heads/broken") === true) {
            return { ...answer, code: 1, stdout: "", stderr: "gh: HTTP 502" };
          }
          return args[1] === "repos/acme/widgets" && args[2] === "--hostname"
            ? {
                ...answer,
                stdout: JSON.stringify({
                  ...(JSON.parse(answer.stdout) as object),
                  default_branch: name,
                }),
              }
            : answer;
        },
      },
    });
    assert.equal(code, 0, stderr);
    assert.match(stderr, expected);
    assert.doesNotMatch(stderr, /two words/);
    assert.ok(!world.calls.some(isWrite));
    assert.equal(fixture.hookCalls.calls, 1);
  }
});
