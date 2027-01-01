// Finds links and images that name a label nobody defined. Markdown reads
// `[text][missing]` as plain text, so the parser reports nothing for one: this
// extension notes each closing bracket the parser turned down.
import { labelEnd } from "micromark-core-commonmark";
import type {
  Construct,
  Extension,
  State,
  Token,
  TokenizeContext,
} from "micromark-util-types";

const CLOSING_BRACKET = 93;

interface Point {
  readonly line: number;
  readonly column: number;
  readonly offset: number;
}

export interface UndefinedLabel extends Point {
  /** The label that has no definition, as the document writes it. */
  readonly name: string;
  /** The whole reference, from its first bracket to its last. */
  readonly text: string;
}

interface Brackets {
  /** `[a]` alone is ordinary prose. `[a][]` and `[a][b]` can only be meant as
   * references. */
  kind: "shortcut" | "collapsed" | "full";
  readonly start: Point;
  end: Point;
  readonly name: string;
}

/** The opening bracket nearest the end of `events`, and the plain text after
 * it. Undefined when there is none, or when another closing bracket comes
 * first: a label can't hold one. Stopping there also keeps the work linear in
 * a document of nothing but closing brackets. */
function lastBrackets(
  context: TokenizeContext,
  markdown: string,
): { opening: Token; parts: string[] } | undefined {
  const parts: string[] = [];
  for (let index = context.events.length - 1; index >= 0; index--) {
    const [kind, token] = context.events[index] ?? [];
    if (kind !== "enter" || token === undefined) {
      continue;
    }
    if (token.type === "labelLink" || token.type === "labelImage") {
      return { opening: token, parts: parts.reverse() };
    }
    if (token.type === "data" || token.type === "lineEnding") {
      const text = markdown.slice(token.start.offset, token.end.offset);
      if (text.includes("]")) {
        return undefined;
      }
      parts.push(text);
    }
  }
  return undefined;
}

/** An extension for one parse of `markdown`, and the labels it has found once
 * that parse is over. */
export function undefinedLabels(markdown: string): {
  extension: Extension;
  found: () => UndefinedLabel[];
} {
  const brackets: Brackets[] = [];

  function note(context: TokenizeContext): void {
    const last = lastBrackets(context, markdown);
    const end = context.events.at(-1)?.[1].end;
    if (last === undefined || end === undefined) {
      return;
    }
    const { opening, parts } = last;
    let kind: Brackets["kind"] = "shortcut";
    let start: Point = opening.start;
    const previous = brackets.at(-1);
    if (previous?.end.offset === start.offset) {
      if (parts.length === 0) {
        previous.kind = "collapsed";
        previous.end = { ...end };
      } else {
        kind = "full";
        start = previous.start;
        brackets.pop();
      }
    }
    const name = parts.join("");
    if (name.trim() !== "") {
      // The parser moves its own points later, so these are copies.
      brackets.push({ kind, start: { ...start }, end: { ...end }, name });
    }
  }

  // The parser's own closing bracket, under another name so that only the
  // original is switched off. Its object is shared by every parse in the
  // process, so it is copied and never changed.
  const closingBracket: Construct = {
    ...labelEnd,
    name: "templeBarLabelEnd",
    tokenize(effects, ok, nok) {
      const refused: State = (code) => {
        note(this);
        return nok(code);
      };
      return labelEnd.tokenize.call(this, effects, ok, refused);
    },
  };

  return {
    extension: {
      disable: { null: ["labelEnd"] },
      text: { [CLOSING_BRACKET]: closingBracket },
    },
    found: () =>
      brackets
        .filter(({ kind }) => kind !== "shortcut")
        .map(({ start, end, name }) => ({
          line: start.line,
          column: start.column,
          offset: start.offset,
          name,
          text: markdown.slice(start.offset, end.offset),
        })),
  };
}
