// A stateful fake GitHub for setup's protection tests: one repository
// (acme/widgets), its rulesets, the rules they make effective, the files at
// the default branch's tip, CodeQL's default setup, analyses and runs, the
// squash merge defaults and Dependabot alerts. Writes change it as GitHub
// does: a POST adds a ruleset, a PUT replaces only the fields it sends, a
// PATCH sets default setup or the squash defaults. Every call is recorded, so
// a test asserts the exact writes and their absence; a call it doesn't model
// throws, so a test can't pass by reading something setup shouldn't. Excluded
// from the build (tsconfig.build.json excludes src/**/testing/**).

import type { GhResult } from "../../seams/gh.ts";
import type { FakeGh } from "../../testing/fakes.ts";
import type { RulesetRule } from "../github-ruleset.ts";
import {
  effectiveRules,
  full,
  summary,
  type WorldRuleset,
} from "./rulesets-world.ts";

export interface WorldRun {
  status: string;
  conclusion: string | null;
  created_at: string;
  run_started_at: string;
  html_url: string;
  head_repository: { full_name: string } | null;
}

export interface WorldAnalysis {
  category: string;
  error: string;
  created_at: string;
}

export interface GithubWorld {
  /** The repository's name as GitHub gives it now. */
  fullName: string;
  private: boolean;
  defaultBranch: string;
  admin: boolean;
  squash: { title: string; message: string };
  dependabotAlerts: boolean;
  /** The tip's sha; "" for a repository with no commits. */
  sha: string;
  files: string[];
  truncated: boolean;
  languages: Record<string, number>;
  defaultSetup: { state: string; languages: string[] };
  analyses: WorldAnalysis[];
  /** CodeQL's workflow id; undefined while CodeQL has never run. */
  codeQlWorkflowId?: number | undefined;
  /** How many other workflows the list holds. */
  otherWorkflows: number;
  runs: WorldRun[];
  rulesets: WorldRuleset[];
  /** Rules the organisation adds to the effective rules. */
  orgRules: RulesetRule[];
  nextRulesetId: number;
  /** The run id a PATCH to default setup names. */
  patchRunId: number;
}

export const REPO = "repos/acme/widgets";
/** The path of setup's one GraphQL read, as `gh api` takes it. */
export const GRAPHQL = "graphql";

export const ok = (body: unknown = {}): GhResult => ({
  code: 0,
  stdout: JSON.stringify(body),
  stderr: "",
  notFound: false,
});

export const failure = (stderr: string): GhResult => ({
  code: 1,
  stdout: "",
  stderr,
  notFound: false,
});

export const NOT_FOUND = failure("gh: Not Found (HTTP 404)");

/** The names GitHub's default setup PATCH accepts, in the order its 422 lists
 * them (recorded by the live trial). */
const PATCH_LANGUAGES = [
  "actions",
  "c-cpp",
  "csharp",
  "go",
  "java-kotlin",
  "javascript-typescript",
  "python",
  "ruby",
  "swift",
];

/** A call as the world sees it. */
export interface WorldCall {
  readonly method: string;
  /** The API path without its query; GRAPHQL for the GraphQL read, whose
   * `input` is gh's own arguments. */
  readonly path: string;
  readonly query: string;
  readonly input: unknown;
}

export interface WorldHooks {
  /** Answers before the world does: a failure, a malformed body, or a write
   * GitHub accepts without applying. */
  readonly override?: (
    call: WorldCall,
    world: GithubWorld,
  ) => GhResult | undefined;
}

function parsed(input: string | undefined): unknown {
  return input === undefined ? undefined : (JSON.parse(input) as unknown);
}

function asCall(
  args: readonly string[],
  input?: string,
): WorldCall | undefined {
  // Setup's reads of who owns a repository name the host straight after the
  // path, and aren't this world's to answer. Its read of the one branch it
  // records as the default names the host too, and this world answers it.
  const ownerRead =
    args[2] === "--hostname" && args[1]?.includes("/git/ref/") !== true;
  if (args[0] !== "api" || ownerRead) {
    return undefined;
  }
  const method = args.includes("--method")
    ? (args[args.indexOf("--method") + 1] ?? "GET")
    : "GET";
  // A read, though gh sends it as a POST: tests count POSTs as changes.
  if (args[1] === "graphql") {
    return { method: "GET", path: GRAPHQL, query: "", input: args };
  }
  const target = args.find((arg) => arg.startsWith("repos/"));
  if (target === undefined) {
    return undefined;
  }
  const [path = "", query = ""] = target.split("?");
  return { method, path, query, input: parsed(input) };
}

