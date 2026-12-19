// The guard over the checked-out files on its own, with git and the disk
// faked: what counts as a change, when a snapshot can't be trusted, and what
// each message says. The gate's use of it is in command-tree.test.ts, and
// the same rules against real git and a real disk in tree-guard.e2e.test.ts.

import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import type { EntryStamp } from "../seams/fs.ts";
import type { GitResult } from "../seams/git.ts";
import {
  createFakeContext,
  createFakeFs,
  createFakeGit,
  createFakeWriter,
} from "../testing/fakes.ts";
import { guardTree } from "./tree-guard.ts";

const CHANGED =
  "gate: the tree changed while the gate ran, so this result can't be trusted:\n";
const ADVICE =
  "  Leave this checkout alone while the gate runs, then run it again. If a script the gate runs wrote these files, have git ignore them, or write them before the gate.\n";
const UNREADABLE_AGAIN =
  "gate: the tree could not be read again after the checks, so it may have changed while the gate ran and this result can't be trusted:\n";
const UNREADABLE_FIRST = "the tree could not be read, so no check ran:\n";

function at(name: string): string {
  return path.join("/repo", name);
}

/** A checkout whose files, and git's answer, a test can change at any time. */
function checkout(names: readonly string[]) {
  const git: { -readonly [Key in keyof GitResult]: GitResult[Key] } = {
    code: 0,
    stdout: names.map((name) => `${name}\0`).join(""),
    stderr: "",
  };
  const fs = createFakeFs(
    Object.fromEntries(names.map((name) => [at(name), "text\n"])),
  );
  const stderr = createFakeWriter();
  const fakeGit = createFakeGit(() => git);
  const ctx = createFakeContext({ git: fakeGit, fs, stderr });
  return { ctx, git, gitCalls: fakeGit.calls, fs, said: stderr.lines };
}

/** What the guard says about one path whose stamps are `before`, then
 * `after`; "" when it finds no change. */
async function verdictOn(
  before: EntryStamp | undefined,
  after: EntryStamp | undefined,
): Promise<string> {
  const { ctx, fs, said } = checkout(["x"]);
  let stamp = before;
  const guard = await guardTree({
    ...ctx,
    fs: { ...fs, stamp: () => Promise.resolve(stamp) },
  });
  stamp = after;
  const failure = await guard.settle();
  assert.equal(failure === undefined, said.length === 0);
  return said.join("").replace(CHANGED, "").replace(ADVICE, "");
}

// Every number is above 2^53, where a JavaScript number skips every other
// integer: one more than each would round back to it.
const BIG = 2n ** 60n;
const STAMP: EntryStamp = {
  kind: "file",
  device: BIG,
  inode: BIG,
  size: BIG,
  mtimeNs: BIG,
  ctimeNs: BIG,
};

void test("tree guard: files left alone settle to nothing, in silence", async () => {
  const { ctx, gitCalls, said } = checkout(["a.ts", "b.ts"]);
  const guard = await guardTree(ctx);
  assert.equal(await guard.settle(), undefined);
  assert.deepEqual(said, []);
  const listing = {
    args: ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    cwd: "/repo",
  };
  assert.deepEqual(gitCalls, [listing, listing]);
});

void test("tree guard: each field alone is a change, down to one unit", async () => {
  const cases: [Partial<EntryStamp>, string][] = [
    [{ kind: "other" }, "type"],
    [{ device: BIG + 1n }, "identity"],
    [{ inode: BIG + 1n }, "identity"],
    [{ size: BIG + 1n }, "size"],
    [{ mtimeNs: BIG + 1n }, "mtime"],
    [
      { ctimeNs: BIG + 1n },
      "ctime; a permission change, a rename or a hard link does that too",
    ],
    [{ mtimeNs: BIG + 1n, ctimeNs: BIG + 1n }, "mtime, ctime"],
  ];
  for (const [change, named] of cases) {
    assert.equal(
      await verdictOn(STAMP, { ...STAMP, ...change }),
      `  changed  "x" (${named})\n`,
    );
  }
  assert.equal(await verdictOn(STAMP, { ...STAMP }), "");
});

