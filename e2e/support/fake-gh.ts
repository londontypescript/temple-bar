// A fake `gh` on PATH, so `temple-bar init` runs end to end without GitHub.
//
// The gh seam starts `gh` directly, without a shell, and on Windows that
// only finds a real `.exe`, never a script shim. So the fake is a copy of
// this Node binary named `gh` (`gh.exe` on Windows), plus a preload script
// passed in NODE_OPTIONS that answers in its place. Every Node process in
// the test loads the preload, so it only acts when the running binary is
// named `gh`. The same mechanism on every OS, so all three test the same
// thing.

import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

// Answers as a signed-in `gh` for a new organisation repository after
// setup's first run: public, holding only a README, with setup's `main`
// ruleset (the rules GitHub enforces are its rules) and squash merge
// defaults already in place, none of setup's workflows on the default
// branch yet, and CodeQL's default setup configured with no languages and
// never run, as phase P found GitHub starts a new organisation repository,
// and Dependabot alerts on.
// The upgrade tests run older published versions through it first, so it
// also answers the paths they read (no query, no `ref`). Node resolves the
// first argument to an absolute path (it takes it for a script), so only
// its basename is the subcommand.
export const MAIN_RULES = JSON.stringify([
  { type: "deletion" },
  { type: "non_fast_forward" },
  {
    type: "pull_request",
    parameters: {
      required_approving_review_count: 0,
      dismiss_stale_reviews_on_push: false,
      require_code_owner_review: false,
      require_last_push_approval: false,
      required_review_thread_resolution: false,
      allowed_merge_methods: ["squash"],
    },
  },
  { type: "required_linear_history" },
  { type: "required_signatures" },
]);

const PRELOAD = `"use strict";
const path = require("node:path");
if (path.basename(process.execPath).replace(/\\.exe$/i, "") === "gh") {
  const args = [path.basename(process.argv[1] || ""), ...process.argv.slice(2)];
  const repo = "repos/acme/widgets";
  const sha = "c0ffee1";
  const answers = {
    [repo]: {"full_name":"acme/widgets","private":false,"visibility":"public","default_branch":"main","owner":{"login":"acme","type":"Organization"},"permissions":{"admin":true},"squash_merge_commit_title":"PR_TITLE","squash_merge_commit_message":"PR_BODY"},
    [repo + "/rulesets?per_page=100"]: [{"id":1,"target":"branch","name":"main: pull requests only","enforcement":"active"}],
    [repo + "/rulesets"]: [{"id":1,"target":"branch","name":"main: pull requests only","enforcement":"active"}],
    [repo + "/rulesets/1"]: {"id":1,"name":"main: pull requests only","target":"branch","enforcement":"active","bypass_actors":[],"rules":${MAIN_RULES}},
    [repo + "/rules/branches/main?per_page=100"]: ${MAIN_RULES},
    [repo + "/rules/branches/main"]: ${MAIN_RULES},
    [repo + "/git/ref/heads/main"]: {"ref":"refs/heads/main","object":{"sha":sha}},
    [repo + "/git/trees/" + sha + "?recursive=1"]: {"tree":[{"path":"README.md","type":"blob"}],"truncated":false},
    [repo + "/languages"]: {},
    [repo + "/code-scanning/default-setup"]: {"state":"configured","languages":[]},
    [repo + "/actions/workflows?per_page=100"]: {"total_count":0,"workflows":[]},
  };
  if (args[0] === "auth") {
    process.exit(0);
  }
  if (args[0] === "api" && args[1] === "graphql" && ["owner=acme", "name=widgets"].every((field) => args[args.indexOf(field) - 1] === "-f")) {
    process.stdout.write(JSON.stringify({"data":{"repository":{"hasVulnerabilityAlertsEnabled":true,"viewerPermission":"ADMIN"}}}));
    process.exit(0);
  }
  if (args[0] === "api" && Object.hasOwn(answers, args[1])) {
    process.stdout.write(JSON.stringify(answers[args[1]]));
    process.exit(0);
  }
  if (args[0] === "api" && /^repos\\/acme\\/widgets\\/contents\\/\\.github\\/workflows\\/temple-bar-(judge|gate|pr-title)\\.yml(\\?ref=c0ffee1)?$/.test(String(args[1]))) {
    process.stderr.write("gh: Not Found (HTTP 404)\\n");
    process.exit(1);
  }
  if (args[0] === "api" && String(args[1]).startsWith(repo + "/code-scanning/analyses?")) {
    process.stderr.write("gh: no analysis found (HTTP 404)\\n");
    process.exit(1);
  }
  process.stderr.write("fake gh: unexpected call: " + JSON.stringify(args) + "\\n");
  process.exit(1);
}
`;

/** Creates the fake under `workDir`; returns env to run commands with. */
export function createFakeGh(
  workDir: string,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const binDir = path.join(workDir, "fake-gh-bin");
  mkdirSync(binDir, { recursive: true });
  const exe = process.platform === "win32" ? "gh.exe" : "gh";
  copyFileSync(process.execPath, path.join(binDir, exe));
  const preload = path.join(workDir, "fake-gh-preload.cjs");
  writeFileSync(preload, PRELOAD);

  const pathKey =
    Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  return {
    ...env,
    [pathKey]: `${binDir}${path.delimiter}${env[pathKey] ?? ""}`,
    // Published versions up to 0.4.0, which the upgrade tests run through
    // this fake, also ask real git about origin's HEAD, which it can't
    // answer. An SSH connection has no time limit of its own, so git may only
    // reach repositories on this machine, and fails at once for any other,
    // even on one with working GitHub credentials.
    GIT_ALLOW_PROTOCOL: "file",
    GIT_SSH_COMMAND: "false",
    // NODE_OPTIONS reads a backslash inside quotes as an escape, which would
    // eat every separator in a Windows path; Node takes forward slashes.
    NODE_OPTIONS:
      `${env.NODE_OPTIONS ?? ""} --require "${preload.replaceAll("\\", "/")}"`.trim(),
  };
}
