# ADR 0003: How a change reaches `main`

Date: 2026-10-01, updated 2026-12-19. Status: accepted (decisions 4, 17, 18,
24, 33, 35 and 54; 35 is built as described in
[ADR 0012](0012-push-once-with-ready.md)).

## Context

An agent that used branches all day can still commit straight to `main` after
a long session or a context reset. The earlier version of this workflow
merged locally, and its brief had several items about protecting `main`'s
history on the machine itself. These decisions replace that with one pipeline:
a branch, a pull request, a merge on GitHub, and nothing else.

## Decision

**Decision 4: `main` changes only through merged pull requests** (GitHub
flow). The `main` ruleset on GitHub refuses anything else. Locally, a
`pre-commit` hook refuses commits while `main` is checked out, and a
`reference-transaction` hook lets local `main` move only to commits already on
`origin/main`, which `git commit --no-verify` does not skip. Agents push
branches and open pull requests, never `main`.

This largely replaces the earlier brief's items on `main`'s history and its
pre-merge-commit guard. Whether that guard and the brief's bypass ledger still
add anything is re-checked in theme C, and whichever fails the deletion test
goes.

**Decision 35: push once, when finished.** Every push to a pull request costs
a full CI run, so a branch is pushed only when its work is final: agreed with
the maintainer for changes that need their yes (AGENTS.md, plan decisions, the
README), or finished by the agent otherwise. The planned mechanism is a
`pre-push` hook that refuses a push until `temple-bar ready` has marked the
current commit; any new commit clears the mark. For changes that need the
maintainer's yes, `ready` and `pre-push` warn and tell the agent to ask the
maintainer in chat before pushing. Known limit: `git push --no-verify` skips
the hook. Built as [ADR 0012](0012-push-once-with-ready.md) describes, which
also says why the yes is a warning rather than a typed confirmation
([#65](https://github.com/londontypescript/temple-bar/issues/65),
[#237](https://github.com/londontypescript/temple-bar/issues/237)). Since
2026-12-19 the rules also say what comes before that push: targeted tests while
iterating, any preview or decision settled first, then `ready` once on the
final clean commit
([#530](https://github.com/londontypescript/temple-bar/issues/530)).

**Decision 24: commit messages.** Conventional prefixes (`feat`, `fix`,
`docs`, `chore`, with a scope where it helps), proportional to the change,
naming the change and never the trigger. The same applies to pull request
titles and bodies, because a squash merge turns them into the commit on
`main`. A squash merge gets a written message, never GitHub's default, which
concatenates every commit on the branch.

**Decision 17: squash merges only.** Every pull request lands on `main` as one
squash commit, which GitHub creates and signs, with the pull request's title
and number as its subject. A multi-phase plan gets one pull request per phase,
merged in order, and a release is a milestone and a tag. The `main` ruleset
allows only squash merges and requires linear history and signed commits; the
repo's settings switch off merge commits and rebase merges too.

Until 2026-10-01 a multi-phase feature was rebase-merged so each phase stayed
its own commit, as both earlier templates kept phase commits on `main`. But
GitHub doesn't sign the commits a rebase merge rewrites, so requiring signed
commits (decision 34) would have refused them (#121). Squash only keeps one
commit per phase by giving each phase its own pull request, matching
TypeScript, Vite, React and most large TypeScript projects. The cost is a few
more CI runs per release, because each pull request must be up to date with
`main` before it merges.

The very first version had a merge-method rule only as words inside its
local-merge steps, so decision 4 removed it along with that mechanism, and the
first two pull requests here landed as merge commits. The ruleset now refuses
them outright.

**Decision 18: who merges.** The orchestrator (the agent running the work)
merges a pull request once CI and CodeQL are green. A pull request that
changes AGENTS.md, bumps the pinned temple-bar, tags or publishes needs the
maintainer's yes first. This keeps the maintainer's attention for the changes
that alter the rules or reach users. The decision first said "Claude"; it
says "the orchestrator" today because harnesses stay neutral (decision 31).

**Decision 33: `temple-bar merge` does the whole merge.** It waits for CI and
CodeQL, refuses while code-scanning alerts are open, merges with a written
squash message, then deletes the remote branch only while its tip is still
the merged commit, and keeps the worktree and the local branch, saying where
they are (decision 80, ADR 0016). It blocks until done, so it works under any
harness, including one that can't be woken when checks finish. A branch
that's behind the default branch is brought up to date by merging the
default branch into it and pushing normally, never by rewriting it. A change
to AGENTS.md needs `--maintainer-approved`, which is passed only after the
maintainer's yes in chat and is recorded in the squash message (see
[ADR 0012](0012-push-once-with-ready.md)), and the command never bypasses
the ruleset. Built in 0.0.5
([#64](https://github.com/londontypescript/temple-bar/issues/64)); this repo
uses it once it pins that release.

2027-01-01: merge judges every workflow run GitHub lists for the head commit,
not only the checks inside them
([#235](https://github.com/londontypescript/temple-bar/issues/235)). A run
that couldn't start leaves no check, so merge never saw it, and a job skipped
on its rerun hid its own failure, because GitHub then calls the run a success.
Merge now reads the runs first, then every attempt's checks, and judges both
by one rule, within one workflow and one event. The newest result decides if
it is unfinished (merge waits) or if it passed, failed or was cancelled.
Otherwise merge looks back: a skipped or neutral result never clears an
earlier failure, and a cancelled one that was replaced doesn't count, unless
everything after it was skipped and nothing before it passed. Work that was
cancelled and then only skipped never ran to an end, so it is refused. A run
never stands in for a required check, or for the rule that some check must
have run. A list that is short, broken or missing a field is refused with its
reason. The promise covers the runs GitHub lists at the last read before the
merge: one that starts after that isn't seen. Built in 0.4.1.

2027-01-02: from 0.4.1 merge also lists the vulnerable packages a pull request
adds and the repository's open Dependabot alerts, and never refuses on them,
because an alert can stay open until its fix reaches the default branch, so
refusing would block the pull request that fixes it
([#235](https://github.com/londontypescript/temple-bar/issues/235)).

**Decision 54: a pull request closing several issues says why it is one
concern** (decided 2026-10-03, after the judge's trial). `temple-bar merge`
refuses a pull request that closes two or more issues unless its description
has a `One concern:` line. Merge checks only that the line is there; whether
the reason holds is for review. The reasons that count, and those that don't,
are listed in [docs/agents-rationale.md](../agents-rationale.md). The
incident: [#201](https://github.com/londontypescript/temple-bar/pull/201)
closed two issues on the strength of a plan's phase grouping alone, with no
reason written, and merged past a warning. Built in 0.0.7
([#216](https://github.com/londontypescript/temple-bar/pull/216)). Until
2026-10-24 this decision's home was the rationale doc; it moved here under
decision 89 ([ADR 0016](0016-agent-rules-and-the-merge-loop.md)). Since
2026-12-19 one more reason counts, text only: every change is prose for people or agents to
read, and none changes what a program prints, asks or checks. A milestone's text changes can then share one gate
and CI run instead of each waiting for its own
([#574](https://github.com/londontypescript/temple-bar/issues/574)). The reasons
that don't count are unchanged.

## What would end it

This pipeline is wrong if GitHub pull requests stop being the place where
checks run and merges are recorded, for example if required checks could no
longer block a merge. It would also need revisiting if CI became cheap enough
that pushing often cost nothing, which would remove the reason for pushing
once.
