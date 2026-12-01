// CodeQL code scanning: setup sets the languages GitHub's default setup
// scans from what is on the default branch (codeql-languages.ts), then
// requires CodeQL's results through a `code_scanning` rule in the `main`
// ruleset.
//
// The two happen on different runs. A ruleset that requires CodeQL's results
// before CodeQL has analysed the default branch blocks every pull request,
// the setup pull request included, so the rule is added only once an
// analysis exists there. Setup never waits for that analysis: it says what
// is pending and a later run finishes (protection-verdict.ts). It never
// removes a language, and never changes an existing CodeQL entry in a
// ruleset.
//
// Everything here reads and writes GitHub through the `gh` seam, with the
// user's own `gh` sign-in, which can read code scanning. CI's token can't,
// which is why the gate never asks these questions.

import type { Context } from "../context.ts";
import {
  isCovered,
  readCodeQlRuns,
  type CodeQlRuns,
} from "./codeql-analyses.ts";
import { canonicalLanguages } from "./codeql-languages.ts";
import type { RulesetRule } from "./github-ruleset.ts";
import {
  failedRead,
  ghError,
  listed,
  lowerFirst,
  repoPath,
  unexpectedReply,
  unreadableMessage,
  type Read,
} from "./protection-items.ts";
import type { GithubOrigin } from "./requirements.ts";
import { field, readJson, updateRuleset } from "./ruleset-update.ts";

/** The rule setup adds: CodeQL's results required, and a merge blocked by
 * any error-level alert or any security alert rated high or critical. These
 * match temple-bar's own `main` ruleset. */
export function codeScanningRule(): RulesetRule {
  return {
    type: "code_scanning",
    parameters: {
      code_scanning_tools: [
        {
          tool: "CodeQL",
          alerts_threshold: "errors",
          security_alerts_threshold: "high_or_higher",
        },
      ],
    },
  };
}

export function manualCodeQlSteps(languages: readonly string[]): string {
  return (
    "On GitHub, under Settings > Advanced Security, set up CodeQL analysis " +
    `with the "Default" setup, scanning ${listed(languages)}.`
  );
}

export const MANUAL_CODE_SCANNING_RULE_STEPS =
  "On GitHub, under Settings > Rules > Rulesets, edit the `main` ruleset " +
  "so that it:\n" +
  "  - requires code scanning results from CodeQL, blocking a merge on\n" +
  '    alerts at "Errors" and security alerts at "High or higher"';

/** Whether any rule requires CodeQL's results. How strictly is the gate's
 * question (findCodeScanningProblem); this only decides whether to offer
 * the rule. */
export function requiresCodeQl(rules: readonly RulesetRule[]): boolean {
  return rules.some((rule) =>
    toolsIn(rule).some((tool) => field(tool, "tool") === "CodeQL"),
  );
}

export interface DefaultSetup {
  readonly state: "configured" | "not-configured";
  readonly languages: readonly string[];
}

/** Default setup's state and languages. Any other shape is a failure,
 * never taken to mean "off" or "no languages". */
export async function readDefaultSetup(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  message: (reason: string) => string = unreadableMessage,
): Promise<Read<DefaultSetup>> {
  const path = `${repoPath(origin)}/code-scanning/default-setup`;
  const read = await readJson(ctx, repoRoot, path);
  if (!read.ok) {
    return failedRead("N1", message(read.error));
  }
  const state = field(read.value, "state");
  const languages = field(read.value, "languages");
  return (state === "configured" || state === "not-configured") &&
    Array.isArray(languages) &&
    languages.every((name) => typeof name === "string")
    ? { ok: true, value: { state, languages } }
    : failedRead("N2", message(unexpectedReply(path)));
}

/** What setup offers for default setup: turning it on, or adding the
 * languages the default branch has that it doesn't scan. */
export interface CodeQlChange {
  readonly kind: "turn-on" | "add";
  readonly languages: readonly string[];
  /** Every language CodeQL should scan afterwards, for the manual step. */
  readonly scan: readonly string[];
}

/** Pure. Nothing while a CodeQL run is under way: GitHub answers a change
 * made during its own setup run with 409, and that run may be setting the
 * languages itself. Nothing when the branch has no language yet. */
export function planCodeQl(
  main: readonly string[],
  setup: DefaultSetup,
  runs: CodeQlRuns,
): CodeQlChange | undefined {
  if (main.length === 0 || runs.underWay !== undefined) {
    return undefined;
  }
  if (setup.state === "not-configured") {
    return { kind: "turn-on", languages: main, scan: main };
  }
  const missing = main.filter((name) => !isCovered(setup.languages, name));
  return missing.length === 0
    ? undefined
    : {
        kind: "add",
        languages: missing,
        scan: canonicalLanguages([...setup.languages, ...missing]),
      };
}

/** What the CodeQL step came to. */
export type CodeQlStep =
  /** Nothing sent: a run started, or GitHub added the languages itself,
   * while the question was open. */
  | { readonly kind: "skipped" }
  | {
      readonly kind: "accepted";
      readonly message: string;
      /** Turned on, or added to a configured setup. */
      readonly turnedOn: boolean;
      readonly added: readonly string[];
      /** The run GitHub's reply named; 0 when it named none. */
      readonly runId: number;
    }
  | { readonly kind: "failed"; readonly message: string };

