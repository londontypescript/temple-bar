// A real published-to-packed upgrade, with isolated package-manager caches and
// fake GitHub responses, for `gh` and for `fetch`, so nothing here depends on
// GitHub being up. Historical artifacts are frozen independently of the
// installer being tested; no source module acts as this fixture's tooling.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { INSTALLED_SHIMS } from "../../packages/temple-bar/src/gate/core.ts";
import { CHECKED_WORKFLOWS } from "../../packages/temple-bar/src/init/workflows.ts";
import {
  JUDGE_WORKFLOW_PATH,
  judgeWorkflow,
} from "../../packages/temple-bar/src/judge/workflow.ts";
import {
  outputFromRelease,
  PUBLISHED_RELEASES,
} from "../../packages/temple-bar/src/testing/published-output.ts";
import { seconds } from "../../scripts/scaffold-check/stop-tree.ts";
import { createFakeGh } from "./fake-gh.ts";
import {
  loggingReads,
  readsIn,
  withFakeGithubFetch,
} from "./fake-github-fetch.ts";
import { packBoth } from "./pack.ts";
import { initRepo } from "./repo.ts";
import {
  describe,
  logStep,
  run,
  type RunOptions,
  type RunResult,
} from "./run.ts";

/** How long the published tarball's download may take. */
const DOWNLOAD_DEADLINE = 120_000;

/** Half what run() allows by default. These tests have 300 s for a dozen
 * steps, and a stop can take 20 s: with this, any step that starts in the
 * first 160 s is named by its own failure. No step takes nearly as long; the
 * whole of the slowest test takes 139 s on CI's Windows runners. */
const STEP_DEADLINE = 120_000;

/** Runs one named step of an upgrade test. */
export function runStep(
  name: string,
  command: string,
  args: readonly string[],
  options: Omit<RunOptions, "step">,
) {
  return run(command, args, {
    deadline: STEP_DEADLINE,
    ...options,
    step: name,
  });
}

/** Runs the installed temple-bar's setup in `dir`. */
export function upgradeSetup(dir: string, env: NodeJS.ProcessEnv) {
  return runStep(
    `${path.basename(dir)}: setup`,
    "pnpm",
    ["exec", "temple-bar", "init"],
    { cwd: dir, env },
  );
}

let gates = 0;

/** Runs the project's own gate script in `dir`, also returning what it read
 * from GitHub, which answers nothing but errors during an `outage`. */
export async function upgradeGate(
  dir: string,
  env: NodeJS.ProcessEnv,
  { outage = false } = {},
): Promise<RunResult & { readonly reads: readonly string[] }> {
  const log = `${dir}-github-reads-${String(++gates)}.log`;
  const result = await runStep(
    `${path.basename(dir)}: gate${outage ? " during a GitHub outage" : ""}`,
    "pnpm",
    ["run", "gate"],
    { cwd: dir, env: loggingReads(env, log, outage) },
  );
  return { ...result, reads: readsIn(log) };
}

/** An install that prints its progress line by line into the test's log, so
 * a stalled download names what it stalled on. */
function install(
  dir: string,
  label: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
) {
  return runStep(
    `${path.basename(dir)}: pnpm ${label}`,
    "pnpm",
    [...args, "--reporter=append-only"],
    {
      cwd: dir,
      env,
      onOutput: (text) => {
        process.stderr.write(text);
      },
    },
  );
}

export function upgradeEnv(workDir: string): NodeJS.ProcessEnv {
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^(npm_.*|GH_TOKEN|GITHUB_TOKEN|GITHUB_ACTIONS)$/i.test(key),
    ),
  );
  return {
    ...withFakeGithubFetch(workDir, createFakeGh(workDir, clean)),
    // In GitHub Actions the gate fails when it can't read GitHub; elsewhere
    // it skips those checks and passes. Always the former here, so a laptop
    // sees what CI would. The token is made up: a read that did reach GitHub
    // would be refused, and fail the gate.
    GITHUB_ACTIONS: "true",
    GH_TOKEN: "made-up-for-the-upgrade-tests",
    npm_config_cache: path.join(workDir, "npm-cache"),
    npm_config_store_dir: path.join(workDir, "pnpm-store"),
    npm_config_cache_dir: path.join(workDir, "pnpm-cache"),
  };
}

