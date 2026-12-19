// `temple-bar judge`: fails a pull request that changes the checks which
// judge it. It runs in the judge workflow (see workflow.ts), which GitHub
// takes from the default branch, so a pull request can't change the judge by
// editing it. It reads the base branch's tip and the pull request's head
// through the API, as two whole trees, and never runs either.
//
//   0  the pull request leaves the checks alone
//   1  it changes them, or GitHub couldn't be read (the judge fails closed)
//   2  no pull request to judge: a usage mistake
//
// Outside Actions a maintainer can ask about any pull request with --pr.
// Inside them, each failure is also one error annotation, so GitHub shows
// the reason without anyone opening the job log.

import { randomUUID } from "node:crypto";

import { formatAnnotation } from "../annotation.ts";
import type { Context } from "../context.ts";
import type { CommandEntry } from "../registry.ts";
import { checkOrigin } from "../init/requirements.ts";
import type { CatalogCounts } from "./catalog.ts";
import {
  ASK_FOR_ADMIN_MERGE,
  catalogOnlyChange,
  findCheckChanges,
} from "./changes.ts";
import { GUARDED_CHECKS } from "./guarded-checks.ts";
import { readFixedChanges } from "./github-changes.ts";
import type { PullRequestRef } from "./github.ts";
import { pinBumpDisclosure } from "./pin-bump.ts";

const DEFAULT_API = "https://api.github.com";

function tokenFrom(ctx: Context): string | undefined {
  for (const value of [ctx.env.GH_TOKEN, ctx.env.GITHUB_TOKEN]) {
    if (value !== undefined && value !== "") {
      return value;
    }
  }
  return undefined;
}

/** The text without the token. Node quotes a token it can't send as a header
 * in its error, sometimes without the spaces or line break around it, so
 * only what lies between them is looked for. */
function withoutToken(ctx: Context, text: string): string {
  const token = tokenFrom(ctx)?.trim();
  // Replacing an empty string would put the stars between all characters.
  return token === undefined || token === ""
    ? text
    : text.replaceAll(token, "***");
}

function parsePrFlag(args: readonly string[]): number | string | undefined {
  if (args.length === 0) {
    return undefined;
  }
  const [flag, value, ...rest] = args;
  if (flag !== "--pr" || rest.length > 0) {
    return `unknown argument: ${args.join(" ")}`;
  }
  if (value === undefined || !/^[1-9]\d*$/.test(value)) {
    return "--pr needs a pull request number";
  }
  return Number(value);
}

/** The pull request number from the event GitHub Actions hands the job. */
async function prFromEvent(ctx: Context): Promise<number | undefined> {
  const eventPath = ctx.env.GITHUB_EVENT_PATH;
  if (eventPath === undefined || eventPath === "") {
    return undefined;
  }
  const raw = await ctx.fs.readText(eventPath);
  let event: unknown;
  try {
    event = JSON.parse(raw ?? "");
  } catch {
    return undefined;
  }
  const pr =
    typeof event === "object" && event !== null && "pull_request" in event
      ? event.pull_request
      : undefined;
  const number =
    typeof pr === "object" && pr !== null && "number" in pr
      ? pr.number
      : undefined;
  return typeof number === "number" ? number : undefined;
}

async function repoFrom(
  ctx: Context,
): Promise<{ owner: string; repo: string } | undefined> {
  const [owner, repo, ...rest] = (ctx.env.GITHUB_REPOSITORY ?? "").split("/");
  if (owner && repo && rest.length === 0) {
    return { owner, repo };
  }
  const origin = await checkOrigin(ctx, ctx.cwd);
  return origin.state === "ok" ? origin.origin : undefined;
}

const NO_PULL_REQUEST =
  "judge: no pull request to judge. In GitHub Actions it runs on a " +
  "pull_request_target event; elsewhere pass --pr <number>.\n";

const NEEDS_TOKEN =
  "judge: GitHub Actions gave the judge no token to read the pull request " +
  "with. Add this to the judge step:\n" +
  "  env:\n" +
  "    GH_TOKEN: ${{ github.token }}\n";

