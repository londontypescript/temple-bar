import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createGitSeam } from "./git.ts";

function makeTempRepo(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-git-seam-"));
  execFileSync("git", ["init", "--initial-branch=main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], {
    cwd: dir,
  });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  return dir;
}

void test("git seam: a successful command returns exit code 0 and stdout", async () => {
  const dir = makeTempRepo();
  try {
    const git = createGitSeam();
    const result = await git.run(["rev-parse", "--is-inside-work-tree"], dir);
    assert.equal(result.code, 0);
    assert.equal(result.stdout.trim(), "true");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("git seam: a failing command returns a non-zero exit code and stderr, and never throws", async () => {
  const dir = makeTempRepo();
  try {
    const git = createGitSeam();
    const result = await git.run(["show", "does-not-exist"], dir);
    assert.notEqual(result.code, 0);
    assert.notEqual(result.code, null);
    assert.match(result.stderr, /does-not-exist/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("git seam: `input` reaches git's stdin", async () => {
  const dir = makeTempRepo();
  try {
    const git = createGitSeam();
    const result = await git.run(["hash-object", "--stdin"], dir, "hello\n");
    assert.equal(result.code, 0);
    // The id git gives the blob "hello\n" in every repository.
    assert.equal(
      result.stdout.trim(),
      "ce013625030ba8dba906f756967f9e9ca394464a",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("git seam: a replacement ref is ignored, so the stored content is read", async () => {
  // Plain Git must follow the ref, whatever the machine running this has set.
  delete process.env.GIT_NO_REPLACE_OBJECTS;
  delete process.env.GIT_REPLACE_REF_BASE;
  const dir = makeTempRepo();
  const plainGit = (...args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  try {
    writeFileSync(path.join(dir, "stored"), "stored\n");
    writeFileSync(path.join(dir, "stand-in"), "stand-in\n");
    const stored = plainGit("hash-object", "-w", "stored");
    plainGit("replace", stored, plainGit("hash-object", "-w", "stand-in"));
    assert.equal(
      plainGit("cat-file", "blob", stored),
      "stand-in",
      "plain Git follows the replacement ref",
    );

    const result = await createGitSeam().run(["cat-file", "blob", stored], dir);

    assert.equal(result.stdout, "stored\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("git seam: the setting wins over an inherited value in any case, and the caller's env is left alone", async () => {
  const dir = makeTempRepo();
  try {
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GIT_NO_REPLACE_OBJECTS: "inherited",
      Git_No_Replace_Objects: "other case",
    };

    // An alias starting with `!` runs a command in Git's own environment.
    const result = await createGitSeam(env).run(
      ["-c", "alias.show-env=!env", "show-env"],
      dir,
    );

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(
      result.stdout
        .split(/\r?\n/)
        .filter((line) => /^git_no_replace_objects=/i.test(line)),
      ["GIT_NO_REPLACE_OBJECTS=1"],
    );
    // Only this variable is compared: a failure prints what it compares, and
    // the rest of the environment can hold secrets.
    assert.deepEqual(
      Object.entries(env).filter(([name]) =>
        /^git_no_replace_objects$/i.test(name),
      ),
      [
        ["GIT_NO_REPLACE_OBJECTS", "inherited"],
        ["Git_No_Replace_Objects", "other case"],
      ],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
