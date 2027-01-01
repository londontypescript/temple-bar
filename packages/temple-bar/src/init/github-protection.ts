// Offers what protects `main` on GitHub, under one yes:
//
// - the `main` ruleset (github-ruleset.ts);
// - the judge's ruleset, once the judge workflow is on the default branch
//   (judge-ruleset.ts);
// - CodeQL code scanning: its languages set from what is on the default
//   branch, and its results required in the `main` ruleset on a later run,
//   once CodeQL has analysed the default branch (code-scanning.ts);
// - the gate and title checks, once their workflows are on the default
//   branch (required-checks.ts);
// - the squash merge defaults (repo-settings.ts);
// - Dependabot alerts (dependabot-alerts.ts), which are advisory: they are
//   turned on and reported whatever the rest came to, and never decide the
//   verdict.
//
// Only an explicit yes (the prompt, or the --create-ruleset flag an agent
// passes after the user said yes in chat) changes anything, and the question
// names everything that yes covers. Then, separately, a repository admin at
// a terminal may put back the judge's bypass list (judge-bypass.ts).
//
// The run reads GitHub twice with one function (protection-state.ts): once
// to plan, and once after the question and every change. Only that second
// read decides the verdict (protection-verdict.ts), so a change GitHub
// accepted but didn't apply, or anything changed while the question was
// open, never reads as finished.

import type { Context } from "../context.ts";
import { JUDGE_WORKFLOW_PATH } from "../judge/workflow.ts";
import {
  addCodeScanningRule,
  changeCodeQl,
  manualCodeQlSteps,
  MANUAL_CODE_SCANNING_RULE_STEPS,
  planCodeQl,
  requiresCodeQl,
  withCodeQl,
  type CodeQlStep,
} from "./code-scanning.ts";
import { offersAlerts, readAlerts, settleAlerts } from "./dependabot-alerts.ts";
import {
  hasBranchRuleset,
  listingUnreadable,
  MANUAL_RULESET_STEPS,
  rulesetBody,
} from "./github-ruleset.ts";
import {
  describeActors,
  matchesSetup,
  putBackBypass,
  putBackQuestion,
  type PutBack,
} from "./judge-bypass.ts";
import {
  hasJudgeRuleset,
  judgeRulesetBody,
  MANUAL_JUDGE_RULESET_STEPS,
} from "./judge-ruleset.ts";
import type { ConfirmResult } from "../seams/prompt.ts";
import { couldntRead, repoPath, type Item } from "./protection-items.ts";
import {
  protectionQuestion,
  type ProtectionWork,
} from "./protection-question.ts";
import {
  readProtectionState,
  type ProtectionState,
} from "./protection-state.ts";
import {
  createStep,
  fromStep,
  joined,
  runSteps,
  type Step,
  type StepId,
} from "./protection-steps.ts";
import {
  protectionVerdict,
  unfinishedOrPending,
  type Verdict,
} from "./protection-verdict.ts";
import { judgeCheckListed, type Carried } from "./rules-verdict.ts";
import {
  manualSquashDefaultsSteps,
  setSquashDefaults,
} from "./repo-settings.ts";
import {
  addRequiredChecks,
  manualChecksSteps,
  readyChecks,
  withRequiredChecks,
} from "./required-checks.ts";
import { rerunInit, type GithubOrigin } from "./requirements.ts";

export interface ProtectionOutcome {
  /** What setup did on GitHub, printed when protection runs. */
  readonly said: string;
  /** How Dependabot alerts stand, printed beside it. Never part of the
   * verdict. */
  readonly alerts: string;
  readonly verdict: Verdict;
}

interface Plan {
  readonly work: ProtectionWork;
  readonly steps: readonly Step[];
}

/** What to offer, from the planning read. The CodeQL step records what it
 * did through `onCodeQl`. */
