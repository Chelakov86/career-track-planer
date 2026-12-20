import sharp, { type Metadata } from 'sharp';

export const MAX_LOGO_INPUT_BYTES = 2 * 1024 * 1024; // 2 MiB
export const MAX_LOGO_INPUT_PIXELS = 4_000_000; // 4 megapixels
export const MAX_LOGO_OUTPUT_DIMENSION = 256;

export type AllowedRasterFormat = 'png' | 'jpeg' | 'webp';

export type ImageValidationErrorCode =
  | 'empty_image'
  | 'image_too_large'
  | 'unsupported_format'
  | 'animated_image_not_allowed'
  | 'dimensions_exceeded'
  | 'invalid_image';

export class LogoImageError extends Error {
  readonly code: ImageValidationErrorCode;

  constructor(code: ImageValidationErrorCode, message: string) {
    super(message);
    this.name = 'LogoImageError';
    this.code = code;
  }
}

export interface ProcessedLogoImage {
  buffer: Buffer;
  contentType: 'image/webp';
  extension: 'webp';
  width: number;
  height: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function isAnimatedPng(buffer: Buffer): boolean {
  // Scan PNG chunks before IDAT for an acTL (animation control) chunk.
  let offset = 8;
  while (offset + 8 <= buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    if (type === 'acTL') {
      return true;
    }
    if (type === 'IDAT' || type === 'IEND') {
      return false;
    }
    const nextOffset = offset + 12 + length;
    if (nextOffset <= offset || nextOffset > buffer.length) {
      return false;
    }
    offset = nextOffset;
  }
  return false;
}

function isAnimatedWebp(buffer: Buffer): boolean {
  // Inspect RIFF/WEBP chunks for VP8X animation flag (bit 1 = 0x02) or ANIM/ANMF chunks.
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkType = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    if (chunkType === 'ANIM' || chunkType === 'ANMF') {
      return true;
    }
    if (chunkType === 'VP8X' && offset + 9 <= buffer.length) {
      const flags = buffer[offset + 8];
      if ((flags & 0x02) !== 0) {
        return true;
      }
    }
    const paddedSize = chunkSize + (chunkSize % 2);
    const nextOffset = offset + 8 + paddedSize;
    if (nextOffset <= offset || nextOffset > buffer.length) {
      break;
    }
    offset = nextOffset;
  }
  return false;
}

/**
 * Detects an allowed static raster image format from actual file magic bytes.
 * Rejects SVG/XML/HTML/GIF/active content and animated PNG/WebP before decode.
 */
export function detectAllowedRasterFormat(buffer: Buffer): AllowedRasterFormat {
  if (!buffer || buffer.length === 0) {
    throw new LogoImageError('empty_image', 'Image payload is empty');
  }

  if (buffer.length > MAX_LOGO_INPUT_BYTES) {
    throw new LogoImageError('image_too_large', 'Image payload exceeds maximum allowed size');
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    if (isAnimatedPng(buffer)) {
      throw new LogoImageError('animated_image_not_allowed', 'Animated PNG images are not allowed');
    }
    return 'png';
  }

  // JPEG: FF D8 FF
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }

  // WebP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    if (isAnimatedWebp(buffer)) {
      throw new LogoImageError('animated_image_not_allowed', 'Animated WebP images are not allowed');
    }
    return 'webp';
  }

  throw new LogoImageError('unsupported_format', 'Only static PNG, JPEG, and WebP images are allowed');
}

/**
 * Streams a fetch Response body up to `maxBytes`, aborting early if either
 * Content-Length or the streamed bytes exceed the ceiling.
 */
