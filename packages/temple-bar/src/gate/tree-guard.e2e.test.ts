// The guard over the checked-out files against real git and a real disk:
// what moves a file's stamp and what doesn't, every kind of entry git can
// list, and the listings git cuts short while still exiting 0.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";

import { realLink } from "../init/testing/write-target-repo.ts";
import { initTestRepo } from "../testing/git-repo.ts";
import { realContext, stageAll } from "./testing/real-repo.ts";
import { guardTree } from "./tree-guard.ts";

/** Windows has no pipes or line breaks in names, and neither it nor root is
 * kept out by a file's permissions. */
const WINDOWS = process.platform === "win32";
const UNLOCKABLE = WINDOWS || process.getuid?.() === 0;

interface Checkout {
  readonly dir: string;
  readonly at: (name: string) => string;
  readonly write: (name: string, text: string) => void;
  readonly git: (...args: string[]) => string;
  /** Takes a snapshot, runs `during`, then settles: the lines naming what
   * changed, or why the tree couldn't be read. */
  readonly changes: (during: () => void | Promise<void>) => Promise<string[]>;
}

/** Runs `body` in a new repository, in a folder of its own to put things
 * outside the repository in. */
async function inRepository(
  body: (checkout: Checkout) => Promise<void>,
): Promise<void> {
  const base = mkdtempSync(path.join(tmpdir(), "temple-bar-tree-guard-"));
  const dir = path.join(base, "repo");
  mkdirSync(dir);
  const at = (name: string): string => path.join(dir, ...name.split("/"));
  try {
    initTestRepo(dir);
    await body({
      dir,
      at,
      write(name, text) {
        mkdirSync(path.dirname(at(name)), { recursive: true });
        writeFileSync(at(name), text);
      },
      git: (...args) =>
        execFileSync("git", args, {
          cwd: dir,
          encoding: "utf8",
          stdio: "pipe",
        }),
      async changes(during) {
        const { ctx, stderr } = realContext(dir);
        const guard = await guardTree(ctx);
        await during();
        const failure = await guard.settle();
        const said = stderr.lines.join("");
        assert.equal(failure === undefined, said === "", said);
        return said
          .split("\n")
          .filter((line) => line.startsWith("  ") && !/^ {2}Leave/.test(line))
          .map((line) => line.trim());
      },
    });
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

void test("tree guard e2e: an edit put back with its modification time still differs by ctime, and by that alone", async () => {
  await inRepository(async ({ at, write, git, changes }) => {
    write("runner.ts", "one\n");
    // Whole seconds, which every disk can give back exactly.
    const whole = new Date(1_700_000_000_000);
    utimesSync(at("runner.ts"), whole, whole);
    git("add", "-A");
    const ctime = () => lstatSync(at("runner.ts"), { bigint: true }).ctimeNs;

    const found = await changes(async () => {
      const before = ctime();
      // A write within one tick of the disk's clock keeps the same ctime, so
      // repeat it until the clock has moved, for longer than any disk's tick.
      for (let left = 600; ctime() === before && left > 0; left -= 1) {
        writeFileSync(at("runner.ts"), "two\n");
        writeFileSync(at("runner.ts"), "one\n");
        utimesSync(at("runner.ts"), whole, whole);
        await sleep(5);
      }
      assert.notEqual(ctime(), before, "this disk's ctime never moved");
    });

    assert.deepEqual(found, [
      'changed  "runner.ts" (ctime; a permission change, a rename or a hard link does that too)',
    ]);
  });
});

void test("tree guard e2e: reading, copying, git's own bookkeeping and ignored files are no change", async () => {
  await inRepository(async ({ dir, at, write, git, changes }) => {
    write(".gitignore", "dist/\ncoverage/\n*.tsbuildinfo\n");
    write("src/a.ts", "a\n");
    write("gone.ts", "deleted, not staged\n");
    git("add", "-A");
    git("commit", "-q", "-m", "files");
    write("untracked.ts", "not staged\n");
    rmSync(at("gone.ts"));

    const found = await changes(() => {
      readFileSync(at("src/a.ts"));
      copyFileSync(at("src/a.ts"), path.join(dir, "..", "copy.ts"));
      git("status");
      git("add", "src/a.ts");
      git("update-index", "-q", "--refresh");
      write("dist/a.js", "built\n");
      write("src/dist/a.js", "built\n");
      write("coverage/lcov.info", "covered\n");
      write("tsconfig.tsbuildinfo", "{}\n");
    });

    assert.deepEqual(found, []);
  });
});

void test("tree guard e2e: added, deleted and replaced files are each named, a tracked one in an ignored folder too", async () => {
  await inRepository(async ({ at, write, git, changes }) => {
    for (const name of ["deleted.ts", "dir/inside.ts", "moved.ts"]) {
      write(name, "text\n");
    }
    write(".gitignore", "vendor/\n");
    write("vendor/kept.js", "text\n");
    git("add", "-A");
    git("add", "-f", "vendor/kept.js");

    const found = await changes(() => {
      write("added.ts", "text\n");
      rmSync(at("deleted.ts"));
      rmSync(at("dir"), { recursive: true });
      writeFileSync(at("dir"), "a file where the folder was\n");
      renameSync(at("moved.ts"), at("renamed.ts"));
      write("vendor/kept.js", "longer text\n");
      write("vendor/other.js", "ignored\n");
    });

    assert.deepEqual(
      // Which times moved as well is up to the disk's clock.
      found.map((line) => line.replace(/ \(size, .*\)$/, " (size)")),
      [
        'added    "added.ts"',
        'removed  "deleted.ts"',
        'added    "dir"',
        'removed  "dir/inside.ts"',
        'removed  "moved.ts"',
        'added    "renamed.ts"',
        'changed  "vendor/kept.js" (size)',
      ],
    );
  });
});

void test("tree guard e2e: a link is compared as itself, never by its target", async () => {
  await inRepository(async ({ dir, at, git, changes }) => {
    const outside = path.join(dir, "..", "outside.ts");
    writeFileSync(outside, "one\n");
    realLink("../outside.ts", at("link.ts"));
    realLink("nowhere", at("dangling"));
    git("add", "-A");

    assert.deepEqual(
      await changes(() => {
        writeFileSync(outside, "two, and longer\n");
      }),
      [],
    );

    const found = await changes(() => {
      rmSync(at("link.ts"));
      writeFileSync(at("link.ts"), "a file in its place\n");
    });
    assert.equal(found.length, 1);
    assert.match(found[0] ?? "", /^changed {2}"link\.ts" \(type, /);
  });
});

void test("tree guard e2e: building inside a submodule or a nested repository is no change, replacing one is", async () => {
  await inRepository(async ({ dir, at, git, changes }) => {
    const library = path.join(dir, "..", "library");
    for (const folder of [library, at("nested")]) {
      mkdirSync(folder);
      initTestRepo(folder);
      writeFileSync(path.join(folder, "index.ts"), "text\n");
      stageAll(folder);
      execFileSync("git", ["commit", "-q", "-m", "files"], { cwd: folder });
    }
    const submodule = ["submodule", "add", "-q", library, "module"];
    git("-c", "protocol.file.allow=always", ...submodule);

    assert.deepEqual(
      await changes(() => {
        for (const name of ["nested", "module"]) {
          mkdirSync(path.join(at(name), "dist"));
          writeFileSync(path.join(at(name), "dist", "index.js"), "built\n");
          writeFileSync(path.join(at(name), "index.ts"), "edited\n");
        }
      }),
      [],
    );

    const found = await changes(() => {
      for (const name of ["nested", "module"]) {
        // Beside the new one while it is made, so the disk can't hand the
        // new folder the old one's identity.
        renameSync(at(name), path.join(dir, "..", `old-${name}`));
        mkdirSync(at(name));
        if (name === "nested") initTestRepo(at(name));
      }
    });
    assert.deepEqual(found, [
      'changed  "module" (identity)',
      'changed  "nested/" (identity)',
    ]);
  });
});

void test("tree guard e2e: a path in a merge conflict, which git lists three times, is named once", async () => {
  await inRepository(async ({ write, git, changes }) => {
    write("a.ts", "base\n");
    git("add", "-A");
    git("commit", "-q", "-m", "base");
    git("switch", "-q", "-c", "other");
    write("a.ts", "theirs\n");
    git("commit", "-q", "-a", "-m", "theirs");
    git("switch", "-q", "main");
    write("a.ts", "ours\n");
    git("commit", "-q", "-a", "-m", "ours");
    assert.throws(() => git("merge", "-q", "other"));
    assert.equal(git("ls-files").split("\n").filter(Boolean).length, 3);

    const found = await changes(() => {
      write("a.ts", "both, resolved\n");
    });
    assert.equal(found.length, 1);
    assert.match(found[0] ?? "", /^changed {2}"a\.ts" \(size/);
  });
});

void test(
  "tree guard e2e: a tracked path replaced by a pipe is compared like a file, and a line break in a name stays quoted",
  { skip: WINDOWS },
  async () => {
    await inRepository(async ({ at, write, git, changes }) => {
      write("pipe", "text\n");
      write("a\ngate: passed", "text\n");
      git("add", "-A");
      const replaced = await changes(() => {
        rmSync(at("pipe"));
        execFileSync("mkfifo", [at("pipe")]);
        rmSync(at("a\ngate: passed"));
      });
      assert.equal(replaced.length, 2);
      assert.equal(replaced[0], 'removed  "a\\ngate: passed"');
      assert.match(replaced[1] ?? "", /^changed {2}"pipe" \(type, /);

      const touched = await changes(() => {
        utimesSync(at("pipe"), 1, 1);
      });
      assert.equal(touched.length, 1);
      assert.match(touched[0] ?? "", /^changed {2}"pipe" \(mtime/);
    });
  },
);

void test(
  "tree guard e2e: a folder or an ignore file git can't open makes the tree unreadable, though git exits 0",
  { skip: UNLOCKABLE },
  async () => {
    await inRepository(async ({ dir, at, write, git, changes }) => {
      write("locked/a.ts", "text\n");
      write("pkg/.gitignore", "!kept.log\n");
      write("pkg/kept.log", "text\n");
      write(".gitignore", "*.log\n");
      git("add", ".gitignore", "pkg/.gitignore");
      for (const [name, mode] of [
        ["locked", 0o755],
        ["pkg/.gitignore", 0o644],
      ] as const) {
        try {
          chmodSync(at(name), 0);
          // git itself sees nothing wrong.
          git("ls-files", "--cached", "--others", "--exclude-standard");
          await assert.rejects(guardTree(realContext(dir).ctx), (error) => {
            assert.ok(error instanceof Error);
            const [first, cause, ...rest] = error.message.split("\n");
            assert.equal(first, "the tree could not be read, so no check ran:");
            assert.match(cause ?? "", /^ {2}git ls-files said "/);
            assert.ok(cause?.includes(name), cause);
            assert.deepEqual(rest, []);
            return true;
          });
          chmodSync(at(name), mode);
          const again = await changes(() => {
            chmodSync(at(name), 0);
          });
          assert.equal(again.length, 1);
          assert.match(again[0] ?? "", /^git ls-files said "/);
        } finally {
          chmodSync(at(name), mode);
        }
      }
    });
  },
);

void test("tree guard e2e: a repository that stops being one can't be read again", async () => {
  await inRepository(async ({ dir, at, write, git, changes }) => {
    write("a.ts", "text\n");
    git("add", "-A");
    const away = path.join(dir, "..", "git-away");
    const found = await changes(() => {
      renameSync(at(".git"), away);
    });
    renameSync(away, at(".git"));
    assert.equal(found.length, 1);
    assert.match(
      found[0] ?? "",
      /^git ls-files failed in .*not a git repository/,
    );
  });
});
