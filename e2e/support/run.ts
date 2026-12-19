// Runs a command asynchronously and collects its output. Async on purpose:
// the local registry (registry.ts) is served from this same process, so a
// blocking call would stop it answering the package manager it's waiting on.
//
// npm, pnpm and npx are `.cmd` shims on Windows, which only start through a
// shell. Test-only code with arguments the test itself builds, so each one
// is quoted rather than validated. The command is quoted too: Node itself
// is often under `C:\Program Files`, and cmd would split the path there.
//
// Every command has a deadline, at which it is stopped with everything it
// started. A command that hangs is then reported in one of two ways:
//
// - By the command's own deadline, when it started early enough: before the
//   test's timeout, less the deadline, less 20 s for the stop. The test fails
//   with StepTimedOut: the step, command, folder, elapsed time, what was
//   stopped and the end of each stream. The log has `[e2e] start:`, then
//   `[e2e] timed out:` with the same message.
// - By the test's own timeout, when the step started later or the hang is in
//   the test's own code. The test says only `test timed out after 300000ms`
//   and counts as cancelled: no step, no output. The log's last
//   `[e2e] start:` has no `[e2e] done:` after it, which names the step. The
//   command runs on to its own deadline, and only then is it stopped and
//   logged; errors after that come from the test's clean-up, and are noise.
//
// What this can't promise:
//
// - Deadlines are per command: none knows what is left of its test's time.
// - POSIX: a descendant that starts its own group or session escapes the
//   stop, including a command started by a run() inside the command. And a
//   group with members left when the command exited, which empties during the
//   close grace, could in theory have its number reused within those seconds.
// - Windows: taskkill can't reach a descendant whose parent has exited, and
//   it can be refused. Once the command itself has exited nothing is stopped,
//   since its pid may be another process's.
// - Windows: nothing is cleaned up when the test process itself is killed. On
//   any system, SIGKILL on the test process skips the clean-up.

import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import {
  hasMembers,
  seconds,
  stopGroup,
  stopTree,
  type StopOutcome,
} from "../../scripts/scaffold-check/stop-tree.ts";

export interface RunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOptions {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  /** Called with each piece of output as it arrives, so a command that
   * hangs still leaves what it printed. */
  readonly onOutput?: (text: string) => void;
  /** Names the command in the test's log and in its failures; the command
   * line does otherwise. */
  readonly step?: string;
  /** Milliseconds before the command is stopped. */
  readonly deadline?: number;
  /** Milliseconds the output may stay open once the command has exited. */
  readonly closeGrace?: number;
}

/** Below the 300 s most e2e tests allow, so the command's own failure is
 * reported before the test's timeout cancels the test without a word. */
const DEFAULT_DEADLINE = 240_000;
const DEFAULT_CLOSE_GRACE = 15_000;

/** How long taskkill may take, then how long the output may stay open once
 * a stop has succeeded. */
const STOP_LIMIT = 15_000;
const AFTER_STOP = 5_000;
/** The most of each stream a failure quotes, in characters. */
const QUOTED = 32 * 1024;

/** A command stopped at its deadline. Thrown rather than returned as a
 * failed result, so a test expecting the command to fail can't pass on it. */
export class StepTimedOut extends Error {
  override name = "StepTimedOut";
}

/** A command that exited, leaving a process that kept its output open. Thrown
 * for the same reason: the result can't be trusted, whatever the exit code. */
export class OutputHeld extends Error {
  override name = "OutputHeld";
}