export async function readBoundedResponseBytes(
  response: Response,
  maxBytes: number = MAX_LOGO_INPUT_BYTES,
  signal?: AbortSignal
): Promise<Buffer> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const parsedLength = Number(contentLengthHeader);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await response.body?.cancel().catch(() => {});
      throw new LogoImageError('image_too_large', 'Image Content-Length exceeds maximum allowed size');
    }
  }

  if (!response.body) {
    const arrayBuffer = await response.arrayBuffer();
    if (arrayBuffer.byteLength === 0) {
      throw new LogoImageError('empty_image', 'Image response body is empty');
    }
    if (arrayBuffer.byteLength > maxBytes) {
      throw new LogoImageError('image_too_large', 'Image payload exceeds maximum allowed size');
    }
    return Buffer.from(arrayBuffer);
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  const onAbort = () => {
    void reader.cancel().catch(() => {});
  };
  if (signal) {
    if (signal.aborted) {
      onAbort();
      const abortErr = new Error('Image read aborted');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (signal?.aborted) {
        const abortErr = new Error('Image read aborted');
        abortErr.name = 'AbortError';
        throw abortErr;
      }
      if (done) break;
      if (!value || value.byteLength === 0) continue;

      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new LogoImageError('image_too_large', 'Image stream exceeded maximum allowed size');
      }
      chunks.push(value);
    }
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
    reader.releaseLock();
  }

  if (totalBytes === 0) {
    throw new LogoImageError('empty_image', 'Image response body is empty');
  }

  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)), totalBytes);
}

/**
 * Validates raster format, pixel limits, and static-only frame count before
 * full decode, strips all metadata (EXIF/XMP/ICC), preserves aspect ratio and
 * transparency, and re-encodes a static WebP up to 256x256.
 */
export async function processCompanyLogoImage(rawBuffer: Buffer): Promise<ProcessedLogoImage> {
  const detectedFormat = detectAllowedRasterFormat(rawBuffer);

  let metadata: Metadata;
  try {
    metadata = await sharp(rawBuffer, {
      limitInputPixels: MAX_LOGO_INPUT_PIXELS,
      animated: true,
      failOn: 'error',
    }).metadata();
  } catch (error: any) {
    const message = String(error?.message ?? '');
    if (/pixel limit/i.test(message)) {
      throw new LogoImageError('dimensions_exceeded', 'Image dimensions exceed maximum pixel limit');
    }
    throw new LogoImageError('invalid_image', 'Image metadata could not be decoded');
  }

  if (!metadata.format || metadata.format !== detectedFormat) {
    throw new LogoImageError('unsupported_format', 'Decoded image format does not match header');
  }

  if ((metadata.pages ?? 1) > 1) {
    throw new LogoImageError('animated_image_not_allowed', 'Animated multi-frame images are not allowed');
  }

  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (width <= 0 || height <= 0) {
    throw new LogoImageError('invalid_image', 'Image has invalid dimensions');
  }
  if (width * height > MAX_LOGO_INPUT_PIXELS) {
    throw new LogoImageError('dimensions_exceeded', 'Image exceeds 4 megapixel limit');
  }

  try {
    // Re-encode without .withMetadata() so EXIF, XMP, IPTC, and ICC profiles are stripped.
    // .rotate() applies EXIF orientation before stripping metadata.
    const { data, info } = await sharp(rawBuffer, {
      limitInputPixels: MAX_LOGO_INPUT_PIXELS,
      pages: 1,
      failOn: 'error',
    })
      .rotate()
      .resize(MAX_LOGO_OUTPUT_DIMENSION, MAX_LOGO_OUTPUT_DIMENSION, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({
        quality: 88,
        alphaQuality: 100,
        effort: 4,
      })
      .toBuffer({ resolveWithObject: true });

    if (!data || data.length === 0 || info.width <= 0 || info.height <= 0) {
      throw new LogoImageError('invalid_image', 'Re-encoded image output is invalid');
    }

    return {
      buffer: data,
      contentType: 'image/webp',
      extension: 'webp',
      width: info.width,
      height: info.height,
    };
  } catch (error) {
    if (error instanceof LogoImageError) {
      throw error;
    }
    throw new LogoImageError('invalid_image', 'Image decode or re-encode failed');
  }
}
