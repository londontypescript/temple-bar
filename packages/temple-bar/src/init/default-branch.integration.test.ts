// Setup, real git and the real installed hooks together: the branch GitHub
// names as the default is the one the reference-transaction hook guards
// afterwards. Only GitHub is faked, and setup's read of origin's URL, since
// setup accepts nothing but GitHub there and the fixture's origin is a local
// repository. The hooks, and the fetch setup prints, use the real remote.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { createInitCommand } from "./command.ts";
import {
  acmeWidgets,
  defaultGhScript,
  isOwnerCheck,
  PNPM_USER_AGENT,
} from "./testing/command-fixture.ts";
import { finishedWorld } from "./testing/github-world-presets.ts";
import { ok, worldGh, type GithubWorld } from "./testing/github-world.ts";
import { createRealContext } from "../context.ts";
import { installHooks } from "../hooks/install.ts";
import {
  alignWithOrigin,
  createHookFixture,
  pushToOriginMain,
  runGit,
  type HookFixture,
} from "../hooks/testing/repo-fixture.ts";
import { createFakeWriter } from "../testing/fakes.ts";

const ORIGIN_HEAD = "refs/remotes/origin/HEAD";

/** Runs git in the fixture's repository, which must succeed. */
function git(fixture: HookFixture, ...args: readonly string[]): string {
  const result = runGit(fixture.repoDir, args);
  assert.equal(result.code, 0, `git ${args.join(" ")}\n${result.stderr}`);
  return result.stdout.trim();
}

