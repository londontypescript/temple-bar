// Shared fixture for the `init` command tests (command.test.ts and
// command-stops.test.ts): fake git and gh scripts for a normal repo, hook
// install reports, and a context builder. Excluded from the build
// (tsconfig.build.json excludes src/**/testing/**).

import { freshAgentsMd } from "../agents-template.ts";
import { createInitCommand } from "../command.ts";
import { COMPANION_FILES } from "../companion-docs.ts";
import { GITIGNORE_LINES } from "../files.ts";
import { LF_LINE, PROBE_PATHS } from "../gitattributes.ts";
import {
  GATE_SCRIPT,
  MERGE_SCRIPT,
  PREPARE_SCRIPT,
  READY_SCRIPT,
} from "../package-json.ts";
import { CHECKED_WORKFLOWS } from "../workflows.ts";
import { JUDGE_WORKFLOW_PATH, judgeWorkflow } from "../../judge/workflow.ts";
import { worldSeams, type World } from "./creation-world.ts";
import { finishedWorld } from "./github-world-presets.ts";
import { worldAnswer, worldGh, type GithubWorld } from "./github-world.ts";
import type { InstallReport } from "../../hooks/install.ts";
import {
  createFakeContext,
  createFakeFs,
  createFakeGh,
  createFakeGit,
  createFakePrompt,
  createFakeWriter,
  type FakeGh,
  type FakeWriter,
} from "../../testing/fakes.ts";
import type { Context } from "../../context.ts";
import type { GhResult } from "../../seams/gh.ts";
import type { GitResult } from "../../seams/git.ts";
import type { ConfirmResult } from "../../seams/prompt.ts";

/** git's `check-attr -z text eol` answer for attributes giving every
 * probed path `text`'s and `eol`'s given values. */
export function checkAttrAnswer(text: string, eol: string): GitResult {
  return {
    code: 0,
    stdout: PROBE_PATHS.map(
      (probe) => `${probe}\0text\0${text}\0${probe}\0eol\0${eol}\0`,
    ).join(""),
    stderr: "",
  };
}

export function defaultGitScript(args: readonly string[]): GitResult {
  if (args.includes("check-attr")) {
    return checkAttrAnswer("auto", "lf");
  }
  if (args[0] === "rev-parse" && args[1] === "--git-path") {
    return { code: 0, stdout: ".git/info/attributes\n", stderr: "" };
  }
  if (args[0] === "rev-parse" && args[1] === "--show-toplevel") {
    return { code: 0, stdout: "/repo\n", stderr: "" };
  }
  if (args[0] === "rev-parse" && args[1] === "HEAD") {
    return { code: 0, stdout: "abc123\n", stderr: "" };
  }
  if (args[0] === "remote") {
    return { code: 0, stdout: "git@github.com:acme/widgets.git\n", stderr: "" };
  }
  // A clone of it: origin/HEAD names main, and no branch's own ref is
  // symbolic.
  if (args[0] === "symbolic-ref" && args[1] === "--quiet") {
    if (args[2] === "refs/remotes/origin/HEAD") {
      return { code: 0, stdout: "refs/remotes/origin/main\n", stderr: "" };
    }
    if (args[2]?.startsWith("refs/remotes/") === true) {
      return { code: 1, stdout: "", stderr: "" };
    }
  }
  return { code: 0, stdout: "", stderr: "" };
}

/** GitHub's answer for an organisation's public repository whose default
 * branch is the one given. */
export function acmeWidgets(defaultBranch: string): string {
  return JSON.stringify({
    owner: { login: "acme", type: "Organization" },
    visibility: "public",
    private: false,
    default_branch: defaultBranch,
  });
}

export const ACME_WIDGETS = acmeWidgets("main");

/** Setup's reads of who owns a repository or account name the host
 * github.com, which its reads of GitHub's protection don't. */
export function isOwnerCheck(args: readonly string[], path: string): boolean {
  return args[0] === "api" && args[1] === path && args[2] === "--hostname";
}

export function defaultGhScript(args: readonly string[]): GhResult {
  if (args[0] === "--version") {
    return { code: 0, stdout: "gh 2.0.0", stderr: "", notFound: false };
  }
  if (args[0] === "auth") {
    return { code: 0, stdout: "", stderr: "", notFound: false };
  }
  if (args.includes("POST")) {
    return { code: 0, stdout: "", stderr: "", notFound: false };
  }
  // origin is an organisation's public repository, the only kind setup
  // works on.
  if (isOwnerCheck(args, "repos/acme/widgets")) {
    return { code: 0, stdout: ACME_WIDGETS, stderr: "", notFound: false };
  }
  // The usual state: GitHub protection is finished (a real second run), so
  // most tests aren't about GitHub at all. A fresh world each call: nothing
  // here is written.
  return (
    worldAnswer(finishedWorld(), args) ?? {
      code: 0,
      stdout: "",
      stderr: "",
      notFound: false,
    }
  );
}

