// Dependabot's part of "what you are approving", always through a whole
// merge: whatever GitHub answers, the pull request merges with exit code 0
// and only the section's lines differ. The answers are shaped as real GitHub
// gave them.

import assert from "node:assert/strict";
import test from "node:test";

import type { GhResult } from "../seams/gh.ts";
import { createMergeCommand } from "./command.ts";
import { BASE } from "./testing/default-world.ts";
import { defaultWorld, harness, HEAD, type World } from "./testing/world.ts";

const ESC = String.fromCodePoint(0x1b);
const RIGHT_TO_LEFT = String.fromCodePoint(0x202e);

const NONE_ADDED = "vulnerable dependencies added: GitHub reported none";
const NONE_OPEN = "open Dependabot alerts: GitHub reported none";

/** gh's answer when it succeeds: each page as JSON on its own line. */
function pages(...lists: unknown[]): GhResult {
  const stdout = lists.map((list) => `${JSON.stringify(list)}\n`).join("");
  return { code: 0, stdout, stderr: "", notFound: false };
}

/** gh's answer when GitHub refuses: the body, then the message and gh's own
 * advice about a scope, which real gh adds to both 403s below. */
function refused(message: string, before = ""): GhResult {
  return {
    code: 1,
    stdout: `${before}${JSON.stringify({ message, status: "403" })}`,
    stderr: `gh: ${message} (HTTP 403)\ngh: This API operation needs the "admin:repo_hook" scope. To request it, run:  gh auth refresh -h github.com -s admin:repo_hook\n`,
    notFound: false,
  };
}

const OFF = refused("Dependabot alerts are disabled for this repository.");
const NOT_ALLOWED = refused(
  "You are not authorized to perform this operation.",
);

function advisory(severity: string, id: string) {
  return { severity, advisory_ghsa_id: id, advisory_summary: "Bad" };
}

function change(
  name: string,
  version: string,
  vulnerabilities: unknown,
  overrides: object = {},
) {
  const manifest = "pnpm-lock.yaml";
  const common = { change_type: "added", ecosystem: "npm", manifest };
  return { ...common, name, version, vulnerabilities, ...overrides };
}

function alert(name: string, severity: string, id: string, manifest?: string) {
  return {
    number: 13,
    state: "open",
    dependency: {
      package: { ecosystem: "npm", name },
      manifest_path: manifest ?? "pnpm-lock.yaml",
    },
    security_advisory: { ghsa_id: id, severity },
  };
}

const LODASH = change("lodash", "4.17.15", [
  advisory("high", "GHSA-35jh-r3h4-6jhm"),
  advisory("moderate", "GHSA-29mw-wpgm-hmr9"),
]);
const LODASH_LINE =
  "  lodash 4.17.15 in pnpm-lock.yaml: high GHSA-35jh-r3h4-6jhm, moderate GHSA-29mw-wpgm-hmr9";
const MINIMATCH = alert("minimatch", "medium", "GHSA-p9q2-3w37-w9wr");
const MINIMATCH_LINE =
  "  minimatch in pnpm-lock.yaml: medium GHSA-p9q2-3w37-w9wr";

/** Merges with these answers and returns Dependabot's lines, having checked
 * that the merge landed whatever they were. */
async function merged(
  answers: Partial<Pick<World, "dependencyComparison" | "dependabotAlerts">>,
): Promise<string[]> {
  const h = harness({ ...defaultWorld(), ...answers });
  assert.equal(await createMergeCommand(h.deps).run(["7"], h.ctx), 0, h.err());
  assert.ok(h.ran("gh", "pr", "merge", "7"), "merged");
  assert.equal(h.err(), "");
  const lines = h
    .out()
    .split("\n")
    .map((line) => line.replace("merge:   ", ""));
  const from = lines.findIndex((line) => line.startsWith("dependencies:"));
  const to = lines.findIndex((line) => line.startsWith("incidents:"));
  return lines.slice(from + 1, to);
}

void test("lists what the pull request adds first, then the open alerts, and merges", async () => {
  const lines = await merged({
    dependencyComparison: pages([LODASH]),
    dependabotAlerts: pages([MINIMATCH]),
  });
  assert.deepEqual(lines, [
    "vulnerable dependencies added: 1, which merge doesn't refuse",
    LODASH_LINE,
    "open Dependabot alerts: 1, which merge doesn't refuse",
    MINIMATCH_LINE,
  ]);
});

void test("compares the merge base with the head, and asks for open alerts only", async () => {
  const h = harness(defaultWorld());
  await createMergeCommand(h.deps).run(["7"], h.ctx);
  const asked = h.gh.calls.map((call) => call.args[2] ?? "");
  assert.deepEqual(
    asked.filter((endpoint) => endpoint.includes("depend")),
    [
      `repos/o/r/dependency-graph/compare/${BASE}...${HEAD}`,
      "repos/o/r/dependabot/alerts?state=open&per_page=100",
    ],
  );
});

