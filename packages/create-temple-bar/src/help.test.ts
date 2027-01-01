import assert from "node:assert/strict";
import test from "node:test";

import { HELP_TEXT } from "./help.ts";

void test("the help for --create-ruleset names everything the yes covers", () => {
  assert.match(
    HELP_TEXT,
    /--create-ruleset {8}The user already said yes to the rulesets, CodeQL\n {26}and Dependabot alerts\.\n/,
  );
});
