// What a package's scripts hold, read as text: a script's words, and the
// other script of the package a command runs. Enough to follow one script
// into another, and never a shell parser. What a linter's own command has to
// look like is lint-warnings.ts's.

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
