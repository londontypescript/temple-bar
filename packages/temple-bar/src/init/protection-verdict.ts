// Setup's one verdict on GitHub protection: finished, pending (ends 0
// without finishing) or unfinished (ends non-zero). A pure function of the
// verification read, taken after the question and every change, and of
// what the run itself did. Nothing read before the question decides it.
//
// Finished only when the gate's own rule tests pass on the rules GitHub
// enforces, and CodeQL has analysed every language on the default branch:
// GitHub's code scanning rule passes when no analysis exists at all. The
// rule tests are imported from the gate, never copied, so the two can't
// drift. A missing rule is excused only by its own cause; a weakened one is
// always a problem. See docs/adr/0004-github-settings-temple-bar-applies.md,
// decision 25.

import { findCodeScanningProblem } from "../gate/code-scanning-rule.ts";
import { findJudgeRuleProblem } from "../gate/judge-ruleset.ts";
import { findRulesetProblems } from "../gate/ruleset-compare.ts";
import { isCovered, languageStatus } from "./codeql-analyses.ts";
import { codeQlItems, languagesToAnalyse } from "./codeql-verdict.ts";
import { requiresCodeQl } from "./code-scanning.ts";
import {
  BYPASS_HIDDEN,
  bypassDiffers,
  describeActors,
  judgeNotActive,
  matchesSetup,
  putBackReadBack,
} from "./judge-bypass.ts";
import {
  inRowOrder,
  isPending,
  listed,
  type Item,
} from "./protection-items.ts";
import type { ProtectionState } from "./protection-state.ts";
import { manualSquashDefaultsSteps } from "./repo-settings.ts";
import {
  contextIsRequired,
  REQUIRED_CHECKS,
  SETUP_WORKFLOWS,
} from "./required-checks.ts";
import { field } from "./ruleset-update.ts";
import { hasJudgeRuleset, JUDGE_RULESET_NAME } from "./judge-ruleset.ts";
import { RERUN_INIT, type GithubOrigin } from "./requirements.ts";
import { ruleItems, type Carried } from "./rules-verdict.ts";

export type Verdict =
  | { readonly kind: "finished"; readonly languages: readonly string[] }
  | {
      readonly kind: "pending" | "unfinished";
      readonly items: readonly string[];
    };

export function finishedLine(languages: readonly string[]): string {
  return (
    "GitHub protection is finished: the rules GitHub enforces on the default " +
    `branch pass the gate's checks, and CodeQL has analysed it for ${listed(languages)}.`
  );
}

/** Whether the judge's ruleset itself puts the judge's check on the
 * default branch: the effective rules name the ruleset each rule comes
 * from. Only then is its bypass list the one GitHub applies. */
function fromJudgeRuleset(state: ProtectionState): boolean {
  const id = state.judge?.id;
  return (state.effective ?? []).some(
    (rule) =>
      id !== undefined &&
      field(rule, "ruleset_id") === id &&
      findJudgeRuleProblem([rule]) === undefined,
  );
}

const JUDGE_ELSEWHERE =
  "The judge's check on the default branch doesn't come from the judge's " +
  `ruleset, "${JUDGE_RULESET_NAME}" (it targets another branch, or another ` +
  "ruleset carries the check), so its bypass list isn't the one GitHub " +
  `applies. Make "${JUDGE_RULESET_NAME}" target the default branch under ` +
  `Settings > Rules > Rulesets, then run ${RERUN_INIT} again.`;

const JUDGE_MISSING =
  "The judge's check on the default branch comes from another ruleset, and " +
  `the judge's ruleset, "${JUDGE_RULESET_NAME}", is missing, so setup can't ` +
  `tell who can merge past the judge. Run ${RERUN_INIT} again to create it.`;

function otherItems(
  state: ProtectionState,
  carried: Carried,
  origin: GithubOrigin,
): Item[] {
  const items: Item[] = [];
  const bypass = state.judge?.bypass;
  // Another ruleset can carry the judge's check while setup's is off; the
  // bypass list that then counts is one setup can't see.
  if (state.judge !== undefined && state.judge.enforcement !== "active") {
    items.push({ row: "N10", text: judgeNotActive(state.judge.enforcement) });
  } else if (
    state.effective !== undefined &&
    findJudgeRuleProblem(state.effective) === undefined &&
    !fromJudgeRuleset(state)
  ) {
    // With no judge's ruleset at all (one GitHub accepted but didn't make,
    // or one deleted while setup ran), whatever ruleset carries the check
    // has a bypass list setup can't see either. A judge's ruleset that is
    // listed but couldn't be read is its read's item, not this.
    const listed = hasJudgeRuleset(state.listing);
    if (state.judge !== undefined) {
      items.push({ row: "N10", text: JUDGE_ELSEWHERE });
    } else if (!listed) {
      items.push({ row: "N10", text: JUDGE_MISSING });
    }
  }
  if (bypass?.kind === "hidden") {
    items.push({ row: "N20", text: BYPASS_HIDDEN });
  } else if (bypass !== undefined && !matchesSetup(bypass)) {
    const actual = describeActors(bypass.actors);
    items.push({ row: "N10", text: bypassDiffers(actual) });
    if (carried.putBack?.kind === "done") {
      items.push({ row: "N10q", text: putBackReadBack(actual) });
    }
  }
  if (state.repository?.private === true) {
    items.push({
      row: "N16",
      text:
        "The repository is private, so setup can't protect it: Temple Bar " +
        "sets up only public repositories.",
    });
  }
  const squash = state.squash;
  const squashOffered = carried.work?.squashDefaults === true;
  if (
    squash.kind === "differs" &&
    (!squashOffered || carried.done.has("squash"))
  ) {
    items.push({
      row: "N15",
      text: carried.done.has("squash")
        ? "GitHub accepted the squash merge defaults, but reading them back " +
          `shows title ${squash.title} and message ${squash.message}`
        : `The squash merge defaults are title ${squash.title} and message ` +
          `${squash.message}, not the pull request's title and description:\n` +
          manualSquashDefaultsSteps(origin),
    });
  }
  return items;
}

