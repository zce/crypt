/**
 * Minimal offline QR Code encoder (byte mode, error correction level M).
 * Implements ISO/IEC 18004: bit stream, Reed-Solomon over GF(256), module
 * placement, mask selection and format/version information. Used locally for
 * otpauth:// setup QRs; it performs no I/O and has no dependencies.
 */

export interface QrMatrix {
  version: number;
  size: number;
  /** modules[row][col] is true for dark modules. */
  modules: boolean[][];
}

/** Reed-Solomon block specs for EC level M: [count, total, data, count2?, total2?, data2?]. */
const RS_BLOCKS_M: readonly (readonly number[])[] = [
  [1, 26, 16], [1, 44, 28], [1, 70, 44], [2, 50, 32], [2, 67, 43], [4, 43, 27],
  [4, 49, 31], [2, 60, 38, 2, 61, 39], [3, 58, 36, 2, 59, 37], [4, 69, 43, 1, 70, 44],
  [1, 80, 50, 4, 81, 51], [6, 58, 36, 2, 59, 37], [8, 59, 37, 1, 60, 38], [4, 64, 40, 5, 65, 41],
  [5, 65, 41, 5, 66, 42], [7, 73, 45, 3, 74, 46], [10, 74, 46, 1, 75, 47], [9, 69, 43, 4, 70, 44],
  [3, 70, 44, 11, 71, 45], [3, 67, 41, 13, 68, 42], [17, 68, 42], [17, 74, 46], [4, 75, 47, 14, 76, 48],
  [6, 73, 45, 14, 74, 46], [8, 75, 47, 13, 76, 48], [19, 74, 46, 4, 75, 47], [22, 73, 45, 3, 74, 46],
  [3, 73, 45, 23, 74, 46], [21, 73, 45, 7, 74, 46], [19, 75, 47, 10, 76, 48], [2, 74, 46, 29, 75, 47],
  [10, 74, 46, 23, 75, 47], [14, 74, 46, 21, 75, 47], [14, 74, 46, 23, 75, 47], [12, 75, 47, 26, 76, 48],
  [6, 75, 47, 34, 76, 48], [29, 74, 46, 14, 75, 47], [13, 74, 46, 32, 75, 47], [40, 75, 47, 7, 76, 48],
  [18, 75, 47, 31, 76, 48],
];

const ALIGNMENT_POSITIONS: readonly (readonly number[])[] = [
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
  [6, 28, 50, 72, 94],
  [6, 26, 50, 74, 98],
  [6, 30, 54, 78, 102],
  [6, 28, 54, 80, 106],
  [6, 32, 58, 84, 110],
  [6, 30, 58, 86, 114],
  [6, 34, 62, 90, 118],
  [6, 26, 50, 74, 98, 122],
  [6, 30, 54, 78, 102, 126],
  [6, 26, 52, 78, 104, 130],
  [6, 30, 56, 82, 108, 134],
  [6, 34, 60, 86, 112, 138],
  [6, 30, 58, 86, 114, 142],
  [6, 34, 62, 90, 118, 146],
  [6, 30, 54, 78, 102, 126, 150],
  [6, 24, 50, 76, 102, 128, 154],
  [6, 28, 54, 80, 106, 132, 158],
  [6, 32, 58, 84, 110, 136, 162],
  [6, 26, 54, 82, 110, 138, 166],
  [6, 30, 58, 86, 114, 142, 170],
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

const generatorCache = new Map<number, number[]>();

function rsGenerator(degree: number): number[] {
  const cached = generatorCache.get(degree);
  if (cached) return cached;
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const factor = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, factor);
    }
    poly = next;
  }
  generatorCache.set(degree, poly);
  return poly;
}

function rsRemainder(data: readonly number[], ecCount: number): number[] {
  const generator = rsGenerator(ecCount);
  const result = new Array<number>(ecCount).fill(0);
  for (const byte of data) {
    const factor = byte ^ result[0]!;
    result.shift();
    result.push(0);
    for (let i = 0; i < ecCount; i++) {
      result[i] = result[i]! ^ gfMul(generator[i + 1]!, factor);
    }
  }
  return result;
}

interface BlockSpec {
  total: number;
  data: number;
}

function blockSpecs(version: number): BlockSpec[] {
  const raw = RS_BLOCKS_M[version - 1]!;
  const blocks: BlockSpec[] = [];
  for (let offset = 0; offset + 2 < raw.length; offset += 3) {
    const count = raw[offset]!;
    const total = raw[offset + 1]!;
    const data = raw[offset + 2]!;
    for (let i = 0; i < count; i++) blocks.push({ total, data });
  }
  return blocks;
}