/** A commit on top of master that only this clone has. */
function localCommit(fixture: HookFixture): string {
  return git(
    fixture,
    ...["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "chore: local"],
  );
}

/** Runs setup in the fixture's repository, and returns what it printed on
 * stderr. */
async function setUp(
  fixture: HookFixture,
  world: GithubWorld,
): Promise<string> {
  const real = createRealContext();
  const stderr = createFakeWriter();
  const code = await createInitCommand({ installHooks }).run([], {
    ...real,
    cwd: fixture.repoDir,
    env: { ...process.env, npm_config_user_agent: PNPM_USER_AGENT },
    stdout: createFakeWriter(),
    stderr,
    git: {
      run: (args, cwd, input) =>
        args.join(" ") === "remote get-url origin"
          ? Promise.resolve({
              code: 0,
              stdout: "git@github.com:acme/widgets.git\n",
              stderr: "",
            })
          : real.git.run(args, cwd, input),
    },
    gh: worldGh(world, {}, (args) =>
      isOwnerCheck(args, "repos/acme/widgets")
        ? ok(JSON.parse(acmeWidgets(world.defaultBranch)))
        : defaultGhScript(args),
    ),
  });
  const said = stderr.lines.join("");
  assert.equal(code, 0, said);
  return said;
}

/** A clone made while GitHub's default branch was `main`, fetching only
 * that: origin/HEAD still names it, and there is no remote-tracking ref for
 * `master`, which this clone has as a local branch and GitHub now names. */
function staleClone(): HookFixture {
  const fixture = createHookFixture({ branch: "master" });
  alignWithOrigin(fixture);
  const onlyMain = "+refs/heads/main:refs/remotes/origin/main";
  git(fixture, "push", "-q", "origin", "master:main");
  git(fixture, "config", "remote.origin.fetch", onlyMain);
  // Named, so the last fetch brought nothing of `master`: the hook would
  // take a commit in FETCH_HEAD as GitHub's too.
  git(fixture, "fetch", "-q", "origin", "main");
  git(fixture, "symbolic-ref", ORIGIN_HEAD, "refs/remotes/origin/main");
  git(fixture, "update-ref", "-d", "refs/remotes/origin/master");
  return fixture;
}

void test("after setup the installed hook guards GitHub's default branch before it is fetched, and the printed fetch lets a real update through", async () => {
  const fixture = staleClone();
  try {
    const before = git(fixture, "rev-parse", "refs/heads/master");
    const local = localCommit(fixture);

    const said = await setUp(fixture, {
      ...finishedWorld(),
      defaultBranch: "master",
    });

    const moved = runGit(fixture.repoDir, [
      "update-ref",
      "refs/heads/master",
      local,
    ]);
    assert.notEqual(
      moved.code,
      0,
      "the hooks let master, GitHub's default branch, move to a commit that isn't on GitHub",
    );
    assert.match(
      moved.stderr,
      /refusing to move local master: refs\/remotes\/origin\/master does not exist \(fetch first\)/,
    );
    assert.equal(git(fixture, "rev-parse", "refs/heads/master"), before);

    // The command exactly as printed, in this system's own shell.
    const command = /^ {2}(git fetch .+)$/m.exec(said)?.[1];
    assert.ok(command, said);
    const merged = pushToOriginMain(
      fixture.root,
      fixture.originDir,
      "merged.txt",
      "m\n",
      "master",
    );
    git(fixture, "tag", "local-only");
    git(fixture, "config", "fetch.prune", "true");
    git(fixture, "config", "fetch.pruneTags", "true");
    const fetched = spawnSync(command, {
      cwd: fixture.repoDir,
      shell: true,
      encoding: "utf8",
    });
    assert.equal(fetched.status, 0, fetched.stderr);
    assert.equal(git(fixture, "tag", "--list"), "local-only");

    git(fixture, "merge", "--ff-only", "refs/remotes/origin/master");
    assert.equal(git(fixture, "rev-parse", "refs/heads/master"), merged);

    const again = runGit(fixture.repoDir, [
      "update-ref",
      "refs/heads/master",
      local,
    ]);
    assert.notEqual(again.code, 0);
    assert.match(
      again.stderr,
      /refusing to move local master to a commit not on refs\/remotes\/origin\/master/,
    );
    assert.equal(git(fixture, "rev-parse", "refs/heads/master"), merged);
  } finally {
    fixture.cleanup();
  }
});

void test("a write git refuses is said, even when the branch the hooks protect reads as the one GitHub names", async () => {
  const fixture = createHookFixture({ branch: "main" });
  try {
    alignWithOrigin(fixture);
    git(fixture, "symbolic-ref", "--delete", ORIGIN_HEAD);
    const lock = path.resolve(
      fixture.repoDir,
      git(fixture, "rev-parse", "--git-path", `${ORIGIN_HEAD}.lock`),
    );
    writeFileSync(lock, "");

    const said = await setUp(fixture, finishedWorld());
    assert.match(
      said,
      /^GitHub names main as the default branch, but recording it didn't work \(git: error: .*HEAD\.lock.*\)\. The hooks protect main as things stand\. Fix what git reports, then run/,
      "setup said nothing of an origin/HEAD it couldn't record",
    );
    assert.equal(
      runGit(fixture.repoDir, ["symbolic-ref", "--quiet", ORIGIN_HEAD]).code,
      1,
    );

    rmSync(lock);
    assert.equal(await setUp(fixture, finishedWorld()), "");
    assert.equal(
      git(fixture, "symbolic-ref", ORIGIN_HEAD),
      "refs/remotes/origin/main",
    );
    // Recorded now, so a write that fails again changes nothing.
    writeFileSync(lock, "");
    assert.equal(await setUp(fixture, finishedWorld()), "");

    // The shell hook keeps a non-breaking space that reading the name drops.
    rmSync(lock);
    const odd = "refs/remotes/origin/main\u00a0";
    git(fixture, "symbolic-ref", ORIGIN_HEAD, odd);
    writeFileSync(lock, "");
    assert.match(
      await setUp(fixture, finishedWorld()),
      /^GitHub names main .* The hooks protect a branch whose name has hidden characters in it as things stand\./,
      "setup took another branch's name for the one GitHub names",
    );
  } finally {
    fixture.cleanup();
  }
});

void test("a second run, with the hooks installed, follows a default branch changed on GitHub", async () => {
  const fixture = staleClone();
  try {
    const world: GithubWorld = finishedWorld();
    assert.equal(await setUp(fixture, world), "");
    assert.equal(
      git(fixture, "symbolic-ref", ORIGIN_HEAD),
      "refs/remotes/origin/main",
    );

    const master = "+refs/heads/master:refs/remotes/origin/master";
    git(fixture, "fetch", "-q", "origin", master);
    world.defaultBranch = "master";
    assert.equal(await setUp(fixture, world), "");

    const moved = runGit(fixture.repoDir, [
      "update-ref",
      "refs/heads/master",
      localCommit(fixture),
    ]);
    assert.notEqual(moved.code, 0);
    assert.match(moved.stderr, /refusing to move local master to a commit/);
  } finally {
    fixture.cleanup();
  }
});