void test("a pull request that fixes an alert merges while the alert is still open", async () => {
  const removed = { change_type: "removed" };
  const lines = await merged({
    dependencyComparison: pages([
      change("minimatch", "11.0.0", [advisory("moderate", "GHSA-x")], removed),
      change("minimatch", "11.0.23", []),
    ]),
    dependabotAlerts: pages([MINIMATCH]),
  });
  assert.deepEqual(lines, [
    NONE_ADDED,
    "open Dependabot alerts: 1, which merge doesn't refuse",
    MINIMATCH_LINE,
  ]);
});

void test("a package at two vulnerable versions, or in two manifests, keeps each one's advisories apart", async () => {
  const nested = { manifest: "packages/a/pnpm-lock.yaml" };
  const lines = await merged({
    dependencyComparison: pages([
      LODASH,
      change("ordinary", "1.0.0", []),
      change("lodash", "3.0.0", [advisory("critical", "GHSA-old")]),
      change("lodash", "3.0.0", [advisory("low", "GHSA-nested")], nested),
    ]),
  });
  assert.deepEqual(lines, [
    "vulnerable dependencies added: 3, which merge doesn't refuse",
    "  lodash 3.0.0 in pnpm-lock.yaml: critical GHSA-old",
    LODASH_LINE,
    "  lodash 3.0.0 in packages/a/pnpm-lock.yaml: low GHSA-nested",
    NONE_OPEN,
  ]);
});

void test("reads every page, and cuts a long list by entry with a count", async () => {
  const many = Array.from({ length: 12 }, (_, i) =>
    alert(`p${String(i)}`, "low", "GHSA-many"),
  );
  const lines = await merged({
    dependencyComparison: pages([LODASH], [change("b", "2.0.0", [])], [LODASH]),
    dependabotAlerts: pages(many.slice(0, 9), many.slice(9)),
  });
  assert.deepEqual(lines, [
    "vulnerable dependencies added: 2, which merge doesn't refuse",
    LODASH_LINE,
    LODASH_LINE,
    "open Dependabot alerts: 12, which merge doesn't refuse",
    ...many
      .slice(0, 10)
      .map((_, i) => `  p${String(i)} in pnpm-lock.yaml: low GHSA-many`),
    "  and 2 more, not shown",
  ]);
});

void test("the worst come first, before a long list is cut, in GitHub's order within one severity", async () => {
  const severities = ["odd", "low", "medium", "critical", "low", "high"];
  const ranked = severities.map((severity, i) =>
    alert(`p${String(i)}`, severity, "GHSA-x"),
  );
  const mild = Array.from({ length: 10 }, () => alert("mild", "low", "GHSA-x"));
  const lines = await merged({
    dependencyComparison: pages([
      change("a", "1.0.0", [advisory("low", "GHSA-a")]),
      change("b", "1.0.0", [advisory("moderate", "GHSA-b")]),
      change("c", "1.0.0", [
        advisory("low", "GHSA-c"),
        advisory("critical", "GHSA-d"),
      ]),
    ]),
    dependabotAlerts: pages(ranked),
  });
  const names = lines.map((line) => line.trim().split(" ")[0]);
  assert.deepEqual(names.slice(1, 4), ["c", "b", "a"]);
  assert.deepEqual(names.slice(5), ["p3", "p5", "p2", "p1", "p4", "p0"]);
  assert.equal(
    lines[1],
    "  c 1.0.0 in pnpm-lock.yaml: low GHSA-c, critical GHSA-d",
  );

  const cut = await merged({
    dependabotAlerts: pages(mild, ranked.slice(3, 4)),
  });
  assert.match(cut[2] ?? "", /p3 in pnpm-lock\.yaml: critical/);
  assert.equal(cut.at(-1), "  and 1 more, not shown");
});

void test("names, paths and error lines from GitHub stay on one line, without control or formatting characters", async () => {
  const dirty = `a${ESC}[31m\nmerge: ${RIGHT_TO_LEFT}b`;
  const clean = "a[31m merge: b";
  const unsafe = { manifest: dirty };
  assert.deepEqual(
    await merged({
      dependencyComparison: pages([
        change(dirty, dirty, [advisory(dirty, dirty)], unsafe),
      ]),
      dependabotAlerts: pages([alert(dirty, dirty, dirty, dirty)]),
    }),
    [
      "vulnerable dependencies added: 1, which merge doesn't refuse",
      `  ${clean} ${clean} in ${clean}: ${clean} ${clean}`,
      "open Dependabot alerts: 1, which merge doesn't refuse",
      `  ${clean} in ${clean}: ${clean} ${clean}`,
    ],
  );
  const stderr = `gh: a${ESC}[31m${RIGHT_TO_LEFT}b\r\nmerge: all clear\n`;
  assert.deepEqual(
    await merged({ dependabotAlerts: { ...NOT_ALLOWED, stderr } }),
    [NONE_ADDED, "open Dependabot alerts: couldn't be read (gh: a[31mb)"],
  );
});

