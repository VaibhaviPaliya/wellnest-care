/**
 * Links and files that come from stored data (bookings, listings, profiles) are checked before they become an
 * href or src, so a crafted value like "javascript:…" can never run in someone else's browser.
 */

/** An https (or http) web link, or undefined. */
export function safeWebUrl(url: unknown): string | undefined {
  if (typeof url !== "string") return undefined;
  try { const u = new URL(url); return u.protocol === "https:" || u.protocol === "http:" ? u.href : undefined; } catch { return undefined; }
}

/** An uploaded image or PDF kept as a data URL (prescriptions, records, photos), or undefined. */
export function safeFileUrl(url: unknown, allowPdf = true): string | undefined {
  if (typeof url !== "string") return undefined;
  const re = allowPdf ? /^data:(image\/(png|jpeg|webp)|application\/pdf);base64,[A-Za-z0-9+/=]+$/ : /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
  return re.test(url) ? url : undefined;
}
