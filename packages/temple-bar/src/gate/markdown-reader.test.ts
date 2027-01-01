// Awkward documents with the exact findings expected of both Markdown checks.
// A link the reader misses passes in silence, so each case lists everything
// found, repeats included, not only whether the check failed.
import assert from "node:assert/strict";
import test from "node:test";

import { labelOutput, read } from "./testing/markdown-reader-fixture.ts";

void test("links repeated in a blockquote after front matter with Windows line endings are each found", async () => {
  assert.deepEqual(
    await read(
      [
        "---",
        "title: '[no](docs/no.md) [no][gone]'",
        "---",
        "",
        "> [a](docs/a.md) and [a](docs/a.md) [b][gone]",
        "> [a](docs/a.md) [b][gone]",
        ">",
        "> ![c][]",
        "",
      ].join("\r\n"),
    ),
    {
      targets: ["5 docs/a.md", "5 docs/a.md", "6 docs/a.md"],
      labels: ["5:37 gone", "6:18 gone", "8:3 c"],
    },
  );
});

void test("every kind of front matter is skipped and its lines still count", async () => {
  const body = "[a](docs/a.md) [b][gone]";
  for (const [kind, lines, line] of [
    ["YAML", ["---", "a: '[no](no.md)'", "---", body], 4],
    ["YAML then blank lines", ["---", "a: 1", "---", "", "", body], 6],
    ["empty YAML", ["---", "---", body], 3],
    ["TOML", ["+++", "a = '[no](no.md)'", "+++", body], 4],
    ["JSON", ["{", '"a": "[no](no.md)"', "}", body], 4],
    ["after a byte order mark", ["\uFEFF---", "a: 1", "---", body], 4],
  ] as const) {
    for (const newline of ["\n", "\r\n", "\r"]) {
      assert.deepEqual(
        await read(lines.join(newline)),
        {
          targets: [`${String(line)} docs/a.md`],
          labels: [`${String(line)}:16 gone`],
        },
        `${kind}, lines ending ${JSON.stringify(newline)}`,
      );
    }
  }
});

void test("dashes that don't open the document are not front matter", async () => {
  assert.deepEqual(await read("\n---\n[a](docs/a.md)\n\n---\n\n[b][gone]\n"), {
    targets: ["3 docs/a.md"],
    labels: ["7:1 gone"],
  });
});

void test("labels and links in table cells keep their own positions", async () => {
  assert.deepEqual(
    await read(
      [
        "| [head][gone] | [head](docs/head.md) |",
        "| --- | --- |",
        "| ![image][gone] | [x](docs/x.md) |",
        "| ![image][] | [y][gone] [y](docs/y.md) |",
        "| [d][defined] | `[code][gone]` [p](docs/p\\|q.md) |",
        "",
        "[defined]: docs/defined.md",
      ].join("\n"),
    ),
    {
      targets: [
        "1 docs/head.md",
        "3 docs/x.md",
        "4 docs/y.md",
        "5 docs/p|q.md",
        "7 docs/defined.md",
      ],
      labels: ["1:3 gone", "3:3 gone", "4:3 image", "4:16 gone"],
    },
  );
});

void test("a pipe ends a table cell, so brackets on either side of it are not a label", async () => {
  assert.deepEqual(await read("| a | b |\n| - | - |\n| [a|b][gone] |\n"), {
    targets: [],
    labels: [],
  });
});

void test("a table in a blockquote is read as a table", async () => {
  assert.deepEqual(
    await read("> | a |\n> | - |\n> | ![i][gone] [x](docs/x.md) |\n"),
    { targets: ["3 docs/x.md"], labels: ["3:5 gone"] },
  );
});

void test("the first of two definitions of one label wins, wherever it sits", async () => {
  assert.deepEqual(
    await read("[a][x] [b][x]\n\n[x]: docs/first.md\n[X]: docs/second.md\n"),
    { targets: ["3 docs/first.md"], labels: [] },
  );
  assert.deepEqual(
    await read("[a][x]\n\n- > [x]: docs/first.md\n\n[x]:\n  docs/second.md\n"),
    { targets: ["3 docs/first.md"], labels: [] },
  );
  assert.deepEqual(
    await read("[a][x]\n\n[x]: https://example.com\n[x]: docs/second.md\n"),
    { targets: [], labels: [] },
  );
});

