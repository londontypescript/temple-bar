import assert from "node:assert/strict";
import {
  spawn,
  spawnSync,
  type ChildProcess,
  type SpawnOptions,
} from "node:child_process";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { inspect, isDeepStrictEqual } from "node:util";
import { createRunner, Interrupted, type RunResult } from "./runner.ts";
import type { Taskkill } from "./stop-tree.ts";

// Stands in for taskkill with a real process: ends the parent, and exits only
// once it has seen it dead. On POSIX a dead child stays listed as a zombie
// until its own parent collects it, which this test's process can't do while
// it waits for this script.
const KILL_AND_OUTLIVE = `
const { spawnSync } = require("node:child_process");
const pid = Number(process.argv[1]);
const dead = () => {
  if (process.platform !== "win32") {
    const { stdout } = spawnSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf8" });
    return /^(Z|$)/.test(stdout.trim());
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
};
process.kill(pid, "SIGKILL");
const wait = setInterval(() => {
  if (dead()) clearInterval(wait);
}, 10);
`;

/** What taskkill must be told to stop `child` with everything it started. */
const stopOf = (child: ChildProcess | undefined) => [
  "/T",
  "/F",
  "/PID",
  String(child?.pid),
];

for (const stop of ["deadline", "interrupt"] as const) {
  void test(`Windows ${stop} gives no result before the tree-stop command has finished, though the parent died first`, async () => {
    const controller = new AbortController();
    let parent: ChildProcess | undefined;
    const stops: {
      readonly args: readonly string[];
      readonly status: number | null;
      readonly runner: string;
    }[] = [];
    const taskkill: Taskkill = (args, options) => {
      // Checked before anything is killed: a wrong pid could be this test's
      // own. Not by throwing, which the runner would take for an outcome.
      const ended = isDeepStrictEqual(args, stopOf(parent))
        ? spawnSync(
            process.execPath,
            ["-e", KILL_AND_OUTLIVE, String(parent?.pid)],
            options,
          )
        : { status: null };
      // The promise itself: a callback on it couldn't have run yet.
      stops.push({ args, status: ended.status, runner: inspect(pending) });
      return ended;
    };
    const launch = (
      _command: string,
      args: readonly string[],
      options: SpawnOptions,
    ) => (parent = spawn(process.execPath, args, options));
    const pending: Promise<RunResult> = createRunner(
      "win32",
      launch as typeof spawn,
      undefined,
      taskkill,
    )({
      command: "node.exe",
      // It ends itself after a minute, should the stop regress.
      args: ["-e", "setTimeout(() => {}, 60000)"],
      cwd: tmpdir(),
      env: process.env,
      deadline: stop === "deadline" ? 200 : 5000,
      signal: controller.signal,
    });
    if (stop === "interrupt") controller.abort();
    const outcome = await pending.then(
      (result) => ({ result }),
      (error: unknown) => ({ error }),
    );
    assert.equal(stops.length, 1, "the tree-stop command ran once");
    const [stopped] = stops;
    assert.deepEqual(
      stopped?.args,
      stopOf(parent),
      "the tree-stop command names the launched command, by its pid",
    );
    assert.equal(
      stopped.status,
      0,
      "the tree-stop command was still running once the parent was dead",
    );
    assert.equal(
      stopped.runner,
      "Promise { <pending> }",
      "runner returned before tree-stop command completed",
    );
    if (stop === "interrupt") {
      assert.ok("error" in outcome && outcome.error instanceof Interrupted);
    } else {
      assert.ok("result" in outcome);
      assert.equal(outcome.result.timedOut, true);
      assert.notEqual(outcome.result.code, 0);
    }
  });
}