export async function publishedTarball(
  workDir: string,
  version: string,
): Promise<string> {
  const release = PUBLISHED_RELEASES.find(
    (release) => release.version === version,
  );
  assert.ok(release, "published package has frozen integrity provenance");
  const step = `download ${version}`;
  logStep(`start: ${step}`);
  const began = Date.now();
  let response: Response;
  let bytes: Buffer;
  try {
    response = await fetch(release.tarball, {
      signal: AbortSignal.timeout(DOWNLOAD_DEADLINE),
    });
    bytes = Buffer.from(await response.arrayBuffer());
  } catch (error) {
    // Node's own message names neither the step nor the address.
    const message = `${step}: ${release.tarball} failed after ${seconds(Date.now() - began)}: ${String(error)}`;
    logStep(`failed: ${message}`);
    throw new Error(message, { cause: error });
  }
  assert.equal(
    response.ok,
    true,
    `download ${release.tarball}: ${String(response.status)}`,
  );
  logStep(`done: ${step} (${seconds(Date.now() - began)})`);
  const integrity = `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
  assert.equal(
    integrity,
    release.integrity,
    "published package integrity differs from frozen provenance",
  );
  const tarball = path.join(workDir, `published-${version}.tgz`);
  writeFileSync(tarball, bytes);
  return tarball;
}

/** This checkout's temple-bar, packed as `pnpm pack:local` does. Not through
 * that command: a stop can't reach what a run() inside a command started. */
export async function packedTarball(workDir: string): Promise<string> {
  return (await packBoth(workDir)).templeBar;
}

export async function upgradeProject(
  workDir: string,
  name: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const dir = path.join(workDir, name);
  mkdirSync(dir);
  await initRepo(dir);
  writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  writeFileSync(path.join(dir, "README.md"), "# widgets\n");
  writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({
      name: "widgets",
      private: true,
      packageManager: "pnpm@10.34.5",
    }),
  );
  for (const args of [
    ["add", "-A"],
    ["commit", "-qm", "Initial commit"],
    ["remote", "add", "origin", "git@github.com:acme/widgets.git"],
  ]) {
    const git = await runStep(`${name}: git ${args[0] ?? ""}`, "git", args, {
      cwd: dir,
      env,
    });
    assert.equal(git.code, 0, describe(git));
  }
  return dir;
}

export async function installUpgradePackage(
  dir: string,
  tarball: string,
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const installed = await install(
    dir,
    `add ${path.basename(tarball)}`,
    ["add", "--save-dev", tarball],
    env,
  );
  assert.equal(installed.code, 0, describe(installed));
  // `pnpm add` changes the dependency but does not run this project's prepare.
  // Fresh clones and worktrees exercise prepare through the normal install.
  const prepared = await install(
    dir,
    "install --frozen-lockfile",
    ["install", "--frozen-lockfile"],
    env,
  );
  assert.equal(prepared.code, 0, describe(prepared));
}

export const workflows = [
  { path: JUDGE_WORKFLOW_PATH, content: judgeWorkflow() },
  ...CHECKED_WORKFLOWS,
];

export function assertCurrentShims(dir: string): void {
  for (const [name, content] of Object.entries(INSTALLED_SHIMS))
    assert.equal(
      readFileSync(path.join(dir, ".git/hooks", name), "utf8"),
      content,
      `${name}: recognized old artifact was not upgraded`,
    );
}

/** This release's workflows, or exactly what `release` wrote. */
export function assertWorkflows(dir: string, release?: string): void {
  for (const workflow of workflows)
    assert.equal(
      readFileSync(path.join(dir, workflow.path), "utf8"),
      release === undefined
        ? workflow.content
        : outputFromRelease(workflow.path, release),
      `${workflow.path}: recognized old artifact was not upgraded`,
    );
}

export function assertCurrent(dir: string): void {
  assertCurrentShims(dir);
  assertWorkflows(dir);
}
