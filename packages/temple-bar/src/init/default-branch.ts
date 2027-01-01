// Records which branch is origin's default, so the hooks protect that one.
// They read it from `refs/remotes/origin/HEAD` (hooks/protected-branch.ts). A
// clone records it, but an origin added by hand or by `gh repo create`
// doesn't, and a default renamed on GitHub leaves the old one there: the
// hooks then protect `main` or the old branch, and the real default is left
// unguarded.
//
// The name comes from GitHub's API and is written locally, so this step opens
// no connection of Git's own: one over SSH has no time limit, and a stalled
// one would leave setup waiting for ever. It is optional, so nothing here
// stops setup: when the branch can't be recorded, whatever was recorded
// before stays, and the message names the branch the hooks protect, read back
// from Git rather than assumed.

import type { Context } from "../context.ts";
import {
  findProtectedBranch,
  upstreamRefFor,
} from "../hooks/protected-branch.ts";
import { isEmptyRepository } from "./codeql-languages.ts";
import { repoPath, unexpectedReply } from "./protection-items.ts";
import { readJson } from "./repo-owner.ts";
import { RERUN_INIT, type GithubOrigin } from "./requirements.ts";
import { field } from "./ruleset-update.ts";

const ORIGIN_HEAD_REF = "refs/remotes/origin/HEAD";

/** Where the default branch's name comes from. */
export type DefaultBranchSource =
  /** The read of the repository setup made before it wrote anything: the
   * name as GitHub's answer held it, unchecked. */
  | { readonly from: "plan"; readonly name: unknown }
  /** Setup has just pushed to the repository, and a first push can change
   * its default branch, so GitHub is asked again. */
  | { readonly from: "push" };

type Outcome =
  /** GitHub didn't answer, or not in a shape setup knows. */
  | { readonly kind: "unreadable"; readonly reason: string }
  /** The name isn't one the hooks can guard. It is never printed. */
  | { readonly kind: "unusable"; readonly reason: string }
  /** GitHub names the branch, but doesn't show it. */
  | { readonly kind: "unlisted"; readonly name: string }
  /** The branch's remote-tracking ref points at another ref. */
  | { readonly kind: "symbolic"; readonly name: string }
  /** Git was asked to record it, or failed at the check before that. Only
   * the read-back says which branch the hooks protect now. */
  | {
      readonly kind: "asked";
      readonly name: string;
      readonly gitError: string;
    };

type NameRead =
  | { readonly ok: true; readonly name: string }
  | { readonly ok: false; readonly outcome: Outcome };

/** Whitespace the way JavaScript counts it, a non-breaking space included:
 * the reference-transaction hook splits its input on it, so it would never
 * recognise a branch with one in its name. */
const WHITESPACE = /\s/;

/** Control characters, formatting characters (most are invisible, and some
 * reverse the text around them) and lone surrogates. Node won't start a
 * process with a NUL in an argument, encodeURIComponent throws on a lone
 * surrogate, and the rest can disguise what a terminal shows. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}]/u;

/** `HEAD`, or a name under `HEAD/`. Recording `HEAD` would point origin/HEAD
 * at itself, which Git accepts, and a ref under it can't exist beside it. In
 * any case, because Windows and macOS usually treat `head` as the same file. */
const HEAD_NAME = /^head(?:\/|$)/i;

/** The characters every shell, Windows' `cmd` included, takes as they are. */
const PLAIN_NAME = /^[A-Za-z0-9._/-]+$/;

/** Why the hooks can't guard a branch of this name, or undefined when they
 * can. Git is asked last, once the name is safe to hand to a process. */
async function nameProblem(
  ctx: Context,
  repoRoot: string,
  name: string,
): Promise<string | undefined> {
  if (WHITESPACE.test(name)) {
    return "it has a space in it";
  }
  if (HIDDEN.test(name)) {
    return "it has a hidden character in it";
  }
  if (HEAD_NAME.test(name)) {
    return "Git keeps that name for itself";
  }
  const checked = await ctx.git.run(
    ["check-ref-format", `refs/heads/${name}`],
    repoRoot,
  );
  return checked.code === 0
    ? undefined
    : "Git doesn't accept it as a branch name";
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] ?? "";
}

