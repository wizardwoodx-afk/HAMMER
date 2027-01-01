/* Squarified treemap (Bruls, Huizing and van Wijk): blocks stay close to
   square, so their areas can be compared by eye. */

export interface Block {
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function squarify(items: readonly { key: string; value: number }[], width: number, height: number): Block[] {
  const list = items.filter((item) => item.value > 0).sort((a, b) => b.value - a.value);
  const total = list.reduce((sum, item) => sum + item.value, 0);
  if (total === 0 || width <= 0 || height <= 0) return [];
  const scale = (width * height) / total;
  const blocks: Block[] = [];
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  let row: { key: string; area: number }[] = [];
  let sum = 0;

  const worst = (areas: { area: number }[], total_: number, side: number): number => {
    const most = areas[0]!.area;
    const least = areas[areas.length - 1]!.area;
    return Math.max((side * side * most) / (total_ * total_), (total_ * total_) / (side * side * least));
  };
  const lay = () => {
    const across = w >= h;
    const deep = sum / (across ? h : w);
    let at = 0;
    for (const item of row) {
      const long = item.area / deep;
      blocks.push(across ? { key: item.key, x, y: y + at, w: deep, h: long } : { key: item.key, x: x + at, y, w: long, h: deep });
      at += long;
    }
    if (across) {
      x += deep;
      w -= deep;
    } else {
      y += deep;
      h -= deep;
    }
    row = [];
    sum = 0;
  };
  for (const item of list) {
    const next = { key: item.key, area: item.value * scale };
    const side = Math.min(w, h);
    if (row.length > 0 && worst([...row, next], sum + next.area, side) > worst(row, sum, side)) lay();
    row.push(next);
    sum += next.area;
  }
  if (row.length > 0) lay();
  return blocks;
}
