// Integration test: a real temp git repo, the real filesystem and the real
// hook installer (hooks/install.ts), with only gh and the prompt faked so
// nothing reaches GitHub.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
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
import test from "node:test";

import { freshAgentsMd } from "./agents-template.ts";
import { createInitCommand } from "./command.ts";
import { COMPANION_FILES } from "./companion-docs.ts";
import { finishedWorld } from "./testing/github-world-presets.ts";
import { worldAnswer } from "./testing/github-world.ts";
import { ACME_WIDGETS, PNPM_USER_AGENT } from "./testing/command-fixture.ts";
import { CHECKED_WORKFLOWS } from "./workflows.ts";
import { createRealContext } from "../context.ts";
import { installHooks } from "../hooks/install.ts";
import {
  createFakeGh,
  createFakePrompt,
  createFakeWriter,
} from "../testing/fakes.ts";
import { initTestRepo } from "../testing/git-repo.ts";
import { createFsSeam } from "../seams/fs.ts";
import type { Context } from "../context.ts";
import type { GhResult } from "../seams/gh.ts";

function makeRepo(withCommit: boolean): string {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-init-integration-"));
  initTestRepo(dir);
  execFileSync(
    "git",
    ["remote", "add", "origin", "git@github.com:acme/widgets.git"],
    { cwd: dir },
  );
  if (withCommit) {
    execFileSync("git", ["commit", "--allow-empty", "-m", "initial"], {
      cwd: dir,
    });
  }
  return dir;
}

/** gh installed and signed in; GitHub already has both rulesets, and
 * requires CodeQL: protection is finished. */
function fakeGhScript(args: readonly string[]): GhResult {
  if (args[0] === "--version") {
    return { code: 0, stdout: "gh 2.0.0", stderr: "", notFound: false };
  }
  // Setup's owner checks: acme is an organisation, and its repositories
  // are public.
  if (args[0] === "api" && args[2] === "--hostname") {
    const path = args[1] ?? "";
    if (path === "users/acme") {
      return {
        code: 0,
        stdout: JSON.stringify({ login: "acme", type: "Organization" }),
        stderr: "",
        notFound: false,
      };
    }
    if (/^repos\/acme\/[^/]+$/.test(path)) {
      return { code: 0, stdout: ACME_WIDGETS, stderr: "", notFound: false };
    }
  }
  return (
    worldAnswer(finishedWorld(), args) ?? {
      code: 0,
      stdout: "",
      stderr: "",
      notFound: false,
    }
  );
}

/** The real context, run as `pnpm exec` runs setup, whatever runs the
 * tests: pnpm's version comes from this, and setup records it. */
function realContext(): Context {
  return {
    ...createRealContext(),
    env: { ...process.env, npm_config_user_agent: PNPM_USER_AGENT },
  };
}

