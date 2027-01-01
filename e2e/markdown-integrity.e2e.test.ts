// Mandatory Markdown integrity through a freshly packed artifact installed
// normally in a documentation project. Framework instructions remain intact.
import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { next } from "../packages/temple-bar/src/init/testing/scaffolds/next.ts";
import { createFakeGh } from "./support/fake-gh.ts";
import { packBoth } from "./support/pack.ts";
import { initRepo } from "./support/repo.ts";
import { describe, run } from "./support/run.ts";

const README = [
  "## Documentation!",
  "",
  "#### Framework styles are project-owned",
  "",
  "<!-- markdownlint-disable -->",
  "Optional generated paths: `src/lib/index.js`, `docs/optional.md`.",
  "[guide][guide] ![image][] [shortcut] [unicode][SS]",
  "",
  "[guide]: docs/a(b).md",
  "[GUIDE]: docs/unused-duplicate.md",
  "[image]: images/a.png",
  "[shortcut]: docs/shortcut.md",
  "[unused]: docs/unused.md",
  "[ß]: docs/shortcut.md",
  "",
  "> [multiline][multi",
  "> label]",
  ">",
  "> [multi",
  "> label]: docs/shortcut.md",
  "",
  '<a href="docs/a(b).md">HTML guide</a> <img src="images/a.png">',
  "",
  "<div>",
  "[literal][missing]",
  "</div>",
  "",
  "Text <script>[literal][missing]</script>",
  "",
  "```md",
  "[literal][missing] ![literal](missing.png)",
  "```",
  "",
].join("\n");

void test(
  "packed Markdown integrity preserves framework docs and catches actual targets and explicit labels",
  { timeout: 300_000 },
  async () => {
    const workDir = mkdtempSync(
      path.join(tmpdir(), "temple-bar-markdown-delivery-"),
    );
    const dir = path.join(workDir, "project");
    const env = createFakeGh(
      workDir,
      Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !/^(npm|pnpm)_/i.test(key),
        ),
      ),
    );
    const options = { cwd: dir, env };
    const write = (name: string, content: string) => {
      const file = path.join(dir, name);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, content);
    };
    const gate = () => run("pnpm", ["run", "gate"], options);
    try {
      const { templeBar } = await packBoth(path.join(workDir, "pack"));
      mkdirSync(dir);
      await initRepo(dir);
      write(".gitignore", "node_modules/\n");
      write(
        "package.json",
        JSON.stringify({
          name: "markdown-delivery",
          private: true,
        }),
      );
      write("README.md", README);
      write("AGENTS.md", next.files["AGENTS.md"]);
      write("CLAUDE.md", "@AGENTS.md\n");
      write(".markdownlint.json", '{"default":false}');
      write(
        ".markdownlint.jsonc",
        "malformed configuration belongs to project scripts",
      );
      write(".markdownlint.yaml", "MD052: false\nMD041: true\n");
      write("docs/a(b).md", "guide\n");
      write("docs/shortcut.md", "shortcut\n");
      write("images/a.png", "fixture\n");
      for (const args of [
        ["add", "-A"],
        ["commit", "-q", "-m", "Initial commit"],
        ["remote", "add", "origin", "git@github.com:acme/widgets.git"],
      ]) {
        const result = await run("git", args, options);
        assert.equal(result.code, 0, describe(result));
      }
      const install = await run(
        "pnpm",
        ["add", "-D", "--save-exact", templeBar],
        options,
      );
      assert.equal(install.code, 0, describe(install));
      const installed = readdirSync(path.join(dir, "node_modules", ".pnpm"));
      // Proves the folder lists what was installed, so the next check means
      // something.
      assert.ok(
        installed.some((name) => name.startsWith("micromark@")),
        installed.join("\n"),
      );
      // None is needed to read links, and KaTeX has had security advisories.
      assert.deepEqual(
        installed.filter((name) =>
          /^(?:markdownlint|micromark-extension-(?:math|directive)|katex)@/.test(
            name,
          ),
        ),
        [],
      );
      const setup = await run("pnpm", ["exec", "temple-bar", "init"], options);
      assert.equal(setup.code, 0, describe(setup));
      assert.ok(
        readFileSync(path.join(dir, "AGENTS.md"), "utf8").startsWith(
          next.files["AGENTS.md"],
        ),
      );
      const remote = await run(
        "git",
        [
          "remote",
          "set-url",
          "origin",
          "https://git.example.invalid/acme/widgets.git",
        ],
        options,
      );
      assert.equal(remote.code, 0, describe(remote));
      // Next can regenerate the one-line import after setup adds a heading.
      write("CLAUDE.md", "@AGENTS.md\n");
      const positive = await gate();
      assert.equal(positive.code, 2, describe(positive));
      assert.match(
        positive.stderr,
        /missing script\(s\): typecheck, lint, format:check, test/,
      );
      assert.deepEqual(
        [
          ...positive.stderr.matchAll(
            /^ {2}missing\s+(\S+) \(not in package.json\)$/gm,
          ),
        ].map((match) => match[1]),
        ["typecheck", "lint", "format:check", "test"],
      );
      assert.doesNotMatch(positive.stderr, /^ {2}failed /m);
      assert.match(positive.stderr, /passed +core setup/);
      assert.match(positive.stderr, /passed +markdown lint/);
      assert.match(positive.stderr, /passed +local links/);

      // Each example goes after one blank line, below the whole README.
      const exampleLine = README.split("\n").length + 1;
      for (const [example, column, label] of [
        ["[full][missing]", 1, "missing"],
        ["![collapsed][]", 1, "collapsed"],
        ["[x][x]", 1, "x"],
        ["Text [full][missing]", 6, "missing"],
      ] as const) {
        write("README.md", `${README}\n${example}\n`);
        const result = await gate();
        assert.equal(result.code, 2, describe(result));
        const place = `README.md:${String(exampleLine)}:${String(column)}`;
        assert.ok(
          result.stderr
            .split("\n")
            .some(
              (line) =>
                line.startsWith(`${place} temple-bar-reference-labels `) &&
                line.includes(
                  `Missing link or image reference definition: "${label}"`,
                ),
            ),
          describe(result),
        );
        assert.match(result.stderr, /failed +markdown lint/);
        assert.match(result.stderr, /passed +local links/);
      }
      // A link through a definition is reported at the definition.
      for (const [example, below] of [
        ["[inline](docs/gone.md)", 0],
        ["![image](docs/gone.md)", 0],
        ['<a href="docs/gone.md">HTML link</a>', 0],
        ['<img src="docs/gone.md">', 0],
        ["[reference][gone]\n\n[gone]: docs/gone.md", 2],
        ["[outer ![nested][image]][gone]\n\n[gone]: docs/gone.md", 2],
      ] as const) {
        write("README.md", `${README}\n${example}\n`);
        const result = await gate();
        assert.equal(result.code, 2, describe(result));
        const finding = `  README.md:${String(exampleLine + below)}: link docs/gone.md`;
        assert.ok(
          result.stderr.split("\n").includes(finding),
          describe(result),
        );
        assert.match(result.stderr, /failed +local links/);
        assert.match(result.stderr, /passed +markdown lint/);
      }
      write("README.md", README);
      const restored = await gate();
      assert.equal(restored.code, 2, describe(restored));
      assert.match(restored.stderr, /passed +markdown lint/);
      assert.match(restored.stderr, /passed +local links/);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
    }
  },
);