function runIdOf(stdout: string): number {
  try {
    const id = field(JSON.parse(stdout) as unknown, "run_id");
    return typeof id === "number" ? id : 0;
  } catch {
    return 0;
  }
}

/** Reads default setup and CodeQL's runs again just before writing: the
 * user may take minutes to answer. Adding a language sends GitHub's own
 * list as just read, in order, each language once under its standard name,
 * plus the missing names, so no language GitHub lists stops being scanned;
 * turning CodeQL on sends only the languages the yes named. */
export async function changeCodeQl(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  target: {
    readonly branch: string;
    /** The repository's own name, as GitHub gives it now. */
    readonly fullName: string;
    readonly main: readonly string[];
    /** What the user said yes to. */
    readonly planned: CodeQlChange["kind"];
  },
): Promise<CodeQlStep> {
  const repo = repoPath(origin);
  const { main } = target;
  const runs = await readCodeQlRuns(
    ctx,
    repoRoot,
    origin,
    target.branch,
    target.fullName,
  );
  if (!runs.ok) {
    return { kind: "failed", message: lowerFirst(runs.item.text) };
  }
  // Read last, just before the write, so a language GitHub has just added
  // is in the list sent back.
  const setup = await readDefaultSetup(
    ctx,
    repoRoot,
    origin,
    (reason) =>
      `reading CodeQL's setup again before changing it failed:\n${reason}`,
  );
  if (!setup.ok) {
    return { kind: "failed", message: lowerFirst(setup.item.text) };
  }
  const turnedOn = setup.value.state === "not-configured";
  const missing = main.filter(
    (lang) => !isCovered(setup.value.languages, lang),
  );
  // A yes to adding a language is no yes to turning CodeQL back on after
  // someone turned it off while the question was open.
  if (
    runs.value.underWay !== undefined ||
    (turnedOn && target.planned === "add") ||
    (!turnedOn && missing.length === 0)
  ) {
    return { kind: "skipped" };
  }
  const added = turnedOn ? main : missing;
  const result = await ctx.gh.run(
    [
      "api",
      "--method",
      "PATCH",
      `${repo}/code-scanning/default-setup`,
      "--input",
      "-",
    ],
    repoRoot,
    JSON.stringify({
      state: "configured",
      // Turning CodeQL on scans exactly what the yes named; whatever an
      // off default setup still lists was never part of that question.
      // Adding sends GitHub's list as read, each language under the one
      // name the PATCH accepts: GitHub's own read can list a language's
      // alternative names (`javascript` and `typescript` beside
      // `javascript-typescript`), and refuses them back with a 422
      // ("`javascript` is not a possible value"). Each is the same
      // extractor as its standard name, so every language read is still
      // scanned.
      languages: turnedOn
        ? main
        : canonicalLanguages([...setup.value.languages, ...missing]),
    }),
  );
  if (result.code !== 0) {
    return {
      kind: "failed",
      message: `GitHub refused to ${turnedOn ? `turn on CodeQL for ${listed(added)}` : `add ${listed(added)} to the languages CodeQL scans`}:\n${ghError(result)}`,
    };
  }
  return {
    kind: "accepted",
    message: turnedOn
      ? `Turned on CodeQL code scanning for ${listed(added)}.`
      : `Added ${listed(added)} to the languages CodeQL scans.`,
    turnedOn,
    added,
    runId: runIdOf(result.stdout),
  };
}

function toolsIn(rule: RulesetRule): unknown[] {
  const listedTools: unknown =
    rule.type === "code_scanning"
      ? rule.parameters?.code_scanning_tools
      : undefined;
  return Array.isArray(listedTools) ? listedTools : [];
}

/** The rules with CodeQL required. A ruleset holds one rule of each type,
 * so a code scanning rule already there for another tool gains CodeQL
 * beside that tool rather than a second rule.
 *
 * A CodeQL entry already there is left exactly as it is. Someone may have
 * set it, perhaps more strictly than setup would, between setup reading the
 * rules and the user saying yes; replacing it with setup's thresholds could
 * weaken a control the user chose. */
export function withCodeQl(rules: readonly RulesetRule[]): RulesetRule[] {
  const wanted = codeScanningRule();
  const existing = rules.find((rule) => rule.type === wanted.type);
  if (existing === undefined) {
    return [...rules, wanted];
  }
  const tools = toolsIn(existing);
  if (tools.some((tool) => field(tool, "tool") === "CodeQL")) {
    return [...rules];
  }
  const merged: RulesetRule = {
    type: wanted.type,
    parameters: {
      ...existing.parameters,
      code_scanning_tools: [...tools, ...toolsIn(wanted)],
    },
  };
  return rules.map((rule) => (rule === existing ? merged : rule));
}

/** Adds the code scanning rule to an existing ruleset, keeping every rule
 * it already has. */
export async function addCodeScanningRule(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  rulesetId: number,
): Promise<{ readonly ok: boolean; readonly message: string }> {
  const result = await updateRuleset(
    ctx,
    repoRoot,
    origin,
    rulesetId,
    withCodeQl,
  );
  if (!result.ok) {
    return {
      ok: false,
      message: `requiring CodeQL in the \`main\` ruleset failed:\n${result.error}`,
    };
  }
  return {
    ok: true,
    message: "Required CodeQL's results in the `main` ruleset.",
  };
}
