// The packed gate in a pnpm workspace whose own scripts write files while it
// runs, with real pnpm, git and disk: an edit put back, an added file and a
// deleted one fail it, whole and by parts, and a part then leaves no report;
// build output that setup's .gitignore covers is no change, and the parts
// still verify.

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import {
  launch,
  makeProject,
  startPackedLauncher,
  type PackedLauncher,
} from "./support/launcher.ts";
import {
  describe,
  run,
  type RunOptions,
  type RunResult,
} from "./support/run.ts";
import {
  checkedWorkspace,
  packageManifest,
  PASSING_SCRIPTS,
} from "./support/workspace.ts";

const NOTES = "the notes\n";
const CHANGED =
  /^gate: the tree changed while the gate ran, so this result can't be trusted:\r?$/m;

/** What the root's lint script and one package's run, each in its own
 * folder. What it does is chosen per run, so no file has to be edited between
 * two runs of the gate. */
const WRITES_FILES = `import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";

const inRoot = process.env.npm_package_name === "workspace-root";
switch (process.env.WHILE_LINTING) {
  case "build":
    for (const folder of ["dist", "coverage"]) {
      mkdirSync(folder, { recursive: true });
      writeFileSync(folder + "/index.js", "built\\n");
    }
    writeFileSync("tsconfig.tsbuildinfo", "{}\\n");
    break;
  case "edit and put back":
    if (inRoot) {
      writeFileSync("notes.txt", "broken\\n");
      writeFileSync("notes.txt", ${JSON.stringify(NOTES)});
    }
    break;
  case "add":
    if (inRoot) writeFileSync("added.txt", "new\\n");
    break;
  case "delete":
    if (inRoot) rmSync("notes.txt");
    break;
  case "hide git":
    if (inRoot) renameSync(".git", process.env.HIDDEN_GIT);
    break;
}
`;

let launcher: PackedLauncher | undefined;
let project: RunOptions | undefined;

before(async () => {
  launcher = await startPackedLauncher("temple-bar-tree-guard-");
  const lint = (script: string) => ({ ...PASSING_SCRIPTS, lint: script });
  const options = await makeProject(launcher, "workspace", {
    ...checkedWorkspace(),
    "package.json": packageManifest(
      "workspace-root",
      lint("node writes-files.mjs"),
    ),
    "packages/a/package.json": packageManifest(
      "pkg-a",
      lint("node ../../writes-files.mjs"),
    ),
    "writes-files.mjs": WRITES_FILES,
    "notes.txt": NOTES,
  });
  const setup = await launch(launcher, options);
  assert.equal(setup.code, 0, describe(setup));
  // A local origin, so the ruleset checks never read GitHub's API.
  const origin = path.join(launcher.folder, "workspace-origin.git");
  for (const args of [
    ["clone", "-q", "--bare", options.cwd, origin],
    ["remote", "set-url", "origin", origin],
  ]) {
    const result = await run("git", args, options);
    assert.equal(result.code, 0, describe(result));
  }
  project = options;
});

after(async () => {
  await launcher?.close();
});

/** A path in the project. */
function file(relative: string): string {
  assert.ok(project, "the workspace was not set up");
  return path.join(project.cwd, ...relative.split("/"));
}

/** A path of the test's own, outside the project and its temp folders. */
function beside(name: string): string {
  assert.ok(launcher, "the packed launcher was not started");
  return path.join(launcher.folder, name);
}

/** Runs `pnpm gate <args>` in a GitHub Actions run, its lint scripts doing
 * `step`. */
function gate(step: string, args: readonly string[] = []): Promise<RunResult> {
  assert.ok(project, "the workspace was not set up");
  return run("pnpm", ["gate", ...args], {
    cwd: project.cwd,
    env: {
      ...project.env,
      GITHUB_ACTIONS: "true",
      GITHUB_REPOSITORY: "acme/widgets",
      GITHUB_RUN_ID: "4242",
      GITHUB_RUN_ATTEMPT: "1",
      WHILE_LINTING: step,
      HIDDEN_GIT: beside("hidden-git"),
    },
  });
}

