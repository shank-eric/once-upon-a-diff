/** A real PNG of `width` x `height` (an RGB gradient, so a screenshot's look can be told from a blank), for tests of the shots a story keeps. */
import { crc32, deflateSync } from 'node:zlib';

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}

export function pngBytes(
  width: number,
  height: number,
  tint: [number, number, number] = [60, 120, 200],
): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8); // 8 bits, RGB
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let row = 0; row < height; row++) {
    const start = row * (width * 3 + 1);
    for (let col = 0; col < width; col++) {
      rows[start + 1 + col * 3] = (tint[0] + (col * 40) / width) & 255;
      rows[start + 2 + col * 3] = (tint[1] + (row * 60) / height) & 255;
      rows[start + 3 + col * 3] = tint[2];
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
