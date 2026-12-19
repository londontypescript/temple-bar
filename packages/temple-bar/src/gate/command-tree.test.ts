// The guard over the checked-out files, through the gate command in every
// mode: a file that changed while the gate ran fails the run whatever the
// checks said, a part then leaves no report, and the verifier accepts
// nothing. What counts as a change is in tree-guard.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import type { Context } from "../context.ts";
import type { FakeFs, FakeWriter } from "../testing/fakes.ts";
import {
  ACTIONS_ENV,
  createFakePartFiles,
  partArgs,
  REPORTS,
  runGate,
  withHead,
  type FakePartFiles,
} from "./testing/parts-fixture.ts";
import { edit, everyPartReported } from "./testing/verify-fixture.ts";
import {
  ALL_SCRIPTS,
  scriptRuns,
  workspace,
  type Workspace,
  type WorkspaceOptions,
} from "./testing/workspace-fixture.ts";

const EDITED = "packages/a/package.json";
const CHANGED =
  /^gate: the tree changed while the gate ran, so this result can't be trusted:$/m;
const UNREADABLE =
  /^gate: the tree could not be read again after the checks, so it may have changed while the gate ran and this result can't be trusted:$/m;

const WHOLE: readonly string[] = [];
const ROOT = partArgs("root", "root.json");
const VERIFY = ["--verify-parts", REPORTS, "--leg", "windows"];

/** The checkout, as something outside the gate can change it. */
interface Tree {
  readonly fs: FakeFs;
  /** git's list, less these. */
  readonly unlisted: Set<string>;
  /** git's list, plus these. */
  readonly untracked: Set<string>;
  /** git can't list anything any more. */
  gitFails: boolean;
}

function at(name: string): string {
  return path.join("/repo", ...name.split("/"));
}

function editAndPutBack({ fs }: Tree): void {
  const text = fs.files.get(at(EDITED)) ?? "";
  fs.files.set(at(EDITED), "broken\n");
  fs.files.set(at(EDITED), text);
}

interface Running {
  readonly ctx: Context;
  readonly tree: Tree;
  readonly proc: Workspace["proc"];
  readonly stdout: FakeWriter;
  readonly stderr: FakeWriter;
  /** How many snapshots were taken. */
  readonly snapshots: () => number;
}

/** A fake workspace in a GitHub Actions run; `during` runs as the first
 * script does. */
function checkout(
  during: (tree: Tree) => void,
  options: WorkspaceOptions = {},
): Running {
  let pending = true;
  const made = workspace({
    env: ACTIONS_ENV,
    ...options,
    exitCode(folder, script) {
      if (pending) {
        pending = false;
        during(tree);
      }
      return options.exitCode?.(folder, script) ?? 0;
    },
  });
  const tree: Tree = {
    fs: made.fs,
    unlisted: new Set(),
    untracked: new Set(),
    gitFails: false,
  };
  let snapshots = 0;
  const ctx = withHead({
    ...made.ctx,
    fs: {
      ...made.fs,
      stamp(entry) {
        snapshots += entry === at("package.json") ? 1 : 0;
        return made.fs.stamp(entry);
      },
    },
    git: {
      async run(args, cwd) {
        const result = await made.ctx.git.run(args, cwd);
        if (args[0] !== "ls-files") return result;
        if (tree.gitFails) {
          return { code: 128, stdout: "", stderr: "fatal: no repository" };
        }
        const names = result.stdout
          .split("\0")
          .filter((name) => name !== "" && !tree.unlisted.has(name));
        return {
          ...result,
          stdout: [...names, ...tree.untracked]
            .map((name) => `${name}\0`)
            .join(""),
        };
      },
    },
  });
  const { proc, stdout, stderr } = made;
  return { ctx, tree, proc, stdout, stderr, snapshots: () => snapshots };
}

/** Runs the gate over `checkout(during, options)`. */
async function gateWhile(
  during: (tree: Tree) => void,
  args = WHOLE,
  options: WorkspaceOptions = {},
) {
  const running = checkout(during, options);
  const files = createFakePartFiles();
  const code = await runGate(running.ctx, files, args);
  return {
    code,
    files,
    out: running.stdout.lines.join(""),
    err: running.stderr.lines.join(""),
    proc: running.proc,
    snapshots: running.snapshots(),
  };
}

/** Verifies a leg's reports, `spoil`ed first, with `during` run as the
 * verifier reads the last one: a snapshot any earlier would miss it. */