void test("indented paragraphs of a footnote are text, not code", async () => {
  assert.deepEqual(
    await read(
      [
        "Text[^n] [a][gone].",
        "",
        "[^n]: Note [b](docs/b.md)",
        "  lazy line [c][gone]",
        "",
        "    Indented [d](docs/d.md) [d][gone]",
        "",
        "    > ![e][gone] [f][defined]",
        "",
        "        [no](docs/no.md) [no][gone]",
        "",
        "    [defined]: docs/defined.md",
        "",
        "[g](docs/g.md)",
      ].join("\n"),
    ),
    {
      targets: [
        "3 docs/b.md",
        "6 docs/d.md",
        "12 docs/defined.md",
        "14 docs/g.md",
      ],
      labels: ["1:10 gone", "4:13 gone", "6:29 gone", "8:7 gone"],
    },
  );
});

void test("a footnote call beside brackets is a footnote, not an undefined label", async () => {
  assert.deepEqual(await read("[a][^n] [^n][]\n\n[^n]: [b](docs/b.md)\n"), {
    targets: ["3 docs/b.md"],
    labels: [],
  });
  assert.deepEqual(await read("[a][^none]\n"), {
    targets: [],
    labels: ["1:1 ^none"],
  });
});

void test("emphasis, code and images in the link text do not hide its undefined label", async () => {
  assert.deepEqual(
    await read(
      [
        "[a *b*][missing]",
        "",
        "**[c `d`][missing]** ~~[e][missing]~~",
        "",
        "[![i](images/i.png)][missing]",
        "",
        "[![i][missing]](docs/a.md)",
      ].join("\n"),
    ),
    {
      targets: ["5 images/i.png", "7 docs/a.md"],
      labels: [
        "1:1 missing",
        "3:3 missing",
        "3:24 missing",
        "5:1 missing",
        "7:2 missing",
      ],
    },
  );
});

void test("a label wrapped across blockquote lines is found where it starts", async () => {
  assert.deepEqual(
    await read(
      [
        "> Text [a][miss",
        "> ing] [b](docs/b.md)",
        ">",
        "> > [c",
        "> > d][miss",
        "> > ing] ![two",
        "> > words][]",
        "",
        "> [e][miss",
        "ing]",
        "",
        "> [f][two",
        "> words]",
        "",
        "[two words]: docs/two.md",
      ].join("\n"),
    ),
    {
      targets: ["2 docs/b.md", "15 docs/two.md"],
      labels: ["1:8 miss > ing", "4:5 miss > > ing", "9:3 miss ing"],
    },
  );
});

void test("a wrapped label resolves through a quoted definition of it", async () => {
  assert.deepEqual(
    await read("- [a][two\n  words]\n\n> > [two\n> > words]: docs/two.md\n"),
    { targets: ["5 docs/two.md"], labels: [] },
  );
});

void test("labels that differ only by Unicode case folding are one label", async () => {
  assert.deepEqual(await read("[SS][]\n\n[ß]: docs/a.md\n"), {
    targets: ["3 docs/a.md"],
    labels: [],
  });
  assert.deepEqual(await read("[ß][] [a][ẞ] [s][]\n\n[SS]: docs/a.md\n"), {
    targets: ["3 docs/a.md"],
    labels: ["1:14 s"],
  });
});

void test("repeated links and labels are each reported, and a definition once", async () => {
  assert.deepEqual(
    await read(
      [
        "[a](docs/a.md) [a](docs/a.md)",
        "[a](docs/a.md) [b][gone] [b][gone]",
        "",
        "![c][] ![c][]",
        "",
        "[d][r] [e][r] [r]",
        "",
        "[r]: docs/r.md",
      ].join("\n"),
    ),
    {
      targets: ["1 docs/a.md", "1 docs/a.md", "2 docs/a.md", "8 docs/r.md"],
      labels: ["2:16 gone", "2:26 gone", "4:1 c", "4:8 c"],
    },
  );
});

void test("three brackets in a row pair up around the label that is defined", async () => {
  assert.deepEqual(await read("[a][b][c]\n\n[b]: docs/b.md\n"), {
    targets: ["3 docs/b.md"],
    labels: [],
  });
  assert.deepEqual(await read("[a][b][c]\n\n[c]: docs/c.md\n"), {
    targets: ["3 docs/c.md"],
    labels: [],
  });
  assert.deepEqual(await read("[a](docs/a.md)[b][gone]\n"), {
    targets: ["1 docs/a.md"],
    labels: ["1:15 gone"],
  });
});

void test("brackets apart, or split by a blank line, are prose", async () => {
  assert.deepEqual(await read("[a] [gone]\n\n[a]\n[gone]\n\n[a][b\n\nc]\n"), {
    targets: [],
    labels: [],
  });
});

