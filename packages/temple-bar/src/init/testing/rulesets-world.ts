// The rulesets half of the fake GitHub (github-world.ts): what a ruleset
// holds, and the three ways GitHub shows it: in the list, on its own, and as
// the rules it makes effective on the default branch. Excluded from the build
// (tsconfig.build.json excludes src/**/testing/**).

import type { RulesetRule } from "../github-ruleset.ts";
import type { GithubWorld } from "./github-world.ts";

export interface WorldRuleset {
  id: number;
  name: string;
  target: string;
  enforcement: string;
  /** Left out of a read when undefined: GitHub shows it only to admins. */
  bypass_actors?: unknown[] | undefined;
  conditions: object;
  rules: RulesetRule[];
}

/** A ruleset as GitHub's list gives it. */
export function summary(ruleset: WorldRuleset) {
  return {
    id: ruleset.id,
    name: ruleset.name,
    target: ruleset.target,
    enforcement: ruleset.enforcement,
  };
}

/** A ruleset as its own read gives it. */
export function full(ruleset: WorldRuleset) {
  const { bypass_actors: bypass, ...rest } = ruleset;
  return bypass === undefined ? rest : { ...rest, bypass_actors: bypass };
}

/** The rules GitHub enforces: every active branch ruleset's, then the
 * organisation's. */
export function effectiveRules(world: GithubWorld): unknown[] {
  return [
    ...world.rulesets
      .filter(
        (ruleset) =>
          ruleset.enforcement === "active" && ruleset.target === "branch",
      )
      .flatMap((ruleset) =>
        ruleset.rules.map((rule) => ({
          ...rule,
          ruleset_source_type: "Repository",
          ruleset_source: "acme/widgets",
          ruleset_id: ruleset.id,
        })),
      ),
    ...world.orgRules.map((rule) => ({ ...rule, ruleset_id: 900 })),
  ];
}
