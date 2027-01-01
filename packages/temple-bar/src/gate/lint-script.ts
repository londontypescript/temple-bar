// What a package's scripts hold, read as text: a script's words, and the
// other script of the package a command runs, and the hand-offs the gate
// can't follow. Enough to follow one script into another, and never a shell
// parser. What a linter's own command has to look like is lint-warnings.ts's.

export type Scripts = Readonly<Record<string, unknown>>;

export interface Word {
  /** As written, quotes included: an assignment is only one unquoted. */
  readonly raw: string;
  /** With its quotes removed, as the command receives it. */
  readonly value: string;
}

export function scriptText(scripts: Scripts, name: string): string | undefined {
  const text = Object.hasOwn(scripts, name) ? scripts[name] : undefined;
  return typeof text === "string" ? text : undefined;
}

/** The script a command runs when it is exactly `pnpm run X`, `pnpm X` or
 * `npm run X` and X is a script in the same package, its words read as
 * anywhere else. One holding a character the grammar never reads (a
 * trailing line break, say) is still matched by its words, so that what it
 * runs is read too; `expand` keeps it, to be refused. */
export function referenced(text: string, scripts: Scripts): string | undefined {
  const words = splitWords(text, /\s/)?.map((word) => word.value) ?? [];
  const [first, second, third] = words;
  let name: string | undefined;
  if (words.length === 3 && (first === "pnpm" || first === "npm")) {
    name = second === "run" ? third : undefined;
  } else if (words.length === 2 && first === "pnpm" && second !== "run") {
    name = second;
  }
  return name !== undefined && scriptText(scripts, name) !== undefined
    ? name
    : undefined;
}

/** `text` split into words at each `separator` outside quotes, the quotes
 * removed from each word's value; undefined when a quote is left open. */
export function splitWords(
  text: string,
  separator: RegExp,
): Word[] | undefined {
  const words: Word[] = [];
  let raw = "";
  let value = "";
  let started = false;
  let quote: string | undefined;
  for (const char of text) {
    if (quote !== undefined) {
      raw += char;
      if (char === quote) {
        quote = undefined;
      } else {
        value += char;
      }
    } else if (separator.test(char)) {
      if (started) {
        words.push({ raw, value });
      }
      raw = "";
      value = "";
      started = false;
    } else {
      raw += char;
      started = true;
      if (char === "'" || char === '"') {
        quote = char;
      } else {
        value += char;
      }
    }
  }
  if (quote !== undefined) {
    return undefined;
  }
  if (started) {
    words.push({ raw, value });
  }
  return words;
}

export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** What a script can hand the linting to that the gate can't follow. */
type HandOffTarget = "a pnpm workspace run" | "turbo" | "nx";

export interface HandOff {
  readonly command: string;
  readonly to: HandOffTarget;
  /** The way down from the script first read to the one holding `command`. */
  readonly chain: readonly string[];
}

/** Every hand-off the gate can't follow in the script `name`, however many
 * scripts away. Each script is visited once, so a loop ends. */
export function handOffs(scripts: Scripts, name: string): HandOff[] {
  const seen = new Set<string>();
  const search = (script: string, above: readonly string[]): HandOff[] => {
    const text = scriptText(scripts, script);
    if (text === undefined || seen.has(script)) {
      return [];
    }
    seen.add(script);
    const chain = [...above, script];
    return commandsOf(text).flatMap((command) => {
      // Before the scripts `referenced` knows: `pnpm m` is pnpm's own
      // command even in a package with a script named "m".
      const runs = whatRuns(command, scripts);
      if (runs !== undefined && "to" in runs) {
        return [{ command: command.trim(), to: runs.to, chain }];
      }
      const target = runs?.script ?? referenced(command, scripts);
      return target === undefined ? [] : search(target, chain);
    });
  };
  return search(name, []);
}

/** Every command in `text`, whatever joins them outside quotes: a hand-off
 * after a ";" is still one the gate can't follow. */
