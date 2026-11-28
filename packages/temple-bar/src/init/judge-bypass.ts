// The judge's ruleset lets only the repository admin role past it, through
// pull requests only (docs/adr/0011-which-checks-judge-a-pull-request.md).
// Moving a repository into an organisation empties that list, and an admin
// can edit it by hand, so setup reads it on every run, compares it with what
// it made, and reports any difference. It puts the list back only when a
// repository admin says yes at a terminal, in a question naming the
// repository and the actor; never on a rerun by itself, and never on the
// --create-ruleset flag.

import type { Context } from "../context.ts";
import { judgeRulesetBody, JUDGE_RULESET_NAME } from "./judge-ruleset.ts";
import {
  couldntRead,
  failedRead,
  ghError,
  repoPath,
  unexpectedReply,
  type Read,
} from "./protection-items.ts";
import { RERUN_INIT, type GithubOrigin } from "./requirements.ts";
import { field, readJson } from "./ruleset-update.ts";

interface Actor {
  readonly actor_id: number | null;
  readonly actor_type: string;
  readonly bypass_mode: string;
}

/** The bypass list as read: GitHub shows it only to repository admins. */
export type BypassList =
  | { readonly kind: "hidden" }
  | { readonly kind: "listed"; readonly actors: readonly Actor[] };

function asActor(entry: unknown): Actor | undefined {
  const id = field(entry, "actor_id");
  const type = field(entry, "actor_type");
  const mode = field(entry, "bypass_mode");
  return (typeof id === "number" || id === null) &&
    typeof type === "string" &&
    typeof mode === "string"
    ? { actor_id: id, actor_type: type, bypass_mode: mode }
    : undefined;
}

function setupsActor(): Actor {
  const [actor] = judgeRulesetBody().bypass_actors.map(asActor);
  if (actor === undefined) {
    throw new Error("the judge's ruleset names no bypass actor");
  }
  return actor;
}

/** Exactly setup's one entry, on all three fields, and nothing else. */
export function matchesSetup(list: BypassList): boolean {
  const want = setupsActor();
  return (
    list.kind === "listed" &&
    list.actors.length === 1 &&
    list.actors.every(
      (actor) =>
        actor.actor_id === want.actor_id &&
        actor.actor_type === want.actor_type &&
        actor.bypass_mode === want.bypass_mode,
    )
  );
}

/** Who the list lets past, as GitHub names them. */
export function describeActors(actors: readonly Actor[]): string {
  return actors.length === 0
    ? "nobody"
    : actors
        .map(
          (actor) =>
            `${actor.actor_type}${actor.actor_id === null ? "" : ` ${String(actor.actor_id)}`} (${actor.bypass_mode})`,
        )
        .join(", ");
}

function rulesetPath(origin: GithubOrigin, id: number): string {
  return `${repoPath(origin)}/rulesets/${String(id)}`;
}

/** The judge's ruleset as read: its bypass list, and whether it is still
 * the judge's ruleset and enforces anything. */
export interface JudgeRuleset {
  readonly bypass: BypassList;
  readonly name: unknown;
  readonly enforcement: unknown;
}

export async function readJudgeRuleset(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  id: number,
): Promise<Read<JudgeRuleset>> {
  const what = "the judge's ruleset";
  const path = rulesetPath(origin, id);
  const read = await readJson(ctx, repoRoot, path);
  if (!read.ok) {
    return failedRead("N1", couldntRead(what, read.error));
  }
  if (typeof read.value !== "object" || read.value === null) {
    return failedRead("N2", couldntRead(what, unexpectedReply(path)));
  }
  const name = field(read.value, "name");
  const enforcement = field(read.value, "enforcement");
  const listedActors = field(read.value, "bypass_actors");
  if (listedActors === undefined) {
    return {
      ok: true,
      value: { bypass: { kind: "hidden" }, name, enforcement },
    };
  }
  const actors = Array.isArray(listedActors)
    ? listedActors.map(asActor)
    : [undefined];
  return actors.every((actor) => actor !== undefined)
    ? {
        ok: true,
        value: { bypass: { kind: "listed", actors }, name, enforcement },
      }
    : failedRead("N2", couldntRead(what, unexpectedReply(path)));
}

