import { isDeepStrictEqual } from "node:util";
import {
  GATE_SCRIPT,
  PREPARE_SCRIPT,
  READY_SCRIPT,
  MERGE_SCRIPT,
  isTempleBarPrepare,
} from "../../packages/temple-bar/src/init/package-json.ts";
import { manifest, object, prepareCase } from "./expectation.ts";
import type { Snapshot } from "./snapshot.ts";

const PACKAGE_NAME = "@londontypescript/temple-bar";

/** The oldest Node major setup may leave a plain `>=` naming. Written out here
 * on purpose: taken from setup's code, a wrong value there would be expected
 * here too. A test compares it with the package's own `engines.node`. */
const NODE_FLOOR_MAJOR = 26;
export const NODE_FLOOR = `>=${String(NODE_FLOOR_MAJOR)}`;

/** Predicts `engines` from the original alone, and says what each difference
 * breaks: only `node` may change, and only when it is missing or too low. */
function engineFindings(
  original: Record<string, unknown>,
  written: Record<string, unknown>,
): string[] {
  const before = Object.hasOwn(original, "engines")
    ? object(original.engines)
    : {};
  if (before === undefined)
    return isDeepStrictEqual(written.engines, original.engines)
      ? []
      : ["package.json: preserved field engines changed"];
  const after = object(written.engines) ?? {};
  const findings: string[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]))
    if (key !== "node" && !isDeepStrictEqual(after[key], before[key]))
      findings.push(`package.json: preserved engines key ${key} changed`);

  const declared = before.node;
  const found = `found ${after.node === undefined ? "nothing" : JSON.stringify(after.node)}`;
  if (!Object.hasOwn(before, "node")) {
    if (after.node !== NODE_FLOOR)
      findings.push(
        `package.json: missing engines.node must be added as ${NODE_FLOOR}, ${found}`,
      );
    return findings;
  }
  const lowest =
    typeof declared === "string"
      ? /^>=\s*(\d+)(\.\d+)?(\.\d+)?$/.exec(declared.trim())?.[1]
      : undefined;
  const shown = JSON.stringify(declared);
  if (lowest !== undefined && Number(lowest) < NODE_FLOOR_MAJOR) {
    if (after.node !== NODE_FLOOR)
      findings.push(
        `package.json: engines.node ${shown} must be raised to ${NODE_FLOOR}, ${found}`,
      );
  } else if (!isDeepStrictEqual(after.node, declared)) {
    findings.push(
      lowest === undefined
        ? `package.json: engines.node ${shown} is not a plain >= and must be left alone, ${found}`
        : `package.json: engines.node ${shown} is already high enough and must be kept, ${found}`,
    );
  }
  return findings;
}

export function validateManifest(
  snapshot: Snapshot,
  writtenText: string | undefined,
  packedVersion: string,
  pnpmVersion: string,
): {
  readonly findings: string[];
  readonly information: string[];
} {
  const findings: string[] = [];
  const original = manifest(snapshot.files["package.json"]);
  const written = manifest(writtenText);
  if (original === undefined || written === undefined)
    return {
      findings: ["package.json: expected a JSON object after setup"],
      information: [],
    };
  const scripts = object(original.scripts) ?? {};
  const actualScripts = object(written.scripts) ?? {};
  for (const [key, value] of Object.entries(original)) {
    if (["scripts", "devDependencies", "engines"].includes(key)) continue;
    if (!isDeepStrictEqual(written[key], value))
      findings.push(`package.json: preserved field ${key} changed`);
  }
  findings.push(...engineFindings(original, written));
  for (const [key, value] of Object.entries(scripts)) {
    if (key !== "prepare" && !isDeepStrictEqual(actualScripts[key], value))
      findings.push(`package.json: preserved script ${key} changed`);
  }
  for (const [key, value] of Object.entries(
    object(original.devDependencies) ?? {},
  )) {
    if (
      key !== PACKAGE_NAME &&
      !isDeepStrictEqual(object(written.devDependencies)?.[key], value)
    )
      findings.push(`package.json: preserved devDependency ${key} changed`);
  }
  if (actualScripts.gate !== GATE_SCRIPT)
    findings.push(
      `package.json: scripts.gate must be ${JSON.stringify(GATE_SCRIPT)}`,
    );
  if (actualScripts.ready !== READY_SCRIPT)
    findings.push(
      `package.json: scripts.ready must be ${JSON.stringify(READY_SCRIPT)}`,
    );
  if (actualScripts.merge !== MERGE_SCRIPT)
    findings.push(
      `package.json: scripts.merge must be ${JSON.stringify(MERGE_SCRIPT)}`,
    );
  if (object(written.devDependencies)?.[PACKAGE_NAME] !== packedVersion)
    findings.push(
      `package.json: ${PACKAGE_NAME} must be exactly ${packedVersion}`,
    );
  const devManager = object(original.devEngines)?.packageManager;
  if (
    !Object.hasOwn(original, "packageManager") &&
    devManager === undefined &&
    written.packageManager !== `pnpm@${pnpmVersion}`
  )
    findings.push(
      `package.json: packageManager must name running pnpm@${pnpmVersion}`,
    );
  const kind = prepareCase(scripts);
  const prepare = actualScripts.prepare;
  if (kind === "absent" && prepare !== PREPARE_SCRIPT)
    findings.push(
      "package.json: new scripts.prepare must be the shipped hook installer",
    );
  if (kind === "keep" && prepare !== scripts.prepare)
    findings.push("package.json: existing temple-bar scripts.prepare changed");
  if (
    kind === "chain" &&
    (!isTempleBarPrepare(prepare) ||
      typeof prepare !== "string" ||
      !prepare.startsWith((scripts.prepare as string).trim()))
  )
    findings.push(
      "package.json: scripts.prepare must preserve its command and chain the hook installer",
    );
  const layout = (text: string) =>
    `indent=${JSON.stringify(/^[ \t]+(?=\S)/m.exec(text)?.[0] ?? "")}, final newline=${String(text.endsWith("\n"))}`;
  return {
    findings,
    information: [
      `package.json layout (information): ${layout(snapshot.files["package.json"] ?? "")} -> ${layout(writtenText ?? "")}`,
    ],
  };
}
