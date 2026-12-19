import assert from "node:assert/strict";
import {
  promises as fsp,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createFsSeam } from "./fs.ts";
import { realLink } from "../init/testing/write-target-repo.ts";

void test("fs seam: readText returns undefined for a missing file", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-seam-"));
  try {
    const fs = createFsSeam();
    const result = await fs.readText(path.join(dir, "missing.txt"));
    assert.equal(result, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: no-follow classification distinguishes files, folders, live and dangling links", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-classify-"));
  try {
    const fs = createFsSeam();
    writeFileSync(path.join(dir, "file"), "bytes");
    realLink("file", path.join(dir, "live"));
    realLink("missing", path.join(dir, "dangling"));
    realLink(dir, path.join(dir, "folder-link"), true);
    assert.equal(await fs.classify(dir), "directory");
    assert.equal(await fs.classify(path.join(dir, "file")), "file");
    assert.equal(await fs.classify(path.join(dir, "missing")), "missing");
    for (const name of ["live", "dangling", "folder-link"])
      assert.equal(await fs.classify(path.join(dir, name)), "symlink");
    assert.equal(await fs.readlink(path.join(dir, "dangling")), "missing");
    const child = path.join(dir, "file", "child");
    let code: unknown;
    try {
      await fsp.lstat(child);
    } catch (error) {
      code = error instanceof Error && "code" in error ? error.code : undefined;
    }
    assert.equal(
      typeof code,
      "string",
      "the filesystem refuses a file's child",
    );
    // Filesystems differ on this errno. Only ENOENT may become missing;
    // every other error must keep the filesystem's own code.
    if (code === "ENOENT") assert.equal(await fs.classify(child), "missing");
    else await assert.rejects(fs.classify(child), { code });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: realpath resolves a linked folder to the real one, and rejects a missing path", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-realpath-"));
  try {
    const fs = createFsSeam();
    const real = path.join(dir, "real");
    mkdirSync(real);
    realLink(real, path.join(dir, "linked"), true);
    const expected = await fs.realpath(real);
    assert.equal(await fs.realpath(path.join(dir, "linked")), expected);
    await assert.rejects(fs.realpath(path.join(dir, "missing")), {
      code: "ENOENT",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: writeText then readText round-trips, and exists reflects it", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-seam-"));
  try {
    const fs = createFsSeam();
    const file = path.join(dir, "hello.txt");

    assert.equal(await fs.exists(file), false);
    await fs.writeText(file, "hello");
    assert.equal(await fs.exists(file), true);
    assert.equal(await fs.readText(file), "hello");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: mkdirp creates nested directories and is idempotent", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-seam-"));
  try {
    const fs = createFsSeam();
    const nested = path.join(dir, "a", "b", "c");

    await fs.mkdirp(nested);
    assert.equal(await fs.exists(nested), true);
    // Second call must not throw.
    await fs.mkdirp(nested);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: isRegularFile is true only for an ordinary file, not a symlink, directory or missing path", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-seam-"));
  try {
    const fs = createFsSeam();
    const file = path.join(dir, "file.txt");
    await fs.writeText(file, "x");
    assert.equal(await fs.isRegularFile(file), true);
    assert.equal(await fs.isRegularFile(dir), false);
    assert.equal(await fs.isRegularFile(path.join(dir, "missing")), false);

    // Creating symlinks needs a privilege on Windows.
    if (process.platform !== "win32") {
      const { symlinkSync } = await import("node:fs");
      symlinkSync(file, path.join(dir, "to-file"));
      symlinkSync(dir, path.join(dir, "to-dir"));
      symlinkSync("nowhere", path.join(dir, "broken"));
      assert.equal(await fs.isRegularFile(path.join(dir, "to-file")), false);
      assert.equal(await fs.isRegularFile(path.join(dir, "to-dir")), false);
      assert.equal(await fs.isRegularFile(path.join(dir, "broken")), false);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: chmod changes the file mode", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-seam-"));
  try {
    const fs = createFsSeam();
    const file = path.join(dir, "script.sh");
    await fs.writeText(file, "#!/bin/sh\n");

    // Windows doesn't observe POSIX mode bits, so only assert this doesn't
    // throw there; assert the effect where it's observable.
    await fs.chmod(file, 0o755);
    if (process.platform !== "win32") {
      const { statSync } = await import("node:fs");
      const mode = statSync(file).mode & 0o777;
      assert.equal(mode, 0o755);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: isExecutable asks whether this user can run the file, through a link too", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-executable-"));
  try {
    const fs = createFsSeam();
    const file = path.join(dir, "hook");
    const link = path.join(dir, "link");
    writeFileSync(file, "#!/bin/sh\n");
    realLink("hook", link);
    await fs.chmod(file, 0o700);
    assert.equal(await fs.isExecutable(file), true);
    assert.equal(await fs.isExecutable(link), true);
    await fs.chmod(file, 0o644);
    // Windows keeps no such permission, so a file stays executable there.
    const windows = process.platform === "win32";
    assert.equal(await fs.isExecutable(file), windows);
    assert.equal(await fs.isExecutable(link), windows);

    assert.equal(await fs.isExecutable(path.join(dir, "missing")), false);
    await assert.rejects(fs.isExecutable(`${file}\0`), {
      code: "ERR_INVALID_ARG_VALUE",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: copyNew copies with the file's permissions, and never over an existing file", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-seam-"));
  try {
    const fs = createFsSeam();
    const from = path.join(dir, "from");
    const to = path.join(dir, "to");
    writeFileSync(from, "secret", { mode: 0o600 });

    assert.equal(await fs.copyNew(from, to), true);
    assert.equal(readFileSync(to, "utf8"), "secret");
    if (process.platform !== "win32") {
      assert.equal(statSync(to).mode & 0o777, 0o600);
    }

    writeFileSync(to, "mine");
    assert.equal(await fs.copyNew(from, to), false);
    assert.equal(readFileSync(to, "utf8"), "mine");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: deviceId reads the entry itself, never a link's target, and only a missing entry is undefined", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-device-"));
  try {
    const fs = createFsSeam();
    writeFileSync(path.join(dir, "file"), "bytes");
    realLink("missing", path.join(dir, "dangling"));
    const own = await fs.deviceId(dir);
    assert.equal(typeof own, "bigint");
    assert.equal(await fs.deviceId(path.join(dir, "file")), own);
    // A dangling link has a device of its own: lstat never follows it.
    assert.equal(await fs.deviceId(path.join(dir, "dangling")), own);
    assert.equal(await fs.deviceId(path.join(dir, "missing")), undefined);
    const child = path.join(dir, "file", "child");
    let code: unknown;
    try {
      await fsp.lstat(child);
    } catch (error) {
      code = error instanceof Error && "code" in error ? error.code : undefined;
    }
    // Filesystems differ on this errno; any but ENOENT must reject.
    if (code === "ENOENT") assert.equal(await fs.deviceId(child), undefined);
    else await assert.rejects(fs.deviceId(child), { code });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: stamp reads the entry itself, exactly, and is undefined when nothing is there", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-stamp-"));
  try {
    const fs = createFsSeam();
    const file = path.join(dir, "file");
    writeFileSync(file, "bytes");
    mkdirSync(path.join(dir, "folder"));
    realLink("file", path.join(dir, "live"));
    realLink("missing", path.join(dir, "dangling"));

    for (const [name, kind] of [
      ["file", "file"],
      ["folder", "directory"],
      ["live", "symlink"],
      ["dangling", "symlink"],
    ] as const) {
      const own = await fsp.lstat(path.join(dir, name), { bigint: true });
      assert.deepEqual(await fs.stamp(path.join(dir, name)), {
        kind,
        device: own.dev,
        inode: own.ino,
        size: own.size,
        mtimeNs: own.mtimeNs,
        ctimeNs: own.ctimeNs,
      });
    }
    assert.equal((await fs.stamp(file))?.size, 5n);
    assert.notEqual(
      (await fs.stamp(path.join(dir, "live")))?.inode,
      (await fs.stamp(file))?.inode,
    );

    assert.equal(await fs.stamp(path.join(dir, "missing")), undefined);
    // Filesystems differ on this error, and all of them mean the same here.
    assert.equal(await fs.stamp(path.join(file, "child")), undefined);
    await assert.rejects(fs.stamp(`${file}\0`), {
      code: "ERR_INVALID_ARG_VALUE",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("fs seam: readdir gives each entry's own kind, a link as a link, and undefined for a missing folder", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-fs-readdir-"));
  try {
    const fs = createFsSeam();
    writeFileSync(path.join(dir, "file"), "bytes");
    mkdirSync(path.join(dir, "folder"));
    realLink(path.join(dir, "folder"), path.join(dir, "folder-link"), true);
    const entries = await fs.readdir(dir);
    assert.deepEqual(
      entries?.sort((a, b) => a.name.localeCompare(b.name)),
      [
        { name: "file", kind: "file" },
        { name: "folder", kind: "directory" },
        { name: "folder-link", kind: "symlink" },
      ],
    );
    assert.equal(await fs.readdir(path.join(dir, "missing")), undefined);
    // A file read as a folder is an error, not a missing folder.
    await assert.rejects(fs.readdir(path.join(dir, "file")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
