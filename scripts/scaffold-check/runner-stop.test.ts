// Every wait the runner makes has a limit. A stop that fails, or output that
// never closes, ends in a named failure instead of a hang, and the runner only
// says a process tree was stopped when the stop reported it.

import assert from "node:assert/strict";
import { spawn, type SpawnSyncOptions } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import {
  CleanupFailed,
  createRunner,
  Interrupted,
  type Limits,
} from "./runner.ts";
import type { Taskkill } from "./stop-tree.ts";

const QUICK: Limits = { stop: 300, afterStop: 300, closeGrace: 300 };

/** A child process the test drives by hand, so the order of exit, close and
 * timers is exact rather than left to how fast a machine starts Node. */
class FakeChild extends EventEmitter {
  readonly pid = 4242;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  exitCode: number | null = null;
  readonly signalCode = null;
  unrefed = 0;
  unref(): void {
    this.unrefed++;
  }
  finish(code: number): void {
    this.exitCode = code;
    this.emit("exit", code, null);
  }
}

interface Fakes {
  readonly launch: typeof spawn;
  readonly primary: FakeChild;
  /** The options of every taskkill run. */
  readonly kills: SpawnSyncOptions[];
  readonly taskkill: Taskkill;
}

/** Fakes the command and every taskkill, which `answer`s before anything else
 * runs, as the real one does. What the command does because of it comes
 * after, so an answer that ends the command does it in `setImmediate`. */
function fakes(
  answer: (primary: FakeChild) => ReturnType<Taskkill> = () => ({ status: 0 }),
): Fakes {
  const primary = new FakeChild();
  const kills: SpawnSyncOptions[] = [];
  return {
    launch: (() => primary) as unknown as typeof spawn,
    primary,
    kills,
    taskkill: (_args, options) => {
      kills.push(options);
      return answer(primary);
    },
  };
}

const windows = (world: Fakes, limits = QUICK) =>
  createRunner("win32", world.launch, limits, world.taskkill);

/** spawnSync's answer when it stopped a taskkill at its time limit. */
const NEVER_FINISHED = {
  status: null,
  error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }),
};

const request = (deadline: number, signal?: AbortSignal) => ({
  command: "node.exe",
  args: [],
  cwd: tmpdir(),
  env: process.env,
  deadline,
  ...(signal === undefined ? {} : { signal }),
});

for (const stop of ["deadline", "interrupt"] as const) {
  void test(`a taskkill that never finishes is given up on, on ${stop}, and named`, async () => {
    const world = fakes(() => NEVER_FINISHED);
    const controller = new AbortController();
    const pending = windows(world)(
      request(stop === "deadline" ? 20 : 60_000, controller.signal),
    );
    if (stop === "interrupt") controller.abort();
    const error = await pending.then(
      () => assert.fail("a stop that never finished was reported as done"),
      (caught: unknown) => caught,
    );
    assert.ok(
      error instanceof (stop === "deadline" ? CleanupFailed : Interrupted),
    );
    assert.match(String(error), /taskkill did not finish within 0\.3 s/);
    if (stop === "interrupt")
      assert.match(String(error), /could not confirm the command stopped/);
    assert.equal(world.kills.length, 1);
    assert.equal(world.kills[0]?.timeout, 300, "a stuck taskkill is stopped");
    assert.equal(
      world.primary.unrefed,
      1,
      "the command is let go, not awaited",
    );
  });
}

void test("a refused taskkill fails at once, without waiting out the limits", async () => {
  const world = fakes(() => ({ status: 1 }));
  const error = await windows(world, {
    stop: 60_000,
    afterStop: 60_000,
    closeGrace: 60_000,
  })(request(20)).then(
    () => assert.fail("a refused stop was reported as done"),
    (caught: unknown) => caught,
  );
  assert.ok(error instanceof CleanupFailed);
  assert.match(String(error), /taskkill exited 1/);
  assert.doesNotMatch(String(error), /still running/);
});

void test("a taskkill that throws as it starts fails with its reason, never an unhandled rejection", async () => {
  const world = fakes(() => {
    throw new Error("spawn EINVAL");
  });
  const error = await windows(world)(request(20)).then(
    () => assert.fail("a stop that never started was reported as done"),
    (caught: unknown) => caught,
  );
  assert.ok(error instanceof CleanupFailed);
  assert.match(String(error), /could not run taskkill: spawn EINVAL/);
});

void test("a successful taskkill on deadline returns a timed-out result", async () => {
  const world = fakes((primary) => {
    setImmediate(() => {
      primary.finish(1);
      primary.emit("close", 1, null);
    });
    return { status: 0 };
  });
  const result = await windows(world)(request(20));
  assert.equal(result.timedOut, true);
  assert.notEqual(result.code, 0);
});

