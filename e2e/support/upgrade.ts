// A real published-to-packed upgrade, with isolated package-manager caches and
// fake GitHub responses. Historical artifacts are frozen independently of the
// installer being tested; no source module acts as this fixture's tooling.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { initTestRepo } from "../../packages/temple-bar/src/testing/git-repo.ts";
import { PUBLISHED_RELEASES } from "../../packages/temple-bar/src/testing/published-output.ts";
import { createFakeGh } from "./fake-gh.ts";
import { seconds } from "../../scripts/scaffold-check/stop-tree.ts";
import { describe, logStep, run, type RunOptions } from "./run.ts";

/** How long the published tarball's download may take. */
const DOWNLOAD_DEADLINE = 120_000;

/** Runs one named step of an upgrade test. Its start and duration go to the
 * test's log, so a test that times out still shows the last step begun. */
export function runStep(
  name: string,
  command: string,
  args: readonly string[],
  options: Omit<RunOptions, "step">,
) {
  return run(command, args, { ...options, step: name });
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

/** Runs the project's own gate script in `dir`. */
export function upgradeGate(dir: string, env: NodeJS.ProcessEnv) {
  return runStep(`${path.basename(dir)}: gate`, "pnpm", ["run", "gate"], {
    cwd: dir,
    env,
  });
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
    Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)),
  );
  return {
    ...createFakeGh(workDir, clean),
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
  logStep(`start: download ${version}`);
  const began = Date.now();
  const response = await fetch(release.tarball, {
    signal: AbortSignal.timeout(DOWNLOAD_DEADLINE),
  });
  assert.equal(
    response.ok,
    true,
    `download ${release.tarball}: ${String(response.status)}`,
  );
  const bytes = Buffer.from(await response.arrayBuffer());
  logStep(`done: download ${version} (${seconds(Date.now() - began)})`);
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

export async function packedTarball(
  workDir: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const root = path.resolve(import.meta.dirname, "../..");
  const packed = await runStep("pack:local", "pnpm", ["pack:local", workDir], {
    cwd: root,
    env,
  });
  assert.equal(packed.code, 0, describe(packed));
  const manifest = JSON.parse(
    readFileSync(path.join(workDir, "stage/temple-bar/package.json"), "utf8"),
  ) as { version: string };
  return path.join(
    workDir,
    "tarballs",
    `londontypescript-temple-bar-${manifest.version}.tgz`,
  );
}

export async function upgradeProject(
  workDir: string,
  name: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const dir = path.join(workDir, name);
  mkdirSync(dir);
  initTestRepo(dir);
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
