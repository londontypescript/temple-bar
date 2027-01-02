# What is actually enforced

Which of the rules in [AGENTS.md](../AGENTS.md) something actually stops, and
which rely on agents and people following them. Stated plainly so no rule is
mistaken for a control. This table describes the repo today; update it in the
same pull request as any change to a mechanism. A rule that drifts needs a
mechanism, not stronger wording. A phase in a parallel wave reports its row in
its handover instead, and the wave's rows land together in one docs pull
request after its last merge.

| Rule                                                                   | Mechanism                                                                                                                                                                                                                       | Strength                            |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `main` changes only through pull requests                              | GitHub ruleset on `main`                                                                                                                                                                                                        | **Blocked** on GitHub               |
| No force-push or deletion of `main`                                    | GitHub ruleset on `main`                                                                                                                                                                                                        | **Blocked** on GitHub               |
| CI passes before merge                                                 | the `main` ruleset's required status checks                                                                                                                                                                                     | **Blocked** on GitHub               |
| Every workflow run on the head commit passes before merge              | `merge` waits for the deciding run of each workflow and event and refuses one that failed, from 0.4.1; GitHub itself blocks only on the required checks, and nothing forces `merge`'s use                                       | **Prose only**                      |
| One concern per pull request, or a `One concern:` line                 | `merge` refuses oversize or 2+ issues without it; CI warns                                                                                                                                                                      | **Blocked** by merge                |
| CodeQL passes before merge                                             | ruleset `code_scanning` rule, checked by the gate                                                                                                                                                                               | **Blocked** on GitHub               |
| Squash merges only on `main`                                           | ruleset: squash only, linear history; repo settings                                                                                                                                                                             | **Blocked** on GitHub               |
| Squash commit message taken from the pull request                      | setup sets `PR_TITLE` / `PR_BODY` under the protection yes and reads it back, from 0.3.0; nothing checks it later                                                                                                               | **Prose only**                      |
| Dependabot alerts on                                                   | setup offers them under the protection yes and reads the setting back, from 0.4.1; when they stay off or can't be read it says so and finishes; `merge` lists open and added ones, or says why it can't, and never refuses      | **Prose only**                      |
| Signed commits on `main`                                               | ruleset: required signatures (GitHub signs squashes)                                                                                                                                                                            | **Blocked** on GitHub               |
| No commits to the local default branch                                 | pinned temple-bar hooks, once installed                                                                                                                                                                                         | **Blocked** locally                 |
| Local default branch moves only to GitHub                              | pinned `reference-transaction` hook; setup records which branch that is from GitHub's API, or says which one the hooks protect, from 0.4.1                                                                                      | **Blocked** locally                 |
| Installed hooks present, unedited and executable                       | the gate's core check, so `ready` stops too; executable on macOS and Linux only, from 0.4.0                                                                                                                                     | **Blocked** locally                 |
| File length                                                            | the pinned gate in CI                                                                                                                                                                                                           | **Blocked** via CI                  |
| Delegated file scopes                                                  | nothing yet; scope locks are planned for 0.7.0                                                                                                                                                                                  | **Prose only**                      |
| No weakened checks                                                     | partly: the judge guards the checks' files and scripts, and the gate refuses do-nothing scripts and lint that allows warnings; nothing stops a suppressed rule or a skipped test                                                | **Prose only**                      |
| Who merges without asking                                              | nothing                                                                                                                                                                                                                         | **Prose only**                      |
| Commit-message format                                                  | `commit-msg` hook; skipped by `--no-verify`                                                                                                                                                                                     | **Blocked** locally                 |
| Pull request title format                                              | `temple-bar pr-title` in CI                                                                                                                                                                                                     | **Blocked** via CI                  |
| Co-authors and reviewers kept by a squash on GitHub                    | `temple-bar pr-title` in CI fails a description that doesn't end with every `Co-Authored-By:` and `Reviewed-by:` line on the branch's commits, from 0.3.0                                                                       | **Blocked** via CI                  |
| No force-push of a feature branch                                      | `pre-push` hook; skipped by `--no-verify`                                                                                                                                                                                       | **Blocked** locally                 |
| Size warned before a push                                              | `pre-push` hook; `ready` after a passing gate, measured as `merge` measures, from 0.2.2                                                                                                                                         | **Warned** only                     |
| Comments in plain words, no plan IDs                                   | nothing                                                                                                                                                                                                                         | **Prose only**                      |
| Plan before code                                                       | nothing                                                                                                                                                                                                                         | **Prose only**                      |
| Multi-issue phase states its One concern                               | nothing until #230                                                                                                                                                                                                              | **Prose only**                      |
| Issue premise checked against history                                  | nothing                                                                                                                                                                                                                         | **Prose only**                      |
| Performance work benchmarked against a frozen baseline                 | nothing                                                                                                                                                                                                                         | **Prose only**                      |
| Long CI experiments smoke-tested first                                 | nothing                                                                                                                                                                                                                         | **Prose only**                      |
| Tracker updated per subtask                                            | nothing                                                                                                                                                                                                                         | **Prose only**                      |
| Milestone scope stays the user's                                       | nothing                                                                                                                                                                                                                         | **Prose only**                      |
| Whether wide changes mean duplication                                  | nothing: judgement                                                                                                                                                                                                              | **Prose only**                      |
| Worktree per branch; merge steps                                       | `pnpm merge` (`temple-bar merge`); nothing forces its use                                                                                                                                                                       | **Prose only**                      |
| Merged work leaves no worktree or branch                               | `leftovers --remove` removes only released, finished, clean worktrees, with leases on both branch deletions, and refuses an unsafe removal, from 0.3.0; nothing makes anyone run it                                             | **Prose only**                      |
| A session releases its worktree last and unreleases it first on resume | nothing                                                                                                                                                                                                                         | **Prose only**                      |
| Main checkout stays on the default branch                              | `post-checkout` hook warns on a switch or detach                                                                                                                                                                                | **Warned** only                     |
| Push once, after the gate passed                                       | `ready` + `pre-push` from the pin that ships them                                                                                                                                                                               | **Blocked** locally                 |
| Branch caught up with the default branch before ready                  | `ready` fetches it and refuses a behind branch, from 0.2.0                                                                                                                                                                      | **Blocked** locally                 |
| `gate` and `merge` run only the pinned temple-bar                      | refused first in every gate mode (so `ready` too) and in `merge` before GitHub; exact pins only, from 0.2.2                                                                                                                     | **Blocked** locally                 |
| Maintainer asked in chat before a push                                 | `ready` and `pre-push` warn; see the limits below                                                                                                                                                                               | **Warned** only                     |
| Maintainer's yes for an AGENTS.md merge                                | `merge` needs `--maintainer-approved`, records it                                                                                                                                                                               | **Detected** after                  |
| Reviewer recorded as a `Reviewed-by` trailer                           | `merge` copies the branch commits' trailers into the squash, from 0.2.0; from 0.3.0 the title check also requires the description to repeat them; nothing adds them to commits                                                  | **Prose only**                      |
| AGENTS.md within 200 lines and 32 KiB                                  | the pinned gate in CI                                                                                                                                                                                                           | **Blocked** via CI                  |
| temple-bar's AGENTS.md block present and unedited                      | the pinned gate in CI; from 0.2.0, also when AGENTS.md or its block is missing                                                                                                                                                  | **Blocked** via CI                  |
| Ruleset not deleted or loosened                                        | the pinned gate in CI (public repos)                                                                                                                                                                                            | **Blocked** via CI                  |
| Check changes merged by the maintainer                                 | judge workflow + its ruleset, from 0.0.7; from 0.4.0 its reason also shows on the pull request; see below                                                                                                                       | **Blocked** on GitHub               |
| temple-bar's lockfile entries unchanged                                | the judge, from 0.0.8                                                                                                                                                                                                           | **Blocked** on GitHub               |
| temple-bar.config.json limits unchanged                                | the judge, from 0.0.8                                                                                                                                                                                                           | **Blocked** on GitHub               |
| Bypass merges seen by the maintainer                                   | `merge` lists the past month's, from 0.0.8                                                                                                                                                                                      | **Detected** after                  |
| Judge's ruleset still required                                         | the pinned gate in CI (public repos), from 0.0.7                                                                                                                                                                                | **Blocked** via CI                  |
| Gate and title checks required on `main`                               | `main` ruleset, gate (public repos), from 0.0.9                                                                                                                                                                                 | **Blocked** on GitHub               |
| Gate and title workflows unchanged                                     | the pinned gate in CI, from 0.0.9                                                                                                                                                                                               | **Blocked** via CI                  |
| Every workspace package's four scripts present and run                 | the gate, from 0.1.0                                                                                                                                                                                                            | **Blocked** via CI                  |
| TypeScript files type-checked, test files run                          | the gate, from 0.2.0 (inclusion, not strictness)                                                                                                                                                                                | **Blocked** via CI                  |
| Lint scripts fail on ESLint, oxlint and Biome warnings                 | the gate reads each package's `lint` script for the tool's flag, from 0.3.0, and refuses one that hands off to a pnpm workspace run, turbo or nx, from 0.4.1; a wrapper such as `node scripts/lint.mjs` is not read             | **Blocked** via CI                  |
| No tag-deleting regexes or bare `RegExp` text in tests                 | the pinned gate in CI, from 0.3.0; these two shapes only, CodeQL stays the wider check                                                                                                                                          | **Blocked** via CI                  |
| LF line endings in every checkout                                      | setup writes `.gitattributes` when there's none, else names the line to add (`git check-attr`), from 0.2.2                                                                                                                      | **Warned** only                     |
| Existing Windows checkouts renormalised                                | setup prints the steps, from 0.2.2; nothing runs them                                                                                                                                                                           | **Prose only**                      |
| Setup only on organisation-owned public repositories                   | setup refuses a personal owner or a non-public repository before writing anything, from 0.3.0; nothing stops a later transfer or visibility change                                                                              | **Blocked** at setup                |
| A new repository's first push shows who it publishes                   | setup lists every commit identity and pushes only with the matching `--identities` code, from 0.3.0; an agent can pass the code without showing the user                                                                        | **Warned** only                     |
| Setup says set up only when protection is in place                     | setup reads the rules GitHub enforces after its changes, runs the gate's own rule checks on them, and needs a CodeQL analysis of every language on `main`, from 0.3.0; nothing checks again later except the gate's rule checks | **Blocked** at setup                |
| The judge's ruleset lets only the repository admin role past it        | setup reports any other bypass list and ends non-zero, from 0.3.0; it puts the list back only on a repository admin's yes at a terminal                                                                                         | **Detected** after                  |
| The parts of a split gate add up to the whole gate                     | `temple-bar gate --verify-parts` in CI, on the Windows legs                                                                                                                                                                     | **Blocked** via CI                  |
| Files unchanged while the gate runs                                    | the gate, whole and by parts: type, identity, size, mtime and ctime of every file git lists and doesn't ignore, before and after, from 0.4.0; limits below                                                                      | **Blocked** via CI                  |
| Every package's scripts unchanged                                      | the judge, from 0.1.0                                                                                                                                                                                                           | **Blocked** on GitHub               |
| No `package.yaml` or `package.json5` added, changed or removed         | the judge, from 0.4.0, at any depth; pnpm reads either as a manifest                                                                                                                                                            | **Blocked** on GitHub               |
| pnpm's install settings unchanged at any depth                         | the judge, from 0.1.0; from 0.3.0 a catalog-only change to the root `pnpm-workspace.yaml` passes under ADR 0015's grammar, in the judge, `ready` and `merge` alike                                                              | **Blocked** on GitHub               |
| Pin bump in its own pull request                                       | the judge's refusal lists every other path, from 0.2.0                                                                                                                                                                          | **Prose only**                      |
| Release notes finished before publishing                               | `pnpm release:publish` refuses unfinished notes                                                                                                                                                                                 | **Blocked** locally                 |
| Release tier passes before a release stages                            | `release.yml`'s `publish` needs `release-check`, from 0.1.0                                                                                                                                                                     | **Blocked** in the release workflow |
| Every promise keeps a pull-request-tier test                           | the coverage map, checked in review                                                                                                                                                                                             | **Prose only**                      |
| One-line description the same everywhere                               | tests; About text by a CI step                                                                                                                                                                                                  | **Blocked** via CI                  |
| Windows run after a failed CI Windows leg                              | `pnpm windows-run --only <file>` first, the full `pnpm windows-run` when the failure isn't one file, run by hand                                                                                                                | **Prose only**                      |
| Git's `sh` checked before CI's Windows parts install                   | `node scripts/windows-run/remote/readiness.ts`, an early step in both Windows part jobs, from 0.4.0; a test fails if either loses it                                                                                            | **Blocked** via CI                  |
| Incident asked about, filed as an issue                                | nothing yet; capturing incident proposals is not in a milestone                                                                                                                                                                 | **Prose only**                      |
| Incident issues labelled, whoever files them                           | `incident-label.yml` labels an `incident:` title                                                                                                                                                                                | **Detected** after                  |

