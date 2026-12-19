// The in-memory fake of the filesystem seam, for tests only; fakes.ts hands
// it out with the other seams' fakes. Excluded from the built package
// (tsconfig.build.json).

import {
  dirname,
  isAbsolute,
  join,
  normalize,
  posix,
  relative,
  sep,
} from "node:path";

import type { EntryStamp, FsSeam } from "../seams/fs.ts";

interface RecordedWrite {
  /** Normalised like PathMap's keys: compare with path.normalize(...). */
  readonly path: string;
  readonly content: string;
}

export interface FakeFs extends FsSeam {
  readonly files: Map<string, string>;
  readonly writes: RecordedWrite[];
  /** Paths that are symlinks. Reading one throws, like a symlink to a
   * directory does on a real disk (EISDIR). */
  readonly symlinks: Set<string>;
  /** Stored targets for links that should behave like real links. The older
   * symlinks set keeps its existing read-error behaviour. */
  readonly linkTargets: Map<string, string>;
  readonly directories: Set<string>;
  readonly classificationErrors: Map<string, Error>;
  /** Files that can't be executed. Every other file can be, as hooks are
   * once installed, so only a test about permissions has to name any. */
  readonly notExecutable: Set<string>;
  /** What realpath answers for a path; any other existing path resolves to
   * itself, normalised, and a missing one rejects like ENOENT. */
  readonly realpaths: Map<string, string>;
  /** Paths whose realpath fails with the given error. */
  readonly realpathErrors: Map<string, Error>;
  /** Paths whose stamp fails with the given error. */
  readonly stampErrors: Map<string, Error>;
  /** Glob patterns whose expansion fails with the given error. */
  readonly globErrors: Map<string, Error>;
}

/** A Map whose keys are paths normalised the way the real filesystem
 * treats them, so a test's "/repo/x" and the code's path.join(cwd, "x")
 * (backslashes on Windows) name the same file, whether read through the
 * seam or straight from `files` in a test. */
class PathMap extends Map<string, string> {
  override get(key: string): string | undefined {
    return super.get(normalize(key));
  }
  override set(key: string, value: string): this {
    return super.set(normalize(key), value);
  }
  override has(key: string): boolean {
    return super.has(normalize(key));
  }
  override delete(key: string): boolean {
    return super.delete(normalize(key));
  }
}

/** Files as a disk stamps them: every `set` moves the entry's times, one of
 * the same text included, and an entry deleted and made again is another
 * entry. Built empty, then filled: a Map given its entries would call `set`
 * before `stamps` exists. */
class StampedMap extends PathMap {
  readonly stamps = new Map<string, { inode: bigint; changed: bigint }>();
  /** Nanoseconds since 1970, as a real stamp is: too large for a number. */
  private clock = 1_790_000_000_000_000_000n;
  override set(key: string, value: string): this {
    this.clock += 1n;
    const inode = this.stamps.get(normalize(key))?.inode ?? this.clock;
    this.stamps.set(normalize(key), { inode, changed: this.clock });
    return super.set(key, value);
  }
  override delete(key: string): boolean {
    this.stamps.delete(normalize(key));
    return super.delete(key);
  }
}

/** A Set of paths normalised like PathMap's keys, so a test's "/repo/x"
 * matches the code's path.join(...) on Windows too. */
class PathSet extends Set<string> {
  override add(value: string): this {
    return super.add(normalize(value));
  }
  override has(value: string): boolean {
    return super.has(normalize(value));
  }
  override delete(value: string): boolean {
    return super.delete(normalize(value));
  }
}

/** Where a link at `path` points. Joined, not resolved: on Windows
 * path.resolve adds the drive letter, which the fake's keys don't have. */
function linkedPath(path: string, target: string): string {
  return isAbsolute(target) ? target : join(dirname(path), target);
}

