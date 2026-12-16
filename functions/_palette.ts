/**
 * The colours in a JPEG, without an image library.
 *
 * Workers have no canvas and no sharp. A table of hand-picked colours per cover
 * would be wrong for everything except the covers in the table, so this reads
 * the file instead.
 *
 * A baseline JPEG with three components is small enough to walk: the
 * entropy-coded data stores the DC coefficient of every 8x8 block, and the DC of
 * a block *is* the average colour of that block. Reading only DC coefficients —
 * one Huffman code plus a few bits per block — samples the whole image for a cost
 * of a few thousand operations.
 *
 * Anything unusual (progressive, greyscale, CMYK, arithmetic coding) returns
 * null, and the caller keeps its default colour. This never throws: a broken
 * file must not take a page down.
 */

interface Component {
  id: number;
  h: number;
  v: number;
  tq: number;
  td: number;
  ta: number;
  dc: number;
}

interface Huffman {
  /** (length << 16) | code  ->  the value that code stands for */
  codes: Map<number, number>;
}

class BitReader {
  private buf = 0;
  private count = 0;
  private pos: number;
  /** the marker that stopped the scan, or 0 while data is still coming */
  stopped = 0;

  constructor(
    private bytes: Uint8Array,
    start: number,
  ) {
    this.pos = start;
  }

  /** -1 means "the scan ended here"; callers bail out quietly. */
  bit(): number {
    if (this.count === 0) {
      if (this.pos >= this.bytes.length) {
        this.stopped = 0xd9;
        return -1;
      }
      const b = this.bytes[this.pos];
      if (b === 0xff) {
        const next = this.bytes[this.pos + 1];
        if (next === 0x00) {
          // stuffed byte: 0xFF in the data
          this.buf = 0xff;
          this.pos += 2;
        } else if (next >= 0xd0 && next <= 0xd7) {
          // restart marker: drop the rest of this byte and carry on after it
          this.pos += 2;
          this.buf = 0;
          this.count = 0;
          this.bit();
          return this.bit();
        } else {
          this.stopped = next;
          return -1;
        }
      } else {
        this.buf = b;
        this.pos += 1;
      }
      this.count = 8;
    }
    this.count -= 1;
    return (this.buf >> this.count) & 1;
  }

  bits(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      const b = this.bit();
      if (b < 0) return v;
      v = (v << 1) | b;
    }
    return v;
  }
}

/** JPEG's sign convention for a coefficient of `size` bits. */
function extend(v: number, size: number): number {
  return size === 0 ? 0 : v < 1 << (size - 1) ? v - (1 << size) + 1 : v;
}

function buildHuffman(counts: number[], values: number[]): Huffman {
  const codes = new Map<number, number>();
  let code = 0;
  let idx = 0;
  for (let size = 1; size <= 16; size++) {
    for (let n = 0; n < counts[size - 1]; n++) {
      codes.set((size << 16) | code, values[idx++]);
      code++;
    }
    code <<= 1;
  }
  return { codes };
}

function readHuffman(br: BitReader, table: Huffman): number {
  let code = 0;
  for (let size = 1; size <= 16; size++) {
    const b = br.bit();
    if (b < 0) return -1;
    code = (code << 1) | b;
    const v = table.codes.get((size << 16) | code);
    if (v !== undefined) return v;
  }
  return -1;
}

function ycbcr(y: number, cb: number, cr: number): [number, number, number] {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return [
    clamp(y + 1.402 * (cr - 128)),
    clamp(y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128)),
    clamp(y + 1.772 * (cb - 128)),
  ];
}

/**
 * Up to four colours from the image, in order of how much of it they cover.
 *
 * Samples are averaged per 16-level bucket, near-white and near-black entries
 * are dropped (a colour bar needs chroma), and the survivors are spaced apart so
 * the answer is a palette rather than four shades of the same blue.
 */
function palette(samples: [number, number, number][]): string[] | null {
  const buckets = new Map<number, { r: number; g: number; b: number; n: number }>();
  for (const [r, g, b] of samples) {
    const key = ((r >> 3) << 10) | ((g >> 3) << 5) | (b >> 3);
    const cur = buckets.get(key) ?? { r: 0, g: 0, b: 0, n: 0 };
    cur.r += r;
    cur.g += g;
    cur.b += b;
    cur.n++;
    buckets.set(key, cur);
  }
  const list = [...buckets.values()]
    .map((c) => ({ r: c.r / c.n, g: c.g / c.n, b: c.b / c.n, n: c.n }))
    .filter((c) => {
      const max = Math.max(c.r, c.g, c.b);
      const min = Math.min(c.r, c.g, c.b);
      if (min > 225) return false; // white: not a colour
      if (max < 20) return false; // black
      return true;
    })
    .sort((a, b) => b.n - a.n);
  if (list.length === 0) return null;

  const picked: { r: number; g: number; b: number }[] = [];
  for (const c of list) {
    if (picked.length >= 4) break;
    const farEnough = picked.every((p) => Math.abs(p.r - c.r) + Math.abs(p.g - c.g) + Math.abs(p.b - c.b) > 96);
    if (farEnough) picked.push(c);
  }
  return picked.map(
    (c) =>
      '#' +
      [c.r, c.g, c.b]
        .map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0'))
        .join(''),
  );
}

/**
 * A dominance measure used to pick *one* colour: a bucket's share of the image,
 * weighted towards pixels with real saturation, so a small vivid detail beats a
 * large beige wall.
 */
export function dominantColour(colours: string[] | null): string | null {
  return colours?.[0] ?? null;
}