Markdown integrity in the gate, from 0.0.10, covers actual local links/images
and undefined explicit full/collapsed reference labels. From 0.4.1 it reads
documents with micromark and its GitHub autolink, footnote and table
extensions; maths (`$`) and directives (`:::`) are ordinary text. Comments, code and HTML raw-text examples do
not create references; balanced destinations are preserved. The fixed set
reads no project style configuration and cannot be disabled by generic lint
directives. Inline-code path mentions are not existence assertions. Packed
delivery regressions preserve framework documents and show genuine missing
targets and labels still fail. See the 0.0.10
[approved plan](plans/0.0.10.md).

Historical generated-output upgrades arrived in published 0.0.10:
setup replaces authentic published older hooks/workflows,
preserves edited or unrecognized content, and reports workflow conflicts.
Independent frozen npm output, release inventories and installed packed
regressions defend ownership and preservation. Existing shim/workflow bytes
and exact hook/workflow policy were unchanged by it.

From 0.4.0, the gate fails when a file changed while it ran, even if the
change was undone. It compares the metadata of the files git lists, so it
doesn't see a temporary file created and removed between its two snapshots;
changes to ignored files, inside `.git`, inside a submodule or a nested
repository, or outside the checkout, what a symlink points at included; a
whole folder moved away and moved back; or an edit undone within one tick of
the disk's clock (milliseconds on most, a second or two on a few).

