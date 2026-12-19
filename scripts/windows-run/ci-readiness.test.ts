// The readiness check as CI's Windows jobs run it: the entry point, and the
// step in the workflow that starts it.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { main } from "./remote/readiness.ts";
import { fakeSys, type FakeSysOptions } from "./testing.ts";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const ENTRY = "scripts/windows-run/remote/readiness.ts";
const LAUNCHER = "C:\\Program Files\\Git\\bin\\sh.exe";
const GIT_SH = "C:\\Program Files\\Git\\usr\\bin\\sh.exe";

async function check(
  options: Omit<FakeSysOptions, "home">,
): Promise<{ code: number; sys: ReturnType<typeof fakeSys> }> {
  // No home: the check writes nothing.
  const sys = fakeSys({ home: "", ...options });
  return { code: await main(sys), sys };
}

void test("a ready sh passes and is named, and only sh is checked", async () => {
  const { code, sys } = await check({ shAt: LAUNCHER });
  assert.equal(code, 0);
  assert.equal(
    sys.printed,
    `sh is ready: ${LAUNCHER} (Git's shell: ${GIT_SH})\n`,
  );
  assert.deepEqual(
    sys.probes.map((probe) => probe.command),
    ["sh"],
  );
  // The process tree is windows-run's own check.
  assert.deepEqual(sys.treePids, []);
  assert.equal(sys.listings, 0);
});

void test("an sh that isn't ready fails with the finder's message", async () => {
  const missing = await check({ shAt: null });
  assert.equal(missing.code, 1);
  assert.equal(
    missing.sys.printed,
    "machine not ready: no sh on PATH: add C:\\Program Files\\Git\\usr\\bin to this account's PATH\n",
  );
  const silent = await check({ shSays: null });
  assert.equal(silent.code, 1);
  assert.equal(
    silent.sys.printed,
    `machine not ready: sh at ${GIT_SH} is on PATH but would not run a command\n`,
  );
});

/** Node with only a folder of source on PATH, so git can't be found on any
 * system. */
function nodeWithoutPath(args: readonly string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => name.toUpperCase() !== "PATH",
    ),
  );
  return spawnSync(process.execPath, args, {
    cwd: ROOT,
    env: { ...env, PATH: path.join(ROOT, path.dirname(ENTRY)) },
    encoding: "utf8",
  });
}

void test("run directly it exits non-zero with the message; imported it runs nothing", () => {
  const direct = nodeWithoutPath([ENTRY]);
  assert.equal(direct.status, 1, direct.stderr);
  assert.equal(
    direct.stdout,
    "machine not ready: git --exec-path failed, so Git's own sh can't be found\n",
  );

  const url = pathToFileURL(path.join(ROOT, ENTRY)).href;
  const imported = nodeWithoutPath([
    "--input-type=module",
    "--eval",
    `await import(${JSON.stringify(url)});`,
  ]);
  assert.equal(imported.status, 0, imported.stderr);
  assert.equal(imported.stdout, "");
});

/** The lines of ci.yml that mean something: no comments, no blank lines. */
function workflowLines(): string[] {
  return readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8")
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
}

/** Groups lines under each one that `starts` a group, dropping any before
 * the first. */
function group(
  lines: readonly string[],
  starts: (line: string) => boolean,
): string[][] {
  const groups: string[][] = [];
  for (const line of lines) {
    if (starts(line)) {
      groups.push([line]);
    } else {
      groups.at(-1)?.push(line);
    }
  }
  return groups;
}

const isStep = (line: string): boolean => line.startsWith("      - ");

/** A job's steps as lines, each `*alias` replaced by the step it repeats.
 * Every job here ends with its steps, so they run to the job's last line. */
function stepsOf(
  job: readonly string[],
  allSteps: readonly string[][],
): string[][] {
  const at = job.findIndex((line) => line.startsWith("    steps:"));
  assert.notEqual(at, -1, `${job[0] ?? ""} has steps`);
  return group(job.slice(at + 1), isStep).map((step) => {
    const first = (step[0] ?? "").trim();
    if (!first.startsWith("- *")) {
      return step;
    }
    const anchor = `- &${first.slice("- *".length)}`;
    const named = allSteps.filter((other) => other[0]?.trim() === anchor);
    assert.equal(named.length, 1, `one step is anchored "${anchor}"`);
    return named[0] ?? [];
  });
}

void test("CI's Windows part jobs run the check after Node and before the install", () => {
  const lines = workflowLines();
  const jobs = group(
    lines.slice(lines.indexOf("jobs:") + 1),
    (line) => line.startsWith("  ") && !line.startsWith("   "),
  );
  const allSteps = jobs.flatMap((job) => group(job, isStep));
  const nameOf = (job: readonly string[]): string =>
    job.find((line) => line.startsWith("    name: "))?.trim() ?? "";
  const parts = jobs.filter(
    (job) =>
      job.includes("    runs-on: windows-latest") &&
      nameOf(job).endsWith(" part ${{ matrix.part }}"),
  );
  assert.deepEqual(parts.map(nameOf), [
    "name: check (windows-latest, node 26) part ${{ matrix.part }}",
    "name: standalone (windows-latest) part ${{ matrix.part }}",
  ]);
  for (const job of parts) {
    const steps = stepsOf(job, allSteps);
    const indexOf = (line: string): number =>
      steps.findIndex((step) => step.some((own) => own.trim() === line));
    const ready = indexOf(`run: node ${ENTRY}`);
    assert.notEqual(ready, -1, `${nameOf(job)} runs ${ENTRY}`);
    // The whole step, so nothing can skip it, forgive it or change its shell.
    assert.deepEqual(
      steps[ready]?.map((line) => line.trim()),
      [
        "- &sh-ready",
        "name: Check Git's sh is ready",
        "timeout-minutes: 2",
        `run: node ${ENTRY}`,
      ],
    );
    const node = indexOf("name: Install Node");
    const install = indexOf("run: pnpm install --frozen-lockfile");
    assert.ok(node !== -1 && node < ready, `${nameOf(job)}: after Node`);
    assert.ok(ready < install, `${nameOf(job)}: before the install`);
  }
});
