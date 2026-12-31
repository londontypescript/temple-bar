// The squash commit's message. A squash merge turns the pull request into
// one commit on the default branch, and GitHub's default message pastes in
// every commit on the branch ("wip", "fix typo", ...). The written message
// is instead: the title with the pull request number, one bullet per
// distinct change when the description lists them, then trailers: whether
// the maintainer approved a change that needs them, each co-author once, and
// each reviewer once.

import type { Context } from "../context.ts";
import { visibleLines } from "../pr/prose.ts";
import { refuse } from "./refusal.ts";

/** The description's top-level "- " bullets, each on one line, as GitHub
 * reads the list: a bullet keeps every indented line that is its own text,
 * and a nested list or a quote is left out whole, with the lines it wraps
 * onto.
 * Comments and code blocks hold template text and examples, never the
 * description's own bullets, so they are left out; a code span is part of
 * its bullet. */
export function topLevelBullets(body: string): string[] {
  const bullets: string[] = [];
  let current: string | undefined;
  /** How many list items deep the current bullet's own text goes. More than
   * one only for a bullet that opens with another, such as "- - text". */
  let ownItems = 0;
  /** The same for quotes: none, unless the bullet opens with one. */
  let ownQuotes = 0;
  const end = () => {
    if (current !== undefined && current !== "") {
      bullets.push(current);
    }
    current = undefined;
  };
  for (const { text, items, started, quotes } of visibleLines(body)) {
    const trimmed = text.trim();
    // Once a quote has ended, a later one is not the one the bullet opened
    // with.
    ownQuotes = Math.min(ownQuotes, quotes);
    if (items === started) {
      // Nothing from the lines above goes on here: a new top-level item
      // starts, or the line is outside any list.
      end();
      if (started > 0 && text.startsWith("- ")) {
        current = text.slice(2).trim();
        ownItems = items;
        ownQuotes = quotes;
      }
    } else if (started > 0) {
      ownItems = Math.min(ownItems, items - started);
    } else if (
      current !== undefined &&
      items <= ownItems &&
      quotes <= ownQuotes &&
      trimmed !== ""
    ) {
      if (/^\s/.test(text)) {
        // A bullet that opens with a code block has no text of its own yet.
        current = current === "" ? trimmed : `${current} ${trimmed}`;
      } else {
        // GitHub would join a line at the margin to the bullet too, but
        // trailers and a `One concern:` line are often written right under
        // the last bullet, and they are no part of the change it describes.
        end();
      }
    }
  }
  end();
  return bullets;
}

/** The people the branch's commits credit in their trailers: who wrote
 * the change with the author, and who reviewed it. */
export interface CommitTrailers {
  readonly coAuthors: readonly string[];
  readonly reviewers: readonly string[];
}

const CO_AUTHOR_KEY = "Co-authored-by";
const REVIEWER_KEY = "Reviewed-by";

/** Co-authors and reviewers named in the trailers of the commits in `range`,
 * each once, in the order first seen, oldest commit first. Names are
 * compared without case, because the same person is often typed two ways
 * across commits. */
export async function readTrailers(
  ctx: Context,
  range: string,
  cwd: string,
): Promise<CommitTrailers> {
  // `unfold` joins a value wrapped onto a second line, which would otherwise
  // be cut at the wrap.
  const result = await ctx.git.run(
    [
      "log",
      "--reverse",
      `--format=%(trailers:key=${CO_AUTHOR_KEY},key=${REVIEWER_KEY},unfold)`,
      range,
    ],
    cwd,
  );
  if (result.code !== 0) {
    refuse(
      `could not read the branch's commits for co-authors and reviewers: ${result.stderr.trim()}`,
    );
  }
  return collectTrailers(result.stdout);
}

/** The co-authors and reviewers in `text`, one "Key: value" trailer per
 * line with wrapped values already joined (as `git log` prints them with
 * `unfold`), each once, in the order first seen. Other lines and other
 * keys are skipped. The pull request title check reads a description's
 * trailers with this too, so both sides of its comparison match names
 * exactly as merge does. */
