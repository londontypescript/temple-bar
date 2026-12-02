// Stops a command and everything it started, saying what the stop did. Shared
// by the scaffold check's runner and the e2e tests' run(), so both stop a
// process tree the same way and report it in the same words.

import { spawn, type ChildProcess } from "node:child_process";

export interface StopOutcome {
  readonly stopped: boolean;
  readonly detail: string;
}

export interface TreeStop {
  readonly outcome: Promise<StopOutcome>;
  /** Releases the stop's timer and stops a taskkill still running, so nothing
   * keeps Node alive once the caller has given up waiting. */
  abandon(): void;
}

export interface StopRequest {
  /** The command's pid; undefined when it never started. */
  readonly pid: number | undefined;
  readonly platform: NodeJS.Platform;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** How long taskkill may take before the stop is given up on. */
  readonly limit: number;
  readonly launch?: typeof spawn;
}

export const seconds = (ms: number): string =>
  `${String(Math.round(ms / 100) / 10)} s`;

/** On POSIX the command must have been started with `detached: true`, so it
 * leads its own process group, and SIGKILL goes to the group; a descendant
 * that starts its own session escapes it. On Windows `taskkill /T` stops the
 * tree, but it can be refused (a standard account signed in over SSH is). */
export function stopTree(request: StopRequest): TreeStop {
  const { pid } = request;
  const settled = (outcome: StopOutcome): TreeStop => ({
    outcome: Promise.resolve(outcome),
    abandon: () => undefined,
  });
  if (pid === undefined)
    return settled({ stopped: true, detail: "it never started" });
  if (request.platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
      return settled({
        stopped: true,
        detail: "sent SIGKILL to its process group",
      });
    } catch (error) {
      return settled(
        (error as NodeJS.ErrnoException).code === "ESRCH"
          ? { stopped: true, detail: "its process group had already ended" }
          : {
              stopped: false,
              detail: `could not signal its process group: ${String(error)}`,
            },
      );
    }
  }
  let killer: ChildProcess | undefined;
  let timer: NodeJS.Timeout | undefined;
  const outcome = new Promise<StopOutcome>((done) => {
    timer = setTimeout(() => {
      done({
        stopped: false,
        detail: `taskkill did not finish within ${seconds(request.limit)}`,
      });
    }, request.limit);
    let started: ChildProcess;
    try {
      started = (request.launch ?? spawn)(
        "taskkill",
        ["/pid", String(pid), "/T", "/F"],
        {
          env: request.env,
          cwd: request.cwd,
          stdio: "ignore",
          windowsHide: true,
        },
      );
    } catch (error) {
      // spawn throws, rather than emitting, for some bad arguments: still an
      // outcome, never a rejection nobody handles.
      clearTimeout(timer);
      done({
        stopped: false,
        detail: `could not run taskkill: ${error instanceof Error ? error.message : String(error)}`,
      });
      return;
    }
    killer = started;
    started.on("error", (error) => {
      clearTimeout(timer);
      done({
        stopped: false,
        detail: `could not run taskkill: ${error.message}`,
      });
    });
    started.on("close", (code) => {
      clearTimeout(timer);
      done(
        code === 0
          ? { stopped: true, detail: "taskkill stopped its process tree" }
          : { stopped: false, detail: `taskkill exited ${String(code)}` },
      );
    });
  });
  return {
    outcome,
    abandon: () => {
      clearTimeout(timer);
      if (killer?.exitCode === null) {
        killer.kill();
        killer.unref();
      }
    },
  };
}
