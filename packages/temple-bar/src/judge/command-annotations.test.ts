// The judge's annotation in GitHub Actions: one for each kind of failure, with
// no token in it, short enough for GitHub to show whole, and beside a log
// that can't give GitHub a command. command.test.ts covers what it judges.

import assert from "node:assert/strict";
import test from "node:test";

import type { HttpResult } from "../seams/http.ts";
import {
  createFakeContext,
  createFakeFs,
  createFakeHttp,
  createFakeWriter,
  type FakeHttp,
} from "../testing/fakes.ts";
import { API } from "../testing/github-from-git.ts";
import { judgeCommand } from "./command.ts";

const EVENT = "/runner/event.json";

function actionsContext(http: FakeHttp) {
  const stdout = createFakeWriter();
  const stderr = createFakeWriter();
  const ctx = createFakeContext({
    http,
    stdout,
    stderr,
    fs: createFakeFs({
      [EVENT]: JSON.stringify({ pull_request: { number: 7 } }),
    }),
    env: {
      GITHUB_ACTIONS: "true",
      GITHUB_REPOSITORY: "acme/widgets",
      GITHUB_EVENT_PATH: EVENT,
      GH_TOKEN: "t0ken",
    },
  });
  return { ctx, stdout, stderr };
}

const ANNOTATION = /^::error title=([^:,]+)::([^\r\n]*)\n/;

/** The one error annotation a failed run in Actions prints, as GitHub shows
 * it, and the rest of the log without it. */
function reported(stderr: ReturnType<typeof createFakeWriter>) {
  const output = stderr.lines.join("");
  const [line = "", title, data] = ANNOTATION.exec(output) ?? [];
  assert.ok(
    title !== undefined && data !== undefined,
    `no annotation: ${output}`,
  );
  const annotations = output
    .split(/\r\n|\r|\n/)
    .filter((text) => /^\s*::error\b/.test(text));
  assert.equal(annotations.length, 1, "one annotation only");
  const message = data
    .replaceAll("%0D", "\r")
    .replaceAll("%0A", "\n")
    .replaceAll("%25", "%");
  return { title, message, log: output.slice(line.length) };
}

const OPERATIONAL = "Judge could not do its work";
const USAGE = "Judge was started the wrong way";

/** GitHub serving pull request #7, which adds each path as a symlink, so
 * each is a finding. Answered from here rather than from a git repository,
 * because Windows can't hold a file with such a name. */
function adding(paths: readonly string[]): FakeHttp {
  const [base, head] = ["b".repeat(40), "c".repeat(40)];
  const tree = (names: readonly string[]) => ({
    truncated: false,
    tree: names.map((path) => ({
      path,
      mode: "120000",
      type: "blob",
      sha: "e".repeat(40),
    })),
  });
  const answers = new Map<string, unknown>([
    [`${API}/pulls/7`, { head: { sha: head }, base: { ref: "main" } }],
    [
      `${API}/git/ref/heads/main`,
      { ref: "refs/heads/main", object: { type: "commit", sha: base } },
    ],
    [`${API}/git/trees/${base}?recursive=1`, tree([])],
    [`${API}/git/trees/${head}?recursive=1`, tree(paths)],
  ]);
  return createFakeHttp((url) => ({
    kind: "response",
    status: answers.has(url) ? 200 : 404,
    body: JSON.stringify(answers.get(url) ?? {}),
  }));
}

/** What the judge reports about a pull request adding these paths. */
async function refusal(paths: readonly string[]) {
  const { ctx, stderr } = actionsContext(adding(paths));
  assert.equal(await judgeCommand.run([], ctx), 1);
  return reported(stderr);
}

void test("judge: a token GitHub's answer quotes back is never printed", async () => {
  const http = createFakeHttp((): HttpResult => ({
    kind: "network-error",
    message: '"Bearer t0ken" is an invalid header value.',
  }));
  const { ctx, stderr } = actionsContext(http);
  assert.equal(await judgeCommand.run([], ctx), 1);
  assert.match(stderr.lines.join(""), /"Bearer \*\*\*" is an invalid/);
  assert.doesNotMatch(stderr.lines.join(""), /t0ken/);
  // An empty token is no token, never text to replace everywhere.
  stderr.lines.length = 0;
  const env = { ...ctx.env, GITHUB_ACTIONS: "", GH_TOKEN: "" };
  assert.equal(await judgeCommand.run([], { ...ctx, env }), 1);
  assert.doesNotMatch(stderr.lines.join(""), /\*\*\*/);
});