export function createFakeFs(initial: Record<string, string> = {}): FakeFs {
  const files = new StampedMap();
  for (const [path, text] of Object.entries(initial)) files.set(path, text);
  const writes: RecordedWrite[] = [];
  const symlinks = new PathSet();
  const linkTargets = new StampedMap();
  const directories = new PathSet();
  const classificationErrors = new Map<string, Error>();
  const notExecutable = new PathSet();
  const realpaths = new PathMap();
  const realpathErrors = new Map<string, Error>();
  const stampErrors = new Map<string, Error>();
  const globErrors = new Map<string, Error>();
  const exists = (entry: string): boolean => {
    const folder = normalize(`${entry}/`);
    return (
      files.has(entry) ||
      directories.has(entry) ||
      [...files.keys(), ...directories].some((f) => f.startsWith(folder))
    );
  };
  const kindOf = (path: string): "missing" | EntryStamp["kind"] => {
    if (symlinks.has(path) || linkTargets.has(path)) return "symlink";
    if (files.has(path)) return "file";
    const prefix = normalize(`${path}/`);
    return directories.has(path) ||
      [
        ...files.keys(),
        ...linkTargets.keys(),
        ...symlinks,
        ...directories,
      ].some((file) => file.startsWith(prefix))
      ? "directory"
      : "missing";
  };
  return {
    files,
    writes,
    symlinks,
    linkTargets,
    directories,
    classificationErrors,
    notExecutable,
    realpaths,
    realpathErrors,
    stampErrors,
    globErrors,
    classify(path) {
      const error = classificationErrors.get(normalize(path));
      return error === undefined
        ? Promise.resolve(kindOf(path))
        : Promise.reject(error);
    },
    stamp(path) {
      const error = stampErrors.get(normalize(path));
      if (error !== undefined) return Promise.reject(error);
      const kind = kindOf(path);
      if (kind === "missing") return Promise.resolve(undefined);
      const key = normalize(path);
      const text = linkTargets.get(path) ?? files.get(path) ?? "";
      const kept = linkTargets.stamps.get(key) ?? files.stamps.get(key);
      return Promise.resolve({
        kind,
        device: 1n,
        inode: kept?.inode ?? 1n,
        size: BigInt(Buffer.byteLength(text)),
        mtimeNs: kept?.changed ?? 0n,
        ctimeNs: kept?.changed ?? 0n,
      });
    },
    readlink(path) {
      const target = linkTargets.get(path);
      return target === undefined
        ? Promise.reject(new Error(`No stored link target for '${path}'`))
        : Promise.resolve(target);
    },
    readdir: () => Promise.reject(new Error("readdir isn't faked")),
    // One disk: every entry that exists is on the same device.
    deviceId: (path) =>
      Promise.resolve(
        exists(path) || symlinks.has(path) || linkTargets.has(path)
          ? 1n
          : undefined,
      ),
    realpath(path) {
      const error = realpathErrors.get(normalize(path));
      if (error !== undefined) return Promise.reject(error);
      const answer = realpaths.get(path);
      if (answer !== undefined) return Promise.resolve(normalize(answer));
      return exists(path)
        ? Promise.resolve(normalize(path))
        : Promise.reject(
            Object.assign(
              new Error(
                `ENOENT: no such file or directory, realpath '${path}'`,
              ),
              { code: "ENOENT" },
            ),
          );
    },
    readText(path) {
      if (symlinks.has(path)) {
        return Promise.reject(
          new Error(`EISDIR: illegal operation on a directory, read '${path}'`),
        );
      }
      const target = linkTargets.get(path);
      return Promise.resolve(
        files.get(target === undefined ? path : linkedPath(path, target)),
      );
    },
    writeText(path, content) {
      const target = linkTargets.get(path);
      files.set(
        target === undefined ? path : linkedPath(path, target),
        content,
      );
      writes.push({ path: normalize(path), content });
      return Promise.resolve();
    },
    exists(path) {
      // A folder exists, as on a real disk, when some file is inside it.
      const target = linkTargets.get(path);
      return Promise.resolve(
        exists(target === undefined ? path : linkedPath(path, target)),
      );
    },
    isRegularFile(path) {
      return Promise.resolve(
        files.has(path) && !symlinks.has(path) && !linkTargets.has(path),
      );
    },
    mkdirp(path) {
      directories.add(path);
      return Promise.resolve();
    },
    chmod() {
      return Promise.resolve();
    },
    isExecutable(path) {
      const target = linkTargets.get(path);
      const file = target === undefined ? path : linkedPath(path, target);
      return Promise.resolve(files.has(file) && !notExecutable.has(file));
    },
    copyNew(from, to) {
      const content = files.get(from);
      if (content === undefined) {
        return Promise.reject(new Error(`ENOENT: no such file, '${from}'`));
      }
      if (files.has(to)) {
        return Promise.resolve(false);
      }
      files.set(to, content);
      writes.push({ path: normalize(to), content });
      return Promise.resolve(true);
    },
    glob(folder, pattern) {
      const error = globErrors.get(pattern);
      if (error !== undefined) return Promise.reject(error);
      // Only the stored files are matched, so a folder never is, as on a
      // real disk; links are skipped like the real seam skips them.
      const wanted = pattern.replace(/^\.\//, "");
      const found = [...files.keys()]
        .filter((file) => !symlinks.has(file) && !linkTargets.has(file))
        .map((file) => relative(normalize(folder), file).split(sep).join("/"))
        .filter(
          (file) =>
            file !== "" &&
            !file.startsWith("../") &&
            !file.split("/").includes("node_modules") &&
            posix.matchesGlob(file, wanted),
        );
      return Promise.resolve(found);
    },
  };
}