void test("tree guard: a folder is compared by type and identity alone, anything else in full", async () => {
  const folder: EntryStamp = { ...STAMP, kind: "directory" };
  const built = { size: 1n, mtimeNs: 1n, ctimeNs: 1n };
  assert.equal(await verdictOn(folder, { ...folder, ...built }), "");
  for (const moved of [{ device: 1n }, { inode: 1n }]) {
    const replaced = { ...folder, ...built, ...moved };
    const said = await verdictOn(folder, replaced);
    assert.equal(said, '  changed  "x" (identity)\n');
  }
  assert.equal(await verdictOn(folder, STAMP), '  changed  "x" (type)\n');
  for (const kind of ["symlink", "other"] as const) {
    assert.equal(
      await verdictOn({ ...STAMP, kind }, { ...STAMP, kind, size: 1n }),
      '  changed  "x" (size)\n',
    );
  }
});

void test("tree guard: a listed path with nothing there is compared as that", async () => {
  assert.equal(await verdictOn(undefined, undefined), "");
  assert.equal(await verdictOn(undefined, STAMP), '  added    "x"\n');
  assert.equal(await verdictOn(STAMP, undefined), '  removed  "x"\n');
});

void test("tree guard: a path git starts or stops listing is added or removed, even with nothing there", async () => {
  for (const onDisk of [true, false]) {
    const { ctx, git, fs, said } = checkout(["kept.ts", "old.ts"]);
    fs.files.set(at("new.ts"), "text\n");
    if (!onDisk) {
      fs.files.delete(at("old.ts"));
      fs.files.delete(at("new.ts"));
    }
    const guard = await guardTree(ctx);
    git.stdout = "kept.ts\0new.ts\0";
    assert.deepEqual(await guard.settle(), {
      name: "unchanged tree",
      status: "failed",
      detail: "2 path(s)",
    });
    assert.equal(
      said.join(""),
      `${CHANGED}  added    "new.ts"\n  removed  "old.ts"\n${ADVICE}`,
    );
  }
});

void test("tree guard: a link is its own entry, whatever its target does", async () => {
  const { ctx, fs, said } = checkout(["target.ts"]);
  fs.linkTargets.set(at("link"), "target.ts");
  const links = {
    ...ctx,
    git: createFakeGit(() => ({ code: 0, stdout: "link\0", stderr: "" })),
  };
  const untouched = await guardTree(links);
  await fs.writeText(at("link"), "written through the link\n");
  assert.equal(await untouched.settle(), undefined);

  const repointed = await guardTree(links);
  fs.linkTargets.set(at("link"), "elsewhere.ts");
  assert.notEqual(await repointed.settle(), undefined);
  assert.match(
    said.join(""),
    /^ {2}changed {2}"link" \(size, mtime, ctime\)$/m,
  );
});

void test("tree guard: a repeated path is read once, and a nested repository without its slash", async () => {
  const { ctx, git, fs, said } = checkout(["conflict.ts"]);
  git.stdout = "conflict.ts\0conflict.ts\0conflict.ts\0nested/\0";
  fs.directories.add(at("nested"));
  const read: string[] = [];
  const guard = await guardTree({
    ...ctx,
    fs: {
      ...fs,
      stamp(entry) {
        read.push(entry);
        return fs.stamp(entry);
      },
    },
  });
  assert.deepEqual(read, [at("conflict.ts"), at("nested")]);
  fs.files.set(at("conflict.ts"), "resolved\n");
  assert.equal((await guard.settle())?.detail, "1 path(s)");
  assert.equal(
    said.join(""),
    `${CHANGED}  changed  "conflict.ts" (size, mtime, ctime)\n${ADVICE}`,
  );
});

