// The checks the gate builds on npm packages: knip, and the Markdown label
// check on micromark. They are the exact versions temple-bar itself depends on
// (pinned by its lockfile), never a copy the project happens to have
// installed. So every project on the same temple-bar runs the same checks, and
// a project can't swap in an older or patched tool.
//
// They sit behind one small interface, the way git and the filesystem sit
// behind seams, so unit tests hand the gate fakes instead of running the
// real tools; the end-to-end tests run the real ones.

import path from "node:path";
import { fileURLToPath } from "node:url";

import type { Context } from "../context.ts";
import { runKnip, type KnipResult } from "./unused-run.ts";
import { runReferenceLabels } from "./reference-labels-run.ts";

export interface GateTools {
  /** Runs knip in ctx.cwd. Returns its exit code, independently verified
   * comment-only evidence and, when its evidence is complete, the file of
   * every finding. Native diagnostics are streamed without replacing
   * project preprocessors. */
  readonly knip: (ctx: Context, args: readonly string[]) => Promise<KnipResult>;
  /** Checks that the reference labels in `files` (relative to ctx.cwd) are
   * defined. Project style settings and inline directives cannot change it.
   * Resolves 0 clean, 1 undefined labels, 2 couldn't run. */
  readonly referenceLabels: (
    ctx: Context,
    files: readonly string[],
  ) => Promise<number>;
}

/** knip's command-line entry point, inside the copy temple-bar depends on.
 * knip doesn't export its bin, so it is found from the package's main
 * module, which lives in dist/ next to bin/. */
export function knipBinPath(): string {
  const main = fileURLToPath(import.meta.resolve("knip"));
  return path.join(path.dirname(main), "..", "bin", "knip.js");
}

export function createRealGateTools(): GateTools {
  return {
    knip(ctx, args) {
      return runKnip(ctx, args, knipBinPath());
    },
    referenceLabels: runReferenceLabels,
  };
}
