// Shared child-process runner used by the git and gh seams (src/seams/git.ts,
// src/seams/gh.ts). Both need the same "never throw, tell a spawn failure
// apart from a non-zero exit" behaviour, so it lives once here instead of
// being duplicated in each seam.

import { execFile } from "node:child_process";
import type { Writable } from "node:stream";

export interface ExecOutcome {
  /** Process exit code, or null when there is none to trust: the process could
   * not be started, it was killed (by a signal, or for printing more than the
   * runner holds), or it exited 0 although writing its input failed for a
   * reason other than the process closing its stdin. */
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
  /** True when the executable itself could not be found on PATH. */
  readonly notFound: boolean;
}

export interface ExecOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** Written to the child's stdin, which is then closed. */
  readonly input?: string;
}

function isErrnoException(value: unknown): value is NodeJS.ErrnoException {
  return value instanceof Error && "code" in value;
}

/** What a write to a child's stdin fails with once the child has closed it. */
const CLOSED_PIPE_CODES: ReadonlySet<string | undefined> = new Set([
  "EPIPE",
  "EOF",
  "ECONNRESET",
]);

/**
 * True when a write failed only because the child stopped reading: it exited,
 * or closed its stdin. Nothing but the child's side holds the other end, so
 * each of these codes can mean nothing else:
 *
 * - EPIPE is the usual one, on every system.
 * - EOF is Windows', when the pipe closes while a write is waiting for the
 *   child to read: libuv translates "broken pipe" to EOF there.
 * - ECONNRESET is Linux's, where Node makes a child's stdin a socket pair.
 *   Closing one end with data still unread marks the other as reset, and a
 *   write that was already under way can report that instead of EPIPE.
 */
function isClosedPipe(error: Error): boolean {
  return isErrnoException(error) && CLOSED_PIPE_CODES.has(error.code);
}

/**
 * Writes `input` to a child's stdin and closes it. Resolves once stdin has
 * closed, after which it can't report an error any more, with the error that
 * stopped the write, if any. A child that stops reading early isn't an error:
 * its exit code says whether it minded.
 */
function writeInput(
  stdin: Writable,
  input: string,
): Promise<Error | undefined> {
  return new Promise((resolve) => {
    let failure: Error | undefined;
    stdin.on("error", (error) => {
      if (!isClosedPipe(error)) failure = error;
    });
    stdin.on("close", () => {
      resolve(failure);
    });
    stdin.end(input);
  });
}

/** `outcome`, made a failure that names `error` in its stderr. */
function withInputFailure(outcome: ExecOutcome, error: Error): ExecOutcome {
  const separator =
    outcome.stderr === "" || outcome.stderr.endsWith("\n") ? "" : "\n";
  return {
    ...outcome,
    // The child may have acted on part of its input, so its 0 isn't a success.
    code: outcome.code === 0 ? null : outcome.code,
    stderr: `${outcome.stderr}${separator}could not write the command's input: ${error.message}\n`,
  };
}

/**
 * Runs `command` with `args`, resolving instead of rejecting on any outcome:
 * a clean exit, a non-zero exit, a failure to write its input, or a failure to
 * spawn the executable at all (for example because it isn't installed).
 * Callers that care about a missing executable distinctly (the gh seam) read
 * `notFound`.
 */
export async function runCommand(
  command: string,
  args: readonly string[],
  options: ExecOptions,
): Promise<ExecOutcome> {
  let inputWritten: Promise<Error | undefined> = Promise.resolve(undefined);
  const outcome = await new Promise<ExecOutcome>((resolve) => {
    const child = execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        windowsHide: true,
        // The 1 MiB default would turn a long `git log` into a failure.
        maxBuffer: 64 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error === null) {
          resolve({ code: 0, stdout, stderr, notFound: false });
          return;
        }

        const errno = isErrnoException(error) ? error.code : undefined;
        if (typeof errno === "number") {
          resolve({ code: errno, stdout, stderr, notFound: false });
          return;
        }

        // There is no meaningful exit code here. The process never started
        // (a string `code` such as ENOENT or EACCES), was killed for passing
        // `maxBuffer` (ERR_CHILD_PROCESS_STDIO_MAXBUFFER), or was killed by a
        // signal (a null `code`).
        resolve({
          code: null,
          stdout,
          stderr,
          notFound: errno === "ENOENT",
        });
      },
    );
    if (options.input !== undefined && child.stdin) {
      inputWritten = writeInput(child.stdin, options.input);
    }
  });

  // The child can finish before its stdin reports an error, so wait for both.
  const inputError = await inputWritten;
  return inputError === undefined || outcome.notFound
    ? outcome
    : withInputFailure(outcome, inputError);
}
