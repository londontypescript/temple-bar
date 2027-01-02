// The "what you are approving" section: changes that need the maintainer's
// yes, machinery changes, dependency changes, what Dependabot reports and the
// open incident count, each shown even when there are none.

import assert from "node:assert/strict";
import test from "node:test";

import {
  approvingSection,
  breakingPart,
  dependencyChanges,
  machineryChanges,
} from "./approving.ts";
import { createMergeCommand } from "./command.ts";
import type { PullRequestChanges } from "./manifests.ts";
import { defaultWorld, harness } from "./testing/world.ts";

function changes(
  files: string[],
  manifests: PullRequestChanges["manifests"] = [],
  guarded: PullRequestChanges["guarded"] = [],
): PullRequestChanges {
  return { files, guarded, manifests };
}

/** A regular file on both sides whose content differs. */
const modified = (path: string) =>
  ({
    path,
    base: { kind: "regular", mode: "100644" },
    head: { kind: "regular", mode: "100644" },
  }) as const;

void test("a pull request touching neither machinery nor dependencies says none, and zero incidents", () => {
  assert.deepEqual(approvingSection(7, changes(["src/x.ts"]), [], 0), [
    "what you are approving in #7:",
    "  maintainer's yes: not needed",
    "  machinery: none",
    "  dependencies: none added, removed or changed in major version",
    "  incidents: 0 open issues labelled incident",
  ]);
});

void test("names each file that configures the checks", () => {
  assert.deepEqual(
    machineryChanges(
      changes([
        ".github/workflows/ci.yml",
        ".github/actions/setup/action.yml",
        "eslint.config.js",
        "packages/a/.eslintrc.json",
        ".prettierrc",
        ".prettierignore",
        "prettier.config.mjs",
        "tsconfig.json",
        "packages/a/tsconfig.build.json",
        "temple-bar.config.json",
        "src/x.ts",
        "docs/tsconfig-notes.md",
        ".github/ISSUE_TEMPLATE/bug.md",
      ]),
    ),
    [
      ".github/workflows/ci.yml (a CI workflow)",
      ".github/actions/setup/action.yml (an action CI uses)",
      "eslint.config.js (lint config)",
      "packages/a/.eslintrc.json (lint config)",
      ".prettierrc (format config)",
      ".prettierignore (format config)",
      "prettier.config.mjs (format config)",
      "tsconfig.json (TypeScript config)",
      "packages/a/tsconfig.build.json (TypeScript config)",
      "temple-bar.config.json (temple-bar's settings, such as the file-length cap)",
    ],
  );
});

const SCRIPT_EXTENSIONS = ["js", "mjs", "cjs", "ts", "mts", "cts"];
const TOOL_CONFIGS: Readonly<Record<string, string>> = {
  ".oxlintrc.json": "lint config",
  ".oxlintrc.jsonc": "lint config",
  "oxlint.config.ts": "lint config",
  "oxlint.config.mts": "lint config",
  ".oxfmtrc.json": "format config",
  ".oxfmtrc.jsonc": "format config",
  "oxfmt.config.ts": "format config",
  "oxfmt.config.mts": "format config",
  "biome.json": "lint and format config",
  "biome.jsonc": "lint and format config",
  ".biome.json": "lint and format config",
  ".biome.jsonc": "lint and format config",
  ".editorconfig": "format config",
  ...Object.fromEntries(
    SCRIPT_EXTENSIONS.flatMap((extension) => [
      [`vitest.config.${extension}`, "test config"],
      [`vite.config.${extension}`, "Vite/Vitest config"],
      [`jest.config.${extension}`, "test config"],
    ]),
  ),
  "jest.config.json": "test config",
};

for (const [name, label] of Object.entries(TOOL_CONFIGS)) {
  void test(`names ${name} at the root and nested, and asks for no yes`, () => {
    const files = [name, `packages/a/${name}`];
    const lines = approvingSection(7, changes(files), [], 0);
    assert.deepEqual(lines.slice(1, 5), [
      "  maintainer's yes: not needed",
      "  machinery: 2 changes to how this repository is checked",
      ...files.map((file) => `    ${file} (${label})`),
    ]);
  });
}