void test("tree guard: at most ten changes are named, in order, and a line break in a name stays inside its quotes", async () => {
  // More than are read from the disk at a time.
  const names = Array.from(
    { length: 150 },
    (_, index) => `f${String(index).padStart(3, "0")}.ts`,
  ).reverse();
  const { ctx, fs, said } = checkout([...names, "a\ngate: passed"]);
  const guard = await guardTree(ctx);
  for (const name of [...names.slice(0, 11), "a\ngate: passed"]) {
    fs.files.set(at(name), "text\n");
  }
  assert.equal((await guard.settle())?.detail, "12 path(s)");
  assert.equal(
    said.join(""),
    [
      CHANGED.trimEnd(),
      '  changed  "a\\ngate: passed" (mtime, ctime)',
      ...names
        .slice(2, 11)
        .reverse()
        .map((name) => `  changed  "${name}" (mtime, ctime)`),
      "  ...and 2 more",
      ADVICE,
    ].join("\n"),
  );
});

/** Both messages about a tree that can't be read: the first snapshot's and
 * the second's, each without its opening line. */
async function unreadable(
  spoil: (tree: ReturnType<typeof checkout>) => void,
  names: readonly string[] = ["a.ts"],
): Promise<{ first: string; again: string }> {
  const before = checkout(names);
  spoil(before);
  let first = "";
  await assert.rejects(guardTree(before.ctx), (error) => {
    assert.ok(error instanceof Error);
    assert.ok(error.message.startsWith(UNREADABLE_FIRST), error.message);
    first = `${error.message.slice(UNREADABLE_FIRST.length)}\n`;
    return true;
  });
  assert.deepEqual(before.said, [], "the gate prints what was thrown");

  const after = checkout(names);
  const guard = await guardTree(after.ctx);
  spoil(after);
  assert.deepEqual(await guard.settle(), {
    name: "unchanged tree",
    status: "failed",
    detail: "could not be read again",
  });
  const again = after.said.join("");
  assert.ok(again.startsWith(UNREADABLE_AGAIN), again);
  return { first, again: again.slice(UNREADABLE_AGAIN.length) };
}

void test("tree guard: a path that can't be read is named with the error's code, never its message", async () => {
  const names = Array.from({ length: 12 }, (_, index) => `x${String(index)}`);
  const { first, again } = await unreadable(
    ({ fs }) => {
      for (const name of [...names, "a\ngate: passed"]) {
        fs.stampErrors.set(
          at(name),
          Object.assign(new Error(`EACCES: lstat '${name}'`), {
            code: "EACCES",
          }),
        );
      }
    },
    ["fine.ts", ...names, "a\ngate: passed"],
  );
  assert.equal(
    first,
    [
      "a\ngate: passed",
      ...["x0", "x1", "x10", "x11", "x2", "x3", "x4", "x5", "x6"],
    ]
      .map((name) => `  ${JSON.stringify(name)} (EACCES)\n`)
      .join("") + "  ...and 3 more\n",
  );
  assert.equal(again, first);
});

void test("tree guard: a listing git may have cut short can't be read, and git's words are quoted", async () => {
  const denied = "warning: could not open directory 'x/': Permission denied";
  const cases: [Partial<GitResult>, string][] = [
    [
      { code: 128, stdout: "", stderr: "fatal: not a git\nrepository\n" },
      'git ls-files failed in "/repo": "fatal: not a git\\nrepository"',
    ],
    [{ code: null, stdout: "" }, 'git ls-files failed in "/repo": no output'],
    [{ stderr: `${denied}\n` }, `git ls-files said ${JSON.stringify(denied)}`],
    // A harmless line beside it doesn't hide it.
    [
      { stderr: `git: warning: noise\r\n${denied}\r\n` },
      `git ls-files said ${JSON.stringify(denied)}`,
    ],
    [{ stdout: "a.ts" }, "git ls-files printed a list that was cut short"],
    [{ stdout: "a.ts\0caf\uFFFD.ts\0" }, '"caf\uFFFD.ts" (not a UTF-8 name)'],
  ];
  for (const [answer, line] of cases) {
    const { first, again } = await unreadable(({ git }) => {
      Object.assign(git, answer);
    });
    assert.equal(first, `  ${line}\n`);
    assert.equal(again, first);
  }
});