function planProtection(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  state: ProtectionState,
  onCodeQl: (step: CodeQlStep) => void,
): Plan {
  const path = `${repoPath(origin)}/rulesets`;
  const needMain = !hasBranchRuleset(state.listing);
  const own = state.mainRuleset;
  const ownActive = own?.enforcement === "active";
  const canAdd = needMain || ownActive;
  const workflow = (file: string) => state.workflows?.[file];
  const current = own?.rules ?? (needMain ? [] : state.effective);
  const checks =
    canAdd && current !== undefined ? readyChecks(current, workflow) : [];
  const effective = state.effective;
  const requireCodeQl =
    canAdd &&
    (state.analyses?.length ?? 0) > 0 &&
    effective !== undefined &&
    !requiresCodeQl(effective);
  const repository = state.repository;
  const main = state.languages?.languages;
  const codeQl =
    state.repository?.private === false &&
    main !== undefined &&
    state.defaultSetup !== undefined &&
    state.runs !== undefined
      ? planCodeQl(main, state.defaultSetup, state.runs)
      : undefined;
  const work: ProtectionWork = {
    main: needMain,
    judge:
      !hasJudgeRuleset(state.listing) &&
      workflow(JUDGE_WORKFLOW_PATH)?.kind === "present",
    codeQl,
    requireCodeQl,
    checks,
    squashDefaults: state.squash.kind === "differs",
  };

  const steps: Step[] = [];
  if (work.main) {
    const body = rulesetBody();
    steps.push(
      createStep(
        ctx,
        repoRoot,
        "main",
        path,
        {
          ...body,
          rules: withRequiredChecks(
            requireCodeQl ? withCodeQl(body.rules) : body.rules,
            checks,
          ),
        },
        joined([
          requireCodeQl
            ? `${MANUAL_RULESET_STEPS}\n  - requires code scanning results from CodeQL`
            : MANUAL_RULESET_STEPS,
          checks.length > 0 ? manualChecksSteps(checks) : undefined,
        ]),
      ),
    );
  }
  if (work.judge) {
    steps.push(
      createStep(
        ctx,
        repoRoot,
        "judge",
        path,
        judgeRulesetBody(),
        MANUAL_JUDGE_RULESET_STEPS,
      ),
    );
  }
  if (codeQl !== undefined && repository !== undefined && main !== undefined) {
    steps.push({
      id: "codeql",
      manual: manualCodeQlSteps(codeQl.scan),
      run: async () => {
        const step = await changeCodeQl(ctx, repoRoot, origin, {
          branch: repository.defaultBranch,
          fullName: repository.fullName,
          main: codeQl.languages,
          planned: codeQl.kind,
        });
        onCodeQl(step);
        return step.kind === "skipped"
          ? { kind: "done", message: "" }
          : step.kind === "accepted"
            ? { kind: "done", message: step.message }
            : step;
      },
    });
  }
  const mainId = own?.id;
  if (
    (requireCodeQl || checks.length > 0) &&
    !needMain &&
    mainId !== undefined
  ) {
    steps.push({
      id: "rules",
      manual: joined([
        requireCodeQl ? MANUAL_CODE_SCANNING_RULE_STEPS : undefined,
        checks.length > 0 ? manualChecksSteps(checks) : undefined,
      ]),
      run: async () =>
        fromStep(
          checks.length > 0
            ? await addRequiredChecks(
                ctx,
                repoRoot,
                origin,
                mainId,
                checks,
                requireCodeQl,
              )
            : await addCodeScanningRule(ctx, repoRoot, origin, mainId),
        ),
    });
  }
  if (work.squashDefaults === true) {
    steps.push({
      id: "squash",
      manual: manualSquashDefaultsSteps(origin),
      run: async () => fromStep(await setSquashDefaults(ctx, repoRoot, origin)),
    });
  }
  return { work, steps };
}

/** After the protection steps: only when the planning read found the
 * judge's bypass list differing, only at a terminal, only for a repository
 * admin, and never on the --create-ruleset flag. */
