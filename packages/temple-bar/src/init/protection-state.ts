// One read of everything setup's protection depends on. A run takes it
// twice with this one function: the planning read decides what to offer,
// and the verification read, taken after the question and every change, is
// the only source of the verdict (protection-verdict.ts). Nothing read
// before the question decides "finished" or "pending".
//
// A read that fails, or answers in a shape setup doesn't know, is never
// taken as empty: its item goes on the list and whatever depends on it is
// left unknown. Only the named "not found" answers and an empty repository
// mean absent. The branch's files are read at one commit, so the tree and
// the workflow reads describe the same thing.

import type { Context } from "../context.ts";
import {
  isEffectiveRuleList,
  type EffectiveRule,
} from "../gate/ruleset-compare.ts";
import {
  readAnalyses,
  readCodeQlRuns,
  type Analysis,
  type CodeQlRuns,
} from "./codeql-analyses.ts";
import {
  detectLanguages,
  isEmptyRepository,
  readBranchFiles,
  readLanguageList,
  type MainLanguages,
} from "./codeql-languages.ts";
import { readDefaultSetup, type DefaultSetup } from "./code-scanning.ts";
import {
  MAIN_RULESET_NAME,
  listRulesets,
  mainRulesetId,
  type RulesetSummary,
} from "./github-ruleset.ts";
import { readJudgeRuleset, type JudgeRuleset } from "./judge-bypass.ts";
import { JUDGE_RULESET_NAME } from "./judge-ruleset.ts";
import {
  couldntRead,
  fullPage,
  PAGE,
  repoPath,
  unexpectedReply,
  type Item,
  type Read,
} from "./protection-items.ts";
import { readSquashDefaults, type SquashDefaults } from "./repo-settings.ts";
import {
  SETUP_WORKFLOWS,
  workflowOnDefaultBranch,
  type WorkflowRead,
} from "./required-checks.ts";
import type { GithubOrigin } from "./requirements.ts";
import { field, readJson, readRuleset } from "./ruleset-update.ts";

interface RepositoryFacts {
  readonly private: boolean;
  readonly defaultBranch: string;
  /** GitHub says the signed-in user administers the repository. */
  readonly admin: boolean;
  /** Its name as GitHub gives it now, which a rename changes. */
  readonly fullName: string;
}

export interface ProtectionState {
  /** Every read that failed, as the verdict lists it. */
  readonly items: readonly Item[];
  readonly listing: readonly RulesetSummary[];
  readonly repository?: RepositoryFacts | undefined;
  readonly squash: SquashDefaults;
  /** The judge, gate and title workflows at the tip, by path: undefined
   * when the tip couldn't be read. */
  readonly workflows?: Readonly<Record<string, WorkflowRead>> | undefined;
  readonly languages?: MainLanguages | undefined;
  readonly defaultSetup?: DefaultSetup | undefined;
  readonly analyses?: readonly Analysis[] | undefined;
  readonly runs?: CodeQlRuns | undefined;
  /** The judge's ruleset (id, bypass list, name, enforcement), when it is
   * listed and could be read. */
  readonly judge?: ({ readonly id: number } & JudgeRuleset) | undefined;
  /** Setup's own `main` ruleset, when it is listed and could be read. */
  readonly mainRuleset?:
    | {
        readonly id: number;
        readonly rules: readonly EffectiveRule[];
        readonly enforcement: unknown;
      }
    | undefined;
  readonly effective?: readonly EffectiveRule[] | undefined;
}

/** Without the ruleset listing nothing else is read: its error, for the
 * caller to word as a planning or a verification read. */
export type StateRead =
  | { readonly ok: true; readonly state: ProtectionState }
  | { readonly ok: false; readonly listingError: string };

/** The default branch's tip, or "empty" for a repository with no commits. */
async function readTip(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  branch: string,
): Promise<Read<string>> {
  const what = "the default branch's tip";
  const path = `${repoPath(origin)}/git/ref/heads/${encodeURIComponent(branch)}`;
  const read = await readJson(ctx, repoRoot, path);
  if (!read.ok) {
    return isEmptyRepository(read.error)
      ? { ok: true, value: "" }
      : { ok: false, item: { row: "N1", text: couldntRead(what, read.error) } };
  }
  const sha = field(field(read.value, "object"), "sha");
  return typeof sha === "string" && sha !== ""
    ? { ok: true, value: sha }
    : {
        ok: false,
        item: { row: "N2", text: couldntRead(what, unexpectedReply(path)) },
      };
}

