// The changes one yes makes on GitHub, run in order. The first that fails
// stops the rest, and its message says what was done and how to do the
// rest by hand.

import type { Context } from "../context.ts";
import type { RulesetBody } from "./github-ruleset.ts";
import { ghError } from "./protection-items.ts";

/** Which change a step makes, so the verdict knows what was offered and
 * not made. */
export type StepId = "main" | "judge" | "codeql" | "rules" | "squash";

/** What one change on GitHub came to: a ruleset created (its name, quoted),
 * something else done (what to tell the user, possibly nothing), or an
 * error. */
export type StepResult =
  | { readonly kind: "created"; readonly name: string }
  | { readonly kind: "done"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

/** One change on GitHub: how to make it by hand, and the call that makes
 * it. */
export interface Step {
  readonly id: StepId;
  readonly manual: string;
  readonly run: () => Promise<StepResult>;
}

export function fromStep(step: {
  readonly ok: boolean;
  readonly message: string;
}): StepResult {
  return step.ok
    ? { kind: "done", message: step.message }
    : { kind: "failed", message: step.message };
}

export function joined(lines: readonly (string | undefined)[]): string {
  return lines.filter((line) => line !== undefined && line !== "").join("\n");
}

export function createStep(
  ctx: Context,
  repoRoot: string,
  id: StepId,
  path: string,
  body: RulesetBody,
  manual: string,
): Step {
  return {
    id,
    manual,
    run: async () => {
      const result = await ctx.gh.run(
        ["api", "--method", "POST", path, "--input", "-"],
        repoRoot,
        JSON.stringify(body),
      );
      return result.code === 0
        ? { kind: "created", name: `"${body.name}"` }
        : {
            kind: "failed",
            message: `creating "${body.name}" failed:\n${ghError(result)}`,
          };
    },
  };
}

export interface StepsRun {
  /** What setup did, to print when the steps succeed. */
  readonly said: string;
  readonly done: ReadonlySet<StepId>;
  /** The step that failed, and the whole message about it. */
  readonly failure?: { readonly id: StepId; readonly text: string };
}

function capitalised(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
}

export async function runSteps(steps: readonly Step[]): Promise<StepsRun> {
  const created: string[] = [];
  const said: string[] = [];
  const done = new Set<StepId>();
  for (const [index, step] of steps.entries()) {
    const result = await step.run();
    if (result.kind === "failed") {
      const rest = steps
        .slice(index)
        .map((left) => left.manual)
        .join("\nThen:\n");
      return {
        said: "",
        done,
        failure: {
          id: step.id,
          text: joined([
            created.length === 0
              ? capitalised(result.message)
              : `Created ${created.join(" and ")}, but ${result.message}`,
            ...said,
            `To do the rest yourself:\n${rest}`,
          ]),
        },
      };
    }
    done.add(step.id);
    if (result.kind === "created") {
      created.push(result.name);
    } else {
      said.push(result.message);
    }
  }
  return {
    said: joined([
      created.length === 0
        ? undefined
        : `Created the ${created.join(" and ")} ruleset${created.length > 1 ? "s" : ""} on GitHub.`,
      ...said,
    ]),
    done,
  };
}
