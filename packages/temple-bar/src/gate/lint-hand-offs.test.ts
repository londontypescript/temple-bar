// A lint script that hands off to something the gate can't follow is refused,
// even when no script names a linter. What counts as pnpm's own option, and
// what it passes on to the script, was checked against pnpm 10.34.5 and
// 11.22.0.

import assert from "node:assert/strict";
import test from "node:test";

import { formatLintFindings } from "./lint-message.ts";
import { lintScriptFindings, type LintFinding } from "./lint-warnings.ts";

const PASSES = "eslint . --max-warnings 0";

function check(
  lint: string,
  others: Readonly<Record<string, unknown>> = {},
): LintFinding[] {
  return lintScriptFindings({ ...others, lint });
}

/** Each command is refused, as the whole lint script, for handing off to
 * `to`. */
function assertRefused(to: string, commands: readonly string[]): void {
  for (const command of commands) {
    assert.deepEqual(
      check(command),
      [{ kind: "hand-off", command, to, chain: ["lint"] }],
      command,
    );
  }
}

void test("a pnpm workspace run is refused, by each spelling of its flags", () => {
  assertRefused("a pnpm workspace run", [
    "pnpm -r lint",
    "pnpm --recursive lint",
    "pnpm --filter a lint",
    "pnpm --filter=a lint",
    "pnpm -F a lint",
    "pnpm -F=a lint",
    "pnpm -rs lint",
    "pnpm -sr lint",
    "pnpm -recursive lint",
    "pnpm --filter './packages/*' lint",
    "pnpm --recursive true lint",
    "pnpm --filter=false lint",
    "pnpm --filter false lint",
    "pnpm -F false lint",
    "pnpm --filter-prod a lint",
    "pnpm --filter-prod=a lint",
    "pnpm -filter-prod a lint",
    "pnpm --filter-prod false lint",
    "pnpm --filter-prod=false lint",
    "pnpm run --filter-prod a lint",
    "pnpm --parallel lint",
    "pnpm -parallel lint",
    "pnpm --parallel true lint",
    "pnpm --parallel run lint",
    "pnpm run --parallel lint",
    "pnpm --parallel exec eslint . --max-warnings 0",
  ]);
});

void test("pnpm's workspace flags are found before and after run, and past its other options", () => {
  assertRefused("a pnpm workspace run", [
    "pnpm -r run lint",
    "pnpm run -r lint",
    "pnpm run --recursive lint",
    "pnpm --filter a run lint",
    "pnpm run --filter a lint",
    "pnpm run --filter=a lint",
    "pnpm run -F a lint",
    "pnpm run-script --filter a lint",
    "pnpm --silent run -r lint",
    "pnpm --if-present -r lint",
    "pnpm --dir packages/a -r lint",
    "pnpm -C packages/a -r lint",
    "pnpm --dir=packages/a -r lint",
    "pnpm --loglevel error -r lint",
    "pnpm --reporter append-only -r lint",
    "pnpm run --workspace-concurrency 1 -r lint",
    "pnpm run --resume-from b -r lint",
    "pnpm --stream false -r lint",
    "pnpm --color always -r lint",
    "pnpm --reporter -r lint",
    "pnpm -r exec eslint . --max-warnings 0",
    "pnpm --filter a exec eslint . --max-warnings 0",
  ]);
});

void test("pnpm's recursive command is refused, by each of its names", () => {
  for (const name of ["recursive", "multi", "m"]) {
    const commands = [
      `pnpm ${name} run lint`,
      `pnpm ${name} run --if-present lint`,
      `pnpm --silent ${name} run lint`,
      `pnpm --dir packages/a ${name} run lint`,
      `pnpm --recursive=false ${name} run lint`,
      `pnpm ${name} exec eslint . --max-warnings 0`,
      `npx pnpm ${name} run lint`,
      `cross-env CI=true pnpm ${name} run lint`,
      // pnpm itself fails on these two, and runs no script of that name.
      `pnpm ${name} lint`,
      `pnpm ${name}`,
    ];
    assertRefused("a pnpm workspace run", commands);
    for (const command of commands) {
      const [finding] = check(command, { [name]: "cargo clippy" });
      assert.equal(finding?.kind, "hand-off", command);
    }
    // With `run` it is a script's name like any other, and a program's
    // behind exec.
    for (const lint of [
      `pnpm run ${name}`,
      `npm run ${name}`,
      `pnpm run ${name} run lint`,
      `pnpm exec ${name} run lint`,
    ]) {
      assert.deepEqual(check(lint, { [name]: "cargo clippy" }), [], lint);
    }
  }
});

