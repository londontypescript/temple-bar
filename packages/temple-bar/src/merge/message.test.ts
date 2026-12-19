import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createGitSeam } from "../seams/git.ts";
import { createFakeContext, createFakeGit } from "../testing/fakes.ts";
import { commitFiles } from "../testing/git-commits.ts";
import { initTestRepo } from "../testing/git-repo.ts";
import {
  buildSquashMessage,
  readTrailers,
  topLevelBullets,
  type CommitTrailers,
} from "./message.ts";

const ADA = "Ada <ada@example.com>";
const SOL = "ChatGPT Sol 6.1";

/** What the reader makes of `stdout`, as `git log` would print it. */
async function readFrom(stdout: string): Promise<CommitTrailers> {
  const git = createFakeGit(() => ({ code: 0, stdout, stderr: "" }));
  return readTrailers(createFakeContext({ git }), "origin/main..HEAD", "/repo");
}

void test("takes only top-level bullets, joining a wrapped bullet's lines", () => {
  const body = [
    "Intro paragraph.",
    "",
    "- first change",
    "  that wraps",
    "  - a nested detail",
    "- second change",
    "",
    "* a star bullet is not a top-level dash bullet",
    "<!-- - a template example -->",
    "```",
    "- inside code",
    "```",
    "- third change",
    "",
    "🤖 Generated with a tool",
  ].join("\n");
  assert.deepEqual(topLevelBullets(body), [
    "first change that wraps",
    "second change",
    "third change",
  ]);
});

void test("the squash message is the title with the number, the bullets, then co-authors", () => {
  const message = buildSquashMessage(
    { number: 12, title: " fix(gate): x ", body: "- one\r\n- two\r\n" },
    { coAuthors: [ADA], reviewers: [] },
  );
  assert.equal(message.subject, "fix(gate): x (#12)");
  assert.equal(
    message.body,
    "- one\n- two\n\nCo-Authored-By: Ada <ada@example.com>",
  );
});

void test("without bullets, the squash message is the title alone, then co-authors", () => {
  const pullRequest = {
    number: 12,
    title: "chore: bump x",
    body: "Bumps x.\n\n```\n- not a bullet\n```\n",
  };
  assert.deepEqual(
    buildSquashMessage(pullRequest, { coAuthors: [ADA], reviewers: [] }),
    {
      subject: "chore: bump x (#12)",
      body: "Co-Authored-By: Ada <ada@example.com>",
    },
  );
  assert.deepEqual(
    buildSquashMessage(pullRequest, { coAuthors: [], reviewers: [] }),
    {
      subject: "chore: bump x (#12)",
      body: "",
    },
  );
});

void test("a maintainer-approved change gets a trailer naming it, before the co-authors", () => {
  const pullRequest = { number: 12, title: "docs(agents): x", body: "- one" };
  assert.equal(
    buildSquashMessage(pullRequest, { coAuthors: [ADA], reviewers: [] }, [
      "changes AGENTS.md",
      "changes docs/AGENTS.md",
    ]).body,
    "- one\n\nMaintainer-Approved: changes AGENTS.md; changes docs/AGENTS.md\nCo-Authored-By: Ada <ada@example.com>",
  );
  // With no bullets and no co-authors, the trailer stands alone.
  assert.equal(
    buildSquashMessage(
      { ...pullRequest, body: "" },
      { coAuthors: [], reviewers: [] },
      ["changes AGENTS.md"],
    ).body,
    "Maintainer-Approved: changes AGENTS.md",
  );
});

void test("a change that needed no yes carries no maintainer trailer", () => {
  const body = buildSquashMessage(
    { number: 12, title: "fix: x", body: "- one" },
    { coAuthors: [ADA], reviewers: [] },
  ).body;
  assert.doesNotMatch(body, /Maintainer-Approved/);
});

void test("reviewers follow the co-authors, after any maintainer trailer", () => {
  const pullRequest = { number: 12, title: "fix: x", body: "- one" };
  assert.equal(
    buildSquashMessage(
      pullRequest,
      { coAuthors: [ADA], reviewers: [SOL, "Grace"] },
      ["changes AGENTS.md"],
    ).body,
    "- one\n\nMaintainer-Approved: changes AGENTS.md\nCo-Authored-By: Ada <ada@example.com>\nReviewed-by: ChatGPT Sol 6.1\nReviewed-by: Grace",
  );
  assert.doesNotMatch(
    buildSquashMessage(pullRequest, { coAuthors: [ADA], reviewers: [] }).body,
    /Reviewed-by/,
  );
});