void test("brackets inside a bare web address belong to the address", async () => {
  assert.deepEqual(
    await read(
      "https://example.com/[a](docs/no.md) www.example.com/[a][gone] [b][gone]\n",
    ),
    { targets: [], labels: ["1:63 gone"] },
  );
});

void test("columns count a tab as one and an emoji as two, as JavaScript strings do", async () => {
  assert.deepEqual(await read("-\t[a][gone]\n\n\t[b][gone] 😀 [c][]\n"), {
    targets: [],
    labels: ["1:3 gone", "3:2 gone", "3:15 c"],
  });
});

void test("the whole message names the file, place, label and source text", async () => {
  assert.deepEqual(
    await labelOutput("Text [a][gone].\n\n> ![image][two\n> words]\n"),
    [
      'README.md:1:6 temple-bar-reference-labels Explicit reference labels must be defined [Missing link or image reference definition: "gone"] [Context: "[a][gone]"]',
      'README.md:3:3 temple-bar-reference-labels Explicit reference labels must be defined [Missing link or image reference definition: "two > words"] [Context: "![image][two"]',
    ],
  );
});

void test("the message shows a reference as written, even inside a commented-out part", async () => {
  assert.deepEqual(await labelOutput("[a <!-- note --> b][gone]\n"), [
    'README.md:1:1 temple-bar-reference-labels Explicit reference labels must be defined [Missing link or image reference definition: "gone"] [Context: "[a <!-- note --> b][gone]"]',
  ]);
});

void test("dollar signs are ordinary text, so they hide no link", async () => {
  assert.deepEqual(
    await read("From $5 [a](docs/a.md) to $6.\n\n$$\n[b](docs/b.md)\n$$\n"),
    { targets: ["1 docs/a.md", "4 docs/b.md"], labels: [] },
  );
  // Code can still open between them, and runs until it is closed.
  assert.deepEqual(await read("$$\n```\n$$\n\n[no](docs/no.md)\n"), {
    targets: [],
    labels: [],
  });
});

void test("a formula that looks like a link is read as one, unless it is in inline code", async () => {
  // GitHub makes a link of the first one too. It shows the second as a
  // formula, so there the check is stricter than GitHub.
  assert.deepEqual(await read("$E[X](t)$\n\n$A[i][j]$\n"), {
    targets: ["1 t"],
    labels: ["3:3 j"],
  });
  assert.deepEqual(await read("`$E[X](t)$`\n\n`$A[i][j]$`\n"), {
    targets: [],
    labels: [],
  });
});

void test("lines of colons are ordinary text, as GitHub reads them", async () => {
  assert.deepEqual(await read(":::note\n\n[a](docs/a.md) [b][gone]\n\n:::\n"), {
    targets: ["3 docs/a.md"],
    labels: ["3:16 gone"],
  });
  // A definition can't interrupt the paragraph the colons start.
  assert.deepEqual(await read(":::note\n[x]: docs/x.md\n:::\n\n[a][x]\n"), {
    targets: [],
    labels: ["5:1 x"],
  });
});

void test("colons end nothing, so code or HTML opened after them runs on, as on GitHub", async () => {
  assert.deepEqual(await read(":::note\n```\n:::\n\n[no](docs/no.md)\n"), {
    targets: [],
    labels: [],
  });
  // HTML runs on to the next blank line.
  assert.deepEqual(
    await read(
      ":::note\n<div>\n:::\n[no](docs/no.md)\n\n[a](docs/a.md) [b][gone]\n",
    ),
    { targets: ["6 docs/a.md"], labels: ["6:16 gone"] },
  );
});

void test("text on or straight after a line of colons is read, as on GitHub", async () => {
  // Indenting can't start a code block in the middle of a paragraph.
  assert.deepEqual(await read(":::note\n    [a](docs/a.md) [b][gone]\n:::\n"), {
    targets: ["2 docs/a.md"],
    labels: ["2:20 gone"],
  });
  assert.deepEqual(await read(':::note{title="[a][gone]"}\ntext\n:::\n'), {
    targets: [],
    labels: ["1:16 gone"],
  });
});

void test("quotes nested deeper than the call stack are still read", async () => {
  const quotes = "> ".repeat(20_000);
  assert.deepEqual(await read(`${quotes}[a](docs/a.md) [b][gone]\n`), {
    targets: ["1 docs/a.md"],
    labels: ["1:40016 gone"],
  });
});