function tree(world: GithubWorld) {
  const dirs = new Set(
    world.files.flatMap((file) =>
      file
        .split("/")
        .slice(0, -1)
        .map((_, index, parts) => parts.slice(0, index + 1).join("/")),
    ),
  );
  return {
    sha: world.sha,
    tree: [
      ...[...dirs].map((path) => ({ path, type: "tree" })),
      ...world.files.map((path) => ({ path, type: "blob" })),
    ],
    truncated: world.truncated,
  };
}

function read(world: GithubWorld, call: WorldCall): GhResult | undefined {
  if (call.path === GRAPHQL) {
    return graphql(world, call);
  }
  const rest = call.path === REPO ? "" : call.path.slice(REPO.length);
  const branch = encodeURIComponent(world.defaultBranch);
  if (rest === "") {
    return ok({
      full_name: world.fullName,
      private: world.private,
      default_branch: world.defaultBranch,
      permissions: { admin: world.admin, push: true, pull: true },
      squash_merge_commit_title: world.squash.title,
      squash_merge_commit_message: world.squash.message,
    });
  }
  if (rest === "/rulesets") {
    return ok(world.rulesets.map(summary));
  }
  const ruleset = /^\/rulesets\/(\d+)$/.exec(rest);
  if (ruleset !== null) {
    const found = world.rulesets.find(
      (entry) => String(entry.id) === ruleset[1],
    );
    return found === undefined ? NOT_FOUND : ok(full(found));
  }
  if (rest.startsWith("/git/ref/heads/")) {
    if (world.sha === "") {
      return failure("gh: Git Repository is empty. (HTTP 409)");
    }
    return rest === `/git/ref/heads/${branch}`
      ? ok({
          ref: `refs/heads/${world.defaultBranch}`,
          object: { sha: world.sha },
        })
      : NOT_FOUND;
  }
  if (rest.startsWith("/contents/")) {
    // Setup asks gh for the entry's type alone (`--jq`): a file, or a
    // folder when the path holds other files.
    const file = rest.slice("/contents/".length);
    const folder = world.files.some((path) => path.startsWith(`${file}/`));
    const type = world.files.includes(file) ? "file" : folder ? "dir" : "";
    return call.query === `ref=${world.sha}` && type !== ""
      ? { code: 0, stdout: `${type}\n`, stderr: "", notFound: false }
      : NOT_FOUND;
  }
  if (rest === "/languages") {
    return ok(world.languages);
  }
  if (rest === `/git/trees/${world.sha}`) {
    return ok(tree(world));
  }
  if (rest === "/code-scanning/default-setup") {
    return ok({ ...world.defaultSetup, query_suite: "default" });
  }
  if (rest === "/code-scanning/analyses") {
    return world.analyses.length === 0
      ? failure("gh: no analysis found (HTTP 404)")
      : ok(
          [...world.analyses]
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
            .map((analysis) => ({
              ...analysis,
              ref: `refs/heads/${world.defaultBranch}`,
              analysis_key: "dynamic/github-code-scanning/codeql:analyze",
              tool: { name: "CodeQL" },
            })),
        );
  }
  if (rest === "/actions/workflows") {
    const others = Array.from({ length: world.otherWorkflows }, (_, index) => ({
      id: 1000 + index,
      path: `.github/workflows/other-${String(index)}.yml`,
    }));
    const codeQl =
      world.codeQlWorkflowId === undefined
        ? []
        : [
            {
              id: world.codeQlWorkflowId,
              path: "dynamic/github-code-scanning/codeql",
            },
          ];
    const workflows = [...others, ...codeQl];
    return ok({ total_count: workflows.length, workflows });
  }
  if (rest === `/actions/workflows/${String(world.codeQlWorkflowId)}/runs`) {
    return call.query.includes(`branch=${branch}`)
      ? ok({ total_count: world.runs.length, workflow_runs: world.runs })
      : undefined;
  }
  if (rest === `/rules/branches/${branch}`) {
    return ok(effectiveRules(world));
  }
  return undefined;
}

/** The one GraphQL read setup makes: whether Dependabot alerts are on, and
 * what the reader may do here. */
