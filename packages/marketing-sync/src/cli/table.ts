/**
 * The CLI's plain-text tables: a header line, then one line per row. Columns
 * are padded to their widest cell and separated by two spaces; a numeric
 * column is right-aligned. Trailing space is trimmed.
 *
 * Cells carry text a deployment sent, such as ad account and campaign names,
 * so every control character in a cell prints as U+FFFD.
 */
import { replaceControlCharacters } from "./terminal-text.js";

const COLUMN_GAP = "  ";

export const EMPTY_CELL = "-";

/** Orders text by code unit, the same on every machine and locale. */
export const compareText = (left: string, right: string): number => {
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
};

export interface TableColumn {
  readonly header: string;
  readonly align?: "left" | "right";
}

export function renderTable(
  columns: readonly TableColumn[],
  rows: readonly (readonly string[])[]
): string[] {
  const printable = rows.map((row) => row.map(replaceControlCharacters));
  const widths = columns.map(({ header }, index) =>
    Math.max(header.length, ...printable.map((row) => row[index]?.length ?? 0))
  );
  const line = (cells: readonly string[]) =>
    columns
      .map(({ align }, index) => {
        const cell = cells[index] ?? "";
        const width = widths[index] ?? 0;
        return align === "right" ? cell.padStart(width) : cell.padEnd(width);
      })
      .join(COLUMN_GAP)
      .trimEnd();
  return [line(columns.map(({ header }) => header)), ...printable.map(line)];
}
