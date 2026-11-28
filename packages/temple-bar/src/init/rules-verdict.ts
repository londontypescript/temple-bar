// The verdict's rows about the rules GitHub enforces on the default branch
// and the workflows behind them, judged by the gate's own rule tests
// (imported, never copied). A missing rule is excused only by its own
// cause: its workflow not on the branch yet, its offer declined or failed
// on this run, or a ruleset setup can't change. A weakened rule is always
// a problem. Pure.

import { findCodeScanningProblem } from "../gate/code-scanning-rule.ts";
import { findJudgeRuleProblem } from "../gate/judge-ruleset.ts";
import {
  findRulesetProblems,
  type EffectiveRule,
} from "../gate/ruleset-compare.ts";
import { ASK_FOR_ADMIN_MERGE } from "../judge/changes.ts";
import { JUDGE_WORKFLOW_PATH } from "../judge/workflow.ts";
import {
  MANUAL_CODE_SCANNING_RULE_STEPS,
  requiresCodeQl,
  type CodeQlStep,
} from "./code-scanning.ts";
import {
  hasBranchRuleset,
  mainRulesetId,
  MANUAL_RULESET_STEPS,
} from "./github-ruleset.ts";
import type { PutBack } from "./judge-bypass.ts";
import { MANUAL_JUDGE_RULESET_STEPS } from "./judge-ruleset.ts";
import { listed, type Item } from "./protection-items.ts";
import type { ProtectionWork } from "./protection-question.ts";
import type { ProtectionState } from "./protection-state.ts";
import type { StepId } from "./protection-steps.ts";
import {
  contextIsListed,
  contextIsRequired,
  manualChecksSteps,
  notActive,
  notSetupsRuleset,
  REQUIRED_CHECKS,
  type RequiredCheck,
} from "./required-checks.ts";
import { RERUN_INIT } from "./requirements.ts";

/** What carries from the planning read and the run to the verdict, and
 * nothing else. */
export interface Carried {
  /** What the question offered; undefined when nothing was offered. */
  readonly work?: ProtectionWork | undefined;
  /** The steps that succeeded. */
  readonly done: ReadonlySet<StepId>;
  /** Items the run itself produced: a "no", no terminal, a failed step, a
   * failed put-back. */
  readonly items: readonly Item[];
  readonly codeQl?: CodeQlStep | undefined;
  readonly putBack?: PutBack | undefined;
  /** From the planning read, to notice a removal while setup ran. */
  readonly before: {
    readonly defaultBranch?: string | undefined;
    readonly judgeWorkflow: boolean;
    readonly judgeCheck: boolean;
  };
}

/** Whether the judge's check appears in the rules at all. */
export function judgeCheckListed(rules: readonly EffectiveRule[]): boolean {
  return findJudgeRuleProblem(rules)?.kind !== "missing";
}

