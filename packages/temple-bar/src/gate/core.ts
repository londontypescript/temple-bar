// The gate's core-setup check: everything setup installs must still be in
// place. Without it, the rules could be trimmed quietly, one file or one
// hook at a time, and nothing would notice, because a missing hook simply
// doesn't run. The gate is the only place this is checked (there is no
// separate health command), so it runs on every gate run.
//
// What setup installs, and how each piece is checked:
// - the hook shims in git's shared hooks folder: present, and byte for byte
//   the shims this temple-bar ships (compared by SHA-256), so an edited shim
//   fails as surely as a deleted one; and executable, except on Windows,
//   because git skips a hook that isn't;
// - git config: no `core.hooksPath` anywhere (while it is set, git runs no
//   hook from the shared folder) and `pull.ff` set to `only`;
// - .gitignore with every line setup keeps there, and the `prepare`,
//   `gate`, `ready` and `merge` scripts in package.json, as setup writes
//   them (`prepare` may also chain after the project's own command);
// - AGENTS.md with temple-bar's marked block in it, byte for byte the block
//   this temple-bar writes. A missing file, a file with no block, an edit
//   inside the block and markers that don't pair up all fail: each leaves
//   agents without the rules, or with rules nobody agreed.
//
// The AGENTS.md size check skips a repo with no AGENTS.md (see
// docs/adr/0007-what-the-gate-checks.md); this check is the one that fails
// it, so the size check doesn't fail it a second time. What a project
// writes itself after setup (its other scripts and .gitignore lines, its
// own text around the block) is its own: only setup's exact lines count.

import { createHash } from "node:crypto";
import path from "node:path";

import type { Context } from "../context.ts";
import {
  COMMIT_MSG_SHIM,
  POST_CHECKOUT_SHIM,
  PRE_COMMIT_SHIM,
  PRE_PUSH_SHIM,
  REFERENCE_TRANSACTION_SHIM,
} from "../hooks/shims.ts";
import {
  isCurrentBlock,
  locateTempleBarBlock,
  RESTORE_BLOCK,
} from "../init/agents-template.ts";
import { GITIGNORE_LINES } from "../init/files.ts";
import { classifyDiskTarget } from "../init/write-target.ts";
import {
  GATE_SCRIPT,
  isTempleBarPrepare,
  PREPARE_SCRIPT,
  MERGE_SCRIPT,
  READY_SCRIPT,
} from "../init/package-json.ts";
import { RERUN_INIT } from "../init/requirements.ts";
import type { CheckOutcome } from "./report.ts";

export const CORE_CHECK = "core setup";

const HOOK_INSTALL = "pnpm exec temple-bar hook install";

/** Every hook setup installs, by the name git runs it under. */
export const INSTALLED_SHIMS: Readonly<Record<string, string>> = {
  "pre-commit": PRE_COMMIT_SHIM,
  "commit-msg": COMMIT_MSG_SHIM,
  "pre-push": PRE_PUSH_SHIM,
  "reference-transaction": REFERENCE_TRANSACTION_SHIM,
  "post-checkout": POST_CHECKOUT_SHIM,
};

/** The package.json scripts setup writes, with their commands. `gate`,
 * `ready` and `merge` must match exactly; `prepare` may also be chained
 * after the project's own command (`isTempleBarPrepare` says which forms
 * count). */
export const INSTALLED_SCRIPTS: Readonly<Record<string, string>> = {
  prepare: PREPARE_SCRIPT,
  gate: GATE_SCRIPT,
  ready: READY_SCRIPT,
  merge: MERGE_SCRIPT,
};