async function offerPutBack(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  state: ProtectionState,
  approved: boolean,
): Promise<PutBack | undefined> {
  const judge = state.judge;
  if (
    approved ||
    judge?.bypass.kind !== "listed" ||
    matchesSetup(judge.bypass) ||
    state.repository?.admin !== true ||
    !ctx.prompt.isInteractive()
  ) {
    return undefined;
  }
  const answer = await ctx.prompt.confirm(
    putBackQuestion(origin, describeActors(judge.bypass.actors)),
  );
  return answer === "yes"
    ? putBackBypass(ctx, repoRoot, origin, judge.id)
    : undefined;
}

export async function offerProtection(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  /** The user already said yes in chat and the agent passed
   * --create-ruleset: answers this question, and only this one. */
  approved = false,
): Promise<ProtectionOutcome> {
  const planning = await readProtectionState(ctx, repoRoot, origin);
  const alerts = await readAlerts(ctx, repoRoot, origin);
  if (!planning.ok) {
    return {
      said: "",
      alerts: await settleAlerts(ctx, repoRoot, origin, alerts, undefined),
      verdict: unfinishedOrPending([
        { row: "N1", text: listingUnreadable(planning.listingError) },
      ]),
    };
  }
  let codeQl: CodeQlStep | undefined;
  const { work, steps } = planProtection(
    ctx,
    repoRoot,
    origin,
    planning.state,
    (step) => {
      codeQl = step;
    },
  );
  const items: Item[] = [];
  let said = "";
  let done: ReadonlySet<StepId> = new Set();
  const dependabotAlerts = offersAlerts(alerts);
  let answer: ConfirmResult | undefined;
  if (steps.length > 0 || dependabotAlerts) {
    answer = approved
      ? "yes"
      : await ctx.prompt.confirm(
          protectionQuestion({ ...work, dependabotAlerts }),
        );
  }
  if (steps.length === 0) {
    said =
      "The rulesets for the default branch already exist; left them alone.";
  } else {
    const manual = steps.map((step) => step.manual).join("\nThen:\n");
    if (answer === "no") {
      items.push({
        row: "N11",
        text: `OK, nothing was changed on GitHub. To do it yourself:\n${manual}`,
      });
    } else if (answer === "no-terminal") {
      items.push({
        row: "N11",
        text:
          "No terminal to ask in, so nothing was changed on GitHub. An " +
          "agent: ask the user, and only if they say yes run " +
          `${rerunInit("--create-ruleset")}. Or do it yourself:\n${manual}`,
      });
    } else {
      const run = await runSteps(steps);
      said = run.said;
      done = run.done;
      if (run.failure !== undefined) {
        items.push({
          row: run.failure.id === "codeql" ? "N3" : "N14",
          text: run.failure.text,
        });
      }
    }
  }
  // After the protection steps, and even when one of them failed: the yes
  // covered the alerts too.
  const alertsSaid = await settleAlerts(ctx, repoRoot, origin, alerts, answer);
  const putBack = await offerPutBack(
    ctx,
    repoRoot,
    origin,
    planning.state,
    approved,
  );
  if (putBack?.kind === "done") {
    said = joined([said, putBack.message]);
  } else if (putBack?.kind === "failed") {
    items.push({ row: "N10q", text: putBack.message });
  }
  const before = planning.state;
  const carried: Carried = {
    work: steps.length === 0 ? undefined : work,
    done,
    items,
    codeQl,
    putBack,
    before: {
      defaultBranch: before.repository?.defaultBranch,
      judgeWorkflow:
        before.workflows?.[JUDGE_WORKFLOW_PATH]?.kind === "present",
      judgeCheck:
        before.effective !== undefined && judgeCheckListed(before.effective),
    },
  };
  const verification = await readProtectionState(ctx, repoRoot, origin);
  return {
    said,
    alerts: alertsSaid,
    verdict: verification.ok
      ? protectionVerdict(verification.state, carried, origin)
      : unfinishedOrPending([
          ...items,
          {
            row: "N1",
            text: couldntRead("the rulesets", verification.listingError),
          },
        ]),
  };
}
