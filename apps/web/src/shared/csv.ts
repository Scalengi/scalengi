/** CSV for opening in a spreadsheet, not a lossless interchange format. */
export function spreadsheetCell(value: string | number | boolean): string {
  if (typeof value !== "string") return String(value);
  // Quoting alone does not stop a spreadsheet from evaluating untrusted formulas.
  // Keep a text marker inside the quoted cell, including for leading controls and
  // full-width formula starters. Native numeric values retain their numeric type.
  const text = /^[\s]*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(value)
    ? `'${value}`
    : value;
  return `"${text.replaceAll('"', '""')}"`;
}