function graphql(world: GithubWorld, call: WorldCall): GhResult | undefined {
  const sent = call.input as readonly string[];
  // Only `-f` sends text as it is: `-F` would send a repository named `123`
  // as a number, which GitHub refuses for a String.
  const asText = (field: string) => sent[sent.indexOf(field) - 1] === "-f";
  return asText("owner=acme") &&
    asText("name=widgets") &&
    sent.some((arg) =>
      arg.includes("{ hasVulnerabilityAlertsEnabled viewerPermission }"),
    )
    ? ok({
        data: {
          repository: {
            hasVulnerabilityAlertsEnabled: world.dependabotAlerts,
            viewerPermission: world.admin ? "ADMIN" : "READ",
          },
        },
      })
    : undefined;
}

function write(world: GithubWorld, call: WorldCall): GhResult | undefined {
  const rest = call.path.slice(REPO.length);
  const body = (call.input ?? {}) as Record<string, unknown>;
  if (call.method === "POST" && rest === "/rulesets") {
    const created = {
      ...(body as unknown as WorldRuleset),
      id: world.nextRulesetId,
    };
    world.nextRulesetId += 1;
    world.rulesets.push(created);
    return ok(created);
  }
  const ruleset = /^\/rulesets\/(\d+)$/.exec(rest);
  if (call.method === "PUT" && ruleset !== null) {
    const index = world.rulesets.findIndex(
      (entry) => String(entry.id) === ruleset[1],
    );
    const found = world.rulesets[index];
    if (found === undefined) {
      return NOT_FOUND;
    }
    world.rulesets[index] = { ...found, ...(body as Partial<WorldRuleset>) };
    return ok(world.rulesets[index]);
  }
  if (call.method === "PATCH" && rest === "/code-scanning/default-setup") {
    const languages = Array.isArray(body.languages)
      ? body.languages.map(String)
      : world.defaultSetup.languages;
    // GitHub's read lists `javascript` and `typescript`, but its PATCH
    // refuses them, as the live trial showed.
    const refused = languages.flatMap((name, index) =>
      PATCH_LANGUAGES.includes(name)
        ? []
        : [
            `Invalid property /languages/${String(index)}: \`${name}\` is not ` +
              `a possible value. Must be one of the following: ${PATCH_LANGUAGES.join(", ")}.`,
          ],
    );
    if (refused.length > 0) {
      return failure(
        `gh: Invalid request.\n\n${refused.join("\n")} (HTTP 422)`,
      );
    }
    world.defaultSetup = { state: String(body.state), languages };
    return ok({
      run_id: world.patchRunId,
      run_url: "https://api.github.com/run",
    });
  }
  if (call.method === "PUT" && rest === "/vulnerability-alerts") {
    // GitHub answers 204 with no body, whether or not they were already on.
    world.dependabotAlerts = true;
    return { code: 0, stdout: "", stderr: "", notFound: false };
  }
  if (call.method === "PATCH" && rest === "") {
    const {
      squash_merge_commit_title: title,
      squash_merge_commit_message: message,
    } = body;
    world.squash = {
      title: typeof title === "string" ? title : world.squash.title,
      message: typeof message === "string" ? message : world.squash.message,
    };
    return ok({});
  }
  return undefined;
}

/** The world's answer, or undefined for a call outside the GitHub API this
 * world models (auth, gh's version, the owner checks). */
export function worldAnswer(
  world: GithubWorld,
  args: readonly string[],
  input?: string,
  hooks: WorldHooks = {},
): GhResult | undefined {
  const call = asCall(args, input);
  if (!call?.path.startsWith(REPO) && call?.path !== GRAPHQL) {
    return undefined;
  }
  const answer =
    hooks.override?.(call, world) ??
    (call.method === "GET" ? read(world, call) : write(world, call));
  if (answer === undefined) {
    throw new Error(`the world doesn't model: ${args.join(" ")}`);
  }
  return answer;
}

/** A gh seam over the world; anything else goes to `fallback`, or throws. */
export function worldGh(
  world: GithubWorld,
  hooks: WorldHooks = {},
  fallback?: (args: readonly string[]) => GhResult,
): FakeGh {
  const calls: FakeGh["calls"] = [];
  return {
    calls,
    run(args, cwd, input) {
      calls.push(input === undefined ? { args, cwd } : { args, cwd, input });
      const answer = worldAnswer(world, args, input, hooks);
      if (answer !== undefined) {
        return Promise.resolve(answer);
      }
      if (fallback === undefined) {
        throw new Error(`the world doesn't model: ${args.join(" ")}`);
      }
      return Promise.resolve(fallback(args));
    },
  };
}
