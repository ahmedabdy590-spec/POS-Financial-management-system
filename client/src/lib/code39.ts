/** Code 39 patterns: 9 elements (bar, space, bar…), 1 = wide. Only what receipt numbers use. */
const CODE39: Record<string, string> = {
  '0': '000110100', '1': '100100001', '2': '001100001', '3': '101100000', '4': '000110001',
  '5': '100110000', '6': '001110000', '7': '000100101', '8': '100100100', '9': '001100100',
  C: '101001000', F: '001011000', H: '100001100', N: '000010011', U: '110000001',
  '-': '010000101', '*': '010010100',
};

/** Bars as [x, width] in narrow-module units, plus the total width. Null if a character is unsupported. */
export function code39(text: string): { bars: [number, number][]; width: number } | null {
  const bars: [number, number][] = [];
  let x = 0;
  for (const ch of `*${text}*`) {
    const pattern = CODE39[ch];
    if (!pattern) return null;
    [...pattern].forEach((wide, i) => {
      const w = wide === '1' ? 3 : 1;
      if (i % 2 === 0) bars.push([x, w]);
      x += w;
    });
    x += 1; // gap between characters
  }
  return { bars, width: x - 1 };
}
