// The only place domain code touches the filesystem. Deliberately small and
// missing a delete method: setup never deletes anything, so
// there is no method that would let it.

import { constants, promises as fsp } from "node:fs";
import path from "node:path";

type PathKind = "missing" | "file" | "directory" | "symlink" | "other";

/** One entry of a folder, its kind read from the entry itself. */
export interface DirEntry {
  readonly name: string;
  readonly kind: Exclude<PathKind, "missing">;
}

/** What the filesystem keeps about one entry, read from the entry itself
 * (`lstat`). Two equal stamps mean nothing wrote to it in between, as far
 * as the disk's clock can tell. Every number is a bigint: times in
 * nanoseconds and Windows' file ids are larger than a number holds
 * exactly. */
export interface EntryStamp {
  readonly kind: DirEntry["kind"];
  /** With `inode`, which entry this is: a file put in another's place has
   * a different pair. */
  readonly device: bigint;
  readonly inode: bigint;
  readonly size: bigint;
  readonly mtimeNs: bigint;
  /** When the entry last changed in any way: a rename, a permission change
   * and setting `mtimeNs` back all move it. */
  readonly ctimeNs: bigint;
}

export interface FsSeam {
  /** Classifies the entry itself, never following links. Only ENOENT is missing. */
  classify(path: string): Promise<PathKind>;
  readlink(path: string): Promise<string>;
  /** The device number of the entry itself (`lstat`, never following a
   * link): a folder on another mounted filesystem has a different one.
   * Resolves undefined when the entry doesn't exist; rejects on any other
   * error, so a caller can't mistake "couldn't look" for "same device". */
  deviceId(path: string): Promise<bigint | undefined>;
  /** The entry's stamp, never following a link. Undefined when nothing is
   * there, a path through something that isn't a folder included; rejects
   * on any other error. */
  stamp(path: string): Promise<EntryStamp | undefined>;
  /** The entries of a folder, each with its kind read from the entry
   * itself: a link is a link, never its target's kind. Undefined when the
   * folder doesn't exist; rejects on any other error. */
  readdir(path: string): Promise<DirEntry[] | undefined>;
  /** The path with every symlink, `.` and `..` resolved, the way the
   * operating system names it (on Windows, long names, not 8.3 short ones).
   * Rejects when the path doesn't exist. */
  realpath(path: string): Promise<string>;
  /** Reads a file as UTF-8 text, or returns undefined if it doesn't exist. */
  readText(path: string): Promise<string | undefined>;
  /** True only for an ordinary file. A symlink (to a file, a directory, or
   * nothing), a directory and a missing path are all false: callers that read
   * a repo's own text use this to skip what is not a text file of the repo. */
  isRegularFile(path: string): Promise<boolean>;
  writeText(path: string, content: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Creates a directory and any missing parents; a no-op if it exists. */
  mkdirp(path: string): Promise<void>;
  chmod(path: string, mode: number): Promise<void>;
  /** Whether this user can execute the file, following links: the question
   * git itself asks before running a hook. A missing file is false; rejects
   * on any error but a refusal. Windows keeps no such permission, so there
   * every file that exists is true. */
  isExecutable(path: string): Promise<boolean>;
  /** Copies a file, keeping its permissions, but never over an existing
   * one: resolves false, and changes nothing, when `to` already exists. */
  copyNew(from: string, to: string): Promise<boolean>;
  /** Expands a glob pattern from `folder` the way Node's test runner
   * expands its file patterns (braces and `**` included), skipping every
   * `node_modules` folder. Resolves the matching regular files only, never
   * a folder or a link, as "/"-separated paths relative to `folder`;
   * rejects when the disk can't be read. */
  glob(folder: string, pattern: string): Promise<string[]>;
}

function isErrnoException(value: unknown): value is NodeJS.ErrnoException {
  return value instanceof Error && "code" in value;
}

/** What an entry is, from its own lstat or folder listing. */
function kindOf(entry: {
  isSymbolicLink(): boolean;
  isFile(): boolean;
  isDirectory(): boolean;
}): DirEntry["kind"] {
  if (entry.isSymbolicLink()) return "symlink";
  if (entry.isFile()) return "file";
  if (entry.isDirectory()) return "directory";
  return "other";
}

export function createFsSeam(): FsSeam {
  return {
    async classify(path) {
      try {
        return kindOf(await fsp.lstat(path));
      } catch (error) {
        if (isErrnoException(error) && error.code === "ENOENT")
          return "missing";
        throw error;
      }
    },
    readlink: (path) => fsp.readlink(path),
    async deviceId(path) {
      try {
        // As a bigint: device numbers can be larger than a number holds exactly.
        return (await fsp.lstat(path, { bigint: true })).dev;
      } catch (error) {
        if (isErrnoException(error) && error.code === "ENOENT")
          return undefined;
        throw error;
      }
    },
    async stamp(path) {
      try {
        const entry = await fsp.lstat(path, { bigint: true });
        return {
          kind: kindOf(entry),
          device: entry.dev,
          inode: entry.ino,
          size: entry.size,
          mtimeNs: entry.mtimeNs,
          ctimeNs: entry.ctimeNs,
        };
      } catch (error) {
        // ENOTDIR: a folder on the way is now a file, so nothing is there.
        if (
          isErrnoException(error) &&
          (error.code === "ENOENT" || error.code === "ENOTDIR")
        )
          return undefined;
        throw error;
      }
    },
    async readdir(path) {
      try {
        // Dirent kinds come from the entry itself, as lstat would.
        const entries = await fsp.readdir(path, { withFileTypes: true });
        return entries.map((entry) => ({
          name: entry.name,
          kind: kindOf(entry),
        }));
      } catch (error) {
        if (isErrnoException(error) && error.code === "ENOENT")
          return undefined;
        throw error;
      }
    },
    // The promise form resolves the way the native realpath does.
    realpath: (path) => fsp.realpath(path),
    async readText(path) {
      try {
        return await fsp.readFile(path, "utf8");
      } catch (error) {
        if (isErrnoException(error) && error.code === "ENOENT") {
          return undefined;
        }
        throw error;
      }
    },
    async writeText(path, content) {
      await fsp.writeFile(path, content, "utf8");
    },
    async exists(path) {
      try {
        await fsp.access(path);
        return true;
      } catch {
        return false;
      }
    },
    async isRegularFile(path) {
      try {
        return (await fsp.lstat(path)).isFile();
      } catch {
        return false;
      }
    },
    async mkdirp(path) {
      await fsp.mkdir(path, { recursive: true });
    },
    async chmod(path, mode) {
      await fsp.chmod(path, mode);
    },
    async isExecutable(path) {
      try {
        await fsp.access(path, constants.X_OK);
        return true;
      } catch (error) {
        if (
          isErrnoException(error) &&
          (error.code === "EACCES" || error.code === "ENOENT")
        )
          return false;
        throw error;
      }
    },
    async copyNew(from, to) {
      try {
        // COPYFILE_EXCL makes the check and the copy one step, so nothing
        // written in between is overwritten.
        await fsp.copyFile(from, to, constants.COPYFILE_EXCL);
        return true;
      } catch (error) {
        if (isErrnoException(error) && error.code === "EEXIST") {
          return false;
        }
        throw error;
      }
    },
    async glob(folder, pattern) {
      const found: string[] = [];
      for await (const entry of fsp.glob(pattern, {
        cwd: folder,
        withFileTypes: true,
        exclude: (skipped) => skipped.name === "node_modules",
      })) {
        if (entry.isFile()) {
          found.push(
            path
              .relative(folder, path.join(entry.parentPath, entry.name))
              .split(path.sep)
              .join("/"),
          );
        }
      }
      return found;
    },
  };
}
