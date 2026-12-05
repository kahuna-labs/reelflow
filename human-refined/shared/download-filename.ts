export function sanitizeDownloadFilename(value: string, fallback = "download"): string {
  const cleaned = value.normalize("NFC")
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, "_")
    .trim()
    .replace(/[. ]+$/g, "");
  const safeName = cleaned === "" || /^\.+$/.test(cleaned) ? fallback : cleaned;
  const extensionMatch = /\.[^.]{1,20}$/.exec(safeName);
  const extension = extensionMatch?.[0] ?? "";
  const stem = (extension === "" ? safeName : safeName.slice(0, -extension.length)).replace(/[. ]+$/g, "") || fallback;
  const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem);
  const characters = Array.from(reserved ? `_${stem}` : stem);
  const encoder = new TextEncoder();
  while (encoder.encode(characters.join("") + extension).length > 240) {
    characters.pop();
  }
  return (characters.join("").replace(/[. ]+$/g, "") || fallback) + extension;
}

export function productionDownloadFilename(value: string): string {
  const filename = sanitizeDownloadFilename(value, "video");
  const stem = filename.replace(/\.mp4$/i, "");
  return sanitizeDownloadFilename(`${stem || "video"}.mp4`, "video.mp4");
}
