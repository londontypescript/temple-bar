# ADR 0009: The README, AGENTS.md and who writes them

Date: 2026-10-01, updated 2026-12-31. Status: accepted (decisions 1, 12, 19,
36 and 56).

## Context

Two files are read first by everyone who meets temple-bar: the README, by
people deciding whether to use it, and AGENTS.md, by every agent in every
session. These decisions set what each says, how large AGENTS.md may grow,
and who writes the README.

## Decision

**Decision 1: what the README says.** The README opens with the London
TypeScript header band, then one plain paragraph whose first sentence is the
one-line description, the same sentence as the GitHub About text and the npm
descriptions; the rest of the paragraph says why it exists. The quote "A
rule that exists only as prose is a rule that will eventually be violated."
follows it and closes the intro; there is no pre-release note. After the
contents comes the "Why" section: the deterministic workflow around a
non-deterministic agent, the blocked / detected / prompted / prose-only
labels for how strongly each rule is held, and the incident loop as it runs
today, saying that capture is prompted, not enforced. Then come the
requirements, getting started and the steps for agents, and after them London
TypeScript and the story of the name. The decision first had the README open with the slogan "Prose != Enforcement";
the slogan was dropped on 2026-10-01, when the README was restructured at the
maintainer's direction to put a plain intro first. On 2026-10-05 the intro
became one bold line, the same sentence as the npm and GitHub descriptions,
followed by the quote. On 2026-11-18
([#528](https://github.com/londontypescript/temple-bar/issues/528)) the README
took the header band and one-paragraph opening of London TypeScript's other
repositories, the description became that paragraph's first sentence with
the quote after it, the pre-release note was dropped, the "Why" section
moved ahead of the requirements, the incident loop lost its "in progress"
note, and the full list of what setup does moved to
[docs/what-setup-does.md](../what-setup-does.md). On 2026-12-31
([#585](https://github.com/londontypescript/temple-bar/issues/585)) one row of
badges was allowed between the band and the opening paragraph, holding nothing
but badges, one to a line in the source. The paragraph is still the first
text, and its first sentence is still compared word for word with every copy.

**Decision 12: the TypeScript trademark.** temple-bar's README and packages
carry no trademark disclaimer, because the name temple-bar doesn't use the
mark. Microsoft's guidelines, read on 2026-09-28, discourage marks in
community names, while TypeScript's branding page only restricts product use;
this was judged low risk. How "TypeScript" is written, and whether the
TypeScript logo is used, are the organisation's guidance, not temple-bar's.

Until 2026-10-24 the decision also said temple-bar never uses the logo and
always writes "TypeScript" with a capital S, and AGENTS.md carried that line.
It moved to the organisation
([#356](https://github.com/londontypescript/temple-bar/issues/356)): it is
branding, which applies to everything London TypeScript publishes; it was
never needed, since no file, commit or pull request here has spelled the name
with a lower-case s or carried the logo; and every agent reads all of
AGENTS.md in every session. The gate check proposed for it
([#232](https://github.com/londontypescript/temple-bar/issues/232)) closed
with it. The decision's other half, a disclaimer on the org profile, became
organisation work on 2026-09-30.

**Decision 19: the maintainer owns the README's shape; agents keep it
accurate.** Agents update the README themselves when a change is minor:
keeping it in step with what the code does, such as a new setup step or a
renamed command. A rewrite, a new structure or a change to what the intro
says temple-bar is stays the maintainer's to lead, shown as a draft first.
The decision began as "the maintainer writes the README" after an incident:
an agent folded "rewrite the README" into its own plan, because the decision
said when but not who. On 2026-10-01 it was relaxed for minor changes, once
the README had its plain structure and drafts for small edits had become
pure overhead.

**Decision 36: AGENTS.md stays within 200 lines and 32 KiB.** Every agent
loads the whole file in every session. Anthropic's guidance is under 200
lines (Claude Code warns above it), and Codex stops reading past 32 KiB by
default. Research in 2026 found instruction files raise cost without raising
success, and that repository overviews don't help, so the file holds only
rules an agent must follow in every session. Reference material and reasons
move to docs ([docs/agents-rationale.md](../agents-rationale.md)), and the
enforcement table lives in [docs/enforcement.md](../enforcement.md). When a
mechanism ships, its rule shrinks to one line. The gate checks both
limits, on this repo and on every London TypeScript repo's AGENTS.md, from
0.0.5 ([ADR 0007](0007-what-the-gate-checks.md)).

**Decision 56: temple-bar's block in AGENTS.md is never trimmed to make
room for a project's own text** (decided 2026-10-05). Setup writes temple-bar's
rules as a marked block of about 150 lines, leaving roughly 50 of the 200 for
the project, and a framework's scaffolder may already have written more than
that. Shortening the block would mean moving its rules into linked docs, but
agents only reliably follow what is in AGENTS.md itself: a link is read when
the agent judges it worth reading, so a rule behind one can be missed at the
moment it matters. The block's rules are the foundation every repo shares, so
they stay whole. When the file is over its limits, the project's own text
outside the block moves to a doc, linked with when to read it ("Before
changing the UI, read docs/conventions.md."), a pointer agents follow far
more reliably than "see X". The gate's size failure and setup both say this,
and the gate fails on an edited block, so an agent can't fix the size by
cutting temple-bar's rules.

## What would end it

The AGENTS.md limits are wrong if the agents in use stop loading the whole
file every session, or raise the size they read. The README order is wrong
if newcomers can no longer tell from the intro alone what temple-bar does.
