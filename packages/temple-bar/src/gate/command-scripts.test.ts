// The gate's handling of required scripts that are missing or do nothing:
// every script that exists and does something still runs, and the gate
// fails (exit 2) on the gaps, saying what belongs there instead.

import assert from "node:assert/strict";
import test from "node:test";

import { route } from "../router.ts";
import { CommandRegistry } from "../registry.ts";
import {
  createFakeContext,
  createFakeFs,
  createFakeGit,
  createFakeProc,
  createFakeWriter,
  type FakeWriter,
} from "../testing/fakes.ts";
import { testGateCommand as gateCommand } from "./testing/fake-tools.ts";
import {
  CORE_SCRIPTS,
  coreFiles,
  withCoreGit,
} from "./testing/core-fixture.ts";
import { answerExec } from "./testing/workspace-fixture.ts";

const ALL_SCRIPTS = {
  typecheck: "tsc",
  lint: "eslint . --max-warnings 0",
  "format:check": "prettier --check .",
  test: "node --test",
};

function project(
  files: readonly string[],
  scripts: Record<string, string> | undefined,
  exitCodeFor: (script: string | undefined) => number = () => 0,
): {
  run: () => Promise<number>;
  proc: ReturnType<typeof createFakeProc>;
  stderr: FakeWriter;
} {
  const git = createFakeGit(
    withCoreGit(() => ({
      code: 0,
      stdout: `${files.join("\0")}\0`,
      stderr: "",
    })),
  );
  // tsc's listing names every file, as a tsconfig including them would.
  const proc = createFakeProc(
    (call, run) =>
      answerExec(call, run, () => files) ?? exitCodeFor(call.args[1]),
  );
  const contents: Record<string, string> = coreFiles();
  for (const file of files) {
    contents[`/repo/${file}`] = "one\n";
  }
  if (scripts !== undefined) {
    contents["/repo/package.json"] = JSON.stringify({
      scripts: { ...CORE_SCRIPTS, ...scripts },
    });
  }
  const stderr = createFakeWriter();
  const ctx = createFakeContext({
    git,
    proc,
    fs: createFakeFs(contents),
    stderr,
  });
  const registry = new CommandRegistry();
  registry.register(gateCommand);
  return { run: () => route(["gate"], ctx, registry), proc, stderr };
}

/** The scripts that ran, leaving out the tools the coverage check runs
 * through `exec`. */
function ran(proc: ReturnType<typeof createFakeProc>): (string | undefined)[] {
  return proc.calls
    .filter((call) => call.args[0] === "run")
    .map((call) => call.args[1]);
}

/** The gate's own explanation of the scripts, without the coverage
 * check's, which follows it, or the closing report. */
function messageBeforeReport(stderr: FakeWriter): string {
  const text = stderr.lines.join("");
  const end = text.search(/^gate: \d+ TypeScript file\(s\)|^gate: checks:/m);
  return text.slice(0, end);
}

void test("gate: a Rust project with no scripts is not waved through as 'no code yet'", async () => {
  const { run, proc, stderr } = project(
    ["package.json", "AGENTS.md", ".gitignore", "Cargo.toml", "src/main.rs"],
    {},
  );

  assert.equal(await run(), 2);
  assert.equal(proc.calls.length, 0);
  const text = stderr.lines.join("");
  assert.match(
    text,
    /missing script\(s\): typecheck, lint, format:check, test\n/,
  );
  assert.doesNotMatch(text, /skipped +typecheck/);
});

void test("gate: one missing script doesn't stop the others running, and their failures are reported too", async () => {
  const { lint } = ALL_SCRIPTS;
  const { run, proc, stderr } = project(
    ["package.json", "src/index.ts"],
    { lint },
    (script) => (script === "lint" ? 1 : 0),
  );

  assert.equal(await run(), 2, "a missing script takes priority over exit 1");
  assert.deepEqual(ran(proc), ["lint"]);
  const text = stderr.lines.join("");
  assert.match(text, /missing script\(s\): typecheck, format:check, test\n/);
  assert.match(text, /^ {2}missing {2}typecheck \(not in package\.json\)$/m);
  assert.match(text, /^ {2}failed {3}lint \(exit 1\)$/m);
  // The missing typecheck leaves src/index.ts unchecked too.
  assert.match(
    text,
    /^gate: failed: typecheck, lint, format:check, test, type-check coverage$/m,
  );
});

void test("gate: a script that does nothing is not run, and fails with what to put there", async () => {
  const { run, proc, stderr } = project(["package.json", "src/index.ts"], {
    ...ALL_SCRIPTS,
    lint: "echo ok",
    test: "",
  });

  assert.equal(await run(), 2);
  assert.deepEqual(ran(proc), ["typecheck", "format:check"]);
  const text = stderr.lines.join("");
  assert.match(text, /script\(s\) that check nothing: lint, test\n/);
  assert.match(
    text,
    /"lint" is "echo ok": replace it with a command that runs the project's linter/,
  );
  assert.match(
    text,
    /"test" is "": replace it with a command that runs the project's tests/,
  );
  assert.match(text, /^ {2}no-op {4}lint \("echo ok"\)$/m);
  assert.match(text, /^ {2}passed {3}typecheck$/m);
  assert.match(text, /^gate: failed: lint, test$/m);
});

