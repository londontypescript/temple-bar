// Reads a pull request description the way GitHub renders it. HTML comments,
// code blocks and code spans are where templates put placeholders and where
// people paste examples, so text inside them neither closes an issue nor
// counts as a written reason, and a bullet there is no change. Everything
// that reads the description goes through this one scan, so no two readers
// can disagree about which text is real. They differ only in what they need
// back: the checks read it with code spans masked (`proseLines`), and the
// squash message copies it as written (`visibleLines`).
//
// The rules for quotes, list items, headings, fences and indented code are
// CommonMark's. These parts of it are left out, because a description rarely
// needs them:
//   - a code span is only found within one line;
//   - a fence counts inside an HTML block such as `<details>`, even without
//     the blank line GitHub wants before it;
//   - a list item may start with more than one blank line.

/** Stands in for a code span. It is not whitespace, so a line whose only
 * content is code still has content; and it is not a word character or
 * `#`, so it can never become part of a closing keyword or an issue
 * reference. */
export const CODE_SPAN = "\uE000";

/** A fence opens on a line of three or more backticks or tildes, indented
 * by at most three spaces. A backtick fence's info string can't hold a
 * backtick, or the line is inline code instead. */
const FENCE_OPEN = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
const INDENTED_CODE = /^ {4}/;
const QUOTE_MARKER = /^ {0,3}> ?/;
const LIST_MARKER = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?= |$)/;
/** A list item right under paragraph text, with no blank line between, has to
 * be a bullet or start at 1, and have content: otherwise a wrapped sentence
 * whose next line starts "2." or "-" would turn into a list. */
const LIST_MARKER_UNDER_PARAGRAPH = /^ {0,3}(?:[-*+]|0{0,8}1[.)])(?= +[^ ])/;
/** The marker of a list item at the margin. */
const TOP_LEVEL_MARKER = /^(?:[-*+]|\d{1,9}[.)]) /;
const HEADING = /^ {0,3}#{1,6}(?: |$)/;
/** A rule across the page: three or more of one character, spaces allowed.
 * `* * *` is one, not a list. */
