// The packed judge run the way its GitHub Actions job runs it: with
// GITHUB_ACTIONS set, the pull request's number from the event file, and a
// token. The shared judge helper takes those away, since it stands for a run
// outside Actions, so this file sets up its own. GitHub is the fake API.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";

import {
  serveFakeGithubApi,
  type FakeGithubApi,
} from "./support/fake-github-api.ts";
import {
  makeProject,
  startPackedLauncher,
  type PackedLauncher,
} from "./support/launcher.ts";
import { describe, run, type RunOptions } from "./support/run.ts";
import { standaloneProject } from "./support/workspace.ts";

const TOKEN = "fake-token-for-the-fake-api";
const BASE_SHA = "b".repeat(40);
const HEAD_SHA = "c".repeat(40);
const BASE = {
  "package.json": "{}\n",
  ".github/workflows/ci.yml": "name: CI\n",
};
/** File names GitHub would take as commands, or as the end of the
 * annotation, if they reached the job log as they are. */
const HOSTILE = [
  "a\n::add-mask::x/package.json",
  "b\r::stop-commands::x/package.json",
  "::warning title=Fake::c/package.json",
  "d ##[group]x/package.json",
  "e%0A::notice::f,title=g%25/package.json",
];

/** The names of the commands GitHub's runner would obey in this output. It
 * takes `::name …::` at the start of a line, spaces aside, and `##[name …]`
 * anywhere in one, and after `stop-commands` only the resuming word. */
function obeyed(output: string): string[] {
  const names: string[] = [];
  let resume: string | undefined;
  for (const line of output.split(/\r\n|\r|\n/)) {
    const command =
      /^\s*::([^\s:]+)[^:]*::(.*)$/.exec(line) ??
      /##\[([^\s\]]+)[^\]]*\](.*)$/.exec(line);
    const [, name = "", data] = command ?? [];
    if (command === null || (resume !== undefined && name !== resume)) {
      continue;
    }
    if (name === resume) {
      resume = undefined;
      continue;
    }
    names.push(name);
    if (name === "stop-commands") {
      resume = data;
    }
  }
  assert.equal(resume, undefined, "commands are back on at the end");
  return names;
}

let launcher: PackedLauncher | undefined;
let api: FakeGithubApi | undefined;
let project: RunOptions | undefined;

before(async () => {
  launcher = await startPackedLauncher("temple-bar-judge-annotation-");
  const { cwd, env } = await makeProject(
    launcher,
    "project",
    standaloneProject(),
  );
  const added = await run(
    "pnpm",
    [
      "add",
      "-D",
      "--save-exact",
      `@londontypescript/temple-bar@${launcher.version}`,
    ],
    { cwd, env },
  );
  assert.equal(added.code, 0, describe(added));
  api = await serveFakeGithubApi(
    "acme",
    "widgets",
    [{ number: 7, headShas: [HEAD_SHA], baseShas: [BASE_SHA] }],
    {
      branches: { main: [BASE_SHA] },
      trees: {
        [BASE_SHA]: BASE,
        [HEAD_SHA]: {
          ...BASE,
          ".github/workflows/ci.yml": "name: CI\non: push\n",
          ...Object.fromEntries(
            HOSTILE.map((name) => [name, '{ "scripts": { "test": "x" } }\n']),
          ),
        },
      },
    },
  );
  const event = path.join(cwd, "event.json");
  writeFileSync(event, JSON.stringify({ pull_request: { number: 7 } }));
  project = {
    cwd,
    env: {
      ...env,
      GITHUB_ACTIONS: "true",
      GITHUB_API_URL: api.url,
      GITHUB_EVENT_PATH: event,
      GITHUB_REPOSITORY: "acme/widgets",
      GH_TOKEN: TOKEN,
      GITHUB_TOKEN: "",
    },
  };
});

after(async () => {
  await api?.close();
  await launcher?.close();
});

/** Runs the installed judge, and returns its output and each line of it
 * that is an error annotation. */
async function judge(
  args: readonly string[] = [],
  env: NodeJS.ProcessEnv = {},
) {
  assert.ok(project, "the project was not set up");
  const result = await run("pnpm", ["exec", "temple-bar", "judge", ...args], {
    cwd: project.cwd,
    env: { ...project.env, ...env },
  });
  const output = result.stdout + result.stderr;
  assert.ok(!output.includes(TOKEN), "the token is never printed");
  const annotations = output
    .split(/\r?\n/)
    .filter((line) => line.startsWith("::error "));
  return { result, annotations };
}

const TIMEOUT = { timeout: 600_000 };

void test(
  "packed judge in Actions: a change to the checks is one annotation, and a file name can't add a command",
  TIMEOUT,
  async () => {
    const { result, annotations } = await judge();
    assert.equal(result.code, 1, describe(result));
    const [start, ...findings] = (annotations[0] ?? "").split("%0A");
    assert.equal(annotations.length, 1, describe(result));
    assert.equal(
      start,
      "::error title=Judge refers this change to the maintainer::This pull request changes the checks that judge it, so the maintainer decides. The job log says what to do next.",
    );
    assert.equal(findings[0], ".github/workflows/ci.yml (modified)");
    const decoded = findings
      .join("\n")
      .replaceAll("%0D", "\r")
      .replaceAll("%25", "%");
    for (const name of HOSTILE) {
      const finding = `${name} (added, with scripts)`;
      assert.ok(decoded.includes(finding), describe(result));
      // The full log keeps it as it was.
      assert.ok(result.stderr.includes(`  ${finding}\n`), describe(result));
    }
    assert.match(result.stderr, /merge it themselves as a repository admin/);
    assert.deepEqual(obeyed(result.stderr), ["error", "stop-commands"]);
    assert.deepEqual(obeyed(result.stdout), []);
  },
);

void test(
  "packed judge in Actions: no token and a wrong argument each have their own annotation",
  TIMEOUT,
  async () => {
    const noToken = await judge([], { GH_TOKEN: "" });
    assert.equal(noToken.result.code, 1, describe(noToken.result));
    assert.equal(noToken.annotations.length, 1, describe(noToken.result));
    assert.match(
      noToken.annotations[0] ?? "",
      /^::error title=Judge could not do its work::GitHub Actions gave the judge no token/,
    );
    const usage = await judge(["--pr", "x"]);
    assert.equal(usage.result.code, 2, describe(usage.result));
    assert.deepEqual(
      usage.annotations,
      [
        "::error title=Judge was started the wrong way::--pr needs a pull request number",
      ],
      describe(usage.result),
    );
  },
);

void test(
  "packed judge in Actions: an event file it can't read is annotated, and the error still ends the run",
  TIMEOUT,
  async () => {
    assert.ok(project, "the project was not set up");
    // A folder is there but can't be read as a file, on every system.
    const { result, annotations } = await judge([], {
      GITHUB_EVENT_PATH: project.cwd,
    });
    assert.equal(result.code, 1, describe(result));
    assert.equal(annotations.length, 1, describe(result));
    assert.match(
      annotations[0] ?? "",
      /^::error title=Judge could not do its work::the judge stopped on an unexpected error: EISDIR/,
    );
    // Node's own report of the error, as before.
    assert.match(result.stderr, /^.*Error: EISDIR.*$/m);
    assert.match(result.stderr, /^Node\.js v/m);
  },
);
