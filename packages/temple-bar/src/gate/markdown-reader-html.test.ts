// HTML inside Markdown, with the exact findings expected of both Markdown
// checks: attributes are targets, and raw text such as a script holds neither
// links nor labels.
import assert from "node:assert/strict";
import test from "node:test";

import { read } from "./testing/markdown-reader-fixture.ts";

void test("HTML attributes are targets, and label-looking text inside them is not a label", async () => {
  assert.deepEqual(
    await read(
      [
        "Text <a href='docs/a.md' title='[no][gone]'>[a][gone]</a>",
        "",
        '<IMG alt="[no](docs/no.md)"',
        '  SRC="images/i.png">',
        "",
        "Text <a",
        "href='docs/b.md'>[c](docs/c.md)</a> <img src=plain.png>",
        "",
        "> <div>",
        "> <a href='docs/quoted.md'>[no][gone]</a>",
        "> </div>",
        ">",
        "> [d][gone]",
      ].join("\n"),
    ),
    {
      targets: [
        "1 docs/a.md",
        "4 images/i.png",
        "7 docs/b.md",
        "7 docs/c.md",
        "7 plain.png",
        "10 docs/quoted.md",
      ],
      labels: ["1:45 gone", "13:3 gone"],
    },
  );
});

void test("Markdown is read again after a blank line inside an HTML block", async () => {
  assert.deepEqual(
    await read(
      "<div>\n[no](docs/no.md) [no][gone]\n\n[a](docs/a.md) [a][gone]\n\n</div>\n",
    ),
    { targets: ["4 docs/a.md"], labels: ["4:16 gone"] },
  );
});

void test("text going in and out of raw HTML is read only outside it", async () => {
  assert.deepEqual(
    await read(
      [
        "[a][gone] <script>[no](docs/no.md) [no][gone]</script> [b][gone]",
        "",
        "Text <textarea> [no](docs/no.md)",
        "",
        "- [no][gone] <a href='docs/no.md'>",
        "",
        "Text </textarea> [c](docs/c.md) [c][gone]",
        "",
        "<style>",
        "[no](docs/no.md)",
        "",
        "[no][gone]",
        "</style>",
        "[d](docs/d.md) [d][gone]",
      ].join("\n"),
    ),
    {
      targets: ["7 docs/c.md", "14 docs/d.md"],
      labels: ["1:1 gone", "1:56 gone", "7:33 gone", "14:16 gone"],
    },
  );
});

void test("raw HTML opened in one table cell hides links until it closes in another", async () => {
  assert.deepEqual(
    await read(
      [
        "| a | b |",
        "| - | - |",
        "| <script> | [no](docs/no.md) [no][gone] |",
        "| </script> | [y](docs/y.md) [y][gone] |",
      ].join("\n"),
    ),
    { targets: ["4 docs/y.md"], labels: ["4:30 gone"] },
  );
});
