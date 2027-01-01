// Dependabot alerts: GitHub's warnings about dependencies with known
// security problems. Setup turns them on under the same yes as the rulesets
// (ADR 0004, decision 40's list), and only them, never Dependabot's own
// update pull requests.
//
// Alerts are advisory: they never stop a merge, so they never decide whether
// setup is finished either. Nothing here fails or throws. Every outcome is
// one message for setup to print, kept apart from the verdict on GitHub
// protection (protection-verdict.ts).
//
// The setting is read through GraphQL because the REST API answers 404 both
// when alerts are off and when the user may not see the setting.

import type { Context } from "../context.ts";
import type { ConfirmResult } from "../seams/prompt.ts";
import { ghError, repoPath } from "./protection-items.ts";
import { rerunInit, type GithubOrigin } from "./requirements.ts";
import { field } from "./ruleset-update.ts";

/** What the one question says the yes covers. */
export const ALERTS_SUMMARY =
  "turn on Dependabot alerts, which warn of dependencies with known " +
  "security problems and never stop a merge";

/** Setup works only with github.com. Without this, gh can send the call to
 * another host it is signed in to. */
const ON_GITHUB = ["--hostname", "github.com"];

const QUERY =
  "query($owner: String!, $name: String!) { " +
  "repository(owner: $owner, name: $name) { " +
  "hasVulnerabilityAlertsEnabled viewerPermission } }";

const PAGE = "Settings > Advanced Security on GitHub";

const TURN_ON_BY_HAND = `To turn them on yourself, enable "Dependabot alerts" under ${PAGE}.`;

const CHECK_BY_HAND = `To check, look under ${PAGE}, and enable "Dependabot alerts" if they're off.`;

export type AlertsRead =
  | { readonly kind: "on" }
  /** `canTurnOn`: GitHub says the signed-in user administers the
   * repository, which changing the setting takes. */
  | { readonly kind: "off"; readonly canTurnOn: boolean }
  | { readonly kind: "unreadable"; readonly reason: string };

/** Reads the setting without changing anything. Only GitHub's own `false`
 * means off: a reply without it is unreadable. */
export async function readAlerts(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
): Promise<AlertsRead> {
  // `-f` sends each value as plain text, in a variable, so an odd name from
  // the remote URL can't become part of the query.
  const result = await ctx.gh.run(
    [
      "api",
      "graphql",
      "-f",
      `query=${QUERY}`,
      "-f",
      `owner=${origin.owner}`,
      "-f",
      `name=${origin.repo}`,
      ...ON_GITHUB,
    ],
    repoRoot,
  );
  if (result.code !== 0) {
    return { kind: "unreadable", reason: ghError(result) };
  }
  let reply: unknown;
  try {
    reply = JSON.parse(result.stdout);
  } catch {
    reply = undefined;
  }
  const repository = field(field(reply, "data"), "repository");
  const enabled = field(repository, "hasVulnerabilityAlertsEnabled");
  if (typeof enabled !== "boolean") {
    return {
      kind: "unreadable",
      reason: "the reply doesn't say whether they are on",
    };
  }
  return enabled
    ? { kind: "on" }
    : {
        kind: "off",
        canTurnOn: field(repository, "viewerPermission") === "ADMIN",
      };
}

/** Whether the one question should offer to turn alerts on. */
export function offersAlerts(alerts: AlertsRead): boolean {
  return alerts.kind === "off" && alerts.canTurnOn;
}

/** Turns alerts on, then reads the setting back: GitHub accepting the
 * change isn't proof it took. */
async function turnOnAlerts(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
): Promise<string> {
  const result = await ctx.gh.run(
    [
      "api",
      "--method",
      "PUT",
      `${repoPath(origin)}/vulnerability-alerts`,
      ...ON_GITHUB,
    ],
    repoRoot,
  );
  if (result.code !== 0) {
    return (
      "Dependabot alerts were off, and turning them on failed:\n" +
      `${ghError(result)}\n${TURN_ON_BY_HAND}`
    );
  }
  const after = await readAlerts(ctx, repoRoot, origin);
  switch (after.kind) {
    case "on":
      return "Turned on Dependabot alerts.";
    case "off":
      return (
        "GitHub accepted turning on Dependabot alerts, but reading the " +
        `setting back shows they are still off.\n${TURN_ON_BY_HAND}`
      );
    case "unreadable":
      return (
        "GitHub accepted turning on Dependabot alerts, but setup couldn't " +
        `read the setting back:\n${after.reason}\n${CHECK_BY_HAND}`
      );
  }
}

/** Turns alerts on if they were offered and the answer was yes, and gives
 * the message saying how they stand. `answer` is undefined when setup asked
 * nothing. */
export async function settleAlerts(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  alerts: AlertsRead,
  answer: ConfirmResult | undefined,
): Promise<string> {
  if (alerts.kind === "on") {
    return "Dependabot alerts are already on; left them alone.";
  }
  if (alerts.kind === "unreadable") {
    return (
      "Couldn't read from GitHub whether Dependabot alerts are on, so setup " +
      `left them alone:\n${alerts.reason}\n${CHECK_BY_HAND}`
    );
  }
  if (!alerts.canTurnOn) {
    return (
      "GitHub says Dependabot alerts are off, and only a repository admin " +
      `can turn them on. Ask one to enable "Dependabot alerts" under ${PAGE}.`
    );
  }
  if (answer === "yes") {
    return turnOnAlerts(ctx, repoRoot, origin);
  }
  if (answer === "no-terminal") {
    // The flag applies everything missing when it runs, so the yes an agent
    // asks for has to cover all of it, not only the alerts.
    return (
      "Dependabot alerts are off, and there was no terminal to ask in, so " +
      "setup left them off. An agent: ask the user to approve whatever is " +
      "still missing of the rulesets, CodeQL and Dependabot alerts, and only " +
      `if they say yes run ${rerunInit("--create-ruleset")}.\n${TURN_ON_BY_HAND}`
    );
  }
  return `Dependabot alerts are off, and setup left them off.\n${TURN_ON_BY_HAND}`;
}
