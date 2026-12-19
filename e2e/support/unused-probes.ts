// Exercise the unused-code and regex-shape checks, and what they bring in,
// through the installed artifact, not source APIs.
import assert from "node:assert/strict";
import {
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { describe, run, type RunOptions } from "./run.ts";
import { PASSING_SCRIPTS } from "./workspace.ts";

export async function probeUnusedFiles(options: RunOptions): Promise<void> {
  const file = path.join(options.cwd, "src/lib/index.ts");
  const route = path.join(options.cwd, "src/routes/+page.svelte");
  const original = readFileSync(file, "utf8");
  const originalRoute = readFileSync(route, "utf8");
  const gate = () => run("pnpm", ["run", "gate"], options);
  const config = path.join(options.cwd, "knip.json");
  const processor = path.join(options.cwd, "processor.mjs");
  // In the ignored folder: the gate refuses a tree that changes under it.
  const marker = path.join(options.cwd, ".temple-bar", "processor-ran");
  try {
    // A caller's configured preprocessor still runs, and knip's own hint about
    // the caller's config stays visible.
    writeFileSync(
      processor,
      `import { mkdirSync, writeFileSync } from 'node:fs';
export default data => { mkdirSync('.temple-bar', { recursive: true }); writeFileSync('.temple-bar/processor-ran', 'yes'); return data; };
`,
    );
    writeFileSync(
      config,
      JSON.stringify({
        preprocessor: ["./processor.mjs"],
        ignoreFiles: ["absent.ts"],
      }),
    );
    const configured = await gate();
    assert.ok(existsSync(marker), describe(configured));
    assert.doesNotMatch(configured.stderr, /failed +unchanged tree/);
    assert.match(configured.stdout, /accepted 1 comment-only unused file/);
    assert.match(
      configured.stdout + configured.stderr,
      /passed +unused code \(knip\)/,
    );
    assert.match(
      configured.stderr,
      /^absent\.ts +Remove from knip\.json → ignoreFiles \(no matches\)/m,
      describe(configured),
    );
    rmSync(config);
    rmSync(processor);
    rmSync(marker);
    for (const contents of [
      "export const unused = 1;\n",
      "/** @typedef {string} Name */\n",
      "// @ts-nocheck\n",
      "export {};\n",
      "'/* string */';\n",
      "/// <reference types='node' />\n",
      "/* unterminated",
    ]) {
      writeFileSync(file, contents);
      const result = await gate();
      assert.match(
        result.stderr,
        /failed +unused code \(knip\)/,
        describe(result),
      );
      assert.doesNotMatch(
        result.stdout,
        /accepted .*comment-only/,
        describe(result),
      );
    }
    writeFileSync(file, "export const used = 1;\n");
    writeFileSync(
      path.join(options.cwd, "src/lib/helper.ts"),
      "export const helper = 2;\nexport const unusedHelper = 3;\nexport type UnusedType = string;\n",
    );
    writeFileSync(
      path.join(options.cwd, "src/lib/unreachable.ts"),
      "export const dead = 4;\n",
    );
    writeFileSync(
      route,
      `<script lang="ts">import {used} from '#lib';import {helper} from '#lib/helper.ts';</script>\n<p>{used + helper}</p>\n`,
    );
    writeFileSync(
      path.join(options.cwd, "src/lib/placeholder.ts"),
      "// unrelated empty file\n",
    );
    const negative = await gate();
    assert.match(
      negative.stderr,
      /failed +unused code \(knip\)/,
      describe(negative),
    );
    for (const expected of [/unreachable\.ts/, /unusedHelper/, /UnusedType/])
      assert.match(negative.stdout, expected, describe(negative));
    assert.doesNotMatch(negative.stdout, /accepted .*comment-only/);
    writeFileSync(config, "malformed config");
    const broken = await gate();
    assert.match(broken.stderr, /could not run/, describe(broken));
    assert.doesNotMatch(broken.stdout, /accepted .*comment-only/);
  } finally {
    writeFileSync(file, original);
    writeFileSync(route, originalRoute);
    for (const relative of [
      "src/lib/helper.ts",
      "src/lib/unreachable.ts",
      "src/lib/placeholder.ts",
      "knip.json",
      "processor.mjs",
      ".temple-bar/processor-ran",
    ])
      rmSync(path.join(options.cwd, relative), { force: true });
  }
}

interface Manifest {
  readonly name: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly optionalDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
}

/** The installed folder Node finds for `name` from `from`, or undefined. */
function installedFolder(name: string, from: string): string | undefined {
  for (let dir = from; ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, "node_modules", name);
    if (existsSync(path.join(candidate, "package.json")))
      return realpathSync(candidate);
    if (path.dirname(dir) === dir) return undefined;
  }
}

