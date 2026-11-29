// The verdict's CodeQL rows: for each language the default branch has, or
// default setup already scans, whether it is covered and analysed, and if
// not, why and what to do. Pure: it reads only the verification read and
// what the CodeQL step did on this run.

import { canonicalLanguages } from "./codeql-languages.ts";
import {
  isCovered,
  languageStatus,
  type CompletedRun,
} from "./codeql-analyses.ts";
import type { CodeQlStep } from "./code-scanning.ts";
import { listed, type Item } from "./protection-items.ts";
import type { ProtectionState } from "./protection-state.ts";
import { RERUN_INIT } from "./requirements.ts";

/** Every language CodeQL must have analysed: the branch's, plus any
 * default setup scans (one GitHub added itself must be analysed too).
 * Undefined while any of them is unknown. */
export function languagesToAnalyse(
  state: ProtectionState,
): readonly string[] | undefined {
  const { languages, defaultSetup } = state;
  if (languages === undefined || defaultSetup === undefined) {
    return undefined;
  }
  return [
    ...new Set([...languages.languages, ...canonicalLanguages(scanned(state))]),
  ];
}

function scanned(state: ProtectionState): readonly string[] {
  return state.defaultSetup?.state === "configured"
    ? state.defaultSetup.languages
    : [];
}

const NOTHING_TO_SCAN =
  "CodeQL has nothing to scan on the default branch yet (no workflows, " +
  "TypeScript or JavaScript), so setup left it alone. Once setup's pull " +
  `request has merged, run ${RERUN_INIT} again to set the languages it scans.`;

const TRUNCATED =
  "The default branch has more files than GitHub returns in one read, so " +
  "setup can't tell whether it holds TypeScript or JavaScript for CodeQL to " +
  'scan. If it does, add "JavaScript/TypeScript" under Settings > Advanced ' +
  `Security > CodeQL analysis, then run ${RERUN_INIT} again.`;

function failedRun(run: CompletedRun, languages: readonly string[]): string {
  return (
    `CodeQL's latest run on the default branch ended "${run.conclusion}", ` +
    `after its last good analysis for ${listed(languages)}: ${run.url}. ` +
    `Fix what it reports, then run ${RERUN_INIT} again.`
  );
}

/** Groups languages by row, so each row prints once naming them all. */
class Rows {
  readonly #byRow = new Map<string, string[]>();
  add(key: string, language: string): void {
    this.#byRow.set(key, [...(this.#byRow.get(key) ?? []), language]);
  }
  get(key: string): readonly string[] {
    return this.#byRow.get(key) ?? [];
  }
}

/** The CodeQL rows. `bootstrap`: the judge workflow isn't on the default
 * branch yet, so nothing for CodeQL to scan there is only pending. */
export function codeQlItems(
  state: ProtectionState,
  step: CodeQlStep | undefined,
  bootstrap: boolean,
): Item[] {
  const { languages, defaultSetup, analyses, runs } = state;
  const toAnalyse = languagesToAnalyse(state);
  if (
    languages === undefined ||
    defaultSetup === undefined ||
    analyses === undefined ||
    runs === undefined ||
    toAnalyse === undefined
  ) {
    return [];
  }
  const items: Item[] = [];
  if (languages.unsure) {
    items.push({ row: "N21", text: TRUNCATED });
  }
  if (bootstrap && !languages.unsure && languages.languages.length === 0) {
    items.push({ row: "P1b", text: NOTHING_TO_SCAN });
  }
  const accepted = step?.kind === "accepted" ? step : undefined;
  const off = defaultSetup.state === "not-configured";
  // Only a change that turned CodeQL on excuses it being off now: one that
  // only added a language says nothing about the languages it left alone.
  if (off && accepted?.turnedOn !== true && languages.languages.length > 0) {
    items.push({ row: "N7", text: "CodeQL code scanning is off." });
  }
  const list = scanned(state);
  const rows = new Rows();
  let failed: CompletedRun | undefined;
  for (const language of toAnalyse) {
    const covered = isCovered(list, language);
    const status = languageStatus(language, covered, analyses, runs);
    const added = accepted?.added.includes(language) === true;
    const evidence =
      covered || runs.underWay !== undefined || (accepted?.runId ?? 0) !== 0;
    if (status.kind === "failed-analysis") {
      items.push({
        row: "N4",
        text:
          `CodeQL's latest analysis of the default branch for ${language} ` +
          `failed: ${status.error}. Fix what it reports (the CodeQL run in ` +
          `the repository's Actions tab), then run ${RERUN_INIT} again.`,
      });
    } else if (status.kind === "failed-run") {
      failed = status.run;
      rows.add("N4", language);
    } else if (status.kind === "analysed") {
      continue;
    } else if (added) {
      rows.add(evidence ? "P2a" : "N6b", language);
    } else if (status.kind === "none") {
      rows.add(runs.underWay === undefined ? "N5" : "P2b", language);
    } else if (!off || accepted?.turnedOn === true) {
      rows.add(runs.underWay === undefined ? "N6" : "P2c", language);
    }
  }
  if (failed !== undefined) {
    items.push({ row: "N4", text: failedRun(failed, rows.get("N4")) });
  }
  const url = runs.underWay ?? "";
  const texts: readonly [Item["row"], (langs: string) => string][] = [
    [
      "N5",
      (langs) =>
        `CodeQL scans ${langs} but hasn't analysed the default branch for ` +
        `${rows.get("N5").length === 1 ? "it" : "them"}, and no CodeQL run ` +
        "is under way. Check CodeQL's runs in the repository's Actions tab " +
        "and its setup under Settings > Advanced Security, then run " +
        `${RERUN_INIT} again.`,
    ],
    [
      "N6",
      (langs) =>
        list.length === 0
          ? `CodeQL scans no language, though the default branch has ${langs}.`
          : `CodeQL doesn't scan ${langs}, which the default branch has.`,
    ],
    [
      "N6b",
      (langs) =>
        "GitHub accepted setup's change to CodeQL, but it still doesn't " +
        `scan ${langs} and no CodeQL run is under way. Check its setup ` +
        `under Settings > Advanced Security, then run ${RERUN_INIT} again.`,
    ],
    [
      "P2a",
      (langs) =>
        "CodeQL hasn't analysed the default branch yet: setup has just " +
        (accepted?.turnedOn === true
          ? `turned it on for ${langs}.`
          : `added ${langs} to the languages it scans.`) +
        " Once that analysis has finished (the CodeQL run in the " +
        `repository's Actions tab), run ${RERUN_INIT} again.`,
    ],
    [
      "P2b",
      (langs) =>
        `CodeQL hasn't analysed the default branch for ${langs} yet, and ` +
        `its run is under way: ${url}. Once it has finished, run ` +
        `${RERUN_INIT} again.`,
    ],
    [
      "P2c",
      (langs) =>
        `CodeQL doesn't scan ${langs} yet, but a CodeQL run is under way ` +
        `(${url}) and GitHub may be setting its languages itself, so setup ` +
        `left them alone. Once the run has finished, run ${RERUN_INIT} ` +
        "again: it offers to add any that are still missing.",
    ],
  ];
  for (const [row, text] of texts) {
    const langs = rows.get(row);
    if (langs.length > 0) {
      items.push({ row, text: text(listed(langs)) });
    }
  }
  return items;
}
