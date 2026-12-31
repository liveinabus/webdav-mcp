/** Planned initial tool contract. No tools are implemented yet. */
export const TOOL_NAMES = [
  "list_files",
  "read_file",
  "create_file",
  "update_file",
  "create_folder",
  "search_files",
  "get_file_metadata",
  "move_file",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];