void test("on Windows, output still open after exit fails, and a later deadline stops nothing by pid", async () => {
  const world = fakes();
  const pending = windows(world)(request(50));
  world.primary.finish(0);
  await delay(150);
  assert.equal(
    world.kills.length,
    0,
    "a deadline after exit never runs taskkill on a pid that may be reused",
  );
  const error = await pending.then(
    () => assert.fail("held output after exit was reported as a pass"),
    (caught: unknown) => caught,
  );
  assert.ok(error instanceof CleanupFailed);
  assert.match(String(error), /output was still open 0\.3 s after it exited/);
  assert.equal(
    world.primary.stdout.destroyed,
    true,
    "the streams are released",
  );
});

void test("on Windows, a command found to have exited as the deadline stops it gets no taskkill", async () => {
  const world = fakes();
  const pending = windows(world)(request(20));
  // Exited, with the runner not told yet: only the stop's own check sees it.
  world.primary.exitCode = 0;
  const error = await pending.then(
    () => assert.fail("a stop that did nothing was reported as done"),
    (caught: unknown) => caught,
  );
  assert.equal(world.kills.length, 0, "no taskkill on an exited pid");
  assert.ok(error instanceof CleanupFailed);
  assert.match(String(error), /already exited, so nothing was stopped/);
});

void test("on Windows, an interrupt after exit stops nothing by pid", async () => {
  const world = fakes();
  const controller = new AbortController();
  const pending = windows(world)(request(60_000, controller.signal));
  world.primary.finish(0);
  controller.abort();
  const error = await pending.then(
    () => assert.fail("an interrupt was reported as a result"),
    (caught: unknown) => caught,
  );
  assert.equal(world.kills.length, 0, "no taskkill on an exited pid");
  assert.ok(error instanceof Interrupted);
  assert.match(String(error), /could not confirm the command stopped/);
});

for (const missing of ["exit", "close"] as const) {
  void test(`after a successful stop, a missing ${missing} is bounded by the after-stop limit`, async () => {
    const world = fakes((primary) => {
      if (missing === "close")
        setImmediate(() => {
          primary.finish(1);
        });
      return { status: 0 };
    });
    // A long allowance for taskkill that this one doesn't use: the limit
    // after it succeeds must start then, not after that allowance.
    const started = Date.now();
    const error = await windows(world, { ...QUICK, stop: 5_000 })(
      request(20),
    ).then(
      () => assert.fail("a stop that never completed was reported as done"),
      (caught: unknown) => caught,
    );
    assert.ok(
      Date.now() - started < 3_000,
      "the after-stop limit waited out taskkill's unused allowance",
    );
    assert.ok(error instanceof CleanupFailed);
    assert.match(
      String(error),
      missing === "exit"
        ? /it was still running 0\.3 s after the stop/
        : /its output was still open 0\.3 s after the stop/,
    );
  });
}

void test("output that closes after exit, within the grace, is kept whole", async () => {
  const world = fakes();
  const pending = windows(world)(request(60_000));
  world.primary.stdout.write("first ");
  world.primary.finish(0);
  await delay(50);
  world.primary.stdout.write("last");
  await delay(10);
  world.primary.emit("close", 0, null);
  const result = await pending;
  assert.equal(result.code, 0);
  assert.equal(result.stdout, "first last");
});

// Real processes from here: POSIX process groups, and Node's own handles.

// Ends once its marker is deleted, or by itself after 20 seconds.
const GRANDCHILD =
  'const fs = require("node:fs"); fs.writeFileSync(process.argv[1], String(process.pid)); setInterval(() => { if (!fs.existsSync(process.argv[1])) process.exit(0); }, 50); setTimeout(() => process.exit(0), 20000);';
const PARENT =
  'const [marker, grandchild, code, group] = process.argv.slice(1); require("node:child_process").spawn(process.execPath, ["-e", grandchild, marker], {detached: group === "new-group", stdio: ["ignore", "inherit", "inherit"]}); const wait = setInterval(() => { if (require("node:fs").existsSync(marker)) { clearInterval(wait); process.exit(Number(code)); } }, 20);';

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Runs PARENT with an exit code and a group, and gives the runner's failure
 * and the pid of the GRANDCHILD left holding its output. */
