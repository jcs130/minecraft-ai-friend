/** A partial coordinate is often still a valid but distant destination. Do
 * not offer a prefix of a coordinate, item count, ratio or action id to a
 * decision maker. Keep the original string unchanged for structured reads. */
export function evidenceExcerpt(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (!(limit > 0)) return '';
  return evidencePrefix(text, Math.floor(limit)-1)+'…';
}

export function evidencePrefix(text:string, cut:number):string {
  if (text.length <= cut) return text;
  if (!(cut>0)) return '';
  // Bounded scan around the cut. A Minecraft position has at most 3
  // components; include signs and a closing bracket in the atomic span.
  const from = Math.max(0,cut-192);
  const area = text.slice(from,cut+192);
  const atoms = /(?:[(\[（【][ \t]{0,6})?[+\-−]?\d{1,18}(?:\.\d{1,17})?(?:(?:[ \t]{0,5}[,，][ \t]{0,5}|[ \t]{1,4})[+\-−]?\d{1,18}(?:\.\d{1,17})?){1,2}(?:[ \t]{0,6}[)\]）】])?|(?:[a-zA-Z_][a-zA-Z0-9_.:-]{0,95}[0-9][a-zA-Z0-9_.:-]{0,95})|(?:[×#≥≤:=]|[<>]=?)?[+\-−]?\d+(?:[./:×]\d+){0,3}%?/gu;
  let end=cut;
  for (const match of area.matchAll(atoms)) {
    const start=from+match.index;
    if (start>=cut) break;
    if (start+match[0].length>cut) { end=start; break; }
  }
  return text.slice(0,end).replace(/[\uD800-\uDBFF]$/u,'').trimEnd();
}