void test("a name close to a tool's config is not named", () => {
  const nearMisses = [
    ".oxlintrc",
    ".oxlintrc.example",
    ".oxlintrc.json.bak",
    "oxlintrc.json",
    "oxlint.config.js",
    ".oxfmtrc.example",
    "oxfmt.config.json",
    "biome.json.bak",
    "my-biome.json",
    ".biome.json.bak",
    "x.biome.json",
    ".editorconfig.example",
    "editorconfig",
    "vitest.config.json",
    "vitest.config.ts.snap",
    "my-vite.config.ts",
    "vite.config.tsx",
    "vite-config.ts",
    "jest.config.json5",
    "jest.config.base.js",
    "biome.json/readme.md",
  ];
  assert.deepEqual(
    machineryChanges(
      changes(nearMisses.flatMap((file) => [file, `packages/a/${file}`])),
    ),
    [],
  );
});

void test("names the root scripts, config fields and pin that decide the checks", () => {
  const before = {
    scripts: {
      lint: "eslint .",
      build: "tsc",
      prepare: "temple-bar hook install",
    },
    prettier: { semi: true },
    devDependencies: { "@londontypescript/temple-bar": "0.0.6" },
  };
  const after = {
    scripts: {
      lint: "echo ok",
      build: "tsc -b",
      gate: "temple-bar gate",
      ready: "temple-bar ready",
      merge: "temple-bar merge",
    },
    prettier: { semi: false },
    devDependencies: { "@londontypescript/temple-bar": "0.0.7" },
  };
  assert.deepEqual(
    machineryChanges(
      changes(["package.json"], [{ path: "package.json", before, after }]),
    ),
    [
      'package.json script "lint" (the gate runs it)',
      'package.json script "gate" (it runs the gate)',
      'package.json script "ready" (it runs the gate before a push)',
      'package.json script "merge" (it runs the gate before a merge)',
      'package.json script "prepare" (it installs the hooks)',
      'package.json "prettier" field (format config)',
      "the pinned @londontypescript/temple-bar, 0.0.6 -> 0.0.7 (it judges this repository)",
    ],
  );
});

void test("a workspace package's scripts are not the gate's", () => {
  const manifest = {
    path: "packages/a/package.json",
    before: { scripts: { lint: "eslint ." } },
    after: { scripts: { lint: "echo ok" } },
  };
  assert.deepEqual(machineryChanges(changes([manifest.path], [manifest])), []);
});

void test("the breaking part of a version is its major, or for 0.x its first non-zero part", () => {
  assert.equal(breakingPart("^10.0.1"), "10");
  assert.equal(breakingPart("~0.3.4"), "0.3");
  assert.equal(breakingPart("0.0.6"), "0.0.6");
  assert.equal(breakingPart(">=2 <3"), "2");
  assert.equal(breakingPart("npm:@scope/real@^4.1.0"), "4");
  assert.equal(breakingPart("workspace:*"), undefined);
  assert.equal(breakingPart("latest"), undefined);
});

void test("lists dependencies added, removed and moved to a new major version, and nothing else", () => {
  const root = {
    path: "package.json",
    before: {
      dependencies: { kept: "^1.0.0", bumped: "^1.2.0", minor: "^2.1.0" },
      devDependencies: { gone: "3.0.0", zero: "0.2.0", tag: "next" },
    },
    after: {
      // Moving between fields is neither adding nor removing.
      devDependencies: {
        kept: "^1.0.0",
        bumped: "^2.0.0",
        minor: "^2.9.0",
        zero: "0.3.0",
        tag: "latest",
      },
      dependencies: { fresh: "^5.0.0" },
    },
  };
  const nested = {
    path: "packages/a/package.json",
    before: undefined,
    after: { dependencies: { inner: "1.0.0" } },
  };
  assert.deepEqual(dependencyChanges(changes([], [root, nested])), [
    "added fresh ^5.0.0",
    "bumped ^1.2.0 -> ^2.0.0, a new major version",
    "zero 0.2.0 -> 0.3.0, a new major version",
    "changed tag next -> latest",
    "removed gone",
    "added inner 1.0.0 in packages/a",
  ]);
});

void test("a changed lockfile is mentioned, with what the list leaves out", () => {
  const lockfile = "lockfileVersion: '9.0'\n";
  const lines = approvingSection(
    3,
    changes(
      ["pnpm-lock.yaml"],
      [],
      [
        {
          path: "pnpm-lock.yaml",
          base: { kind: "regular", mode: "100644", text: lockfile },
          head: { kind: "regular", mode: "100644", text: lockfile },
        },
      ],
    ),
    [],
    1,
  );
  assert.deepEqual(lines.slice(3), [
    "  dependencies: none added, removed or changed in major version",
    "    pnpm-lock.yaml changed too; of indirect dependencies and versions within existing ranges, only the vulnerable ones GitHub reports are listed, below",
    "  incidents: 1 open issue labelled incident",
  ]);
});