async function verifyWhile(
  during: (tree: Tree) => void,
  spoil: (files: FakePartFiles) => void = () => undefined,
) {
  const { files } = await everyPartReported();
  spoil(files);
  let unread = files.entries.size;
  const { ctx, tree, stdout, stderr } = checkout(() => undefined);
  const code = await runGate(
    ctx,
    {
      ...files,
      read(target) {
        unread -= 1;
        if (unread === 0) during(tree);
        return files.read(target);
      },
    },
    VERIFY,
  );
  return { code, out: stdout.lines.join(""), err: stderr.lines.join("") };
}

void test("gate tree: a file edited and put back fails a run whose checks all passed, naming it", async () => {
  const { code, out, err, snapshots } = await gateWhile(editAndPutBack);

  assert.equal(code, 1);
  assert.match(err, CHANGED);
  assert.match(
    err,
    /^ {2}changed {2}"packages\/a\/package\.json" \(mtime, ctime\)$/m,
  );
  assert.match(err, /^ {2}failed {3}unchanged tree \(1 path\(s\)\)$/m);
  assert.match(err, /^gate: failed: unchanged tree$/m);
  assert.doesNotMatch(out + err, /gate: passed/);
  assert.equal(snapshots, 2);
});

void test("gate tree: an added file, a deleted one, and one that vanished while git still lists it each fail", async () => {
  const cases: [(tree: Tree) => void, string][] = [
    [
      ({ fs, untracked }) => {
        fs.files.set(at("notes.txt"), "text\n");
        untracked.add("notes.txt");
      },
      'added    "notes.txt"',
    ],
    [
      ({ fs, unlisted }) => {
        fs.files.delete(at("data.json"));
        unlisted.add("data.json");
      },
      'removed  "data.json"',
    ],
    [({ fs }) => fs.files.delete(at("data.json")), 'removed  "data.json"'],
  ];
  for (const [during, line] of cases) {
    const { code, err } = await gateWhile(during, WHOLE, {
      extraTracked: ["data.json"],
    });
    assert.equal(code, 1, line);
    assert.ok(err.includes(`\n  ${line}\n`), err);
    assert.match(err, /^gate: failed: unchanged tree$/m);
  }
});

void test("gate tree: a failed check and the change are both reported, and a missing or empty script still exits 2", async () => {
  const { lint, ...withoutLint } = ALL_SCRIPTS;
  assert.ok(lint);
  const cases: [WorkspaceOptions, number, string][] = [
    [
      {
        exitCode: (folder, script) =>
          folder === "" && script === "test" ? 3 : 0,
      },
      1,
      "test",
    ],
    [{ rootScripts: withoutLint }, 2, "lint"],
    [{ rootScripts: { ...ALL_SCRIPTS, lint: "true" } }, 2, "lint"],
  ];
  for (const [options, expected, failed] of cases) {
    const { code, err } = await gateWhile(editAndPutBack, WHOLE, options);
    assert.equal(code, expected, err);
    assert.match(err, CHANGED);
    assert.ok(err.endsWith(`gate: failed: ${failed}, unchanged tree\n`), err);

    // The same for a part, which leaves no report whatever its checks said.
    const part = await gateWhile(editAndPutBack, ROOT, options);
    assert.equal(part.code, expected, part.err);
    assert.ok(
      part.err.endsWith(`gate: failed: ${failed}, unchanged tree\n`),
      part.err,
    );
    assert.deepEqual(part.files.written, []);
  }
});

