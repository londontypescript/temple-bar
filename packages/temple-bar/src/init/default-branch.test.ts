// Recording origin's default branch, step by step, against a fake clone and
// a fake GitHub. command-default-branch.test.ts runs it through setup, and
// default-branch.integration.test.ts with real git and the real hooks.

import assert from "node:assert/strict";
import test from "node:test";

import {
  recordDefaultBranch,
  type DefaultBranchSource,
} from "./default-branch.ts";
import { newWorld, worldSeams, type World } from "./testing/creation-world.ts";
import {
  createFakeContext,
  createFakeGh,
  createFakeGit,
  createFakeWriter,
} from "../testing/fakes.ts";
import type { GhResult } from "../seams/gh.ts";
import type { GitResult } from "../seams/git.ts";

const ORIGIN = { owner: "acme", repo: "widgets" };
const AGAIN = "Run `pnpm exec temple-bar init` again";

/** A clone whose origin/HEAD still names `main`, and has both branches. */
function staleClone(overrides: Partial<World> = {}): World {
  return newWorld({
    originHead: "refs/remotes/origin/main",
    tracking: ["main", "master"],
    ...overrides,
  });
}

interface Answers {
  /** Answers a git or gh call before the world does. */
  readonly git?: (args: readonly string[]) => GitResult | undefined;
  readonly gh?: (args: readonly string[]) => GhResult | undefined;
}

/** Records the default branch, and returns what setup printed. Names with
 * `..` in them are the ones this fake git refuses. */
async function record(
  world: World,
  source: DefaultBranchSource,
  answers: Answers = {},
): Promise<string> {
  const seams = worldSeams(world, {
    git: (args) => ({
      code: args[0] === "check-ref-format" && args[1]?.includes("..") ? 1 : 0,
      stdout: "",
      stderr: "",
    }),
  });
  const stderr = createFakeWriter();
  const stdout = createFakeWriter();
  const ctx = createFakeContext({
    stdout,
    stderr,
    git: {
      run: (args, cwd) => {
        const answer = answers.git?.(args);
        return answer === undefined
          ? seams.git.run(args, cwd)
          : createFakeGit(() => answer).run(args, cwd);
      },
    },
    gh: {
      run: (args, cwd) => {
        const answer = answers.gh?.(args);
        return answer === undefined
          ? seams.gh.run(args, cwd)
          : createFakeGh(() => answer).run(args, cwd);
      },
    },
  });
  await recordDefaultBranch(ctx, "/repo", ORIGIN, source);
  assert.deepEqual(stdout.lines, []);
  assert.ok(stderr.lines.length <= 1, "one message at most");
  return stderr.lines.join("");
}

const plan = (name: unknown): DefaultBranchSource => ({ from: "plan", name });

const failed = (stderr: string): GhResult => ({
  code: 1,
  stdout: "",
  stderr,
  notFound: false,
});

/** Answers every read of one branch. */
const branchRead =
  (answer: GhResult) =>
  (args: readonly string[]): GhResult | undefined =>
    args[1]?.includes("/git/ref/heads/") === true ? answer : undefined;

const isWrite = (call: string): boolean =>
  /^git symbolic-ref (?!--quiet)/.test(call);

void test("a stale origin/HEAD is replaced with the branch GitHub names, silently, once GitHub shows that branch", async () => {
  const world = staleClone();
  assert.equal(await record(world, plan("master")), "");
  assert.equal(world.originHead, "refs/remotes/origin/master");
  assert.deepEqual(world.calls, [
    "git check-ref-format refs/heads/master",
    "gh api repos/acme/widgets/git/ref/heads/master --hostname github.com",
    "git symbolic-ref --quiet refs/remotes/origin/master",
    "git symbolic-ref refs/remotes/origin/HEAD refs/remotes/origin/master",
    "git symbolic-ref --quiet refs/remotes/origin/HEAD",
    "git symbolic-ref --quiet refs/remotes/origin/HEAD",
    "git rev-parse --verify --quiet refs/remotes/origin/master",
  ]);
});

