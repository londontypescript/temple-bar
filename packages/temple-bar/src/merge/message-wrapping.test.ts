// Which wrapped lines of a description's list the squash message keeps:
// GitHub's own list rules decide which item each line belongs to.

import assert from "node:assert/strict";
import test from "node:test";

import { findClosingIssues } from "../pr/closing-issues.ts";
import { topLevelBullets } from "./message.ts";

/** The bullets of a description of these lines, which its line endings must
 * not change. */
function bullets(...lines: string[]): string[] {
  const found = topLevelBullets(lines.join("\n"));
  assert.deepEqual(topLevelBullets(lines.join("\r\n")), found, "with CRLF");
  return found;
}

void test("a nested bullet's wrapped lines are left out with it, however far they are indented", () => {
  for (const wrap of [
    "    across folders.",
    "      across folders.",
    "\tacross folders.",
    "  across folders.",
    " across folders.",
    "across folders.",
  ]) {
    assert.deepEqual(
      bullets(
        "- Fix the reader.",
        "  - It now joins paths",
        wrap,
        "    and drives.",
        "- Next change.",
      ),
      ["Fix the reader.", "Next change."],
      JSON.stringify(wrap),
    );
  }
});

void test("a wrapped line starting with a number other than 1 stays in its bullet", () => {
  for (const line of ["2. The old one", "10) The old one", "0. The old one"]) {
    assert.deepEqual(
      bullets("- Raise the limit from 1 to", `  ${line}`, "  was too low."),
      [`Raise the limit from 1 to ${line} was too low.`],
    );
  }
});

void test("a wrapped line starting with a bullet or a 1 is a nested list, left out whole", () => {
  for (const line of ["1. nested", "1) nested", "* nested", "+ nested"]) {
    assert.deepEqual(
      bullets("- Raise the limit", `  ${line}`, "     wrapped", "- Next"),
      ["Raise the limit", "Next"],
      line,
    );
  }
});

void test("a nested list starting at 2 after a blank line is left out whole", () => {
  assert.deepEqual(
    bullets(
      "- Raise the limit",
      "",
      "  2. nested",
      "     wrapped",
      "  3. nested too",
      "",
      "     its second paragraph",
      "- Next",
    ),
    ["Raise the limit", "Next"],
  );
});

void test("a line back at the bullet's own indentation after a blank line is kept", () => {
  assert.deepEqual(
    bullets(
      "- Fix the reader.",
      "  - It now joins paths",
      "    across folders.",
      "",
      "  Windows drives too.",
      "  - Another detail",
      "at the margin",
      "",
      "  And shares.",
      "",
      "Not in the list.",
      "",
      "  Nor is this.",
    ),
    ["Fix the reader. Windows drives too. And shares."],
  );
});

void test("a quote inside a bullet is left out, and the bullet's own text after it kept", () => {
  for (const quote of [
    ["", "  > Old output", "  > Retry limit exceeded"],
    ["  > Old output", "  > Retry limit exceeded"],
    ["  > Old output", "  retry limit exceeded"],
    ["  > Old output", "retry limit exceeded"],
    ["  > Old output", "  >", "  > > Retry limit exceeded"],
  ]) {
    assert.deepEqual(
      bullets(
        "- Fix the runner.",
        ...quote,
        "",
        "  It now retries.",
        "- Next change.",
      ),
      ["Fix the runner. It now retries.", "Next change."],
      JSON.stringify(quote),
    );
  }
});

void test("a > in the middle of a bullet's text or in its code is no quote", () => {
  assert.deepEqual(
    bullets("- Refuse a > b", "  and `> c`", "  `> d` too", "  \\> e"),
    ["Refuse a > b and `> c` `> d` too \\> e"],
  );
});

void test("a bullet that opens with a quote keeps that quote, and no later one", () => {
  assert.deepEqual(
    bullets("- > Fix", "  > the runner", "", "  > Old output", "- Next"),
    ["> Fix > the runner", "Next"],
  );
});

void test("a bullet goes on after an example in it, whatever the line endings", () => {
  assert.deepEqual(
    bullets("- one", "  ```", "  example", "  ```", "  goes on", "- two"),
    ["one goes on", "two"],
  );
});

void test("a bullet that opens with another keeps its own wrapped line, and not a later nested one's", () => {
  assert.deepEqual(
    bullets("- - Fix", "    it", "  - nested", "    wrapped", "- Next"),
    ["- Fix it", "Next"],
  );
});

void test("a line at the margin right under a bullet is no part of it", () => {
  assert.deepEqual(
    bullets("- Fix it", "One concern: a rename", "  across files", "- Next"),
    ["Fix it", "Next"],
  );
});

void test("the issues a description closes are read from the lines the message leaves out too", () => {
  const body = [
    "- Raise the limit from 1 to",
    "  2. Closes #1",
    "  - Closes #2 and",
    "    fixes #3",
    "",
    "  Resolves #4",
    "Closes #5",
  ].join("\r\n");
  assert.deepEqual(findClosingIssues([body]), ["#1", "#2", "#3", "#4", "#5"]);
  assert.deepEqual(topLevelBullets(body), [
    "Raise the limit from 1 to 2. Closes #1 Resolves #4",
  ]);
});
