// The packed gate in a project set up by real setup: it passes as installed;
// with only the hooks' executable bits gone, git lets a commit onto main and
// the gate fails, saying why; and the command it advises puts both right.

import assert from "node:assert/strict";
import { chmodSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import {
  launch,
  makeProject,
  startPackedLauncher,
  type PackedLauncher,
} from "./support/launcher.ts";
import { describe, run, type RunResult } from "./support/run.ts";
import { packageManifest, PASSING_SCRIPTS } from "./support/workspace.ts";

const HOOKS = [
  "pre-commit",
  "commit-msg",
  "pre-push",
  "reference-transaction",
  "post-checkout",
];
const ADVISED = "pnpm exec temple-bar hook install";
const REFUSED = /^temple-bar: refusing to commit directly to main\./m;
const SKIP =
  process.platform === "win32" &&
  "Windows has no executable bit to lose, and git runs hooks there without one";

let launcher: PackedLauncher | undefined;

before(async () => {
  if (SKIP === false) {
    launcher = await startPackedLauncher("temple-bar-hook-permissions-");
  }
});

after(async () => {
  await launcher?.close();
});

void test(
  "hook permissions: an installed hook that lost its executable bit fails the packed gate, and the advised command restores it",
  { timeout: 600_000, skip: SKIP },
  async () => {
    assert.ok(launcher, "the packed launcher was not started");
    const options = await makeProject(launcher, "project", {
      ".gitignore": "node_modules/\n",
      "package.json": packageManifest("project", PASSING_SCRIPTS),
    });
    const git = (...args: string[]): Promise<RunResult> =>
      run("git", args, options);
    const gate = (): Promise<RunResult> => run("pnpm", ["gate"], options);
    const commitOnMain = (): Promise<RunResult> =>
      git("commit", "--allow-empty", "-m", "chore: straight onto main");

    const setup = await launch(launcher, options);
    assert.equal(setup.code, 0, describe(setup));
    // A local origin, so the ruleset checks never read GitHub's API.
    const origin = path.join(launcher.folder, "origin.git");
    for (const args of [
      ["clone", "-q", "--bare", options.cwd, origin],
      ["remote", "set-url", "origin", origin],
    ]) {
      const result = await git(...args);
      assert.equal(result.code, 0, describe(result));
    }

    const installed = await gate();
    assert.equal(installed.code, 0, describe(installed));
    const refused = await commitOnMain();
    assert.equal(refused.code, 1, describe(refused));
    assert.match(refused.stderr, REFUSED);

    const hooks = HOOKS.map((name) => ({
      name,
      file: path.join(options.cwd, ".git", "hooks", name),
    }));
    const contents = () => hooks.map(({ file }) => readFileSync(file, "utf8"));
    const asInstalled = contents();
    for (const { file } of hooks) chmodSync(file, 0o644);
    assert.deepEqual(contents(), asInstalled);

    const accepted = await commitOnMain();
    assert.equal(accepted.code, 0, describe(accepted));
    const failed = await gate();
    assert.equal(failed.code, 1, describe(failed));
    for (const { name } of hooks) {
      assert.ok(
        failed.stderr.includes(
          `  the ${name} hook isn't executable, so git skips it\n` +
            `    fix: run \`${ADVISED}\` to make it executable again\n`,
        ),
        describe(failed),
      );
    }
    assert.match(failed.stderr, /^gate: failed: core setup$/m);

    const [command = "", ...args] = ADVISED.split(" ");
    const fixed = await run(command, args, options);
    assert.equal(fixed.code, 0, describe(fixed));
    const restored = await gate();
    assert.equal(restored.code, 0, describe(restored));
    const refusedAgain = await commitOnMain();
    assert.equal(refusedAgain.code, 1, describe(refusedAgain));
    assert.match(refusedAgain.stderr, REFUSED);
  },
);