function commandsOf(text: string): string[] {
  const commands = splitWords(quotesOnly(text), /[;&|()\r\n]/);
  return commands?.map((word) => word.raw) ?? [];
}

/** A quoted stretch, a line continuation, an escaped character, or a comment,
 * which starts only where a word would. */
const SHELL_TEXT =
  /'[^']*'|"((?:\\.|[^"\\])*)"|\\\n|\\(.)|(?<![^\s;&|()]|\\.)#[^\n]*/gs;

/** `text` with the same words, written with quotes alone, which is all
 * `splitWords` knows: comments and line continuations go, and an escaped
 * character is quoted instead, so an escaped ";" joins no commands. */
function quotesOnly(text: string): string {
  return text.replace(
    SHELL_TEXT,
    (found, quoted: string | undefined, escaped: string | undefined) => {
      if (found.startsWith("'")) {
        return found;
      }
      const inner = quoted?.replace(/\\(?:\n|([$`"\\]))/g, "$1") ?? escaped;
      return inner === undefined ? "" : `"${inner.replaceAll('"', `"'"'"`)}"`;
    },
  );
}

/** The hand-off a command makes, or the package's own script when that is
 * what a runner's name stands for; undefined for any other command. Reads
 * past leading assignments, `cross-env`, `npx` and `pnpm exec`/`dlx`, in
 * any order. */
function whatRuns(
  command: string,
  scripts: Scripts,
): { to: HandOffTarget } | { script: string } | undefined {
  let rest = splitWords(command, /\s/)?.map((word) => word.value) ?? [];
  for (;;) {
    while (ASSIGNMENT.test(rest[0] ?? "")) {
      rest = rest.slice(1);
    }
    const name = programName(rest[0]);
    rest = rest.slice(1);
    if (isTaskRunner(name)) {
      return { to: name };
    }
    if (name === "npx") {
      rest = pastOptions(rest, NPX_VALUE_OPTIONS).rest;
    } else if (name === "pnpm") {
      const before = pastOptions(rest, PNPM_VALUE_OPTIONS);
      const [subcommand] = before.rest;
      const isRun = subcommand === "run" || subcommand === "run-script";
      // pnpm reads its own options up to the script's name, on both sides
      // of `run`, and passes on everything after the name.
      const own = isRun
        ? pastOptions(before.rest.slice(1), PNPM_VALUE_OPTIONS)
        : before;
      if (before.workspace || own.workspace || isRecursiveCommand(subcommand)) {
        return { to: "a pnpm workspace run" };
      }
      rest = own.rest;
      if (subcommand === "exec") {
        rest = rest.slice(rest[1] === "--" ? 2 : 1);
      } else if (subcommand === "dlx") {
        rest = pastOptions(rest.slice(1), PNPM_VALUE_OPTIONS).rest;
      } else {
        // `pnpm turbo` runs the package's own "turbo" script when it has
        // one, and only otherwise the program; `pnpm run` never does. In
        // another folder, this package's scripts say nothing.
        const [script] = rest;
        if (
          script !== undefined &&
          !before.elsewhere &&
          !own.elsewhere &&
          scriptText(scripts, script) !== undefined
        ) {
          return isTaskRunner(script) ? { script } : undefined;
        }
        if (isRun) {
          return undefined;
        }
      }
    } else if (name !== "cross-env") {
      return undefined;
    }
  }
}

/** pnpm's subcommand for a workspace run, `pnpm recursive run lint`, by each
 * of its names. pnpm never runs a script by these names without `run`. */
function isRecursiveCommand(name: string | undefined): boolean {
  return name === "recursive" || name === "multi" || name === "m";
}

function isTaskRunner(name: string | undefined): name is "turbo" | "nx" {
  return name === "turbo" || name === "nx";
}

/** The program a word runs, without its `node_modules/.bin/` folder or the
 * version `npx` and `pnpm dlx` allow (`turbo@2`). */
function programName(word: string | undefined): string | undefined {
  return word
    ?.replace(/^(?:.*\/)?node_modules\/\.bin\//, "")
    .replace(/(?!^)@.*$/, "");
}

/** pnpm's options that take the next word as their value and can come before
 * a script's name, so that word isn't read as the script. From
 * `pnpm help run`, `pnpm help dlx` and pnpm's own global option list. */
const PNPM_VALUE_OPTIONS: ReadonlySet<string> = new Set(
  (
    "C dir prefix F filter filter-prod loglevel reporter test-pattern " +
    "changed-files-ignore-pattern workspace-packages workspace-concurrency " +
    "resume-from use-node-version package allow-build"
  ).split(" "),
);

/** The same for npx, which takes any npm setting before the program: those
 * npm's own definitions (`@npmcli/config`) don't type as true or false, less
 * the ones only for another command, such as publishing or searching. */
const NPX_VALUE_OPTIONS: ReadonlySet<string> = new Set(
  (
    "p package c call w workspace C prefix L location cache cache-max " +
    "cache-min userconfig globalconfig registry reg replace-registry-host " +
    "script-shell shell node-options loglevel logs-dir logs-max before " +
    "min-release-age min-release-age-exclude tag omit include only also " +
    "install-strategy allow-directory allow-file allow-git allow-remote " +
    "allow-scripts audit-level cpu os libc ca cafile cert key proxy " +
    "https-proxy noproxy local-address maxsockets fetch-retries " +
    "fetch-retry-factor fetch-retry-maxtimeout fetch-retry-mintimeout " +
    "fetch-timeout scope otp auth-type user-agent node-gyp git umask"
  ).split(" "),
);

/** What makes pnpm run in another folder, whose scripts aren't these. */
const ELSEWHERE = /^(?:C|dir|prefix|w|workspace-root)$/;

/** pnpm's one-letter options. Several can share a dash: `-rs` is `-r -s`. */
const PNPM_LETTERS = /^(?!dir$)[CDEFHLOPSdfghilprsvw]+$/;

/** Whether an option makes pnpm run across the workspace, by any spelling of
 * `--recursive`, which `--parallel` turns on too, and of `--filter` and
 * `--filter-prod`. pnpm takes each with one dash or two. `false` turns the
 * first two off, and is a package's name to the filters. */
function isWorkspaceOption(option: string, value: string | undefined): boolean {
  const letters = PNPM_LETTERS.test(option) ? option : "";
  return (
    option === "filter" ||
    option === "filter-prod" ||
    letters.includes("F") ||
    (value !== "false" &&
      (option === "recursive" ||
        option === "parallel" ||
        letters.includes("r")))
  );
}

/** A runner's words after its own leading options, whether one of those makes
 * pnpm run across the workspace, and whether one makes it run elsewhere. */
function pastOptions(
  words: readonly string[],
  valueOptions: ReadonlySet<string>,
): { workspace: boolean; elsewhere: boolean; rest: string[] } {
  let workspace = false;
  let elsewhere = false;
  let index = 0;
  while (words[index]?.startsWith("-") === true) {
    const word = words[index] ?? "";
    index += 1;
    if (word === "--") {
      break;
    }
    const [, option = "", joined] = /^-+([^=]*)(?:=(.*))?$/s.exec(word) ?? [];
    let value = joined;
    const next = words[index];
    // A word starting with a dash is read as the next option, as pnpm does
    // for most. Any option may be followed by true or false, and --color by
    // its own values.
    if (
      value === undefined &&
      next !== undefined &&
      (next === "true" ||
        next === "false" ||
        (option === "color" && /^(?:always|auto|never)$/.test(next)) ||
        (valueOptions.has(option) && !next.startsWith("-")))
    ) {
      value = next;
      index += 1;
    }
    workspace ||= isWorkspaceOption(option, value);
    elsewhere ||= value !== "false" && ELSEWHERE.test(option);
  }
  return { workspace, elsewhere, rest: words.slice(index) };
}
