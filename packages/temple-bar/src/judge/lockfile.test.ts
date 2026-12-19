// The lockfile check exists because `pnpm install --frozen-lockfile`
// installs whatever tarball the lockfile names for temple-bar, even when
// package.json pins another version (tried with pnpm 10.34.5: a 0.0.7 pin
// whose lockfile entry named 0.0.6's tarball installed 0.0.6). These tests
// hold the check to exactly temple-bar's entries, and to failing closed on
// YAML that could hide them.

import assert from "node:assert/strict";
import test from "node:test";

import { lockfileFindings } from "./lockfile.ts";

const NAME = "@londontypescript/temple-bar";
const INTEGRITY_7 =
  "sha512-jjP8Id+dsk7p8INzGne+3ElGWSEgR/1Q//HzY8a9nXekfbLzThH/cpTdbWCGlZSknpEXCpDjtOFlASx2wcheoQ==";
const INTEGRITY_6 =
  "sha512-y+ZO+p6xqul7jKudq1vZV1VRLV1mGULvs1UnULrMKSIDjcNt66ZboutF65egWBqRGZvCqfQH8YDq7UHvaNGibg==";

/** A lockfile as pnpm 10 writes it, trimmed to what the tests need. */
function lockfile({
  resolution = `{integrity: ${INTEGRITY_7}}`,
  knip = "6.39.0",
  extra = "",
} = {}): string {
  return `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    devDependencies:
      '@londontypescript/temple-bar':
        specifier: 0.0.7
        version: 0.0.7
      eslint:
        specifier: 10.0.0
        version: 10.0.0

packages:

  '@londontypescript/temple-bar@0.0.7':
    resolution: ${resolution}
    engines: {node: '>=24'}
    hasBin: true

  eslint@10.0.0:
    resolution: {integrity: sha512-abc==}

  knip@${knip}:
    resolution: {integrity: sha512-def==}
${extra}
snapshots:

  '@londontypescript/temple-bar@0.0.7':
    dependencies:
      knip: ${knip}

  eslint@10.0.0: {}
`;
}

void test("lockfile: a change elsewhere in the lockfile is not a change to temple-bar", () => {
  const before = lockfile();
  const after = before.replace("eslint@10.0.0", "eslint@10.1.0");
  assert.deepEqual(lockfileFindings(NAME, before, after), []);
});

void test("lockfile: an entry pointed at another tarball is refused, the way pnpm would install it", () => {
  const after = lockfile({
    resolution: `{integrity: ${INTEGRITY_6}, tarball: https://registry.npmjs.org/@londontypescript/temple-bar/-/temple-bar-0.0.6.tgz}`,
  });
  assert.deepEqual(lockfileFindings(NAME, lockfile(), after), [
    "pnpm-lock.yaml: temple-bar's entries: packages > @londontypescript/temple-bar@0.0.7 (changed)",
  ]);
});

void test("lockfile: the importer's version, and temple-bar's own dependencies, count too", () => {
  const before = lockfile();
  const importer = before.replace(
    "        version: 0.0.7\n      eslint",
    "        version: link:../elsewhere\n      eslint",
  );
  assert.deepEqual(lockfileFindings(NAME, before, importer), [
    "pnpm-lock.yaml: temple-bar's entries: importers > . > devDependencies > @londontypescript/temple-bar (changed)",
  ]);
  // A new knip version changes what temple-bar runs, and its snapshot says so.
  assert.deepEqual(
    lockfileFindings(NAME, before, lockfile({ knip: "6.40.0" })),
    [
      "pnpm-lock.yaml: temple-bar's entries: snapshots > @londontypescript/temple-bar@0.0.7 (changed)",
    ],
  );
});

void test("lockfile: an added entry, a second copy of one, or a removed lockfile are all changes", () => {
  const before = lockfile();
  const patched = lockfile({
    extra: `\npatchedDependencies:\n  '@londontypescript/temple-bar@0.0.7':\n    hash: abc\n    path: patches/x.patch\n`,
  });
  assert.deepEqual(lockfileFindings(NAME, before, patched), [
    "pnpm-lock.yaml: temple-bar's entries: patchedDependencies > @londontypescript/temple-bar@0.0.7 (added)",
  ]);
  const twice = lockfile({
    extra: `\n  '@londontypescript/temple-bar@0.0.7':\n    resolution: {integrity: ${INTEGRITY_6}}\n`,
  });
  assert.deepEqual(lockfileFindings(NAME, before, twice), [
    "pnpm-lock.yaml: temple-bar's entries: packages > @londontypescript/temple-bar@0.0.7 (again) (added)",
  ]);
  assert.match(
    lockfileFindings(NAME, before, undefined).join(""),
    /importers > \. > devDependencies > @londontypescript\/temple-bar \(removed\)/,
  );
  assert.deepEqual(lockfileFindings(NAME, undefined, undefined), []);
});

void test("lockfile: a key moved out of its mapping is a change, though its text is the same", () => {
  const entry = (integrityIndent: string): string => `packages:

  '@londontypescript/temple-bar@0.0.7':
    resolution:
      tarball: https://example.test/tb.tgz
${integrityIndent}integrity: ${INTEGRITY_7}
`;
  assert.deepEqual(lockfileFindings(NAME, entry("      "), entry("    ")), [
    "pnpm-lock.yaml: temple-bar's entries: packages > @londontypescript/temple-bar@0.0.7 (changed)",
  ]);
  // Indentation counts from the entry, so a deeper entry with the same shape is the same.
  const shifted = entry("      ").replaceAll(/^ +/gm, "$&  ");
  assert.deepEqual(lockfileFindings(NAME, entry("      "), shifted), []);
});

