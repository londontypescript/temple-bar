import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createGitSeam } from "../seams/git.ts";
import { createFakeContext, createFakeGit } from "../testing/fakes.ts";
import { commitFiles } from "../testing/git-commits.ts";
import { initTestRepo } from "../testing/git-repo.ts";
import { isTestPath, measureDiff, parseNumstat } from "./diff.ts";

const NUMSTAT = [
  "10\t2\tsrc/a.ts\0",
  "2000\t0\tpnpm-lock.yaml\0",
  "0\t0\t\0old.ts\0moved.ts\0",
  "3\t1\t\0before.ts\0after.ts\0",
  "-\t-\timage.png\0",
  "40\t0\tdist/gen.js\0",
].join("");

void test("parseNumstat reads plain, renamed and binary entries", () => {
  assert.deepEqual(parseNumstat(NUMSTAT), [
    { path: "src/a.ts", lines: 12, renamed: false },
    { path: "pnpm-lock.yaml", lines: 2000, renamed: false },
    { path: "moved.ts", lines: 0, renamed: true },
    { path: "after.ts", lines: 4, renamed: true },
    { path: "image.png", lines: 0, renamed: false },
    { path: "dist/gen.js", lines: 40, renamed: false },
  ]);
});

void test("parseNumstat keeps every tab in a name, and the record after it", () => {
  const output = [
    "1\t0\t\tlead.ts\0",
    "2\t0\tpnpm-lock.yaml\tnotes.md\0",
    "3\t1\t\0old\tname.ts\0new\tname.ts\0",
    "4\t0\ttail.ts\t\0",
  ].join("");
  assert.deepEqual(parseNumstat(output), [
    { path: "\tlead.ts", lines: 1, renamed: false },
    { path: "pnpm-lock.yaml\tnotes.md", lines: 2, renamed: false },
    { path: "new\tname.ts", lines: 4, renamed: true },
    { path: "tail.ts\t", lines: 4, renamed: false },
  ]);
});

/** Sizes the change from `before` to `after`, as real git reports it. The
 * commits are never checked out: Windows can't hold a tab in a file name. */
async function sizeBetween(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
) {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-diff-"));
  try {
    initTestRepo(dir);
    const base = commitFiles(dir, before);
    const head = commitFiles(dir, after, base);
    const ctx = createFakeContext({ git: createGitSeam(), cwd: dir });
    return await measureDiff(ctx, base, head);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

void test("measureDiff counts a file whose name starts like a lockfile's and goes on after a tab", async () => {
  assert.deepEqual(
    await sizeBetween(
      { "a.ts": "a\n" },
      { "a.ts": "a\n", "pnpm-lock.yaml\tnotes.md": "1\n2\n3\n" },
    ),
    { sourceLines: 3, testLines: 0, filesTouched: 1 },
  );
});

void test("measureDiff counts a file whose name starts with a tab, and the files after it", async () => {
  // git lists the tab first, so the other two records follow it.
  assert.deepEqual(
    await sizeBetween(
      { "z.ts": "z\n" },
      {
        "\tlead.ts": "1\n",
        "b.ts": "1\n2\n",
        "c.test.ts": "1\n2\n3\n4\n",
        "z.ts": "z\n",
      },
    ),
    { sourceLines: 3, testLines: 4, filesTouched: 3 },
  );
});

void test("measureDiff counts an edited rename once, by a new name that holds a tab", async () => {
  const text = Array.from({ length: 20 }, (_, i) => `line ${String(i)}\n`);
  assert.deepEqual(
    await sizeBetween(
      { "old.ts": text.join("") },
      { "new\tname.test.ts": [...text, "one more\n"].join("") },
    ),
    { sourceLines: 0, testLines: 1, filesTouched: 1 },
  );
});

void test("measureDiff skips lockfiles, pure renames and linguist-generated files", async () => {
  const git = createFakeGit((args) =>
    args[0] === "diff"
      ? { code: 0, stdout: NUMSTAT, stderr: "" }
      : {
          code: 0,
          stdout:
            "dist/gen.js\0linguist-generated\0set\0src/a.ts\0linguist-generated\0unspecified\0",
          stderr: "",
        },
  );
  const size = await measureDiff(
    createFakeContext({ git }),
    "origin/main",
    "HEAD",
  );
  // src/a.ts (12) + after.ts (4) + image.png (0, still a file touched)
  assert.deepEqual(size, { sourceLines: 16, testLines: 0, filesTouched: 3 });
  assert.equal(git.calls[0]?.args.includes("origin/main...HEAD"), true);
});

void test("measureDiff fails loudly when git does, rather than measuring nothing", async () => {
  const git = createFakeGit(() => ({
    code: 128,
    stdout: "",
    stderr: "fatal: bad revision",
  }));
  await assert.rejects(
    measureDiff(createFakeContext({ git }), "nope", "HEAD"),
    /bad revision/,
  );
});

void test("isTestPath knows a test by its name, never by its folder", () => {
  for (const file of [
    "src/a.test.ts",
    "a.spec.js",
    "src/deep/b.test.tsx",
    "src/__tests__/helper.ts",
    "__tests__/x.js",
    "src/__snapshots__/a.test.ts.snap",
    "ui/view.snap",
  ]) {
    assert.equal(isTestPath(file), true, file);
  }
  // Code under fixtures/, test/ or testing/ is still code, so it can't
  // escape the source limit there; only a file's own name makes it a test.
  for (const file of [
    "src/a.ts",
    "fixtures/a.ts",
    "test/helpers.ts",
    "src/testing/world.ts",
    "src/latest.ts",
    "src/contest.ts",
    "src/a.test",
    "src/snap.ts",
    "src/__tests__x/a.ts",
  ]) {
    assert.equal(isTestPath(file), false, file);
  }
});

void test("measureDiff counts source and test lines apart, and files together", async () => {
  const numstat = [
    "10\t2\tsrc/a.ts\0",
    "30\t5\tsrc/a.test.ts\0",
    "7\t0\tsrc/__snapshots__/a.test.ts.snap\0",
    "4\t0\tfixtures/case.ts\0",
    // An edited rename counts as a test or not by its new name.
    "2\t1\t\0src/old.ts\0src/old.test.ts\0",
    "600\t0\tpackages/x/pnpm-lock.yaml\0",
  ].join("");
  const git = createFakeGit((args) => ({
    code: 0,
    stdout: args[0] === "diff" ? numstat : "",
    stderr: "",
  }));
  const size = await measureDiff(
    createFakeContext({ git }),
    "origin/main",
    "HEAD",
  );
  assert.deepEqual(size, { sourceLines: 16, testLines: 45, filesTouched: 5 });
});
