# ADR 0005: Setup, hooks and worktrees

Date: 2026-10-01, updated 2026-10-02, 2026-10-03, 2026-10-05, 2026-10-07, 2026-10-09 and 2026-10-11. Status: accepted (decisions 5, 16, 21,
22, 30, 32 and 60–62; 32 and 60–62 are built and 30's ignore line ships in
0.0.6, while 16's checks and 30's detection are decided but not built yet).

## Context

A repo gets temple-bar through setup, and its local rules arrive as git
hooks. Agents also create worktrees, one per branch, wherever their harness
puts them. Each of those moments can leave a checkout unprotected or broken:
a fresh clone with no hooks yet, a worktree with no dependencies, or a
worktree nested inside the repo where other tools trip over it.

## Decision

**Decision 5: setup.** The docs lead with a copy-paste prompt for the user's
agent, linking to the README's `#for-ai-agents` section, so the instructions
sit where the agent reads them. The command is
`pnpm create @londontypescript/temple-bar@latest`, which runs the thin
launcher `create-temple-bar`. The project is scaffolded first (by a framework
CLI such as Vite, Next.js or Astro, or by hand), and setup then layers
temple-bar on top of whatever is there. Setup never chooses or writes the
project's toolchain (narrowed by [ADR 0014](0014-setup-writes-fixed-workflows.md):
setup records the pnpm version already running it when the project names
none; and by decision 60 below: setup declares the Node temple-bar needs):
the agent sets the gate's four scripts to the right
commands for the project's stack (decision 23), and setup adapts to the
framework's files instead of replacing them: its rules go into an existing
AGENTS.md as a marked block, its hook install chains onto an existing
`prepare` script, and a `packageManager` naming another tool is explained
before anything is installed. `init` asks
before any GitHub change, writes a `prepare` script, and never deletes
anything. The package has no install scripts: nothing runs merely because it
was installed, and the hooks go in through the project's own `prepare` script,
in plain view. The rules it installs make "ask the user what they're building"
the first step for a new project.

The launcher finishes `pnpm install --frozen-lockfile` after adding the
pinned dependency and before running `init`. Adding a dependency alone does
not run root preparation; frameworks need that step to generate configuration.
Normal installation runs project lifecycle scripts under the project's pnpm
settings, including workspace lifecycle scripts when pnpm installs a workspace.
A failed install stops before `init`; setup never overrides disabled scripts.

Until 2026-10-01 this decision said the command worked with every package
manager; it now says pnpm only, as decisions 9 and 31 require. Until
2026-10-03 it said temple-bar came first and scaffolding followed. Trying
setup on seven popular scaffolders that day showed the opposite order is the
only one that works: run after temple-bar, Vite and Nuxt overwrote its
`package.json` (Vite also deleted AGENTS.md), Next.js and React Router
refused, Astro made a subfolder and Angular hit a conflict. Run first, every
scaffolder left temple-bar room, but each exposed a gap: Next.js and Astro
ship their own AGENTS.md, SvelteKit its own `prepare` script, Angular an npm
`packageManager`, and none of them the gate's four scripts. A
temple-bar-template repo, which carried a frozen copy of setup's output,
was retired the same day for the same reason: it drifted from setup and
blocked scaffolders.

**Decision 21: fresh clones.** The README says the hooks arrive with the
install. Nothing more is built for it: the audience runs the install anyway.

