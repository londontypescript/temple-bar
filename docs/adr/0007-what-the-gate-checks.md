# ADR 0007: What the gate checks

Date: 2026-10-01, updated 2026-10-03 and 2026-10-09, revised 2026-11-12:
lint scripts deny warnings
([#496](https://github.com/londontypescript/temple-bar/issues/496)), and
2026-11-13: regex shapes in tests
([#512](https://github.com/londontypescript/temple-bar/issues/512)), and
2026-12-19: knip stays free of zod
([#554](https://github.com/londontypescript/temple-bar/issues/554)), and
2027-01-01: lint scripts that hand off are refused
([#521](https://github.com/londontypescript/temple-bar/issues/521)) and
Markdown is read with micromark
([#357](https://github.com/londontypescript/temple-bar/issues/357)). Status:
accepted (decisions 10, 15, 20, 23, 36, 43, 59, 102 and 103; 10 and 15 are
recorded below with their implementation status).

## Context

`temple-bar gate` is the single check that decides whether a change may
merge: CI runs it, and the `main` ruleset requires CI. Whatever the gate
doesn't check is held by prose only. These decisions set what it requires of
a project, which tools it uses, and how it behaves.

## Decision

**Decision 23: the gate owns the checks.** The gate requires the project's
`typecheck`, `lint`, `test` and `format:check` scripts, and runs them all
every time. They are required as soon as the repo has content of its own,
whatever its language or file types, and a script that does nothing (such as
`echo ok` or `true`) fails. Which commands they run is the project's choice,
usually made by its agent from what's in the folder; temple-bar doesn't
supply a toolchain (decision 5).

- _Content of its own_ means any file beyond the ones a project starts
  with: what setup writes (`AGENTS.md`, `package.json`, `.gitignore`), the
  lockfile, `temple-bar.config.json`, and what GitHub offers to create with
  a new repository (`README.md`, `LICENSE`). Only those exact names at the
  top of the repo count as starting files; vendored or built folders
  (`node_modules`, `dist` and the like) and nested worktrees never count as
  content. No list of file extensions is involved.
- _Does nothing_ is a short, exact list: an empty command, `true`, `:`,
  `exit` or `exit 0`, a bare `echo ...`, or a chain made only of these. The
  message names the script and what belongs there. Subtler ways to weaken a
  script are left to the judge, which guards the scripts against later
  changes from 0.0.7
  ([ADR 0011](0011-which-checks-judge-a-pull-request.md)).
- Every required script that exists and does something runs, even when
  another is missing or does nothing, so one gap never hides another
  script's failures. The gate exits 2 when a script is missing or does
  nothing, and 1 for any other failure.

CI runs the pinned `pnpm gate` as the merge condition; `pnpm build`
stays a separate CI step. The repo's own duplicate length script went: see
[ADR 0001](0001-length-check-moves-into-the-gate.md) for that story. Before
this, the rules said the pinned gate was the merge condition while CI still
ran the source tree's own checks, the gate skipped `format:check`, and the
length cap was checked twice. Until 2026-10-03 "content" meant files with a
JavaScript or TypeScript extension, so a project whose code had other
extensions passed with none of its checks run; found by running the gate on
a `cargo init` project. Until then, too, one missing script stopped the
others from running, so a project's linter could go unrun until it had all
four scripts; found in the scaffolder trials.

**Decision 10: base-check tools.** gitleaks will come through a verified
download (a pinned version and SHA-256 per operating system, cached); not
built yet, planned for 0.5.0
([#49](https://github.com/londontypescript/temple-bar/issues/49)). npm tools
(micromark, knip) are package dependencies, pinned by the lockfile. From
0.4.1 the gate reads Markdown with micromark, the parser markdownlint uses
inside, and its GitHub autolink, footnote and table extensions
([#357](https://github.com/londontypescript/temple-bar/issues/357),
2027-01-01). markdownlint's library did it before: the gate used none of its
style rules, and its maths extension brought in KaTeX, which had an open
advisory. Maths (`$`) and directives (`:::`) are therefore read as ordinary
text.
knip stays at 6.48.0 until a later version no longer brings in zod through
`formatly`, as every one from 6.49.0 does: zod 4.6.5, which knip 6.39.0
brought in, had a known denial of service
([#554](https://github.com/londontypescript/temple-bar/issues/554),
2026-12-19). That requirement is reconsidered if it would otherwise block a
security fix in knip or oxc-parser.
Built-in Markdown integrity checks cover actual local links and images,
including supported HTML references, and undefined explicit full/collapsed
reference labels. They do not require files mentioned only in inline code
to exist. Markdown style belongs to the project's `lint` and `format:check`.
The mandatory integrity set neither reads project Markdown style settings
nor honors generic markdownlint-disable directives. Escaped prose and code
examples are not interpreted as navigable links. Checks use Git-listed
targets and do not depend on the network for links.

This revised contract shipped in [0.0.10](../plans/0.0.10.md); until then the
published 0.0.9 gate ran broad Markdown lint and cited-path checks. Fresh framework documents exposed the conflict between preserving
upstream instructions and enforcing universal style. Parsing corrections
preceded the policy change so comments and code examples do not create false
link failures. Both checks share one reading of the parser's tokens. The
parser reads an explicit reference without a definition as plain text, so an
extension of the gate's own notes each closing bracket the parser turns down.
It is added to one parse at a time and changes none of the parser's shared
code. Packed delivery proves both genuine failures and
framework-document preservation. Section anchors, empty links, table-cell checks, duplicate
reference-label checks and MDX support are deferred; they need an explicit
rendering contract or evidence before becoming universal blockers.

**Decision 59: unused files without code.** Knip still reports unused files,
exports and types. Only an observed finding exit (1) may become a pass, and
only when its complete nonempty report consists entirely of verified unused
files containing whitespace and ordinary valid comments. The exception is
independent of path and framework: commented-out code has no syntactic tokens
and qualifies, but imports, declarations, exports, strings, hashbangs,
triple-slash directives, compiler pragmas, JSDoc declarations and incomplete
comments do not. Ordinary license and explanatory comments still qualify.

Eligible files are regular `.js`, `.jsx`, `.mjs`, `.cjs`, `.ts`, `.tsx`, `.mts`
or `.cts` files inside the project after resolving paths. Symlinks, unknown
extensions, unreadable files, invalid UTF-8 and files over the bounded read
limit retain their findings. A leading UTF-8 BOM is allowed. Every unused
export or type, malformed or unknown report, configuration error, fatal hint,
and runtime failure remains blocking. Exit 0 and runtime exits are unchanged.

A public capture reporter runs alongside Knip's native reporter without
replacing project preprocessors or mutating counters. Native findings and
hints remain visible; the gate explicitly states when it accepts only
comment-only file findings. This policy ends the earlier choice to treat an
untouched SvelteKit library placeholder as dead code that must be deleted.
Mapping it to an entry would also hide future unused exports. The exception
shipped in 0.0.10.

**Decision 15: the target matrix.** Each project declares its delivery paths,
each with an end-to-end check. The gate runs them all, won't accept the
unit-test command as a target check, and requires at least one target once
code exists. Unit tests passing doesn't show the delivered thing works: here,
only the test that installs the packed package from its tarball proves the
published package runs from `node_modules`. grand-union v2 is the first user;
temple-bar doesn't use it on itself. Not built yet, and not in a milestone
([#56](https://github.com/londontypescript/temple-bar/issues/56)).

**Decision 20: gate behaviour.** `--help` on any command shows help and runs
nothing, and a passing gate lists the checks that ran, so a pass shows what
it actually covered.

**AGENTS.md size (decision 36, recorded in
[ADR 0009](0009-readme-and-agents-md.md)).** The gate enforces it. A repo with
no AGENTS.md skips the check (reported as skipped) rather than failing: setup
writes one, and a docs-only or mid-setup repo must still be able to pass. The
core-setup check fails a missing AGENTS.md since decision 83
([ADR 0016](0016-agent-rules-and-the-merge-loop.md)); the size check still
skips it, rather than failing it a second time.

**Ruleset (decision 43, recorded in
[ADR 0004](0004-github-settings-temple-bar-applies.md)).** The gate reads the
default branch's active rules from GitHub and fails if a rule that setup
creates is missing, or looser (for example merge commits allowed again).
Extra rules a repo adds are fine. It supports public repos only: a private
repo is skipped with a stated reason. It reads GitHub with Node's `fetch`,
not `gh`. A `GH_TOKEN` or `GITHUB_TOKEN` is used when present. In GitHub
Actions one is required (`GH_TOKEN: ${{ github.token }}` on the gate step,
no extra secret): anonymous calls are limited to 60 an hour per IP, shared
runners often use that up, and a check that fails at random teaches people to
ignore it, so without a token it fails every time with that fix. Offline or unreachable GitHub is skipped on a laptop, with
the reason shown, but fails in GitHub Actions, where a silent pass would hide a
loosened ruleset.

**Which copy of the checks judges a pull request.** The earlier hardening
plan said `main`'s copy of the checks should judge every change, so a pull
request can't weaken the checks that judge it. Pull request CI runs the pull
request's own copy of the workflow, so that needed its own design: the judge,
in [ADR 0011](0011-which-checks-judge-a-pull-request.md), shipped in 0.0.7.

In a pnpm workspace the gate runs these four scripts in every package as
well as the root
([ADR 0015](0015-every-package-checked-and-guarded.md)).

**Decision 102: a lint script denies warnings.** A `lint` script that calls
ESLint, oxlint or Biome without that tool's deny-warnings flag
(`--max-warnings 0`, `--deny-warnings`, `--error-on-warnings`) fails the
gate, naming the package, the script, the tool and the flag to add
([#496](https://github.com/londontypescript/temple-bar/issues/496)): a
linter that finds only warnings exits 0, so they would pass. The script still
runs, and its outcome fails with exit 1. The gate reads the script by a
bounded grammar, never a shell parser: `pnpm run X`, `pnpm X` and
`npm run X` are followed one level down, and a tool any deeper is a finding;
a script that names one of the three tools must be plain commands joined by
`&&`, or it is refused as unreadable. Only the flag counts, never a config
file, so the rule is easy to check and to fix. Other tools and languages are
the project's own. It holds in every package the gate checks, under
[ADR 0015](0015-every-package-checked-and-guarded.md)'s decision 67.
2027-01-01: a `lint` script that hands off where the gate can't follow is
refused too, even when it names no linter
([#521](https://github.com/londontypescript/temple-bar/issues/521)): it passed
unchecked before. That means a pnpm workspace run under any of pnpm's names
for it (`-r`, `--recursive`, `--parallel`, `--filter`, `-F`, `--filter-prod`,
and the command `pnpm recursive`, `multi` or `m`), turbo and nx, also behind
leading assignments, `cross-env`, `npx` and `pnpm exec` or `dlx`, and however
many scripts away. pnpm's flags count only where pnpm reads them as its own,
before the script's name; one after it is passed on to the script. When the
package has its own script named `turbo` or `nx`, `pnpm turbo` runs that
script, so the gate reads the script instead. The gate follows no new forms:
the fix is to call the linter directly in each package, which the gate then
checks there. The message says such a script may let warnings pass, not that
it does. A wrapper such as `node scripts/lint.mjs` stays unread, and making it
fail on warnings is the project's own.

**Decision 103: two regex shapes stay out of test files.** In every project
temple-bar sets up, whatever its linter, the gate fails a test file holding
either of two shapes CodeQL flags only after a push
([#512](https://github.com/londontypescript/temple-bar/issues/512)): a
`replace` or `replaceAll` that deletes markup tags with a regular expression,
and a `RegExp` built from a value the check can't prove is fixed text, a regex
or text escaped with `RegExp.escape`. Its promise is narrow: these shapes
aren't in the tests. CodeQL on GitHub stays the wider check. Test files are a
fixed convention: `.test` and `.spec` files and anything under `__tests__/`,
`testing/` or `e2e/`, in every JS and TS extension; adding paths is
[#523](https://github.com/londontypescript/temple-bar/issues/523). The gate
reads code with `oxc-parser` and patterns with `@eslint-community/regexpp`,
both pinned exactly in the package (oxc-parser's pin moves with knip's, which
depends on it), never with a text search. A pattern is a tag pattern when a
`<` written in it can be followed by a letter, `/` or `!`, read
conservatively: lookarounds and backreferences never rule a tag out. A
replacement deletes when its known text keeps no markup and is empty or
whitespace. Local constants are followed by JavaScript's scope rules; imports,
`let`, object properties, unknown replacements, string patterns and indirect
calls are not, and pass. A `v`-mode set expression whose only member is `<`,
for example `[[<a]&&[<b]]`, passes too (2026-11-15): CodeQL is the backstop,
and it is revisited only if a real accidental case turns up
([#512](https://github.com/londontypescript/temple-bar/issues/512)). A file
the check can't read (a parse error, a pattern regexpp can't read, Vue,
Svelte, Astro or MDX in a test path, a link, a value past the check's work
budget) fails, never passes. There are no exemptions: a wrong refusal is fixed
in the check, through a reviewed change. The message names the package, file
and line, and points to role and name queries for accessible names, a parser
for document text, exact output for fixed markup, and `RegExp.escape` for
patterns.

## What would end it

This is wrong if a London TypeScript project can't express its checks as
these four scripts plus declared targets, for example a project whose real
delivery path can't be exercised end to end in CI. Then the gate would need a
way to accept another kind of check without letting a project skip one.