async function readRepository(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
): Promise<Read<RepositoryFacts>> {
  const path = repoPath(origin);
  const read = await readJson(ctx, repoRoot, path);
  if (!read.ok) {
    return {
      ok: false,
      item: { row: "N1", text: couldntRead("the repository", read.error) },
    };
  }
  const isPrivate = field(read.value, "private");
  const branch = field(read.value, "default_branch");
  const fullName = field(read.value, "full_name");
  const admin = field(field(read.value, "permissions"), "admin");
  return typeof isPrivate === "boolean" &&
    typeof branch === "string" &&
    typeof fullName === "string"
    ? {
        ok: true,
        value: {
          private: isPrivate,
          defaultBranch: branch,
          admin: admin === true,
          fullName,
        },
      }
    : {
        ok: false,
        item: {
          row: "N2",
          text: couldntRead("the repository", unexpectedReply(path)),
        },
      };
}

async function readEffectiveRules(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  branch: string,
): Promise<Read<EffectiveRule[]>> {
  const what = "the rules on the default branch";
  const path = `${repoPath(origin)}/rules/branches/${encodeURIComponent(branch)}?per_page=${String(PAGE)}`;
  const read = await readJson(ctx, repoRoot, path);
  if (!read.ok) {
    return {
      ok: false,
      item: { row: "N1", text: couldntRead(what, read.error) },
    };
  }
  if (!isEffectiveRuleList(read.value)) {
    return {
      ok: false,
      item: { row: "N2", text: couldntRead(what, unexpectedReply(path)) },
    };
  }
  const cut = fullPage("rules", read.value.length);
  return cut === undefined
    ? { ok: true, value: read.value }
    : { ok: false, item: { row: "N19", text: couldntRead(what, cut) } };
}

/** The three workflows at `sha`; all absent in an empty repository. */
async function readWorkflows(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  sha: string,
  items: Item[],
): Promise<Record<string, WorkflowRead>> {
  const reads: Record<string, WorkflowRead> = {};
  for (const path of SETUP_WORKFLOWS) {
    reads[path] =
      sha === ""
        ? { kind: "missing" }
        : await workflowOnDefaultBranch(ctx, repoRoot, origin, path, sha);
  }
  // Only the verification read's failures are ever shown, and by then setup
  // may have changed what it couldn't read, so it says only that it can't
  // tell.
  const failed = Object.entries(reads).flatMap(([path, read]) =>
    read.kind === "unreadable" ? [[path, `${path}: ${read.reason}`]] : [],
  );
  if (failed.length > 0) {
    const [paths, reasons] = [failed.map(([p]) => p), failed.map(([, r]) => r)];
    items.push({
      row: "N1",
      text: couldntRead(paths.join(" and "), reasons.join("\n")),
    });
  }
  return reads;
}

/** The verification read's wording for a CodeQL read that failed: by then
 * setup may have changed CodeQL, so it says only that setup can't tell. */
function cantTellCodeQl(reason: string): string {
  return couldntRead("CodeQL's state", reason);
}

/** Keeps a read's value, or records its item and gives undefined. */
function kept<T>(read: Read<T>, items: Item[]): T | undefined {
  if (read.ok) {
    return read.value;
  }
  items.push(read.item);
  return undefined;
}

/** The branch's languages, known only when every read they rest on
 * worked: a guess from part of them could miss a language. */
async function readLanguages(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  sha: string,
  workflows: Readonly<Record<string, WorkflowRead>>,
  items: Item[],
): Promise<MainLanguages | undefined> {
  const list = kept(await readLanguageList(ctx, repoRoot, origin), items);
  const files =
    sha === ""
      ? { paths: [], truncated: false }
      : kept(await readBranchFiles(ctx, repoRoot, origin, sha), items);
  const reads = Object.values(workflows);
  if (
    list === undefined ||
    files === undefined ||
    reads.some((read) => read.kind === "unreadable")
  ) {
    return undefined;
  }
  return detectLanguages({
    workflowPresent: reads.some((read) => read.kind === "present"),
    languages: list,
    files,
  });
}

