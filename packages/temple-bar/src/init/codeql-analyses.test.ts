// Each language's CodeQL status, and the reads behind it: the newest
// analysis per category, an analysis error, a newer failed run (by when its
// latest attempt started), runs under way, forks' runs ignored, and lists
// that may be incomplete.

import assert from "node:assert/strict";
import test from "node:test";

import {
  isCovered,
  languageStatus,
  readAnalyses,
  readCodeQlRuns,
  type Analysis,
  type CodeQlRuns,
} from "./codeql-analyses.ts";
import { createFakeContext, createFakeGh } from "../testing/fakes.ts";
import { run } from "./testing/github-world-presets.ts";
import { failure, ok } from "./testing/github-world.ts";
import type { GhResult } from "../seams/gh.ts";

const origin = { owner: "acme", repo: "widgets" };
const at = (iso: string) => Date.parse(iso);

function analysis(category: string, iso: string, error = ""): Analysis {
  return { category, error, createdAt: at(iso) };
}

function completed(conclusion: string, iso: string): CodeQlRuns {
  return { newestCompleted: { conclusion, startedAt: at(iso), url: "u" } };
}

void test("coverage counts each of a language's names as that language", () => {
  for (const name of ["javascript", "typescript", "javascript-typescript"]) {
    assert.ok(isCovered([name], "javascript-typescript"));
  }
  for (const name of ["java", "kotlin", "java-kotlin"]) {
    assert.ok(isCovered([name], "java-kotlin"));
  }
  for (const name of ["c", "cpp", "c-cpp"]) {
    assert.ok(isCovered([name], "c-cpp"));
  }
  assert.ok(!isCovered(["java"], "javascript-typescript"));
  assert.ok(isCovered(["actions"], "actions"));
  assert.ok(!isCovered(["javascript"], "actions"));
  assert.ok(!isCovered([], "javascript-typescript"));
});

void test("the newest analysis for a language decides it, found under any of its categories", () => {
  const analyses = [
    analysis("/language:typescript", "2026-11-20T10:00:00Z", "boom"),
    analysis("/language:javascript-typescript", "2026-11-21T10:00:00Z"),
  ];
  assert.deepEqual(
    languageStatus("javascript-typescript", true, analyses, {}),
    { kind: "analysed" },
  );
  const newerError = [
    analysis("/language:javascript-typescript", "2026-11-20T10:00:00Z"),
    analysis("/language:javascript", "2026-11-21T10:00:00Z", "boom"),
  ];
  assert.deepEqual(
    languageStatus("javascript-typescript", true, newerError, {}),
    { kind: "failed-analysis", error: "boom" },
  );
  assert.deepEqual(
    languageStatus("actions", true, newerError, {}),
    { kind: "none" },
    "another language's analyses don't count",
  );
});

void test("a language with no analysis is none; one not covered is not covered, whatever its analyses", () => {
  assert.deepEqual(languageStatus("actions", true, [], {}), { kind: "none" });
  assert.deepEqual(
    languageStatus(
      "actions",
      false,
      [analysis("/language:actions", "2026-11-20T10:00:00Z")],
      {},
    ),
    { kind: "not-covered" },
  );
});

void test("an older success never hides a newer failed run", () => {
  const good = [analysis("/language:actions", "2026-11-20T10:00:00Z")];
  const status = languageStatus(
    "actions",
    true,
    good,
    completed("failure", "2026-11-21T10:00:00Z"),
  );
  assert.equal(status.kind, "failed-run");
  assert.deepEqual(
    languageStatus(
      "actions",
      true,
      good,
      completed("failure", "2026-11-19T10:00:00Z"),
    ),
    { kind: "analysed" },
    "a failed run before the good analysis is behind it",
  );
  for (const conclusion of ["success", "neutral", "skipped"]) {
    assert.deepEqual(
      languageStatus(
        "actions",
        true,
        good,
        completed(conclusion, "2026-11-21T10:00:00Z"),
      ),
      { kind: "analysed" },
    );
  }
});

void test("a failed run with no analysis at all is a failure, not none", () => {
  assert.equal(
    languageStatus(
      "actions",
      true,
      [],
      completed("cancelled", "2026-11-21T10:00:00Z"),
    ).kind,
    "failed-run",
  );
});

