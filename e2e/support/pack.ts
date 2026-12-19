// Builds and packs both packages the way a release does: compile each with
// its own tsconfig.build.json, stage the package.json next to dist/, and
// `npm pack` it. The tarballs are what the test installs, so the test sees
// exactly what npm would publish (the `files` list, the bin, dist only).

import { cpSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, run, type RunResult } from "./run.ts";

const repoRoot = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

/** The most the four commands may take between them. A test can run this as
 * a command of its own (pnpm pack:local), which a stop from outside wouldn't
 * reach into, since each of the four leads its own process group. So they
 * share one limit, below run()'s default, and always end first. */
const PACK_BUDGET = 180_000;

export interface Tarballs {
  readonly templeBar: string;
  readonly createTempleBar: string;
}

/** Runs one named step of packing, within what is left of the budget. */
type PackStep = (
  name: string,
  command: string,
  args: readonly string[],
  cwd: string,
) => Promise<RunResult>;

async function buildAndPack(
  step: PackStep,
  packageDir: string,
  stageDir: string,
  outDir: string,
): Promise<string> {
  const name = path.basename(packageDir);
  // Emptied first: the compiler never removes output for a source file that
  // was deleted or renamed, so a reused folder would pack stale code.
  rmSync(stageDir, { recursive: true, force: true });
  mkdirSync(stageDir, { recursive: true });
  const tsc = path.join(repoRoot, "node_modules", "typescript", "bin", "tsc");
  const build = await step(
    `pack: build ${name}`,
    process.execPath,
    [tsc, "-p", "tsconfig.build.json", "--outDir", path.join(stageDir, "dist")],
    packageDir,
  );
  if (build.code !== 0) {
    throw new Error(`build failed in ${packageDir}\n${describe(build)}`);
  }
  cpSync(
    path.join(packageDir, "package.json"),
    path.join(stageDir, "package.json"),
  );

  const pack = await step(
    `pack: npm pack ${name}`,
    "npm",
    ["pack", "--json", "--pack-destination", outDir],
    stageDir,
  );
  if (pack.code !== 0) {
    throw new Error(`npm pack failed in ${stageDir}\n${describe(pack)}`);
  }
  const [packed] = JSON.parse(pack.stdout) as { filename: string }[];
  if (!packed) {
    throw new Error(`npm pack reported nothing\n${describe(pack)}`);
  }
  return path.join(outDir, packed.filename);
}

/** Builds and packs both packages under `workDir`; returns the tarballs. */
export async function packBoth(workDir: string): Promise<Tarballs> {
  const outDir = path.join(workDir, "tarballs");
  mkdirSync(outDir, { recursive: true });
  const packages = path.join(repoRoot, "packages");
  const ends = Date.now() + PACK_BUDGET;
  const step: PackStep = (name, command, args, cwd) =>
    run(command, args, {
      cwd,
      env: process.env,
      step: name,
      // At least a moment, so a step with nothing left is named too.
      deadline: Math.max(ends - Date.now(), 1),
    });
  return {
    templeBar: await buildAndPack(
      step,
      path.join(packages, "temple-bar"),
      path.join(workDir, "stage", "temple-bar"),
      outDir,
    ),
    createTempleBar: await buildAndPack(
      step,
      path.join(packages, "create-temple-bar"),
      path.join(workDir, "stage", "create-temple-bar"),
      outDir,
    ),
  };
}
