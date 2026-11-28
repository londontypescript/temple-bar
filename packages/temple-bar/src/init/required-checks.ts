// Setup requires each fixed workflow's check only once that workflow is on
// the default branch. Requiring it earlier would block the pull request
// that adds it. The checks go in setup's `main` ruleset, with no bypass.

import type { Context } from "../context.ts";
import { GITHUB_ACTIONS_APP_ID } from "../judge/workflow.ts";
import { withCodeQl } from "./code-scanning.ts";
import type { RulesetRule } from "./github-ruleset.ts";
import { ghError, repoPath } from "./protection-items.ts";
import { RERUN_INIT, type GithubOrigin } from "./requirements.ts";
import { field, updateRuleset } from "./ruleset-update.ts";
import {
  GATE_CHECK,
  GATE_WORKFLOW_PATH,
  PR_TITLE_CHECK,
  PR_TITLE_WORKFLOW_PATH,
} from "./workflows.ts";

/** Each check, the workflow whose job reports it, and what a message calls
 * it. */
export const REQUIRED_CHECKS = [
  { context: GATE_CHECK, path: GATE_WORKFLOW_PATH, label: "gate" },
  {
    context: PR_TITLE_CHECK,
    path: PR_TITLE_WORKFLOW_PATH,
    label: "title check",
  },
] as const;

export type RequiredCheck = (typeof REQUIRED_CHECKS)[number];

/** The checks by name: `the "temple-bar gate" check`, or both. */
function named(checks: readonly RequiredCheck[]): string {
  const names = checks.map((check) => `"${check.context}"`).join(" and ");
  return `the ${names} ${checks.length === 1 ? "check" : "checks"}`;
}

export function checksSummary(checks: readonly RequiredCheck[]): string {
  return `${named(checks)} required from GitHub Actions, on branches up to date with \`main\``;
}

export function manualChecksSteps(checks: readonly RequiredCheck[]): string {
  return (
    "On GitHub, under Settings > Rules > Rulesets, edit the `main` ruleset so that it:\n" +
    `  - requires the status ${checks.length === 1 ? "check" : "checks"} ${checks.map((check) => `"${check.context}"`).join(" and ")} from GitHub Actions\n` +
    "  - requires branches to be up to date before merging"
  );
}

/** When the default branch's ruleset isn't one setup created: setup leaves
 * it alone, so it says what to add by hand. */
export function notSetupsRuleset(checks: readonly RequiredCheck[]): string {
  return (
    `${checks.map((check) => check.path).join(" and ")} ${checks.length === 1 ? "is" : "are"} on the default branch, ` +
    "but its ruleset isn't one setup created, so setup leaves it alone. " +
    `To require ${named(checks)}:\n${manualChecksSteps(checks)}`
  );
}

export function requiredChecksRule(
  checks: readonly RequiredCheck[],
): RulesetRule {
  return {
    type: "required_status_checks",
    parameters: {
      strict_required_status_checks_policy: true,
      do_not_enforce_on_create: false,
      required_status_checks: checks.map((check) => ({
        context: check.context,
        integration_id: GITHUB_ACTIONS_APP_ID,
      })),
    },
  };
}

function entries(rule: RulesetRule): unknown[] {
  const listed: unknown =
    rule.type === "required_status_checks"
      ? rule.parameters?.required_status_checks
      : undefined;
  return Array.isArray(listed) ? listed : [];
}

/** Shared with the gate: one qualifying active rule is enough per context;
 * effective rules already exclude disabled and evaluate-only rulesets. */
export function contextIsRequired(
  rules: readonly RulesetRule[],
  context: string,
): boolean {
  return rules.some(
    (rule) =>
      rule.parameters?.strict_required_status_checks_policy === true &&
      entries(rule).some(
        (entry) =>
          field(entry, "context") === context &&
          field(entry, "integration_id") === GITHUB_ACTIONS_APP_ID,
      ),
  );
}

export function contextIsListed(
  rules: readonly RulesetRule[],
  context: string,
): boolean {
  return rules.some((rule) =>
    entries(rule).some((entry) => field(entry, "context") === context),
  );
}

/** One rule per type: replace stale entries for our contexts, retaining
 * the project's checks and every other rule. */
