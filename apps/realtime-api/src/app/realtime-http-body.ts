import { PayloadTooLargeException } from '@nestjs/common';
import type { Request } from 'express';

/**
 * Đọc thân yêu cầu dạng chữ GỐC (chưa parse) khi Nest không tự parse (vd. webhook LiveKit gửi `application/webhook+json`, `sendBeacon` gửi `text/plain`):
 * cần thân gốc để kiểm chữ ký (băm sha256 đúng từng byte). Nest đã parse thành đối tượng (`application/json`) thì thân gốc không còn → `null`. Quá `limit`
 * byte thì 413.
 */
export async function readRawBody(request: Request, limit: number): Promise<string | null> {
  const parsed: unknown = (request as { body?: unknown }).body;
  if (Buffer.isBuffer(parsed)) return sized(parsed, limit).toString('utf8');
  if (typeof parsed === 'string') return sized(Buffer.from(parsed, 'utf8'), limit).toString('utf8');
  const raw: unknown = (request as { rawBody?: unknown }).rawBody;
  if (Buffer.isBuffer(raw)) return sized(raw, limit).toString('utf8');
  if (request.readableEnded || (isObject(parsed) && Object.keys(parsed).length > 0)) return null;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer | string>) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8');
    size += buffer.length;
    if (size > limit) throw new PayloadTooLargeException();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/**
 * Thân JSON của một yêu cầu: Nest đã parse (`application/json`) thì dùng luôn; không (vd. `sendBeacon` `text/plain`) thì đọc thân gốc rồi parse. Sai dạng /
 * quá lớn thì `null` (người gọi tự bỏ qua), không ném.
 */
export async function readJsonBody(request: Request, parsed: unknown, limit: number): Promise<unknown> {
  if (isObject(parsed) && Object.keys(parsed).length > 0) return parsed;
  if (Array.isArray(parsed)) return parsed;
  try {
    const text = await readRawBody(request, limit);
    return text ? (JSON.parse(text) as unknown) : null;
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !Buffer.isBuffer(value);
}

function sized(buffer: Buffer, limit: number): Buffer {
  if (buffer.length > limit) throw new PayloadTooLargeException();
  return buffer;
}
