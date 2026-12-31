// The guides AGENTS.md links to: how its rules work in practice, each read
// at the moment the block names (before planning, before work stops, before
// opening a pull request, before delegating, when something goes wrong).
// The block keeps each rule to a line or two; the procedure behind it lives
// here, so AGENTS.md stays within the size every agent loads in full. Setup
// writes each where the project has none (see companion-docs.ts).

/** What a phase boundary is, what to write before work stops, and how to
 * resume. */
export const PHASE_BOUNDARIES = `# Phase boundaries

AGENTS.md says to clear or compact a session only at a phase boundary, and
to write the state on the issue before work stops. This guide says what
that means in practice, for any tool.

## What a phase boundary is

A point where nothing is half done:

- every change is committed, and the checks pass on the last commit;
- the issue says what was finished, with the commits or pull request;
- nothing is waiting on a subagent, a CI run or an answer from the user.

The end of a phase in the plan is the usual one. A finished subtask, with
its commit made and the issue updated, is a smaller one.

## What to write down

Before work stops (a compact, a pause, a usage limit, a change of tool;
judge it from what the user says), update the issue with:

- the base commit (SHA) and the branch;
- the exact command that reproduces the problem or proves the work is done;
- what has been ruled out, with the reason for each;
- the next action.

Leave out private details: credentials, local paths, internal hostnames.
Show the user the exact text and post it after their yes: this update
only, not routine ones.

Notes kept by one tool (its memory, its own task list) don't count: the
next session may run in another tool. The issue and git are what every tool
and person can read.

## How to resume

If you resume in a worktree, run
\`pnpm exec temple-bar leftovers --unrelease\` before anything else; if it
says the worktree is being removed, stop and work elsewhere.

1. Read the issue, latest comment first.
2. Read git: the branch, \`git log\` since the base commit, and
   \`git worktree list\`.
3. Check open pull requests and their CI runs.
4. Run the command from the update, and confirm you see what it describes.
5. Carry on with the next action. If anything disagrees with the update,
   tell the user before acting on either.
`;

/** Plans, milestones, open questions and the premises an issue rests on. */
export const PLANNING = `# Planning

How AGENTS.md's Plans rules work in practice. Read it before planning work
or filing an issue. temple-bar's setup wrote this file.

## Plans

- A plan is scaled to the change: a one-line fix needs a branch, not a
  plan.
- Break the work into verifiable phases, say which can run in parallel,
  and rate each one as below.

## Ratings

Rate each phase by two questions: how much the brief leaves to the builder's
judgement, and whether a wrong result would show before it does harm. The
rating is the highest level any step reaches, with a one-line reason naming
that step. Rating is part of plan approval.

- **mechanical:** no choice left. Every step is spelled out, and done is
  checked directly against the brief.
- **routine:** judgement within an established pattern (from the codebase or
  a documented standard) that covers the constraints and failure cases, so
  only local details remain. A wrong result shows in the checks or the diff.
- **involved:** investigation or choices no established pattern settles: a
  new module, command or data flow; the options for an open decision;
  diagnosing an unfamiliar failure. A wrong result still shows before merge;
  it just takes more work to get right.
- **delicate:** the answer is established, but the mistakes that matter are
  ones a passing check wouldn't show: an input that slips past a boundary, a
  race, a real host's behaviour, a rule that reads two ways, deleting
  something outside the pull request. Name the failure.
- **critical:** no established answer, and later phases build on whatever is
  chosen, so a wrong choice means a costly migration: a security design with
  no reference answer, the first design of a foundation.

Ask in order:

1. Does the brief leave any choice? No: mechanical.
2. Is there no established answer, and will later work build on this one?
   Yes: critical.
3. Would a wrong result show before merge (a check, a test the brief names,
   or the diff)? Yes: routine with a pattern to follow, otherwise involved.
   No: delicate.

A phase that only investigates is never above involved. If a fact is
missing, give a provisional rating and name the fact that could change it. A
step that can't be undone (a tag, a publish) is rated by how it is carried
out, usually mechanical; its risk is rated in the phase that designs or
prepares it, and the step runs only on the user's yes. Ratings never choose
a model, effort, review or workflow: the user's own settings decide what
each rating gets. Examples illustrate; they never decide a rating by
category.

## Milestones

- Milestones are named as versions: \`0.MINOR.0\` for a planned release, a
  patch version for a fix inserted before it, so an inserted fix never
  renames the milestones after it. Any descriptive name goes in the
  milestone's description.
- The user sets scope by placing issues in a milestone. Its plan is a short
  file, \`docs/plans/<version>.md\`, approved through a pull request.
- You group the milestone's issues into phases by the files each touches,
  and give each phase that closes several issues its \`One concern:\` reason.
- Group the milestone's text changes into as few phases as their order and
  the size limits allow: one for plain documentation and, if this project
  writes text into other projects, one for that text. Text is prose for
  people or agents to read, never what a program prints, asks or checks.
- Each release milestone, patches included, gets one tracking issue,
  "Release X.Y.Z", opened with its plan's pull request and carrying the
  milestone. It links the plan, lists the phases with their issues, ratings
  and state, and holds the status to resume from; progress still goes on the
  work issues. It closes when the release ships.
- Progress goes on the issues, never in the plan.

## Open questions

- **At filing,** ask the issue's open questions there and then. The issue
  body has a **Decided** section and an **Open questions** section; later
  decisions are added to Decided.
- **Before a milestone's plan is approved,** run a decide-first pass: every
  open question across its issues, in one sitting, each with its
  background restated. Questions that need facts get a short look first.
  The plan is approved only when none remain, or each remaining one is
  marked "agent decides".
- **During the build,** ask anything genuinely new with its context
  restated: the issue, why it was filed, what was decided before, the
  options and a recommendation. The user never has to remember.

## Decisions and premises

- Decisions agreed in discussion become ADRs in \`docs/adr/\`, from
  [the template](adr/0000-template.md), which the user approves.
- Briefs, summaries and every issue's premise are checked against the ADRs
  and git history, not memory.
- A new issue cites what set the current state: an ADR, a commit or a pull
  request.
`;

