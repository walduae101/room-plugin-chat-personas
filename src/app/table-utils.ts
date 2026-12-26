function normalizeCellText(cell: Element): string {
  const raw = cell.textContent ?? "";
  return raw.replace(/\r?\n+/g, " ").replace(/\s+/g, " ").trim();
}

function escapeMarkdownCell(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("|", "\\|");
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

function extractTableMatrix(table: HTMLTableElement): {
  header: string[];
  rows: string[][];
} {
  const headerCells = Array.from(table.querySelectorAll("thead tr th, thead tr td"));
  const bodyRows = Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody tr"));

  let header: string[] = [];
  let dataRows: HTMLTableRowElement[] = bodyRows;

  if (headerCells.length > 0) {
    header = headerCells.map(normalizeCellText);
  } else {
    const allRows = Array.from(table.querySelectorAll<HTMLTableRowElement>("tr"));
    if (allRows.length > 0) {
      header = Array.from(allRows[0].querySelectorAll("th, td")).map(normalizeCellText);
      dataRows = allRows.slice(1);
    }
  }

  const rows = dataRows.map((row) =>
    Array.from(row.querySelectorAll("th, td")).map(normalizeCellText),
  );

  const colCount = Math.max(
    header.length,
    ...rows.map((r) => r.length),
    0,
  );

  const pad = (arr: string[]) => {
    const next = [...arr];
    while (next.length < colCount) next.push("");
    return next;
  };

  return {
    header: colCount > 0 ? pad(header) : [],
    rows: rows.map(pad),
  };
}

/**
 * Serialize an HTML table element into clean GitHub-flavored Markdown.
 */
export function tableToMarkdown(table: HTMLTableElement): string {
  const { header, rows } = extractTableMatrix(table);
  if (header.length === 0) return "";

  const headerLine = `| ${header.map(escapeMarkdownCell).join(" | ")} |`;
  const dividerLine = `| ${header.map(() => "---").join(" | ")} |`;
  const bodyLines = rows.map(
    (row) => `| ${row.map(escapeMarkdownCell).join(" | ")} |`,
  );

  return [headerLine, dividerLine, ...bodyLines].join("\n");
}

/**
 * Serialize an HTML table element into RFC 4180 CSV.
 */
export function tableToCsv(table: HTMLTableElement): string {
  const { header, rows } = extractTableMatrix(table);
  if (header.length === 0) return "";

  return [header, ...rows]
    .map((row) => row.map(escapeCsvCell).join(","))
    .join("\n");
}