/** Runs one part, its report going to `file` in `folder`. */
function part(step: string, name: string, report: string): Promise<RunResult> {
  return gate(step, ["--part", name, "--leg", "packed", "--report", report]);
}

void test(
  "tree guard: build output in the root and a package is no change, whole and by parts, and the parts verify",
  { timeout: 600_000 },
  async () => {
    const whole = await gate("build");
    assert.equal(whole.code, 0, describe(whole));
    assert.match(whole.stdout, /^gate: passed\r?$/m);
    for (const folder of ["", "packages/a/"]) {
      for (const output of [
        "dist/index.js",
        "coverage/index.js",
        "tsconfig.tsbuildinfo",
      ]) {
        assert.ok(existsSync(file(`${folder}${output}`)), folder + output);
      }
    }

    const reports = beside("reports");
    mkdirSync(reports);
    for (const [index, name] of [
      "repo",
      "root",
      "packages/a",
      "packages/b",
    ].entries()) {
      const report = path.join(reports, `${String(index)}.json`);
      const result = await part("build", name, report);
      assert.equal(result.code, 0, describe(result));
    }
    const verified = await gate("build", [
      ...["--verify-parts", reports],
      ...["--leg", "packed"],
    ]);
    assert.equal(verified.code, 0, describe(verified));
    assert.match(
      verified.stdout,
      /^gate: verified: 4 part\(s\) add up to the whole gate on leg packed\r?$/m,
    );
  },
);

void test(
  "tree guard: a file edited and put back fails the whole gate and a part, though every check passed",
  { timeout: 600_000 },
  async () => {
    const reports = beside("no-reports");
    mkdirSync(reports);
    const whole = await gate("edit and put back");
    const root = await part(
      "edit and put back",
      "root",
      path.join(reports, "root.json"),
    );
    assert.equal(readFileSync(file("notes.txt"), "utf8"), NOTES);
    for (const result of [whole, root]) {
      assert.equal(result.code, 1, describe(result));
      assert.match(result.stderr, CHANGED);
      assert.match(
        result.stderr,
        /^ {2}changed {2}"notes\.txt" \(mtime, ctime\)\r?$/m,
      );
      assert.match(result.stderr, /^gate: failed: unchanged tree\r?$/m);
      assert.doesNotMatch(result.stdout + result.stderr, /gate: passed/);
    }
    assert.deepEqual(readdirSync(reports), []);
  },
);

void test(
  "tree guard: a file added or deleted by a script that git doesn't ignore fails the gate, naming it",
  { timeout: 600_000 },
  async () => {
    try {
      const added = await gate("add");
      assert.equal(added.code, 1, describe(added));
      assert.match(added.stderr, CHANGED);
      assert.match(added.stderr, /^ {2}added {4}"added\.txt"\r?$/m);
      assert.match(added.stderr, /^gate: failed: unchanged tree\r?$/m);

      const deleted = await gate("delete");
      assert.equal(deleted.code, 1, describe(deleted));
      assert.match(deleted.stderr, CHANGED);
      assert.match(deleted.stderr, /^ {2}removed {2}"notes\.txt"\r?$/m);
      assert.match(deleted.stderr, /^gate: failed: unchanged tree\r?$/m);
    } finally {
      rmSync(file("added.txt"), { force: true });
      writeFileSync(file("notes.txt"), NOTES);
    }
  },
);

void test(
  "tree guard: a part after which git can't list the tree fails and leaves no report",
  { timeout: 600_000 },
  async () => {
    const reports = beside("unread-reports");
    mkdirSync(reports);
    let root: RunResult;
    try {
      root = await part("hide git", "root", path.join(reports, "root.json"));
    } finally {
      if (existsSync(beside("hidden-git"))) {
        renameSync(beside("hidden-git"), file(".git"));
      }
    }
    assert.equal(root.code, 1, describe(root));
    assert.match(
      root.stderr,
      /^gate: the tree could not be read again after the checks, .*\r?\n {2}git ls-files failed in .*not a git repository/m,
    );
    assert.match(root.stderr, /^gate: failed: unchanged tree\r?$/m);
    assert.doesNotMatch(root.stdout + root.stderr, /gate: passed/);
    assert.deepEqual(readdirSync(reports), []);
  },
);
