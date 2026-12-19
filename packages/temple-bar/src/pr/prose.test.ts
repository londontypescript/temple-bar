import assert from "node:assert/strict";
import test from "node:test";

import { CODE_SPAN, proseLines, visibleLines } from "./prose.ts";

/** The lines of `text` both readers see, blank ones left out. Fails when the
 * two disagree, which no text without comments or code spans may cause. */
function shown(...text: string[]): string[] {
  const prose = proseLines(text.join("\n"));
  assert.deepEqual(visibleLines(text.join("\n")), prose);
  return prose.filter((line) => line.trim() !== "");
}

void test("proseLines keeps one line per input line", () => {
  assert.deepEqual(proseLines("a\r\nb\n\nc"), ["a", "b", "", "c"]);
});

void test("a fence closes only on a run of its own marker at least as long", () => {
  assert.deepEqual(proseLines("````\n```\n~~~~\nhidden\n````\nshown"), [
    "",
    "",
    "",
    "",
    "",
    "shown",
  ]);
});

void test("an unclosed fence hides the rest", () => {
  assert.deepEqual(proseLines("a\n~~~\nb\nc"), ["a", "", "", ""]);
});

void test("a comment never joins the words either side of it", () => {
  assert.deepEqual(proseLines("Clo<!-- x -->ses #1"), ["Clo ses #1"]);
});

void test("a multi-line comment hides its lines and keeps what follows it", () => {
  assert.deepEqual(proseLines("<!--\nhidden\n--> shown"), ["", "", "  shown"]);
});

void test("comment markers inside a code span are code, not a comment", () => {
  assert.deepEqual(proseLines("`<!--` then text\nnext"), [
    `${CODE_SPAN} then text`,
    "next",
  ]);
});

void test("an unmatched backtick run is literal text", () => {
  assert.deepEqual(proseLines("a ``b` c"), ["a ``b` c"]);
});

void test("indented lines are code after a blank line, but not in a list or a paragraph", () => {
  assert.deepEqual(
    proseLines(
      [
        "para",
        "    lazy continuation",
        "",
        "    code",
        "",
        "    more code",
        "back",
        "- item",
        "",
        "    item continued",
        "",
        "Paragraph ends the list.",
        "",
        "\tcode again",
      ].join("\n"),
    ),
    [
      "para",
      "    lazy continuation",
      "",
      "",
      "",
      "",
      "back",
      "- item",
      "",
      "    item continued",
      "",
      "Paragraph ends the list.",
      "",
      "",
    ],
  );
});

void test("only a closing line of the fence's own kind ends it", () => {
  for (const line of ["``", "~~~", "``` js", "    ```", "> ```"]) {
    assert.deepEqual(shown("```", line, "hidden"), [], line);
  }
  for (const line of ["```", "`````", "   ```", "```  "]) {
    assert.deepEqual(shown("```", line, "text"), ["text"], line);
  }
});

void test("a fence may name its language, but backticks after a backtick run are not one", () => {
  assert.deepEqual(shown("```md", "hidden", "```", "text"), ["text"]);
  assert.deepEqual(shown("~~~ a`b", "hidden", "~~~", "text"), ["text"]);
  assert.deepEqual(shown("``` a`b", "text"), ["``` a`b", "text"]);
});

void test("a fence indented by four spaces is not one", () => {
  assert.deepEqual(shown("   ```", "hidden", "```", "text"), ["text"]);
  assert.deepEqual(shown("para", "    ```", "text"), [
    "para",
    "    ```",
    "text",
  ]);
});

void test("a fence in a quote hides its lines, and the quote goes on after it", () => {
  for (const fence of ["```", "~~~"]) {
    assert.deepEqual(
      shown("> before", `> ${fence}`, "> hidden", `>${fence}`, "> after"),
      ["> before", "> after"],
    );
  }
});

void test("an unclosed fence in a quote ends with the quote", () => {
  assert.deepEqual(shown("> ```", "> hidden", "right after"), ["right after"]);
  assert.deepEqual(shown("> ```", "> hidden", "", "> a new quote"), [
    "> a new quote",
  ]);
  // The line that ends the quote can open a fence of its own.
  assert.deepEqual(shown("> ```", "> hidden", "~~~", "hidden", "~~~", "text"), [
    "text",
  ]);
});

void test("a fence in a nested quote ends when that quote does, and not before", () => {
  assert.deepEqual(shown("> > ```", "> > hidden", "> outer quote", "text"), [
    "> outer quote",
    "text",
  ]);
  assert.deepEqual(shown(">> ```", "> > hidden", ">>```", ">> inner"), [
    ">> inner",
  ]);
  // Inside a fence one quote deep, a second `>` is part of the code, so
  // what follows it closes nothing.
  assert.deepEqual(shown("> ```", "> > ```", "> hidden", "> ```", "> text"), [
    "> text",
  ]);
});

void test("a fence in a list item hides its lines, and ends with the item", () => {
  assert.deepEqual(
    shown(
      "- item",
      "  - nested",
      "    ```",
      "    hidden",
      "",
      "    hidden",
      "    ```",
      "    more",
      "- ~~~",
      "  hidden",
      "- next",
      "",
      "10. ten",
      "",
      "    ```",
      "    hidden",
      "text",
    ),
    ["- item", "  - nested", "    more", "- next", "10. ten", "text"],
  );
});

void test("quotes and list items hold each other", () => {
  assert.deepEqual(
    shown("- > ```", "  > hidden", "  still in the item", "> - ~~~", ">   no"),
    ["  still in the item"],
  );
});

void test("indentation is counted from the quote or list item the line is in", () => {
  assert.deepEqual(
    shown("> quote", ">", ">     hidden", "", "- item", "", "      hidden"),
    ["> quote", ">", "- item"],
  );
  assert.deepEqual(shown("-     hidden", "- text"), ["- text"]);
  assert.deepEqual(shown("-\titem", "", "\ttext", "", "\t\thidden"), [
    "-\titem",
    "\ttext",
  ]);
});

void test("a paragraph carries on without its quote or item's indentation", () => {
  // The last fence is still in the nested item, so it is a fence although
  // it is indented by four spaces.
  assert.deepEqual(
    shown(
      "> quote",
      "    carried on",
      "",
      "- item",
      "  - nested",
      "carried on",
      "    ```",
      "    hidden",
      "    ```",
    ),
    ["> quote", "    carried on", "- item", "  - nested", "carried on"],
  );
});

void test("a comment on its own line ends the paragraph above it", () => {
  assert.deepEqual(proseLines("para\n<!--\nx -->\n    hidden\ntext"), [
    "para",
    "",
    " ",
    "",
    "text",
  ]);
  assert.deepEqual(proseLines("para <!--\nx -->\n    text"), [
    "para ",
    " ",
    "    text",
  ]);
});

void test("visibleLines keeps code spans as written and drops comments", () => {
  assert.deepEqual(visibleLines("a `<!-- b -->` c<!-- d --> `` `e` ``\r\nf"), [
    "a `<!-- b -->` c `` `e` ``",
    "f",
  ]);
});

void test("visibleLines joins the text either side of a comment's line breaks", () => {
  assert.deepEqual(
    visibleLines("a <!-- x\nhidden\n--> b <!--\n--> c\nd\n<!-- unclosed\ne"),
    ["a  b  c", "d", ""],
  );
});