void test("turbo and nx are refused, called directly or through pnpm and npx", () => {
  for (const runner of ["turbo", "nx"]) {
    assertRefused(runner, [
      `${runner} run lint`,
      runner,
      `node_modules/.bin/${runner} lint`,
      `../../node_modules/.bin/${runner} lint`,
      `pnpm ${runner} lint`,
      `pnpm ${runner}`,
      `pnpm --silent ${runner} lint`,
      `pnpm exec ${runner} lint`,
      `pnpm exec -- ${runner} lint`,
      `pnpm dlx ${runner} lint`,
      `pnpm dlx ${runner}@2 lint`,
      `pnpm dlx --package ${runner} ${runner} lint`,
      `npx ${runner} lint`,
      `npx --yes ${runner}@latest lint`,
      `npx --no-install ${runner} lint`,
      `npx -p ${runner} ${runner} lint`,
      `npx -- ${runner} lint`,
      `npx --cache .npm-cache ${runner} lint`,
      `npx --registry http://localhost:4873 ${runner} lint`,
      `npx -C . --loglevel=silent ${runner} lint`,
      `npx --offline ${runner} lint`,
    ]);
  }
});

void test("a hand-off is found behind assignments, cross-env, npx and pnpm exec or dlx", () => {
  for (const [to, command] of [
    ["a pnpm workspace run", "pnpm -r lint"],
    ["a pnpm workspace run", "pnpm run --filter a lint"],
    ["turbo", "turbo lint"],
    ["nx", "nx run-many -t lint"],
  ] as const) {
    assertRefused(to, [
      `CI=true ${command}`,
      `A=1 B="x y" ${command}`,
      `cross-env CI=true ${command}`,
      `A=1 cross-env B=2 "C=x y" ${command}`,
      `npx ${command}`,
      `npx cross-env CI=true ${command}`,
      `pnpm exec ${command}`,
      `pnpm exec cross-env CI=true ${command}`,
      `pnpm cross-env CI=true ${command}`,
      `pnpm dlx ${command}`,
      `cross-env CI=true pnpm exec ${command}`,
    ]);
  }
});

void test("a hand-off is found beside other commands, whatever joins them", () => {
  for (const lint of [
    "tsc -p . && turbo lint",
    `${PASSES} && turbo lint`,
    "turbo lint && eslint .",
    "cargo clippy; turbo lint",
    "turbo lint || true",
    "turbo lint | tee out.txt",
    "turbo lint > out.txt",
    "(turbo lint)",
    "cargo clippy\nturbo lint\n",
  ]) {
    const findings = check(lint);
    assert.equal(findings.length, 1, lint);
    assert.equal(findings[0]?.kind, "hand-off", lint);
  }
});

void test("escapes, comments and line continuations are read as the shell reads them", () => {
  for (const lint of [
    "pnpm run lint:local --label fast\\;turbo",
    "cargo clippy # example; turbo lint",
    "cargo clippy;# example; turbo lint",
    'cargo "a\\"; turbo lint"',
    "cargo 'a # b; turbo lint'",
  ]) {
    assert.deepEqual(check(lint, { "lint:local": PASSES }), [], lint);
  }
  for (const [lint, command] of [
    ["pnpm \\\n--filter a lint", "pnpm --filter a lint"],
    ["tur\\\nbo lint", "turbo lint"],
    ["cargo clippy # example; x\nturbo lint", "turbo lint"],
    ["cargo clippy # example \\\nturbo lint", "turbo lint"],
    ["cargo a#b; turbo lint", "turbo lint"],
    ["cargo a \\# b; turbo lint", "turbo lint"],
    ["cargo a\\ #b; turbo lint", "turbo lint"],
    ["cargo 'a\\'; turbo lint", "turbo lint"],
    ['cargo "a # b"; turbo lint', "turbo lint"],
  ] as const) {
    const [finding, ...others] = check(lint);
    assert.equal(finding?.kind, "hand-off", lint);
    assert.equal("command" in finding && finding.command, command, lint);
    assert.deepEqual(others, [], lint);
  }
});

void test("a hand-off is found however many scripts away, and each one is named with its script", () => {
  const others = {
    "lint:local": "npm run lint:all",
    "lint:all": "pnpm lint:last && pnpm -r lint",
    "lint:last": "turbo lint",
  };
  assert.deepEqual(check("pnpm run lint:local", others), [
    {
      kind: "hand-off",
      command: "turbo lint",
      to: "turbo",
      chain: ["lint", "lint:local", "lint:all", "lint:last"],
    },
    {
      kind: "hand-off",
      command: "pnpm -r lint",
      to: "a pnpm workspace run",
      chain: ["lint", "lint:local", "lint:all"],
    },
  ]);
});