/** The installed folders of every package temple-bar brings in, found the
 * way Node finds them from each package's own folder. Peers count, since
 * pnpm installs a missing one by itself. Each is listed under its own
 * manifest's name, so an alias can't hide what it stands for. */
function broughtIn(options: RunOptions): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const seen = new Set<string>();
  const visit = (name: string, from: string, required: boolean): void => {
    const folder = installedFolder(name, from);
    // Another platform's optional package, or a peer nothing needed.
    assert.ok(folder ?? !required, `${name} is not installed for ${from}`);
    if (folder === undefined || seen.has(folder)) return;
    seen.add(folder);
    const manifest = JSON.parse(
      readFileSync(path.join(folder, "package.json"), "utf8"),
    ) as Manifest;
    found.set(manifest.name, [...(found.get(manifest.name) ?? []), folder]);
    const optional = manifest.optionalDependencies ?? {};
    for (const each of Object.keys(manifest.dependencies ?? {}))
      visit(each, folder, !(each in optional));
    for (const each of Object.keys({
      ...optional,
      ...manifest.peerDependencies,
    }))
      visit(each, folder, false);
  };
  visit("@londontypescript/temple-bar", options.cwd, true);
  return found;
}

/** What a project gets in its lockfile by installing temple-bar: no zod,
 * which has had a known denial of service, whichever dependency asks for
 * it, and one oxc-parser, shared by the gate's two checks. Run it in a
 * project with no other dependencies: a framework's own zod could satisfy a
 * peer, and isn't temple-bar's. */
export function assertInstalledParsers(options: RunOptions): void {
  const installed = broughtIn(options);
  const copies = (name: string) => installed.get(name) ?? [];
  assert.deepEqual(copies("zod"), [], "temple-bar brings in zod");
  // The lockfile also records packages for other systems, which no walk of
  // what is installed here can see.
  assert.doesNotMatch(
    readFileSync(path.join(options.cwd, "pnpm-lock.yaml"), "utf8"),
    /^ {2}'?zod@/m,
    "temple-bar puts zod in the lockfile",
  );
  assert.equal(copies("knip").length, 1, "knip was not found");
  assert.equal(
    copies("oxc-parser").length,
    1,
    `temple-bar must bring in one oxc-parser:\n${copies("oxc-parser").join("\n")}`,
  );
}

/** A refused regular expression fails the installed gate by itself: the
 * project passes every other check, with the test file and without it. */
export async function probeRegexShapes(options: RunOptions): Promise<void> {
  const manifest = path.join(options.cwd, "package.json");
  const file = path.join(options.cwd, "markup.test.mjs");
  const original = readFileSync(manifest, "utf8");
  // This suite's runner tells a child `node --test` it is part of this run,
  // and such a child can exit 0 without running its tests.
  const env = { ...options.env };
  delete env.NODE_TEST_CONTEXT;
  const gate = () => run("pnpm", ["run", "gate"], { ...options, env });
  const testFile = (pattern: string) =>
    `import assert from "node:assert/strict";
import test from "node:test";

test("markup", () => {
  assert.equal("<b>x</b>".replace(${pattern}, ""), "x");
});
`;
  try {
    const parsed = JSON.parse(original) as { scripts: Record<string, string> };
    writeFileSync(
      manifest,
      `${JSON.stringify(
        {
          ...parsed,
          scripts: {
            ...parsed.scripts,
            ...PASSING_SCRIPTS,
            test: "node --test",
          },
        },
        null,
        2,
      )}\n`,
    );
    const without = await gate();
    assert.equal(without.code, 0, describe(without));

    writeFileSync(file, testFile("/<[^>]+>/g"));
    const refused = await gate();
    assert.equal(refused.code, 1, describe(refused));
    assert.match(
      refused.stderr,
      /the root: markup\.test\.mjs:5: a regular expression deletes markup tags/,
      describe(refused),
    );
    // The only failure: nothing else could have failed the gate.
    assert.match(
      refused.stderr,
      /^gate: failed: regex shapes in tests$/m,
      describe(refused),
    );
    assert.match(
      refused.stdout + refused.stderr,
      /^ {2}passed {3}test$/m,
      describe(refused),
    );
  } finally {
    writeFileSync(manifest, original);
    rmSync(file, { force: true });
  }
}
