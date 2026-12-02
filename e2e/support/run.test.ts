// A command that hangs is stopped at its deadline with everything it started,
// and the test fails naming the step, rather than timing out in silence.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { run, StepTimedOut } from "./run.ts";

// Starts a grandchild that outlives any deadline, says both pids, then
// outlives it too. Each ends itself after two minutes, so a stop that
// regresses can't leave them running for good.
const SLEEPER = `
const { spawn } = require("node:child_process");
const grandchild = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { stdio: "ignore" });
console.log("partial output: child " + process.pid + " grandchild " + grandchild.pid);
setTimeout(() => {}, 120000);
`;

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

void test(
  "a command past its deadline fails naming its step, command and output so far, and leaves nothing running",
  { timeout: 60_000 },
  async (t) => {
    const dir = mkdtempSync(path.join(tmpdir(), "e2e-run-deadline-"));
    t.after(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const script = path.join(dir, "sleeper.cjs");
    writeFileSync(script, SLEEPER);
    const error = await run(process.execPath, [script], {
      cwd: dir,
      env: process.env,
      step: "sleep forever",
      // Long enough for a loaded runner to start both processes first.
      deadline: 10_000,
    }).then(
      () => assert.fail("a command that never ends was reported as finished"),
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof StepTimedOut, String(error));
    const message = error.message;
    assert.match(message, /^sleep forever: did not finish within 10 s; /);
    assert.ok(
      message.includes(`command: ${process.execPath} ${script}`),
      message,
    );
    const pids = /child (\d+) grandchild (\d+)/.exec(message);
    assert.ok(pids, `the output so far is quoted:\n${message}`);
    // Stopped processes can take a moment to disappear from the process table.
    const stopped = async (pid: number) => {
      for (let i = 0; i < 50 && running(pid); i++) await delay(100);
      return !running(pid);
    };
    for (const pid of pids.slice(1).map(Number))
      assert.ok(await stopped(pid), `process ${String(pid)} is still running`);
  },
);
