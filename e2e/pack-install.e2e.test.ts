// The test that proves the published packages work from node_modules
// (subtask 1.8, P9.1a, the G5 class of bug). Both packages are built and
// packed as a release would pack them. Then, in a fresh repo, with pnpm
// (the only supported package manager; npm and foreign lockfiles are
// refused), the launcher runs from its tarball: it adds
// temple-bar (served from a local registry, from its tarball) and runs
// `temple-bar init`, with a fake `gh` standing in for GitHub. The result
// must refuse a commit to main, allow one on a branch, run the gate, and
// judge pull requests (against a fake GitHub API).

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import {
  CHECKED_WORKFLOWS,
  GATE_WORKFLOW_PATH,
  gateWorkflow,
} from "../packages/temple-bar/src/init/workflows.ts";
import { createFakeGh } from "./support/fake-gh.ts";
import { serveFakeGithubApi } from "./support/fake-github-api.ts";
import { packBoth, type Tarballs } from "./support/pack.ts";
import { serveTarball, type LocalRegistry } from "./support/registry.ts";
import { initRepo } from "./support/repo.ts";
import { describe, run, type RunResult } from "./support/run.ts";
import {
  assertInstalledParsers,
  probeRegexShapes,
} from "./support/unused-probes.ts";

const PACKAGE_NAME = "@londontypescript/temple-bar";

let workDir = "";
let tarballs: Tarballs;
let version = "";
let registry: LocalRegistry;
let baseEnv: NodeJS.ProcessEnv;

/** The environment minus anything the outer package manager set (the test
 * suite itself runs under `pnpm run`), so each launcher sees a clean one. */
function cleanEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^npm_/i.test(key)),
  );
}

before(async () => {
  workDir = mkdtempSync(path.join(tmpdir(), "temple-bar-pack-install-"));
  tarballs = await packBoth(workDir);
  const manifest = JSON.parse(
    readFileSync(
      path.join(workDir, "stage", "temple-bar", "package.json"),
      "utf8",
    ),
  ) as { name: string; version: string };
  version = manifest.version;
  registry = await serveTarball(manifest, tarballs.templeBar);
  baseEnv = {
    ...createFakeGh(workDir, cleanEnv()),
    // pnpm up to 11 reads npm_config_*, pnpm 12 only pnpm_config_*.
    npm_config_registry: registry.url,
    pnpm_config_registry: registry.url,
    npm_config_cache: path.join(workDir, "npm-cache"),
    npm_config_store_dir: path.join(workDir, "pnpm-store"),
    npm_config_cache_dir: path.join(workDir, "pnpm-cache"),
  };
});

after(async () => {
  await registry.close();
  rmSync(workDir, { recursive: true, force: true });
});

/** A project with one commit on main, node_modules ignored, and a GitHub
 * origin, never contacted: the fake gh answers for GitHub, and its
 * environment keeps git from connecting over SSH. */
async function makeProject(name: string): Promise<string> {
  const dir = path.join(workDir, name);
  const git = (args: string[]) => run("git", args, { cwd: dir, env: baseEnv });
  mkdirSync(dir);
  await initRepo(dir);
  writeFileSync(path.join(dir, ".gitignore"), "node_modules/\n");
  writeFileSync(path.join(dir, "README.md"), "# widgets\n");
  await git(["add", "-A"]);
  await git(["commit", "-q", "-m", "Initial commit"]);
  await git(["remote", "add", "origin", "git@github.com:acme/widgets.git"]);
  return dir;
}

interface CommandLine {
  readonly command: string;
  readonly args: readonly string[];
}

/** How each package manager runs a `create-*` launcher from a tarball. */
const launchers: Record<"npm" | "pnpm", (tarball: string) => CommandLine> = {
  npm: (tarball) => ({
    command: "npm",
    args: ["exec", "--yes", `--package=${tarball}`, "--", "create-temple-bar"],
  }),
  pnpm: (tarball) => ({
    command: "pnpm",
    args: [`--package=${tarball}`, "dlx", "create-temple-bar"],
  }),
};

/** The refusal must leave the repo exactly as it was, and its rerun hint
 * must name the version that was launched, never `@latest`. */
function assertRefusedWithHelp(launch: RunResult, dir: string): void {
  assert.notEqual(launch.code, 0, describe(launch));
  assert.match(launch.stderr, /temple-bar needs pnpm/);
  assert.ok(
    launch.stderr.includes(
      `pnpm create @londontypescript/temple-bar@${version}\n`,
    ),
    launch.stderr,
  );
  assert.ok(!existsSync(path.join(dir, "package.json")), "no package.json");
  assert.ok(!existsSync(path.join(dir, "AGENTS.md")), "no AGENTS.md");
  assert.ok(!existsSync(path.join(dir, "node_modules")), "no install");
}