void test("judge: in Actions with no token it fails and says how to pass one", async () => {
  const { ctx, stderr } = actionsContext(createFakeHttp());
  const noToken = { ...ctx, env: { ...ctx.env, GH_TOKEN: "" } };
  assert.equal(await judgeCommand.run([], noToken), 1);
  const { title, message, log } = reported(stderr);
  assert.equal(title, OPERATIONAL);
  assert.match(message, /^GitHub Actions gave the judge no token/);
  assert.match(log, /GH_TOKEN: \$\{\{ github\.token \}\}/);
});

void test("judge: in Actions a usage mistake is annotated as one", async () => {
  for (const [args, reason] of [
    [[], /^no pull request to judge\./],
    [["--pr", "x"], /^--pr needs a pull request number$/],
    [["--wat"], /^unknown argument: --wat$/],
  ] as const) {
    const stderr = createFakeWriter();
    const ctx = createFakeContext({
      stderr,
      env: { GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "acme/widgets" },
    });
    assert.equal(await judgeCommand.run(args, ctx), 2);
    const { title, message, log } = reported(stderr);
    assert.equal(title, USAGE);
    assert.match(message, reason);
    assert.equal(log, `judge: ${message}\n`);
  }
});

void test("judge: a token is found without the spaces and line break around it", async () => {
  const http = createFakeHttp((): HttpResult => ({
    kind: "network-error",
    message: '"Bearer t0ken" is an invalid header value.',
  }));
  const { ctx, stderr } = actionsContext(http);
  const env = { ...ctx.env, GH_TOKEN: " t0ken\n" };
  assert.equal(await judgeCommand.run([], { ...ctx, env }), 1);
  assert.match(reported(stderr).message, /"Bearer \*\*\*" is an invalid/);
  assert.doesNotMatch(stderr.lines.join(""), /t0ken/);
  // Nothing but space is nothing to look for.
  stderr.lines.length = 0;
  const blank = { ...ctx.env, GH_TOKEN: " " };
  assert.equal(await judgeCommand.run([], { ...ctx, env: blank }), 1);
  assert.doesNotMatch(stderr.lines.join(""), /\*\*\*/);
});

void test("judge: the annotation of an unexpected error holds no token", async () => {
  const { ctx, stderr } = actionsContext(createFakeHttp());
  const error = new Error("cannot use t0ken");
  const fs = { ...ctx.fs, readText: () => Promise.reject(error) };
  await assert.rejects(
    async () => judgeCommand.run([], { ...ctx, fs }),
    (thrown) => thrown === error,
  );
  const { title, message } = reported(stderr);
  assert.equal(title, OPERATIONAL);
  assert.equal(
    message,
    "the judge stopped on an unexpected error: cannot use ***",
  );
});

void test("judge: more findings than GitHub shows are cut, saying so, and all are in the log", async () => {
  const many = Array.from(
    { length: 300 },
    (_, index) => `packages/p${String(index)}/package.json`,
  );
  const { message, log } = await refusal(many);
  assert.ok(message.length <= 4096, String(message.length));
  assert.ok(message.endsWith(" … (more in the job log)"), message);
  for (const name of many) {
    assert.ok(log.includes(`  ${name} (not a regular file)\n`), name);
  }
  const few = await refusal(many.slice(0, 2));
  assert.ok(few.message.endsWith(`${many[1] ?? ""} (not a regular file)`));
});

void test("judge: the cut never splits a character in two", async () => {
  // Each emoji is two units long, so one of these is cut inside one.
  for (const start of ["", "x"]) {
    const name = `${start}${"\u{1F600}".repeat(3000)}/package.json`;
    const { message } = await refusal([name]);
    assert.ok(message.endsWith(" … (more in the job log)"));
    assert.ok(message.isWellFormed(), "half a character is left");
  }
});

for (const [form, name] of [
  ["`::` at the start of a line", "a\n::add-mask::x/package.json"],
  ["`##[` inside a line", "a ##[group]x/package.json"],
] as const) {
  void test(`judge: a log with ${form} is printed with commands off, under a new word each time`, async () => {
    const words = new Set<string>();
    for (let run = 0; run < 2; run += 1) {
      const { log } = await refusal([name]);
      const [, word = "", text = ""] =
        /^::stop-commands::(\S+)\n([^]*)::\1::\n$/.exec(log) ?? [];
      assert.ok(text.includes(`  ${name} (not a regular file)\n`), log);
      words.add(word);
    }
    assert.equal(words.size, 2, "the word that turns commands on is fixed");
  });
}