function dataCodewordCount(blocks: readonly BlockSpec[]): number {
  return blocks.reduce((sum, block) => sum + block.data, 0);
}

function lengthBitsFor(version: number): number {
  return version <= 9 ? 8 : 16;
}

function chooseVersion(byteLength: number): number {
  for (let version = 1; version <= 40; version++) {
    const capacityBits = dataCodewordCount(blockSpecs(version)) * 8;
    const neededBits = 4 + lengthBitsFor(version) + byteLength * 8;
    if (neededBits <= capacityBits) return version;
  }
  throw new Error('QR data is too long');
}

function buildCodewords(bytes: Uint8Array, version: number): number[] {
  const blocks = blockSpecs(version);
  const capacityBits = dataCodewordCount(blocks) * 8;
  const bits: number[] = [];
  const append = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };

  append(0b0100, 4);
  append(bytes.length, lengthBitsFor(version));
  for (const byte of bytes) append(byte, 8);
  append(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j++) value = (value << 1) | bits[i + j]!;
    data.push(value);
  }
  const padBytes = [0xec, 0x11];
  for (let i = 0; data.length < capacityBits / 8; i++) data.push(padBytes[i % 2]!);

  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;
  for (const block of blocks) {
    const chunk = data.slice(offset, offset + block.data);
    offset += block.data;
    dataBlocks.push(chunk);
    ecBlocks.push(rsRemainder(chunk, block.total - block.data));
  }

  const result: number[] = [];
  const maxData = Math.max(...dataBlocks.map((block) => block.length));
  for (let i = 0; i < maxData; i++) {
    for (const block of dataBlocks) if (i < block.length) result.push(block[i]!);
  }
  const maxEc = Math.max(...ecBlocks.map((block) => block.length));
  for (let i = 0; i < maxEc; i++) {
    for (const block of ecBlocks) if (i < block.length) result.push(block[i]!);
  }
  return result;
}

function getBit(value: number, index: number): boolean {
  return ((value >>> index) & 1) !== 0;
}

function formatBits(mask: number): number {
  const data = mask; // EC level M has format bits 00.
  let remainder = data;
  for (let i = 0; i < 10; i++) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  return ((data << 10) | remainder) ^ 0x5412;
}

function versionBits(version: number): number {
  let remainder = version;
  for (let i = 0; i < 12; i++) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
  return (version << 12) | remainder;
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

interface QrBase {
  size: number;
  modules: boolean[][];
  isFunction: boolean[][];
}

function buildBase(version: number): QrBase {
  const size = version * 4 + 17;
  const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const isFunction = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const setFunction = (x: number, y: number, dark: boolean): void => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y]![x] = dark;
    isFunction[y]![x] = true;
  };

  // Finder patterns plus separators, centered at three corners.
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]] as const) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const distance = Math.max(Math.abs(dx), Math.abs(dy));
        setFunction(cx + dx, cy + dy, distance !== 2 && distance !== 4);
      }
    }
  }

  // Alignment patterns (skip the three finder corners). Middle positions may
  // sit on row/column 6 and interrupt the timing pattern, so draw them first.
  const positions = ALIGNMENT_POSITIONS[version - 1]!;
  const lastPosition = positions.length - 1;
  for (let yi = 0; yi < positions.length; yi++) {
    for (let xi = 0; xi < positions.length; xi++) {
      if ((xi === 0 && yi === 0) || (xi === 0 && yi === lastPosition) || (xi === lastPosition && yi === 0)) {
        continue;
      }
      const ax = positions[xi]!;
      const ay = positions[yi]!;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunction(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  // Timing patterns fill only cells not occupied by alignment patterns.
  for (let i = 0; i < size; i++) {
    if (!isFunction[6]![i]) setFunction(i, 6, i % 2 === 0);
    if (!isFunction[i]![6]) setFunction(6, i, i % 2 === 0);
  }

  // Reserve both format information copies (filled per mask later) and dark module.
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunction(8, i, false);
      setFunction(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) setFunction(size - 1 - i, 8, false);
  for (let i = 8; i < 15; i++) setFunction(8, size - 15 + i, false);
  setFunction(8, size - 8, true);

  // Version information for versions 7 and above.
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = getBit(bits, i);
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunction(a, b, bit);
      setFunction(b, a, bit);
    }
  }

  return { size, modules, isFunction };
}

function placeData(base: QrBase, codewords: readonly number[]): void {
  const { size, modules, isFunction } = base;
  const bits: number[] = [];
  for (const byte of codewords) for (let i = 7; i >= 0; i--) bits.push((byte >>> i) & 1);
  let bitIndex = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const upward = ((right + 1) & 2) === 0;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunction[y]![x]) {
          modules[y]![x] = bitIndex < bits.length && bits[bitIndex] === 1;
          bitIndex++;
        }
      }
    }
  }
}