export interface CoreProblem {
  /** What is wrong, naming the file, hook or setting. */
  readonly problem: string;
  /** What to do to put it back. */
  readonly fix: string;
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

async function readGitConfig(
  ctx: Context,
  key: string,
): Promise<string | undefined> {
  const result = await ctx.git.run(["config", "--get", key], ctx.cwd);
  return result.code === 0 ? result.stdout.trim() : undefined;
}

/** What puts back the executable bit of a hook whose bytes are right. The
 * install does, except through a link (the hook itself or the hooks folder):
 * it refuses to write there, so the file the link leads to needs chmod. */
async function executableFix(
  ctx: Context,
  gitDir: string,
  name: string,
): Promise<string> {
  const target = await classifyDiskTarget(ctx, gitDir, `hooks/${name}`);
  if (target.kind === "file") {
    return `run \`${HOOK_INSTALL}\` to make it executable again`;
  }
  const quoted = path.join(gitDir, "hooks", name).replaceAll("'", "'\\''");
  return `run \`chmod a+x '${quoted}'\`, which changes the file the link leads to`;
}

async function checkHooks(
  ctx: Context,
  platform: NodeJS.Platform,
): Promise<CoreProblem[]> {
  const result = await ctx.git.run(["rev-parse", "--git-common-dir"], ctx.cwd);
  if (result.code !== 0) {
    return [
      {
        problem: "git could not say where this repo's hooks folder is",
        fix: "run the gate from inside the repo's checkout",
      },
    ];
  }
  // Relative (".git") in the main worktree, absolute in any other.
  const dir = result.stdout.trim();
  const gitDir = path.isAbsolute(dir) ? dir : path.join(ctx.cwd, dir);
  const hooksDir = path.join(gitDir, "hooks");

  const problems: CoreProblem[] = [];
  for (const [name, content] of Object.entries(INSTALLED_SHIMS)) {
    const file = path.join(hooksDir, name);
    const installed = await ctx.fs.readText(file);
    if (installed === undefined) {
      problems.push({
        problem: `the ${name} hook is missing`,
        fix: `run \`${HOOK_INSTALL}\` to put it back`,
      });
      continue;
    }
    // Windows has no executable bit, and git there runs a hook without one,
    // so there is nothing to check.
    const skipped =
      platform !== "win32" && !(await ctx.fs.isExecutable(file))
        ? "isn't executable, so git skips it"
        : undefined;
    if (sha256(installed) !== sha256(content)) {
      // One fix for both: the install leaves an edited hook as it is, its
      // permissions included, but writes a deleted one executable.
      problems.push({
        problem:
          `the ${name} hook differs from the one temple-bar installs` +
          (skipped === undefined ? "" : `, and ${skipped}`),
        fix: `delete ${file}, then run \`${HOOK_INSTALL}\` to write it again`,
      });
    } else if (skipped !== undefined) {
      problems.push({
        problem: `the ${name} hook ${skipped}`,
        fix: await executableFix(ctx, gitDir, name),
      });
    }
  }
  return problems;
}

async function checkGitConfig(ctx: Context): Promise<CoreProblem[]> {
  const problems: CoreProblem[] = [];
  const hooksPath = await readGitConfig(ctx, "core.hooksPath");
  if (hooksPath !== undefined) {
    problems.push({
      problem: `core.hooksPath is set to "${hooksPath}", so git runs none of temple-bar's hooks`,
      fix: "remove core.hooksPath from your git config (`git config --show-origin --get core.hooksPath` shows which file sets it)",
    });
  }
  const pullFf = await readGitConfig(ctx, "pull.ff");
  if (pullFf !== "only") {
    problems.push({
      problem:
        pullFf === undefined
          ? "pull.ff is not set, so a pull can make a merge commit"
          : `pull.ff is "${pullFf}", so a pull can make a merge commit`,
      fix: "run `git config pull.ff only`",
    });
  }
  return problems;
}

async function checkGitignore(ctx: Context): Promise<CoreProblem[]> {
  const content = await ctx.fs.readText(path.join(ctx.cwd, ".gitignore"));
  const present = new Set(
    (content ?? "").split(/\r?\n/).map((line) => line.trim()),
  );
  const missing = GITIGNORE_LINES.filter((line) => !present.has(line));
  if (missing.length === 0) {
    return [];
  }
  return [
    {
      problem:
        content === undefined
          ? ".gitignore is missing"
          : `.gitignore lacks line(s) setup keeps there: ${missing.join(", ")}`,
      fix: `add these lines to .gitignore: ${missing.join(" ")}`,
    },
  ];
}

/** AGENTS.md must hold temple-bar's block, exactly as this release's setup
 * writes it, like the hook shims. The block is how agents get the rules, so
 * a repo without the file, or with a file that has no block (an empty one
 * included), fails as surely as one whose block was edited: either way the
 * agents working there don't get temple-bar's rules. Setup writes the file,
 * or adds the block at the end of one that exists. */
async function checkAgentsBlock(ctx: Context): Promise<CoreProblem[]> {
  const content = await ctx.fs.readText(path.join(ctx.cwd, "AGENTS.md"));
  if (content === undefined) {
    return [
      {
        problem:
          "AGENTS.md is missing, so agents here get none of temple-bar's rules",
        fix: `run ${RERUN_INIT} to write it`,
      },
    ];
  }
  const location = locateTempleBarBlock(content);
  if (location.kind === "absent") {
    return [
      {
        problem:
          "AGENTS.md has no temple-bar block, so agents here get none of temple-bar's rules",
        fix: `run ${RERUN_INIT} to add the block at the end of the file`,
      },
    ];
  }
  if (location.kind === "malformed") {
    return [{ problem: location.detail, fix: RESTORE_BLOCK }];
  }
  if (isCurrentBlock(location.block)) {
    return [];
  }
  return [
    {
      problem:
        "AGENTS.md's temple-bar block differs from the one this temple-bar version writes",
      fix:
        `if temple-bar was upgraded, run ${RERUN_INIT}; ` +
        `if the block was edited, ${RESTORE_BLOCK}`,
    },
  ];
}

async function checkScripts(ctx: Context): Promise<CoreProblem[]> {
  const raw = await ctx.fs.readText(path.join(ctx.cwd, "package.json"));
  let scripts: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw === undefined ? undefined : JSON.parse(raw);
    if (typeof parsed === "object" && parsed !== null && "scripts" in parsed) {
      const value: unknown = parsed.scripts;
      if (typeof value === "object" && value !== null) {
        scripts = { ...value };
      }
    }
  } catch {
    // Unparseable package.json: every script below is reported missing,
    // which says what must be there once it is fixed.
  }

