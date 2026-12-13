import * as XLSX from "xlsx";

type SheetRows = (string | number | null | undefined)[][];

function buildWorksheet(rows: SheetRows) {
  const ws = XLSX.utils.aoa_to_sheet(rows);

  // Auto column widths based on longest value per column
  if (rows.length > 0) {
    const colCount = rows[0].length;
    ws["!cols"] = Array.from({ length: colCount }, (_, c) => {
      const max = rows.reduce((w, row) => {
        const val = row[c] == null ? "" : String(row[c]);
        return Math.max(w, val.length);
      }, 10);
      return { wch: Math.min(max + 2, 50) };
    });
    // Freeze the header row
    ws["!freeze"] = { xSplit: 0, ySplit: 1, topLeftCell: "A2", activePane: "bottomLeft", state: "frozen" } as any;
  }

  return ws;
}

/**
 * Download a 2-D array as a formatted .xlsx file.
 * First row is treated as the header and gets auto-sized columns.
 */
export function downloadXLSX(rows: SheetRows, filename: string) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, buildWorksheet(rows), "Data");
  XLSX.writeFile(wb, filename.endsWith(".xlsx") ? filename : filename + ".xlsx");
}

export interface ExportSheet {
  name: string;
  rows: SheetRows;
}

/**
 * Download several 2-D arrays as one .xlsx workbook, one sheet per entry.
 * Sheet names are truncated/sanitized to Excel's 31-char, no-special-char limit.
 */
export function downloadMultiSheetXLSX(sheets: ExportSheet[], filename: string) {
  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();

  for (const sheet of sheets) {
    const base = sheet.name.replace(/[\\/?*[\]:]/g, "").slice(0, 31) || "Sheet";
    let name = base;
    let suffix = 2;
    while (usedNames.has(name)) {
      name = `${base.slice(0, 28)}~${suffix++}`;
    }
    usedNames.add(name);
    XLSX.utils.book_append_sheet(wb, buildWorksheet(sheet.rows), name);
  }

  XLSX.writeFile(wb, filename.endsWith(".xlsx") ? filename : filename + ".xlsx");
}