/** The remote-tracking ref origin/HEAD names, which the hooks read. */
function originHead(dir: string): string {
  return execFileSync(
    "git",
    ["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
    { cwd: dir, encoding: "utf8" },
  ).trim();
}

function gitConfig(dir: string, key: string): string {
  return execFileSync("git", ["config", "--local", "--get", key], {
    cwd: dir,
    encoding: "utf8",
  }).trim();
}

void test("integration: init sets up a real repo (AGENTS.md, scripts, real hooks), and a second run writes nothing", async () => {
  const dir = makeRepo(true);
  try {
    const stderr = createFakeWriter();
    const ctx: Context = {
      ...realContext(),
      fs: createFsSeam(),
      gh: createFakeGh(fakeGhScript),
      prompt: createFakePrompt({ interactive: false, answer: "no-terminal" }),
      stdout: createFakeWriter(),
      stderr,
      cwd: dir,
    };
    const command = createInitCommand({ installHooks });

    const firstStdout = createFakeWriter();
    const code = await command.run([], { ...ctx, stdout: firstStdout });

    assert.equal(code, 0, stderr.lines.join(""));
    // The setup is uncommitted and main now refuses direct commits, so the
    // first run says how to land it through a pull request.
    assert.match(firstStdout.lines.join(""), /git switch -c temple-bar-setup/);
    assert.match(firstStdout.lines.join(""), /gh pr create/);
    const agents = readFileSync(path.join(dir, "AGENTS.md"), "utf8");
    assert.equal(agents, freshAgentsMd());
    for (const file of COMPANION_FILES) {
      assert.equal(
        readFileSync(path.join(dir, file.path), "utf8"),
        file.content,
      );
    }
    for (const workflow of CHECKED_WORKFLOWS) {
      const file = path.join(dir, workflow.path);
      assert.ok(existsSync(file), `the ${workflow.label} is written`);
      assert.equal(readFileSync(file, "utf8"), workflow.content);
    }
    const pkg = JSON.parse(
      readFileSync(path.join(dir, "package.json"), "utf8"),
    ) as { packageManager: string; scripts: Record<string, string> };
    assert.equal(pkg.scripts.prepare, "temple-bar hook install");
    assert.equal(pkg.scripts.gate, "temple-bar gate");
    assert.equal(pkg.packageManager, "pnpm@10.34.5");
    assert.ok(existsSync(path.join(dir, ".git", "hooks", "pre-commit")));
    assert.ok(
      existsSync(path.join(dir, ".git", "hooks", "reference-transaction")),
    );
    assert.ok(existsSync(path.join(dir, ".git", "hooks", "post-checkout")));
    // Unset, so git runs the hooks from the folder every worktree shares.
    assert.throws(() => gitConfig(dir, "core.hooksPath"));
    assert.equal(gitConfig(dir, "pull.ff"), "only");
    // GitHub's default branch is recorded, and never having been fetched
    // here, comes with the command that fetches it.
    assert.equal(originHead(dir), "refs/remotes/origin/main");
    assert.match(
      stderr.lines.join(""),
      /^The hooks protect main, the default branch GitHub names, but this clone hasn't fetched it/,
    );

    const secondStdout = createFakeWriter();
    const secondCode = await command.run([], { ...ctx, stdout: secondStdout });

    assert.equal(secondCode, 0);
    const second = secondStdout.lines.join("");
    assert.match(
      second,
      /AGENTS\.md already has temple-bar's rules; left it alone/,
    );
    assert.equal(readFileSync(path.join(dir, "AGENTS.md"), "utf8"), agents);
    assert.match(second, /already has the required scripts; left it alone/);
    assert.match(second, /Git hooks already installed; left them alone/);
    assert.doesNotMatch(second, /Next:/, "nothing to land on a second run");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

void test("integration: an empty repo, yes: first commit has setup's files and no node_modules/, then GitHub, then hooks; a second run changes nothing", async () => {
  const parent = mkdtempSync(
    path.join(tmpdir(), "temple-bar-init-integration-"),
  );
  // Named after the one repository the fake GitHub answers for, so the
  // repository setup creates is that one.
  const dir = path.join(parent, "widgets");
  // Where setup's push lands instead of GitHub: the push itself is real.
  const github = mkdtempSync(path.join(tmpdir(), "temple-bar-github-"));
  execFileSync("git", ["init", "--bare", "--initial-branch=main", github]);
  try {
    mkdirSync(dir);
    initTestRepo(dir);
    mkdirSync(path.join(dir, "node_modules", "dep"), { recursive: true });
    writeFileSync(path.join(dir, "node_modules", "dep", "index.js"), "x");
    writeFileSync(path.join(dir, "keep.txt"), "already here");
    const ghCalls: string[] = [];
    const stderr = createFakeWriter();
    const real = realContext();
    const ctx: Context = {
      ...real,
      fs: createFsSeam(),
      git: {
        run: (args, cwd, input) =>
          real.git.run(
            args.includes("push")
              ? args.map((arg) => (arg === "origin" ? github : arg))
              : args,
            cwd,
            input,
          ),
      },
      // `gh repo create` is faked, but does what the real one does: adds
      // origin for the repository it made, and prints that repository's
      // URL. The hooks must not exist yet at that point.
      gh: createFakeGh((args) => {
        if (args[0] === "repo") {
          ghCalls.push(args.join(" "));
          assert.equal(
            existsSync(path.join(dir, ".git", "hooks", "pre-commit")),
            false,
          );
          execFileSync(
            "git",
            ["remote", "add", "origin", `git@github.com:${args[2] ?? ""}.git`],
            { cwd: dir },
          );
          return {
            code: 0,
            stdout: `https://github.com/${args[2] ?? ""}\n`,
            stderr: "",
            notFound: false,
          };
        }
        return fakeGhScript(args);
      }),
      prompt: createFakePrompt({ interactive: true, answer: "yes" }),
      stdout: createFakeWriter(),
      stderr,
      cwd: dir,
    };
    const command = createInitCommand({ installHooks });

    const code = await command.run(["--owner", "acme"], ctx);

    assert.equal(code, 0, stderr.lines.join(""));
    assert.equal(ghCalls.length, 1);
    assert.equal(
      ghCalls[0],
      `repo create acme/${path.basename(dir)} --public --source . --remote origin`,
    );
    // Exactly the first commit went to GitHub's main, and no tag.
    const pushed = execFileSync(
      "git",
      ["for-each-ref", "--format=%(refname) %(objectname)"],
      { cwd: github, encoding: "utf8" },
    );
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: dir,
      encoding: "utf8",
    }).trim();
    assert.equal(pushed, `refs/heads/main ${head}\n`);
    assert.equal(originHead(dir), "refs/remotes/origin/main");
    const tracked = execFileSync("git", ["ls-files"], {
      cwd: dir,
      encoding: "utf8",
    })
      .split("\n")
      .filter(Boolean);
    assert.deepEqual(tracked, [
      ".gitattributes",
      ".github/workflows/temple-bar-gate.yml",
      ".github/workflows/temple-bar-judge.yml",
      ".github/workflows/temple-bar-pr-title.yml",
      ".gitignore",
      ".prettierignore",
      "AGENTS.md",
      "CLAUDE.md",
      "docs/adr/0000-template.md",
      "docs/agents-rationale.md",
      "docs/conventions.md",
      "docs/delegation.md",
      "docs/incidents.md",
      "docs/phase-boundaries.md",
      "docs/planning.md",
      "docs/pull-requests.md",
      "keep.txt",
      "package.json",
    ]);
    assert.ok(existsSync(path.join(dir, ".git", "hooks", "pre-commit")));

    // Second run: origin exists now, so nothing is offered or written.
    const before = readFileSync(path.join(dir, ".gitignore"), "utf8");
    const secondCode = await command.run([], ctx);
    assert.equal(secondCode, 0);
    assert.equal(readFileSync(path.join(dir, ".gitignore"), "utf8"), before);
    assert.equal(ghCalls.length, 1);
  } finally {
    rmSync(github, { recursive: true, force: true });
    rmSync(parent, { recursive: true, force: true });
  }
});
