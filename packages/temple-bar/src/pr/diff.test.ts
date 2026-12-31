import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createGitSeam } from "../seams/git.ts";
import { createFakeContext, createFakeGit } from "../testing/fakes.ts";
import { commitFiles, type RepoFile } from "../testing/git-commits.ts";
import { initTestRepo } from "../testing/git-repo.ts";
import {
  isTestPath,
  measureDiff,
  parseNumstat,
  parsePureRenames,
} from "./diff.ts";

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

const HASH_A = "a".repeat(40);
const HASH_B = "b".repeat(40);

void test("parsePureRenames gives the renames whose content hashes match, by whole names", () => {
  const output = [
    // A score below 100 with equal hashes, or the reverse, changes nothing.
    `:100644 100644 ${HASH_A} ${HASH_A} R090\0old\tname.png\0new\tname\n.png\0`,
    `:100644 100644 ${HASH_A} ${HASH_B} R100\0before.png\0edited.png\0`,
    `:100644 100755 ${HASH_A} ${HASH_A} M\0mode.sh\0`,
    `:100644 100755 ${HASH_A} ${HASH_A} R100\0:old\0:moved.png\0`,
  ].join("");
  assert.deepEqual(
    [...parsePureRenames(output)],
    ["new\tname\n.png", ":moved.png"],
  );
});

/** Sizes the change from `before` to `after`, as real git reports it. The
 * commits are never checked out: Windows can't hold a tab in a file name.
 * `look` can check first what git makes of the two commits. */
async function sizeBetween(
  before: Readonly<Record<string, RepoFile>>,
  after: Readonly<Record<string, RepoFile>>,
  look?: (dir: string, base: string, head: string) => void,
) {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-diff-"));
  try {
    initTestRepo(dir);
    const base = commitFiles(dir, before);
    const head = commitFiles(dir, after, base);
    look?.(dir, base, head);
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

/** 16,384 bytes with a NUL in each 16, so git reads the file as binary. */
const BINARY = Buffer.from(
  Array.from({ length: 1024 }, (_, i) => `${String(i).padStart(15)}\0`).join(
    "",
  ),
);
/** One byte changed. */
const EDITED = Buffer.from(BINARY);
EDITED[8000] = 1;
/** The halves swapped. Git's similarity score compares 64-byte pieces
 * whatever their order, so it doesn't notice. */
const SWAPPED = Buffer.concat([
  BINARY.subarray(8192),
  BINARY.subarray(0, 8192),
]);

for (const [what, bytes, status, filesTouched] of [
  ["that only moved as none", BINARY, /^R100$/, 0],
  ["renamed and edited as one file", EDITED, /^R0\d\d$/, 1],
  ["edited but scored 100% as one file", SWAPPED, /^R100$/, 1],
] as const) {
  void test(`measureDiff counts a binary file ${what}`, async () => {
    const [from, to] = ["old\tname\n.png", "new\tname\n.png"];
    const size = await sizeBetween(
      { [from]: { bytes: BINARY } },
      { [to]: { bytes } },
      (dir, base, head) => {
        const [found = "", ...names] = execFileSync(
          "git",
          ["diff", "--name-status", "-z", "--find-renames", base, head],
          { cwd: dir, encoding: "utf8" },
        ).split("\0");
        assert.match(found, status, "git reports the file as a rename");
        assert.deepEqual(names, [from, to, ""]);
      },
    );
    assert.deepEqual(size, { sourceLines: 0, testLines: 0, filesTouched });
  });
}

void test("measureDiff counts a new mode alone as a file touched, but not with a rename", async () => {
  const text = "echo hello\n";
  assert.deepEqual(
    await sizeBetween(
      { "mode.sh": text, "old.sh": `${text}more\n` },
      {
        "mode.sh": { text, executable: true },
        "new.sh": { text: `${text}more\n`, executable: true },
      },
    ),
    { sourceLines: 0, testLines: 0, filesTouched: 1 },
  );
});

void test("measureDiff skips lockfiles, pure renames and linguist-generated files", async () => {
  const raw = `:100644 100644 ${HASH_A} ${HASH_A} R100\0old.ts\0moved.ts\0`;
  const git = createFakeGit((args) =>
    args[0] === "diff"
      ? { code: 0, stdout: args.includes("--raw") ? raw : NUMSTAT, stderr: "" }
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
  // The hashes are asked for whole, over the same range.
  assert.deepEqual(git.calls[1]?.args, [
    "diff",
    "--raw",
    "-z",
    "--no-abbrev",
    "--find-renames",
    "origin/main...HEAD",
    "--",
  ]);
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
