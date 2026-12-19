// The core-setup check against a real repo, set up by setup's own code:
// deleting a hook fails the gate and restoring it passes; an edited hook
// fails too. So do an AGENTS.md without temple-bar's block, and none. A hook
// counts as executable exactly when real git runs it.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createFsSeam } from "../seams/fs.ts";
import { createGitSeam } from "../seams/git.ts";
import {
  createFakeContext,
  createFakeWriter,
  type FakeWriter,
} from "../testing/fakes.ts";
import { configureTestRepo, initTestRepo } from "../testing/git-repo.ts";
import { runCoreCheck } from "./core.ts";
import { installCore } from "./testing/core-fixture.ts";

async function check(dir: string) {
  const stderr: FakeWriter = createFakeWriter();
  const ctx = createFakeContext({
    git: createGitSeam(),
    fs: createFsSeam(),
    stderr,
    cwd: dir,
  });
  const outcome = await runCoreCheck(ctx);
  return { status: outcome.status, err: stderr.lines.join("") };
}

void test("core e2e: a deleted hook fails, the reinstalled one passes, an edited one fails", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-gate-core-"));
  try {
    initTestRepo(dir);
    writeFileSync(path.join(dir, "README.md"), "# Sample\n");
    await installCore(dir);
    assert.equal((await check(dir)).status, "passed");

    const hook = path.join(dir, ".git", "hooks", "pre-commit");
    const original = readFileSync(hook, "utf8");
    unlinkSync(hook);
    const deleted = await check(dir);
    assert.equal(deleted.status, "failed");
    assert.match(deleted.err, /the pre-commit hook is missing/);

    await installCore(dir);
    assert.equal((await check(dir)).status, "passed");
    assert.equal(readFileSync(hook, "utf8"), original);

    appendFileSync(hook, "exit 0\n");
    const edited = await check(dir);
    assert.equal(edited.status, "failed");
    assert.match(
      edited.err,
      /the pre-commit hook differs from the one temple-bar installs/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("core e2e: AGENTS.md without its block fails, and so does no AGENTS.md; setup puts each right", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-gate-core-agents-"));
  try {
    initTestRepo(dir);
    await installCore(dir);
    assert.equal((await check(dir)).status, "passed");

    const agents = path.join(dir, "AGENTS.md");
    writeFileSync(agents, "# Our own rules\n");
    const noBlock = await check(dir);
    assert.equal(noBlock.status, "failed");
    assert.match(noBlock.err, /AGENTS\.md has no temple-bar block/);
    await installCore(dir);
    assert.equal((await check(dir)).status, "passed");
    assert.match(readFileSync(agents, "utf8"), /^# Our own rules\n/);

    unlinkSync(agents);
    const missing = await check(dir);
    assert.equal(missing.status, "failed");
    assert.match(missing.err, /AGENTS\.md is missing/);
    await installCore(dir);
    assert.equal((await check(dir)).status, "passed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("core e2e: pointing core.hooksPath elsewhere fails", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-gate-core-path-"));
  try {
    initTestRepo(dir);
    await installCore(dir);
    execFileSync("git", ["config", "core.hooksPath", "elsewhere"], {
      cwd: dir,
    });
    const result = await check(dir);
    assert.equal(result.status, "failed");
    assert.match(result.err, /core\.hooksPath is set to "elsewhere"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A set-up repo with one commit on main, and whether git runs its
 * reference-transaction hook. Moving main starts that hook and no other, and
 * with no temple-bar installed anywhere the hook refuses the move, so a move
 * git accepts is a hook git skipped. The folder's name has a quote and a
 * space in it, for the advice to quote. */
async function repoWithHook() {
  const root = mkdtempSync(path.join(tmpdir(), "temple-bar-gate-core-it's a-"));
  const dir = path.join(root, "repo");
  execFileSync("git", ["init", "-q", "--initial-branch=main", dir]);
  configureTestRepo(dir);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  git("commit", "-q", "--allow-empty", "-m", "Initial commit");
  await installCore(dir);
  const gitRunsIt = (): boolean => {
    const next = git("commit-tree", "-p", "main", "-m", "Next", "main^{tree}");
    const move = spawnSync("git", ["update-ref", "refs/heads/main", next], {
      cwd: dir,
      encoding: "utf8",
    });
    if (move.status === 0) return false;
    assert.match(move.stderr, /temple-bar is not installed in any checkout/);
    return true;
  };
  const hooks = path.join(dir, ".git", "hooks");
  return {
    root,
    dir,
    hooks,
    hook: path.join(hooks, "reference-transaction"),
    gitRunsIt,
  };
}

const NOT_EXECUTABLE =
  /^ {2}the reference-transaction hook isn't executable, so git skips it$/m;
const POSIX_ONLY = {
  skip:
    process.platform === "win32" &&
    "Windows has no executable bit, and git runs hooks there without one",
};

void test(
  "core e2e: whichever execute bits a hook has, it passes exactly when git runs it",
  POSIX_ONLY,
  async () => {
    const { root, dir, hook, gitRunsIt } = await repoWithHook();
    try {
      for (const [mode, runs] of [
        [0o755, true],
        [0o644, false],
        [0o700, true],
        [0o744, true],
        // Only the group and others: the owner still can't run it. Root can
        // run a file with any execute bit, so git's answer is the one to match.
        [0o655, undefined],
        [0o645, undefined],
      ] as const) {
        chmodSync(hook, mode);
        const name = mode.toString(8);
        const ran = gitRunsIt();
        if (runs !== undefined) assert.equal(ran, runs, name);
        const { status, err } = await check(dir);
        assert.equal(status, ran ? "passed" : "failed", `${name}: ${err}`);
        if (!ran) assert.match(err, NOT_EXECUTABLE, name);
      }

      // Edited as well: the one fix given puts both right.
      chmodSync(hook, 0o644);
      appendFileSync(hook, "exit 0\n");
      assert.match(
        (await check(dir)).err,
        /reference-transaction hook differs .*, and isn't executable, so git skips it\n {4}fix: delete /,
      );
      unlinkSync(hook);
      await installCore(dir);
      assert.equal((await check(dir)).status, "passed");
      assert.equal(gitRunsIt(), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

for (const linked of ["hook", "hooks folder"] as const) {
  void test(
    `core e2e: a linked ${linked} is judged by the file git would run, and the advised chmod restores it`,
    POSIX_ONLY,
    async () => {
      const { root, dir, hooks, hook, gitRunsIt } = await repoWithHook();
      try {
        const link = linked === "hook" ? hook : hooks;
        const target = path.join(root, "elsewhere");
        renameSync(link, target);
        symlinkSync(target, link);
        assert.equal(gitRunsIt(), true);
        assert.equal((await check(dir)).status, "passed");

        chmodSync(hook, 0o644);
        assert.equal(gitRunsIt(), false);
        const { status, err } = await check(dir);
        assert.equal(status, "failed");
        assert.match(err, NOT_EXECUTABLE);
        const advised =
          /^ {4}fix: run `(chmod .*)`, which changes the file the link leads to$/m.exec(
            err,
          )?.[1];
        assert.ok(advised !== undefined, err);
        execFileSync("sh", ["-c", advised]);
        assert.equal((await check(dir)).status, "passed");
        assert.equal(gitRunsIt(), true);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}
