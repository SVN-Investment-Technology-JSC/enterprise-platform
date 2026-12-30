import { auditDevice, type AuditEventInput } from '@enterprise-platform/contracts-identity';
import type { Request } from 'express';

/** Dấu vết request để gắn vào sự kiện do chính máy chủ nền tảng ghi (xuất, kiểm, tải bản lưu trữ). */
export function requestTrace(request: Request): Pick<AuditEventInput, 'ip' | 'userAgent' | 'device' | 'requestId'> {
  const agent = typeof request.headers['user-agent'] === 'string' ? request.headers['user-agent'] : '';
  const app = request.headers['x-app-platform'];
  const requestId = request.headers['x-request-id'];
  return {
    ip: request.ip ?? request.socket?.remoteAddress ?? null,
    userAgent: agent.slice(0, 400) || null,
    device: auditDevice(agent, Array.isArray(app) ? app[0] : app) || null,
    requestId: (Array.isArray(requestId) ? requestId[0] : requestId)?.slice(0, 100) ?? null,
  };
}

