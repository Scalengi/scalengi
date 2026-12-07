/**
 * Pseudo-language for recipes. Every catalog text is shown accented, about a
 * third longer and between ⟦ ⟧, so a recipe can spot a text that does not come from a
 * catalog (it stays plain) and a layout that breaks with longer languages.
 *
 * It is never offered to people: a recipe turns it on for one tab with
 * `sessionStorage["scalengi.pseudoLocale"] = "1"` before the app starts. Nothing is
 * sent to the server and the organization's languages are unchanged.
 */
const STORAGE_KEY = "scalengi.pseudoLocale";
const ACCENTS: Readonly<Record<string, string>> = {
  a: "á",
  c: "ç",
  e: "é",
  i: "í",
  n: "ñ",
  o: "ó",
  u: "ú",
  y: "ý",
  A: "Å",
  C: "Ç",
  E: "É",
  I: "Î",
  N: "Ñ",
  O: "Ö",
  U: "Ü",
  Y: "Ý",
};
const VOWELS = /[aeiouyAEIOUY]/;

function readEnabled(): boolean {
  try {
    return globalThis.sessionStorage?.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}
/** Read once: switching needs a reload, like any recipe setting. */
export const pseudoLocaleEnabled = readEnabled();

/** Accents and lengthens the text, keeping `{param}` placeholders intact. */
export function pseudoText(text: string): string {
  if (text === "") return text;
  const body = text
    .split(/(\{\w+\})/)
    .map((part) => {
      if (/^\{\w+\}$/.test(part)) return part;
      let out = "";
      let vowels = 0;
      for (const char of part) {
        out += ACCENTS[char] ?? char;
        if (VOWELS.test(char) && ++vowels % 3 === 0)
          out += ACCENTS[char] ?? char;
      }
      return out;
    })
    .join("");
  return `⟦${body}⟧`;
}

/** Same tree of messages, every text (and every plural form) in the pseudo-language. */
export function pseudoMessages<T>(messages: T): T {
  if (typeof messages === "string") return pseudoText(messages) as T;
  if (typeof messages !== "object" || messages === null) return messages;
  return Object.fromEntries(
    Object.entries(messages).map(([key, value]) => [
      key,
      pseudoMessages(value),
    ]),
  ) as T;
}
