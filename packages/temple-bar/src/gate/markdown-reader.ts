// Reads a Markdown document into the parser's tokens, as a tree. Both
// Markdown checks start here, so they can't disagree about what is a link,
// an example in a code block or a line number.
//
// The front matter pattern comes from markdownlint
// (https://github.com/DavidAnson/markdownlint), under this licence:
//
// The MIT License (MIT)
//
// Copyright (c) David Anson
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
// THE SOFTWARE.
import { parse, postprocess, preprocess } from "micromark";
import { gfmAutolinkLiteral } from "micromark-extension-gfm-autolink-literal";
import { gfmFootnote } from "micromark-extension-gfm-footnote";
import { gfmTable } from "micromark-extension-gfm-table";

import { undefinedLabels, type UndefinedLabel } from "./undefined-labels.ts";

export interface MarkdownToken {
  readonly type: string;
  /** The line it starts on, counted in the whole file. */
  readonly line: number;
  /** Where it starts and ends in the text after any front matter. */
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly children: MarkdownToken[];
}

export interface MarkdownDocument {
  readonly tokens: readonly MarkdownToken[];
  readonly undefinedLabels: readonly UndefinedLabel[];
}

/** YAML between `---` lines, TOML between `+++` lines (or closed by `...`)
 * and JSON in braces, each only at the very start of the file, with the blank
 * lines after it. Sticky, so a file without any is never searched for one. */
const FRONT_MATTER =
  /(?:---[^\S\r\n\u2028\u2029]*$[\s\S]+?^---|\+\+\+[^\S\r\n\u2028\u2029]*$[\s\S]+?^(?:\+\+\+|\.\.\.)|\{[^\S\r\n\u2028\u2029]*$[\s\S]+?^\})\s*(?:\r\n?|\n|$)/my;

/** The Markdown after any byte order mark and front matter, and how many lines
 * the front matter took. */
function splitFrontMatter(file: string): { body: string; skipped: number } {
  const text = file.replace(/^\uFEFF/, "");
  FRONT_MATTER.lastIndex = 0;
  const matter = FRONT_MATTER.exec(text)?.[0] ?? "";
  const lines = matter.split(/\r\n?|\n/);
  return {
    body: text.slice(matter.length),
    skipped: lines.at(-1) === "" ? lines.length - 1 : lines.length,
  };
}

export function readMarkdownDocument(file: string): MarkdownDocument {
  const { body, skipped } = splitFrontMatter(file);
  const labels = undefinedLabels(body);
  const parser = parse({
    extensions: [
      gfmAutolinkLiteral(),
      gfmFootnote(),
      gfmTable(),
      labels.extension,
    ],
  });
  const chunks = preprocess()(body, undefined, true);
  const events = postprocess(parser.document().write(chunks));

  const tokens: MarkdownToken[] = [];
  const open: MarkdownToken[][] = [tokens];
  for (const [kind, { type, start, end }] of events) {
    if (kind === "exit") {
      open.pop();
      continue;
    }
    const token: MarkdownToken = {
      type,
      line: skipped + start.line,
      start: start.offset,
      end: end.offset,
      text: body.slice(start.offset, end.offset),
      children: [],
    };
    open.at(-1)?.push(token);
    open.push(token.children);
  }
  return {
    tokens,
    undefinedLabels: labels
      .found()
      .map((label) => ({ ...label, line: skipped + label.line })),
  };
}