void test("a reviewer with no co-authors and no bullets stands alone", () => {
  assert.equal(
    buildSquashMessage(
      { number: 12, title: "fix: x", body: "" },
      { coAuthors: [], reviewers: [SOL] },
    ).body,
    "Reviewed-by: ChatGPT Sol 6.1",
  );
});

void test("the reader asks git log for both trailers, unfolded, oldest commit first", async () => {
  const git = createFakeGit(() => ({ code: 0, stdout: "", stderr: "" }));
  await readTrailers(createFakeContext({ git }), "origin/main..HEAD", "/repo");
  assert.deepEqual(git.calls[0]?.args, [
    "log",
    "--reverse",
    "--format=%(trailers:key=Co-authored-by,key=Reviewed-by,unfold)",
    "origin/main..HEAD",
  ]);
});

void test("co-authors are listed once each, compared without case, in first-seen order", async () => {
  assert.deepEqual(
    await readFrom(
      "Co-authored-by: Bob <bob@example.com>\n\nCo-Authored-By: Ada <ada@example.com>\nco-authored-by: bob  <BOB@example.com>\n\n",
    ),
    { coAuthors: ["Bob <bob@example.com>", ADA], reviewers: [] },
  );
});

void test("one reviewer, or the same one on several commits, is listed once", async () => {
  assert.deepEqual(await readFrom("Reviewed-by: ChatGPT Sol 6.1\n\n"), {
    coAuthors: [],
    reviewers: [SOL],
  });
  assert.deepEqual(
    await readFrom(
      "Reviewed-by: ChatGPT Sol 6.1\n\n\nReviewed-by: ChatGPT Sol 6.1\n\n",
    ),
    { coAuthors: [], reviewers: [SOL] },
  );
});

void test("two reviewers are listed in commit order", async () => {
  assert.deepEqual(
    await readFrom("Reviewed-by: Grace\n\nReviewed-by: ChatGPT Sol 6.1\n\n"),
    { coAuthors: [], reviewers: ["Grace", SOL] },
  );
});

void test("a reviewer typed with other case and spacing is listed once, as first spelled", async () => {
  assert.deepEqual(
    await readFrom(
      "Reviewed-by: ChatGPT Sol 6.1\n\nreviewed-by: chatgpt  SOL 6.1\n\n",
    ),
    { coAuthors: [], reviewers: [SOL] },
  );
});

void test("a co-author and a reviewer on one commit go to their own lists", async () => {
  assert.deepEqual(
    await readFrom(
      "Co-Authored-By: Ada <ada@example.com>\nReviewed-by: ChatGPT Sol 6.1\n\n",
    ),
    { coAuthors: [ADA], reviewers: [SOL] },
  );
});

void test("the reader parses real git output, whatever case each commit spells the key in", async (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "temple-bar-message-"));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  initTestRepo(dir);
  const base = commitFiles(dir, { "a.txt": "a" });
  let tip = base;
  for (const message of [
    "feat: one\n\nCo-Authored-By: Ada <ada@example.com>\nReviewed-by: ChatGPT Sol 6.1",
    "fix: two\n\nco-authored-by: Bob <bob@example.com>\nReviewed-by: ChatGPT Sol 6.1\nSigned-off-by: Test <test@example.com>",
    // A value folded onto a second line is one name.
    "chore: three\n\nCo-authored-by: ada <ADA@example.com>\nReviewed-by: Grace\n  Hopper",
  ]) {
    tip = execFileSync(
      "git",
      ["commit-tree", `${base}^{tree}`, "-p", tip, "-m", message],
      { cwd: dir, encoding: "utf8" },
    ).trim();
  }
  const ctx = createFakeContext({ git: createGitSeam(), cwd: dir });
  assert.deepEqual(await readTrailers(ctx, `${base}..${tip}`, dir), {
    coAuthors: [ADA, "Bob <bob@example.com>"],
    reviewers: [SOL, "Grace Hopper"],
  });
});

void test("topLevelBullets skips bullets inside comments and fenced code, and after an unclosed comment", () => {
  assert.deepEqual(
    topLevelBullets(
      "- kept\n<!--\n- hidden\n-->\n```\n- example\n```\n- also kept\n<!-- unclosed\n- gone",
    ),
    ["kept", "also kept"],
  );
});

/** The squash commit's body for a description of these lines, with no
 * trailers. */
