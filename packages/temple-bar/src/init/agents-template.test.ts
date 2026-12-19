// Unit tests for agents-template.ts: what a new AGENTS.md holds, and how
// temple-bar's marked block goes into a file that already exists.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { posix } from "node:path";
import test from "node:test";

import { measureAgentsFile } from "../gate/agents-size.ts";
import {
  BLOCK_BEGIN,
  BLOCK_END,
  blockHash,
  EARLIER_BLOCK_SHA256,
  freshAgentsMd,
  isCurrentBlock,
  locateTempleBarBlock,
  templeBarBlock,
  withTempleBarBlock,
} from "./agents-template.ts";
import { COMPANION_FILES } from "./companion-docs.ts";
import { AGENTS_BLOCK_0_2_1 } from "./testing/agents-block-0-2-1.ts";
import { AGENTS_BLOCK_0_3_0 } from "./testing/agents-block-0-3-0.ts";
import { AGENTS_MD_0_1_0 } from "./testing/agents-md-0-1-0.ts";

/** Next.js's own AGENTS.md, in the shape it ships: a marked block of its
 * own, which setup must keep exactly as it is. */
const NEXTJS_AGENTS_MD = `<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

Read the docs in node_modules/next/dist/docs/ before writing code.
<!-- END:nextjs-agent-rules -->
`;

void test("a new AGENTS.md fits the gate's size limits, even beside a framework's own file", () => {
  for (const content of [
    freshAgentsMd(),
    `${NEXTJS_AGENTS_MD}\n${templeBarBlock()}`,
  ]) {
    const size = measureAgentsFile(content);
    assert.equal(size.overLines, false, `${String(size.lines)} lines`);
    assert.equal(size.overBytes, false, `${String(size.bytes)} bytes`);
  }
});

