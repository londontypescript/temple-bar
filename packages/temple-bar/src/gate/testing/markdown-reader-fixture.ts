// Runs both Markdown checks over one document, so a case can state everything
// they find in it: every local target with its line, and every undefined label
// with its line and column. For tests only.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { createFakeContext, createFakeWriter } from "../../testing/fakes.ts";
import { extractLocalTargets } from "../links-parse.ts";
import { MARKDOWN_INTEGRITY_CONFIG } from "../markdown.ts";
import { runMarkdownlint } from "../markdownlint-run.ts";

const LABEL_FINDING =
  /^README\.md:(\d+:\d+) .*Missing link or image reference definition: "([^"]*)"/;

/** What the label check prints for one document, one finding per line. */
export async function labelOutput(content: string): Promise<string[]> {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-md-reader-"));
  const stderr = createFakeWriter();
  try {
    writeFileSync(path.join(dir, "README.md"), content);
    const code = await runMarkdownlint(
      createFakeContext({ cwd: dir, stderr }),
      ["README.md"],
      MARKDOWN_INTEGRITY_CONFIG,
    );
    const lines = stderr.lines.join("").split("\n").filter(Boolean);
    assert.equal(code, lines.length === 0 ? 0 : 1, lines.join("\n"));
    return lines;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Targets as "line target" and undefined labels as "line:column label". */
export async function read(
  content: string,
): Promise<{ targets: string[]; labels: string[] }> {
  return {
    targets: extractLocalTargets(content).map(
      ({ line, target }) => `${String(line)} ${target}`,
    ),
    labels: (await labelOutput(content)).map((line) => {
      const match = LABEL_FINDING.exec(line);
      return match === null ? line : `${match[1] ?? ""} ${match[2] ?? ""}`;
    }),
  };
}