function bodyOf(...lines: string[]): string {
  return buildSquashMessage(
    { number: 12, title: "fix: x", body: lines.join("\n") },
    { coAuthors: [], reviewers: [] },
  ).body;
}

void test("bullets keep their code spans as written", () => {
  assert.equal(
    bodyOf(
      "- an ordinary change",
      "- `code only`",
      "- wraps onto `pnpm merge <N>`",
      "  and then ``a `quoted` span``",
      "- skips ``` and ~~~ fences and `<!--` markers",
      "- last",
    ),
    [
      "- an ordinary change",
      "- `code only`",
      "- wraps onto `pnpm merge <N>` and then ``a `quoted` span``",
      "- skips ``` and ~~~ fences and `<!--` markers",
      "- last",
    ].join("\n"),
  );
});

void test("a comment inside a bullet is left out and the rest of the bullet kept", () => {
  assert.equal(
    bodyOf(
      "- one<!-- why -->, and more",
      "- two<!-- a note",
      "- hidden",
      "-->, carried on",
      "  and wrapped",
      "- three",
    ),
    "- one, and more\n- two, carried on and wrapped\n- three",
  );
});

void test("nested bullets and examples in either fence style are left out", () => {
  for (const fence of ["```", "~~~"]) {
    assert.equal(
      bodyOf(
        "Intro.",
        "",
        "- one",
        "  - nested",
        `    ${fence}md`,
        "    - nested example",
        `    ${fence}`,
        "  1. numbered",
        `${fence}md`,
        "- example",
        fence,
        "- two",
        `  ${fence}`,
        "- unindented, so it ends the item and its fence",
        "- three",
        "",
        fence,
        "- after an unclosed fence",
      ),
      "- one\n- two\n- unindented, so it ends the item and its fence\n- three",
      fence,
    );
  }
});

void test("a quoted example never hides the bullets after the quote", () => {
  for (const fence of ["```", "~~~"]) {
    const closed = [`> ${fence}`, "> - example", `> ${fence}`];
    const unclosed = [`> ${fence}`, "> - example"];
    const nested = [`> > ${fence}`, "> > - example", "> - quoted"];
    // Read as a comment, this one would hide the rest of the description.
    const marker = [`> ${fence}`, "> <!-- example", `> ${fence}`];
    for (const quote of [closed, unclosed, nested, marker]) {
      assert.equal(
        bodyOf("- one", "", ...quote, "- right after", "", "- last"),
        "- one\n- right after\n- last",
        quote.join("\n"),
      );
    }
  }
});

void test("a bullet that opens with a code block keeps the text after it", () => {
  for (const block of [
    ["- ```sh", "  pnpm install", "", "  pnpm test", "  ```"],
    ["- ~~~sh", "  pnpm install", "", "  pnpm test", "  ~~~"],
    ["- > ```sh", "  > pnpm install"],
    ["-     pnpm install", "      pnpm test"],
  ]) {
    const example = block.join("\n");
    assert.equal(
      bodyOf(
        "- one",
        ...block,
        "  Restore the missing dependencies,",
        "  then test.",
        "- last",
      ),
      "- one\n- Restore the missing dependencies, then test.\n- last",
      example,
    );
    assert.equal(bodyOf("- one", ...block, "- last"), "- one\n- last", example);
    assert.equal(bodyOf(...block), "", example);
  }
});

void test("a nested bullet that opens with a code block adds nothing to the one above", () => {
  for (const nested of ["  - ```", " - ```", "  -     code"]) {
    assert.equal(
      bodyOf("- one", nested, "    code", "    ```", "- last"),
      "- one\n- last",
      nested,
    );
  }
});

void test("a number under a paragraph is text, so a fence below it ends at its closer", () => {
  assert.equal(
    bodyOf(
      "Context",
      "2. Example",
      "   ```md",
      "- placeholder",
      "   ```",
      "- Ship the actual change",
    ),
    "- Ship the actual change",
  );
});

void test("a comment after an escaped backtick is left out", () => {
  assert.equal(
    bodyOf(
      "- Accept a literal \\` in names <!-- remove `draft` before merging -->",
    ),
    "- Accept a literal \\` in names",
  );
});

void test("a list item right under a heading or a rule can hold an example", () => {
  for (const line of ["***", "* * *", "---", "## Example"]) {
    assert.equal(
      bodyOf(
        "Context",
        line,
        "2. ~~~md",
        "   - example",
        "   ~~~",
        "- Ship it",
      ),
      "- Ship it",
      line,
    );
  }
});