void test("Dependabot's lines sit between the dependencies and the incidents", () => {
  const dependabot = ["  open Dependabot alerts: GitHub reported none"];
  assert.deepEqual(approvingSection(3, changes([]), dependabot, 0).slice(-3), [
    "  dependencies: none added, removed or changed in major version",
    ...dependabot,
    "  incidents: 0 open issues labelled incident",
  ]);
});

void test("file names, package names and versions can't forge a line, and are matched as they are", () => {
  const esc = String.fromCodePoint(0x1b);
  const dir = `a\nmerge: ${esc}[31mb`;
  const shown = "a merge: [31mb";
  const files = ["AGENTS.md", "tsconfig.json", "pnpm-lock.yaml"];
  const lines = approvingSection(
    3,
    changes(
      files.map((file) => `${dir}/${file}`),
      [
        {
          path: `${dir}/package.json`,
          before: undefined,
          after: { dependencies: { [dir]: dir } },
        },
      ],
    ),
    [],
    0,
  );
  assert.deepEqual(lines.slice(1, -1), [
    "  maintainer's yes: needed for 1 change",
    `    changes ${shown}/AGENTS.md`,
    "  machinery: 1 change to how this repository is checked",
    `    ${shown}/tsconfig.json (TypeScript config)`,
    "  dependencies: 1 change",
    `    added ${shown} ${shown} in ${shown}`,
    `    ${shown}/pnpm-lock.yaml changed too; of indirect dependencies and versions within existing ranges, only the vulnerable ones GitHub reports are listed, below`,
  ]);
});

void test("an incident count GitHub couldn't give is said so", () => {
  assert.equal(
    approvingSection(3, changes([]), [], undefined).at(-1),
    "  incidents: could not count the open issues labelled incident",
  );
});

void test("merge prints the section before waiting for checks, with its counts", async () => {
  const world = defaultWorld();
  // Lint config is machinery the judge leaves alone, so this merges.
  world.changedFiles = ["eslint.config.js", "package.json"];
  world.packageAfter = JSON.stringify({
    devDependencies: {
      "@londontypescript/temple-bar": "0.0.4",
      zod: "^4.0.0",
    },
  });
  const h = harness(world);
  assert.equal(await createMergeCommand(h.deps).run(["7"], h.ctx), 0, h.err());
  const out = h.out();
  assert.match(
    out,
    /merge: what you are approving in #7:\nmerge: {3}maintainer's yes: not needed\nmerge: {3}machinery: 1 change to how this repository is checked\nmerge: {5}eslint\.config\.js \(lint config\)\nmerge: {3}dependencies: 1 change\nmerge: {5}added zod \^4\.0\.0\nmerge: {3}vulnerable dependencies added: GitHub reported none\nmerge: {3}open Dependabot alerts: GitHub reported none\nmerge: {3}incidents: 3 open issues labelled incident\n/,
  );
  assert.ok(
    out.indexOf("what you are approving") < out.indexOf("checks passed"),
    "shown before the checks are waited for",
  );
});

void test("the section comes with a refusal for the maintainer's yes, so the request can carry it", async () => {
  const world = defaultWorld();
  world.changedFiles = ["AGENTS.md"];
  const h = harness(world);
  assert.equal(await createMergeCommand(h.deps).run(["7"], h.ctx), 1);
  assert.match(h.err(), /needs the maintainer's yes/);
  assert.match(
    h.out(),
    /merge: {3}maintainer's yes: needed for 1 change\nmerge: {5}changes AGENTS\.md\nmerge: {3}machinery: none\n.*\n.*\n.*\n.*incidents: 3 open issues/,
  );
});

void test("the section lists each change that needs the maintainer, of both kinds", () => {
  assert.deepEqual(
    approvingSection(
      7,
      changes(
        ["AGENTS.md", "packages/a/AGENTS.md", ".github/workflows/ci.yml"],
        [],
        [modified(".github/workflows/ci.yml")],
      ),
      [],
      0,
    ).slice(1, 4),
    [
      "  maintainer's yes: needed for 2 changes",
      "    changes AGENTS.md, packages/a/AGENTS.md",
      "    changes the checks that judge it (.github/workflows/ci.yml (modified))",
    ],
  );
});

void test("the section comes with the refusal of a change to the checks too", async () => {
  const world = defaultWorld();
  world.changedFiles = [".github/workflows/ci.yml"];
  const h = harness(world);
  assert.equal(await createMergeCommand(h.deps).run(["7"], h.ctx), 1);
  assert.match(h.err(), /changes the checks that judge it/);
  assert.match(h.out(), /\.github\/workflows\/ci\.yml \(a CI workflow\)/);
});
