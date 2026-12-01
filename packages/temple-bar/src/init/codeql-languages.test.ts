// Which languages CodeQL should scan, read from the default branch: each
// script extension, a workflow path, GitHub's language list, a truncated
// tree and an empty repository.

import assert from "node:assert/strict";
import test from "node:test";

import {
  canonicalLanguages,
  detectLanguages,
  isEmptyRepository,
  languageNames,
  readBranchFiles,
  readLanguageList,
} from "./codeql-languages.ts";
import { createFakeContext, createFakeGh } from "../testing/fakes.ts";
import { failure, ok } from "./testing/github-world.ts";

const origin = { owner: "acme", repo: "widgets" };

function detect(
  paths: string[],
  options: {
    languages?: Record<string, number>;
    truncated?: boolean;
    workflowPresent?: boolean;
  } = {},
) {
  return detectLanguages({
    workflowPresent: options.workflowPresent ?? false,
    languages: options.languages ?? {},
    files: { paths, truncated: options.truncated ?? false },
  });
}

for (const extension of [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
]) {
  void test(`a ${extension} file anywhere on the branch means javascript-typescript`, () => {
    assert.deepEqual(detect([`deep/in/src/file${extension}`]), {
      languages: ["javascript-typescript"],
      unsure: false,
    });
  });
}

void test("neither a markdown file nor a JSON file is TypeScript or JavaScript", () => {
  assert.deepEqual(detect(["README.md", "package.json", "tsconfig.json"]), {
    languages: [],
    unsure: false,
  });
});

void test("a workflow file under .github/workflows means actions, whatever its name; one elsewhere doesn't", () => {
  assert.deepEqual(detect([".github/workflows/ci.yaml"]).languages, [
    "actions",
  ]);
  assert.deepEqual(detect([".github/workflows/release.yml"]).languages, [
    "actions",
  ]);
  assert.deepEqual(detect([".github/workflows/nested/ci.yml"]).languages, []);
  assert.deepEqual(detect(["workflows/ci.yml"]).languages, []);
});

void test("a workflow read as present means actions even when the tree doesn't list it", () => {
  assert.deepEqual(detect([], { workflowPresent: true }).languages, [
    "actions",
  ]);
});

void test("GitHub's language list showing TypeScript or JavaScript is enough on its own", () => {
  for (const name of ["TypeScript", "JavaScript"]) {
    assert.deepEqual(detect([], { languages: { [name]: 10 } }).languages, [
      "javascript-typescript",
    ]);
  }
  assert.deepEqual(detect([], { languages: { Python: 10 } }).languages, []);
});

void test("both languages come out actions first", () => {
  assert.deepEqual(detect(["src/a.ts", ".github/workflows/a.yml"]).languages, [
    "actions",
    "javascript-typescript",
  ]);
});

void test("a truncated tree proves presence only: no TypeScript seen means unsure, never absent", () => {
  assert.deepEqual(detect(["README.md"], { truncated: true }), {
    languages: [],
    unsure: true,
  });
  assert.deepEqual(detect(["src/a.ts"], { truncated: true }), {
    languages: ["javascript-typescript"],
    unsure: false,
  });
  assert.deepEqual(
    detect([], { truncated: true, languages: { TypeScript: 1 } }).unsure,
    false,
  );
});

void test("an empty repository holds nothing", () => {
  assert.deepEqual(
    detectLanguages({
      workflowPresent: false,
      languages: {},
      files: undefined,
    }),
    { languages: [], unsure: false },
  );
  assert.ok(isEmptyRepository("gh: Git Repository is empty. (HTTP 409)"));
  assert.ok(!isEmptyRepository("gh: Conflict (HTTP 409)"));
  assert.ok(!isEmptyRepository("gh: Git Repository is empty. (HTTP 404)"));
});

void test("CodeQL's alternative names are each one language under its standard name; others pass through", () => {
  assert.deepEqual(
    canonicalLanguages([
      "javascript",
      "javascript-typescript",
      "typescript",
      "actions",
      "python",
      "kotlin",
      "java",
      "c",
      "cpp",
      "c-cpp",
      "constructor",
    ]),
    [
      "javascript-typescript",
      "actions",
      "python",
      "java-kotlin",
      "c-cpp",
      "constructor",
    ],
  );
  assert.deepEqual(languageNames("java-kotlin"), [
    "java-kotlin",
    "java",
    "kotlin",
  ]);
  assert.deepEqual(languageNames("actions"), ["actions"]);
  assert.deepEqual(languageNames("constructor"), ["constructor"]);
});

void test("the tree read: blobs only, and an empty repository's 409 is no files", async () => {
  const replies = [
    ok({
      tree: [
        { path: "src", type: "tree" },
        { path: "src/a.ts", type: "blob" },
      ],
      truncated: false,
    }),
    failure("gh: Git Repository is empty. (HTTP 409)"),
  ];
  const gh = createFakeGh(() => replies.shift() ?? failure("no more"));
  const ctx = createFakeContext({ gh });
  assert.deepEqual(await readBranchFiles(ctx, "/repo", origin, "abc"), {
    ok: true,
    value: { paths: ["src/a.ts"], truncated: false },
  });
  assert.deepEqual(await readBranchFiles(ctx, "/repo", origin, "abc"), {
    ok: true,
    value: { paths: [], truncated: false },
  });
  assert.deepEqual(gh.calls[0]?.args, [
    "api",
    "repos/acme/widgets/git/trees/abc?recursive=1",
  ]);
});

void test("a tree or language read that fails or answers oddly is never taken as empty", async () => {
  for (const reply of [
    failure("gh: Server Error (HTTP 500)"),
    ok({ tree: "nope", truncated: false }),
    ok({ tree: [] }),
    ok({ tree: [{ path: 1, type: "blob" }], truncated: false }),
  ]) {
    const ctx = createFakeContext({ gh: createFakeGh(() => reply) });
    const read = await readBranchFiles(ctx, "/repo", origin, "abc");
    assert.equal(read.ok, false);
    assert.match(
      read.item.text,
      /^Couldn't read the default branch's files from GitHub/,
    );
  }
  for (const reply of [
    failure("gh: Forbidden (HTTP 403)"),
    ok([]),
    ok({ TypeScript: "lots" }),
  ]) {
    const ctx = createFakeContext({ gh: createFakeGh(() => reply) });
    const read = await readLanguageList(ctx, "/repo", origin);
    assert.equal(read.ok, false);
    assert.match(
      read.item.text,
      /^Couldn't read the repository's languages from GitHub/,
    );
  }
});
