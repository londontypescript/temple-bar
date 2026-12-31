// `ready` against a real repository where a local replacement ref (`git
// replace`) makes an oversized change look small. The ref stays on this
// machine, so the push would carry the oversized change: ready has to
// measure that one. Only the gate is a stand-in, since its result isn't what
// is tested here, and nothing contacts GitHub.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  alignWithOrigin,
  createHookFixture,
  runGit,
} from "../hooks/testing/repo-fixture.ts";
import { createFsSeam } from "../seams/fs.ts";
import { createGitSeam } from "../seams/git.ts";
import { createFakeContext, createFakeWriter } from "../testing/fakes.ts";
import { createReadyCommand } from "./command.ts";

// Plain Git must follow the ref, whatever the machine running this has set.
delete process.env.GIT_NO_REPLACE_OBJECTS;
delete process.env.GIT_REPLACE_REF_BASE;

void test("ready: an oversized change hidden by a replacement ref still gets the size warning", async () => {
  const fixture = createHookFixture();
  try {
    const { repoDir } = fixture;
    const git = (...args: string[]): string => {
      const result = runGit(repoDir, args);
      assert.equal(result.code, 0, result.stderr);
      return result.stdout.trim();
    };
    alignWithOrigin(fixture);
    // The fixture's stand-in for an installed temple-bar isn't the change.
    fixture.removeBin();
    git("checkout", "-q", "-b", "feature");
    writeFileSync(path.join(repoDir, "big.ts"), "export {};\n".repeat(600));
    git("add", "big.ts");
    git("commit", "-q", "-m", "feat: add a big file");
    const small = path.join(fixture.root, "small.ts");
    writeFileSync(small, "export {};\n");
    git(
      "replace",
      git("rev-parse", "HEAD:big.ts"),
      git("hash-object", "-w", small),
    );
    assert.equal(
      git("diff", "--numstat", "origin/main...HEAD"),
      "1\t0\tbig.ts",
      "plain Git sees one line instead of 600",
    );
    const stdout = createFakeWriter();
    const stderr = createFakeWriter();

    const code = await createReadyCommand(() => Promise.resolve(0)).run(
      [],
      createFakeContext({
        git: createGitSeam(),
        fs: createFsSeam(),
        stdout,
        stderr,
        cwd: repoDir,
      }),
    );

    assert.equal(code, 0, stderr.lines.join(""));
    assert.match(stdout.lines.join(""), /is marked ready to push/);
    assert.match(
      stderr.lines.join(""),
      /600 lines of source changed, limit 500/,
    );
  } finally {
    fixture.cleanup();
  }
});
