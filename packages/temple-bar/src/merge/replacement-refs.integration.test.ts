// `merge` against real repositories where a local replacement ref (`git
// replace`) makes an oversized change look small. The ref stays on this
// machine, so GitHub would merge the oversized change: merge has to measure
// that one. Only GitHub is faked.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

import { runMerge } from "./run.ts";
import {
  commitFile,
  context,
  deps,
  fakeGitHub,
  git,
  setUp,
} from "./testing/e2e-repos.ts";

// Plain Git must follow the ref, whatever the machine running this has set.
delete process.env.GIT_NO_REPLACE_OBJECTS;
delete process.env.GIT_REPLACE_REF_BASE;

void test("merge: an oversized change hidden by a replacement ref is still refused without a `One concern:` line", async (t) => {
  const setup = setUp(t);
  const { clone, origin, worktree } = setup;
  // Up to date with main, so the size is all merge has to say about it.
  git(worktree, "fetch", "origin");
  git(worktree, "merge", "--no-edit", "origin/main");
  commitFile(
    worktree,
    "big.ts",
    "export {};\n".repeat(600),
    "feat: add a big file",
  );
  git(worktree, "push", "origin", "feat/x");
  const small = path.join(path.dirname(clone), "small.ts");
  writeFileSync(small, "export {};\n");
  git(
    clone,
    "replace",
    git(worktree, "rev-parse", "HEAD:big.ts"),
    git(clone, "hash-object", "-w", small),
  );
  assert.equal(
    git(clone, "diff", "--numstat", "origin/main...feat/x"),
    "1\t0\tbig.ts\n1\t0\tx.ts",
    "plain Git sees one line of big.ts instead of 600",
  );
  const mainBefore = git(origin, "rev-parse", "refs/heads/main");
  const github = fakeGitHub(setup, { state: "open", body: "- add x" });
  const { ctx, stderr } = context(clone, github.gh);

  const code = await runMerge(ctx, deps, {
    prNumber: 7,
    maintainerApproved: false,
  });

  assert.equal(code, 1, "merge refuses");
  assert.match(
    stderr.lines.join(""),
    /merge: refused: pull request #7 is over the size limits \(601 lines of source changed, limit 500\) but its description has no `One concern:` line\./,
  );
  assert.equal(git(origin, "rev-parse", "refs/heads/main"), mainBefore);
});