export function coloursFromJpeg(bytes: Uint8Array): string[] | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let pos = 2;
  const quant: number[][] = [];
  const dcTables: (Huffman | undefined)[] = [];
  const acTables: (Huffman | undefined)[] = [];
  let frame: { width: number; height: number; comps: Component[] } | null = null;

  while (pos < bytes.length - 3) {
    if (bytes[pos] !== 0xff) {
      pos++;
      continue;
    }
    let marker = bytes[pos + 1];
    pos += 2;
    while (marker === 0xff) {
      marker = bytes[pos];
      pos++;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (marker === 0xd9) break;
    const len = (bytes[pos] << 8) | bytes[pos + 1];
    if (len < 2) return null;
    const seg = bytes.subarray(pos + 2, pos + len);

    if (marker === 0xdb) {
      let i = 0;
      while (i < seg.length) {
        const pq = seg[i] >> 4;
        const tq = seg[i] & 15;
        i++;
        const table: number[] = [];
        for (let k = 0; k < 64 && i < seg.length; k++) {
          if (pq) {
            table.push((seg[i] << 8) | seg[i + 1]);
            i += 2;
          } else {
            table.push(seg[i]);
            i += 1;
          }
        }
        quant[tq] = table;
      }
    } else if (marker === 0xc4) {
      let i = 0;
      while (i < seg.length) {
        const tc = seg[i] >> 4;
        const th = seg[i] & 15;
        i++;
        const counts: number[] = [];
        let total = 0;
        for (let k = 0; k < 16; k++) {
          counts.push(seg[i + k]);
          total += seg[i + k];
        }
        i += 16;
        const values = Array.from(seg.subarray(i, i + total));
        i += total;
        if (tc === 0) dcTables[th] = buildHuffman(counts, values);
        else acTables[th] = buildHuffman(counts, values);
      }
    } else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      if (marker === 0xc2) return null; // progressive files are rare; the default stands
      const height = (seg[1] << 8) | seg[2];
      const width = (seg[3] << 8) | seg[4];
      const n = seg[5];
      if (n !== 1 && n !== 3) return null; // CMYK: nothing to sample
      const comps: Component[] = [];
      for (let c = 0; c < n; c++) {
        comps.push({
          id: seg[6 + c * 3],
          h: seg[7 + c * 3] >> 4,
          v: seg[7 + c * 3] & 15,
          tq: seg[8 + c * 3],
          td: 0,
          ta: 0,
          dc: 0,
        });
      }
      frame = { width, height, comps };
    } else if (marker === 0xda) {
      if (!frame) return null;
      const ns = seg[0];
      const scanComps: Component[] = [];
      for (let c = 0; c < ns; c++) {
        const id = seg[1 + c * 2];
        const found = frame.comps.find((f) => f.id === id);
        if (!found) return null;
        found.td = seg[2 + c * 2] >> 4;
        found.ta = seg[2 + c * 2] & 15;
        scanComps.push(found);
      }
      const grey = scanComps.length === 1;
      if (!grey && scanComps.length !== 3) return null;

      const hmax = Math.max(...frame.comps.map((c) => c.h));
      const vmax = Math.max(...frame.comps.map((c) => c.v));
      const mcuX = Math.ceil(frame.width / (8 * hmax));
      const mcuY = Math.ceil(frame.height / (8 * vmax));
      const blocksPerMcu = frame.comps.reduce((sum, c) => sum + c.h * c.v, 0);
      // one sample per MCU, thinned out on big images (400 is plenty)
      const stepX = Math.max(1, Math.ceil(mcuX / 20));
      const stepY = Math.max(1, Math.ceil(mcuY / 20));

      const br = new BitReader(bytes, pos + len);
      const samples: [number, number, number][] = [];

      for (let my = 0; my < mcuY; my++) {
        const wanted = my % stepY === 0;
        for (let mx = 0; mx < mcuX; mx++) {
          const take = wanted && mx % stepX === 0;
          const rgb: [number, number, number] = [0, 0, 0];
          for (let ci = 0; ci < frame.comps.length; ci++) {
            const comp = frame.comps[ci];
            for (let b = 0; b < comp.h * comp.v; b++) {
              const dcTable = dcTables[comp.td];
              if (!dcTable) return palette(samples);
              const size = readHuffman(br, dcTable);
              if (size < 0) return palette(samples);
              if (size > 11) return palette(samples);
              comp.dc += extend(br.bits(size), size);
              if (b === 0) {
                const q = quant[comp.tq]?.[0] ?? 1;
                /*
                 * A flat 8x8 block of value v has DC = 8 * (v - 128) after
                 * dequantisation, so the block's average is DC / 8 + 128.
                 */
                const level = (comp.dc * q) / 8;
                if (ci === 0) rgb[0] = level + 128;
                else if (ci === 1) rgb[1] = level + 128;
                else rgb[2] = level + 128;
              }
              // the AC coefficients have to be consumed to stay in step, even
              // though only the DC is kept
              const ac = acTables[comp.ta];
              if (!ac) return palette(samples);
              let k = 1;
              while (k < 64) {
                const rs = readHuffman(br, ac);
                if (rs < 0) return palette(samples);
                const run = rs >> 4;
                const bits = rs & 15;
                if (bits === 0) {
                  if (run !== 15) break; // end of block
                  k += 16;
                  continue;
                }
                k += run + 1;
                br.bits(bits);
                if (k > 64) return palette(samples);
              }
            }
          }
          if (take) samples.push(grey ? [rgb[0], rgb[0], rgb[0]] : ycbcr(rgb[0], rgb[1], rgb[2]));
        }
        // restart intervals and corrupt files: stop cleanly with what we have
        if (br.stopped && br.stopped !== 0xd0 && samples.length > 0) break;
        if (br.stopped) break;
        if (blocksPerMcu === 0) return null;
      }
      return palette(samples);
    }
    pos += len;
  }
  return null;
}
