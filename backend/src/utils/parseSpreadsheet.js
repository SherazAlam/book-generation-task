import XLSX from "xlsx";

function normalizeKey(k) {
  return String(k || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
}

function normalizeRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    out[normalizeKey(k)] = v === undefined || v === null ? "" : String(v);
  }
  return out;
}

/**
 * Parses first sheet of .xlsx or .csv buffer into normalized row objects.
 */
export function parseSpreadsheetBuffer(buffer, filename = "") {
  const isCsv = filename.toLowerCase().endsWith(".csv");
  const wb = XLSX.read(buffer, {
    type: "buffer",
    raw: false,
    ...(isCsv ? { FS: ",", RS: "\n" } : {}),
  });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) return [];
  const sheet = wb.Sheets[sheetName];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });
  return rows.map((r) => normalizeRow(r));
}