void test("gate tree: a part whose checks passed fails and leaves no report when a file was edited and put back", async () => {
  const { code, out, err, files } = await gateWhile(editAndPutBack, ROOT);

  assert.equal(code, 1);
  assert.match(err, CHANGED);
  assert.match(err, /^gate: failed: unchanged tree$/m);
  assert.doesNotMatch(out + err, /gate: passed|'s report:/);
  assert.deepEqual(files.written, []);
});

void test("gate tree: the verifier accepts nothing when a file was edited and put back, and still lists the reports' problems", async () => {
  const sound = await verifyWhile(editAndPutBack);
  assert.equal(sound.code, 1);
  assert.match(sound.err, CHANGED);
  assert.doesNotMatch(sound.out, /all accepted|verified/);

  const stale = await verifyWhile(editAndPutBack, (files) => {
    edit(files, "root.json", (report) => {
      report.attempt = "0";
    });
  });
  assert.equal(stale.code, 1);
  assert.match(stale.err, CHANGED);
  assert.match(stale.err, /^ {2}mismatched: root\.json \(part root\): /m);
  // What to do about the reports stays the last thing said.
  assert.match(stale.err.trimEnd().split("\n").at(-1) ?? "", /Re-run all jobs/);
  assert.doesNotMatch(stale.out, /all accepted|verified/);
});

void test("gate tree: a tree that can't be read again fails every mode", async () => {
  const causes: [(tree: Tree) => void, RegExp][] = [
    [
      ({ fs }) =>
        fs.stampErrors.set(
          at(EDITED),
          Object.assign(new Error("denied"), { code: "EACCES" }),
        ),
      /^ {2}"packages\/a\/package\.json" \(EACCES\)$/m,
    ],
    [
      (tree) => {
        tree.gitFails = true;
      },
      /^ {2}git ls-files failed in "\/repo": "fatal: no repository"$/m,
    ],
  ];
  for (const [spoil, cause] of causes) {
    const part = await gateWhile(spoil, ROOT);
    const verifying = await verifyWhile(spoil);
    for (const { code, out, err } of [part, verifying]) {
      assert.equal(code, 1);
      assert.match(err, UNREADABLE);
      assert.match(err, cause);
      assert.doesNotMatch(out + err, /gate: passed|all accepted|verified/);
    }
    assert.deepEqual(part.files.written, []);
    assert.match(part.err, /^gate: failed: unchanged tree$/m);
  }
  const [unstamped] = causes;
  assert.ok(unstamped);
  const whole = await gateWhile(unstamped[0]);
  assert.equal(whole.code, 1);
  assert.match(whole.err, UNREADABLE);
  assert.match(
    whole.err,
    /^ {2}failed {3}unchanged tree \(could not be read again\)$/m,
  );
  assert.match(whole.err, /^gate: failed: unchanged tree$/m);
});

void test("gate tree: a tree that can't be read at first runs no check, in any mode", async () => {
  for (const args of [WHOLE, ROOT, VERIFY]) {
    const { ctx, tree, proc, stdout, stderr } = checkout(() => undefined);
    tree.fs.stampErrors.set(
      at(EDITED),
      Object.assign(new Error("denied"), { code: "EACCES" }),
    );
    const { files } = await everyPartReported();
    files.entries.delete(path.join(REPORTS, "root.json"));

    assert.equal(await runGate(ctx, files, args), 1);
    assert.equal(
      stderr.lines.join(""),
      'gate: the tree could not be read, so no check ran:\n  "packages/a/package.json" (EACCES)\n',
    );
    assert.deepEqual(stdout.lines, []);
    assert.deepEqual(proc.calls, []);
    assert.ok(!files.entries.has(path.join(REPORTS, "root.json")));
  }
});

void test("gate tree: a check that throws still says the tree changed, then why it stopped", async () => {
  for (const args of [WHOLE, ROOT]) {
    const { code, err, files, proc } = await gateWhile((tree) => {
      editAndPutBack(tree);
      throw new Error("a file vanished");
    }, args);
    assert.equal(code, 1);
    assert.equal(scriptRuns(proc).length, 1);
    assert.match(err, CHANGED);
    assert.match(err, /^ {2}changed {2}"packages\/a\/package\.json" /m);
    assert.ok(err.endsWith("\ngate: a file vanished\n"), err);
    assert.deepEqual(files.written, []);
  }
});

void test("gate tree: a report that can't be created takes no third snapshot, and a refused pin no second one", async () => {
  const { ctx, stderr, snapshots } = checkout(() => undefined);
  const racing = {
    ...createFakePartFiles(),
    createNew: () => Promise.reject(new Error("EEXIST")),
  };
  assert.equal(await runGate(ctx, racing, ROOT), 1);
  assert.match(stderr.lines.join(""), /^gate: could not write the report /m);
  assert.doesNotMatch(stderr.lines.join(""), /the tree/);
  assert.equal(snapshots(), 2);

  const stalePin = checkout(() => undefined);
  stalePin.tree.fs.files.set(
    at("package.json"),
    JSON.stringify({
      devDependencies: { "@londontypescript/temple-bar": "0.0.1" },
    }),
  );
  assert.equal(await runGate(stalePin.ctx, createFakePartFiles(), []), 1);
  assert.match(stalePin.stderr.lines.join(""), /pins 0\.0\.1, so no check ran/);
  assert.equal(stalePin.snapshots(), 1);
});
