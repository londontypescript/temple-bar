// The line of output GitHub Actions turns into an annotation, shown on the
// run and the pull request.

/** One annotation, on a single line, with %, CR and LF escaped in the
 * message, so no text in it can end the line and start a command of its own.
 * `title` is fixed text with no comma or colon: either would end it early,
 * and nothing here escapes them. */
export function formatAnnotation(
  level: "error" | "warning",
  title: string,
  message: string,
): string {
  const escaped = message
    .replaceAll("%", "%25")
    .replaceAll("\r", "%0D")
    .replaceAll("\n", "%0A");
  return `::${level} title=${title}::${escaped}\n`;
}