/** A gh seam over a world that keeps what setup writes, answering
 * everything else as defaultGhScript does. */
export function worldGhFor(world: GithubWorld): FakeGh {
  return worldGh(world, {}, defaultGhScript);
}

/** Finished, except that GitHub has no ruleset yet. */
export function noRulesetWorld(): GithubWorld {
  return { ...finishedWorld(), rulesets: [] };
}

/** Like defaultGhScript, but GitHub has no ruleset yet. Stateless, for a
 * test that writes nothing to GitHub; worldGhFor keeps what is written. */
export function noRulesetGhScript(args: readonly string[]): GhResult {
  return worldAnswer(noRulesetWorld(), args) ?? defaultGhScript(args);
}

const installedReport: InstallReport = {
  items: [{ item: ".git/hooks/pre-commit", status: "written" }],
  hasConflicts: false,
};

export const unchangedReport: InstallReport = {
  items: [{ item: ".git/hooks/pre-commit", status: "unchanged" }],
  hasConflicts: false,
};

export const fakeInstallHooks =
  (installed: { calls: number }) => (): Promise<InstallReport> => {
    installed.calls += 1;
    return Promise.resolve(installedReport);
  };

/** What pnpm sets npm_config_user_agent to for `pnpm exec`, which is how
 * setup runs. */
export const PNPM_USER_AGENT = "pnpm/10.34.5 npm/? node/v24.0.0 darwin arm64";

/** Everything a finished setup leaves, so a run over it has nothing to do
 * and only what a test overrides is new. */
export function setUpFiles(overrides: Record<string, string> = {}) {
  return createFakeFs({
    "/repo/AGENTS.md": freshAgentsMd(),
    ...Object.fromEntries(
      COMPANION_FILES.map((file) => [`/repo/${file.path}`, file.content]),
    ),
    "/repo/.gitignore": `${GITIGNORE_LINES.join("\n")}\n`,
    "/repo/.prettierignore": "pnpm-lock.yaml\n",
    "/repo/.gitattributes": `${LF_LINE}\n`,
    [`/repo/${JUDGE_WORKFLOW_PATH}`]: judgeWorkflow(),
    ...Object.fromEntries(
      CHECKED_WORKFLOWS.map((file) => [`/repo/${file.path}`, file.content]),
    ),
    "/repo/package.json": JSON.stringify({
      name: "widgets",
      packageManager: "pnpm@10.34.5",
      scripts: {
        prepare: PREPARE_SCRIPT,
        gate: GATE_SCRIPT,
        ready: READY_SCRIPT,
        merge: MERGE_SCRIPT,
      },
      engines: { node: ">=26" },
    }),
    ...overrides,
  });
}

export interface Fixture {
  readonly ctx: Context;
  readonly hookCalls: { calls: number };
  readonly stdout: FakeWriter;
  readonly stderr: FakeWriter;
}

export function makeFixture(
  overrides: Partial<Context> = {},
  promptAnswer: ConfirmResult = "no-terminal",
): Fixture {
  const hookCalls = { calls: 0 };
  const stdout = createFakeWriter();
  const stderr = createFakeWriter();
  const ctx = createFakeContext({
    git: createFakeGit(defaultGitScript),
    gh: createFakeGh(defaultGhScript),
    prompt: createFakePrompt({
      interactive: promptAnswer !== "no-terminal",
      answer: promptAnswer,
    }),
    fs: createFakeFs(),
    env: { npm_config_user_agent: PNPM_USER_AGENT },
    stdout,
    stderr,
    ...overrides,
  });
  return { ctx, hookCalls, stdout, stderr };
}

/** A fixture whose git and gh act on a creation world (see
 * creation-world.ts); anything the world doesn't model answers as
 * defaultGitScript and `gh` do. */
export function worldFixture(
  world: World,
  promptAnswer: ConfirmResult = "no-terminal",
  overrides: Partial<Context> = {},
  gh: (args: readonly string[]) => GhResult = defaultGhScript,
): Fixture {
  return makeFixture(
    { ...worldSeams(world, { git: defaultGitScript, gh }), ...overrides },
    promptAnswer,
  );
}

export async function runInitFor(
  fixture: Fixture,
  args: readonly string[] = [],
): Promise<number> {
  const command = createInitCommand({
    installHooks: fakeInstallHooks(fixture.hookCalls),
  });
  return command.run(args, fixture.ctx);
}
