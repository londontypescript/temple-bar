# ADR 0004: Which GitHub settings temple-bar applies

Date: 2026-10-01, amended 2026-11-12, 2026-11-13, 2026-12-01 and 2027-01-01.
Status: accepted (decisions 25, 34 and 40).

## Context

Much of temple-bar's enforcement happens on GitHub, not on the machine: the
`main` ruleset refuses direct pushes, merge commits and changes that fail
their checks. GitHub has many more settings than the workflow needs, and a
tool that manages all of them becomes a different product. These decisions
fix which settings temple-bar touches.

## Decision

**Decision 25: CodeQL is a required check on the `main` ruleset.** A pull
request can't merge while code scanning fails, the same as CI. Setup turns on
CodeQL's default setup under the same yes as the rulesets, and adds a
`code_scanning` rule (CodeQL, blocking on errors and on security alerts high
or higher) to the `main` ruleset on a later run, once CodeQL has analysed the
default branch: requiring it before then would block every pull request,
the setup pull request included. The judge's ruleset waits for its workflow
the same way ([ADR 0011](0011-which-checks-judge-a-pull-request.md)). Code
scanning is free only on public repositories, so on a private one setup
explains and leaves it off. The gate fails when the rule is missing or
looser, except on setup's own pull request, while the judge workflow is
still on its way to the default branch: CI's token can't read whether
CodeQL has analysed yet, and that pull request is the one whose merge lets
setup finish.
2026-12-01: Setup sets CodeQL's languages from what is on `main`: `actions`
when workflows are there, and `javascript-typescript` when GitHub's language
list or `main`'s files show TypeScript or JavaScript. Each run offers to add
a missing language under the same yes and never removes one. Setup never
waits: it ends 0 without finishing only while the judge workflow isn't on
`main` yet or CodeQL hasn't analysed yet, saying "Local setup is done;
GitHub protection isn't finished:", and every other unfinished state ends
non-zero. It says finished only from a read taken after its changes, when
the gate's own rule tests pass on the live rules and every language on
`main` has a CodeQL analysis, because GitHub's code scanning rule passes
when no analysis exists. An existing CodeQL entry is never changed; one
weaker than setup's leaves setup unfinished.
([#292](https://github.com/londontypescript/temple-bar/issues/292),
[#364](https://github.com/londontypescript/temple-bar/issues/364)).

**Decision 34: the same GitHub rulesets on every London TypeScript repo,
including signed commits.** Setup applies them, and the gate checks they are
still in place, so a ruleset loosened by hand is noticed. This was tested on real
GitHub on 2026-10-01: a squash merge made by GitHub is signed, but a rebase
merge made by GitHub is not. So every repo merges by squash only (decision 17,
settled in [#121](https://github.com/londontypescript/temple-bar/issues/121)),
and the rulesets require signed commits. This repo's ruleset has done so since
2026-10-01. The ruleset setup creates on a new repo now contains: no deletion,
no force push, a pull request required with 0 approvals and squash as the
only merge method, linear history and signed commits. It targets the
default branch with no bypass. Requiring branches to be up to date waits for
the judge ([ADR 0011](0011-which-checks-judge-a-pull-request.md)): GitHub's
rule only acts on named required checks, and setup can't know a repo's check
names until it installs the judge's
([#148](https://github.com/londontypescript/temple-bar/issues/148)). The definition lives in one place,
`rulesetBody()` in `github-ruleset.ts`. The gate's check that these rules are
still in place compares GitHub's active rules with that definition
([#45](https://github.com/londontypescript/temple-bar/issues/45), see
[ADR 0007](0007-what-the-gate-checks.md)). It supports public repos only: on a private repo CI's default token can't read
rulesets (that needs the Administration read permission), so that case is
decided when the first private London TypeScript repo comes along.
2026-11-12: setup no longer reaches a private repository (decision 100, [ADR 0021](0021-organisation-owned-public-repositories.md)): it refuses one before writing anything, so these sentences describe the gate only.

Creating the ruleset, like creating the repo, needs the user's yes. At a
terminal setup asks. An agent without one asks the user in chat and reruns
setup with `--create-ruleset` (or `--create-repo`), each flag answering only
its own question.

**Decision 40: temple-bar enforces the workflow; it isn't a general GitHub
settings manager.** It applies and checks a short, fixed list of settings
through `gh`: the ones the workflow depends on. Anything beyond that list is
out of scope.
2026-11-13: the list gains the squash merge defaults
([#497](https://github.com/londontypescript/temple-bar/issues/497)). Squash is
the only merge method the `main` ruleset allows, and with GitHub's own default
a merge on the site suggests a body made of the branch's commit messages, which
can drop the description's bullets and trailers. Setup sets the squash commit
title to the pull request's title and the body to its description
(`PR_TITLE` and `PR_BODY`), under the same yes as the rulesets, then reads
them back: settings it can't read, or that still differ after the change,
leave setup not finished, and it never changes them without the yes. The gate
doesn't check them; the required title check validates the description
instead (decision 86, [ADR 0016](0016-agent-rules-and-the-merge-loop.md)).
2027-01-01: the list gains Dependabot alerts
([#235](https://github.com/londontypescript/temple-bar/issues/235)), GitHub's
warnings about dependencies with known security problems. Setup turns them on
under the same yes as the rulesets, then reads the setting back. It turns on
the alerts only, never Dependabot's own update pull requests. Alerts are
advisory: one closes only once its fix is on the default branch, so a check
that refused on open alerts would block the pull request that fixes one. So
unlike the rest of the list, they never decide whether setup is finished. When
they stay off (the user said no, GitHub refused, or the user isn't a
repository admin) or can't be read, setup says so and how to turn them on, and
finishes as it otherwise would. Setup reads the setting through GitHub's
GraphQL API, because the REST API answers "Not Found" both when alerts are off
and when the user isn't allowed to see the setting. GraphQL answers on or off
even to a user who can only read the repository, and says whether the user is
an admin.

## What would end it

This is wrong if the workflow comes to depend on more GitHub settings than a
short fixed list can hold. If more is ever needed, temple-bar adopts
safe-settings rather than growing its own settings manager.