/** What the maintainer and the agent read when the judge fails. It says what
 * the pull request touched and who decides, in the same words merge uses
 * when it refuses such a change. `alsoChanges` is empty unless the pull
 * request moves the pinned temple-bar version (see pin-bump.ts). */
function formatCheckChanges(
  findings: readonly string[],
  alsoChanges: string,
  baseRef: string,
): string {
  return (
    "judge: this pull request changes the checks that judge it:\n" +
    findings.map((line) => `  ${line}\n`).join("") +
    alsoChanges +
    "Its own CI can't vouch for a change to that CI, so the maintainer " +
    `decides. ${ASK_FOR_ADMIN_MERGE} Keep a change like this in a pull ` +
    "request of its own, with other work in another one.\n" +
    // The judge compares with the base branch as it is now, so a branch
    // that is behind shows that branch's newer changes as its own.
    `If the branch is behind ${baseRef}, bring it up to date first: ` +
    `${baseRef}'s newer changes show up here as if this pull request ` +
    "undid them.\n"
  );
}

const counted = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

/** What a pass says the pull request did to the checks: nothing, or only
 * the root workspace file's catalog, which is logged as such so the
 * record shows each catalog-only change the judge let through. */
function whatItDoes(catalog: CatalogCounts | undefined): string {
  if (catalog === undefined) {
    return "leaves the checks alone";
  }
  const parts = [
    ...(catalog.changed > 0
      ? [counted(catalog.changed, "version changed", "versions changed")]
      : []),
    ...(catalog.added > 0
      ? [counted(catalog.added, "entry added", "entries added")]
      : []),
  ];
  return `changes only pnpm-workspace.yaml's catalog (${parts.join(", ")}) and otherwise leaves the checks alone`;
}

/** Each kind of failure has a title of its own, so a change that waits for
 * the maintainer never looks like a judge that is broken. */
const TITLES = {
  referred: "Judge refers this change to the maintainer",
  operational: "Judge could not do its work",
  usage: "Judge was started the wrong way",
} as const;

/** GitHub shows this many characters of an annotation and drops the rest
 * without a word, so a longer one is cut here, where it can say so. */
const ANNOTATION_LIMIT = 4096;
const CUT_NOTE = " … (more in the job log)";

function shorten(text: string): string {
  if (text.length <= ANNOTATION_LIMIT) {
    return text;
  }
  return (
    text
      .slice(0, ANNOTATION_LIMIT - CUT_NOTE.length)
      // The first half of a character the cut went through, such as an emoji.
      .replace(/[\uD800-\uDBFF]$/, "") + CUT_NOTE
  );
}

function annotate(
  ctx: Context,
  kind: keyof typeof TITLES,
  summary: string,
): void {
  ctx.stderr.write(formatAnnotation("error", TITLES[kind], shorten(summary)));
}

/** The text as it is, but never obeyed. GitHub runs a line of output that
 * starts with `::` or holds `##[` as a command, and a pull request chooses
 * its file names, line breaks included: one could hide this job's output or
 * raise annotations of its own. The word that turns commands back on is
 * random, so no file name can hold it. */
function withCommandsOff(text: string): string {
  if (!/::|##\[/.test(text)) {
    return text;
  }
  const resume = randomUUID();
  return `::stop-commands::${resume}\n${text}::${resume}::\n`;
}

/** Writes a failure's full text, after its annotation when in Actions. Both
 * go to the same stream, annotation first: GitHub reads the two streams in
 * no fixed order, and would skip an annotation it met with commands off. */
function reportFailure(
  ctx: Context,
  kind: keyof typeof TITLES,
  log: string,
  summary = log.replace(/^judge: /, "").trimEnd(),
): void {
  if (ctx.env.GITHUB_ACTIONS !== "true") {
    ctx.stderr.write(log);
    return;
  }
  annotate(ctx, kind, summary);
  ctx.stderr.write(withCommandsOff(log));
}

/** The refusal in short. The findings come last because a long annotation
 * is cut off at the end. */
