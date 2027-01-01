// The one question setup asks before changing GitHub's protection of
// `main`. It names everything the yes covers; the --create-ruleset flag an
// agent passes after the user said yes in chat answers it, and only it.

import type { CodeQlChange } from "./code-scanning.ts";
import { ALERTS_SUMMARY } from "./dependabot-alerts.ts";
import { listed } from "./protection-items.ts";
import { SQUASH_DEFAULTS_SUMMARY } from "./repo-settings.ts";
import { checksSummary, type RequiredCheck } from "./required-checks.ts";

const MAIN_SUMMARY =
  "pull request required, squash merges only, linear history, signed " +
  "commits, no force-push, no deletion, no bypass";

const JUDGE_SUMMARY =
  "the judge's check required, and branches up to date with `main`";

const CODEQL_RESULTS =
  "CodeQL's results required, blocking a merge on errors and on security " +
  "alerts rated high or critical";

/** What one yes would do on GitHub. */
export interface ProtectionWork {
  readonly main: boolean;
  readonly judge: boolean;
  /** Turn on CodeQL's default setup, or add languages to it. */
  readonly codeQl?: CodeQlChange | undefined;
  /** Require CodeQL's results: inside a `main` ruleset created now, or
   * added to the existing one. */
  readonly requireCodeQl: boolean;
  readonly checks?: readonly RequiredCheck[];
  /** Set the squash merge defaults (repo-settings.ts). */
  readonly squashDefaults?: boolean;
  /** Turn on Dependabot alerts (dependabot-alerts.ts). Never a step of the
   * protection the verdict judges. */
  readonly dependabotAlerts?: boolean;
}

function codeQlPart(change: CodeQlChange): string {
  return change.kind === "turn-on"
    ? `turn on CodeQL code scanning for ${listed(change.languages)} ` +
        "(GitHub's default setup; its results are required on a later run, " +
        "once it has analysed the default branch)"
    : `have CodeQL also scan ${listed(change.languages)}`;
}

/** The one question, naming everything the yes covers. */
export function protectionQuestion(work: ProtectionWork): string {
  const parts: string[] = [];
  const checks = work.checks ?? [];
  const additions = [
    ...(work.requireCodeQl ? [CODEQL_RESULTS] : []),
    ...(checks.length > 0 ? [checksSummary(checks)] : []),
  ].join(", and ");
  if (work.main) {
    parts.push(
      `create the \`main\` ruleset (${MAIN_SUMMARY}${additions === "" ? "" : `, ${additions}`})`,
    );
  } else if (additions !== "") {
    parts.push(`add to the \`main\` ruleset: ${additions}`);
  }
  if (work.judge) {
    parts.push(`create the judge's ruleset (${JUDGE_SUMMARY})`);
  }
  if (work.codeQl !== undefined) {
    parts.push(codeQlPart(work.codeQl));
  }
  if (work.squashDefaults === true) {
    parts.push(SQUASH_DEFAULTS_SUMMARY);
  }
  if (work.dependabotAlerts === true) {
    parts.push(ALERTS_SUMMARY);
  }
  const last = parts.pop() ?? "";
  const list = parts.length === 0 ? last : `${parts.join(", ")}, and ${last}`;
  return `On GitHub now, ${list}?`;
}
