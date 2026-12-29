import { deflateSync } from "node:zlib";
import type { DispatchJobPayload, GeneratedImage, ImageProvider } from "../types.js";

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Pure-JS PNG generator (zero native deps, safe on FreeBSD/Serv00)
 * Produces a valid 320x180 16:9 gradient card seeded by concept_key for end-to-end testing.
 */
function createSyntheticCardPng(seedHex: string): Buffer {
  const width = 320;
  const height = 180;
  const seedA = Number.parseInt(seedHex.slice(0, 2) || "38", 16) || 56;
  const seedB = Number.parseInt(seedHex.slice(2, 4) || "bd", 16) || 189;
  const seedC = Number.parseInt(seedHex.slice(4, 6) || "f8", 16) || 248;

  // Raw scanlines: 1 filter byte + width * 3 RGB bytes per row
  const rowBytes = 1 + width * 3;
  const raw = Buffer.alloc(rowBytes * height);

  for (let y = 0; y < height; y += 1) {
    const rowOffset = y * rowBytes;
    raw[rowOffset] = 0; // None filter
    for (let x = 0; x < width; x += 1) {
      const px = rowOffset + 1 + x * 3;
      const t = x / width;
      const v = y / height;
      const border = x < 8 || x >= width - 8 || y < 8 || y >= height - 8;
      if (border) {
        raw[px] = Math.min(255, seedA + 40);
        raw[px + 1] = Math.min(255, seedB + 40);
        raw[px + 2] = Math.min(255, seedC + 40);
      } else {
        raw[px] = Math.round(15 + t * (seedA * 0.6));
        raw[px + 1] = Math.round(23 + v * (seedB * 0.6));
        raw[px + 2] = Math.round(42 + ((t + v) / 2) * (seedC * 0.7));
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const idat = deflateSync(raw);

  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export class MockImageProvider implements ImageProvider {
  readonly name = "mock" as const;

  async generate(job: DispatchJobPayload): Promise<GeneratedImage> {
    const started = Date.now();
    const buffer = createSyntheticCardPng(job.concept_key);
    return {
      buffer,
      mimeType: "image/png",
      extension: "png",
      caption: `📚 ${job.concept_text}\n(Generated via Serv00 mock provider)`,
      metadata: {
        provider: "mock",
        width: 320,
        height: 180,
        render_ms: Date.now() - started,
      },
    };
  }
}