function summariseCheckChanges(findings: readonly string[]): string {
  return [
    "This pull request changes the checks that judge it, so the maintainer " +
      "decides. The job log says what to do next.",
    ...findings,
  ].join("\n");
}

async function judgePullRequest(
  args: readonly string[],
  ctx: Context,
): Promise<number> {
  const flag = parsePrFlag(args);
  if (typeof flag === "string") {
    reportFailure(ctx, "usage", `judge: ${flag}\n`);
    return 2;
  }
  const number = flag ?? (await prFromEvent(ctx));
  const repo = await repoFrom(ctx);
  if (number === undefined || repo === undefined) {
    reportFailure(ctx, "usage", NO_PULL_REQUEST);
    return 2;
  }
  const token = tokenFrom(ctx);
  if (token === undefined && ctx.env.GITHUB_ACTIONS === "true") {
    reportFailure(ctx, "operational", NEEDS_TOKEN);
    return 1;
  }
  const api = ctx.env.GITHUB_API_URL;
  const pr: PullRequestRef = {
    // GitHub Enterprise Server sets its own API address; an empty value
    // means the same as none.
    api: api === undefined || api === "" ? DEFAULT_API : api,
    ...repo,
    number,
    token,
  };

  const cantRead = (reason: string): number => {
    reportFailure(
      ctx,
      "operational",
      `judge: could not read pull request #${String(number)} from GitHub: ${withoutToken(ctx, reason)}. ` +
        "The judge doesn't pass what it hasn't read: run the job again once " +
        "GitHub answers.\n",
    );
    return 1;
  };

  const read = await readFixedChanges(ctx, pr);
  if (!read.ok) {
    return cantRead(read.reason);
  }
  const { baseRef, baseSha, headSha, changes, paths } = read.value;
  const findings = findCheckChanges(changes);

  if (findings.length > 0) {
    reportFailure(
      ctx,
      "referred",
      formatCheckChanges(findings, pinBumpDisclosure(changes, paths), baseRef),
      summariseCheckChanges(findings),
    );
    return 1;
  }
  ctx.stdout.write(
    `judge: pull request #${String(number)} ${whatItDoes(catalogOnlyChange(changes))} ` +
      `(its head ${headSha.slice(0, 7)} compared with ${baseRef} at ${baseSha.slice(0, 7)}).\n`,
  );
  return 0;
}

/** An error nothing below expects, such as an event file that can't be read,
 * still ends the run the way it always has, with Node printing it. In
 * Actions it is annotated first, like every other failure. */
async function runJudge(
  args: readonly string[],
  ctx: Context,
): Promise<number> {
  try {
    return await judgePullRequest(args, ctx);
  } catch (error) {
    if (ctx.env.GITHUB_ACTIONS === "true") {
      const reason = error instanceof Error ? error.message : String(error);
      const summary = `the judge stopped on an unexpected error: ${reason}`;
      annotate(ctx, "operational", withoutToken(ctx, summary));
    }
    throw error;
  }
}

export const judgeCommand: CommandEntry = {
  name: "judge",
  summary: "Fail a pull request that changes the checks which judge it.",
  args: "[--pr <number>]",
  details:
    "Reads the base branch's tip and the pull request's head from GitHub " +
    "as two whole trees, without checking out or running any of their " +
    `code, and fails when the head changes ${GUARDED_CHECKS}. ` +
    "A change to the root pnpm-workspace.yaml that only changes versions " +
    "in its default catalog, or adds entries there, passes, under the " +
    "catalog grammar of ADR 0015. " +
    "Setup's judge workflow runs it on every pull request. When the pull " +
    "request moves the pinned temple-bar version, the refusal also lists " +
    "every other path it changes, so the maintainer sees what rides along.\n\n" +
    "Options:\n" +
    "  --pr <number>  The pull request to judge. In GitHub Actions it comes\n" +
    "                 from the event, and the repository from\n" +
    "                 GITHUB_REPOSITORY; elsewhere from origin.",
  run: runJudge,
};