  const problems: CoreProblem[] = [];
  for (const [name, command] of Object.entries(INSTALLED_SCRIPTS)) {
    const current = scripts[name];
    const right =
      name === "prepare" ? isTempleBarPrepare(current) : current === command;
    if (!right) {
      problems.push({
        problem:
          current === undefined
            ? `package.json has no "${name}" script`
            : `package.json's "${name}" script is ${JSON.stringify(current)}`,
        fix:
          name === "prepare"
            ? `set "prepare" in package.json's "scripts" to "${command}", ` +
              `or end the existing command with " && ${command}"`
            : `set "${name}" in package.json's "scripts" to "${command}"`,
      });
    }
  }
  return problems;
}

/** Every way the installed core differs from what setup installs. The
 * platform is a parameter so tests can check each system's rules anywhere. */
export async function findCoreProblems(
  ctx: Context,
  platform: NodeJS.Platform = process.platform,
): Promise<CoreProblem[]> {
  return [
    ...(await checkHooks(ctx, platform)),
    ...(await checkGitConfig(ctx)),
    ...(await checkGitignore(ctx)),
    ...(await checkScripts(ctx)),
    ...(await checkAgentsBlock(ctx)),
  ];
}

function formatCoreFailure(problems: readonly CoreProblem[]): string {
  const lines = [
    `gate: ${String(problems.length)} part(s) of temple-bar's setup are missing or changed:`,
  ];
  for (const { problem, fix } of problems) {
    lines.push(`  ${problem}`, `    fix: ${fix}`);
  }
  return `${lines.join("\n")}\n`;
}

export async function runCoreCheck(ctx: Context): Promise<CheckOutcome> {
  const problems = await findCoreProblems(ctx);
  if (problems.length > 0) {
    ctx.stderr.write(formatCoreFailure(problems));
    return {
      name: CORE_CHECK,
      status: "failed",
      detail: `${String(problems.length)} problem(s)`,
    };
  }
  return {
    name: CORE_CHECK,
    status: "passed",
    detail: `${String(Object.keys(INSTALLED_SHIMS).length)} hooks unchanged, git config, .gitignore, package.json scripts, AGENTS.md block`,
  };
}
