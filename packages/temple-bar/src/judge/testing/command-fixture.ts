// Shared by the tests of the judge command: a run as GitHub Actions starts
// it, and what a failed one reports.

import assert from "node:assert/strict";

import {
  createFakeContext,
  createFakeFs,
  createFakeWriter,
  type FakeHttp,
} from "../../testing/fakes.ts";

const EVENT = "/runner/event.json";

/** A judge job in GitHub Actions for pull request #7, with a token, and the
 * writers that catch its output. */
export function actionsContext(http: FakeHttp) {
  const stdout = createFakeWriter();
  const stderr = createFakeWriter();
  const ctx = createFakeContext({
    http,
    stdout,
    stderr,
    fs: createFakeFs({
      [EVENT]: JSON.stringify({ pull_request: { number: 7 } }),
    }),
    env: {
      GITHUB_ACTIONS: "true",
      GITHUB_REPOSITORY: "acme/widgets",
      GITHUB_EVENT_PATH: EVENT,
      GH_TOKEN: "t0ken",
    },
  });
  return { ctx, stdout, stderr };
}

const ANNOTATION = /^::error title=([^:,]+)::([^\r\n]*)\n/;

/** The one error annotation a failed run in Actions prints, as GitHub shows
 * it, and the rest of the log without it. */
export function reported(stderr: ReturnType<typeof createFakeWriter>) {
  const output = stderr.lines.join("");
  const [line = "", title, data] = ANNOTATION.exec(output) ?? [];
  assert.ok(
    title !== undefined && data !== undefined,
    `no annotation: ${output}`,
  );
  const annotations = output
    .split(/\r\n|\r|\n/)
    .filter((text) => /^\s*::error\b/.test(text));
  assert.equal(annotations.length, 1, "one annotation only");
  const message = data
    .replaceAll("%0D", "\r")
    .replaceAll("%0A", "\n")
    .replaceAll("%25", "%");
  return { title, message, log: output.slice(line.length) };
}

export const REFERRED = "Judge refers this change to the maintainer";
export const OPERATIONAL = "Judge could not do its work";
export const USAGE = "Judge was started the wrong way";