export function collectTrailers(text: string): CommitTrailers {
  const coAuthors = new Map<string, string>();
  const reviewers = new Map<string, string>();
  // Git matches the keys without case and prints each as the commit spells
  // it ("Co-Authored-By" and "Co-authored-by" both occur), so lines are
  // sorted by their key compared the same way.
  const lists = new Map([
    [CO_AUTHOR_KEY.toLowerCase(), coAuthors],
    [REVIEWER_KEY.toLowerCase(), reviewers],
  ]);
  for (const line of text.split("\n")) {
    const colon = line.indexOf(":");
    if (colon === -1) {
      continue;
    }
    const list = lists.get(line.slice(0, colon).trim().toLowerCase());
    const name = line
      .slice(colon + 1)
      .trim()
      .replace(/\s+/g, " ");
    if (list !== undefined && name !== "" && !list.has(nameKey(name))) {
      list.set(nameKey(name), name);
    }
  }
  return {
    coAuthors: [...coAuthors.values()],
    reviewers: [...reviewers.values()],
  };
}

/** Names are compared without case, because the same person is often
 * typed two ways. */
function nameKey(name: string): string {
  return name.toLowerCase();
}

/** Who `required` credits that `credited` doesn't, matched as
 * `collectTrailers` matches them. */
export function missingTrailers(
  required: CommitTrailers,
  credited: CommitTrailers,
): CommitTrailers {
  const absent = (names: readonly string[], from: readonly string[]) => {
    const have = new Set(from.map(nameKey));
    return names.filter((name) => !have.has(nameKey(name)));
  };
  return {
    coAuthors: absent(required.coAuthors, credited.coAuthors),
    reviewers: absent(required.reviewers, credited.reviewers),
  };
}

/** The trailer lines for `credited`, as the squash message writes them. */
export function creditLines(credited: CommitTrailers): string[] {
  return [
    ...credited.coAuthors.map((author) => `Co-Authored-By: ${author}`),
    ...credited.reviewers.map((reviewer) => `${REVIEWER_KEY}: ${reviewer}`),
  ];
}

export interface SquashMessage {
  readonly subject: string;
  readonly body: string;
}

/** The trailer that records, on the default branch, that the merging agent
 * said the maintainer approved a change that needs their yes. */
const MAINTAINER_APPROVED_TRAILER = "Maintainer-Approved";

/** `maintainerApproved` lists the changes the maintainer said yes to (as
 * merge words them); empty when the pull request needed no such yes. */
export function buildSquashMessage(
  pullRequest: {
    readonly number: number;
    readonly title: string;
    readonly body: string;
  },
  credited: CommitTrailers,
  maintainerApproved: readonly string[] = [],
): SquashMessage {
  // Bullets are optional: a pull request is one concern, so its title can
  // say everything, and a bullet repeating it adds nothing. The message is
  // never built from the branch's commits either way.
  const bullets = topLevelBullets(pullRequest.body).map(
    (bullet) => `- ${bullet}`,
  );
  // Nothing can prove the maintainer said yes, so the claim is written
  // where everyone reads it: `git log` on the default branch. A commit
  // there that changes AGENTS.md without this line was merged some other
  // way, and so skipped the request for the yes.
  const trailers = [
    ...(maintainerApproved.length > 0
      ? [`${MAINTAINER_APPROVED_TRAILER}: ${maintainerApproved.join("; ")}`]
      : []),
    ...creditLines(credited),
  ];
  const lines =
    bullets.length > 0 && trailers.length > 0
      ? [...bullets, "", ...trailers]
      : [...bullets, ...trailers];
  return {
    subject: `${pullRequest.title.trim()} (#${String(pullRequest.number)})`,
    body: lines.join("\n"),
  };
}
