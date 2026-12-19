// A fake api.github.com for the gate, which reads the repository's rules with
// Node's own `fetch` from an address fixed in its code. There is no setting to
// point it elsewhere, in this release or the published ones the upgrade tests
// run, so a preload passed in NODE_OPTIONS replaces `fetch` in every Node
// process, as the fake `gh` does (fake-gh.ts).
//
// Nothing sent to api.github.com gets through: a read with no answer here
// throws, which fails the gate, so a new one is noticed. Any other address
// goes to the real `fetch`. Each path asked for is logged, never the headers,
// which hold the token.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { MAIN_RULES } from "./fake-gh.ts";

const REPO = "/repos/acme/widgets";

// A public repository whose rules are the ones setup creates, with none of
// setup's workflows on its default branch yet.
const ANSWERS: readonly {
  readonly read: string;
  readonly status: number;
  readonly body: string;
}[] = [
  {
    read: REPO,
    status: 200,
    body: '{"private":false,"default_branch":"main"}',
  },
  { read: `${REPO}/rules/branches/main`, status: 200, body: MAIN_RULES },
  ...["judge", "gate", "pr-title"].map((name) => ({
    read: `${REPO}/contents/.github/workflows/temple-bar-${name}.yml?ref=main`,
    status: 404,
    body: "{}",
  })),
];

/** What one gate asks GitHub, in order. */
export const GATE_READS: readonly string[] = ANSWERS.map(({ read }) => read);

const PRELOAD = `"use strict";
const { appendFileSync } = require("node:fs");
const realFetch = globalThis.fetch;
const answers = ${JSON.stringify(ANSWERS)};
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.hostname !== "api.github.com") return realFetch(input, init);
  const read = url.pathname + url.search;
  if (process.env.FAKE_GITHUB_LOG) appendFileSync(process.env.FAKE_GITHUB_LOG, read + "\\n");
  if (process.env.FAKE_GITHUB_FETCH === "outage") return new Response("", { status: 503 });
  const answer = answers.find((known) => known.read === read);
  if (answer === undefined) throw new Error("fake GitHub: unexpected read: " + read);
  return new Response(answer.body, { status: answer.status });
};
`;

/** Adds the fake to `env`, writing it under `workDir`. */
export function withFakeGithubFetch(
  workDir: string,
  env: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const preload = path.join(workDir, "fake-github-fetch.cjs");
  writeFileSync(preload, PRELOAD);
  return {
    ...env,
    // Set here even when unused, so neither is ever inherited.
    FAKE_GITHUB_FETCH: "",
    FAKE_GITHUB_LOG: "",
    // Forward slashes: see fake-gh.ts.
    NODE_OPTIONS:
      `${env.NODE_OPTIONS ?? ""} --require "${preload.replaceAll("\\", "/")}"`.trim(),
  };
}

/** `env` for one command whose reads are logged to `log`, a new file. During
 * an `outage` GitHub answers every read with a 503. */
export function loggingReads(
  env: NodeJS.ProcessEnv,
  log: string,
  outage: boolean,
): NodeJS.ProcessEnv {
  return {
    ...env,
    FAKE_GITHUB_FETCH: outage ? "outage" : "",
    FAKE_GITHUB_LOG: log,
  };
}

/** The paths a command asked GitHub for, in order. */
export function readsIn(log: string): string[] {
  return existsSync(log)
    ? readFileSync(log, "utf8").split("\n").filter(Boolean)
    : [];
}
