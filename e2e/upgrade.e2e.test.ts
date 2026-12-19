// Real upgrades from published releases to the packed package. GitHub is a
// fake throughout, so an outage or a slow answer from the real one can't fail
// them; what the gate does about an outage has its own test here.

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
import { JUDGE_WORKFLOW_PATH } from "../packages/temple-bar/src/judge/workflow.ts";
import { INSTALLED_CHECKOUT_FILE } from "../packages/temple-bar/src/hooks/shims.ts";
import { outputFromRelease } from "../packages/temple-bar/src/testing/published-output.ts";
import { describe, ends, StepTimedOut } from "./support/run.ts";
import { realLink } from "../packages/temple-bar/src/init/testing/write-target-repo.ts";
import { GATE_READS } from "./support/fake-github-fetch.ts";
import {
  assertCurrent,
  installUpgradePackage,
  packedTarball,
  publishedTarball,
  runStep,
  upgradeEnv,
  upgradeGate,
  upgradeSetup,
  upgradeProject,
  workflows,
} from "./support/upgrade.ts";

let workDir = "";
let env: NodeJS.ProcessEnv;
let packed = "";
let published = "";

before(async () => {
  // Git expands Windows short temp paths before the post-checkout install.
  // Later pnpm commands and their caches must use the same canonical spelling.
  workDir = realpathSync.native(
    mkdtempSync(path.join(tmpdir(), "temple-bar-upgrade-")),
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

// Makes the installed gate say its pid, then block before it has done
// anything, as a hung process would. Blocked, not asleep on a timer: nothing
// inside it can end it, and only a stop of the whole tree reaches it, since
// pnpm started it. It gives up after two minutes, should a stop regress.
const HANG = `"use strict";
const [, script = "", command] = process.argv;
if (/[\\\\/]dist[\\\\/]cli\\.js$/.test(script) && command === "gate") {
  require("node:fs").writeSync(2, "hung gate pid " + process.pid + "\\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);
}
`;

void test(
  "packed upgrade: exact published 0.0.9 setup upgrades through prepare and reruns unchanged",
  { timeout: 300_000 },
  async () => {
    const dir = await upgradeProject(workDir, "previous-release", env);
    await installUpgradePackage(dir, published, env);
    const original = await setup(dir);
    assert.equal(original.code, 0, describe(original));
    for (const [name] of Object.entries(INSTALLED_SHIMS))
      assert.equal(
        readFileSync(path.join(dir, ".git/hooks", name), "utf8"),
        outputFromRelease(`hooks/${name}`, "0.0.9"),
        "published setup writes the independently frozen published shim",
      );
    for (const workflow of workflows)
      assert.equal(
        readFileSync(path.join(dir, workflow.path), "utf8"),
        outputFromRelease(workflow.path, "0.0.9"),
      );
    const oldGate = await gate(dir);
    assert.equal(oldGate.code, 0, describe(oldGate));
    assert.match(oldGate.stdout, /passed +branch ruleset/);
    assert.deepEqual(oldGate.reads, GATE_READS);
    await installUpgradePackage(dir, packed, env);
    const upgraded = await setup(dir);
    assert.equal(upgraded.code, 0, describe(upgraded));
    assertCurrent(dir);
    const passing = await gate(dir);
    assert.equal(passing.code, 0, describe(passing));
    assert.match(passing.stdout, /passed +core setup/);
    assert.match(passing.stdout, /passed +gate and title workflows/);
    assert.match(passing.stdout, /passed +branch ruleset/);
    assert.deepEqual(passing.reads, GATE_READS);
    const again = await setup(dir);
    assert.equal(again.code, 0, describe(again));
    assert.doesNotMatch(again.stdout, /Wrote |Updated |written:/);
    assertCurrent(dir);
  },
);

void test(
  "packed upgrade: distinct published 0.0.8 hooks and 0.0.7 judge actually replace earlier output",
  { timeout: 300_000 },
  async () => {
    const dir = await upgradeProject(workDir, "distinct-history", env);
    await installUpgradePackage(dir, published, env);
    assert.equal((await setup(dir)).code, 0);
    for (const [name] of Object.entries(INSTALLED_SHIMS))
      writeFileSync(
        path.join(dir, ".git/hooks", name),
        outputFromRelease(`hooks/${name}`, "0.0.8"),
      );
    writeFileSync(
      path.join(dir, JUDGE_WORKFLOW_PATH),
      outputFromRelease(JUDGE_WORKFLOW_PATH, "0.0.7").replaceAll("\n", "\r\n"),
    );
    await installUpgradePackage(dir, packed, env);
    // The normal frozen install invokes prepare through the installed packed package.
    for (const [name, content] of Object.entries(INSTALLED_SHIMS))
      assert.equal(
        readFileSync(path.join(dir, ".git/hooks", name), "utf8"),
        content,
        `${name}: recognized old artifact was not upgraded during prepare`,
      );
    const upgraded = await setup(dir);
    assert.equal(upgraded.code, 0, describe(upgraded));
    assert.match(
      upgraded.stdout,
      /Updated the judge workflow.*recognized an earlier temple-bar release/,
    );
    assertCurrent(dir);
    const passing = await gate(dir);
    assert.equal(passing.code, 0, describe(passing));

    const hook = path.join(dir, ".git/hooks/pre-commit");
    const editedHook = `${outputFromRelease("hooks/pre-commit", "0.0.8")}# our edit\n`;
    const writer = readFileSync(
      path.join(dir, ".git/hooks", INSTALLED_CHECKOUT_FILE),
      "utf8",
    );
    writeFileSync(hook, editedHook);
    const retained = await runStep(
      "distinct-history: hook install over an edited hook",
      "pnpm",
      ["exec", "temple-bar", "hook", "install"],
      { cwd: dir, env },
    );
    assert.equal(retained.code, 0, describe(retained));
    assert.match(
      retained.stdout,
      /unrecognized temple-bar-marked shim retained/,
    );
    assert.equal(readFileSync(hook, "utf8"), editedHook);
    assert.equal(
      readFileSync(
        path.join(dir, ".git/hooks", INSTALLED_CHECKOUT_FILE),
        "utf8",
      ),
      writer,
    );
    const failed = await gate(dir);
    assert.notEqual(failed.code, 0, describe(failed));
    assert.match(
      failed.stderr,
      /the pre-commit hook differs from the one temple-bar installs/,
    );
    writeFileSync(hook, INSTALLED_SHIMS["pre-commit"] ?? "");

    for (const workflow of workflows)
      writeFileSync(
        path.join(dir, workflow.path),
        `${outputFromRelease(workflow.path, workflow.path === JUDGE_WORKFLOW_PATH ? "0.0.7" : "0.0.9")}# our edit\n`,
      );
    const refused = await setup(dir);
    assert.equal(refused.code, 1, describe(refused));
    for (const workflow of workflows) {
      assert.ok(
        refused.stderr.includes(`${workflow.path} differs`),
        describe(refused),
      );
      assert.match(
        readFileSync(path.join(dir, workflow.path), "utf8"),
        /# our edit\n$/,
      );
    }
    assert.match(refused.stderr, /judge\.yml.*setup cannot complete/);
    const changedGate = await gate(dir);
    assert.notEqual(changedGate.code, 0, describe(changedGate));
    assert.match(changedGate.stderr, /temple-bar-gate\.yml differs/);
    assert.match(changedGate.stderr, /temple-bar-pr-title\.yml differs/);

    const oldJudge = outputFromRelease(JUDGE_WORKFLOW_PATH, "0.0.7");
    const outsideJudge = path.join(workDir, "outside-old-judge");
    writeFileSync(outsideJudge, oldJudge);
    const judgePath = path.join(dir, JUDGE_WORKFLOW_PATH);
    rmSync(judgePath);
    realLink(outsideJudge, judgePath);
    const linkedJudge = await setup(dir);
    assert.equal(linkedJudge.code, 1, describe(linkedJudge));
    assert.match(
      linkedJudge.stderr,
      /temple-bar-judge\.yml is a symlink; left it alone/,
    );
    assert.equal(
      readFileSync(outsideJudge, "utf8"),
      oldJudge,
      "packed setup never upgrades through a linked historical workflow",
    );
  },
);

void test(
  "packed upgrade: an outage on GitHub fails both gates",
  { timeout: 300_000 },
  async () => {
    const dir = await upgradeProject(workDir, "outage", env);
    for (const release of [published, packed]) {
      await installUpgradePackage(dir, release, env);
      const ready = await setup(dir);
      assert.equal(ready.code, 0, describe(ready));
      const unread = await upgradeGate(dir, env, { outage: true });
      assert.equal(unread.code, 1, describe(unread));
      assert.ok(
        unread.stderr.includes(
          "gate: could not read the branch ruleset from GitHub: GitHub answered 503\n",
        ),
        describe(unread),
      );
      // The four checks read from GitHub, and nothing else.
      assert.ok(
        unread.stderr
          .trimEnd()
          .endsWith(
            "gate: failed: branch ruleset, judge ruleset, code scanning rule, gate and title checks rule",
          ),
        describe(unread),
      );
      assert.deepEqual(unread.reads, GATE_READS.slice(0, 1));
    }
  },
);

void test(
  "packed upgrade: a hung step is named and stopped with its tree",
  { timeout: 300_000 },
  async () => {
    const dir = await upgradeProject(workDir, "hung", env);
    await installUpgradePackage(dir, packed, env);
    const hang = path.join(workDir, "hang.cjs");
    writeFileSync(hang, HANG);
    const error = await runStep(
      "deliberate hang: gate",
      "pnpm",
      ["exec", "temple-bar", "gate"],
      {
        cwd: dir,
        env: {
          ...env,
          NODE_OPTIONS: `${env.NODE_OPTIONS ?? ""} --require "${hang.replaceAll("\\", "/")}"`,
        },
        deadline: 30_000,
      },
    ).then(
      (result) => assert.fail(`the hang ended: ${describe(result)}`),
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof StepTimedOut, String(error));
    // taskkill can fail because part of the tree ended by itself meanwhile:
    // whether the gate is gone, below, is what decides.
    assert.match(
      error.message,
      /^deliberate hang: gate: did not finish within 30 s; (sent SIGKILL to its process group|taskkill stopped its process tree|taskkill exited \d+)\.\ncommand: pnpm exec temple-bar gate\n/,
    );
    assert.match(error.message, /^elapsed: \d+(\.\d)? s$/m);
    const pid = Number(/^hung gate pid (\d+)$/m.exec(error.message)?.[1]);
    assert.ok(pid, `the output so far is quoted:\n${error.message}`);
    assert.ok(await ends(pid), "the hung gate is still running");
  },
);