**Decision 22: before install, hooks fail closed.** Where temple-bar isn't
installed yet, the hook shims refuse rather than let the change through. A
hook that quietly passed whenever its tool was missing would let `main` move
unchecked in exactly the checkouts nobody had set up. The friction this
causes (a checkout refusing a fast-forward until `pnpm install` has run) was
left open when 22 was decided. Decision 32 answers it for new worktrees; the
main checkout's case is
[#104](https://github.com/londontypescript/temple-bar/issues/104).

**Decision 16: worktrees.** The harness decides where worktrees go, and
`git worktree list` is the truth. temple-bar checks the harms instead:
dependencies installed and in sync, `.env` keys present (env files copied in,
keys checked and values never printed), and an explanation when tools scan
nested worktrees. This replaces the earlier brief's own worktree rules.

The same decision turns the brief's "branch only from a gated commit" into a
`reference-transaction` check keyed on what a branch is, not its name, so
renaming a branch can't get round it (theme D).

**Decision 30: the location stays the harness's choice; a worktree inside
the repo is made safe.** Each harness, and each person, puts worktrees where
its own mechanism does: Claude Code inside the repo at `.claude/worktrees/`,
Codex and Antigravity outside it by default. temple-bar never sets, assumes or
recommends a location. Instead, setup git-ignores `.claude/worktrees/`, as
Claude Code's own docs ask, and the README asks every project to make its own
checks follow `.gitignore`, so a worktree inside the repo is never linted or
tested as part of the main checkout. Detecting the harms that remain (a
nested worktree that isn't git-ignored, is reached by ESLint or other tools,
or runs on the main checkout's `node_modules`) is still planned, through git
alone, so the checks are the same whichever tool made it.

Until 2026-10-02 this decision also said the docs would recommend keeping
worktrees outside the repo. Trying setup by hand showed the cost: Claude
Code's default, and its docs, put worktrees inside the repo, so that advice
had every Claude Code user working against their tool. Making the inside
location safe works for every harness.

**Decision 32: temple-bar sets up every new worktree.** A `post-checkout` hook
runs when any tool calls `git worktree add`: it installs dependencies with
pnpm and copies the env files in (keys checked, values never printed). The
harness still picks the location. This turns decision 16's dependency and
env-file checks into setup, with the checks kept as the backstop.

The reason was an incident: after setup ran in a worktree, `core.hooksPath`
was set in the config every worktree shares, so a fast-forward in the main
checkout ran a hook before temple-bar was installed there, and the hook failed
closed. Worktrees on branches from before the setup had no hooks at all,
silently.

The cause was where the hooks lived. `core.hooksPath` was the relative path
`.githooks`, in config every worktree shares, while the hook files were
tracked in the repo. git resolves a relative hooks path against each
worktree's own files, so which hooks ran depended on the branch each worktree
had checked out: none on a branch from before setup, and a fast-forward that
brought `.githooks/` in wrote the files before it moved the ref, so the hooks
appeared half-way through, in a checkout with no `node_modules`. So:

- **The hooks live in git's own hooks folder in the shared git directory**
  (`<git-common-dir>/hooks/`), with `core.hooksPath` unset. The same hooks
  run in every worktree, whatever its branch. `hook install` removes
  `core.hooksPath` when it is `.githooks`, as earlier releases set it, and
  reports any other value as a conflict. The tracked `.githooks/` folder is
  no longer used; setup never deletes, so removing it is the user's step.
  Per-worktree config (`extensions.worktreeConfig`) was rejected: it changes
  how other git tools must read the repo, and a new worktree would start with
  no hooks.
- **A hook runs the temple-bar that wrote the shims, else this worktree's,
  else another worktree's.** Each install that puts its own shims in place
  records its checkout beside them. An older temple-bar, pinned by an older
  branch, may not know every hook the shims call, so the writer goes first.
  A new worktree, or one whose branch predates setup, has no `node_modules`
  yet and is still checked. The checks then come from that copy's version,
  which may differ from the one this branch pins; that is accepted, since
  the hooks guard rules that hold across the repo.
- **Failing closed (decision 22) now means: no checkout has temple-bar.**
  That keeps the protection where nothing is installed anywhere, without
  refusing work in a checkout merely because its own install hasn't happened
  yet. It still refuses in a fresh clone before its first install.
- **A shim another temple-bar version wrote is kept, not a conflict.** Every
  worktree's `pnpm install` writes into the one shared folder, and a worktree
  on an older branch installs an older temple-bar. Its install must neither
  fail nor take the shims back to its own version; a newer release replaces
  the shims it knows from earlier releases.

The `post-checkout` hook sets up a worktree only when git passes a previous
HEAD of all zeros and the checkout is a linked worktree, which is what `git
worktree add` produces (a fresh clone also passes zeros, but is the main
worktree). Any other checkout in a linked worktree returns at once in the
shim, without starting Node. A checkout in the main checkout does start Node,
so the hook can warn when the main checkout has left the default branch: for
another branch or a detached HEAD, it says how to put it back and to do branch
work in a worktree. That is only a warning, printed after the checkout has
happened: it never fails a checkout, and with temple-bar installed in no
checkout it stays quiet. In the new worktree the hook:

1. Copies env files from the main worktree: every git-ignored file whose name
   starts with `.env` and doesn't end in `.example`, at the root and in any
   folder git doesn't ignore, so a monorepo package's own `.env` comes too. A
   file goes in only if its folder exists on the new branch, never over a
   file already there, and keeps its permissions.
2. Checks every committed `<name>.example` env template against `<name>`,
   naming the keys the template lists and the file lacks, or that the file
   is missing. Only file and key names are printed, never a value.
3. Runs `pnpm install --frozen-lockfile` when the worktree has a
   `pnpm-lock.yaml`, once the pnpm that will run has been checked against
   the project's pin (decision 62). If either fails, the hook exits non-zero and says the
   worktree exists and which command finishes the setup: a hook can't undo
   a checkout.

Env files come before the install, so they are in place even when the
install fails.

**Decisions 60–62: the runtime temple-bar and its installs run on.** In a
trial with 0.0.10, a new worktree's install ran an old global pnpm 8 that
came first on the PATH a desktop harness gave git. pnpm 9.7 and later switch
themselves to the version `packageManager` names; pnpm 8 runs as itself, and
can't read today's lockfile. The project also said "Node 24+" only in prose,
and nothing stopped temple-bar running on an older Node. temple-bar is
applied to brand-new repos, so these rules have no older projects to spare.

- **Decision 60: setup declares Node.** With no `engines.node`, `init` adds
  `>=24`. A plain `>=` below 24, such as the `>=22.12.0` Astro's scaffold
  writes, is raised and reported: CI runs 24 and temple-bar won't run below
  it, so a lower floor claims support nobody tests. Any other form is left
  alone and ends setup non-zero with the fix: setup can't compare it, and
  some such ranges (`^22`) exclude the only Node temple-bar runs on. The minimum is its own
  constant, apart from the Node version CI uses, so moving CI forward doesn't
  raise every new project's floor.

  Revised 2026-11-01 by decision 99
  ([ADR 0020](0020-only-the-current-node-lts.md)): from 0.3.0 CI runs Node
  26 while the floor stays 24 until 0.4.0, the separate constant this
  section describes.

  Revised 2026-12-19 by decision 99
  ([ADR 0020](0020-only-the-current-node-lts.md)): from 0.4.0 the floor is Node
  26, so setup adds `>=26` and raises any lower plain `>=`, including the
  `>=24` earlier releases wrote.

- **Decision 61: temple-bar checks its own Node first.** Both entry points
  (`temple-bar`, which every hook runs, and the launcher) check the Node
  version in a tiny file that loads the real code only afterwards, so the
  check runs even where the rest wouldn't load. Below the minimum they change
  nothing and name the Node found, its path and the fix. This checks the Node
  running temple-bar only: the same PATH doesn't prove pnpm runs on the same
  Node. No `node` on PATH at all is outside it: the shell can't start
  temple-bar, and the shims already refuse rather than let a change through.
- **Decision 62: check the pnpm that will install, before installing.** The
  post-checkout hook asks `pnpm --version` exactly as it will run the install
  (same command, folder and environment, so the answer holds on Windows too)
  and compares it with `packageManager` (an integrity suffix ignored) and an
  exact `devEngines.packageManager`. Two exact pins that differ are refused as
  a manifest problem; a range installs with a note that it wasn't checked. On
  a mismatch or a failed probe nothing is installed, and the message says
  what was declared and found, where that pnpm probably lives (the first on
  PATH: pnpm can't reliably report its own path), and the fix: give the tool
  that ran `git worktree add` a pnpm 9.7 or later, or the pinned one. pnpm
  switching itself, even downloading, is pnpm's own behaviour and allowed;
  temple-bar never installs or switches anything. The launcher runs the same
  check before its first pnpm command; with no pin yet it compares with the
  pnpm that started it, whose version `init` then records.

### Historical upgrades (implemented for the forthcoming 0.0.10 release)

Recognize authentic published earlier hook and workflow outputs, upgrade
only those unchanged copies, create missing copies, and preserve edits or
unknown newer content. Workflows retain the existing CRLF normalization;
hooks use exact bytes. A marker alone does not establish ownership or
compatibility. Unknown marked shared hooks retain the existing installer
behavior with an ambiguity warning; the gate remains strict. Known workflow
conflicts, including the judge workflow, are reported rather than overwritten.

Preservation is not a promise that an older gate accepts future shim bytes.
Published older gates cannot learn later hashes. Keep current shim bytes
where possible; a forward-compatibility protocol is outside this repair.
Independent frozen output from integrity-verified published npm packages
exercises replacement and guards against omitting the previous output
when a shipped template changes. Release-tag and artifact-inventory checks
reject a stale baseline; installed packed delivery covers preservation and
shared-worktree install order.
See the approved [0.0.10 phases](../plans/0.0.10.md).

## What would end it

This is wrong if harnesses converge on one worktree location that temple-bar
could rely on: setting the location would then be simpler than detecting the
harms of every location. It would also need revisiting if
failing closed before install caused more harm than an unprotected checkout,
for example if most users never ran the install. Scaffold-first is wrong if
the popular scaffolders start working safely inside an existing project, or
if adapting to each one's files grows into more code than shipping a
toolchain would be. Decision 62 is wrong once every pnpm a user could have
switches itself to the pin: a mismatch could then no longer happen.