void test("a branch this clone hasn't fetched is recorded, with the fetch that names it", async () => {
  const world = staleClone({ tracking: ["main"] });
  assert.equal(
    await record(world, plan("master")),
    "The hooks protect master, the default branch GitHub names, but this " +
      "clone hasn't fetched it, so they refuse every change to your local " +
      "master until you run:\n" +
      "  git fetch --no-prune --no-tags --refmap= origin " +
      "+refs/heads/master:refs/remotes/origin/master\n",
  );
  assert.equal(world.originHead, "refs/remotes/origin/master");
});

void test("a name some shell would act on gets no command, only the branch to fetch", async () => {
  for (const name of ["a&b", "$(id)", "`id`", "a;b", "it's", "%PATH%", "né"]) {
    const world = staleClone();
    assert.equal(
      await record(world, plan(name)),
      `The hooks protect ${name}, the default branch GitHub names, but this ` +
        "clone hasn't fetched it, so they refuse every change to your local " +
        `${name} until you fetch that branch from origin into ` +
        `refs/remotes/origin/${name}. Setup prints no command for it: no ` +
        "quoting of its name is right in every shell.\n",
    );
    assert.equal(world.originHead, `refs/remotes/origin/${name}`);
  }
});

void test("a branch GitHub names but doesn't show isn't recorded, even with a copy here left from another origin", async () => {
  const said =
    "GitHub names master as the default branch but doesn't list it yet, so " +
    "setup recorded nothing and the hooks protect main as things stand. " +
    `${AGAIN} once master is on GitHub, or GitHub names another branch.\n`;
  const missing = staleClone({ unlisted: ["master"] });
  assert.ok(missing.tracking.includes("master"));
  assert.equal(await record(missing, plan("master")), said);
  const empty = staleClone({ remoteHasBranches: false, originHead: undefined });
  assert.equal(await record(empty, plan("master")), said);
  assert.equal(missing.originHead, "refs/remotes/origin/main");
  assert.equal(empty.originHead, undefined);
  assert.ok(![...missing.calls, ...empty.calls].some(isWrite));
});

void test("any other answer about the branch means it couldn't be read, and what was recorded stays", async () => {
  const path = "repos/acme/widgets/git/ref/heads/master";
  const answered = (body: string): GhResult => ({
    ...failed(""),
    code: 0,
    stdout: body,
  });
  const cases: [GhResult, string][] = [
    [failed("gh: Conflict (HTTP 409)"), "gh: Conflict (HTTP 409)"],
    [
      failed("gh: Server Error (HTTP 502)\nmore"),
      "gh: Server Error (HTTP 502)",
    ],
    [failed(""), "no answer"],
    [answered("<html>"), `unexpected reply from ${path}`],
    [answered("{}"), `unexpected reply from ${path}`],
    [
      answered('{"ref":"refs/heads/master-2"}'),
      `unexpected reply from ${path}`,
    ],
    [
      answered('[{"ref":"refs/heads/master"}]'),
      `unexpected reply from ${path}`,
    ],
  ];
  for (const [answer, reason] of cases) {
    const world = staleClone();
    assert.equal(
      await record(world, plan("master"), { gh: branchRead(answer) }),
      `Couldn't read the default branch from GitHub (${reason}), so setup ` +
        "recorded nothing and the hooks protect main as things stand. " +
        `${AGAIN} once it can be read.\n`,
    );
    assert.equal(world.originHead, "refs/remotes/origin/main");
    assert.ok(!world.calls.some(isWrite));
  }
});

