// Two worktrees of one repo, one on the published 0.0.9 and one on the packed
// package: git hooks are shared between them, so whichever installs last must
// leave the newest release's hooks in place.

import assert from "node:assert/strict";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { INSTALLED_SHIMS } from "../packages/temple-bar/src/gate/core.ts";
import { INSTALLED_CHECKOUT_FILE } from "../packages/temple-bar/src/hooks/shims.ts";
import { templeBarBlock } from "../packages/temple-bar/src/init/agents-template.ts";
import { describe } from "./support/run.ts";
import {
  assertCurrentShims,
  assertWorkflows,
  installUpgradePackage,
  packedTarball,
  publishedTarball,
  runStep,
  upgradeEnv,
  upgradeGate,
  upgradeSetup,
  upgradeProject,
} from "./support/upgrade.ts";

let workDir = "";
let env: NodeJS.ProcessEnv;
let packed = "";
let published = "";

before(async () => {
  // Git expands Windows short temp paths before the post-checkout install.
  // Later pnpm commands and their caches must use the same canonical spelling.
  workDir = realpathSync.native(
    mkdtempSync(path.join(tmpdir(), "tb-worktrees-")),
  );
  env = upgradeEnv(workDir);
  packed = await packedTarball(workDir);
  published = await publishedTarball(workDir, "0.0.9");
});

after(() => {
  if (workDir === "") return;
  // Windows can keep a stopped command's folder busy for a moment.
  rmSync(workDir, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  });
});

const setup = (dir: string) => upgradeSetup(dir, env);

const gate = (dir: string) => upgradeGate(dir, env);

