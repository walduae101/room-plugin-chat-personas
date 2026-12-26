export type PatchLineKind = "header" | "hunk" | "added" | "removed" | "context";

const HEADER_PATTERN =
  /^(?:diff --|--- |\+\+\+ |Index: |index [0-9a-f]+\.\.[0-9a-f]+)/;

/**
 * Classify a single line from a unified diff or saved .patch/.diff file.
 */
export function classifyPatchLine(line: string): PatchLineKind {
  if (HEADER_PATTERN.test(line)) return "header";
  if (line.startsWith("@@")) return "hunk";
  if (line.startsWith("+")) return "added";
  if (line.startsWith("-")) return "removed";
  return "context";
}

/**
 * Count added lines, removed lines, and touched files in a unified diff string.
 */
export function countPatchChanges(text: string): {
  added: number;
  removed: number;
  files: number;
} {
  let added = 0;
  let removed = 0;
  let diffGitHeaders = 0;
  let plusHeaders = 0;

  const lines = text.replaceAll("\r\n", "\n").split("\n");
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      diffGitHeaders += 1;
    } else if (line.startsWith("+++ ")) {
      plusHeaders += 1;
    } else if (line.startsWith("--- ")) {
      // Skip file header line from removed count.
    } else if (line.startsWith("+")) {
      added += 1;
    } else if (line.startsWith("-")) {
      removed += 1;
    }
  }

  return {
    added,
    removed,
    files: diffGitHeaders > 0 ? diffGitHeaders : plusHeaders,
  };
}