void test(
  "npm: the packed launcher refuses with a helpful message and changes nothing",
  { timeout: 300_000 },
  async () => {
    const dir = await makeProject("npm-refused");
    const launcher = launchers.npm(tarballs.createTempleBar);
    const launch = await run(launcher.command, launcher.args, {
      cwd: dir,
      env: baseEnv,
    });
    assertRefusedWithHelp(launch, dir);
    assert.match(launch.stderr, /https:\/\/pnpm\.io\/installation/);
  },
);

void test(
  "pnpm: the packed launcher refuses a repo with another package manager's lockfile",
  { timeout: 300_000 },
  async () => {
    const dir = await makeProject("lockfile-refused");
    writeFileSync(path.join(dir, "yarn.lock"), "");
    const launcher = launchers.pnpm(tarballs.createTempleBar);
    const launch = await run(launcher.command, launcher.args, {
      cwd: dir,
      env: baseEnv,
    });
    assertRefusedWithHelp(launch, dir);
    // pnpm started this, so the advice is to move the project to pnpm, not
    // to install pnpm, which would lead straight back to this refusal.
    assert.match(launch.stderr, /Switch the project to pnpm first/);
    assert.match(launch.stderr, /pnpm import/);
    assert.doesNotMatch(launch.stderr, /npm install -g pnpm/);
  },
);