function quoteForWindowsShell(arg: string): string {
  return /[\s"&|<>^]/.test(arg) ? `"${arg.replaceAll('"', '""')}"` : arg;
}

/** Writes a line to the test's log. The test runner keeps a test file's
 * stderr even when a timeout cuts the test short, but holds its lines back
 * until every earlier file has finished, so they can appear long after they
 * were written. */
export function logStep(text: string): void {
  process.stderr.write(`[e2e] ${text}\n`);
}

/** The process group a POSIX command leads. An object, not the bare number,
 * which the system can give to a later command's group: each command then
 * answers only for its own. */
interface Group {
  readonly number: number;
}

/** The groups that are still ours to signal. A group leaves for good once it
 * has been sent SIGKILL, by any path, or has no members when its leader
 * exits: after that its number can be another group's, so whatever signals a
 * group first checks that it is here.
 *
 * Each command leads its own group, so ending the test process doesn't end
 * it: these are killed when the test process exits or is interrupted.
 * Listened for only while there is one, since a program that packs (the
 * scaffold check does) has signal handling of its own. */
const liveGroups = new Set<Group>();
const ENDING_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

function watchGroup(number: number): Group {
  const group = { number };
  if (liveGroups.size === 0) {
    process.on("exit", killLiveGroups);
    for (const signal of ENDING_SIGNALS)
      process.prependOnceListener(signal, endOnSignal);
  }
  liveGroups.add(group);
  return group;
}

function forgetGroup(group: Group): void {
  if (!liveGroups.delete(group) || liveGroups.size > 0) return;
  process.off("exit", killLiveGroups);
  for (const signal of ENDING_SIGNALS) process.off(signal, endOnSignal);
}

/** A group that couldn't be signalled stays: its command may still be
 * running, so its own deadline must still try. */
function killLiveGroups(): void {
  for (const group of [...liveGroups])
    if (stopGroup(group.number).stopped) forgetGroup(group);
}

/** Listening for a signal cancels its usual effect, so with no one else
 * listening it is sent again. Run first, before a one-shot listener of the
 * program's own has removed itself and can't be counted. When the program
 * lives on with a group it couldn't signal, it listens again. */
function endOnSignal(signal: NodeJS.Signals): void {
  killLiveGroups();
  if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
  else if (liveGroups.size > 0)
    process.prependOnceListener(signal, endOnSignal);
}

export function run(
  command: string,
  args: readonly string[],
  options: RunOptions,
): Promise<RunResult> {
  const windows = process.platform === "win32";
  const deadline = options.deadline ?? DEFAULT_DEADLINE;
  const closeGrace = options.closeGrace ?? DEFAULT_CLOSE_GRACE;
  const commandLine = [command, ...args].join(" ");
  const name = options.step ?? commandLine;
  const began = Date.now();
  const elapsed = () => seconds(Date.now() - began);
  logStep(`start: ${name}`);
  return new Promise((resolve, reject) => {
    const child = spawn(
      windows ? quoteForWindowsShell(command) : command,
      windows ? args.map(quoteForWindowsShell) : [...args],
      {
        cwd: options.cwd,
        env: options.env,
        shell: windows,
        // On POSIX the command leads its own process group, so a stop
        // reaches everything it started.
        detached: !windows,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const group =
      windows || child.pid === undefined ? undefined : watchGroup(child.pid);
    let stdout = "";
    let stderr = "";
    let exited = false;
    let closed = false;
    let settled = false;
    /** What the stop did, once the deadline has passed. */
    let stop: StopOutcome | undefined;
    /** The close grace or the wait after a stop: never both, because an exit
     * cancels the deadline and a stop starts no grace. */
    let wait: NodeJS.Timeout | undefined;

    const ours = () => group !== undefined && liveGroups.has(group);
    const stopCommand = (): StopOutcome => {
      if (group !== undefined && !ours())
        return {
          stopped: true,
          detail: "its process group had already been sent SIGKILL",
        };
      const outcome = stopTree({
        child,
        platform: process.platform,
        cwd: options.cwd,
        env: options.env,
        limit: STOP_LIMIT,
      });
      if (group !== undefined && outcome.stopped) forgetGroup(group);
      return outcome;
    };

    // The one way out: every path settles here once, releasing every timer
    // and stream so nothing keeps Node alive afterwards. A process that
    // couldn't be stopped is let go.
    const settle = () => {
      settled = true;
      clearTimeout(timer);
      clearTimeout(wait);
      if (!closed) {
        child.stdout.destroy();
        child.stderr.destroy();
      }
      if (!exited) child.unref();
    };
    const finish = (code: number) => {
      settle();
      logStep(`done: ${name} (exit ${String(code)}, ${elapsed()})`);
      resolve({ code, stdout, stderr });
    };
    // The whole message goes to the log too: once the test's own timeout has
    // fired, nobody is waiting for the rejection.
    const fail = (
      Failure: typeof StepTimedOut | typeof OutputHeld,
      what: string,
    ) => {
      settle();
      const message = [
        `${name}: ${what}.`,
        `command: ${commandLine}`,
        `cwd: ${options.cwd}`,
        `elapsed: ${elapsed()}`,
        "--- stdout so far",
        stdout.slice(-QUOTED),
        "--- stderr so far",
        stderr.slice(-QUOTED),
      ].join("\n");
      logStep(
        `${Failure === StepTimedOut ? "timed out" : "output held"}: ${message}`,
      );
      reject(new Failure(message));
    };
    const timedOut = (...details: string[]) => {
      fail(
        StepTimedOut,
        [`did not finish within ${seconds(deadline)}`, ...details].join("; "),
      );
    };

    const timer = setTimeout(() => {
      const { stopped, detail } = (stop = stopCommand());
      if (!stopped) {
        timedOut(detail);
        return;
      }
      wait = setTimeout(() => {
        const problem = exited
          ? "its output was still open"
          : "it was still running";
        timedOut(detail, `${problem} ${seconds(AFTER_STOP)} after the stop`);
      }, AFTER_STOP);
    }, deadline);

    // Decoded per stream, so a character split across two chunks survives.
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (text: string) => {
      stdout += text;
      options.onOutput?.(text);
    });
    child.stderr.on("data", (text: string) => {
      stderr += text;
      options.onOutput?.(text);
    });
    child.on("exit", (code, signal) => {
      exited = true;
      if (settled) {
        if (group !== undefined) forgetGroup(group);
        return;
      }
      if (stop !== undefined) return;
      clearTimeout(timer);
      const after = elapsed();
      if (group !== undefined && ours() && !hasMembers(group.number))
        forgetGroup(group);
      wait = setTimeout(() => {
        // Asked now, not at the exit: a signal to this process may have
        // ended the group since, leaving a holder outside it.
        const done = ours()
          ? stopCommand().detail
          : `it was left alone, since the command's ${windows ? "pid" : "process group number"} may be another's by now`;
        fail(
          OutputHeld,
          `exited ${String(code ?? signal)} after ${after}, but a process it started still held its output ${seconds(closeGrace)} later; ${done}`,
        );
      }, closeGrace);
    });
    child.on("error", (error) => {
      if (settled) return;
      options.onOutput?.(`${error.message}\n`);
      // Without a pid it never started, and there is nothing to stop.
      if (child.pid !== undefined) return;
      stderr += `${error.message}\n`;
      exited = true;
      closed = true;
      finish(127);
    });
    child.on("close", (code) => {
      closed = true;
      if (group !== undefined) forgetGroup(group);
      if (settled) return;
      if (stop === undefined) finish(code ?? 1);
      else timedOut(stop.detail);
    });
  });
}

/** Describes a result for an assertion message. */
export function describe(result: RunResult): string {
  return `exit ${String(result.code)}\n--- stdout\n${result.stdout}\n--- stderr\n${result.stderr}`;
}

/** Whether a process exists. Only ESRCH says it doesn't: any other error is
 * thrown, never read as gone. */
export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

/** Whether a process ends soon: a stopped one can take a moment to leave the
 * process table. */
export async function ends(pid: number): Promise<boolean> {
  for (let i = 0; i < 100 && running(pid); i++) await delay(100);
  return !running(pid);
}
