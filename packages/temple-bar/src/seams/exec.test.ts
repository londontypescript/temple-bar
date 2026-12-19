import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { subscribe, unsubscribe } from "node:diagnostics_channel";
import test from "node:test";

import { runCommand, type ExecOutcome } from "./exec.ts";

/** Larger than any pipe buffer, so a child that doesn't read it blocks it. */
const LARGE_INPUT = "x".repeat(8 * 1024 * 1024);

/**
 * `runCommand` waits for the child's stdin to close, so a mistake there can
 * hang. This makes a hang a named failure, with room for a slow Windows runner.
 */
const HANG_LIMIT = { timeout: 30_000 };

function runNode(script: string, input: string): Promise<ExecOutcome> {
  return runCommand(process.execPath, ["-e", script], {
    cwd: process.cwd(),
    env: process.env,
    input,
  });
}

/**
 * Runs `script` like `runNode`, and also returns the real child process, which
 * Node announces on its own diagnostics channel. A child can only make a write
 * fail by closing the pipe, and the system picks the code for that, so a test
 * that needs a particular error raises it on the child's stdin itself.
 */
function runObservedNode(
  script: string,
  input: string,
): { child: ChildProcess; outcome: Promise<ExecOutcome> } {
  const children: ChildProcess[] = [];
  const onSpawn = (message: unknown): void => {
    children.push((message as { process: ChildProcess }).process);
  };
  subscribe("child_process", onSpawn);
  const outcome = runNode(script, input);
  unsubscribe("child_process", onSpawn);

  const [child] = children;
  assert.ok(child, "Node announced no child process");
  return { child, outcome };
}

function writeError(code: string): Error {
  return Object.assign(new Error(`write ${code}`), { code });
}

void test(
  "runCommand: `input` reaches the child's stdin, which is then closed",
  HANG_LIMIT,
  async () => {
    const outcome = await runCommand(
      process.execPath,
      ["-e", "process.stdin.pipe(process.stdout)"],
      { cwd: process.cwd(), env: process.env, input: '{"a":1}' },
    );

    assert.equal(outcome.code, 0);
    assert.equal(outcome.stdout, '{"a":1}');
  },
);

for (const code of [0, 3]) {
  void test(
    `runCommand: a child that exits ${String(code)} without reading its input keeps its own result`,
    HANG_LIMIT,
    async () => {
      const outcome = await runNode(
        `process.stdout.write("out"); process.stderr.write("err"); process.exitCode = ${String(code)};`,
        LARGE_INPUT,
      );

      assert.deepEqual(outcome, {
        code,
        stdout: "out",
        stderr: "err",
        notFound: false,
      });
    },
  );
}

void test(
  "runCommand: a child that closes its stdin and carries on keeps its own result",
  HANG_LIMIT,
  async () => {
    // The child outlives its stdin, so the failed write is always seen.
    const outcome = await runNode(
      `require("node:fs").closeSync(0); setTimeout(() => process.stdout.write("out"), 200);`,
      LARGE_INPUT,
    );

    assert.deepEqual(outcome, {
      code: 0,
      stdout: "out",
      stderr: "",
      notFound: false,
    });
  },
);

for (const code of ["EPIPE", "EOF", "ECONNRESET"]) {
  void test(
    `runCommand: ${code} on stdin leaves the child's own result`,
    HANG_LIMIT,
    async () => {
      const { child, outcome } = runObservedNode(
        `process.stdout.write("out"); process.stderr.write("err");`,
        LARGE_INPUT,
      );
      child.stdin?.destroy(writeError(code));

      assert.deepEqual(await outcome, {
        code: 0,
        stdout: "out",
        stderr: "err",
        notFound: false,
      });
    },
  );
}

void test(
  "runCommand: a missing executable is still notFound when input is given",
  HANG_LIMIT,
  async () => {
    const outcome = await runCommand("temple-bar-no-such-executable", [], {
      cwd: process.cwd(),
      env: process.env,
      input: LARGE_INPUT,
    });

    assert.deepEqual(outcome, {
      code: null,
      stdout: "",
      stderr: "",
      notFound: true,
    });
  },
);

void test(
  "runCommand: any other stdin error fails a command that exited 0",
  HANG_LIMIT,
  async () => {
    const { child, outcome } = runObservedNode(
      `process.stdin.resume(); process.stderr.write("err");`,
      LARGE_INPUT,
    );
    child.stdin?.destroy(writeError("EIO"));

    assert.deepEqual(await outcome, {
      code: null,
      stdout: "",
      stderr: "err\ncould not write the command's input: write EIO\n",
      notFound: false,
    });
  },
);

void test(
  "runCommand: a stdin error that arrives after the child has finished still fails it",
  HANG_LIMIT,
  async () => {
    const { child, outcome } = runObservedNode("", "");
    const { stdin } = child;
    assert.ok(stdin);
    // Node destroys stdin once it's written, or when the child exits. Hold that
    // back until the child's result is in, and have it end in an error. This
    // relies on Node not counting stdin among the streams the child's `close`
    // waits for: if it did, the two would wait for each other and hang.
    const destroy = stdin._destroy.bind(stdin);
    stdin._destroy = (_error, callback) => {
      child.once("close", () => {
        destroy(writeError("EIO"), callback);
      });
    };

    const { code, stderr } = await outcome;

    assert.equal(code, null);
    assert.equal(stderr, "could not write the command's input: write EIO\n");
  },
);

void test(
  "runCommand: a stdin error keeps a failing command's own exit code",
  HANG_LIMIT,
  async () => {
    const { child, outcome } = runObservedNode("process.exitCode = 3", "");
    child.stdin?.destroy(writeError("EIO"));

    const { code, stderr } = await outcome;

    assert.equal(code, 3);
    assert.equal(stderr, "could not write the command's input: write EIO\n");
  },
);