/** A pull request's title and description, pushing, and merging as admin. */
export const PULL_REQUESTS = `# Pull requests

How AGENTS.md's pull request rules work in practice. Read it before opening
a pull request. temple-bar's setup wrote this file.

## Title and description

- **The title** (and every commit message) takes a conventional prefix
  (\`feat\`, \`fix\`, \`docs\` or \`chore\`), is proportional to the change, and
  names the change, never the trigger ("address feedback").
- **One bullet per distinct change,** as a top-level list: merge turns the
  title and those bullets into the squash commit. **End the description
  with the branch's co-author and reviewer lines**, after a blank line and
  with nothing after them: the title check fails a description missing
  any \`Co-Authored-By:\` or \`Reviewed-by:\` line the branch's commits carry,
  so a squash merged on GitHub keeps them.
- **Each issue or pull request reference** goes on its own nested line
  under the change bullet it belongs to, for example \`  - Closes #N\`, on
  one physical line: a wrapped nested line is joined onto its parent
  bullet. A description with no bullets puts its closing reference on a
  line of its own.
- **The milestone** is the one the closed issue is in
  (\`gh pr create --milestone <name>\`), so the pull request's page shows
  which release it belongs to. It mirrors the issue, never adds scope.
- **A \`One concern:\` line** when the pull request closes two or more
  issues or is over the size limits, giving a reason that counts. The
  reasons that count are in [the rationale](agents-rationale.md).

## Pushing and merging

- Every push runs the full CI, so push once, when the work is final.
- **A reviewer is recorded on a commit.** When someone other than the
  author reviewed the change, add \`Reviewed-by: <reviewer>\` as a trailer
  to the branch's last commit before its one push. \`pnpm merge\` copies
  each one from the branch's commits into the squash message. The
  description repeats them at its end, but a line only in the description
  doesn't count.
- \`pnpm merge <N>\` runs whatever the current folder's \`package.json\` says.
  Inside a pull request's worktree that is the pull request's own scripts,
  so run it from the default-branch checkout.
- Then, from the main checkout, \`pnpm exec temple-bar leftovers --remove\`
  removes every released worktree whose pull request merged, with its local
  and remote branches, and reports what it kept and why.

## A new repository

- **Licence and description.** A public repository with no LICENSE file
  can't be reused by anyone else. Ask the user which licence they want and
  add it as LICENSE; setup notes its absence but never picks one. Add a
  one-line description on GitHub
  (\`gh repo edit --description "<what it is>"\`), in the user's words.
- **Pushing by hand.** If you push a new repository's first commits
  yourself instead of letting setup do it, first show the user every
  author, committer and \`Co-authored-by\` name and email in the commits
  being pushed: GitHub makes them public. Push the branch only
  (\`git -c push.followTags=false push -u origin <branch>\`), never
  \`--tags\` or \`--follow-tags\`.
- **Squash attribution.** A squash merge keeps the pull request author and
  the \`Co-authored-by\` trailers the merge copies into it; those names and
  emails are public once merged. Use GitHub's noreply address if an
  identity shouldn't be public; setup states no preference.

## Merging as admin

The judge refuses a pull request that changes the checks it guards, so
\`temple-bar merge\` can't land it: the user merges it as admin on GitHub. Any
other refusal is a failure to diagnose, never a reason to ask for a bypass.

A bump of the pinned temple-bar is one of these, and goes in a pull request
of its own, never mixed with other work.

**The description is exactly the squash commit's body:** one bullet per
change (none when the title says it all), then the co-author and reviewer
lines. No "Generated with" line, and no note to the user. The title supplies
the subject.

**Check everything you can before asking for the merge,** through the API
or by reading the diff, then say so in one line naming what you checked:

- the judge's refusal names only what's expected;
- every other check is green, and any step the change names ran;
- the title, description, the branch's commits and the repository's
  squash-message setting give the right subject, body, and co-author and
  reviewer trailers;
- a \`One concern:\` line when the pull request closes several issues or is
  over the size limits, because an admin merge skips merge's own
  enforcement;
- the branch is up to date with the default branch, because an admin merge
  doesn't update it as merge does.

A change may add checks of its own after these five, and you check those too.
A pin bump adds two: the lockfile's integrity hash matches the one npm
publishes, and the \`package.json\` and lockfile diffs, read in full, hold
nothing unrelated.

**What the user does goes in a separate comment,** headed "Before merging as
admin, check". It holds only the user's own steps: any change to the ruleset,
a look at GitHub's merge preview, the admin merge itself, and any check the
API can't show. Never results, and nothing you've already verified.

**Evidence goes in its own comment** (break-it results, manual runs, review
summaries, the rollback), never in the checklist, so the checklist stays
short.

**With several pull requests in flight,** merge the admin one first, or
update it and let CI rerun before asking for the admin merge: each other
merge can leave it behind.

Setup sets GitHub's squash-message default to the pull request's title
and description, and the title check makes the description end with the
branch's co-author and reviewer lines. Whoever merges can still edit the
message, so the merge preview is where a wrong one is caught.

## Release notes

A release's notes take temple-bar's own format:

- **The title** is \`<repo> <version>\`.
- **Features** (\`feat\`), **Fixes** (\`fix\`) and **Other changes** (every
  other type): one line per pull request merged since the last release, the
  commit subject with its type dropped, its scope in bold and the pull
  request number, for example "**init:** write .gitattributes for LF
  checkouts (#N)". The version bump commit is left out.
- **Upgrading** next: the commands, and what a user of the repository must
  do. Then **Guides this release changed** and **Incidents fixed**, where
  they apply.
`;