function runsContext(...replies: GhResult[]) {
  const gh = createFakeGh(() => replies.shift() ?? failure("no more replies"));
  return { gh, ctx: createFakeContext({ gh }) };
}

const CODEQL = {
  workflows: [{ id: 5, path: "dynamic/github-code-scanning/codeql" }],
};

void test("runs come from CodeQL's own workflow on the branch: forks' runs ignored, a rerun dated by its latest attempt", async () => {
  const first = run(1, "completed", "success", "2026-11-20T09:00:00Z");
  // A rerun keeps its first created_at; run_started_at is the latest attempt.
  const rerun = {
    ...run(2, "completed", "failure", "2026-11-19T09:00:00Z"),
    run_started_at: "2026-11-21T09:00:00Z",
  };
  const fork = run(
    3,
    "completed",
    "failure",
    "2026-11-22T09:00:00Z",
    "someone/widgets",
  );
  const going = run(
    4,
    "in_progress",
    null,
    "2026-11-22T10:00:00Z",
    "Acme/Widgets",
  );
  const { gh, ctx } = runsContext(
    ok(CODEQL),
    ok({ workflow_runs: [first, rerun, fork, going] }),
  );
  const read = await readCodeQlRuns(
    ctx,
    "/repo",
    origin,
    "main",
    "acme/widgets",
  );
  assert.deepEqual(read, {
    ok: true,
    value: {
      underWay: going.html_url,
      newestCompleted: {
        conclusion: "failure",
        startedAt: at("2026-11-21T09:00:00Z"),
        url: rerun.html_url,
      },
    },
  });
  assert.deepEqual(
    gh.calls.map((call) => call.args[1]),
    [
      "repos/acme/widgets/actions/workflows?per_page=100",
      "repos/acme/widgets/actions/workflows/5/runs?branch=main&per_page=100",
    ],
  );
});

void test("no CodeQL workflow means CodeQL has never run, unless the workflow list is a full page", async () => {
  const none = runsContext(
    ok({ workflows: [{ id: 1, path: ".github/workflows/ci.yml" }] }),
  );
  assert.deepEqual(
    await readCodeQlRuns(none.ctx, "/repo", origin, "main", "acme/widgets"),
    {
      ok: true,
      value: {},
    },
  );
  const full = runsContext(
    ok({
      workflows: Array.from({ length: 100 }, (_, id) => ({
        id,
        path: `w${String(id)}.yml`,
      })),
    }),
  );
  const read = await readCodeQlRuns(
    full.ctx,
    "/repo",
    origin,
    "main",
    "acme/widgets",
  );
  assert.equal(read.ok, false);
  assert.match(
    read.item.text,
    /GitHub listed 100 workflows, the most one read returns/,
  );
});

void test('a full page of runs with none of this repository\'s completed is unreadable, never "no failure"', async () => {
  const forks = Array.from({ length: 100 }, (_, id) =>
    run(id, "completed", "success", "2026-11-20T09:00:00Z", "fork/widgets"),
  );
  const { ctx } = runsContext(ok(CODEQL), ok({ workflow_runs: forks }));
  const read = await readCodeQlRuns(
    ctx,
    "/repo",
    origin,
    "main",
    "acme/widgets",
  );
  assert.equal(read.ok, false);
  assert.match(read.item.text, /^Couldn't read CodeQL's runs from GitHub/);
});

void test("a run deleted with its fork has no head repository and isn't this repository's", async () => {
  const orphan = { ...run(1, "completed", "failure"), head_repository: null };
  const { ctx } = runsContext(ok(CODEQL), ok({ workflow_runs: [orphan] }));
  assert.deepEqual(
    await readCodeQlRuns(ctx, "/repo", origin, "main", "acme/widgets"),
    {
      ok: true,
      value: {},
    },
  );
});

void test("runs or workflows that can't be read, or come back in another shape, are failures", async () => {
  for (const replies of [
    [failure("gh: Forbidden (HTTP 403)")],
    [ok({})],
    [ok({ workflows: [{ path: "dynamic/github-code-scanning/codeql" }] })],
    [ok(CODEQL), failure("gh: Server Error (HTTP 500)")],
    [ok(CODEQL), ok({ workflow_runs: [{ status: "completed" }] })],
    [ok(CODEQL), ok({})],
  ]) {
    const { ctx } = runsContext(...replies);
    const read = await readCodeQlRuns(
      ctx,
      "/repo",
      origin,
      "main",
      "acme/widgets",
    );
    assert.equal(read.ok, false, JSON.stringify(replies));
  }
});

