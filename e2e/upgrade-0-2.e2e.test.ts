// Real upgrades from the published 0.2.1 and 0.3.0 to the packed package: the
// AGENTS.md block each wrote is recognised and replaced, and the project's own
// text around it survives byte for byte. One file, so both share one packing
// of this checkout.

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

import { templeBarBlock } from "../packages/temple-bar/src/init/agents-template.ts";
import { AGENTS_BLOCK_0_2_1 } from "../packages/temple-bar/src/init/testing/agents-block-0-2-1.ts";
import { AGENTS_BLOCK_0_3_0 } from "../packages/temple-bar/src/init/testing/agents-block-0-3-0.ts";
import { describe } from "./support/run.ts";
import {
  installUpgradePackage,
  packedTarball,
  publishedTarball,
  upgradeEnv,
  upgradeSetup,
  upgradeProject,
} from "./support/upgrade.ts";

let workDir = "";
let env: NodeJS.ProcessEnv;
let packed = "";

before(async () => {
  // Git expands Windows short temp paths before the post-checkout install.
  // Later pnpm commands and their caches must use the same canonical spelling.
  workDir = realpathSync.native(
    mkdtempSync(path.join(tmpdir(), "temple-bar-upgrade-0-2-")),
  );
  env = upgradeEnv(workDir);
  packed = await packedTarball(workDir);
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

for (const [release, block] of [
  ["0.2.1", AGENTS_BLOCK_0_2_1],
  ["0.3.0", AGENTS_BLOCK_0_3_0],
] as const) {
  void test(
    `packed upgrade: a ${release} block with the project's text above and below is replaced, the text kept, and a rerun changes nothing`,
    { timeout: 300_000 },
    async () => {
      const dir = await upgradeProject(workDir, `from-${release}`, env);
      const published = await publishedTarball(workDir, release);
      await installUpgradePackage(dir, published, env);
      const original = await setup(dir);
      assert.equal(original.code, 0, describe(original));
      const agentsPath = path.join(dir, "AGENTS.md");
      assert.ok(
        readFileSync(agentsPath, "utf8").endsWith(block),
        `the published ${release} writes the block the fixture holds`,
      );
      const above = "# Agent directives\n\nOur own rule, first.\n\n";
      const below = "\n## Our own section\n\nKept, with a trailing space. \n";
      writeFileSync(agentsPath, `${above}${block}${below}`);

      await installUpgradePackage(dir, packed, env);
      const upgraded = await setup(dir);
      assert.equal(upgraded.code, 0, describe(upgraded));
      const content = readFileSync(agentsPath, "utf8");
      assert.notEqual(templeBarBlock(), block);
      assert.equal(
        content,
        `${above}${templeBarBlock()}${below}`,
        "the block is replaced and the project's text kept byte for byte",
      );

      const again = await setup(dir);
      assert.equal(again.code, 0, describe(again));
      assert.doesNotMatch(again.stdout, /Wrote |Updated |written:/);
      assert.equal(readFileSync(agentsPath, "utf8"), content);
    },
  );
}
