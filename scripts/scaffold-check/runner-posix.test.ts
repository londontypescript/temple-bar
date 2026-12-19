// The runner with real processes and their POSIX process groups. Output still
// open after a command exits is never trusted: what is left in the command's
// group is stopped, a group with no one left is never signalled, and the
// failure says only what the stop did.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { CleanupFailed, createRunner, Interrupted } from "./runner.ts";

const POSIX = {
  skip: process.platform === "win32" && "Windows has no process groups",
};
/** Every command here exits by itself well before this. */
const DEADLINE = 15_000;

// Holds its output open until its marker is deleted, or for 20 seconds.
const GRANDCHILD = `
const fs = require("node:fs");
fs.writeFileSync(process.argv[1], String(process.pid));
setInterval(() => { if (!fs.existsSync(process.argv[1])) process.exit(0); }, 50);
setTimeout(() => process.exit(0), 20000);
`;
// Starts GRANDCHILD in its own group or a new one, and exits once it is up.
const PARENT = `
const [marker, grandchild, code, group] = process.argv.slice(1);
require("node:child_process").spawn(process.execPath, ["-e", grandchild, marker], {
  detached: group === "new-group",
  stdio: ["ignore", "inherit", "inherit"],
});
const wait = setInterval(() => {
  if (!require("node:fs").existsSync(marker)) return;
  clearInterval(wait);
  process.exit(Number(code));
}, 20);
`;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Runs PARENT, and gives the runner's failure and the pid of the GRANDCHILD
 * left holding its output. */
async function leftover(
  t: TestContext,
  code: number,
  group: "same-group" | "new-group",
  signal?: AbortSignal,
): Promise<{ error: unknown; grandchild: number }> {
  const dir = mkdtempSync(path.join(tmpdir(), "runner-leftover-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const marker = path.join(dir, "grandchild-pid");
  const error = await createRunner(process.platform, spawn, {
    stop: 300,
    afterStop: 300,
    closeGrace: 1_000,
  })({
    command: process.execPath,
    args: ["-e", PARENT, marker, GRANDCHILD, String(code), group],
    cwd: dir,
    env: process.env,
    deadline: DEADLINE,
    ...(signal === undefined ? {} : { signal }),
  }).then(
    () => assert.fail("a leftover was returned as a result"),
    (caught: unknown) => caught,
  );
  return { error, grandchild: Number(readFileSync(marker, "utf8")) };
}

// Even an exit code a caller might expect (a refusal's non-zero, say) must not
// be returned as a result once a leftover was found.
for (const code of [0, 3])
  void test(
    `a leftover holding output after an exit of ${String(code)} is stopped, and the result isn't trusted`,
    POSIX,
    async (t) => {
      const { error, grandchild } = await leftover(t, code, "same-group");
      assert.ok(error instanceof CleanupFailed);
      assert.match(
        String(error),
        /left a process holding its output; sent SIGKILL to its process group\.$/,
      );
      await delay(200);
      assert.equal(alive(grandchild), false, "the leftover was stopped");
    },
  );

for (const [code, says] of [
  ["EPERM", /holding its output; could not signal its process group: .*EPERM/],
  ["ESRCH", /holding its output; its process group had already ended; /],
] as const)
  void test(
    `a leftover's stop that answers ${code} is never reported as a SIGKILL sent`,
    POSIX,
    async (t) => {
      const kill = process.kill.bind(process);
      t.mock.method(
        process,
        "kill",
        (pid: number, signal?: string | number) => {
          if (signal !== "SIGKILL") return kill(pid, signal);
          throw Object.assign(new Error(`kill ${code}`), { code });
        },
      );
      const { error } = await leftover(t, 0, "same-group");
      assert.ok(error instanceof CleanupFailed);
      assert.match(String(error), says);
      assert.doesNotMatch(String(error), /sent SIGKILL/);
    },
  );

for (const Failure of [CleanupFailed, Interrupted])
  void test(
    `a group left with no members is never signalled, and ends in ${Failure.name}`,
    POSIX,
    async (t) => {
      const kill = t.mock.method(process, "kill");
      const sent = () => kill.mock.calls.map((call) => call.arguments[1]);
      const controller = new AbortController();
      /** Interrupts in the grace, once the runner has asked about the group. */
      const interrupt = async () => {
        const until = Date.now() + DEADLINE;
        while (!sent().includes(0) && Date.now() < until) await delay(10);
        assert.ok(
          sent().includes(0),
          "the runner never asked whether the group had members",
        );
        controller.abort();
      };
      const [{ error, grandchild }] = await Promise.all([
        leftover(t, 0, "new-group", controller.signal),
        Failure === Interrupted ? interrupt() : undefined,
      ]);
      assert.deepEqual(sent(), [0], "asked about once, and never signalled");
      assert.ok(error instanceof Failure);
      assert.match(String(error), /output was still open 1 s after it exited/);
      assert.equal(alive(grandchild), true, "the leftover is left alone");
    },
  );

void test("an interrupt says what it actually did", POSIX, async () => {
  const controller = new AbortController();
  const pending = createRunner(process.platform)({
    command: process.execPath,
    args: ["-e", "setInterval(() => {}, 1000)"],
    cwd: tmpdir(),
    env: process.env,
    deadline: DEADLINE,
    signal: controller.signal,
  });
  await delay(100);
  controller.abort();
  await assert.rejects(pending, {
    message: "Interrupted; sent SIGKILL to its process group.",
  });
});
