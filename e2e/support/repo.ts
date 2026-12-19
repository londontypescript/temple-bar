// A git repo for the e2e tests to work in, made through run() so that a git
// that hangs is stopped and named like any other command.

import assert from "node:assert/strict";

import { describe, run } from "./run.ts";

/** Makes `dir`, an existing folder, a repo on `main` that commits as a known
 * identity.
 *
 * Signing and every other machine-level setting are left to the suite's own
 * isolation (scripts/isolate-git-config.ts, loaded by `pnpm test`). A run
 * without it fails here at once, instead of hanging later on a signing
 * prompt. */
export async function initRepo(dir: string): Promise<void> {
  assert.equal(
    process.env.GIT_CONFIG_NOSYSTEM,
    "1",
    "git config is not isolated: run the suite with `pnpm test` (node --import ./scripts/isolate-git-config.ts --test)",
  );
  for (const args of [
    ["init", "--initial-branch=main"],
    ["config", "user.email", "test@example.com"],
    ["config", "user.name", "Test"],
  ]) {
    const git = await run("git", args, { cwd: dir, env: process.env });
    assert.equal(git.code, 0, describe(git));
  }
}