void test("an answer with no name in it is unreadable, and starts nothing", async () => {
  for (const name of [undefined, null, 42, ["main"], ""]) {
    const world = staleClone();
    assert.equal(
      await record(world, plan(name)),
      "Couldn't read the default branch from GitHub (its answer named none), " +
        "so setup recorded nothing and the hooks protect main as things " +
        `stand. ${AGAIN} once it can be read.\n`,
    );
    assert.deepEqual(
      new Set(world.calls),
      new Set(["git symbolic-ref --quiet refs/remotes/origin/HEAD"]),
    );
  }
});

void test("a name the hooks can't guard is refused before GitHub is asked about it, and never printed", async () => {
  const space = "it has a space in it";
  const hidden = "it has a hidden character in it";
  const own = "Git keeps that name for itself";
  const cases: [string, string][] = [
    ["zz top", space],
    ["zz\ttop", space],
    ["zz\ntop", space],
    ["zz\u00a0top", space],
    ["zztop\u3000", space],
    ["\ufeffzztop", space],
    ["zz\0top", hidden],
    ["zz\u001b[2Jtop", hidden],
    ["zz\u007ftop", hidden],
    ["zz\u202etop", hidden],
    ["zz\u200btop", hidden],
    ["zz\ud800top", hidden],
    ["HEAD", own],
    ["head", own],
    ["HEAD/zztop", own],
    ["Head/zztop", own],
    ["zz..top", "Git doesn't accept it as a branch name"],
  ];
  for (const [name, reason] of cases) {
    const world = staleClone();
    const said = await record(world, plan(name));
    assert.equal(
      said,
      `GitHub's default branch has a name the hooks can't guard (${reason}), ` +
        "so setup recorded nothing and the hooks protect main as things " +
        `stand. ${AGAIN} once the default branch has a name they can guard.\n`,
    );
    assert.ok(!said.includes(name));
    assert.equal(world.originHead, "refs/remotes/origin/main");
    assert.ok(!world.calls.some(isWrite), JSON.stringify(name));
    assert.ok(!world.calls.some((call) => call.startsWith("gh ")));
    // Only a name that passed the other checks is handed to git at all.
    assert.equal(
      world.calls.some((call) => call.startsWith("git check-ref-format")),
      name === "zz..top",
    );
  }
  // Names that only start like HEAD are ordinary.
  for (const name of ["HEADS", "header", "x/HEAD"]) {
    const world = staleClone({ tracking: [name] });
    assert.equal(await record(world, plan(name)), "");
    assert.equal(world.originHead, `refs/remotes/origin/${name}`);
  }
});

void test("the whole name is encoded in the path GitHub is asked for", async () => {
  const cases = [
    ["release/1.x", "release%2F1.x"],
    ["fix#12", "fix%2312"],
    ["100%25", "100%2525"],
    ["{branch}", "%7Bbranch%7D"],
  ] as const;
  for (const [name, encoded] of cases) {
    const world = staleClone({ tracking: [name] });
    assert.equal(await record(world, plan(name)), "");
    assert.deepEqual(
      world.calls.filter((call) => call.startsWith("gh ")),
      [
        `gh api repos/acme/widgets/git/ref/heads/${encoded} --hostname github.com`,
      ],
    );
    assert.equal(world.originHead, `refs/remotes/origin/${name}`);
  }
});

