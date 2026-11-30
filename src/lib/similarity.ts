/**
 * pg_trgm's similarity(), which the business registry used to flag near-
 * duplicate names. Same algorithm: lowercase, split into alphanumeric words,
 * pad each as "  word ", take the set of 3-character windows, and divide shared
 * trigrams by total distinct trigrams.
 *
 * Done in the app because the registry is a few dozen rows per season;
 * Atlas Search fuzzy matching would be the answer at thousands.
 */
function trigrams(s: string): Set<string> {
  const out = new Set<string>();
  for (const word of s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean)) {
    const padded = `  ${word} `;
    for (let i = 0; i + 3 <= padded.length; i++) out.add(padded.slice(i, i + 3));
  }
  return out;
}

export function similarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / (ta.size + tb.size - shared);
}
