const numbers = new Intl.NumberFormat();

export const formatCount = (n: number): string => numbers.format(n);

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${formatCount(n)} ${n === 1 ? one : many}`;

type Segmenter = new () => { segment(s: string): Iterable<{ segment: string }> };

/** Cut to `max` visible characters without splitting emoji or combined letters. */
export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const Ctor = (Intl as unknown as { Segmenter?: Segmenter }).Segmenter;
  const parts = Ctor ? Array.from(new Ctor().segment(text), (p) => p.segment) : Array.from(text);
  return parts.length <= max ? text : `${parts.slice(0, max - 1).join("").trimEnd()}…`;
}
