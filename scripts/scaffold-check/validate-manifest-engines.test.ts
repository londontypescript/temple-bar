import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { manifest, object } from "./expectation.ts";
import { install, minimalFiles, tempProject } from "./testing.ts";
import { NODE_FLOOR, validateManifest } from "./validate-manifest.ts";

const engineCases: {
  name: string;
  original?: unknown;
  correct: unknown;
  wrong: unknown;
  finding: string;
}[] = [
  {
    name: "no engines",
    correct: { node: ">=26" },
    wrong: undefined,
    finding: "missing engines.node must be added as >=26, found nothing",
  },
  {
    name: "engines without node",
    original: { npm: ">=10" },
    correct: { npm: ">=10", node: ">=26" },
    wrong: { npm: ">=10" },
    finding: "missing engines.node must be added as >=26, found nothing",
  },
  {
    name: "a missing floor added too high",
    correct: { node: ">=26" },
    wrong: { node: ">=27" },
    finding: 'missing engines.node must be added as >=26, found ">=27"',
  },
  ...[">=22.12.0", ">= 25.9"].map((node) => ({
    name: `the lower floor ${node}`,
    original: { node },
    correct: { node: ">=26" },
    wrong: { node },
    finding: `engines.node "${node}" must be raised to >=26, found "${node}"`,
  })),
  {
    name: "a lower floor raised too little",
    original: { node: ">=22.12.0" },
    correct: { node: ">=26" },
    wrong: { node: ">=24" },
    finding: 'engines.node ">=22.12.0" must be raised to >=26, found ">=24"',
  },
  {
    name: "a lower floor with spaces around it",
    original: { node: "  >=25.9  " },
    correct: { node: ">=26" },
    wrong: { node: "  >=25.9  " },
    finding:
      'engines.node "  >=25.9  " must be raised to >=26, found "  >=25.9  "',
  },
  ...[">=26.1.0", ">=27"].map((node) => ({
    name: `the high enough floor ${node}`,
    original: { node },
    correct: { node },
    wrong: { node: ">=26" },
    finding: `engines.node "${node}" is already high enough and must be kept, found ">=26"`,
  })),
  ...["^22", ">=24 <27", "^20 || >=22", 22].map((node) => ({
    name: `the range ${JSON.stringify(node)}`,
    original: { node },
    correct: { node },
    wrong: { node: ">=26" },
    finding: `engines.node ${JSON.stringify(node)} is not a plain >= and must be left alone, found ">=26"`,
  })),
  {
    name: "a changed key beside node",
    original: { node: ">=22", npm: ">=10" },
    correct: { node: ">=26", npm: ">=10" },
    wrong: { node: ">=26", npm: ">=11" },
    finding: "preserved engines key npm changed",
  },
  {
    name: "a dropped key beside node",
    original: { npm: ">=10" },
    correct: { node: ">=26", npm: ">=10" },
    wrong: { node: ">=26" },
    finding: "preserved engines key npm changed",
  },
  {
    name: "a key added beside node",
    original: { node: ">=22" },
    correct: { node: ">=26" },
    wrong: { node: ">=26", npm: ">=10" },
    finding: "preserved engines key npm changed",
  },
  {
    name: "engines that is null",
    original: null,
    correct: null,
    wrong: { node: ">=26" },
    finding: "preserved field engines changed",
  },
  {
    name: "engines that is not an object",
    original: "node 24",
    correct: "node 24",
    wrong: { node: ">=26" },
    finding: "preserved field engines changed",
  },
];

for (const { name, original, correct, wrong, finding } of engineCases) {
  void test(`engines expectation: ${name}`, () => {
    const project = tempProject({
      ...minimalFiles,
      "package.json": JSON.stringify({
        ...manifest(minimalFiles["package.json"]),
        engines: original,
      }),
    });
    try {
      install(project.dir);
      const installed = manifest(
        readFileSync(path.join(project.dir, "package.json"), "utf8"),
      );
      const findings = (engines: unknown) =>
        validateManifest(
          project.snapshot,
          JSON.stringify({ ...installed, engines }),
          "0.0.9",
          "10.34.5",
        ).findings;
      assert.deepEqual(findings(correct), [], "the right result is accepted");
      assert.deepEqual(
        findings(wrong),
        [`package.json: ${finding}`],
        "the wrong result gets its own finding and no other",
      );
    } finally {
      project.close();
    }
  });
}

void test("the expected Node floor is the one the package declares", () => {
  const declared = object(
    manifest(
      readFileSync(
        new URL("../../packages/temple-bar/package.json", import.meta.url),
        "utf8",
      ),
    )?.engines,
  )?.node;
  assert.equal(
    NODE_FLOOR,
    declared,
    "temple-bar's floor moved: update NODE_FLOOR_MAJOR and the cases here",
  );
});