function unreadable(reason: string): Outcome {
  return { kind: "unreadable", reason };
}

/** The default branch's name, checked before anything uses it. */
async function readName(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  source: DefaultBranchSource,
): Promise<NameRead> {
  let name: unknown;
  if (source.from === "plan") {
    name = source.name;
  } else {
    const repository = await readJson(ctx, repoRoot, repoPath(origin));
    if (!repository.ok) {
      return { ok: false, outcome: unreadable(firstLine(repository.error)) };
    }
    name = field(repository.value, "default_branch");
  }
  if (typeof name !== "string" || name === "") {
    return { ok: false, outcome: unreadable("its answer named none") };
  }
  const reason = await nameProblem(ctx, repoRoot, name);
  return reason === undefined
    ? { ok: true, name }
    : { ok: false, outcome: { kind: "unusable", reason } };
}

/** Undefined when GitHub shows this exact branch, or why setup stops.
 * GitHub names a default branch even for a repository with no branches, and
 * can still name the old one just after a first push. A local copy of the
 * branch proves nothing: it can be left over from another origin. */
async function branchProblem(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  name: string,
): Promise<Outcome | undefined> {
  // Encoded whole: a name can hold `#` or `%`, and gh replaces `{branch}`
  // in a path with the branch that is checked out.
  const path = `${repoPath(origin)}/git/ref/heads/${encodeURIComponent(name)}`;
  const read = await readJson(ctx, repoRoot, path);
  if (read.ok) {
    return field(read.value, "ref") === `refs/heads/${name}`
      ? undefined
      : unreadable(unexpectedReply(path));
  }
  return /\bHTTP 404\b/.test(read.error) || isEmptyRepository(read.error)
    ? { kind: "unlisted", name }
    : unreadable(firstLine(read.error));
}

/** `git symbolic-ref --quiet`'s exit code for a ref that isn't symbolic, or
 * doesn't exist. Any other failure doesn't say which it is. */
const NOT_SYMBOLIC = 1;

/** Takes the branch from GitHub and asks Git to record it. Writes nothing
 * unless every step before the write succeeded. */
async function record(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  source: DefaultBranchSource,
): Promise<Outcome> {
  const read = await readName(ctx, repoRoot, origin, source);
  if (!read.ok) {
    return read.outcome;
  }
  const { name } = read;
  const problem = await branchProblem(ctx, repoRoot, origin, name);
  if (problem !== undefined) {
    return problem;
  }
  // Git follows a chain of symbolic refs to its end, so if this one is
  // symbolic too the hooks would protect whatever it points at.
  const tracking = upstreamRefFor(name);
  const symbolic = await ctx.git.run(
    ["symbolic-ref", "--quiet", tracking],
    repoRoot,
  );
  if (symbolic.code === 0) {
    return { kind: "symbolic", name };
  }
  if (symbolic.code !== NOT_SYMBOLIC) {
    return { kind: "asked", name, gitError: firstLine(symbolic.stderr) };
  }
  const written = await ctx.git.run(
    ["symbolic-ref", ORIGIN_HEAD_REF, tracking],
    repoRoot,
  );
  return { kind: "asked", name, gitError: firstLine(written.stderr) };
}

/** What origin/HEAD points at, exactly as Git gives it: only Git's own line
 * ending is removed. Empty when nothing is recorded. */
async function originHead(ctx: Context, repoRoot: string): Promise<string> {
  const args = ["symbolic-ref", "--quiet", ORIGIN_HEAD_REF];
  const read = await ctx.git.run(args, repoRoot);
  return read.code === 0 ? read.stdout.replace(/\r?\n$/, "") : "";
}

/** What to run so this clone has the branch. It names the branch, because a
 * plain `git fetch` in a clone of one branch doesn't bring another. The empty
 * refmap keeps the fetch to this one ref whatever the clone is configured
 * to fetch, as in ready/behind.ts, and `--no-prune` stops a configured prune
 * from deleting anything. Only a plain name goes into a command: no quoting
 * is right in every shell. */
