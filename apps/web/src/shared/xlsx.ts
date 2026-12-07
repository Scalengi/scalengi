// The first sheet of an Excel workbook (.xlsx) as rows of text, read in the
// browser without a third-party library. An .xlsx file is a ZIP archive of XML parts;
// only the parts that hold cell values are read (workbook, its relations, shared
// strings and the first worksheet). Formulas give their last computed value, as saved
// by the spreadsheet; styles, dates formats and other sheets are ignored.

/** Upper bounds that keep a hostile archive from exhausting the browser. */
const limits = {
  file: 10_000_000,
  part: 50_000_000,
  rows: 5000,
  columns: 50,
};

export class WorkbookError extends Error {}

type Entry = { method: number; offset: number; size: number; length: number };

function entries(bytes: Uint8Array): Map<string, Entry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: last 22 bytes plus an optional comment (≤ 65 535).
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--)
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  if (end < 0) throw new WorkbookError("not a zip archive");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const found = new Map<string, Entry>();
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50)
      throw new WorkbookError("broken central directory");
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const length = view.getUint32(at + 24, true);
    const nameLength = view.getUint16(at + 28, true);
    const extra = view.getUint16(at + 30, true);
    const comment = view.getUint16(at + 32, true);
    const offset = view.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    found.set(name, { method, offset, size, length });
    at += 46 + nameLength + extra + comment;
  }
  return found;
}

async function read(bytes: Uint8Array, entry: Entry): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(entry.offset, true) !== 0x04034b50)
    throw new WorkbookError("broken local header");
  const start =
    entry.offset +
    30 +
    view.getUint16(entry.offset + 26, true) +
    view.getUint16(entry.offset + 28, true);
  const data = bytes.subarray(start, start + entry.size);
  if (entry.length > limits.part) throw new WorkbookError("part too large");
  if (entry.method === 0) return new TextDecoder().decode(data);
  if (entry.method !== 8) throw new WorkbookError("unsupported compression");
  const stream = new Blob([data.slice()])
    .stream()
    .pipeThrough(new DecompressionStream("deflate-raw"));
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limits.part) {
      await reader.cancel();
      throw new WorkbookError("part too large");
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    out.set(chunk, position);
    position += chunk.length;
  }
  return new TextDecoder().decode(out);
}

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
function unescape(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const point =
        code[1] === "x" || code[1] === "X"
          ? parseInt(code.slice(2), 16)
          : parseInt(code.slice(1), 10);
      return Number.isFinite(point) && point <= 0x10ffff
        ? String.fromCodePoint(point)
        : "";
    }
    return entities[code] ?? whole;
  });
}
/** Text of every <t> run inside a fragment (rich text keeps its runs in order). */
function runs(fragment: string): string {
  let text = "";
  for (const match of fragment.matchAll(
    /<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?t>/g,
  ))
    text += unescape(match[1]!);
  return text;
}
function attribute(tag: string, name: string): string | undefined {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
}
/** "AB12" → column 27 (zero-based). */
function column(reference: string): number {
  let index = 0;
  for (const letter of reference.replace(/\d+$/, ""))
    index = index * 26 + (letter.charCodeAt(0) - 64);
  return index - 1;
}

/** Path of the first worksheet, following the workbook's own relations. */
function firstSheet(workbook: string, relations: string): string | null {
  const sheet = /<(?:\w+:)?sheet\s[^>]*>/.exec(workbook)?.[0];
  const id = sheet && attribute(sheet, "r:id");
  if (!id) return null;
  for (const match of relations.matchAll(/<Relationship\s[^>]*>/g)) {
    if (attribute(match[0], "Id") !== id) continue;
    const target = attribute(match[0], "Target");
    if (!target) return null;
    return target.startsWith("/")
      ? target.slice(1)
      : `xl/${target.replace(/^\.\//, "")}`;
  }
  return null;
}

/** First sheet of an .xlsx file, as rows of trimmed cell texts. */
export async function readWorkbook(file: Blob): Promise<string[][]> {
  if (file.size > limits.file) throw new WorkbookError("file too large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  const parts = entries(bytes);
  const part = async (name: string) => {
    const entry = parts.get(name);
    return entry ? read(bytes, entry) : null;
  };
  const workbook = await part("xl/workbook.xml");
  const relations = await part("xl/_rels/workbook.xml.rels");
  const path =
    (workbook && relations && firstSheet(workbook, relations)) ||
    "xl/worksheets/sheet1.xml";
  const sheet = await part(path);
  if (!sheet) throw new WorkbookError("no worksheet");
  const shared: string[] = [];
  const strings = await part("xl/sharedStrings.xml");
  if (strings)
    for (const match of strings.matchAll(
      /<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>/g,
    ))
      shared.push(runs(match[1]!));
  const rows: string[][] = [];
  for (const row of sheet.matchAll(
    /<(?:\w+:)?row(\s[^>]*)?>([\s\S]*?)<\/(?:\w+:)?row>/g,
  )) {
    if (rows.length >= limits.rows) break;
    const declared = Number(attribute(row[1] ?? "", "r"));
    // Rows may be skipped in the file when empty: keep their place.
    if (Number.isInteger(declared) && declared > rows.length + 1)
      while (rows.length < Math.min(declared - 1, limits.rows)) rows.push([]);
    const cells: string[] = [];
    let next = 0;
    for (const cell of row[2]!.matchAll(
      /<(?:\w+:)?c(\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g,
    )) {
      const tag = cell[1] ?? "";
      const reference = attribute(tag, "r");
      const index = reference ? column(reference) : next;
      next = index + 1;
      if (index < 0 || index >= limits.columns) continue;
      const body = cell[2] ?? "";
      const type = attribute(tag, "t");
      const value = /<(?:\w+:)?v>([^<]*)<\/(?:\w+:)?v>/.exec(body)?.[1];
      let text = "";
      if (type === "s") text = shared[Number(value)] ?? "";
      else if (type === "inlineStr") text = runs(body);
      else if (value !== undefined) text = unescape(value);
      while (cells.length < index) cells.push("");
      cells[index] = text.trim();
    }
    rows.push(cells);
  }
  while (rows.length && rows[rows.length - 1]!.every((c) => !c)) rows.pop();
  return rows;
}