void test("a loop between scripts ends, with or without a hand-off in it", () => {
  assert.deepEqual(check("pnpm a", { a: "pnpm b", b: "pnpm a" }), []);
  assert.deepEqual(check("pnpm a", { a: "pnpm lint && nx lint" }), [
    { kind: "hand-off", command: "nx lint", to: "nx", chain: ["lint", "a"] },
  ]);
  assert.deepEqual(check("pnpm turbo lint", { turbo: "pnpm turbo lint" }), []);
});

void test("a flag pnpm passes on to the script or the linter is not its own", () => {
  for (const lint of [
    "pnpm run lint:js -r",
    "pnpm run lint:js --recursive",
    "pnpm run lint:js --filter x",
    "pnpm run lint:js -- -r",
    "pnpm lint:js --filter x",
    "pnpm test -r",
    `${PASSES} --recursive`,
    `pnpm exec ${PASSES} -r`,
    `npx ${PASSES} --filter x`,
    "pnpm --recursive=false lint:js",
    "pnpm --recursive false lint:js",
    "pnpm --no-recursive lint:js",
    "pnpm run lint:js --parallel",
    "pnpm lint:js --parallel",
    "pnpm run lint:js --filter-prod x",
    "pnpm exec custom-linter --filter-prod src",
    "pnpm exec custom-linter --parallel",
    "pnpm --parallel=false lint:js",
    "pnpm --parallel false lint:js",
    "pnpm --sequential lint:js",
    "echo pnpm -r lint",
    "echo 'done; turbo lint'",
  ]) {
    assert.deepEqual(check(lint, { "lint:js": PASSES }), [], lint);
  }
});

void test("the forms the gate follows, and direct calls, still work", () => {
  for (const lint of [
    "pnpm run lint:js",
    "pnpm lint:js",
    "npm run lint:js",
    `npx ${PASSES}`,
    `pnpm exec ${PASSES}`,
    `pnpm dlx ${PASSES}`,
    `cross-env CI=true ${PASSES}`,
  ]) {
    assert.deepEqual(check(lint, { "lint:js": PASSES }), [], lint);
  }
  assert.equal(check("npx eslint .")[0]?.kind, "no-flag");
});

void test("a wrapper, and a name that only looks like a task runner's, are not read", () => {
  for (const lint of [
    "node scripts/lint.mjs",
    "node turbo lint",
    "turbo-lint",
    "./turbo lint",
    "npx @nx/thing lint",
    "pnpm run turbo lint",
  ]) {
    assert.deepEqual(check(lint), [], lint);
  }
});

void test("a package's own script named turbo or nx is what pnpm runs, so it is read instead", () => {
  for (const lint of ["pnpm turbo", "pnpm turbo lint", "pnpm run turbo lint"]) {
    assert.deepEqual(check(lint, { turbo: "cargo clippy" }), [], lint);
    assert.deepEqual(
      check(lint, { turbo: "turbo run" }),
      [
        {
          kind: "hand-off",
          command: "turbo run",
          to: "turbo",
          chain: ["lint", "turbo"],
        },
      ],
      lint,
    );
  }
  // These start the program, or look for the script in another folder,
  // whatever this package's scripts are called.
  for (const lint of [
    "turbo lint",
    "pnpm exec turbo lint",
    "npx turbo lint",
    "pnpm --dir packages/ui turbo lint",
    "pnpm --dir=packages/ui turbo lint",
    "pnpm -C packages/ui turbo lint",
    "pnpm --prefix packages/ui turbo lint",
    "pnpm -w turbo lint",
  ]) {
    const [finding] = check(lint, { turbo: "cargo clippy" });
    assert.equal(finding?.kind, "hand-off", lint);
  }
});

void test("formatLintFindings: a hand-off names the command and its script, says only what the gate knows, and what to do", () => {
  const heading = `gate: package.json has a "lint" script that may let warnings pass: the gate can't follow it\n`;
  const fix = `  call the linter directly in each package's own "lint" script instead, for example "eslint . --max-warnings 0"\n`;
  assert.equal(
    formatLintFindings("package.json", check("pnpm -r lint")),
    `${heading}  "pnpm -r lint" in "lint" hands off to a pnpm workspace run, and the gate can't check what that runs\n${fix}`,
  );
  assert.equal(
    formatLintFindings(
      "package.json",
      check("pnpm lint:local", {
        "lint:local": "pnpm lint:all",
        "lint:all": "turbo lint",
      }),
    ),
    `${heading}  "turbo lint" in "lint:all", reached through "lint" > "lint:local" > "lint:all", hands off to turbo, and the gate can't check what that runs\n${fix}`,
  );
});