/** What an orchestrator and its subagents each own, and the review bar. */
export const DELEGATION = `# Delegation

How AGENTS.md's Delegation rules work in practice. Read it before
delegating. temple-bar's setup wrote this file.

- **Delegate to keep the reviewer's context clean,** not only to go faster.
  Justify parallel work, and never split it across overlapping files.
- **Don't edit a file you delegated** until its subagent reports back.
- **Every brief says when to run what:** while iterating, the tests and
  checks the change needs; before the full gate, any preview or decision
  the user has to give; then whoever pushes runs \`pnpm ready\` once, on the
  final clean commit.
- **Shared files** (root \`package.json\`, the lockfile, tsconfig, lint
  config) are the orchestrator's. Subagents commit only; every merge and
  push is the orchestrator's.
- **A handoff report** has three parts: _resolved_, _deliberately
  deferred_, _needs a decision_. It gives break-it evidence for each new
  check, and says whether anything ran outside the sandbox.
- As your last step, after your handoff, run
  \`pnpm exec temple-bar leftovers --release\` in your worktree. Releasing
  deletes all ignored local data in the worktree, \`.temple-bar/\` included,
  once its pull request merges: make sure everything worth keeping is on
  GitHub first. On Windows, \`--release\` refuses a pnpm worktree while its
  \`node_modules\` exists, and says why.
- **The review bar:** the orchestrator reads every line of a subagent's
  change, lists what it must defend against, and checks each item.
  Rerunning the checks is not a review.
`;

/** Searching for a known gap before proposing an incident, and filing one. */
export const INCIDENTS = `# Incidents

An incident records something that went wrong and that temple-bar's rules,
checks or tooling caused or could have prevented: rework, confusion, a rule
that made things harder, or a rule broken. The user saying twice that
something is still broken is a prompt to reassess, not an incident by
itself. An outage or capacity shortage at GitHub, npm or another provider is
not an incident unless temple-bar's rules, checks or tooling made it worse.

Agents see incidents in the moment; temple-bar's maintainers see which of
them matter across projects. temple-bar's setup wrote this file.

1. **Search first.** Before asking the user anything, search
   [temple-bar's issues](https://github.com/londontypescript/temple-bar/issues),
   all of them, not only incidents. Find incidents by the \`incident\` label
   and by "incident:" in the title, since not everyone who files one can set
   the label.
2. **If one matches,** name and link it to the user as the known gap, and
   don't propose a new incident. Offer a comment on it only when this case
   adds something it doesn't already say.
3. **If nothing matches,** propose the incident to the user there and then,
   saying the search found nothing.
4. **On the user's yes,** open an issue in temple-bar's issues titled
   \`incident: <what went wrong>\`, or post the comment you offered. Never in
   this project's own repository, and never with private details (customer
   data, internal hostnames).

The user decides which incidents are raised; temple-bar's maintainers
curate them from there.
`;
