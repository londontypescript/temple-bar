// The end of `init`: whether GitHub protection is finished prints last,
// after the files and hooks. Unfinished goes to stderr and ends non-zero;
// pending ends 0 and says "Local setup is done" only when it is; finished
// says "temple-bar is set up." only when the local setup succeeded too. The
// next steps print whenever local setup succeeded and changed something.

import assert from "node:assert/strict";
import test from "node:test";

import { JUDGE_WORKFLOW_PATH } from "../judge/workflow.ts";
import { createInitCommand } from "./command.ts";
import { createFakeFs } from "../testing/fakes.ts";
import {
  makeFixture,
  noRulesetWorld,
  runInitFor,
  unchangedReport,
  worldGhFor,
} from "./testing/command-fixture.ts";
import {
  afterTsMergeWorld,
  finishedWorld,
} from "./testing/github-world-presets.ts";

const P1 =
  `The judge workflow (${JUDGE_WORKFLOW_PATH}) isn't on the default branch ` +
  'yet, so the judge\'s check, the "temple-bar gate" check and the ' +
  '"temple-bar pr-title" check aren\'t required yet: requiring a check ' +
  "that never runs would block every pull request. Merge setup's pull " +
  "request, then run `pnpm exec temple-bar init` again.";

const INVALID = { "/repo/package.json": "{ not json" };

void test("init verdict: unfinished goes to stderr as a list, later lines indented under their item, and ends non-zero", async () => {
  const fixture = makeFixture({ gh: worldGhFor(noRulesetWorld()) });
  const code = await runInitFor(fixture);
  assert.equal(code, 1);
  const stderr = fixture.stderr.lines.join("");
  assert.match(
    stderr,
    /GitHub protection isn't finished:\n- No terminal to ask in, so nothing was changed on GitHub\. .*\n {2}On GitHub, under Settings > Rules > Rulesets, add a ruleset targeting the default branch that:\n {4}- requires a pull request before merging/,
  );
  assert.match(
    fixture.stdout.lines.join(""),
    /Next: main now refuses direct commits/,
  );
});

void test("init verdict: pending with the local setup done ends 0, says so, and still gives the next steps", async () => {
  const fixture = makeFixture({ gh: worldGhFor(afterTsMergeWorld()) });
  const code = await runInitFor(fixture, ["--create-ruleset"]);
  assert.equal(code, 0, fixture.stderr.lines.join(""));
  const stdout = fixture.stdout.lines.join("");
  assert.match(stdout, /Required CodeQL's results in the `main` ruleset\.\n/);
  assert.ok(
    stdout.includes(
      `Local setup is done; GitHub protection isn't finished:\n- ${P1}\nNext: main now refuses direct commits`,
    ),
    stdout,
  );
  assert.doesNotMatch(stdout, /temple-bar is set up/);
  assert.equal(fixture.stderr.lines.join(""), "");
});

void test("init verdict: pending with a local part failed ends non-zero from that, without saying local setup is done", async () => {
  const fs = createFakeFs(INVALID);
  const fixture = makeFixture({ gh: worldGhFor(afterTsMergeWorld()), fs });
  const code = await runInitFor(fixture, ["--create-ruleset"]);
  assert.equal(code, 1);
  const stdout = fixture.stdout.lines.join("");
  assert.ok(
    stdout.includes(`\nGitHub protection isn't finished:\n- ${P1}\n`),
    stdout,
  );
  assert.doesNotMatch(stdout, /Local setup is done/);
  assert.doesNotMatch(stdout, /Next:/);
});

void test("init verdict: finished says so, and that temple-bar is set up only when the local setup succeeded", async () => {
  const finishedLine =
    "GitHub protection is finished: the rules GitHub enforces on the " +
    "default branch pass the gate's checks, and CodeQL has analysed it for " +
    "actions and javascript-typescript.\n";
  const good = makeFixture({ gh: worldGhFor(finishedWorld()) });
  assert.equal(await runInitFor(good), 0);
  assert.ok(
    good.stdout.lines
      .join("")
      .includes(`${finishedLine}temple-bar is set up.\n`),
  );

  const fs = createFakeFs(INVALID);
  const bad = makeFixture({ gh: worldGhFor(finishedWorld()), fs });
  assert.equal(await runInitFor(bad), 1);
  const stdout = bad.stdout.lines.join("");
  assert.ok(stdout.includes(finishedLine));
  assert.doesNotMatch(stdout, /temple-bar is set up/);
});

void test("init help: --create-ruleset never answers the bypass list question", () => {
  const command = createInitCommand({
    installHooks: () => Promise.resolve(unchangedReport),
  });
  assert.match(
    command.details ?? "",
    /--create-ruleset {8}The user already said yes to the rulesets,\n {26}CodeQL and Dependabot alerts\. Answers only\n {26}that question\.\n {26}It never answers the question about the\n {26}judge ruleset's bypass list\./,
  );
});