Known limits of the required gate and title checks: the gate reads the rules
GitHub enforces on `main`, which don't show who may bypass them, so it can say
the checks are required, not that nobody can bypass them. And GitHub knows a
required check only by its name and the app that reports it, not by the
workflow that runs it. A pull request that deletes `temple-bar-gate.yml` and
adds a job of its own named `temple-bar gate` satisfies the rule; the judge
fails it, but an admin bypass of the judge's ruleset merges it, and from then
on CI never runs the real gate. That one bypass is visible only in `merge`'s
list of bypass merges, for a month. Agents use the maintainer's account, so
the bypass needn't be the maintainer's own act: the fix is agents with their
own GitHub identity
([#145](https://github.com/londontypescript/temple-bar/issues/145)), and until
then, noticing the removal on every later pull request
([#293](https://github.com/londontypescript/temple-bar/issues/293)).

Known limits of push-once ([ADR 0012](adr/0012-push-once-with-ready.md)):
`git push --no-verify` skips the `pre-push` hook, so CI and the ruleset stay
the final barrier (a skipped hook costs a red CI run, never a broken
`main`).

Known limits of the maintainer's yes (same ADR): this is detection, not
prevention. `ready` and `pre-push` only warn, and `--maintainer-approved`
is a claim the agent makes itself, which nothing checks. What it buys is
visibility: merge's summary lists each change that needs the yes, and the
squash commit carries a `Maintainer-Approved:` line, so a commit on `main`
that changes AGENTS.md without one was merged some other way and skipped
the request. Real enforcement needs agents to have their own GitHub
identity ([#145](https://github.com/londontypescript/temple-bar/issues/145)),
so GitHub itself can require the maintainer's code-owner review.

Known limits of the judge ([ADR 0011](adr/0011-which-checks-judge-a-pull-request.md)):
the maintainer merges a change to the checks through the judge's ruleset,
which lets the repository admin role past it through a pull request. Agents
use the maintainer's account, so GitHub can't tell that merge from an
agent's. `temple-bar merge` never makes it, and lists every one made on the
default branch in the past month, for the maintainer to recognise as theirs.
That is detection, not prevention, and only for a month: GitHub keeps its
rule history no longer, so a bypass made while no merge ran within the month
is seen only by reading that history directly. The catalog exception reads the
tree only: CI's own configuration (an `npm_config_pnpmfile`, a runner's rc
file) must set no pnpmfile, config dependency or override, and temple-bar's
workflows set none.

A rule that exists only as prose is a rule that will eventually be violated. If
you find one drifting, the fix is a mechanism, not stronger wording. When a
mechanism ships, shrink its rule in AGENTS.md to one line.

From 0.0.10, the gate accepts only verified comment-only unused
JavaScript/TypeScript file findings (decision 59). A public Knip capture
reporter and bounded strict file reader preserve native diagnostics and all
real unused code, exports, types and analyzer failures. Packed SvelteKit
regressions exercise the exception and retained failures.

From 0.1.0, Knip still runs once at the root over the whole workspace, so a
shared package's code that only its sibling packages use counts as used. The
gate names the packages that hold Knip's findings, or the root; that naming
never turns a failure into a pass. temple-bar writes no Knip config: entries
that Knip's plugins don't find are declared in the project's own.

This repo pins published 0.4.0, so the rules marked "from 0.4.0" and earlier
apply to it: each of its two packages runs its own four scripts. The root's
`test` runs `scripts/` and `e2e/`, each package's runs its own `src/`, and a
test in the suite (`scripts/selected-tests.test.ts`) fails if any tracked test
file is run by none of them or by more than one.

The release scaffold checker validates the packed gate's complete check report,
exact per-framework missing-script expectations, verdict and exit code.
Type-check coverage must have the result recorded for that scaffolder, and the
unchecked files it lists must be the scaffold's own. Test coverage must be
skipped for having no test files. Every other local check must pass, except a
lint script refused for letting warnings pass; only the four GitHub-rule checks
may be skipped, with the explicit isolated-origin reason. Missing, malformed or
unexpected reports fail compatibility. Authentic scaffold Markdown is recorded and its
bytes must survive setup; compatibility with missing scripts is not full gate
success. `pnpm scaffold-check` exercises all seven live scaffolders before a
release; it is an on-demand release check, not a required CI job.
The scaffold process runner waits for the Windows tree-stop command to finish
before returning from the parent-close path, and reports command failures.
Tests verify command completion ordering and that descendants stop writing
after termination; writes before the stop do not imply surviving descendants.
