// Browser download helpers, free of any codec so that light panels (RACI) can use them.
export function fileName(name: string, extension: string) {
  return `${
    Array.from(name, (char) => (char.codePointAt(0)! < 32 ? "-" : char))
      .join("")
      .replace(/[\\/:*?"<>|]/g, "-")
      .slice(0, 100) || "schema"
  }.${extension}`;
}
export function downloadFile(value: string, mimeType: string, name: string) {
  downloadBlob(new Blob([value], { type: mimeType }), name);
}
export function downloadBlob(value: Blob, name: string) {
  const url = URL.createObjectURL(value);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Deliver the native capture unchanged, with the same blob download path as file codecs. */
export function capturedImage(value: string) {
  const comma = value.indexOf(",");
  const header = value.slice(0, comma);
  const mime = header.slice(5).split(";")[0] ?? "";
  if (
    comma < 0 ||
    !header.startsWith("data:") ||
    !["image/png", "image/svg+xml"].includes(mime)
  )
    throw new Error("Capture image invalide");
  const payload = value.slice(comma + 1);
  return header.endsWith(";base64")
    ? new Blob([Uint8Array.from(atob(payload), (char) => char.charCodeAt(0))], {
        type: mime,
      })
    : new Blob([decodeURIComponent(payload)], { type: mime });
}