function lowerFirst(text: string): string {
  return `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

const NAME = {
  judge: "the judge's check",
  check: (check: RequiredCheck) => `the "${check.context}" check`,
  codeQl: "CodeQL's results",
};

/** The rows about the rules GitHub enforces and the workflows behind
 * them. Returns the items, and whether P1 applies. */
export function ruleItems(
  state: ProtectionState,
  carried: Carried,
): { readonly items: Item[]; readonly bootstrap: boolean } {
  const items: Item[] = [];
  const rules = state.effective;
  const workflow = (path: string) => state.workflows?.[path]?.kind;
  const judgeWorkflow = workflow(JUDGE_WORKFLOW_PATH);
  const work = carried.work;
  const made = (id: StepId) => carried.done.has(id);
  const intoMain: StepId = work?.main === true ? "main" : "rules";
  const branch = state.repository?.defaultBranch;
  const before = carried.before;
  if (
    before.defaultBranch !== undefined &&
    branch !== undefined &&
    before.defaultBranch !== branch
  ) {
    items.push({
      row: "N22",
      text:
        `The default branch changed while setup ran (from ${before.defaultBranch} ` +
        `to ${branch}), so setup can't tell whether protection is finished. ` +
        `Run ${RERUN_INIT} again.`,
    });
  }
  const removed = (what: string) =>
    items.push({
      row: "N22",
      text:
        `${what} was on the default branch when setup started and isn't ` +
        "now, so setup can't tell whether protection is finished. Run " +
        `${RERUN_INIT} again.`,
    });
  const workflowRemoved = before.judgeWorkflow && judgeWorkflow === "missing";
  const checkRemoved =
    before.judgeCheck && rules !== undefined && !judgeCheckListed(rules);
  if (workflowRemoved) {
    removed("The judge workflow");
  }
  if (checkRemoved) {
    removed("The judge's check");
  }
  if (rules === undefined) {
    return { items, bootstrap: false };
  }
  const judgeProblem = findJudgeRuleProblem(rules);
  const judgeListed = judgeProblem?.kind !== "missing";
  const bootstrap =
    judgeWorkflow === "missing" &&
    !judgeListed &&
    !workflowRemoved &&
    !checkRemoved;
  const absent = REQUIRED_CHECKS.filter(
    (check) =>
      workflow(check.path) === "missing" &&
      !contextIsListed(rules, check.context),
  );
  if (bootstrap) {
    const names = [NAME.judge, ...absent.map(NAME.check)];
    items.push({
      row: "P1",
      text:
        `The judge workflow (${JUDGE_WORKFLOW_PATH}) isn't on the default ` +
        `branch yet, so ${listed(names)} ${names.length === 1 ? "isn't" : "aren't"} ` +
        "required yet: requiring a check that never runs would block every " +
        `pull request. Merge setup's pull request, then run ${RERUN_INIT} again.`,
    });
  }
  if (judgeWorkflow === "missing" && judgeListed) {
    items.push({
      row: "N8b",
      text:
        "The judge's check is required on the default branch, but " +
        `${JUDGE_WORKFLOW_PATH} isn't there, so no pull request can pass it. ` +
        `Run ${RERUN_INIT} to write it and open a pull request. ${ASK_FOR_ADMIN_MERGE}`,
    });
  }
  if (judgeWorkflow === "present") {
    for (const check of REQUIRED_CHECKS.filter(
      (entry) => workflow(entry.path) === "missing",
    )) {
      const required = contextIsRequired(rules, check.context);
      items.push({
        row: "N8",
        text:
          `${check.path} isn't on the default branch, though the judge ` +
          `workflow is, so the "${check.context}" check ` +
          `${required ? "never reports" : "can't be required"}. ` +
          (judgeListed
            ? `Run ${RERUN_INIT} to write it and open a pull request for it: ` +
              "the judge refuses a change to a workflow, so " +
              `${lowerFirst(ASK_FOR_ADMIN_MERGE)} Then run setup again.`
            : `Run ${RERUN_INIT} to write it and land it through a pull ` +
              "request, then run setup again."),
      });
    }
  }
  const codeQlProblem = [
    findCodeScanningProblem(rules),
    ...(state.mainRuleset !== undefined &&
    requiresCodeQl(state.mainRuleset.rules)
      ? [findCodeScanningProblem(state.mainRuleset.rules)]
      : []),
  ].find((problem) => problem?.kind === "weakened");
  if (codeQlProblem !== undefined) {
    items.push({
      row: "N9",
      text:
        "The default branch requires CodeQL's results more loosely than " +
        `setup does: ${codeQlProblem.message}. Setup never changes an ` +
        `existing CodeQL entry. To fix it by hand:\n${MANUAL_CODE_SCANNING_RULE_STEPS}`,
    });
  }
  const notSetups =
    hasBranchRuleset(state.listing) &&
    mainRulesetId(state.listing) === undefined;
  const ready = REQUIRED_CHECKS.filter(
    (check) =>
      workflow(check.path) === "present" &&
      !contextIsListed(rules, check.context),
  );
  const analysed = (state.analyses?.length ?? 0) > 0;
  if (notSetups && ready.length > 0) {
    items.push({ row: "N12", text: notSetupsRuleset(ready) });
  }
  if (notSetups && analysed && !requiresCodeQl(rules)) {
    items.push({
      row: "N12",
      text:
        "CodeQL has analysed the default branch, but its ruleset isn't one " +
        "setup created, so setup leaves it alone. To require CodeQL's " +
        `results:\n${MANUAL_CODE_SCANNING_RULE_STEPS}`,
    });
  }
  const own = state.mainRuleset;
  const inactive = own !== undefined && own.enforcement !== "active";
  if (inactive) {
    items.push({ row: "N13", text: notActive(own.enforcement) });
  }
  const mainNotMade = work?.main === true && !made("main");
  const mainProblems = findRulesetProblems(rules).filter(
    (problem) => problem.kind === "weakened" || !mainNotMade,
  );
  if (mainProblems.length > 0) {
    items.push({
      row: "N17a",
      text:
        "The rules GitHub enforces on the default branch don't match " +
        `setup's \`main\` ruleset: ${mainProblems.map((p) => p.message).join("; ")}. ` +
        "Setup leaves an existing ruleset alone, so edit it by hand under " +
        "Settings > Rules > Rulesets, active (not evaluate), so that it " +
        `matches:\n${MANUAL_RULESET_STEPS.split("\n").slice(1).join("\n")}`,
    });
  }
  if (judgeProblem?.kind === "weakened") {
    items.push({
      row: "N17b",
      text:
        "The judge's check is required more loosely than setup requires " +
        `it: ${judgeProblem.message}. Edit it by hand to match:\n${MANUAL_JUDGE_RULESET_STEPS}`,
    });
  }
  for (const check of REQUIRED_CHECKS) {
    if (
      contextIsListed(rules, check.context) &&
      !contextIsRequired(rules, check.context)
    ) {
      items.push({
        row: "N17c",
        text:
          `The "${check.context}" check is required more loosely than setup ` +
          "requires it: it must come from GitHub Actions, on branches up to " +
          `date before merging. Edit it by hand:\n${manualChecksSteps([check])}`,
      });
    }
  }
  const lacking: string[] = [];
  // A removal while setup ran (N22) is no cause for the rule to be missing:
  // it is listed here too, with where to look.
  const judgeNotMade = work?.judge === true && !made("judge");
  if (!judgeListed && !bootstrap && !judgeNotMade) {
    lacking.push(NAME.judge);
  }
  const blocked = notSetups || inactive;
  for (const check of REQUIRED_CHECKS) {
    const named =
      workflow(check.path) === "missing" &&
      (bootstrap || judgeWorkflow === "present");
    const notMade = (work?.checks ?? []).includes(check) && !made(intoMain);
    if (
      !contextIsListed(rules, check.context) &&
      !named &&
      !notMade &&
      !blocked
    ) {
      lacking.push(NAME.check(check));
    }
  }
  const codeQlNotMade = work?.requireCodeQl === true && !made(intoMain);
  if (
    findCodeScanningProblem(rules)?.kind === "missing" &&
    analysed &&
    !codeQlNotMade &&
    !blocked
  ) {
    lacking.push(NAME.codeQl);
  }
  if (lacking.length > 0) {
    items.push({
      row: "N17d",
      text:
        `The rules GitHub enforces on the default branch still lack ${listed(lacking)}. ` +
        "Check under Settings > Rules > Rulesets that the rulesets holding " +
        `them are active, then run ${RERUN_INIT} again.`,
    });
  }
  return { items, bootstrap };
}
