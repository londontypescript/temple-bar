// Which process groups run() may still signal. A group's number can be given
// to a later command's group, and a signal can be refused. Neither can be
// arranged with real processes, so the commands here are fakes, their limits
// pass on a fake clock, and no signal leaves this process.

import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { syncBuiltinESMExports } from "node:module";
import { PassThrough } from "node:stream";
import { mock, test, type TestContext } from "node:test";

import { OutputHeld, run, StepTimedOut } from "./run.ts";

const POSIX = {
  skip: process.platform === "win32" && "Windows has no process groups",
};
/** The pid, and so the group number, of every fake command. */
const NUMBER = 4_242;
const DEADLINE = 10_000;
const CLOSE_GRACE = 1_000;

// Replaced before any fake has a number, and never restored: run()'s exit and
// signal handlers must not reach a real process by a fake's number either,
// even when a test has failed partway.
const sent: unknown[][] = [];
let refused = false;
mock.method(process, "kill", (pid: number, signal?: string | number) => {
  sent.push([pid, signal]);
  if (refused && signal === "SIGKILL")
    throw Object.assign(new Error("kill EPERM"), { code: "EPERM" });
  return true;
});
const KILL = [-NUMBER, "SIGKILL"];

class FakeCommand extends EventEmitter {
  readonly pid = NUMBER;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  unref(): void {
    // Nothing keeps Node alive here.
  }
  exits(): void {
    this.emit("exit", 0, null);
  }
  closes(): void {
    this.emit("close", 0, null);
  }
}

interface Started {
  readonly command: FakeCommand;
  /** What run() fails with. */
  readonly failure: Promise<unknown>;
}

interface World {
  readonly start: () => Started;
  readonly pass: (ms: number) => void;
}

/** Fakes `spawn` and the clock for one test. However it ends, its commands
 * end with it and run() is left listening for nothing. */
function world(t: TestContext): World {
  const listening = () =>
    ["exit", "SIGINT", "SIGTERM", "SIGHUP"].map((event) =>
      process.listenerCount(event),
    );
  const before = listening();
  sent.length = 0;
  refused = false;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const commands: FakeCommand[] = [];
  const spawn = t.mock.method(childProcess, "spawn", (() => {
    const command = new FakeCommand();
    commands.push(command);
    return command;
  }) as unknown as typeof childProcess.spawn);
  // Without this, run()'s own import of spawn stays the real one.
  syncBuiltinESMExports();
  t.after(() => {
    spawn.mock.restore();
    syncBuiltinESMExports();
    for (const command of commands) {
      command.exits();
      command.closes();
    }
    assert.deepEqual(listening(), before, "a group was never forgotten");
  });
  return {
    start: () => {
      const earlier = commands.length;
      const failure = run("no-such-command", [], {
        cwd: process.cwd(),
        env: process.env,
        step: "the step",
        deadline: DEADLINE,
        closeGrace: CLOSE_GRACE,
      }).then(
        () => undefined,
        (caught: unknown) => caught,
      );
      const command = commands[earlier];
      assert.ok(command, "run() used the real spawn, not the fake");
      return { command, failure };
    },
    pass: (ms) => {
      t.mock.timers.tick(ms);
    },
  };
}

/** Sends this process's listeners a SIGINT, with one of the program's own
 * among them unless `alone`. */
function interrupt(alone = false): void {
  const listener = () => undefined;
  if (!alone) process.on("SIGINT", listener);
  process.emit("SIGINT", "SIGINT");
  process.off("SIGINT", listener);
}

void test(
  "two commands whose groups were given the same number answer each for its own",
  POSIX,
  async (t) => {
    const { start, pass } = world(t);
    const first = start();
    first.command.exits();
    interrupt();
    assert.deepEqual(sent, [[-NUMBER, 0], KILL], "the first group is stopped");
    const second = start();

    pass(CLOSE_GRACE);
    const held = await first.failure;
    assert.ok(held instanceof OutputHeld, String(held));
    assert.match(held.message, /; it was left alone, /);
    first.command.closes();
    assert.equal(sent.length, 2, "the second group isn't the first's to stop");

    pass(DEADLINE);
    second.command.exits();
    second.command.closes();
    const late = await second.failure;
    assert.ok(late instanceof StepTimedOut, String(late));
    assert.match(late.message, /; sent SIGKILL to its process group\.\n/);
    assert.deepEqual(sent.slice(2), [KILL]);
  },
);

for (const [next, says] of [
  ["its own deadline", /; sent SIGKILL to its process group\.\n/],
  [
    "a later interrupt",
    /; its process group had already been sent SIGKILL\.\n/,
  ],
] as const)
  void test(
    `a group that couldn't be signalled on an interrupt is stopped by ${next}`,
    POSIX,
    async (t) => {
      const { start, pass } = world(t);
      const { command, failure } = start();
      refused = true;
      interrupt();
      assert.deepEqual(sent, [KILL], "tried, and refused");
      refused = false;
      if (next === "a later interrupt") interrupt();
      pass(DEADLINE);
      command.exits();
      command.closes();
      const error = await failure;
      assert.ok(error instanceof StepTimedOut, String(error));
      assert.match(error.message, says);
      // Once it has been sent, no interrupt sends it again.
      interrupt();
      assert.deepEqual(sent, [KILL, KILL]);
    },
  );

for (const refusal of [false, true])
  void test(
    `with no listener but run()'s, an interrupt is sent again${refusal ? ", though the group couldn't be signalled" : ""}`,
    POSIX,
    (t) => {
      const { start } = world(t);
      start();
      refused = refusal;
      interrupt(true);
      assert.deepEqual(sent, [KILL, [process.pid, "SIGINT"]]);
    },
  );
