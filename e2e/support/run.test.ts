// A command that hangs is stopped at its deadline with everything it started,
// and the test fails naming the step, rather than timing out in silence. One
// that exits but leaves a process holding its output fails too, saying so,
// and nothing is stopped by a number that may be another process's.

import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

import {
  describe,
  ends,
  OutputHeld,
  run,
  running,
  StepTimedOut,
  type RunOptions,
  type RunResult,
} from "./run.ts";

const WINDOWS = process.platform === "win32";
/** Twice as long as any process here lives by itself, so a stop that never
 * comes fails a test with its own message, not by this limit. */
const LIMITED = { timeout: 120_000 };
const POSIX = {
  ...LIMITED,
  skip: WINDOWS && "Windows has no process groups",
};
/** For a command whose deadline isn't the point: it and its stop still end
 * before the test's own limit. */
const DEADLINE = 60_000;

// Says its pid and holds its output open until the stop file appears. It ends
// itself after a minute, so a stop that regresses can't leave it for good,
// and it is never ended by its pid, which a test could get wrong.
const HOLDER = `
const { existsSync, writeSync } = require("node:fs");
writeSync(1, "holder " + process.pid + "\\n");
setInterval(() => { if (existsSync(process.argv[2])) process.exit(); }, 50);
setTimeout(() => process.exit(), 60000);
`;

// Starts a holder with its own output for each group named, the command's own
// or a new one, then exits at once or stays. Holders run outside the test's
// folder, which Windows couldn't delete under them. There, a child
// that Node didn't start detached is killed when Node exits, so a holder that
// must outlive its command is detached.
const COMMAND = `
const { spawn } = require("node:child_process");
const [holder, stop, groups, then] = process.argv.slice(2);
const started = groups.split("+").map((group) => spawn(process.execPath, [holder, stop], {
  cwd: require("node:path").dirname(process.execPath),
  detached: group === "new-group" || (process.platform === "win32" && then === "exits"),
  stdio: ["ignore", "inherit", "inherit"],
  windowsHide: true,
}).pid);
require("node:fs").writeSync(1, "command " + process.pid + " started " + started.join(" ") + "\\n");
if (then === "exits") process.exit(0);
setTimeout(() => {}, 60000);
`;

interface World {
  readonly dir: string;
  /** Writes a script into the test's folder. */
  readonly script: (name: string, text: string) => string;
  readonly stopFile: string;
  readonly holder: string;
  /** The holders to wait for once the test is over. */
  readonly holders: number[];
  /** Runs COMMAND, whose result is the failure the test expects. */
  readonly fails: (
    groups: "same-group" | "new-group" | "same-group+new-group",
    then: "exits" | "stays",
    options: Partial<RunOptions>,
  ) => Promise<{ error: unknown; command: number; holder: number }>;
}

