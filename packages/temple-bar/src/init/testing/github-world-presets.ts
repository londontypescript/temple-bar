// Worlds for github-world.ts, from what phase P recorded on real GitHub: a
// new organisation repository starts with default setup configured and no
// languages, and after TypeScript merged GitHub set `javascript`,
// `javascript-typescript` and `typescript` itself. Plus a runner for
// offerProtection over a world. Excluded from the build.

import { JUDGE_WORKFLOW_PATH } from "../../judge/workflow.ts";
import type { ConfirmResult } from "../../seams/prompt.ts";
import { createFakeContext } from "../../testing/fakes.ts";
import { codeScanningRule } from "../code-scanning.ts";
import { offerProtection } from "../github-protection.ts";
import { rulesetBody } from "../github-ruleset.ts";
import { judgeRulesetBody } from "../judge-ruleset.ts";
import { REQUIRED_CHECKS, withRequiredChecks } from "../required-checks.ts";
import {
  worldGh,
  type GithubWorld,
  type WorldAnalysis,
  type WorldHooks,
  type WorldRuleset,
  type WorldRun,
} from "./github-world.ts";

export const MAIN_ID = 42;
export const JUDGE_ID = 7;
export const WORKFLOWS = [
  JUDGE_WORKFLOW_PATH,
  ...REQUIRED_CHECKS.map((check) => check.path),
];
export const TS_ALIASES = ["javascript", "javascript-typescript", "typescript"];
export const RUN_URL = "https://github.com/acme/widgets/actions/runs/";

export function analysis(
  language: string,
  created_at = "2026-11-20T10:00:00Z",
  error = "",
): WorldAnalysis {
  return { category: `/language:${language}`, error, created_at };
}

export function run(
  id: number,
  status = "completed",
  conclusion: string | null = "success",
  started = "2026-11-20T09:55:00Z",
  fullName = "acme/widgets",
): WorldRun {
  return {
    status,
    conclusion: status === "completed" ? conclusion : null,
    created_at: started,
    run_started_at: started,
    html_url: `${RUN_URL}${String(id)}`,
    head_repository: { full_name: fullName },
  };
}

/** Setup's `main` ruleset as GitHub holds it, with `extra` rules. */
export function mainRuleset(
  extra: "none" | "checks" | "all" = "all",
): WorldRuleset {
  const body = rulesetBody();
  const rules =
    extra === "none"
      ? body.rules
      : withRequiredChecks(
          extra === "all" ? [...body.rules, codeScanningRule()] : body.rules,
          REQUIRED_CHECKS,
        );
  return { ...body, id: MAIN_ID, rules };
}

export function judgeRuleset(): WorldRuleset {
  return { ...judgeRulesetBody(), id: JUDGE_ID };
}

/** A new organisation repository: README only, no rulesets, GitHub's own
 * squash defaults, default setup configured with no languages. */
export function newOrgRepoWorld(): GithubWorld {
  return {
    private: false,
    defaultBranch: "main",
    admin: true,
    squash: { title: "COMMIT_OR_PR_TITLE", message: "COMMIT_MESSAGES" },
    sha: "c0ffee1",
    files: ["README.md"],
    truncated: false,
    languages: {},
    defaultSetup: { state: "configured", languages: [] },
    analyses: [],
    otherWorkflows: 0,
    runs: [],
    rulesets: [],
    orgRules: [],
    nextRulesetId: 100,
    patchRunId: 0,
  };
}

/** After setup's first run (the `main` ruleset, squash defaults), and a
 * pull request adding TypeScript, which GitHub's own CodeQL setup run then
 * analysed. */
export function afterTsMergeWorld(): GithubWorld {
  return {
    ...newOrgRepoWorld(),
    squash: { title: "PR_TITLE", message: "PR_BODY" },
    sha: "7ea5e2b",
    files: ["README.md", "src/index.ts"],
    languages: { TypeScript: 120 },
    defaultSetup: { state: "configured", languages: [...TS_ALIASES] },
    analyses: [analysis("javascript-typescript")],
    codeQlWorkflowId: 555,
    runs: [run(1)],
    rulesets: [mainRuleset("none")],
  };
}

/** setup's pull request has merged too: its workflows are on the branch,
 * and nothing has required their checks or added `actions` yet. */
export function afterSetupMergeWorld(): GithubWorld {
  return {
    ...afterTsMergeWorld(),
    sha: "5e7a9d0",
    files: ["README.md", "src/index.ts", ...WORKFLOWS, "package.json"],
  };
}

/** Everything setup does, in place: both rulesets with every rule, CodeQL
 * scanning and having analysed both languages, squash defaults set. */
export function finishedWorld(): GithubWorld {
  return {
    ...afterSetupMergeWorld(),
    defaultSetup: {
      state: "configured",
      languages: ["actions", ...TS_ALIASES],
    },
    analyses: [analysis("actions"), analysis("javascript-typescript")],
    rulesets: [mainRuleset("all"), judgeRuleset()],
  };
}

export interface RunOptions extends WorldHooks {
  readonly answer?: ConfirmResult;
  /** The answer to the bypass list question, when it differs. */
  readonly putBack?: ConfirmResult;
  readonly approved?: boolean;
  readonly interactive?: boolean;
  /** Changes the world while a question is open. */
  readonly onQuestion?: (world: GithubWorld, question: string) => void;
}

/** Runs offerProtection over `world`, recording every question. */
export async function protect(world: GithubWorld, options: RunOptions = {}) {
  const questions: string[] = [];
  const gh = worldGh(world, options);
  const answer = options.answer ?? "yes";
  const ctx = createFakeContext({
    gh,
    prompt: {
      isInteractive: () => options.interactive ?? answer !== "no-terminal",
      confirm: (question) => {
        questions.push(question);
        options.onQuestion?.(world, question);
        return Promise.resolve(
          question.startsWith("The judge's ruleset on")
            ? (options.putBack ?? "no")
            : answer,
        );
      },
    },
  });
  const outcome = await offerProtection(
    ctx,
    "/repo",
    { owner: "acme", repo: "widgets" },
    options.approved ?? false,
  );
  const writes = gh.calls.filter((call) => call.args.includes("--method"));
  return { outcome, questions, gh, writes, world };
}

/** The writes a run made, as "METHOD path". */
export function writeTargets(result: Awaited<ReturnType<typeof protect>>) {
  return result.writes.map(
    (call) => `${String(call.args[2])} ${String(call.args[3])}`,
  );
}

/** The one item of a verdict whose text starts with `start`. */
export function itemStarting(
  result: Awaited<ReturnType<typeof protect>>,
  start: string,
): string | undefined {
  const verdict = result.outcome.verdict;
  return verdict.kind === "finished"
    ? undefined
    : verdict.items.find((item) => item.startsWith(start));
}