const RULE = /^ {0,3}(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/;
/** Under paragraph text, this makes that text a heading. */
const UNDERLINE = /^ {0,3}(?:=+|-+) *$/;
const COMMENT_BLOCK = /^ {0,3}<!--/;

interface Fence {
  readonly marker: string;
  readonly length: number;
}

/** A fence closes on a run of its own character at least as long as the one
 * that opened it, indented by at most three spaces, with nothing after. */
function closesFence(line: string, fence: Fence): boolean {
  const run = /^ {0,3}(`+|~+) *$/.exec(line)?.[1];
  return run?.startsWith(fence.marker) === true && run.length >= fence.length;
}

/** What a line can be inside: a blockquote, or a list item, given as the
 * number of columns its content is indented by. */
type Container = "quote" | number;

/** The line as its container's content sees it, without the `>` or the
 * item's indentation; undefined when the line isn't in the container. A
 * blank line never ends a list item, and always ends a quote. */
function within(container: Container, line: string): string | undefined {
  if (container === "quote") {
    const marker = QUOTE_MARKER.exec(line)?.[0];
    return marker === undefined ? undefined : line.slice(marker.length);
  }
  if (line.trim() === "") {
    return "";
  }
  return line.startsWith(" ".repeat(container))
    ? line.slice(container)
    : undefined;
}

/** The quotes and list items that start on this line, outermost first, and
 * what is left of the line inside them. `underParagraph` is true when the
 * line would otherwise carry on the paragraph above it. */
function startContainers(
  line: string,
  underParagraph: boolean,
): {
  readonly started: readonly Container[];
  readonly rest: string;
} {
  const started: Container[] = [];
  let rest = line;
  for (;;) {
    const quoted = within("quote", rest);
    if (quoted !== undefined) {
      started.push("quote");
      rest = quoted;
      continue;
    }
    const pattern =
      underParagraph && started.length === 0
        ? LIST_MARKER_UNDER_PARAGRAPH
        : LIST_MARKER;
    const marker = RULE.test(rest) ? undefined : pattern.exec(rest)?.[0];
    if (marker === undefined) {
      return { started, rest };
    }
    // Content starts at the text, unless it is so far along that it is
    // indented code: then one space belongs to the marker.
    const gap = rest.slice(marker.length).search(/[^ ]/);
    const width = marker.length + (gap >= 1 && gap <= 4 ? gap : 1);
    started.push(width);
    rest = rest.slice(width);
  }
}

/** Tabs as the spaces they stand for, to the next multiple of four columns,
 * so indentation can be counted. */
function expandTabs(line: string): string {
  let out = "";
  for (const char of line) {
    out += char === "\t" ? " ".repeat(4 - (out.length % 4)) : char;
  }
  return out;
}

interface Inline {
  /** The line with its code spans masked. */
  readonly masked: string;
  /** The line as written, less its comments. */
  readonly visible: string;
  /** True when an HTML comment opened on this line and didn't close. */
  readonly openComment: boolean;
}

/** Finds the comments and code spans within one line, left to right, so
 * that `<!--` inside a code span stays code and a backtick inside a
 * comment stays hidden. An escaped backtick or `<` opens neither. In the
 * masked text a comment becomes a space rather than nothing, so the words
 * either side of it are never joined into a new one. */
function inline(line: string): Inline {
  let masked = "";
  let visible = "";
  let at = 0;
  while (at < line.length) {
    if (line.startsWith("<!--", at)) {
      const end = line.indexOf("-->", at + 4);
      if (end === -1) {
        return { masked, visible, openComment: true };
      }
      masked += " ";
      at = end + 3;
      continue;
    }
    if (line[at] === "`") {
      let run = 1;
      while (line[at + run] === "`") {
        run += 1;
      }
      const close = closingRun(line, at + run, run);
      if (close === -1) {
        // No matching run: the backticks are literal text.
        masked += line.slice(at, at + run);
      } else {
        masked += CODE_SPAN;
        run = close + run - at;
      }
      visible += line.slice(at, at + run);
      at += run;
      continue;
    }
    // A backslash takes the character after it along as plain text.
    const width = /^\\[\\`<]/.test(line.slice(at, at + 2)) ? 2 : 1;
    masked += line.slice(at, at + width);
    visible += line.slice(at, at + width);
    at += width;
  }
  return { masked, visible, openComment: false };
}

/** Where a backtick run of exactly `length` starts at or after `from`, or
 * -1. A longer or shorter run doesn't close a code span. */
function closingRun(line: string, from: number, length: number): number {
  let at = line.indexOf("`", from);
  while (at !== -1) {
    let run = 1;
    while (line[at + run] === "`") {
      run += 1;
    }
    if (run === length) {
      return at;
    }
    at = line.indexOf("`", at + run);
  }
  return -1;
}

/** Where a line sits among the list items and quotes around it. */
interface ListPlace {
  /** How many list items the line's text is in, one inside the other. */
  readonly items: number;
  /** How many of those start on this line. */
  readonly started: number;
  /** How many quotes the line's text is in, with or without its own `>`. */
  readonly quotes: number;
}

/** Counts the list items, and not the quotes, in `containers`. */
function countItems(containers: readonly Container[]): number {
  return containers.filter((container) => container !== "quote").length;
}

interface ScannedLine extends ListPlace {
  readonly masked: string;
  readonly visible: string;
  /** True when a comment or a code block hides the line break before this
   * line, so what is visible of it carries on the line that one opened on. */
  readonly continues: boolean;
}

/** A line that carries on one above has no place of its own. */
const NO_PLACE: ListPlace = { items: 0, started: 0, quotes: 0 };

/** A line inside a comment or code block that opened on a line above. */
const HIDDEN: ScannedLine = {
  masked: "",
  visible: "",
  continues: true,
  ...NO_PLACE,
};

/** The line a code block opens on. When a top-level list item starts there
 * too, its marker stays visible, so the item's text after the block still
 * belongs to an item. */
function opensCode(line: string, place: ListPlace): ScannedLine {
  const visible = TOP_LEVEL_MARKER.exec(line)?.[0] ?? "";
  return { masked: "", visible, continues: false, ...place };
}

/**
 * Decides, line by line, what is real text and what is a comment or code.
 * One result per input line.
 *
 * A fence ends at its own closer, or at the first line outside the quote or
 * list item it is in: an unclosed example in a quote never hides the text
 * after the quote. With nothing around it, an unclosed fence hides the rest
 * of the description, as it does when GitHub renders it. A comment
 * doesn't end with its quote or list item: an unclosed one hides the rest
 * wherever it opened.
 */
function scan(text: string): ScannedLine[] {
  const out: ScannedLine[] = [];
  let containers: readonly Container[] = [];
  let fence: Fence | undefined;
  let inComment = false;
  /** Whether the line above is paragraph text that this one may carry on. */
  let inParagraph = false;
  let inIndentedCode = false;

  for (const line of text.split(/\r?\n/)) {
    if (inComment) {
      const end = line.indexOf("-->");
      if (end === -1) {
        out.push(HIDDEN);
        continue;
      }
      // The comment ends here; the rest of the line is read as prose.
      const after = inline(line.slice(end + 3));
      inComment = after.openComment;
      out.push({
        masked: ` ${after.masked}`,
        visible: after.visible,
        continues: true,
        ...NO_PLACE,
      });
      continue;
    }

    let inside = expandTabs(line);
    let depth = 0;
    for (const container of containers) {
      const content = within(container, inside);
      if (content === undefined) {
        break;
      }
      inside = content;
      depth += 1;
    }

    if (fence !== undefined) {
      if (depth === containers.length) {
        if (closesFence(inside, fence)) {
          fence = undefined;
        }
        out.push(HIDDEN);
        continue;
      }
      // The line is outside the fence's quote or list item, so the fence
      // has ended and the line is read like any other.
      fence = undefined;
    }

    const underParagraph = inParagraph && depth === containers.length;
    const { started, rest } = startContainers(inside, underParagraph);
    const blank = rest.trim() === "";
    const opener = FENCE_OPEN.exec(rest)?.[1];
    const ownBlock =
      HEADING.test(rest) || RULE.test(rest) || COMMENT_BLOCK.test(rest);
    // Paragraph text may carry on without its quote's `>` or its item's
    // indentation, so such a line leaves both open, and however far it is
    // indented it isn't code.
    const carriesOn =
      inParagraph &&
      !blank &&
      started.length === 0 &&
      opener === undefined &&
      !ownBlock;
    if (!carriesOn) {
      containers = [...containers.slice(0, depth), ...started];
    }
    const place: ListPlace = {
      items: countItems(containers),
      started: countItems(started),
      quotes: containers.length - countItems(containers),
    };

    inParagraph = false;
    if (opener !== undefined) {
      fence = { marker: opener.charAt(0), length: opener.length };
      inIndentedCode = false;
      out.push(opensCode(line, place));
      continue;
    }
    if (!carriesOn && !blank && INDENTED_CODE.test(rest)) {
      const sameBlock = inIndentedCode && started.length === 0;
      inIndentedCode = true;
      out.push(sameBlock ? HIDDEN : opensCode(line, place));
      continue;
    }
    inIndentedCode = false;

    const { masked, visible, openComment } = inline(line);
    inComment = openComment;
    const underline = carriesOn && underParagraph && UNDERLINE.test(rest);
    if (!blank && !ownBlock && !underline) {
      inParagraph = true;
    }
    out.push({ masked, visible, continues: false, ...place });
  }
  return out;
}

/** The description for the checks: one output line per input line, with
 * every comment and code block blanked and each code span replaced by
 * `CODE_SPAN`. */
export function proseLines(text: string): string[] {
  return scan(text).map((line) => line.masked);
}

/** A line of the description as `visibleLines` gives it. */
interface VisibleLine extends ListPlace {
  readonly text: string;
}

/** The description for a reader that copies it: the source text, code spans
 * included, without its comments and code blocks, and where each line sits
 * among the list items and quotes. A comment over several lines leaves no
 * line break, because GitHub shows the text either side of it as one line; a
 * code block leaves one blank line, or the marker of the top-level list item
 * that opens with it. */
export function visibleLines(text: string): VisibleLine[] {
  const out: VisibleLine[] = [];
  for (const { visible, continues, items, started, quotes } of scan(text)) {
    const opener = continues ? out.pop() : undefined;
    out.push(
      opener === undefined
        ? { text: visible, items, started, quotes }
        : { ...opener, text: `${opener.text}${visible}` },
    );
  }
  return out;
}