void test(
  "packed upgrade: shared worktrees retain the newest installed bytes in both version orders",
  { timeout: 300_000 },
  async () => {
    for (const currentFirst of [false, true]) {
      const dir = await upgradeProject(
        workDir,
        currentFirst ? "current-first" : "published-first",
        env,
      );
      await installUpgradePackage(dir, currentFirst ? packed : published, env);
      const firstSetup = await setup(dir);
      assert.equal(firstSetup.code, 0, describe(firstSetup));
      for (const args of [
        ["switch", "-c", "fixture/setup"],
        ["add", "-A"],
        ["commit", "-qm", "chore: set up upgrade fixture"],
      ]) {
        const git = await runStep(
          `${path.basename(dir)}: git ${args[0] ?? ""}`,
          "git",
          args,
          { cwd: dir, env },
        );
        assert.equal(git.code, 0, describe(git));
      }
      const linked = path.join(
        workDir,
        currentFirst ? "linked-published" : "linked-current",
      );
      const worktree = await runStep(
        `${path.basename(dir)}: git worktree add`,
        "git",
        ["worktree", "add", "-b", "fixture/linked", linked],
        { cwd: dir, env },
      );
      assert.equal(worktree.code, 0, describe(worktree));
      await installUpgradePackage(
        linked,
        currentFirst ? published : packed,
        env,
      );
      const secondSetup = await setup(linked);
      const primaryAgents = readFileSync(path.join(dir, "AGENTS.md"), "utf8");
      const linkedAgents = readFileSync(path.join(linked, "AGENTS.md"), "utf8");
      if (currentFirst) {
        // 0.0.9 never wrote this release's AGENTS.md block, so to its setup
        // the block is a hand edit: left alone and reported, never replaced
        // with its own older block.
        assert.equal(secondSetup.code, 1, describe(secondSetup));
        assert.match(
          secondSetup.stderr,
          /AGENTS\.md's temple-bar block has been edited/,
        );
        assert.equal(
          linkedAgents,
          primaryAgents,
          "an older setup keeps the newer block",
        );
      } else {
        // This release recognizes the block 0.0.9 wrote and replaces it.
        assert.equal(secondSetup.code, 0, describe(secondSetup));
        assert.ok(
          !primaryAgents.includes(templeBarBlock()),
          "0.0.9 wrote an earlier block, so the upgrade is a real replacement",
        );
        assert.ok(
          linkedAgents.includes(templeBarBlock()),
          "the linked worktree holds this release's block",
        );
      }
      // Hooks are shared by every worktree, so the primary runs the newest
      // shims in either order. Workflows are each checkout's own files, as
      // its own setup wrote them: 0.0.9's in a primary 0.0.9 set up.
      assertCurrentShims(dir);
      assertWorkflows(dir, currentFirst ? undefined : "0.0.9");
      if (!currentFirst) assertWorkflows(linked);
      const primaryGate = await gate(dir);
      const linkedGate = await gate(linked);
      assert.equal(primaryGate.code, 0, describe(primaryGate));
      if (currentFirst) {
        // 0.0.9's gate in the linked worktree sees a block it never writes.
        assert.notEqual(linkedGate.code, 0, describe(linkedGate));
        assert.match(
          linkedGate.stderr,
          /AGENTS\.md's temple-bar block differs from the one this temple-bar version writes/,
        );
      } else {
        assert.equal(linkedGate.code, 0, describe(linkedGate));
      }

      const hooks = path.join(dir, ".git/hooks");
      const marker = path.join(hooks, INSTALLED_CHECKOUT_FILE);
      const writer = readFileSync(marker, "utf8");
      const unrecognized = `${INSTALLED_SHIMS["pre-commit"] ?? ""}# a future or edited template\n`;
      writeFileSync(path.join(hooks, "pre-commit"), unrecognized);
      for (const checkout of [dir, linked]) {
        const retained = await runStep(
          `${path.basename(checkout)}: hook install over an unknown hook`,
          "pnpm",
          ["exec", "temple-bar", "hook", "install"],
          { cwd: checkout, env },
        );
        assert.equal(retained.code, 0, describe(retained));
        assert.equal(
          readFileSync(path.join(hooks, "pre-commit"), "utf8"),
          unrecognized,
          "neither installer downgrades unknown marked shared content",
        );
        assert.equal(
          readFileSync(marker, "utf8"),
          writer,
          "unknown shared bytes never transfer writer ownership",
        );
      }
      const immutableOld = await gate(currentFirst ? linked : dir);
      assert.notEqual(immutableOld.code, 0, describe(immutableOld));
      assert.match(
        immutableOld.stderr,
        /the pre-commit hook differs from the one temple-bar installs/,
      );
      writeFileSync(
        path.join(hooks, "pre-commit"),
        INSTALLED_SHIMS["pre-commit"] ?? "",
      );
      const newCheckout = currentFirst ? dir : linked;
      const writerInstall = await runStep(
        `${path.basename(newCheckout)}: hook install`,
        "pnpm",
        ["exec", "temple-bar", "hook", "install"],
        { cwd: newCheckout, env },
      );
      assert.equal(writerInstall.code, 0, describe(writerInstall));
      rmSync(path.join(newCheckout, "node_modules"), {
        recursive: true,
        force: true,
      });
      const fallbackCheckout = currentFirst ? linked : dir;
      const allowed = await runStep(
        `${path.basename(fallbackCheckout)}: git commit with one install left`,
        "git",
        [
          "commit",
          "--allow-empty",
          "-m",
          "chore: exercise remaining installed runtime",
        ],
        { cwd: fallbackCheckout, env },
      );
      assert.equal(allowed.code, 0, describe(allowed));
      for (const [name, content] of Object.entries(INSTALLED_SHIMS))
        assert.equal(
          readFileSync(path.join(hooks, name), "utf8"),
          content,
          "writer disappearance does not roll back shared shims",
        );
      rmSync(path.join(fallbackCheckout, "node_modules"), {
        recursive: true,
        force: true,
      });
      const closed = await runStep(
        `${path.basename(fallbackCheckout)}: git commit with no install left`,
        "git",
        ["commit", "--allow-empty", "-m", "chore: runtime no longer available"],
        { cwd: fallbackCheckout, env },
      );
      assert.notEqual(closed.code, 0, describe(closed));
      assert.match(
        closed.stderr,
        /temple-bar is not installed in any checkout of this repo/,
      );
    }
  },
);