for (const pm of ["pnpm"] as const) {
  void test(
    `${pm}: the packed launcher sets up a repo that refuses commits to main and runs the gate`,
    { timeout: 300_000 },
    async () => {
      const dir = await makeProject(`${pm}-project`);
      const inDir = { cwd: dir, env: baseEnv };
      const launcher = launchers[pm](tarballs.createTempleBar);

      const launch = await run(launcher.command, launcher.args, inDir);
      // Setup's pull request hasn't merged, so the judge workflow isn't on
      // the default branch and CodeQL has nothing to scan yet: the only
      // state that ends 0 without finishing, and setup says so.
      assert.equal(launch.code, 0, describe(launch));
      assert.match(
        launch.stdout,
        /Local setup is done; GitHub protection isn't finished:\n- The judge workflow \(\.github\/workflows\/temple-bar-judge\.yml\) isn't on the default branch yet, so the judge's check, the "temple-bar gate" check and the "temple-bar pr-title" check aren't required yet:/,
      );
      assert.match(
        launch.stdout,
        /\n- CodeQL has nothing to scan on the default branch yet \(no workflows, TypeScript or JavaScript\), so setup left it alone\./,
      );
      assert.doesNotMatch(launch.stdout, /temple-bar is set up/);
      assert.ok(
        registry.requested.includes(PACKAGE_NAME),
        "added from the registry",
      );
      assertInstalledParsers(inDir);

      const pkg = JSON.parse(
        readFileSync(path.join(dir, "package.json"), "utf8"),
      ) as {
        devDependencies?: Record<string, string>;
        packageManager?: string;
        scripts?: Record<string, string>;
      };
      // Exact, not a ^ range, so a later install can't drift.
      assert.equal(pkg.devDependencies?.[PACKAGE_NAME], version);
      assert.equal(pkg.scripts?.gate, "temple-bar gate");
      assert.equal(pkg.scripts.prepare, "temple-bar hook install");
      assert.ok(existsSync(path.join(dir, "AGENTS.md")));
      assert.ok(
        existsSync(
          path.join(dir, ".github", "workflows", "temple-bar-judge.yml"),
        ),
        "the judge workflow is written",
      );
      for (const workflow of CHECKED_WORKFLOWS) {
        const file = path.join(dir, workflow.path);
        assert.ok(existsSync(file), `the ${workflow.label} is written`);
        assert.equal(readFileSync(file, "utf8"), workflow.content);
      }
      // The workflows install the pnpm package.json names, so setup names
      // the one running it.
      assert.match(pkg.packageManager ?? "", /^pnpm@\d+\.\d+\.\d+/);
      assert.ok(existsSync(path.join(dir, ".git", "hooks", "pre-commit")));
      assert.match(
        readFileSync(path.join(dir, ".gitignore"), "utf8"),
        /^\.claude\/worktrees\/$/m,
        "Claude Code's worktree folder is ignored",
      );

      const onMain = await run(
        "git",
        ["commit", "--allow-empty", "-m", "direct"],
        inDir,
      );
      assert.notEqual(onMain.code, 0, describe(onMain));
      assert.match(onMain.stderr, /refusing to commit directly to main/);

      await run("git", ["switch", "-q", "-c", "feature"], inDir);
      const onBranch = await run(
        "git",
        ["commit", "--allow-empty", "-m", "chore: work"],
        inDir,
      );
      assert.equal(onBranch.code, 0, describe(onBranch));

      // The gate's ruleset check reads GitHub's API for a GitHub origin.
      // acme/widgets is made up, and an anonymous call from a shared CI
      // runner can be rate-limited, which fails the gate in CI. Pointing
      // origin off GitHub keeps this project's promise that GitHub is never
      // contacted; the ruleset check has its own tests with a fake network.
      await run(
        "git",
        [
          "remote",
          "set-url",
          "origin",
          "https://git.example.invalid/acme/widgets.git",
        ],
        inDir,
      );
      const gate = await run(pm, ["run", "gate"], inDir);
      assert.equal(gate.code, 0, describe(gate));
      assert.match(gate.stdout, /within the \d+-line cap/);
      assert.match(
        gate.stdout,
        /skipped +branch ruleset \(origin is not on GitHub\)/,
      );
      assert.match(gate.stdout, /passed +gate and title workflows/);
      await probeRegexShapes(inDir);

      // An edited gate workflow fails the installed gate, which names the
      // file and the line.
      const gatePath = path.join(dir, GATE_WORKFLOW_PATH);
      const lines = gateWorkflow().split("\n");
      const gateStep = lines.indexOf("        run: pnpm gate");
      lines[gateStep] = "        run: pnpm gate || true";
      writeFileSync(gatePath, lines.join("\n"));
      const editedGate = await run(pm, ["run", "gate"], inDir);
      assert.equal(editedGate.code, 1, describe(editedGate));
      assert.match(
        editedGate.stderr,
        new RegExp(
          `\\.github/workflows/temple-bar-gate\\.yml differs from the copy this temple-bar writes, from line ${RegExp.escape(String(gateStep + 1))}\\.`,
        ),
      );
      writeFileSync(gatePath, gateWorkflow());

      // The judge the workflow runs is the installed one: it passes a pull
      // request that leaves the checks alone and fails one that edits CI.
      // Each pull request's head is the base tip with one file changed: code
      // in the first, a workflow in the second.
      const base = {
        "package.json": "{}\n",
        "src/a.ts": "export {};\n",
        ".github/workflows/ci.yml": "name: CI\n",
      };
      const baseSha = "b".repeat(40);
      const codeSha = "1".repeat(40);
      const ciSha = "2".repeat(40);
      const api = await serveFakeGithubApi(
        "acme",
        "widgets",
        [
          { number: 1, headShas: [codeSha] },
          { number: 2, headShas: [ciSha] },
        ],
        {
          branches: { main: [baseSha] },
          trees: {
            [baseSha]: base,
            [codeSha]: { ...base, "src/a.ts": "export const a = 1;\n" },
            [ciSha]: {
              ...base,
              ".github/workflows/ci.yml": "name: CI\non: push\n",
            },
          },
        },
      );
      try {
        const judgeEnv = {
          cwd: dir,
          env: {
            ...baseEnv,
            GITHUB_API_URL: api.url,
            GITHUB_REPOSITORY: "acme/widgets",
          },
        };
        const passes = await run(
          pm,
          ["exec", "temple-bar", "judge", "--pr", "1"],
          judgeEnv,
        );
        assert.equal(passes.code, 0, describe(passes));
        assert.match(passes.stdout, /#1 leaves the checks alone/);
        const fails = await run(
          pm,
          ["exec", "temple-bar", "judge", "--pr", "2"],
          judgeEnv,
        );
        assert.equal(fails.code, 1, describe(fails));
        assert.match(fails.stderr, /\.github\/workflows\/ci\.yml \(modified\)/);
        assert.match(fails.stderr, /merge it themselves as a repository admin/);
      } finally {
        await api.close();
      }

      writeFileSync(path.join(dir, "index.js"), "export {};\n");
      const gateWithCode = await run(pm, ["run", "gate"], inDir);
      assert.notEqual(gateWithCode.code, 0, describe(gateWithCode));
      assert.match(
        gateWithCode.stderr,
        /missing script\(s\): typecheck, lint, format:check, test/,
      );
    },
  );
}
