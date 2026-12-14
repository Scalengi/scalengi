/**
 * Over plain HTTP on another address than localhost (a trial on the local network),
 * browsers remove `crypto.randomUUID` and `navigator.clipboard`. The application and
 * the diagram editor create identifiers with the first, and the copy buttons use the
 * second: both get an equivalent here. Nothing changes over HTTPS or on localhost.
 */
export function uuidV4(
  random: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array,
): `${string}-${string}-${string}-${string}-${string}` {
  const bytes = random(new Uint8Array(16));
  const hex = Array.from(bytes, (byte, index) =>
    // Version 4 and the RFC 9562 variant.
    (index === 6
      ? (byte & 0x0f) | 0x40
      : index === 8
        ? (byte & 0x3f) | 0x80
        : byte
    )
      .toString(16)
      .padStart(2, "0"),
  ).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function copyWithSelection(text: string): Promise<void> {
  const previous = document.activeElement;
  const field = document.createElement("textarea");
  field.value = text;
  field.readOnly = true;
  field.style.position = "fixed";
  field.style.opacity = "0";
  // Outside an open modal dialog, the page cannot take the focus.
  (previous?.closest("dialog") ?? document.body).append(field);
  field.select();
  // Deprecated, and the only way to copy without a secure context.
  const copied = document.execCommand("copy");
  field.remove();
  if (previous instanceof HTMLElement) previous.focus();
  return copied
    ? Promise.resolve()
    : Promise.reject(new Error("The browser refused to copy"));
}

export function completeInsecureContext(scope: {
  crypto: Crypto;
  navigator: Navigator;
}) {
  const { crypto, navigator } = scope;
  if (!("randomUUID" in crypto))
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: () => uuidV4((bytes) => (crypto as Crypto).getRandomValues(bytes)),
    });
  if (!("clipboard" in navigator))
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: copyWithSelection },
    });
}
