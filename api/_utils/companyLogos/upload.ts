import type { VercelRequest } from '@vercel/node';
import {
  isCompanyLogoRevision,
  isCompanyLogoUuid,
} from './auth.js';
import { MAX_LOGO_INPUT_BYTES } from './image.js';

const MAX_MULTIPART_OVERHEAD_BYTES = 64 * 1024; // 64 KiB for boundaries and metadata fields
export const MAX_MULTIPART_BODY_BYTES = MAX_LOGO_INPUT_BYTES + MAX_MULTIPART_OVERHEAD_BYTES;
const POSITIVE_INT_RE = /^[1-9]\d*$/;

export interface ParsedLogoUploadRequest {
  companyId: string;
  expectedRevision: number;
  jobId: string | null;
  expectedAssociationRevision: number | null;
  fileBuffer: Buffer;
}

export type ParseLogoUploadResult =
  | { ok: true; value: ParsedLogoUploadRequest }
  | { ok: false; status: 400 | 413; code: string };

function getContentTypeHeader(req: VercelRequest): string | null {
  const raw = req.headers?.['content-type'];
  if (Array.isArray(raw)) return raw[0]?.trim() || null;
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function getContentLengthHeader(req: VercelRequest): number | null {
  const raw = req.headers?.['content-length'];
  const val = Array.isArray(raw) ? raw[0] : raw;
  if (typeof val !== 'string' && typeof val !== 'number') return null;
  const parsed = Number(val);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export function isMultipartFormDataRequest(req: VercelRequest): boolean {
  const ct = getContentTypeHeader(req);
  if (!ct) return false;
  return /^multipart\/form-data\b/i.test(ct);
}

async function readBoundedRawBody(
  req: VercelRequest,
  maxBytes: number
): Promise<{ ok: true; buffer: Buffer } | { ok: false; status: 400 | 413; code: string }> {
  const contentLength = getContentLengthHeader(req);
  if (contentLength !== null && contentLength > maxBytes) {
    return { ok: false, status: 413, code: 'image_too_large' };
  }

  // Support pre-buffered bodies (e.g. unit tests or custom middleware).
  // Under @vercel/node, req.body is a lazy getter that parses Content-Type and
  // throws TypeError when header parameters are malformed.
  let rawBody: unknown;
  try {
    rawBody = (req as { body?: unknown }).body;
  } catch {
    return { ok: false, status: 400, code: 'invalid_request' };
  }
  if (Buffer.isBuffer(rawBody)) {
    if (rawBody.length > maxBytes) {
      return { ok: false, status: 413, code: 'image_too_large' };
    }
    return { ok: true, buffer: rawBody };
  }
  if (rawBody instanceof Uint8Array) {
    if (rawBody.byteLength > maxBytes) {
      return { ok: false, status: 413, code: 'image_too_large' };
    }
    return { ok: true, buffer: Buffer.from(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength) };
  }

  if (typeof (req as NodeJS.ReadableStream).on !== 'function') {
    return { ok: false, status: 400, code: 'invalid_request' };
  }

  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const finish = (
      result: { ok: true; buffer: Buffer } | { ok: false; status: 400 | 413; code: string }
    ) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const stream = req as unknown as NodeJS.ReadableStream & { pause?: () => void };

    stream.on('data', (chunk: Buffer | string | Uint8Array) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : typeof chunk === 'string'
          ? Buffer.from(chunk, 'binary')
          : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
      totalBytes += buf.length;
      if (totalBytes > maxBytes) {
        stream.pause?.();
        finish({ ok: false, status: 413, code: 'image_too_large' });
        return;
      }
      chunks.push(buf);
    });

    stream.on('end', () => {
      finish({ ok: true, buffer: Buffer.concat(chunks, totalBytes) });
    });

    stream.on('error', () => {
      finish({ ok: false, status: 400, code: 'invalid_request' });
    });
  });
}

function parseStrictRevisionField(raw: string | undefined): number | null {
  if (!raw || !POSITIVE_INT_RE.test(raw)) return null;
  const parsed = Number(raw);
  return isCompanyLogoRevision(parsed) ? parsed : null;
}

/**
 * Reads and validates a bounded multipart/form-data upload request containing
 * exactly one image file (`file`) and metadata (`mode`, `companyId`,
 * `expectedRevision`, optional paired `jobId` and `expectedAssociationRevision`).
 */
export async function parseMultipartLogoUpload(
  req: VercelRequest
): Promise<ParseLogoUploadResult> {
  const contentType = getContentTypeHeader(req);
  if (!contentType || !/^multipart\/form-data\b/i.test(contentType)) {
    return { ok: false, status: 400, code: 'invalid_request' };
  }

  const rawResult = await readBoundedRawBody(req, MAX_MULTIPART_BODY_BYTES);
  if (rawResult.ok === false) {
    return rawResult;
  }
  if (rawResult.buffer.length === 0) {
    return { ok: false, status: 400, code: 'invalid_request' };
  }

  let formData: FormData;
  try {
    const bodyBytes = new Uint8Array(
      rawResult.buffer.buffer,
      rawResult.buffer.byteOffset,
      rawResult.buffer.byteLength
    );
    formData = await new Response(bodyBytes, {
      headers: { 'content-type': contentType },
    }).formData();
  } catch {
    return { ok: false, status: 400, code: 'invalid_request' };
  }

  const scalars = new Map<string, string>();
  let fileBlob: Blob | null = null;
  let fileCount = 0;

  for (const [key, value] of formData.entries()) {
    if (typeof value === 'string') {
      if (scalars.has(key)) {
        return { ok: false, status: 400, code: 'invalid_request' };
      }
      scalars.set(key, value.trim());
    } else {
      fileCount += 1;
      if (key !== 'file' || fileCount > 1) {
        return { ok: false, status: 400, code: 'invalid_request' };
      }
      fileBlob = value;
    }
  }

  const mode = scalars.get('mode');
  if (mode !== 'uploaded') {
    return { ok: false, status: 400, code: 'invalid_request' };
  }

  const companyId = scalars.get('companyId');
  const expectedRevision = parseStrictRevisionField(scalars.get('expectedRevision'));
  const rawJobId = scalars.get('jobId');
  const rawAssocRev = scalars.get('expectedAssociationRevision');
  const hasJobGuard = Boolean(rawJobId) || Boolean(rawAssocRev);
  const jobId = rawJobId || null;
  const expectedAssociationRevision = rawAssocRev ? parseStrictRevisionField(rawAssocRev) : null;

  if (
    !isCompanyLogoUuid(companyId) ||
    expectedRevision === null ||
    (hasJobGuard && (!isCompanyLogoUuid(jobId) || expectedAssociationRevision === null))
  ) {
    return { ok: false, status: 400, code: 'invalid_request' };
  }

  if (!fileBlob) {
    return { ok: false, status: 400, code: 'invalid_request' };
  }
  if (fileBlob.size === 0) {
    return { ok: false, status: 400, code: 'empty_image' };
  }
  if (fileBlob.size > MAX_LOGO_INPUT_BYTES) {
    return { ok: false, status: 413, code: 'image_too_large' };
  }

  const fileBuffer = Buffer.from(await fileBlob.arrayBuffer());
  if (fileBuffer.length === 0) {
    return { ok: false, status: 400, code: 'empty_image' };
  }
  if (fileBuffer.length > MAX_LOGO_INPUT_BYTES) {
    return { ok: false, status: 413, code: 'image_too_large' };
  }

  return {
    ok: true,
    value: {
      companyId,
      expectedRevision,
      jobId,
      expectedAssociationRevision,
      fileBuffer,
    },
  };
}