export async function readProtectionState(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
): Promise<StateRead> {
  const listing = await listRulesets(
    ctx,
    repoRoot,
    `${repoPath(origin)}/rulesets`,
  );
  // Without the listing, setup can't tell what exists, so it asks nothing
  // and changes nothing.
  if (!listing.ok) {
    return { ok: false, listingError: listing.error };
  }
  const items: Item[] = [];
  const repository = kept(await readRepository(ctx, repoRoot, origin), items);
  const squash = await readSquashDefaults(ctx, repoRoot, origin);
  if (squash.kind === "unreadable") {
    items.push({ row: "N15", text: squash.message });
  }
  const onBranch =
    repository === undefined
      ? {}
      : await readBranch(ctx, repoRoot, origin, repository, items);
  return {
    ok: true,
    state: {
      items,
      listing: listing.rulesets,
      repository,
      squash,
      ...onBranch,
      ...(await readRulesets(ctx, repoRoot, origin, listing.rulesets, items)),
    },
  };
}

/** Everything read from the default branch, once its name is known. */
async function readBranch(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  repository: RepositoryFacts,
  items: Item[],
): Promise<Partial<ProtectionState>> {
  const branch = repository.defaultBranch;
  const sha = kept(await readTip(ctx, repoRoot, origin, branch), items);
  const workflows =
    sha === undefined
      ? undefined
      : await readWorkflows(ctx, repoRoot, origin, sha, items);
  const languages =
    sha === undefined || workflows === undefined
      ? undefined
      : await readLanguages(ctx, repoRoot, origin, sha, workflows, items);
  return {
    workflows,
    languages,
    defaultSetup: kept(
      await readDefaultSetup(ctx, repoRoot, origin, cantTellCodeQl),
      items,
    ),
    analyses: kept(
      await readAnalyses(ctx, repoRoot, origin, branch, cantTellCodeQl),
      items,
    ),
    runs: kept(
      await readCodeQlRuns(ctx, repoRoot, origin, branch, repository.fullName),
      items,
    ),
    effective: kept(
      await readEffectiveRules(ctx, repoRoot, origin, branch),
      items,
    ),
  };
}

/** The judge's ruleset and setup's own, each when listed. */
async function readRulesets(
  ctx: Context,
  repoRoot: string,
  origin: GithubOrigin,
  listing: readonly RulesetSummary[],
  items: Item[],
): Promise<Pick<ProtectionState, "judge" | "mainRuleset">> {
  const found: {
    -readonly [K in "judge" | "mainRuleset"]?: ProtectionState[K];
  } = {};
  const listPath = `${repoPath(origin)}/rulesets`;
  const judge = listing.find((entry) => entry.name === JUDGE_RULESET_NAME);
  if (judge !== undefined && typeof judge.id !== "number") {
    items.push({
      row: "N2",
      text: couldntRead("the judge's ruleset", unexpectedReply(listPath)),
    });
  } else if (judge !== undefined && typeof judge.id === "number") {
    const read = kept(
      await readJudgeRuleset(ctx, repoRoot, origin, judge.id),
      items,
    );
    found.judge = read === undefined ? undefined : { id: judge.id, ...read };
  }
  // Setup's own ruleset listed without an id can't be read, and a weak
  // CodeQL entry in it would go unseen.
  if (
    listing.some(
      (entry) =>
        entry.name === MAIN_RULESET_NAME && typeof entry.id !== "number",
    )
  ) {
    items.push({
      row: "N2",
      text: couldntRead("setup's `main` ruleset", unexpectedReply(listPath)),
    });
  }
  const mainId = mainRulesetId(listing);
  if (mainId !== undefined) {
    const read = await readRuleset(ctx, repoRoot, origin, mainId);
    if (read.ok) {
      found.mainRuleset = {
        id: mainId,
        rules: read.rules,
        enforcement: read.enforcement,
      };
    } else {
      items.push({
        row: read.error.startsWith("unexpected reply from") ? "N2" : "N1",
        text: couldntRead("setup's `main` ruleset", read.error),
      });
    }
  }
  return found;
}