function fetchStep(name: string): string {
  const tracking = upstreamRefFor(name);
  return PLAIN_NAME.test(name)
    ? "you run:\n  git fetch --no-prune --no-tags --refmap= origin " +
        `+refs/heads/${name}:${tracking}\n`
    : `you fetch that branch from origin into ${tracking}. Setup prints no ` +
        "command for it: no quoting of its name is right in every shell.\n";
}

/** What setup says about the outcome; undefined when nothing needs doing. */
async function explain(
  ctx: Context,
  repoRoot: string,
  outcome: Outcome,
): Promise<string | undefined> {
  const target = await originHead(ctx, repoRoot);
  const protects = await findProtectedBranch(ctx, repoRoot);
  // What is recorded may come from anywhere, so the same rule decides if it
  // can be printed. It is judged as recorded: `protects` has lost any
  // whitespace at its end, which the reference-transaction shim keeps.
  const recorded =
    target.trim() === upstreamRefFor(protects) ? target : protects;
  const shown =
    WHITESPACE.test(recorded) || HIDDEN.test(recorded)
      ? "a branch whose name has hidden characters in it"
      : protects;
  const nothing = `so setup recorded nothing and the hooks protect ${shown} as things stand.`;
  switch (outcome.kind) {
    case "unreadable":
      return (
        "Couldn't read the default branch from GitHub " +
        `(${outcome.reason || "no answer"}), ${nothing} Run ${RERUN_INIT} ` +
        "again once it can be read.\n"
      );
    case "unusable":
      return (
        "GitHub's default branch has a name the hooks can't guard " +
        `(${outcome.reason}), ${nothing} Run ${RERUN_INIT} again once the ` +
        "default branch has a name they can guard.\n"
      );
    case "unlisted":
      return (
        `GitHub names ${outcome.name} as the default branch but doesn't list ` +
        `it yet, ${nothing} Run ${RERUN_INIT} again once ${outcome.name} is ` +
        "on GitHub, or GitHub names another branch.\n"
      );
    case "symbolic":
      return (
        `GitHub names ${outcome.name} as the default branch, but here ` +
        `${upstreamRefFor(outcome.name)} is a symbolic ref, which the hooks ` +
        `would follow to another branch, ${nothing} Delete that symbolic ` +
        `ref, not the ref it points at, then run ${RERUN_INIT} again.\n`
      );
    case "asked": {
      const { name, gitError } = outcome;
      // The branch the hooks protect doesn't prove it was recorded: with
      // nothing recorded they fall back to `main`, which may be the name.
      if (target !== upstreamRefFor(name)) {
        return (
          `GitHub names ${name} as the default branch, but recording it ` +
          `didn't work (git: ${gitError || "no error"}). The hooks protect ` +
          `${shown} as things stand. Fix what git reports, then run ` +
          `${RERUN_INIT} again.\n`
        );
      }
      const fetched = await ctx.git.run(
        ["rev-parse", "--verify", "--quiet", upstreamRefFor(name)],
        repoRoot,
      );
      return fetched.code === 0
        ? undefined
        : `The hooks protect ${name}, the default branch GitHub names, but ` +
            "this clone hasn't fetched it, so they refuse every change to " +
            `your local ${name} until ${fetchStep(name)}`;
    }
  }
}

/** Records origin's default branch as GitHub gives it. Says nothing when it
 * is recorded and this clone has it; otherwise prints one message, which
 * never changes setup's exit code. */
export async function recordDefaultBranch(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  source: DefaultBranchSource,
): Promise<void> {
  const outcome = await record(ctx, repoRoot, origin, source);
  const message = await explain(ctx, repoRoot, outcome);
  if (message === undefined) {
    return;
  }
  // Said first, so nobody takes a message about the default branch for a
  // push that failed.
  const pushed = source.from === "push" ? "The push succeeded. " : "";
  ctx.stderr.write(`${pushed}${message}`);
}
