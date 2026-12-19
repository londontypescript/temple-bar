// temple-bar's own entries in pnpm-lock.yaml. `pnpm install
// --frozen-lockfile` checks that the lockfile matches package.json's
// version ranges, but trusts the lockfile for where each package comes
// from: a lockfile whose temple-bar entry names another tarball and its
// integrity installs that tarball while package.json, and pnpm's own output,
// still show the pinned version. So a pull request could swap the checks
// that judge it through the lockfile alone. Guarding the whole lockfile
// would send every dependency update to the maintainer, so only the parts
// that name temple-bar are compared.
//
// This reads the lockfile as text, never runs anything from it, and needs
// no YAML library. It understands the YAML pnpm writes: block mappings, one
// key per line, quoted or plain keys, and flow mappings that open and close
// on one line. The YAML it looks for that could hide temple-bar's name from
// a text search (escapes, anchors and aliases, tags, explicit keys, flow
// mappings across lines, carriage returns that end a line on their own) is
// something pnpm never writes, so finding any is treated as a change the
// judge can't read, and the judge fails closed. It isn't a YAML parser: a
// value on a parent's own line, or a `---` between documents, isn't compared.

export const LOCKFILE = "pnpm-lock.yaml";

/** Each part of the lockfile that names temple-bar, by where it sits
 * (its keys from the top, joined with " > "), holding its own text and
 * everything nested under it. */
type Entries = Map<string, string>;

type Read =
  | { readonly ok: true; readonly entries: Entries }
  | { readonly ok: false; readonly line: number };

/** How many spaces the line starts with. Only spaces: YAML reads any other
 * character there, such as a non-breaking space, as content, while
 * JavaScript's own trim would drop it. */
const indentOf = (line: string): number => line.search(/[^ ]|$/);

const isBlank = (content: string): boolean => /^[ \t]*$/.test(content);

const isComment = (content: string): boolean => content.startsWith("#");

/** The line's key, unquoted, or the whole line when it isn't `key: ...`. */
function keyOf(content: string): string {
  const quote = content[0];
  if (quote === "'" || quote === '"') {
    const end = content.indexOf(quote, 1);
    return end > 0 ? content.slice(1, end).replaceAll("''", "'") : content;
  }
  const colon = content.search(/:(\s|$)/);
  return colon > 0 ? content.slice(0, colon) : content;
}

/** Whether `{`/`[` and `}`/`]` balance on the line, outside quotes. */
function flowBalanced(content: string): boolean {
  let depth = 0;
  let quote: string | undefined;
  for (const char of content) {
    if (quote !== undefined) {
      quote = char === quote ? undefined : quote;
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (char === "{" || char === "[") {
      depth++;
    } else if (char === "}" || char === "]") {
      depth--;
    }
  }
  return depth === 0;
}

/** YAML that pnpm never writes and that could hide a package's name. */
function unexpected(content: string): boolean {
  return (
    content.startsWith("\t") ||
    /^(\?|&|\*|!|<<|%)/.test(content) ||
    /:\s+[&*!]/.test(content) ||
    /"[^"]*\\/.test(content) ||
    !flowBalanced(content)
  );
}

/** The last line of the entry that starts at `start`: every deeper line
 * belongs to it. Blank lines and comments never end it, however little they
 * are indented, since YAML carries on with the same mapping after them. The
 * ones after its last line aren't part of it. */
function lastLineOf(
  lines: readonly string[],
  start: number,
): { readonly last: number } | { readonly unreadable: number } {
  const indent = indentOf(lines[start] ?? "");
  let last = start;
  for (let at = start + 1; at < lines.length; at++) {
    const line = lines[at] ?? "";
    const content = line.slice(indentOf(line));
    if (isBlank(content)) {
      continue;
    }
    if (indentOf(line) <= indent) {
      if (isComment(content)) {
        continue;
      }
      break;
    }
    if (unexpected(content)) {
      return { unreadable: at };
    }
    last = at;
  }
  return { last };
}

/** The text's first line that can't be split into lines the way YAML does,
 * counted from 1 as Git counts lines, or undefined when there is none. YAML
 * also ends a line at a carriage return on its own, so what looks like one
 * comment here could hold a whole section. */
function unsplittableLine(text: string): number | undefined {
  const at = text.search(/\r(?!\n)/);
  return at < 0 ? undefined : text.slice(0, at).split("\n").length;
}

function readEntries(source: string, name: string): Read {
  // One byte order mark at the start isn't content. pnpm drops a second one
  // too, but never writes one, so that is refused rather than read past.
  const text = source.replace(/^\uFEFF/, "");
  const unsplittable = text.startsWith("\uFEFF") ? 1 : unsplittableLine(text);
  if (unsplittable !== undefined) {
    return { ok: false, line: unsplittable };
  }
  const lines = text.split(/\r?\n/);
  const entries: Entries = new Map();
  const parents: { indent: number; key: string }[] = [];
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index] ?? "";
    const indent = indentOf(line);
    const content = line.slice(indent);
    if (isBlank(content) || isComment(content) || content === "---") {
      continue;
    }
    if (unexpected(content)) {
      return { ok: false, line: index + 1 };
    }
    while ((parents.at(-1)?.indent ?? -1) >= indent) {
      parents.pop();
    }
    const key = keyOf(content);
    if (!content.includes(name)) {
      parents.push({ indent, key });
      continue;
    }
    const end = lastLineOf(lines, index);
    if ("unreadable" in end) {
      return { ok: false, line: end.unreadable + 1 };
    }
    // Indentation is structure in YAML, so each line keeps its own, counted
    // from the entry's: a key moved out of its mapping is a change.
    const block = lines
      .slice(index, end.last + 1)
      .map((part) => part.slice(Math.min(indentOf(part), indent)));
    index = end.last;
    let where = [...parents.map((parent) => parent.key), key].join(" > ");
    // YAML that names a key twice is unusual enough to be seen: the second
    // copy is kept as an entry of its own.
    while (entries.has(where)) {
      where += " (again)";
    }
    entries.set(where, block.join("\n"));
  }
  return { ok: true, entries };
}

function unreadable(line: number, side: string): string {
  return `${LOCKFILE}: line ${String(line)} ${side} uses YAML pnpm doesn't write, so the judge can't tell whether it changes temple-bar's entries`;
}

/**
 * What a change to pnpm-lock.yaml does to the entries naming the package
 * `name` (temple-bar): one line, or none when they are the same on both
 * sides. Undefined text means there is no lockfile on that side.
 */
export function lockfileFindings(
  name: string,
  before: string | undefined,
  after: string | undefined,
): string[] {
  const was = readEntries(before ?? "", name);
  const now = readEntries(after ?? "", name);
  // Unreadable means unknown, and the judge fails closed on the unknown.
  if (!was.ok) {
    return [unreadable(was.line, "on the base branch")];
  }
  if (!now.ok) {
    return [unreadable(now.line, "here")];
  }
  const changed: string[] = [];
  for (const where of new Set([...was.entries.keys(), ...now.entries.keys()])) {
    const before = was.entries.get(where);
    const after = now.entries.get(where);
    if (before !== after) {
      const how =
        before === undefined
          ? "added"
          : after === undefined
            ? "removed"
            : "changed";
      changed.push(`${where} (${how})`);
    }
  }
  return changed.length === 0
    ? []
    : [`${LOCKFILE}: temple-bar's entries: ${changed.join("; ")}`];
}
