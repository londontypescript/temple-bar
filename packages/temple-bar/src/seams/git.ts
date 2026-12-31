// The only place that shells out to `git`. Domain code never imports
// node:child_process directly, so tests can fake this seam instead of
// touching a real repository.
//
// Every command started here reads the objects that are really stored, never
// what a local replacement ref (`git replace`) shows in their place.
// Replacement refs aren't pushed with a branch, so a check that followed one
// could pass content that differs from what GitHub gets.
//
// The boundary: this covers the Git commands temple-bar starts, in the
// repository they run in. Git drops the setting when it goes into a submodule,
// so a submodule's own replacement refs still count there. Git started by
// `gh`, by a package manager or by the project's own scripts isn't covered.
// The hook shims (hooks/shims.ts) call Git themselves too, but only for paths
// and ref names: they read no objects.

import { runCommand } from "./exec.ts";

export interface GitResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export interface GitSeam {
  /** Runs `git <args>` in `cwd`, writing `input` to its stdin when given
   * (for `update-ref --stdin` and `hash-object --stdin`). Never throws,
   * including on a non-zero exit. */
  run(args: readonly string[], cwd: string, input?: string): Promise<GitResult>;
}

const NO_REPLACE_OBJECTS = "GIT_NO_REPLACE_OBJECTS";

/** A copy of `env` that makes Git ignore replacement refs. Windows ignores
 * case in environment names, so an inherited spelling in another case is
 * left out there and everywhere: otherwise the child would be handed two
 * values for one variable. */
function withoutReplacementRefs(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const inherited = Object.entries(env).filter(
    ([name]) => name.toUpperCase() !== NO_REPLACE_OBJECTS,
  );
  return { ...Object.fromEntries(inherited), [NO_REPLACE_OBJECTS]: "1" };
}

export function createGitSeam(env: NodeJS.ProcessEnv = process.env): GitSeam {
  return {
    async run(args, cwd, input) {
      const gitEnv = withoutReplacementRefs(env);
      const outcome = await runCommand(
        "git",
        args,
        input === undefined
          ? { cwd, env: gitEnv }
          : { cwd, env: gitEnv, input },
      );
      return {
        code: outcome.code,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
      };
    },
  };
}