function writeFormatModules(base: QrBase, mask: number): void {
  const { size, modules } = base;
  const bits = formatBits(mask);
  const set = (x: number, y: number, bitIndex: number): void => {
    modules[y]![x] = getBit(bits, bitIndex);
  };
  for (let i = 0; i <= 5; i++) set(8, i, i);
  set(8, 7, 6);
  set(8, 8, 7);
  set(7, 8, 8);
  for (let i = 9; i < 15; i++) set(14 - i, 8, i);
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, i);
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, i);
  modules[size - 8]![8] = true;
}

function applyMask(base: QrBase, mask: number): boolean[][] {
  const { modules, isFunction } = base;
  return modules.map((row, y) =>
    row.map((dark, x) => (!isFunction[y]![x] && maskBit(mask, x, y) ? !dark : dark)),
  );
}

function penaltyScore(modules: readonly boolean[][]): number {
  const size = modules.length;
  let score = 0;

  // Rule 1: adjacent modules in row/column with the same color.
  for (let y = 0; y < size; y++) {
    let runColor = modules[y]![0]!;
    let runLength = 1;
    for (let x = 1; x < size; x++) {
      const color = modules[y]![x]!;
      if (color === runColor) {
        runLength++;
        if (runLength === 5) score += 3;
        else if (runLength > 5) score += 1;
      } else {
        runColor = color;
        runLength = 1;
      }
    }
  }
  for (let x = 0; x < size; x++) {
    let runColor = modules[0]![x]!;
    let runLength = 1;
    for (let y = 1; y < size; y++) {
      const color = modules[y]![x]!;
      if (color === runColor) {
        runLength++;
        if (runLength === 5) score += 3;
        else if (runLength > 5) score += 1;
      } else {
        runColor = color;
        runLength = 1;
      }
    }
  }

  // Rule 2: 2x2 blocks of the same color.
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const color = modules[y]![x]!;
      if (
        color === modules[y]![x + 1] &&
        color === modules[y + 1]![x] &&
        color === modules[y + 1]![x + 1]
      ) {
        score += 3;
      }
    }
  }

  // Rule 3: finder-like 1:1:3:1:1 patterns with four light modules on one side.
  const patternA = [true, false, true, true, true, false, true, false, false, false, false];
  const patternB = [false, false, false, false, true, false, true, true, true, false, true];
  const matches = (get: (index: number) => boolean, start: number, pattern: readonly boolean[]): boolean => {
    for (let i = 0; i < pattern.length; i++) {
      if (get(start + i) !== pattern[i]) return false;
    }
    return true;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x <= size - 11; x++) {
      const get = (i: number): boolean => modules[y]![i]!;
      if (matches(get, x, patternA) || matches(get, x, patternB)) score += 40;
    }
  }
  for (let x = 0; x < size; x++) {
    for (let y = 0; y <= size - 11; y++) {
      const get = (i: number): boolean => modules[i]![x]!;
      if (matches(get, y, patternA) || matches(get, y, patternB)) score += 40;
    }
  }

  // Rule 4: balance of dark and light modules.
  let darkCount = 0;
  for (const row of modules) for (const dark of row) if (dark) darkCount++;
  const total = size * size;
  const k = Math.floor(Math.abs(darkCount * 20 - total * 10) / total);
  score += k * 10;
  return score;
}

/** Encodes text as a QR Code matrix (byte mode, EC level M, versions 1-40). */
export function encodeQr(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  const version = chooseVersion(bytes.length);
  const codewords = buildCodewords(bytes, version);
  const base = buildBase(version);
  placeData(base, codewords);

  let bestModules: boolean[][] | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    const masked = applyMask(base, mask);
    const candidate: QrBase = { size: base.size, modules: masked, isFunction: base.isFunction };
    writeFormatModules(candidate, mask);
    const score = penaltyScore(masked);
    if (score < bestScore) {
      bestScore = score;
      bestModules = masked;
    }
  }
  return { version, size: base.size, modules: bestModules! };
}

/** Builds an SVG path (unit module grid) for all dark modules. */
export function qrDarkPath(matrix: QrMatrix): string {
  const parts: string[] = [];
  for (let y = 0; y < matrix.size; y++) {
    for (let x = 0; x < matrix.size; x++) {
      if (matrix.modules[y]![x]) parts.push('M' + x + ' ' + y + 'h1v1h-1z');
    }
  }
  return parts.join('');
}