export function withRequiredChecks(
  rules: readonly RulesetRule[],
  checks: readonly RequiredCheck[],
): RulesetRule[] {
  if (checks.length === 0) {
    return [...rules];
  }
  const wanted = requiredChecksRule(checks);
  const existing = rules.find((rule) => rule.type === wanted.type);
  if (existing === undefined) {
    return [...rules, wanted];
  }
  const merged: RulesetRule = {
    type: wanted.type,
    parameters: {
      ...existing.parameters,
      ...wanted.parameters,
      required_status_checks: [
        ...entries(existing).filter(
          (entry) =>
            !checks.some((check) => field(entry, "context") === check.context),
        ),
        ...entries(wanted),
      ],
    },
  };
  return rules.map((rule) => (rule === existing ? merged : rule));
}

export type WorkflowRead =
  | { readonly kind: "present" | "missing" }
  | { readonly kind: "unreadable"; readonly reason: string };

/** Whether a workflow file is on the default branch at commit `ref`, so
 * every file setup reads describes one commit. Only GitHub's "not found"
 * means it hasn't arrived yet; any other failure (a server error, a
 * refusal, no answer) leaves it unknown, and callers fail on that. */
export async function workflowOnDefaultBranch(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  path: string,
  ref: string,
): Promise<WorkflowRead> {
  const result = await ctx.gh.run(
    [
      "api",
      `${repoPath(origin)}/contents/${path}?ref=${encodeURIComponent(ref)}`,
      "--jq",
      'if type == "array" then "dir" else (.type // "") end',
    ],
    repoRoot,
  );
  if (result.code === 0) {
    // GitHub answers 200 for a folder at the path too, and no workflow runs
    // from a folder: only a file is the workflow.
    const type = result.stdout.trim();
    return type === "file"
      ? { kind: "present" }
      : type === "dir"
        ? { kind: "missing" }
        : {
            kind: "unreadable",
            reason: `unexpected entry type ${JSON.stringify(type)}`,
          };
  }
  // gh reports the HTTP status on stderr.
  return /\bHTTP 404\b/.test(result.stderr)
    ? { kind: "missing" }
    : { kind: "unreadable", reason: ghError(result) };
}

export function unreadableChecks(reasons: readonly string[]): string {
  return (
    "Couldn't read GitHub, so setup didn't require any check that depends " +
    `on this:\n${reasons.join("\n")}\nRun ${RERUN_INIT} again once GitHub answers.`
  );
}

/** Setup's own `main` ruleset, switched off or only evaluating: it enforces
 * nothing, so checks listed in it don't count, and adding them wouldn't
 * either. The gate's branch ruleset check fails on this too. */
export function notActive(enforcement: unknown): string {
  return (
    `The \`main\` ruleset's enforcement is ${JSON.stringify(enforcement)}, so it ` +
    "enforces nothing and setup didn't require the gate and title checks in " +
    "it. Set it to active under Settings > Rules > Rulesets, then run " +
    `${RERUN_INIT} again.`
  );
}

/** Pure: the checks whose workflows are on the default branch and which
 * `current` doesn't require yet. `current` is setup's own ruleset's rules
 * when it exists, else the effective rules: a bypassable rule in another
 * ruleset doesn't replace requiring the check in setup's. A workflow whose
 * read failed is left out; its read's own message says why. */
export function readyChecks(
  current: readonly RulesetRule[],
  workflows: (path: string) => WorkflowRead | undefined,
): RequiredCheck[] {
  return REQUIRED_CHECKS.filter(
    (check) =>
      !contextIsRequired(current, check.context) &&
      workflows(check.path)?.kind === "present",
  );
}

/** The two offers share one write when CodeQL is also being required. */
export async function addRequiredChecks(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  mainId: number,
  checks: readonly RequiredCheck[],
  codeQl: boolean,
): Promise<{ ok: boolean; message: string }> {
  const result = await updateRuleset(ctx, repoRoot, origin, mainId, (rules) =>
    withRequiredChecks(codeQl ? withCodeQl(rules) : rules, checks),
  );
  const names = `${codeQl ? "CodeQL's results and " : ""}${named(checks)}`;
  return result.ok
    ? { ok: true, message: `Required ${names} in the \`main\` ruleset.` }
    : {
        ok: false,
        message: `requiring ${names} in the \`main\` ruleset failed:\n${result.error}`,
      };
}
