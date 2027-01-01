// What the gate says about a `lint` script that lets warnings pass, or that
// it can't follow: the manifest, the script, the tool and the flag to add, or
// what to call instead, so the fix is plain from the message alone (see
// lint-warnings.ts for how a script is read).

import {
  DENY_WARNINGS_FLAG,
  type LintFinding,
  type LintTool,
} from "./lint-warnings.ts";

function flagsOf(tools: readonly LintTool[]): string {
  return tools
    .map((tool) => `each ${tool} call with ${DENY_WARNINGS_FLAG[tool]}`)
    .join(", ");
}

function pathOf(chain: readonly string[]): string {
  return chain.map((script) => `"${script}"`).join(" > ");
}

function onlyHandOffs(findings: readonly LintFinding[]): boolean {
  return findings.every((finding) => finding.kind === "hand-off");
}

/** What `findings` say of the script. A hand-off may be fine: all the gate
 * knows is that it can't tell. */
export function lintVerdict(findings: readonly LintFinding[]): string {
  return onlyHandOffs(findings)
    ? "may let warnings pass"
    : "lets warnings pass";
}

/** The gate's message for `findings` in the manifest at `label`. */
export function formatLintFindings(
  label: string,
  findings: readonly LintFinding[],
  name = "lint",
): string {
  const unknown = onlyHandOffs(findings);
  const lines = [
    `gate: ${label} has a "${name}" script that ${lintVerdict(findings)}${unknown ? ": the gate can't follow it" : ""}`,
  ];
  for (const finding of findings) {
    switch (finding.kind) {
      case "no-flag": {
        const where = finding.from === name ? "" : ` (in "${finding.from}")`;
        const flag = DENY_WARNINGS_FLAG[finding.tool];
        lines.push(
          `  "${finding.command}"${where} runs ${finding.tool} without ${flag}: add ${flag} to it`,
        );
        break;
      }
      case "unreadable":
        lines.push(
          `  it calls ${finding.tools.join(", ")}, but the gate can't read it: ${finding.reason}`,
          `  write it as plain commands joined by "&&", ${flagsOf(finding.tools)}`,
        );
        break;
      case "too-deep":
        lines.push(
          `  it reaches ${finding.tool} too deep, through ${pathOf(finding.chain)}`,
          `  call ${finding.tool} from "${name}" or a script "${name}" runs directly, with ${DENY_WARNINGS_FLAG[finding.tool]}`,
        );
        break;
      case "hand-off": {
        const holder = finding.chain.at(-1) ?? name;
        const way =
          finding.chain.length > 2
            ? `, reached through ${pathOf(finding.chain)},`
            : "";
        lines.push(
          `  "${finding.command}" in "${holder}"${way} hands off to ${finding.to}, and the gate can't check what that runs`,
        );
        break;
      }
    }
  }
  if (unknown) {
    lines.push(
      `  call the linter directly in each package's own "${name}" script instead, for example "eslint . ${DENY_WARNINGS_FLAG.eslint}"`,
    );
  }
  return `${lines.join("\n")}\n`;
}