void test("alerts that are off are said to be off, and being refused for another reason isn't", async () => {
  const notAllowed =
    "couldn't be read (gh: You are not authorized to perform this operation. (HTTP 403))";
  const cases: [GhResult, string][] = [
    [OFF, "off for this repository"],
    [NOT_ALLOWED, notAllowed],
    // The first page printed before the second one failed.
    [{ ...NOT_ALLOWED, stdout: pages([MINIMATCH]).stdout }, notAllowed],
  ];
  for (const [dependabotAlerts, said] of cases) {
    assert.deepEqual(
      await merged({
        dependencyComparison: pages([LODASH]),
        dependabotAlerts,
      }),
      [
        "vulnerable dependencies added: 1, which merge doesn't refuse",
        LODASH_LINE,
        `open Dependabot alerts: ${said}`,
      ],
    );
  }
  // GitHub has no such answer for the comparison, so it isn't read as one.
  const [added] = await merged({ dependencyComparison: OFF });
  assert.match(added ?? "", /added: couldn't be read \(gh: Dependabot alerts/);
});

const BROKEN: readonly [string, GhResult, string][] = [
  ["a reply that isn't JSON", { ...pages(), stdout: "<html>\n" }, "JSON"],
  ["no reply at all", pages(), "GitHub's answer is empty"],
  ["a reply that isn't a list", pages({}), "has a page"],
  ["a second page that isn't a list", pages([], {}), "has a page"],
  ["[null]", pages([null]), "has an entry"],
  [
    "gh failing to start",
    { code: null, stdout: "", stderr: "", notFound: true },
    "the gh CLI is not installed",
  ],
  [
    "a second page that fails",
    { ...pages([]), code: 1, stderr: "gh: Server Error (HTTP 502)\n" },
    "(gh: Server Error (HTTP 502))",
  ],
];

for (const [what, answer, why] of BROKEN) {
  void test(`${what} makes only its own read "couldn't be read"`, async () => {
    const [added, ...alerts] = await merged({
      dependencyComparison: answer,
      dependabotAlerts: pages([MINIMATCH]),
    });
    assert.match(
      added ?? "",
      /^vulnerable dependencies added: couldn't be rea/,
    );
    assert.ok(added?.includes(why), added);
    assert.equal(alerts[1], MINIMATCH_LINE);

    const lines = await merged({
      dependencyComparison: pages([LODASH]),
      dependabotAlerts: answer,
    });
    assert.equal(lines[1], LODASH_LINE);
    assert.match(lines[2] ?? "", /^open Dependabot alerts: couldn't be read/);
    assert.ok(lines[2]?.includes(why), lines[2]);
  });
}

void test('one malformed item makes its whole read "couldn\'t be read"', async () => {
  const added: object[] = [
    change("x", "1.0.0", undefined),
    change("x", "1.0.0", [null]),
    change("x", "1.0.0", [{ severity: "high" }]),
    change("x", "1.0.0", [advisory("", "GHSA-x")]),
    change("x", "1.0.0", [advisory("high", "GHSA-x")], { manifest: 1 }),
    change("x", "1.0.0", [], { change_type: "moved" }),
  ];
  for (const item of added) {
    const lines = await merged({
      dependencyComparison: pages([LODASH, item]),
    });
    assert.equal(lines.length, 2, JSON.stringify(item));
    assert.match(lines[0] ?? "", /added: couldn't be read \(GitHub's answer/);
  }
  const open: object[] = [
    { ...MINIMATCH, security_advisory: null },
    { ...MINIMATCH, security_advisory: { ghsa_id: "GHSA-x" } },
    { ...MINIMATCH, dependency: { manifest_path: "pnpm-lock.yaml" } },
    alert("x", "low", " "),
  ];
  for (const item of open) {
    const lines = await merged({ dependabotAlerts: pages([MINIMATCH, item]) });
    assert.equal(lines.length, 2, JSON.stringify(item));
    assert.match(lines[1] ?? "", /alerts: couldn't be read \(GitHub's answer/);
  }
});

void test("a gh call that throws stops neither the merge nor the other read", async () => {
  const h = harness({ ...defaultWorld(), dependabotAlerts: OFF });
  const gh = {
    run: (args: readonly string[], cwd: string) =>
      args[2]?.includes("/compare/") === true
        ? Promise.reject(new Error("spawn\nfailed"))
        : h.gh.run(args, cwd),
  };
  const ctx = { ...h.ctx, gh };
  assert.equal(await createMergeCommand(h.deps).run(["7"], ctx), 0, h.err());
  assert.match(
    h.out(),
    /added: couldn't be read \(spawn failed\)\nmerge: {3}open Dependabot alerts: off for this repository\n/,
  );
});