/** Everything finished needs except CodeQL's analyses and what the judge
 * workflow's absence excuses (`bootstrap`): the conditions no pending state
 * ever excuses. Checked directly, so a state no row describes can't end 0,
 * whether as finished or as pending beside another pending item. */
function soundApartFromPending(
  state: ProtectionState,
  bootstrap: boolean,
): boolean {
  const rules = state.effective;
  const own = state.mainRuleset?.rules ?? [];
  if (rules === undefined || state.workflows === undefined) {
    return false;
  }
  const judge = state.judge;
  const judgeSound = bootstrap
    ? findJudgeRuleProblem(rules)?.kind === "missing"
    : judge?.enforcement === "active" &&
      fromJudgeRuleset(state) &&
      matchesSetup(judge.bypass) &&
      findJudgeRuleProblem(rules) === undefined;
  const codeQlRule = findCodeScanningProblem(rules);
  return (
    judgeSound &&
    state.repository?.private === false &&
    findRulesetProblems(rules).length === 0 &&
    REQUIRED_CHECKS.every(
      (check) =>
        contextIsRequired(rules, check.context) ||
        (bootstrap && state.workflows?.[check.path]?.kind === "missing"),
    ) &&
    // Every workflow read, as there; or not there yet, only while the judge
    // workflow's absence is still the bootstrap state.
    SETUP_WORKFLOWS.every((path) => {
      const kind = state.workflows?.[path]?.kind;
      return kind === "present" || (bootstrap && kind === "missing");
    }) &&
    (codeQlRule === undefined ||
      (codeQlRule.kind === "missing" && state.analyses?.length === 0)) &&
    (!requiresCodeQl(own) || findCodeScanningProblem(own) === undefined) &&
    state.squash.kind === "set"
  );
}

/** The languages CodeQL has analysed, when it has analysed every one it
 * must (never none), with its default setup on; else undefined. */
function analysedLanguages(
  state: ProtectionState,
): readonly string[] | undefined {
  const languages = languagesToAnalyse(state);
  const { defaultSetup, analyses, runs } = state;
  return languages !== undefined &&
    languages.length > 0 &&
    defaultSetup?.state === "configured" &&
    state.languages?.unsure === false &&
    analyses !== undefined &&
    runs !== undefined &&
    languages.every(
      (language) =>
        languageStatus(
          language,
          isCovered(defaultSetup.languages, language),
          analyses,
          runs,
        ).kind === "analysed",
    )
    ? languages
    : undefined;
}

export function protectionVerdict(
  state: ProtectionState,
  carried: Carried,
  origin: GithubOrigin,
): Verdict {
  const rules = ruleItems(state, carried);
  const items = [
    ...state.items,
    ...carried.items,
    ...rules.items,
    ...codeQlItems(state, carried.codeQl, rules.bootstrap),
    ...otherItems(state, carried, origin),
  ];
  const languages = analysedLanguages(state);
  if (
    items.length === 0 &&
    languages !== undefined &&
    soundApartFromPending(state, false) &&
    SETUP_WORKFLOWS.every((path) => state.workflows?.[path]?.kind === "present")
  ) {
    return { kind: "finished", languages };
  }
  if (items.length === 0) {
    items.push({
      row: "N6",
      text:
        (languagesToAnalyse(state)?.length ?? 0) === 0
          ? "CodeQL has no language to analyse on the default branch, so " +
            "setup can't tell that it covers it. Check its setup under " +
            `Settings > Advanced Security, then run ${RERUN_INIT} again.`
          : UNCONFIRMED,
    });
  } else if (
    items.every(isPending) &&
    !soundApartFromPending(state, rules.bootstrap)
  ) {
    items.push({ row: "N6", text: UNCONFIRMED });
  }
  return unfinishedOrPending(items);
}

const UNCONFIRMED =
  "Setup couldn't confirm that GitHub protection is finished. " +
  `Run ${RERUN_INIT} again.`;

/** The verdict once the listing itself couldn't be read, or any list of
 * items. */
export function unfinishedOrPending(items: readonly Item[]): Verdict {
  const ordered = inRowOrder(items);
  return {
    kind: ordered.every(isPending) ? "pending" : "unfinished",
    items: ordered.map((item) => item.text),
  };
}