void test("a new AGENTS.md starts with a heading and holds temple-bar's rules inside the markers", () => {
  const content = freshAgentsMd();
  assert.match(content, /^# Agent directives\n/);
  const begin = content.indexOf(BLOCK_BEGIN);
  const end = content.indexOf(BLOCK_END);
  assert.ok(begin > 0 && end > begin);
  assert.ok(content.endsWith(`${BLOCK_END}\n`));
});

/** A text with its line breaks flattened, so rewrapping is not a failure. */
function flat(text: string): string {
  return text.replace(/\s+/g, " ");
}

function companion(path: string): string {
  const file = COMPANION_FILES.find((candidate) => candidate.path === path);
  assert.ok(file, `${path} is not written`);
  return file.content;
}

void test("the rules carry what every project needs from them", () => {
  const block = flat(templeBarBlock());
  for (const required of [
    "ask the user what we're building",
    "`typecheck`, `lint`, `format:check` and `test`",
    "never no-ops",
    "Two strikes, then stop",
    "post it only after the user has seen the exact text and said yes",
    "Commit at every point where the checks pass",
    "`One concern:`",
    "Check every premise against the ADRs and git history",
    "placing issues in a milestone",
    "One GitHub reference per line",
    "Never run `git worktree add`",
    "**mechanical**, **routine**, **involved**, **delicate** or **critical**",
    "any step that can't be undone",
    "`docs/plans/<version>.md`",
    "`gh pr create --milestone <name>`",
  ]) {
    assert.ok(block.includes(required), required);
  }
});

void test("the update before work stops keeps its fields in the guide the block sends agents to", () => {
  const block = flat(templeBarBlock());
  assert.ok(block.includes("read [docs/phase-boundaries.md]"));
  const guide = flat(companion("docs/phase-boundaries.md"));
  for (const required of [
    "the base commit (SHA) and the branch",
    "the exact command that reproduces the problem",
    "what has been ruled out, with the reason for each",
    "the next action",
  ]) {
    assert.ok(guide.includes(required), required);
  }
});

// merge reads reviewers only from the branch's commits, so a reviewer named
// only in the description is lost from the squash.
void test("the pull request guide says a reviewer goes on a commit, not only in the description", () => {
  const guide = flat(companion("docs/pull-requests.md"));
  for (const required of [
    "`Reviewed-by: <reviewer>` as a trailer to the branch's last commit before its one push",
    "a line only in the description doesn't count",
  ]) {
    assert.ok(guide.includes(required), required);
  }
});

// The required title check fails a description that doesn't end with the
// branch's trailers, and setup sets the squash defaults, so the guide setup
// ships must say both, or agents meet the failure with no rule behind it.
void test("the pull request guide says the description ends with the branch's trailers, and why", () => {
  const guide = flat(companion("docs/pull-requests.md"));
  for (const required of [
    "**End the description with the branch's co-author and reviewer lines**, after a blank line and with nothing after them",
    "the title check fails a description missing any `Co-Authored-By:` or `Reviewed-by:` line the branch's commits carry",
    "Setup sets GitHub's squash-message default to the pull request's title and description",
  ]) {
    assert.ok(guide.includes(required), required);
  }
  assert.ok(
    !guide.includes("Setup doesn't set GitHub's squash-message default"),
  );
});

// A new repository's first push and every squash merge publish names and
// emails, and a repository with no licence can't be reused, so the guide
// setup ships says what to check with the user.
void test("the pull request guide covers a new repository's licence and what pushing publishes", () => {
  const guide = flat(companion("docs/pull-requests.md"));
  for (const required of [
    "Ask the user which licence they want and add it as LICENSE",
    "first show the user every author, committer and `Co-authored-by` name and email",
    "`git -c push.followTags=false push -u origin <branch>`), never `--tags` or `--follow-tags`",
    "Use GitHub's noreply address if an identity shouldn't be public",
  ]) {
    assert.ok(guide.includes(required), required);
  }
});

// Nothing else setup installs mentions releases, so without this section an
// agent drafts a project's release notes in a style of its own.
void test("the pull request guide gives temple-bar's release notes format", () => {
  const guide = flat(companion("docs/pull-requests.md"));
  for (const required of [
    "## Release notes",
    "**The title** is `<repo> <version>`",
    "**Features** (`feat`), **Fixes** (`fix`) and **Other changes** (every other type): one line per pull request merged since the last release",
    "the commit subject with its type dropped, its scope in bold and the pull request number",
    "The version bump commit is left out",
    "**Upgrading** next: the commands, and what a user of the repository must do",
    "Then **Guides this release changed** and **Incidents fixed**, where they apply",
  ]) {
    assert.ok(guide.includes(required), required);
  }
});

// The gate refuses two regex shapes in test files with no exemption, so the
// conventions guide setup ships says which files count and gives the same
// three remedies for checking markup as the gate's message.
void test("the conventions guide names the test files the regex check reads and its three remedies", () => {
  const guide = flat(companion("docs/conventions.md"));
  for (const required of [
    "`.test` and `.spec` files, and anything under `__tests__/`, `testing/` or `e2e/`",
    "deletes markup tags with a regular expression",
    "a value it can't prove is fixed text, a regex or text wrapped in `RegExp.escape`",
    "query by role and name for an accessible name",
    "parse the markup for its text",
    "compare fixed markup with its exact output",
  ]) {
    assert.ok(guide.includes(required), required);
  }
});

void test("every doc the rules link to is one setup writes", () => {
  const written = new Set(COMPANION_FILES.map((file) => file.path));
  const links = [...templeBarBlock().matchAll(/\]\((docs\/[^)]+)\)/g)].map(
    (match) => match[1] ?? "",
  );
  for (const guide of [
    "docs/planning.md",
    "docs/phase-boundaries.md",
    "docs/pull-requests.md",
    "docs/delegation.md",
    "docs/incidents.md",
  ]) {
    assert.ok(links.includes(guide), `the block doesn't link to ${guide}`);
  }
  for (const link of links) {
    assert.ok(written.has(link), `${link} is not written`);
  }
});

void test("every relative link in a doc setup writes points at a file setup writes", () => {
  const written = new Set([
    "AGENTS.md",
    ...COMPANION_FILES.map((file) => file.path),
  ]);
  let checked = 0;
  for (const file of COMPANION_FILES) {
    for (const match of file.content.matchAll(/\]\(([^)]+)\)/g)) {
      const target = match[1] ?? "";
      if (/^[a-z]+:/i.test(target) || target.startsWith("#")) {
        continue;
      }
      const resolved = posix.normalize(
        posix.join(posix.dirname(file.path), target.split("#")[0] ?? ""),
      );
      assert.ok(
        written.has(resolved),
        `${file.path} links to ${target}, which setup doesn't write`,
      );
      checked += 1;
    }
  }
  // The rationale links AGENTS.md; the planning and pull request guides
  // link the ADR template and the rationale.
  assert.ok(checked >= 3, `only ${String(checked)} links checked`);
});