/** A judge's ruleset that is off or only evaluating protects nothing, so
 * its bypass list says nothing about who can merge past the judge. */
export function judgeNotActive(enforcement: unknown): string {
  return (
    `The judge's ruleset, "${JUDGE_RULESET_NAME}", has enforcement ` +
    `${JSON.stringify(enforcement)}, so it enforces nothing and its bypass ` +
    "list says nothing about who can merge past the judge. Set it to active " +
    `under Settings > Rules > Rulesets, then run ${RERUN_INIT} again.`
  );
}

export const BYPASS_HIDDEN =
  "Couldn't read the bypass list of the judge's ruleset: GitHub shows it " +
  "only to repository admins, so setup can't tell whether protection is " +
  `finished. A repository admin: run ${RERUN_INIT} again.`;

export function bypassDiffers(actual: string): string {
  return (
    `The judge's ruleset, "${JUDGE_RULESET_NAME}", lets ${actual} merge past ` +
    "it, but setup made it let only the repository admin role past, through " +
    "pull requests only. Setup puts that back only when a repository admin " +
    "says yes to it at a terminal. To fix it by hand: on GitHub, under " +
    `Settings > Rules > Rulesets, edit "${JUDGE_RULESET_NAME}" so that its ` +
    'bypass list holds only the Repository admin role, set to "For pull ' +
    'requests only".'
  );
}

export function putBackQuestion(origin: GithubOrigin, actual: string): string {
  return (
    `The judge's ruleset on ${origin.owner}/${origin.repo} lets ${actual} ` +
    "merge past it. Put back setup's list, so that only the repository admin " +
    "role can, through pull requests only?"
  );
}

export function putBackReadBack(actual: string): string {
  return `GitHub accepted the judge ruleset's bypass list, but reading it back shows ${actual}.`;
}

export type PutBack =
  | { readonly kind: "done"; readonly message: string }
  /** The list matched setup's by the time the admin said yes. */
  | { readonly kind: "unchanged" }
  | { readonly kind: "failed"; readonly message: string };

function putBackFailed(error: string): PutBack {
  return {
    kind: "failed",
    message: `Putting back the judge ruleset's bypass list failed:\n${error}`,
  };
}

/** After the yes: reads the ruleset again, and only if it still differs
 * sends the bypass list alone, so its rules, conditions and enforcement
 * stay as they are. The verification read then reads it back whole. */
export async function putBackBypass(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  id: number,
): Promise<PutBack> {
  const read = await readJudgeRuleset(ctx, repoRoot, origin, id);
  if (!read.ok) {
    return putBackFailed(read.item.text);
  }
  // Only the judge's ruleset, still under its name, gets setup's list, and
  // only when the list can be read: a hidden one may already be right.
  if (read.value.name !== JUDGE_RULESET_NAME) {
    return putBackFailed(
      `the ruleset is now called ${JSON.stringify(read.value.name)}, not "${JUDGE_RULESET_NAME}"`,
    );
  }
  if (read.value.bypass.kind === "hidden") {
    return putBackFailed(BYPASS_HIDDEN);
  }
  if (matchesSetup(read.value.bypass)) {
    return { kind: "unchanged" };
  }
  const result = await ctx.gh.run(
    ["api", "--method", "PUT", rulesetPath(origin, id), "--input", "-"],
    repoRoot,
    JSON.stringify({ bypass_actors: [setupsActor()] }),
  );
  return result.code === 0
    ? {
        kind: "done",
        message:
          `Put back the bypass list of ${origin.owner}/${origin.repo}'s ` +
          "judge ruleset: the repository admin role, through pull requests only.",
      }
    : putBackFailed(ghError(result));
}