void test("lockfile: a blank line or comment inside an entry neither ends it nor hides what follows", () => {
  const before = lockfile();
  const changed = [
    "pnpm-lock.yaml: temple-bar's entries: snapshots > @londontypescript/temple-bar@0.0.7 (changed)",
  ];
  const last = "      knip: 6.39.0\n";
  for (const between of ["# note\n", "  # note\n", "      # note\n", "\n"]) {
    // The same on both sides, so only the line after it can be the change.
    const having = (version: string): string =>
      before.replace(last, `${last}${between}      other: ${version}\n`);
    assert.deepEqual(
      lockfileFindings(NAME, having("1.0.0"), having("2.0.0")),
      changed,
      JSON.stringify(between),
    );
  }
  // After the entry's last line, neither belongs to it.
  for (const trailing of ["\n", "# note\n", "  # note\n"]) {
    assert.deepEqual(
      lockfileFindings(NAME, before, before.replace(last, last + trailing)),
      [],
      JSON.stringify(trailing),
    );
  }
});

void test("lockfile: whitespace YAML reads as content, or pnpm never indents with, is not ignored", () => {
  const before = lockfile();
  // JavaScript's trim drops a non-breaking space; YAML makes it part of the key.
  assert.deepEqual(
    lockfileFindings(
      NAME,
      before,
      before.replace("    hasBin", "    \u00a0hasBin"),
    ),
    [
      "pnpm-lock.yaml: temple-bar's entries: packages > @londontypescript/temple-bar@0.0.7 (changed)",
    ],
  );
  assert.deepEqual(
    lockfileFindings(
      NAME,
      before,
      before.replace("    hasBin", "    \thasBin"),
    ),
    [
      "pnpm-lock.yaml: line 23 here uses YAML pnpm doesn't write, so the judge can't tell whether it changes temple-bar's entries",
    ],
  );
});

const unreadable = (line: number, side = "here"): string[] => [
  `pnpm-lock.yaml: line ${String(line)} ${side} uses YAML pnpm doesn't write, so the judge can't tell whether it changes temple-bar's entries`,
];

void test("lockfile: a byte order mark hides nothing on the first line", () => {
  const before = lockfile();
  const bom = "\uFEFF";
  assert.deepEqual(lockfileFindings(NAME, before, bom + before), []);
  for (const first of ["&anchor\n", "%YAML 1.2\n"]) {
    assert.deepEqual(
      lockfileFindings(NAME, before, bom + first + before),
      unreadable(1),
      first,
    );
  }
  // pnpm reads past a second mark as well.
  assert.deepEqual(
    lockfileFindings(NAME, before, `${bom}${bom}&anchor\n${before}`),
    unreadable(1),
  );
});

void test("lockfile: a carriage return on its own, which ends a line in YAML, is refused wherever it is", () => {
  const before = lockfile();
  // One comment to a reader that splits on newlines, a section to pnpm.
  const hidden = `${before}# note\r\rpatchedDependencies:\r  '${NAME}@0.0.7':\r    path: x.patch\r`;
  const hiddenLine = before.split("\n").length;
  assert.deepEqual(
    lockfileFindings(NAME, before, hidden),
    unreadable(hiddenLine),
  );
  assert.deepEqual(
    lockfileFindings(NAME, hidden, before),
    unreadable(hiddenLine, "on the base branch"),
  );
  // Inside temple-bar's own entry, even the same on both sides.
  const inside = before.replace(
    "    hasBin: true",
    "    # note\r    hasBin: true",
  );
  assert.deepEqual(
    lockfileFindings(NAME, inside, inside),
    unreadable(23, "on the base branch"),
  );
  // Before a newline it is part of an ordinary Windows line ending.
  const windows = before.replaceAll("\n", "\r\n");
  assert.deepEqual(lockfileFindings(NAME, before, windows), []);
  assert.deepEqual(lockfileFindings(NAME, windows, windows), []);
});

void test("lockfile: YAML that could hide temple-bar's name fails closed, naming the line", () => {
  const before = lockfile();
  for (const [hiding, line] of [
    // An escape spells the name without writing it.
    [
      `  "\\x40londontypescript/temple-bar@0.0.7":\n    resolution: {integrity: x}\n`,
      31,
    ],
    // An alias repeats an entry from elsewhere.
    [`  other: *entry\n`, 31],
    // A tag, an explicit key and a flow mapping across lines.
    [`  other: !!binary abc\n`, 31],
    [`  ? other\n  : value\n`, 31],
    [`  other: {a: 1,\n    b: 2}\n`, 31],
  ] as const) {
    assert.deepEqual(
      lockfileFindings(NAME, before, lockfile({ extra: `\n${hiding}` })),
      [
        `pnpm-lock.yaml: line ${String(line)} here uses YAML pnpm doesn't write, so the judge can't tell whether it changes temple-bar's entries`,
      ],
      hiding,
    );
  }
});

void test("lockfile: a lockfile written by pnpm reads cleanly", () => {
  assert.deepEqual(lockfileFindings(NAME, lockfile(), lockfile()), []);
});
