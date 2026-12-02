// Runs a command asynchronously and collects its output. Async on purpose:
// the local registry (registry.ts) is served from this same process, so a
// blocking spawnSync would stop it answering the package manager it's
// waiting on.
//
// npm, pnpm and npx are `.cmd` shims on Windows, which only start through a
// shell. Test-only code with arguments the test itself builds, so each one
// is quoted rather than validated. The command is quoted too: Node itself
// is often under `C:\Program Files`, and cmd would split the path there.
//
// Every command has a deadline below the test's own timeout. A test that
// times out reports only that it did, so a command that hangs is stopped
// first, with its whole process tree, and the test fails naming it.

import { spawn } from "node:child_process";

import {
  seconds,
  stopTree,
  type StopOutcome,
  type TreeStop,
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
  /** Names the command in the test's log, where its start and its duration
   * are printed, and in the failure if it passes its deadline. */
  readonly step?: string;
  /** Milliseconds before the command is stopped. */
  readonly deadline?: number;
}

/** Below the 300 s most e2e tests allow, so the command's own failure is
 * reported before the test's timeout cancels the test without a word. */
const DEFAULT_DEADLINE = 240_000;

/** How long taskkill may take, then how long the output may stay open once
 * a stop has succeeded. */
const STOP_LIMIT = 15_000;
const AFTER_STOP = 5_000;
/** The most of each stream a timeout's failure quotes. */
const QUOTED = 32 * 1024;

/** A command stopped at its deadline. Thrown rather than returned as a
 * failed result, so a test expecting the command to fail can't pass on it. */
export class StepTimedOut extends Error {
  override name = "StepTimedOut";
}

function quoteForWindowsShell(arg: string): string {
  return /[\s"&|<>^]/.test(arg) ? `"${arg.replaceAll('"', '""')}"` : arg;
}

/** Writes a line to the test's log. The test runner forwards a test file's
 * stderr into its report as the file runs, so the line is there even when a
 * timeout cuts the test short. */
export function logStep(text: string): void {
  process.stderr.write(`[e2e] ${text}\n`);
}

/** The process groups of POSIX commands still running. Each command leads
 * its own group, so ending the test process doesn't end it: these are killed
 * when the test process exits or is interrupted. A group a command starts
 * itself (pnpm pack:local's own runner does) escapes this, an accepted
 * limitation. */
const liveGroups = new Set<number>();

function killLiveGroups(): void {
  for (const pid of liveGroups) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  liveGroups.clear();
}

let cleanupInstalled = false;

function installCleanup(): void {
  if (cleanupInstalled) return;
  cleanupInstalled = true;
  process.on("exit", killLiveGroups);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => {
      killLiveGroups();
      process.kill(process.pid, signal);
    });
}

export function run(
  command: string,
  args: readonly string[],
  options: RunOptions,
): Promise<RunResult> {
  const useShell = process.platform === "win32";
  const deadline = options.deadline ?? DEFAULT_DEADLINE;
  const commandLine = [command, ...args].join(" ");
  const began = Date.now();
  const name = options.step ?? commandLine;
  // Every command logs its start, so a test cut short by its own timeout
  // shows the last command begun, even one whose deadline lies beyond it.
  logStep(`start: ${name}`);
  return new Promise((resolve, reject) => {
    const child = spawn(
      useShell ? quoteForWindowsShell(command) : command,
      useShell ? args.map(quoteForWindowsShell) : [...args],
      {
        cwd: options.cwd,
        env: options.env,
        shell: useShell,
        // On POSIX the command leads its own process group, so a stop
        // reaches everything it started.
        detached: !useShell,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const group = useShell ? undefined : child.pid;
    if (group !== undefined) {
      installCleanup();
      liveGroups.add(group);
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    let exited = false;
    let closed = false;
    let treeStop: TreeStop | undefined;
    let stopOutcome: StopOutcome | undefined;
    let afterStop: NodeJS.Timeout | undefined;

    const finished = (code: number) => {
      if (options.step !== undefined)
        logStep(
          `done: ${options.step} (exit ${String(code)}, ${seconds(Date.now() - began)})`,
        );
    };
    // Every way out releases every timer and stream, so nothing keeps Node
    // alive afterwards; a process that couldn't be stopped is let go.
    const release = () => {
      settled = true;
      clearTimeout(timer);
      clearTimeout(afterStop);
      treeStop?.abandon();
      if (!closed) {
        child.stdout.destroy();
        child.stderr.destroy();
      }
      if (!exited) child.unref();
    };
    const timedOut = (problem?: string) => {
      if (settled) return;
      release();
      const elapsed = seconds(Date.now() - began);
      const stop = [stopOutcome?.detail, problem]
        .filter((part) => part !== undefined)
        .join("; ");
      logStep(`timed out: ${name} (${elapsed})`);
      reject(
        new StepTimedOut(
          [
            `${name}: did not finish within ${seconds(deadline)}; ${stop}.`,
            `command: ${commandLine}`,
            `cwd: ${options.cwd}`,
            `elapsed: ${elapsed}`,
            "--- stdout so far",
            stdout.slice(-QUOTED),
            "--- stderr so far",
            stderr.slice(-QUOTED),
          ].join("\n"),
        ),
      );
    };

    const timer = setTimeout(() => {
      // A Windows pid may belong to another process once its own has gone,
      // so a command that exited is never stopped by pid.
      if (exited && useShell) {
        timedOut(
          "it exited, but a process it started still holds its output open; nothing was stopped, since its pid may have been reused",
        );
        return;
      }
      treeStop = stopTree({
        pid: child.pid,
        platform: process.platform,
        cwd: options.cwd,
        env: options.env,
        limit: STOP_LIMIT,
      });
      void treeStop.outcome.then((outcome) => {
        stopOutcome = outcome;
        if (!outcome.stopped || closed) {
          timedOut();
          return;
        }
        afterStop = setTimeout(() => {
          timedOut(
            exited
              ? `its output was still open ${seconds(AFTER_STOP)} after the stop`
              : `it was still running ${seconds(AFTER_STOP)} after the stop`,
          );
        }, AFTER_STOP);
      });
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
    child.on("exit", () => {
      exited = true;
    });
    child.on("error", (error) => {
      if (settled) return;
      options.onOutput?.(`${error.message}\n`);
      // Without a pid it never started, and there is nothing to stop.
      if (child.pid !== undefined) return;
      exited = true;
      closed = true;
      release();
      finished(127);
      resolve({ code: 127, stdout, stderr: `${stderr}${error.message}\n` });
    });
    child.on("close", (code) => {
      if (group !== undefined) liveGroups.delete(group);
      closed = true;
      exited = true;
      if (settled) return;
      if (treeStop !== undefined) {
        // A stop under way settles once its outcome is known.
        if (stopOutcome !== undefined) timedOut();
        return;
      }
      release();
      finished(code ?? 1);
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

/** Describes a result for an assertion message. */
export function describe(result: RunResult): string {
  return `exit ${String(result.code)}\n--- stdout\n${result.stdout}\n--- stderr\n${result.stderr}`;
}