void test("tree guard: nothing quoted gives GitHub's runner a command, and all of it reads back as it was", async () => {
  // The runner obeys "##[" wherever it is in a line.
  const marked = "###[error]x";
  const folder = "/repo\n##[error]x";
  let text = "";
  for (const spoil of [
    ({ fs }) => fs.stampErrors.set(at(marked), new Error("denied")),
    ({ git }) => Object.assign(git, { stdout: `${marked}\uFFFD\0` }),
    ({ git }) => Object.assign(git, { stderr: marked }),
    ({ git }) => Object.assign(git, { code: 1, stderr: marked }),
  ] satisfies ((tree: ReturnType<typeof checkout>) => void)[]) {
    text += (await unreadable(spoil, [marked])).first;
  }
  const { ctx, git, fs, said } = checkout([marked]);
  const guard = await guardTree(ctx);
  fs.files.set(at(marked), "text\n");
  await guard.settle();
  git.code = 1;
  await assert.rejects(guardTree({ ...ctx, cwd: folder }), (error) => {
    text += said.join("") + String(error);
    return true;
  });
  assert.ok(!text.includes("##["), text);
  const quotes = text.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
  assert.deepEqual(
    quotes.map((each) => JSON.parse(each) as string),
    [marked, `${marked}\uFFFD`, marked, "/repo", marked, marked, folder],
  );
});

void test("tree guard: only what the macOS sandbox makes git print on every run is ignored", async () => {
  const unopened = (file: string): string =>
    `warning: unable to access '${file}': Operation not permitted`;
  const home = path.resolve("/Users/me").replaceAll("\\", "/");
  for (const harmless of [
    "git: warning: confstr() failed with code 5: no temporary folder",
    unopened(`${home}/.config/git/ignore`),
    unopened(`${home}/it's mine/git/ignore`),
  ]) {
    const { ctx, git, said } = checkout(["a.ts"]);
    git.stderr = `${harmless}\n`;
    assert.equal(await (await guardTree(ctx)).settle(), undefined, harmless);
    assert.deepEqual(said, []);
  }
  for (const bad of [
    "warning: git: not at the start",
    unopened("pkg/.gitignore"),
    unopened(`${home}/.gitignore`),
    unopened(`${home}/repo/.git/info/exclude`),
    // Folders in the checkout named to look like the user's own file.
    unopened("pkg/git/ignore"),
    unopened(`pkg/git/ignore': x/.gitignore`),
    unopened(`${home}/git/ignore': x/.gitignore`),
  ]) {
    const { ctx, git } = checkout(["a.ts"]);
    git.stderr = `${bad}\n`;
    await assert.rejects(guardTree(ctx), /could not be read/, bad);
  }
});

void test("tree guard: settling never throws, and a second call returns the first one's result without reading again", async () => {
  const { ctx, fs, gitCalls, said } = checkout(["a.ts"]);
  const guard = await guardTree(ctx);
  fs.files.set(at("a.ts"), "text\n");
  const failure = await guard.settle();
  assert.equal(failure?.status, "failed");
  fs.files.set(at("b.ts"), "text\n");
  assert.equal(await guard.settle(), failure);
  assert.equal(gitCalls.length, 2);
  assert.equal(said.length, 1);

  let broken = false;
  const breaking = await guardTree({
    ...ctx,
    git: {
      run: (args, cwd) =>
        broken
          ? Promise.reject(new Error("no git\n##[error]x"))
          : ctx.git.run(args, cwd),
    },
  });
  broken = true;
  assert.equal((await breaking.settle())?.detail, "could not be read again");
  assert.equal(
    said[1],
    `${UNREADABLE_AGAIN}  "Error: no git\\n#\\u0023[error]x"\n`,
  );
});
