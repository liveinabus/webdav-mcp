import assert from "node:assert/strict";
import { test } from "node:test";
import { TOOL_NAMES } from "../src/tool-names.ts";

test("initial tool contract contains exactly the approved operations", () => {
  assert.deepEqual(TOOL_NAMES, [
    "list_files", "read_file", "create_file", "update_file",
    "create_folder", "search_files", "get_file_metadata", "move_file",
  ]);
});

test("tool names are unique and do not expose deletion", () => {
  assert.equal(new Set(TOOL_NAMES).size, TOOL_NAMES.length);
  assert.ok(TOOL_NAMES.every((name) => !/delete|remove/i.test(name)));
});
