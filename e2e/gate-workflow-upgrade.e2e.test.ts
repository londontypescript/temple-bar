// A real upgrade from the published 0.3.0 to the packed package: the gate
// workflow 0.3.0 wrote, which had no time limit, is recognised and replaced,
// an edited copy is left to its project, and a second run writes nothing.

import assert from "node:assert/strict";
import {
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import {
  GATE_WORKFLOW_PATH,
  gateWorkflow,
} from "../packages/temple-bar/src/init/workflows.ts";
import { outputFromRelease } from "../packages/temple-bar/src/testing/published-output.ts";
import { describe, run } from "./support/run.ts";
import {
  installUpgradePackage,
  packedTarball,
  publishedTarball,
  upgradeEnv,
  upgradeProject,
} from "./support/upgrade.ts";

const published = outputFromRelease(GATE_WORKFLOW_PATH, "0.3.0");

let workDir = "";
let env: NodeJS.ProcessEnv;
let dir = "";
let gatePath = "";

// One project for all three tests, since installing it is the slow part.
// Each test writes the gate workflow it starts from, so none depends on
// another having run.
before(
  async () => {
    // Git expands Windows short temp paths before the post-checkout install.
    // Later pnpm commands and their caches must use the same canonical
    // spelling.
    workDir = realpathSync.native(
      mkdtempSync(path.join(tmpdir(), "temple-bar-upgrade-gate-")),
    );
    // The fake `gh` answers for GitHub. The project's remote is an SSH
    // address, so git itself is kept from connecting too.
    env = { ...upgradeEnv(workDir), GIT_SSH_COMMAND: "false" };
    const packed = await packedTarball(workDir);
    dir = await upgradeProject(workDir, "from-0-3-0", env);
    gatePath = path.join(dir, GATE_WORKFLOW_PATH);
    await installUpgradePackage(
      dir,
      await publishedTarball(workDir, "0.3.0"),
      env,
    );
    const original = await setup();
    assert.equal(original.code, 0, describe(original));
    assert.equal(
      readFileSync(gatePath, "utf8"),
      published,
      "the published 0.3.0 writes the gate workflow the fixture holds",
    );
    await installUpgradePackage(dir, packed, env);
  },
  { timeout: 300_000 },
);

after(() => {
  if (workDir !== "") rmSync(workDir, { recursive: true, force: true });
});

async function setup() {
  return run("pnpm", ["exec", "temple-bar", "init"], { cwd: dir, env });
}

/** Every file setup could write, with its bytes and when it was written, so
 * a rewrite of the same bytes shows too. Git's own data is left out, since
 * reading a repository can refresh it, but not its hooks and config. */
function written(): Record<string, string> {
  const files: Record<string, string> = {};
  const add = (file: string): void => {
    const { mtimeNs } = lstatSync(file, { bigint: true });
    files[path.relative(dir, file)] =
      `${String(mtimeNs)} ${readFileSync(file, "utf8")}`;
  };
  const walk = (folder: string): void => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name);
      if (entry.name === "node_modules" || entry.name === ".git") continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) add(full);
    }
  };
  walk(dir);
  walk(path.join(dir, ".git/hooks"));
  add(path.join(dir, ".git/config"));
  return files;
}

void test(
  "packed upgrade: the exact gate workflow 0.3.0 published is replaced by the one with a time limit",
  { timeout: 300_000 },
  async () => {
    writeFileSync(gatePath, published);
    const upgraded = await setup();
    assert.equal(upgraded.code, 0, describe(upgraded));
    assert.match(
      upgraded.stdout,
      /Updated the gate workflow.*recognized an earlier temple-bar release/,
    );
    const content = readFileSync(gatePath, "utf8");
    assert.equal(content, gateWorkflow());
    assert.match(content, /^ {4}timeout-minutes: 30$/m);
  },
);

void test(
  "packed upgrade: an edited 0.3.0 gate workflow is left untouched, and setup fails naming it",
  { timeout: 300_000 },
  async () => {
    // The edit a project wanting its own limit would have made.
    const edited = published.replace(
      "    runs-on: ubuntu-latest\n",
      "    runs-on: ubuntu-latest\n    timeout-minutes: 20\n",
    );
    assert.notEqual(edited, published);
    writeFileSync(gatePath, edited);
    const refused = await setup();
    assert.equal(refused.code, 1, describe(refused));
    assert.ok(
      refused.stderr.includes(`${GATE_WORKFLOW_PATH} differs`),
      describe(refused),
    );
    assert.equal(readFileSync(gatePath, "utf8"), edited);
  },
);

void test(
  "packed upgrade: a second run after the 0.3.0 gate workflow is replaced writes nothing",
  { timeout: 300_000 },
  async () => {
    writeFileSync(gatePath, published);
    const first = await setup();
    assert.equal(first.code, 0, describe(first));
    const settled = written();
    assert.ok(path.normalize(GATE_WORKFLOW_PATH) in settled);
    const again = await setup();
    assert.equal(again.code, 0, describe(again));
    assert.doesNotMatch(again.stdout, /Wrote |Updated |written:/);
    assert.deepEqual(written(), settled);
  },
);
