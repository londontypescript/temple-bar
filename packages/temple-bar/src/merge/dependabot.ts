// What GitHub says about known security problems in dependencies, for the
// "what you are approving" section: the vulnerable packages the pull request
// adds, then the alerts already open on the repository.
//
// Advisory only. An alert can stay open until its fix reaches the default
// branch, so refusing on one would block the pull request that fixes it.
// Whatever goes wrong here becomes a line of the section and never an error.
// The two reads are guarded apart, so one failing leaves the other's answer.

import type { Context } from "../context.ts";
import type { GhResult } from "../seams/gh.ts";
import { describeGhFailure, oneLine } from "./github.ts";

/** Entries shown from each list. A repository can have hundreds of alerts,
 * which would push the rest of the section out of sight. */
const MOST_SHOWN = 10;

/** Worst first. GitHub says "moderate" for an advisory in a comparison and
 * "medium" for one in an alert. Any other word goes last. */
const SEVERITY_ORDER: ReadonlyMap<string, number> = new Map([
  ["critical", 0],
  ["high", 1],
  ["moderate", 2],
  ["medium", 2],
  ["low", 3],
]);

interface Entry {
  readonly order: number;
  readonly text: string;
}

function orderOf(severity: string): number {
  return SEVERITY_ORDER.get(severity) ?? SEVERITY_ORDER.size;
}

/** GitHub's refusal when a repository has alerts off. Being refused for
 * another reason is a 403 as well, so only the message tells them apart. */
const ALERTS_OFF =
  /^gh: Dependabot alerts are disabled for this repository\. \(HTTP 403\)\r?$/m;

function unexpected(what: string): never {
  throw new Error(`GitHub's answer has ${what} merge can't read`);
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : unexpected("an entry");
}

/** A field that has to hold text, made safe to print. */
function words(value: unknown): string {
  return typeof value === "string" && value.trim() !== ""
    ? oneLine(value)
    : unexpected("a field");
}

/** Every page of a list, unchecked: gh prints each page as JSON on a line
 * of its own. */
function ask(ctx: Context, endpoint: string, cwd: string): Promise<GhResult> {
  return ctx.gh.run(["api", "--paginate", endpoint, "--jq", "."], cwd);
}

/** The list's items, or an error that says why there is no whole list. */
function itemsOf(result: GhResult): unknown[] {
  if (result.code !== 0) {
    // gh can add lines of its own advice, such as a wider token scope to
    // ask for, which has nothing to do with this refusal.
    const [stderr = ""] = result.stderr.trim().split("\n");
    throw new Error(describeGhFailure({ ...result, stderr }));
  }
  const pages = result.stdout.split("\n").filter((line) => line.trim() !== "");
  if (pages.length === 0) {
    throw new Error("GitHub's answer is empty");
  }
  return pages.flatMap((line) => {
    const page: unknown = JSON.parse(line);
    return Array.isArray(page) ? (page as unknown[]) : unexpected("a page");
  });
}

/** One added package at one version in one manifest, with all of its
 * advisories, placed by the worst of them; undefined for a package that has
 * none or is being removed. */
function addedEntry(item: unknown): Entry | undefined {
  const change = record(item);
  if (change.change_type === "removed") {
    return undefined;
  }
  if (
    change.change_type !== "added" ||
    !Array.isArray(change.vulnerabilities)
  ) {
    return unexpected("an entry");
  }
  const advisories = change.vulnerabilities.map((value: unknown) => {
    const advisory = record(value);
    const severity = words(advisory.severity);
    const text = `${severity} ${words(advisory.advisory_ghsa_id)}`;
    return { order: orderOf(severity), text };
  });
  return advisories.length === 0
    ? undefined
    : {
        order: Math.min(...advisories.map(({ order }) => order)),
        text: `${words(change.name)} ${words(change.version)} in ${words(change.manifest)}: ${advisories.map(({ text }) => text).join(", ")}`,
      };
}

/** One open alert: GitHub opens one for each advisory on a package in a
 * manifest. */
function alertEntry(item: unknown): Entry {
  const alert = record(item);
  const dependency = record(alert.dependency);
  const advisory = record(alert.security_advisory);
  const severity = words(advisory.severity);
  return {
    order: orderOf(severity),
    text: `${words(record(dependency.package).name)} in ${words(dependency.manifest_path)}: ${severity} ${words(advisory.ghsa_id)}`,
  };
}

/** A read's lines, the worst first so that cutting a long list never hides a
 * severe entry behind milder ones. An empty list is only what GitHub reported: it answers a
 * comparison with an empty list too when alerts are off, or when it doesn't
 * know one of the commits. */
function listed(label: string, entries: readonly Entry[]): string[] {
  if (entries.length === 0) {
    return [`  ${label}: GitHub reported none`];
  }
  const left = entries.length - MOST_SHOWN;
  return [
    `  ${label}: ${String(entries.length)}, which merge doesn't refuse`,
    // Sorting is stable, so GitHub's order holds within one severity.
    ...entries
      .toSorted((a, b) => a.order - b.order)
      .slice(0, MOST_SHOWN)
      .map(({ text }) => `    ${text}`),
    ...(left > 0 ? [`    and ${String(left)} more, not shown`] : []),
  ];
}

/** One read from the call to its lines, with any failure on the way turned
 * into the line that says so. */
async function guarded(
  label: string,
  read: () => Promise<string[]>,
): Promise<string[]> {
  try {
    return await read();
  } catch (error) {
    const why = oneLine(error instanceof Error ? error.message : String(error));
    return [`  ${label}: couldn't be read (${why})`];
  }
}

const ADDED = "vulnerable dependencies added";
const OPEN = "open Dependabot alerts";

/** The section's lines on Dependabot. `base` and `head` are the commits the
 * pull request is judged between; `repository` is "owner/name". */
export async function dependabotLines(
  ctx: Context,
  repository: string,
  base: string,
  head: string,
  cwd: string,
): Promise<string[]> {
  const both = await Promise.all([
    guarded(ADDED, async () => {
      const compare = `repos/${repository}/dependency-graph/compare/${base}...${head}`;
      const changes = itemsOf(await ask(ctx, compare, cwd)).map(addedEntry);
      return listed(
        ADDED,
        changes.filter((entry) => entry !== undefined),
      );
    }),
    guarded(OPEN, async () => {
      const alerts = `repos/${repository}/dependabot/alerts?state=open&per_page=100`;
      const result = await ask(ctx, alerts, cwd);
      return result.code !== 0 && ALERTS_OFF.test(result.stderr)
        ? [`  ${OPEN}: off for this repository`]
        : listed(OPEN, itemsOf(result).map(alertEntry));
    }),
  ]);
  return both.flat();
}
