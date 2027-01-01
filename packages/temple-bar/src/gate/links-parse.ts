// Picks local targets and undefined labels out of a document's tokens. Both
// integrity checks use this one walk, so code, comments and HTML raw-text
// examples have one interpretation.
import type { LocalTarget } from "./links.ts";
import { readMarkdownDocument, type MarkdownToken } from "./markdown-reader.ts";
import type { UndefinedLabel } from "./undefined-labels.ts";

const NOT_LOCAL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;
const ESCAPED_PUNCTUATION = /\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g;
const HTML_TAG =
  /<!--[\s\S]*?(?:-->|$)|<![^>]*>|<\?[^>]*>|<\/?([a-z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi;
const HTML_ATTRIBUTE =
  /([^\s=<>/'"]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

interface ParseState {
  rawText?: string;
  readonly definitions: Map<string, LocalTarget>;
  readonly references: Set<string>;
  /** The pieces of Markdown found inside HTML raw text, in document order. */
  readonly rawTextTokens: MarkdownToken[];
}

function descendant(
  token: MarkdownToken | undefined,
  type: string,
): MarkdownToken | undefined {
  for (const child of token?.children ?? []) {
    if (child.type === type) {
      return child;
    }
    const found = descendant(child, type);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function label(token: MarkdownToken | undefined): string {
  // Container prefixes are not part of multiline reference labels.
  return (
    token?.children
      .filter((child) => child.type !== "blockQuotePrefix")
      .map((child) => child.text)
      .join("") ?? ""
  )
    .replace(/[\t\n\r ]+/g, " ")
    .replace(/^ | $/g, "")
    .toLowerCase()
    .toUpperCase();
}

function addLink(targets: LocalTarget[], line: number, raw: string): void {
  const target = raw.trim();
  if (target !== "" && !NOT_LOCAL.test(target)) {
    targets.push({ line, target, kind: "link" });
  }
}

function htmlTargets(
  html: string,
  line: number,
  targets: LocalTarget[],
  state: ParseState,
): void {
  // Every tag ends in ">", so nothing after the last one matters. Searching it
  // anyway would read to the end again from each "<".
  const text = html.slice(0, html.lastIndexOf(">") + 1);
  const tags = new RegExp(HTML_TAG);
  // Counted onwards from the last attribute, never from the start again, so a
  // long block with many links stays quick.
  let counted = 0;
  let current = line;
  let tag: RegExpExecArray | null;
  while (tags.lastIndex < text.length) {
    if (state.rawText !== undefined) {
      const closing = new RegExp(`</${state.rawText}\\s*>`, "gi");
      closing.lastIndex = tags.lastIndex;
      const end = closing.exec(text);
      if (end === null) {
        return;
      }
      tags.lastIndex = end.index + end[0].length;
      delete state.rawText;
    }
    tag = tags.exec(text);
    if (tag === null) {
      return;
    }
    const name = tag[1];
    if (name === undefined || tag[0].startsWith("</")) {
      continue;
    }
    // Scan whole attributes: href-looking text inside another value is prose.
    const attributes = tag[0].slice(1 + name.length, -1);
    for (const attribute of attributes.matchAll(HTML_ATTRIBUTE)) {
      if (/^(?:href|src)$/i.test(attribute[1] ?? "")) {
        const position = tag.index + 1 + name.length + attribute.index;
        current += text.slice(counted, position).split(/\r\n|\r|\n/).length - 1;
        counted = position;
        addLink(
          targets,
          current,
          attribute[2] ?? attribute[3] ?? attribute[4] ?? "",
        );
      }
    }
    // These elements contain raw text, where tag-looking strings are examples.
    if (/^(?:script|style|textarea)$/i.test(name)) {
      state.rawText = name;
    }
  }
}

function readTokens(
  tokens: readonly MarkdownToken[],
  targets: LocalTarget[],
  state: ParseState,
): void {
  // A list of what is left to read, last first, not recursion: a file can nest
  // quotes deeply enough to run out of call stack.
  const pending = [...tokens].reverse();
  const readChildren = ({ children }: MarkdownToken): void => {
    for (let index = children.length - 1; index >= 0; index--) {
      const child = children[index];
      if (child !== undefined) {
        pending.push(child);
      }
    }
  };
  let token: MarkdownToken | undefined;
  while ((token = pending.pop()) !== undefined) {
    const { line } = token;
    if (token.type === "htmlFlow" || token.type === "htmlText") {
      htmlTargets(token.text, line, targets, state);
    } else if (state.rawText !== undefined) {
      if (token.children.length === 0) {
        state.rawTextTokens.push(token);
      }
      readChildren(token);
    } else if (token.type === "definition") {
      const name = label(descendant(token, "definitionLabelString"));
      const destination = descendant(token, "definitionDestinationString");
      // Rendering selects the first definition. Unused definitions and later
      // duplicates do not create a navigable link.
      if (destination !== undefined && !state.definitions.has(name)) {
        state.definitions.set(name, {
          line: destination.line,
          target: destination.text.replace(ESCAPED_PUNCTUATION, "$1"),
          kind: "link",
        });
      }
    } else if (token.type === "resourceDestinationString") {
      addLink(targets, line, token.text.replace(ESCAPED_PUNCTUATION, "$1"));
    } else if (token.type === "link" || token.type === "image") {
      if (!token.children.some((child) => child.type === "resource")) {
        // A nested image can have its own reference. Only this link's direct
        // reference or label selects its definition; its children are read
        // separately.
        const reference = token.children.find(
          (child) => child.type === "reference",
        );
        const text = token.children.find((child) => child.type === "label");
        state.references.add(
          label(
            descendant(reference, "referenceString") ??
              descendant(text, "labelText"),
          ),
        );
      }
      readChildren(token);
    } else if (token.type !== "codeText") {
      readChildren(token);
    }
  }
}

/** Whether `offset` falls inside one of `tokens`, which are in document order
 * and don't overlap. */
function isInside(tokens: readonly MarkdownToken[], offset: number): boolean {
  let low = 0;
  let high = tokens.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if ((tokens[middle]?.end ?? 0) > offset) {
      high = middle;
    } else {
      low = middle + 1;
    }
  }
  return (tokens[low]?.start ?? Infinity) <= offset;
}

/** What both integrity checks need from one document: its local destinations
 * and its undefined labels. Lines count any front matter. */
export function readMarkdown(markdown: string): {
  targets: LocalTarget[];
  undefinedLabels: UndefinedLabel[];
} {
  const document = readMarkdownDocument(markdown);
  const targets: LocalTarget[] = [];
  const state: ParseState = {
    definitions: new Map(),
    references: new Set(),
    rawTextTokens: [],
  };
  readTokens(document.tokens, targets, state);
  for (const reference of state.references) {
    const definition = state.definitions.get(reference);
    if (definition !== undefined) {
      addLink(targets, definition.line, definition.target);
    }
  }
  return {
    targets: targets.sort((a, b) => a.line - b.line),
    // The parser finds labels inside raw text too, before this walk knows
    // where that text ends. Raw text still open at the end of the file leaves
    // none of them certain.
    undefinedLabels:
      state.rawText === undefined
        ? document.undefinedLabels.filter(
            ({ offset }) => !isInside(state.rawTextTokens, offset),
          )
        : [],
  };
}

/** Local destinations in rendered Markdown, excluding
 * comments, front matter and code blocks. Definitions retain their own line. */
export function extractLocalTargets(markdown: string): LocalTarget[] {
  return readMarkdown(markdown).targets;
}