void test("a remote-tracking ref that is itself symbolic is never recorded", async () => {
  const world = staleClone();
  const said = await record(world, plan("master"), {
    git: (args) =>
      args.join(" ") === "symbolic-ref --quiet refs/remotes/origin/master"
        ? { code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" }
        : undefined,
  });
  assert.equal(
    said,
    "GitHub names master as the default branch, but here " +
      "refs/remotes/origin/master is a symbolic ref, which the hooks would " +
      "follow to another branch, so setup recorded nothing and the hooks " +
      "protect main as things stand. Delete that symbolic ref, not the ref " +
      "it points at, then run `pnpm exec temple-bar init` again.\n",
  );
  assert.equal(world.originHead, "refs/remotes/origin/main");
  assert.ok(!world.calls.some(isWrite));
});

void test("success is only the exact target Git reads back, whatever the write's exit code says", async () => {
  const ref = (name: string) => `refs/remotes/origin/${name}`;
  const locked = "error: cannot lock ref";
  const noRef = `fatal: No such ref: ${ref("master")}`;
  const hidden = "a branch whose name has hidden characters in it";
  const fails =
    (step: "check" | "write", name: string, code: number, stderr: string) =>
    (args: readonly string[]): GitResult | undefined => {
      const from = step === "check" ? "--quiet" : ref("HEAD");
      return args.join(" ") === `symbolic-ref ${from} ${ref(name)}`
        ? { code, stdout: "", stderr }
        : undefined;
    };
  // What is recorded, the branch GitHub names, the step that fails, its exit
  // code and git's first line, then the branch the hooks protect.
  const cases = [
    [ref("main"), "master", "write", 0, "", "main"],
    [ref("main"), "master", "write", 1, locked, "main"],
    // Git can't say whether the remote-tracking ref is symbolic.
    [ref("main"), "master", "check", 128, noRef, "main"],
    // With nothing recorded the hooks fall back to `main`, GitHub's name too.
    [undefined, "main", "write", 1, locked, "main"],
    // The reference-transaction shim keeps the non-breaking space, so it
    // doesn't guard `master`.
    [ref("master\u00a0"), "master", "write", 1, locked, hidden],
  ] as const;
  for (const [originHead, name, step, code, git, protects] of cases) {
    const world = staleClone({ originHead });
    const stderr = git === "" ? "" : `${git}\nAnother git process\n`;
    assert.equal(
      await record(world, plan(name), { git: fails(step, name, code, stderr) }),
      `GitHub names ${name} as the default branch, but recording it didn't ` +
        `work (git: ${git || "no error"}). The hooks protect ${protects} as ` +
        "things stand. Fix what git reports, then run `pnpm exec temple-bar " +
        "init` again.\n",
    );
    assert.equal(world.originHead, originHead);
    assert.ok(!world.calls.some(isWrite));
  }
  // A write that fails over the right target leaves nothing to fix.
  const right = staleClone({ originHead: ref("master") });
  const git = fails("write", "master", 1, locked);
  assert.equal(await record(right, plan("master"), { git }), "");
});

void test("after setup's own push GitHub is asked again, and only that answer counts", async () => {
  const world = staleClone({ defaultBranch: "master" });
  assert.equal(await record(world, { from: "push" }), "");
  assert.equal(
    world.calls[0],
    "gh api repos/acme/widgets --hostname github.com",
  );
  assert.equal(world.originHead, "refs/remotes/origin/master");

  const lagging = staleClone({
    defaultBranch: "main",
    unlisted: ["main"],
    originHead: undefined,
  });
  assert.equal(
    await record(lagging, { from: "push" }),
    "The push succeeded. GitHub names main as the default branch but " +
      "doesn't list it yet, so setup recorded nothing and the hooks protect " +
      `main as things stand. ${AGAIN} once main is on GitHub, or GitHub ` +
      "names another branch.\n",
  );
  assert.ok(!lagging.calls.some(isWrite));

  const unread = staleClone();
  assert.equal(
    await record(
      unread,
      { from: "push" },
      { gh: () => failed("gh: Server Error (HTTP 502)") },
    ),
    "The push succeeded. Couldn't read the default branch from GitHub (gh: " +
      "Server Error (HTTP 502)), so setup recorded nothing and the hooks " +
      `protect main as things stand. ${AGAIN} once it can be read.\n`,
  );
});

void test("the branch recorded before is printed only when its name can be", async () => {
  const world = staleClone({
    originHead: "refs/remotes/origin/\u202etsal",
    remoteHasBranches: false,
  });
  assert.match(
    await record(world, plan("master")),
    /the hooks protect a branch whose name has hidden characters in it as things stand\./,
  );
});
