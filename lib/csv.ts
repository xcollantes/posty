/** CSV as in RFC 4180: quoted fields can hold commas, quotes ("") and line breaks. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  // Each match is one field and what ends it. The BOM is Excel's.
  const field = /(?:"([^"]*(?:""[^"]*)*)"|([^",\r\n]*))(,|\r\n|\n|\r|$)/y;
  const source = text.replace(/^\uFEFF/, "");
  while (field.lastIndex < source.length || row.length) {
    const start = field.lastIndex;
    const match = field.exec(source);
    if (!match) throw new Error(`Line ${source.slice(0, start).split(/\r\n|\n|\r/).length}: a quote is out of place`);
    row.push(match[1]?.replaceAll('""', '"') ?? match[2]);
    if (match[3] === ",") continue;
    rows.push(row);
    row = [];
    if (!match[3]) break;
  }
  return rows;
}

/** Text a spreadsheet would run as a formula gets a ' in front, which stops it. */
const cell = (value: string | number | null) => {
  if (typeof value !== "string") return value === null ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
};

export const toCsv = (rows: (string | number | null)[][]) => rows.map((r) => r.map(cell).join(",") + "\r\n").join("");
