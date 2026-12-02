/**
 * Makes a phone photo small enough to send: scales it to at most `maxSide` pixels on the long side and saves it
 * as a JPEG, trying lower quality until it fits `maxBytes`. PDFs are passed through unchanged (size-checked).
 * Returns a data: URL.
 */
export async function fileToUploadable(file: File, { maxSide = 1800, maxBytes = 1_400_000 } = {}): Promise<{ dataUrl: string; name: string }> {
  const read = (f: Blob) => new Promise<string>((ok, fail) => {
    const r = new FileReader();
    r.onload = () => (typeof r.result === "string" ? ok(r.result) : fail(new Error("read")));
    r.onerror = () => fail(new Error("read"));
    r.readAsDataURL(f);
  });
  if (file.type === "application/pdf") {
    if (file.size > maxBytes) throw new Error("This PDF is larger than 1.4 MB. Please upload a photo of the prescription instead.");
    return { dataUrl: await read(file), name: file.name };
  }
  if (!file.type.startsWith("image/")) throw new Error("Choose a photo (JPG, PNG) or a PDF of the prescription.");
  const src = await read(file);
  const img = await new Promise<HTMLImageElement>((ok, fail) => {
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => fail(new Error("This photo format can't be opened here. Please take a screenshot of it or save it as JPG."));
    i.src = src;
  });
  const scale = Math.min(1, maxSide / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
  canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    if (file.size <= maxBytes && /image\/(jpeg|png)/.test(file.type)) return { dataUrl: src, name: file.name };
    throw new Error("This photo is too large. Please use a smaller one.");
  }
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  for (const q of [0.85, 0.75, 0.65, 0.5]) {
    const out = canvas.toDataURL("image/jpeg", q);
    if (out.length * 0.75 <= maxBytes) return { dataUrl: out, name: file.name.replace(/\.[^.]+$/, "") + ".jpg" };
  }
  throw new Error("This photo is too large even after shrinking. Please take a closer photo of just the prescription.");
}