void test("gate: the messages for missing and no-op scripts only say what belongs there", async () => {
  const { run, stderr } = project(["package.json", "src/index.ts"], {
    typecheck: "true",
  });

  assert.equal(await run(), 2);
  const message = messageBeforeReport(stderr);
  assert.match(message, /typecheck/);
  assert.match(message, /lint/);
  assert.doesNotMatch(
    message,
    /remove|delete|skip|ignore|disable|--no-verify|temple-bar\.config/i,
  );
});

void test("gate: a no-op script fails even before the repo has content of its own", async () => {
  const { run, proc } = project(["package.json", "README.md"], {
    ...ALL_SCRIPTS,
    test: "exit 0",
  });

  assert.equal(await run(), 2);
  assert.deepEqual(ran(proc), ["typecheck", "lint", "format:check"]);
});

void test("gate: real commands next to an echo still run and pass", async () => {
  const { run, proc } = project(["package.json", "src/index.ts"], {
    ...ALL_SCRIPTS,
    test: "echo running tests && node --test",
  });

  assert.equal(await run(), 0);
  assert.equal(ran(proc).length, 4);
});

void test("gate: a lint script that lets warnings pass still runs, then fails with exit 1, naming the tool and the flag to add", async () => {
  const { run, proc, stderr } = project(["package.json", "src/index.ts"], {
    ...ALL_SCRIPTS,
    lint: "pnpm run lint:js && oxlint --deny-warnings",
    "lint:js": "eslint .",
  });

  assert.equal(await run(), 1);
  assert.deepEqual(ran(proc), ["typecheck", "lint", "format:check", "test"]);
  const text = stderr.lines.join("");
  assert.match(
    messageBeforeReport(stderr),
    /^gate: package\.json has a "lint" script that lets warnings pass\n {2}"eslint \." \(in "lint:js"\) runs eslint without --max-warnings 0: add --max-warnings 0 to it\n/m,
  );
  assert.match(text, /^ {2}failed {3}lint \(lets warnings pass\)$/m);
  assert.match(text, /^gate: failed: lint$/m);
});

void test("gate: a lint script the gate can't read fails, and its own failure is reported beside it", async () => {
  const { run, stderr } = project(
    ["package.json", "src/index.ts"],
    { ...ALL_SCRIPTS, lint: "eslint . --max-warnings 0 || true" },
    (script) => (script === "lint" ? 1 : 0),
  );

  assert.equal(await run(), 1);
  const text = stderr.lines.join("");
  assert.match(
    text,
    /^ {2}it calls eslint, but the gate can't read it: it holds "\|"$/m,
  );
  assert.match(text, /^ {2}failed {3}lint \(lets warnings pass; exit 1\)$/m);
});

void test("gate: a lint script that hands off still fails when it exits 0, and the row and message say only that warnings may pass", async () => {
  const { run, proc, stderr } = project(["package.json", "src/index.ts"], {
    ...ALL_SCRIPTS,
    lint: "turbo run lint",
  });

  assert.equal(await run(), 1);
  assert.deepEqual(ran(proc), ["typecheck", "lint", "format:check", "test"]);
  const text = stderr.lines.join("");
  assert.match(
    messageBeforeReport(stderr),
    /^gate: package\.json has a "lint" script that may let warnings pass: the gate can't follow it\n {2}"turbo run lint" in "lint" hands off to turbo, /m,
  );
  assert.match(text, /^ {2}failed {3}lint \(may let warnings pass\)$/m);
  assert.match(text, /^gate: failed: lint$/m);
});

void test("gate: a lint script that lets warnings pass doesn't hide a missing script, which still exits 2", async () => {
  const { run, stderr } = project(["package.json", "src/index.ts"], {
    lint: "biome check .",
  });

  assert.equal(await run(), 2);
  const text = stderr.lines.join("");
  assert.match(text, /missing script\(s\): typecheck, format:check, test\n/);
  assert.match(
    text,
    /"biome check \." runs biome without --error-on-warnings: add --error-on-warnings to it\n/,
  );
});

void test("gate: a lint script that does nothing is reported as a no-op, not as letting warnings pass", async () => {
  const { run, stderr } = project(["package.json", "src/index.ts"], {
    ...ALL_SCRIPTS,
    lint: "echo eslint",
  });

  assert.equal(await run(), 2);
  const text = stderr.lines.join("");
  assert.match(text, /^ {2}no-op {4}lint \("echo eslint"\)$/m);
  assert.doesNotMatch(text, /lets warnings pass/);
});
