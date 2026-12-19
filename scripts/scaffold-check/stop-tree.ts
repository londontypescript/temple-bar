// Stops a command and everything it started, saying what the stop did. Shared
// by the scaffold check's runner and the e2e tests' run(), so both stop a
// process tree the same way and report it in the same words.

import {
  spawnSync,
  type ChildProcess,
  type SpawnSyncOptions,
} from "node:child_process";

import { stopTreeFrom } from "../windows-run/remote/real.ts";

export interface StopOutcome {
  readonly stopped: boolean;
  readonly detail: string;
}

/** Runs taskkill to its end, answering as `spawnSync` does. */
export type Taskkill = (
  args: readonly string[],
  options: SpawnSyncOptions,
) => { readonly status: number | null; readonly error?: Error | undefined };

export interface StopRequest {
  /** The command itself, not its pid: only the process object can say whether
   * the pid is still the command's. */
  readonly child: Pick<ChildProcess, "pid" | "exitCode" | "signalCode">;
  readonly platform: NodeJS.Platform;
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** How long taskkill may take before the stop is given up on. */
  readonly limit: number;
  readonly taskkill?: Taskkill | undefined;
}

export const seconds = (ms: number): string =>
  `${String(Math.round(ms / 100) / 10)} s`;

/** Whether a POSIX process group still has members, to be asked as its leader
 * exits: without any, its number can be given to another group at any time and
 * must never be signalled again. Any error means no: macOS answers EPERM, not
 * ESRCH, when the members have only just ended. */
export function hasMembers(group: number): boolean {
  try {
    process.kill(-group, 0);
    return true;
  } catch {
    return false;
  }
}

const runTaskkill: Taskkill = (args, options) =>
  spawnSync("taskkill", args, options);

/** On POSIX the command must have been started with `detached: true`, so it
 * leads its own process group, and SIGKILL goes to the group; a descendant
 * that starts its own group or session escapes it. On Windows `taskkill /T`
 * stops the tree, but it can be refused (a standard account signed in over
 * SSH is), and it can't reach a descendant whose parent has exited.
 *
 * Nothing else in this process runs until taskkill ends: that is what keeps
 * the pid the command's own (stopTreeFrom says how). */
export function stopTree(request: StopRequest): StopOutcome {
  const { pid } = request.child;
  if (pid === undefined) return { stopped: true, detail: "it never started" };
  return request.platform === "win32"
    ? stopWindowsTree(request, pid)
    : stopGroup(pid);
}

/** Sends SIGKILL to a POSIX process group. Stopped means it was sent or had
 * no one left to reach, so the group is never to be signalled again. */
export function stopGroup(group: number): StopOutcome {
  try {
    process.kill(-group, "SIGKILL");
    return { stopped: true, detail: "sent SIGKILL to its process group" };
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ESRCH")
      return { stopped: true, detail: "its process group had already ended" };
    // macOS answers EPERM both for a group whose processes have all just
    // ended and for one it won't let us signal, so neither is assumed.
    const meaning =
      code === "EPERM"
        ? " (its processes may have just ended, or may not be ours to signal)"
        : "";
    return {
      stopped: false,
      detail: `could not signal its process group: ${String(error)}${meaning}`,
    };
  }
}

function stopWindowsTree(request: StopRequest, pid: number): StopOutcome {
  let outcome: StopOutcome = {
    stopped: false,
    detail:
      "it had already exited, so nothing was stopped: its pid may be another process's by now",
  };
  stopTreeFrom(request.child, pid, (args) => {
    outcome = taskkill(request, args);
    return outcome.stopped ? 0 : 1;
  });
  return outcome;
}

function taskkill(request: StopRequest, args: readonly string[]): StopOutcome {
  try {
    const { status, error } = (request.taskkill ?? runTaskkill)(args, {
      env: request.env,
      cwd: request.cwd,
      stdio: "ignore",
      windowsHide: true,
      timeout: request.limit,
      killSignal: "SIGKILL",
    });
    if (error !== undefined) throw error;
    return status === 0
      ? { stopped: true, detail: "taskkill stopped its process tree" }
      : { stopped: false, detail: `taskkill exited ${String(status)}` };
  } catch (error) {
    // Some bad arguments are thrown rather than returned: an outcome too.
    const late = (error as NodeJS.ErrnoException).code === "ETIMEDOUT";
    return {
      stopped: false,
      detail: late
        ? `taskkill did not finish within ${seconds(request.limit)}`
        : `could not run taskkill: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}