async function leftover(t: TestContext, how: string[], signal?: AbortSignal) {
  const dir = mkdtempSync(path.join(tmpdir(), "runner-leftover-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const marker = path.join(dir, "grandchild-pid");
  const limits = { ...QUICK, closeGrace: 1_000 };
  const runner = createRunner(process.platform, spawn, limits);
  const error = await runner({
    ...request(15_000, signal),
    command: process.execPath,
    args: ["-e", PARENT, marker, GRANDCHILD, ...how],
    cwd: dir,
  }).then(
    () => assert.fail("a leftover was returned as a result"),
    (caught: unknown) => caught,
  );
  return { error, grandchild: Number(readFileSync(marker, "utf8")) };
}

if (process.platform !== "win32") {
  // Even an exit code a caller might expect (a refusal's non-zero, say) must
  // not be returned as a result once a leftover was found.
  for (const code of ["0", "3"])
    void test(`on POSIX, a leftover holding output after an exit of ${code} is stopped, and the result isn't trusted`, async (t) => {
      const { error, grandchild } = await leftover(t, [code, "same-group"]);
      assert.ok(error instanceof CleanupFailed);
      assert.match(String(error), /left a process holding its output/);
      await delay(200);
      assert.equal(alive(grandchild), false, "the leftover was stopped");
    });

  for (const Failure of [CleanupFailed, Interrupted])
    void test(`on POSIX, a group left with no members is never signalled, and ends in ${Failure.name}`, async (t) => {
      const kill = t.mock.method(process, "kill");
      const sent = () => kill.mock.calls.map((call) => call.arguments[1]);
      const controller = new AbortController();
      const pending = leftover(t, ["0", "new-group"], controller.signal);
      if (Failure === Interrupted) {
        // Interrupted in the grace, once the runner has asked about the group.
        for (let i = 0; i < 500 && sent().length === 0; i++) await delay(10);
        controller.abort();
      }
      const { error, grandchild } = await pending;
      assert.deepEqual(sent(), [0], "asked about once, and never signalled");
      assert.ok(error instanceof Failure);
      assert.match(String(error), /output was still open 1 s after it exited/);
      assert.equal(alive(grandchild), true, "the leftover is left alone");
    });

  void test("on POSIX, an interrupt says what it actually did", async () => {
    const controller = new AbortController();
    const pending = createRunner(process.platform)({
      command: process.execPath,
      args: ["-e", "setInterval(() => {}, 1000)"],
      cwd: tmpdir(),
      env: process.env,
      deadline: 15_000,
      signal: controller.signal,
    });
    await delay(100);
    controller.abort();
    await assert.rejects(pending, {
      message: "Interrupted; sent SIGKILL to its process group.",
    });
  });
}

void test("after a failed stop, Node can still exit on its own", async () => {
  // A separate Node process runs the runner with a taskkill that never ends
  // and a command that never ends. It must exit without process.exit().
  const runner = pathToFileURL(path.join(import.meta.dirname, "runner.ts"));
  const script = `
    import { spawn, spawnSync } from "node:child_process";
    import { createRunner } from ${JSON.stringify(runner.href)};
    const forever = ["-e", "setInterval(() => {}, 1000)"];
    // The command gives up on its own a while after the runner has: a late
    // exit must not start a timer (the 30-second close grace) that keeps
    // Node alive.
    const late = ["-e", "setTimeout(() => {}, 1500)"];
    // Stay up until the command's own exit is seen, however slowly it
    // starts, so the late exit is always exercised.
    const keep = setInterval(() => {}, 1000);
    const launch = (command, args, options) => {
      const child = spawn(process.execPath, args, options);
      child.once("exit", () => {
        console.log("command exited");
        clearInterval(keep);
      });
      return child;
    };
    const taskkill = (args, options) =>
      spawnSync(process.execPath, forever, options);
    const limits = { stop: 300, afterStop: 300, closeGrace: 30000 };
    const pending = createRunner("win32", launch, limits, taskkill)({
      command: "node.exe", args: late, cwd: process.cwd(),
      env: process.env, deadline: 100,
    });
    pending.catch((error) => console.log("settled:", error.message));
  `;
  const outer = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  outer.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  outer.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const started = Date.now();
  const watchdog = setTimeout(() => outer.kill(), 20_000);
  try {
    const [code] = (await once(outer, "close")) as [number | null];
    assert.equal(
      code,
      0,
      `the outer process never exited by itself:\n${output}`,
    );
    assert.match(output, /settled: .*taskkill did not finish within 0\.3 s/);
    assert.match(output, /command exited/, "the late exit was seen");
    assert.ok(
      Date.now() - started < 15_000,
      "a timer started after the runner settled kept Node alive",
    );
  } finally {
    clearTimeout(watchdog);
    if (outer.exitCode === null) outer.kill();
  }
});
