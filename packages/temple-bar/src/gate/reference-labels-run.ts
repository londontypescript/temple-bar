// Reports every explicit reference label without a definition. It is the one
// Markdown rule that holds for every project; style belongs to the project's
// own scripts. So the rule is fixed: project Markdown configuration and lint
// comments are never read.
import { readFile } from "node:fs/promises";
import path from "node:path";

import type { Context } from "../context.ts";
import { readMarkdown } from "./links-parse.ts";
import type { UndefinedLabel } from "./undefined-labels.ts";

const RULE =
  "temple-bar-reference-labels Explicit reference labels must be defined";

function formatFinding(file: string, label: UndefinedLabel): string {
  const place = `${file}:${String(label.line)}:${String(label.column)}`;
  const name = label.name.replace(/[\t\n\r ]+/g, " ");
  // A reference can wrap. Its first line is enough to find it.
  const context = label.text.split(/[\r\n]/, 1)[0] ?? "";
  return `${place} ${RULE} [Missing link or image reference definition: "${name}"] [Context: "${context}"]`;
}

/** Checks Git-listed files, relative to ctx.cwd.
 * Resolves 0 clean, 1 undefined labels, 2 couldn't run. */
export async function runReferenceLabels(
  ctx: Context,
  files: readonly string[],
): Promise<number> {
  const findings: string[] = [];
  try {
    for (const file of files) {
      const markdown = await readFile(path.join(ctx.cwd, file), "utf8");
      const labels = readMarkdown(markdown).undefinedLabels.sort(
        (a, b) => a.line - b.line,
      );
      for (const label of labels) {
        findings.push(formatFinding(file, label));
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.stderr.write(
      `gate: the Markdown label check could not run: ${message}\n`,
    );
    return 2;
  }
  for (const finding of findings) {
    ctx.stderr.write(`${finding}\n`);
  }
  return findings.length === 0 ? 0 : 1;
}