void test("nothing setup writes points into temple-bar's own plans or issue numbers", () => {
  const texts = [
    freshAgentsMd(),
    ...COMPANION_FILES.map((file) => file.content),
  ];
  for (const text of texts) {
    assert.doesNotMatch(text, /#\d+/);
    assert.doesNotMatch(text, /\bdecision \d+/i);
    // Projects keep their own plans in docs/plans/; only temple-bar's is off limits.
    assert.doesNotMatch(text, /docs\/plans\/temple-bar/);
  }
});

void test("an AGENTS.md without the block gets it added at the end, the rest kept as it was", () => {
  const update = withTempleBarBlock(NEXTJS_AGENTS_MD);
  assert.equal(update.kind, "updated");
  assert.equal(update.content, `${NEXTJS_AGENTS_MD}\n${templeBarBlock()}`);
  assert.deepEqual(withTempleBarBlock(update.content), { kind: "unchanged" });
});

void test("a file with no final newline still gets a blank line before the block", () => {
  const update = withTempleBarBlock("# Rules\n\nOur own.");
  assert.equal(update.kind, "updated");
  assert.equal(update.content, `# Rules\n\nOur own.\n\n${templeBarBlock()}`);
});

void test("an empty AGENTS.md becomes a new one", () => {
  assert.deepEqual(withTempleBarBlock("\n"), {
    kind: "updated",
    content: freshAgentsMd(),
  });
});

const OUR_BEFORE = "# Agent directives\n\nOur rule first.\n\n";
const OUR_AFTER = "\n## Our own section\n\nKept.\n";
const OLDER_BLOCK = `<!-- BEGIN:temple-bar: older wording -->\n\n## Old rules\n\nGone.\n\n${BLOCK_END}\n`;

void test("a block an earlier release wrote is replaced in place, and only the block", () => {
  const outdated = `${OUR_BEFORE}${OLDER_BLOCK}${OUR_AFTER}`;
  const update = withTempleBarBlock(outdated, [blockHash(OLDER_BLOCK)]);
  assert.deepEqual(update, {
    kind: "updated",
    content: `${OUR_BEFORE}${templeBarBlock()}${OUR_AFTER}`,
  });
  assert.equal(update.kind, "updated");
  assert.deepEqual(withTempleBarBlock(update.content), { kind: "unchanged" });
});

void test("a block edited by hand is refused, not overwritten", () => {
  const edited = `${OUR_BEFORE}${templeBarBlock().replace("## Plans", "## Plans\n\nOur extra rule.")}${OUR_AFTER}`;
  const update = withTempleBarBlock(edited, [blockHash(OLDER_BLOCK)]);
  assert.equal(update.kind, "refused");
  assert.match(update.detail, /has been edited/);
  // So is an older-looking block no release is known to have written.
  assert.equal(
    withTempleBarBlock(`${OUR_BEFORE}${OLDER_BLOCK}`).kind,
    "refused",
  );
});

void test("our own AGENTS.md as 0.1.0 left it gets the new block in place, our section above kept byte for byte", () => {
  const location = locateTempleBarBlock(AGENTS_MD_0_1_0);
  assert.equal(location.kind, "found");
  assert.ok(
    EARLIER_BLOCK_SHA256.includes(blockHash(location.block)),
    "the block 0.1.0 wrote is not recorded",
  );
  const update = withTempleBarBlock(AGENTS_MD_0_1_0);
  assert.equal(update.kind, "updated");
  const ours = AGENTS_MD_0_1_0.slice(0, AGENTS_MD_0_1_0.indexOf("<!-- BEGIN"));
  assert.ok(ours.includes("## This repo"));
  assert.equal(update.content, `${ours}${templeBarBlock()}${location.after}`);
  assert.deepEqual(withTempleBarBlock(update.content), { kind: "unchanged" });
});

for (const [release, block] of [
  ["0.2.1", AGENTS_BLOCK_0_2_1],
  ["0.3.0", AGENTS_BLOCK_0_3_0],
] as const) {
  void test(`an AGENTS.md holding the ${release} block gets today's block in place, the project's text above and below kept byte for byte`, () => {
    const above = "# Agent directives\n\nOur rule first.\n\n";
    const below = "\n## Our own section\n\nKept, with a trailing space. \n";
    const upgrade = withTempleBarBlock(`${above}${block}${below}`);
    assert.notEqual(
      upgrade.kind,
      "refused",
      upgrade.kind === "refused" ? upgrade.detail : "",
    );
    assert.deepEqual(upgrade, {
      kind: "updated",
      content: `${above}${templeBarBlock()}${below}`,
    });
    assert.deepEqual(withTempleBarBlock(upgrade.content), {
      kind: "unchanged",
    });
  });
}

// The gate requires this exact block in every repo from the next pin bump,
// so a change to it must be deliberate and update this hash.
const APPROVED_BLOCK_SHA256 =
  "0b56f0dabc2ba1a71a8cecf60fcec206d9e890d86657528e4c35be5085113694";

void test("the block is exactly the approved text", () => {
  assert.equal(
    blockHash(templeBarBlock()),
    APPROVED_BLOCK_SHA256,
    "the block differs from the approved text: if the change is deliberate, update APPROVED_BLOCK_SHA256",
  );
});

// Setup writes these texts into every repo and the block links to them, so
// a change to one must be deliberate and update its hash here.
const APPROVED_COMPANION_SHA256: Readonly<Record<string, string>> = {
  "docs/agents-rationale.md":
    "1a4f3d3171998736f9260e6cdc12056d3bd93c53a78111c6b3a7713493d39291",
  "docs/phase-boundaries.md":
    "83cf7056b33c0bfeef32f6bc8c923d42b2fe2e250c42c255cbda8b4eb27e0149",
  "docs/planning.md":
    "53d0d546b8fb7eaae0c201c886f9b8c38cb973e0d1fe85517f1e630d01ff7a9b",
  "docs/pull-requests.md":
    "7cb9be75e273615924455c4b7d7ec2e351fc6ea754ae1ce947ca5fc57664b4e7",
  "docs/delegation.md":
    "0c08479a354b551536493a34ff109c28baf8dd4b50f6ee6f09d7f3aa883133be",
  "docs/incidents.md":
    "96cd3923b1ab637e0f913eb67e2cbe5c068fe31b1bac23ad97a509a412db944f",
};

for (const [docPath, approved] of Object.entries(APPROVED_COMPANION_SHA256)) {
  void test(`${docPath} is exactly the approved text`, () => {
    const sha = createHash("sha256")
      .update(companion(docPath), "utf8")
      .digest("hex");
    assert.equal(
      sha,
      approved,
      `${docPath} differs from the approved text: if the change is deliberate, update its hash in APPROVED_COMPANION_SHA256`,
    );
  });
}

void test("the earlier releases' hashes never include today's block", () => {
  assert.equal(
    EARLIER_BLOCK_SHA256.includes(blockHash(templeBarBlock())),
    false,
  );
});

void test("a block still counts as current after git turns its line endings into CRLF", () => {
  const crlf = freshAgentsMd().replace(/\n/g, "\r\n");
  const location = locateTempleBarBlock(crlf);
  assert.equal(location.kind, "found");
  assert.equal(isCurrentBlock(location.block), true);
  assert.deepEqual(withTempleBarBlock(crlf), { kind: "unchanged" });
});

void test("markers that don't pair up leave the file alone", () => {
  const cases: [string, RegExp][] = [
    [`# Rules\n\n${BLOCK_BEGIN}\n\nNo end.\n`, /1 BEGIN and 0 END lines/],
    [`# Rules\n\n${BLOCK_END}\n`, /0 BEGIN and 1 END lines/],
    [`${BLOCK_END}\n\n${BLOCK_BEGIN}\n`, /END line comes first/],
    [`${templeBarBlock()}\n${templeBarBlock()}`, /2 BEGIN and 2 END lines/],
  ];
  for (const [content, detail] of cases) {
    const update = withTempleBarBlock(content);
    assert.equal(update.kind, "refused", content);
    assert.match(update.detail, detail);
  }
});
