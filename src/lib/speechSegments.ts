/** Sentence-level controls for speech; preserve punctuation and paragraph pauses. */
export function speechSegments(text: string, limit = 700): string[] {
  if (!Number.isInteger(limit) || limit < 1) throw new RangeError("Invalid segment limit");
  const paragraphs = text.split(/\n+/);
  const output: string[] = [];
  for (const paragraph of paragraphs) {
    const clean = paragraph.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const sentences = clean.match(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)|[.!?…]+/g) ?? [clean];
    for (const sentence of sentences) {
      let rest = sentence.trim();
      while (rest.length > limit) {
        const space = rest.lastIndexOf(" ", limit);
        const cut = space > 0 ? space : limit;
        output.push(rest.slice(0, cut));
        rest = rest.slice(cut).trim();
      }
      if (rest) output.push(rest);
    }
  }
  return output;
}

export function clampPosition(value: number, count: number): number {
  if (!Number.isFinite(value) || count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.trunc(value)));
}
