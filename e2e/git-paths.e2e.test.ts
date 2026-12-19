// Names git would quote in a line-by-line listing (non-ASCII, a tab, a line
// break), through the packed package with real pnpm and real git: only
// GitHub is faked. The gate must check such a file like any other, and merge
// must see an AGENTS.md below such a folder. A reader that took git's quoted
// form for the name would find no file there and pass without a word.

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import { DEFAULT_MAX_FILE_LINES } from "../packages/temple-bar/src/config/project-config.ts";
import {
  startPackedLauncher,
  type PackedLauncher,
} from "./support/launcher.ts";
import {
  pullRequestEnv,
  startMergeProject,
  succeed,
  type MergeProject,
} from "./support/merge-github.ts";
import { describe, run } from "./support/run.ts";

// Windows can't hold a tab or a line break in a file name.
const NAMES = [
  "caf\u00e9",
  ...(process.platform === "win32" ? [] : ["tab\there", "two\nlines"]),
];

let launcher: PackedLauncher | undefined;
let project: MergeProject | undefined;

before(async () => {
  launcher = await startPackedLauncher("temple-bar-git-paths-");
  project = await startMergeProject(launcher);
});

after(async () => {
  await launcher?.close();
});

function inProject(): MergeProject {
  assert.ok(project, "the workspace was not set up");
  return project;
}

function folder(): string {
  assert.ok(launcher, "the launcher did not start");
  return launcher.folder;
}

function git(args: readonly string[], cwd: string): Promise<string> {
  return succeed("git", args, { ...inProject(), cwd });
}

/** A new branch in its own worktree, cut from the default branch; the
 * post-checkout hook installs it. */
async function branchWorktree(name: string): Promise<string> {
  const worktree = path.join(folder(), `wt-${name}`);
  await git(
    ["worktree", "add", "-q", "-b", `feat/${name}`, worktree, "main"],
    inProject().cwd,
  );
  return worktree;
}

/** Writes `content` to every path in `files` and stages them all. */
async function track(
  worktree: string,
  files: readonly string[],
  content: string,
): Promise<void> {
  for (const file of files) {
    const target = path.join(worktree, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content);
  }
  await git(["add", "-A"], worktree);
}

void test(
  "packed gate: a tracked Markdown file whose name git would quote fails the length cap, and the link check, by its own name",
  { timeout: 600_000 },
  async () => {
    const worktree = await branchWorktree("names");
    const gate = () =>
      run("pnpm", ["gate"], { cwd: worktree, env: inProject().env });
    const files = NAMES.map((name) => `docs/${name}.md`);

    const lines = DEFAULT_MAX_FILE_LINES + 1;
    await track(worktree, files, "line\n".repeat(lines));
    const long = await gate();
    assert.equal(long.code, 1, describe(long));
    assert.ok(
      long.stderr.includes(
        `gate: ${String(files.length)} file(s) exceed the ${String(DEFAULT_MAX_FILE_LINES)}-line cap:\n`,
      ),
      describe(long),
    );
    for (const file of files) {
      assert.ok(
        long.stderr.includes(`  ${file}: ${String(lines)} lines\n`),
        `${JSON.stringify(file)}\n${describe(long)}`,
      );
    }
    assert.match(long.stderr, /^gate: failed: file-length cap$/m);

    await track(worktree, files, "# Short\n\n[gone](gone.md)\n");
    const broken = await gate();
    assert.equal(broken.code, 1, describe(broken));
    assert.ok(
      broken.stderr.includes(
        `gate: ${String(files.length)} local link(s) name nothing in the repo:\n`,
      ),
      describe(broken),
    );
    for (const file of files) {
      assert.ok(
        broken.stderr.includes(`  ${file}:3: link gone.md\n`),
        `${JSON.stringify(file)}\n${describe(broken)}`,
      );
    }
    assert.match(broken.stderr, /^gate: failed: local links$/m);

    // The control: the same names, short and with a link that resolves.
    await track(worktree, files, "# Short\n\n[rules](../AGENTS.md)\n");
    const fine = await gate();
    assert.equal(fine.code, 0, describe(fine));
  },
);

void test(
  "packed merge: an AGENTS.md below a folder whose name git would quote needs the maintainer's yes",
  { timeout: 600_000 },
  async () => {
    const worktree = await branchWorktree("rules");
    const files = NAMES.map((name) => `docs/${name}/AGENTS.md`);
    await track(worktree, files, "# Rules\n");
    await git(["commit", "-q", "-m", "docs: add rules"], worktree);
    await succeed("pnpm", ["ready"], { ...inProject(), cwd: worktree });
    await git(["push", "-q", "-u", "origin", "feat/rules"], worktree);

    const merge = await run(
      "pnpm",
      ["merge", "11"],
      pullRequestEnv(inProject(), folder(), {
        number: 11,
        branch: "feat/rules",
        title: "docs: add rules",
      }),
    );
    assert.equal(merge.code, 1, describe(merge));
    assert.ok(
      merge.stderr.includes(
        `merge: refused: this pull request needs the maintainer's yes: changes ${files.join(", ")}. `,
      ),
      describe(merge),
    );
  },
);