/** A folder, and the end of any holder left in it once the test is over. */
function world(t: TestContext): World {
  const dir = mkdtempSync(path.join(tmpdir(), "e2e-run-"));
  const script = (name: string, text: string) => {
    const file = path.join(dir, name);
    writeFileSync(file, text);
    return file;
  };
  const stopFile = path.join(dir, "stop");
  const holder = script("holder.cjs", HOLDER);
  const command = script("command.cjs", COMMAND);
  const holders: number[] = [];
  t.after(async () => {
    writeFileSync(stopFile, "");
    for (const pid of holders) assert.ok(await ends(pid), "a holder is left");
    rmSync(dir, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  });
  return {
    dir,
    script,
    stopFile,
    holder,
    holders,
    fails: async (groups, then, options) => {
      const error = await run(
        process.execPath,
        [command, holder, stopFile, groups, then],
        {
          cwd: dir,
          env: process.env,
          step: "the step",
          deadline: DEADLINE,
          ...options,
        },
      ).then(
        (result) => assert.fail(`reported as finished: ${describe(result)}`),
        (caught: unknown) => caught,
      );
      const pids = /command (\d+) started ([\d ]+)/.exec(String(error));
      assert.ok(pids, `the output so far is quoted:\n${String(error)}`);
      const started = (pids[2] ?? "").split(" ").map(Number);
      holders.push(...started);
      // The last started is the one outside the group, when there are two.
      const last = started.at(-1) ?? NaN;
      return { error, command: Number(pids[1]), holder: last };
    },
  };
}

/** Every signal sent from this process, as `[pid, signal]`. */
function signals(t: TestContext): () => unknown[][] {
  const kill = t.mock.method(process, "kill");
  return () => kill.mock.calls.map((call) => call.arguments);
}

/** Waits for a run, sending this process a SIGINT it lives through once it
 * has sent a process group `signal`. A run that is over first fails the test:
 * the SIGINT would come too late, and could reach whatever runs next. */
async function interrupted<T>(
  pending: Promise<T>,
  sent: () => unknown[][],
  signal: string | number,
): Promise<T> {
  const over = pending.then(
    () => true,
    () => true,
  );
  while (!sent().some(([pid, what]) => Number(pid) < 0 && what === signal))
    if (await Promise.race([over, delay(20, false)])) {
      await pending; // Its own failure first, if it has one.
      assert.fail(`the run was over before it sent a group ${String(signal)}`);
    }
  const heard = once(process, "SIGINT");
  process.kill(process.pid, "SIGINT");
  await heard;
  return pending;
}

const groupKills = (sent: unknown[][]) =>
  sent.filter(([, signal]) => signal === "SIGKILL");

void test(
  "a command past its deadline fails naming its step, command and output so far, and leaves nothing running",
  LIMITED,
  async (t) => {
    const { fails, dir } = world(t);
    // Long enough for a loaded runner to start both processes first.
    const { error, command, holder } = await fails("same-group", "stays", {
      deadline: 10_000,
    });
    assert.ok(error instanceof StepTimedOut, String(error));
    const { message } = error;
    assert.match(message, /^the step: did not finish within 10 s; /);
    assert.ok(message.includes(`\ncommand: ${process.execPath} `), message);
    assert.ok(message.includes(`\ncwd: ${dir}\n`), message);
    assert.match(message, /^elapsed: \d+(\.\d)? s$/m);
    for (const pid of [command, holder])
      assert.ok(await ends(pid), `process ${String(pid)} is still running`);
  },
);

void test(
  "a command that exits, leaving a child that holds its output, fails saying it exited",
  LIMITED,
  async (t) => {
    const { fails } = world(t);
    const sent = signals(t);
    const { error, command, holder } = await fails("same-group", "exits", {
      closeGrace: 1_000,
    });
    assert.ok(error instanceof OutputHeld, String(error));
    assert.match(
      error.message,
      /^the step: exited 0 after [\d.]+ s, but a process it started still held its output 1 s later; /,
    );
    if (WINDOWS) {
      assert.match(
        error.message,
        /; it was left alone, since the command's pid/,
      );
      assert.ok(running(holder), "the child is left alone on Windows");
      return;
    }
    assert.match(error.message, /; sent SIGKILL to its process group\.\n/);
    assert.deepEqual(groupKills(sent()), [[-command, "SIGKILL"]]);
    assert.ok(await ends(holder), "the child is still running");
  },
);

void test(
  "a process group that was empty when its command exited is never signalled",
  POSIX,
  async (t) => {
    const { fails } = world(t);
    const sent = signals(t);
    const { error, command, holder } = await fails("new-group", "exits", {
      closeGrace: 1_000,
    });
    assert.ok(error instanceof OutputHeld, String(error));
    assert.match(
      error.message,
      /^the step: exited 0 after .*; it was left alone, since the command's process group number may/,
    );
    // The holder survives either way: only the calls show what was sent.
    assert.deepEqual(
      sent().filter(([pid]) => pid === -command),
      [[-command, 0]],
      "the group was asked about once, and never signalled",
    );
    assert.ok(running(holder), "a process in another group is left alone");
  },
);

for (const stopped of ["at the deadline", "in the close grace"] as const)
  void test(
    `a process group is signalled once, though this process is interrupted after a stop ${stopped}`,
    POSIX,
    async (t) => {
      const { fails } = world(t);
      const sent = signals(t);
      if (stopped === "at the deadline") {
        // Interrupted in the 5 s the output may stay open after the stop.
        const { command } = await interrupted(
          fails("new-group", "stays", { deadline: 10_000 }),
          sent,
          "SIGKILL",
        );
        assert.deepEqual(groupKills(sent()), [[-command, "SIGKILL"]]);
        return;
      }
      // Here the interrupt is what stops the group, once the exit has shown
      // it to have members, and a holder outside it keeps the output open.
      const { error, command, holder } = await interrupted(
        fails("same-group+new-group", "exits", { closeGrace: 5_000 }),
        sent,
        0,
      );
      assert.deepEqual(groupKills(sent()), [[-command, "SIGKILL"]]);
      assert.ok(error instanceof OutputHeld, String(error));
      assert.match(
        error.message,
        /^the step: exited 0 .*; it was left alone, /,
      );
      assert.ok(running(holder), "a process in another group is left alone");
    },
  );

// The second is open past the deadline, which the exit must have cancelled.
// The margins are wide on both sides: a slow start only moves the close later
// within its minute of grace.
for (const [when, ms] of [
  ["at once", 500],
  ["after its deadline has passed", 13_000],
] as const)
  void test(
    `output that closes within the grace is returned whole, ${when}`,
    LIMITED,
    async (t) => {
      const { dir, script } = world(t);
      const last = script(
        "last.cjs",
        `setTimeout(() => { console.log("last"); }, Number(process.argv[2]));`,
      );
      const first = script(
        "first.cjs",
        // Detached on Windows, as in COMMAND, or it would end with this one.
        `console.log("first");
        const options = { detached: process.platform === "win32", stdio: "inherit", windowsHide: true };
        require("node:child_process").spawn(process.execPath, process.argv.slice(2), options).unref();`,
      );
      const began = Date.now();
      const result = await run(process.execPath, [first, last, String(ms)], {
        cwd: dir,
        env: process.env,
        deadline: 10_000,
        closeGrace: 60_000,
      });
      assert.deepEqual(result, {
        code: 0,
        stdout: "first\nlast\n",
        stderr: "",
      });
      assert.ok(Date.now() - began >= ms, "the output was open that long");
    },
  );

void test(
  "a command that exits while its stop is settling fails once, about its deadline",
  LIMITED,
  async (t) => {
    const { fails } = world(t);
    const log = t.mock.method(process.stderr, "write");
    // The holder is out of a group stop's reach, so the output stays open
    // after the command is killed, well past a close grace this short.
    const { error } = await fails("new-group", "stays", {
      deadline: 10_000,
      closeGrace: 100,
    });
    assert.ok(error instanceof StepTimedOut, String(error));
    assert.match(error.message, /^the step: did not finish within 10 s; /);
    if (!WINDOWS)
      assert.match(error.message, /; its output was still open 5 s after /);
    const failures = log.mock.calls
      .map((call) => String(call.arguments[0]))
      .filter((line) => !line.startsWith("[e2e] start: "));
    assert.equal(failures.length, 1, failures.join("\n"));
    assert.equal(failures[0], `[e2e] timed out: ${error.message}\n`);
  },
);

// A separate process that runs a holder through run(), then ends itself one
// way or is sent a signal. Its own run() is what must not leave the holder.
const INTERRUPTED = `
import { run } from ${JSON.stringify(pathToFileURL(path.join(import.meta.dirname, "run.ts")).href)};
const [holder, stop, how, listener] = process.argv.slice(2);
const heard = () => console.log("listener ran");
if (listener === "lasting") process.on(how, heard);
if (listener === "one-shot") process.once(how, heard);
const result = await run(process.execPath, [holder, stop], {
  cwd: process.cwd(),
  env: process.env,
  deadline: 30_000,
  onOutput: (text) => {
    process.stdout.write(text);
    if (how === "exit") process.exit(7);
    process.kill(process.pid, how);
  },
});
console.log("lived on, exit " + result.code);
`;

async function interrupt(
  t: TestContext,
  how: string,
  listener = "none",
): Promise<RunResult> {
  const { dir, script, holder, holders, stopFile } = world(t);
  const result = await run(
    process.execPath,
    [script("main.mjs", INTERRUPTED), holder, stopFile, how, listener],
    { cwd: dir, env: process.env, deadline: DEADLINE },
  );
  const pid = Number(/holder (\d+)/.exec(result.stdout)?.[1]);
  assert.ok(pid, describe(result));
  holders.push(pid);
  assert.ok(await ends(pid), "the command is still running");
  return result;
}

for (const how of ["SIGINT", "SIGTERM", "SIGHUP", "exit"])
  void test(
    `a test process ended by ${how} takes its command with it`,
    POSIX,
    async (t) => {
      const result = await interrupt(t, how);
      // run() gives 1 for a process ended by a signal.
      assert.equal(result.code, how === "exit" ? 7 : 1, describe(result));
      assert.doesNotMatch(result.stdout, /lived on/);
    },
  );

for (const listener of ["lasting", "one-shot"])
  void test(
    `a program with a ${listener} SIGINT listener of its own decides what SIGINT does`,
    POSIX,
    async (t) => {
      const result = await interrupt(t, "SIGINT", listener);
      assert.equal(result.code, 0, describe(result));
      assert.equal(result.stdout.match(/listener ran/g)?.length, 1);
      assert.match(result.stdout, /lived on, exit 1/);
    },
  );
