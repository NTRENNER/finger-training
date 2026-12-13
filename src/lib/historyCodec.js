import { strFromU8, strToU8, unzlibSync, zlibSync } from 'fflate';

// Keep the synchronous, single-key commit used by offline reps and hand moves.
// On disk the original JSON array and this versioned envelope are both valid.
// Only the local copy changes. Backup files, sync payloads and active reps
// never use this format.
const FORMAT = 'ft-history-zlib-1';
const BLOCK_ROWS = 64;
const MIN_CHARS = 128 * 1024;

// fflate inflates zlib streams without verifying their Adler-32 trailer.
// Verify it before accepting a block, even if damaged JSON would still parse.
function unpack(encoded) {
  const input = strToU8(atob(encoded), true);
  const bytes = unzlibSync(input);
  const expected = new DataView(input.buffer, input.byteOffset).getUint32(input.length - 4);
  let a = 1, b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a += bytes[i];
    b += a;
    if ((i & 4095) === 4095) { a %= 65521; b %= 65521; }
  }
  if ((b % 65521) * 65536 + (a % 65521) !== expected) throw new Error('Damaged history block');
  return strFromU8(bytes);
}

export function decodeHistory(raw) {
  const data = JSON.parse(raw);
  if (Array.isArray(data)) return data;
  if (data?.format !== FORMAT || !Array.isArray(data.blocks)) throw new Error('Unknown history format');
  const rows = [];
  for (const encoded of data.blocks) {
    const block = JSON.parse(unpack(encoded));
    if (!Array.isArray(block) || !block.length || block.length > BLOCK_ROWS) throw new Error('Invalid history block');
    rows.push(...block);
  }
  if (rows.length !== data.count) throw new Error('Incomplete history');
  return rows;
}

// New reps are prepended. Group from the tail so a new hold only recompresses
// the leading partial block. Compare the exact JSON, never just IDs or dates,
// since a correction to any nested measurement must also reach disk.
export function createHistoryEncoder() {
  let previous = [];
  return rows => {
    if (!Array.isArray(rows)) return JSON.stringify(rows);
    const blocks = [];
    let size = 0;
    for (let end = rows.length; end > 0; end -= BLOCK_ROWS) {
      const json = JSON.stringify(rows.slice(Math.max(0, end - BLOCK_ROWS), end));
      const cached = previous[blocks.length];
      blocks.push(cached?.json === json ? cached : { json });
      size += json.length;
    }
    if (size < MIN_CHARS) {
      previous = [];
      return JSON.stringify(rows);
    }
    for (const block of blocks) {
      if (block.encoded) continue;
      const bytes = zlibSync(strToU8(block.json), { level: 1 });
      block.encoded = btoa(strFromU8(bytes, true));
    }
    previous = blocks;
    const packed = JSON.stringify({ format: FORMAT, count: rows.length, blocks: blocks.map(b => b.encoded).reverse() });
    return packed.length < size ? packed : JSON.stringify(rows);
  };
}