void test("analyses: newest first by query, GitHub's 404 is none, anything else odd is a failure", async () => {
  const good = {
    category: "/language:actions",
    error: "",
    created_at: "2026-11-20T10:00:00Z",
  };
  const replies: GhResult[] = [
    ok([good]),
    failure("gh: no analysis found (HTTP 404)"),
    failure("gh: Forbidden (HTTP 403)"),
    ok({}),
    ok([{ ...good, created_at: "yesterday" }]),
    ok([{ category: "/language:actions", created_at: good.created_at }]),
  ];
  const { gh, ctx } = runsContext(...replies);
  assert.deepEqual(await readAnalyses(ctx, "/repo", origin, "main"), {
    ok: true,
    value: [
      {
        category: "/language:actions",
        error: "",
        createdAt: at(good.created_at),
      },
    ],
  });
  assert.equal(
    gh.calls[0]?.args[1],
    "repos/acme/widgets/code-scanning/analyses?ref=refs%2Fheads%2Fmain&tool_name=CodeQL&sort=created&direction=desc&per_page=100",
  );
  assert.deepEqual(await readAnalyses(ctx, "/repo", origin, "main"), {
    ok: true,
    value: [],
  });
  for (let index = 0; index < 4; index += 1) {
    const read = await readAnalyses(ctx, "/repo", origin, "main");
    assert.equal(read.ok, false);
    assert.match(read.item.text, /^Couldn't read CodeQL's state from GitHub/);
  }
});

void test("only GitHub's own no-analysis 404 means none: another failure that mentions 404 is a failure", async () => {
  for (const stderr of [
    "gh: Server Error (HTTP 500): upstream answered 404",
    "gh: Not Found (HTTP 404)",
    "gh: no analysis found (HTTP 403)",
    "gh: Server Error (HTTP 500): upstream said gh: no analysis found (HTTP 404) earlier",
  ]) {
    const { ctx } = runsContext(failure(stderr));
    const read = await readAnalyses(ctx, "/repo", origin, "main");
    assert.equal(read.ok, false, stderr);
  }
});

void test("a workflow entry without a path or id, or a finished run without its latest attempt's start, is a failure", async () => {
  const startless = { ...run(1, "completed", "failure"), run_started_at: null };
  for (const replies of [
    [ok({ workflows: [{ id: 1 }] })],
    [ok(CODEQL), ok({ workflow_runs: [startless] })],
    [ok(CODEQL), ok({ workflow_runs: [{ ...run(2), status: "mystery" }] })],
    [ok({ workflows: [{}] })],
  ]) {
    const { ctx } = runsContext(...replies);
    const read = await readCodeQlRuns(
      ctx,
      "/repo",
      origin,
      "main",
      "acme/widgets",
    );
    assert.equal(read.ok, false, JSON.stringify(replies));
  }
});

void test("a fork's run, however odd, decides nothing and fails nothing", async () => {
  const fork = {
    ...run(3, "mystery", "failure", "2026-11-22T09:00:00Z", "fork/widgets"),
    run_started_at: null,
  };
  const { ctx } = runsContext(
    ok(CODEQL),
    ok({ workflow_runs: [run(1), fork] }),
  );
  const read = await readCodeQlRuns(
    ctx,
    "/repo",
    origin,
    "main",
    "acme/widgets",
  );
  assert.equal(read.ok && read.value.newestCompleted?.conclusion, "success");
});

void test("runs are this repository's by its name as GitHub gives it now, so a rename doesn't make them a fork's", async () => {
  const renamed = run(
    2,
    "completed",
    "failure",
    "2026-11-21T09:00:00Z",
    "acme/gadgets",
  );
  const { ctx } = runsContext(ok(CODEQL), ok({ workflow_runs: [renamed] }));
  const read = await readCodeQlRuns(
    ctx,
    "/repo",
    origin,
    "main",
    "acme/gadgets",
  );
  assert.equal(read.ok && read.value.newestCompleted?.conclusion, "failure");
});
