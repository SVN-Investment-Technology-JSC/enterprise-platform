import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BadRequestException } from '@nestjs/common';
import {
  DEFAULT_REMOTE_REASONS,
  DEFAULT_REMOTE_TYPE,
  assertRemoteTypeShape,
  isSystemRequestTypeCode,
  mapRequestType,
} from './hrm-request-types';
import { isRemoteWorkDay, remoteShareOfDay } from './hrm-timesheet-board';

const migration = () =>
  readFileSync(resolve(process.cwd(), '../../../migrations/tenant/hrm/0094-hrm-remote-work-request-type.sql'), 'utf8');

describe('loại đơn làm việc từ xa', () => {
  it('REMOTE là loại tự tạo (không phải mã hệ thống), nhập từ ... đến ... như đơn nghỉ phép, không có mô tả, có trường địa điểm bắt buộc', () => {
    expect(isSystemRequestTypeCode(DEFAULT_REMOTE_TYPE.code)).toBe(false);
    expect(DEFAULT_REMOTE_TYPE.timeMode).toBe('RANGE_DATETIME');
    expect(DEFAULT_REMOTE_TYPE.description).toBeNull();
    expect(DEFAULT_REMOTE_TYPE.fields).toEqual([{ key: 'work_location', label: 'Địa điểm làm việc', type: 'text', required: true }]);
  });

  it('khớp phần seed trong migration 0094 (tên, mô tả, thứ tự, trường, lý do)', () => {
    const sql = migration();
    expect(sql).toContain(`'${DEFAULT_REMOTE_TYPE.code}', '${DEFAULT_REMOTE_TYPE.name}',`);
    // Mô tả NULL: màn chọn loại đơn không hiện dòng mô tả của loại này.
    expect(sql).toMatch(new RegExp(`'${DEFAULT_REMOTE_TYPE.name}',\\s+NULL,\\s+'GENERIC', '${DEFAULT_REMOTE_TYPE.timeMode}', false,`));
    expect(sql).toContain("CHECK (NOT is_remote OR (engine = 'GENERIC' AND time_mode IN ('RANGE_DATETIME', 'DATE_RANGE', 'SINGLE_DATE')))");
    expect(sql).toContain(`'${JSON.stringify(DEFAULT_REMOTE_TYPE.fields)}'::jsonb`);
    expect(sql).toMatch(new RegExp(`false, true, ${DEFAULT_REMOTE_TYPE.sortOrder}, true`));
    const rows = [...sql.matchAll(/\('(REMOTE_[A-Z]+)',\s+'([^']+)',\s+'([^']+)',\s+(true|false),\s+(\d+)\)/g)];
    expect(rows).toHaveLength(DEFAULT_REMOTE_REASONS.length);
    for (const [, code, name, description, requiresDescription, sortOrder] of rows) {
      expect(DEFAULT_REMOTE_REASONS.find((r) => r.code === code)).toEqual({
        code,
        name,
        description,
        requiresDescription: requiresDescription === 'true',
        sortOrder: Number(sortOrder),
      });
    }
  });

  it('cờ chỉ hợp lệ với loại GENERIC có thời gian (từ ... đến ..., theo ngày hoặc một ngày), không cho NONE', () => {
    expect(() => assertRemoteTypeShape({ isRemote: false, engine: 'LEAVE', timeMode: 'NONE' })).not.toThrow();
    expect(() => assertRemoteTypeShape({ isRemote: true, engine: 'GENERIC', timeMode: 'DATE_RANGE' })).not.toThrow();
    expect(() => assertRemoteTypeShape({ isRemote: true, engine: 'GENERIC', timeMode: 'SINGLE_DATE' })).not.toThrow();
    expect(() => assertRemoteTypeShape({ isRemote: true, engine: 'GENERIC', timeMode: 'RANGE_DATETIME' })).not.toThrow();
    expect(() => assertRemoteTypeShape({ isRemote: true, engine: 'GENERIC', timeMode: 'NONE' })).toThrow(/Không có thời gian/);
    expect(() => assertRemoteTypeShape({ isRemote: true, engine: 'LEAVE', timeMode: 'RANGE_DATETIME' })).toThrow(/tự tạo/);
  });

  it('mapRequestType trả isRemote (false khi chưa có cột)', () => {
    const base = {
      id: 'i', tenant_id: 't', code: 'REMOTE', name: 'Làm việc từ xa', description: null, engine: 'GENERIC', time_mode: 'RANGE_DATETIME',
      fields: [], sort_order: 80, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', active: true,
    };
    expect(mapRequestType({ ...base, is_remote: true }).isRemote).toBe(true);
    expect(mapRequestType(base).isRemote).toBe(false);
    expect(mapRequestType({ ...base, is_remote: true }).description).toBeNull();
  });
});

describe('isRemoteWorkDay', () => {
  const req = (status: 'APPROVED' | 'PENDING' | 'REJECTED', remote?: boolean) =>
    ({ kind: 'CUSTOM', id: 'r', status, label: 'Làm việc từ xa', minutes: null, ...(remote ? { remote } : {}) }) as never;
  it('chỉ ngày làm việc có đơn remote đã duyệt', () => {
    expect(isRemoteWorkDay({ kind: 'WORK', requests: [req('APPROVED', true)] })).toBe(true);
    expect(isRemoteWorkDay({ kind: 'WORK', requests: [req('PENDING', true)] })).toBe(false);
    expect(isRemoteWorkDay({ kind: 'WORK', requests: [req('REJECTED', true)] })).toBe(false);
    expect(isRemoteWorkDay({ kind: 'WORK', requests: [req('APPROVED')] })).toBe(false);
    expect(isRemoteWorkDay({ kind: 'WORK' })).toBe(false);
    for (const kind of ['OFF', 'HOLIDAY', 'NO_SCHEDULE'] as const)
      expect(isRemoteWorkDay({ kind, requests: [req('APPROVED', true)] })).toBe(false);
  });
});

describe('remoteShareOfDay: phần ngày làm việc từ xa theo ca của ngày', () => {
  const TZ = 'Asia/Ho_Chi_Minh';
  const iso = (date: string, time: string) => new Date(`${date}T${time}:00+07:00`).toISOString();
  const remoteReq = (fromAt: string | null, toAt: string | null, status: 'APPROVED' | 'PENDING' | 'REJECTED' = 'APPROVED') =>
    ({ kind: 'CUSTOM', id: 'r', status, label: 'Làm việc từ xa', minutes: null, remote: true, fromAt, toAt }) as never;
  /** Ngày làm việc ca 08:00-17:00 nghỉ trưa 12:00-13:00. */
  const workDay = (requests: unknown[], over: Record<string, unknown> = {}) =>
    ({
      date: '2026-09-10',
      kind: 'WORK',
      shiftStart: '08:00',
      shiftEnd: '17:00',
      shiftBreakStart: '12:00',
      shiftBreakEnd: '13:00',
      scheduledMinutes: 480,
      requests,
      ...over,
    }) as never;
  const D = '2026-09-10';

  it('cả ngày: đơn phủ cả ca là 1', () => {
    expect(remoteShareOfDay(workDay([remoteReq(iso(D, '08:00'), iso(D, '17:00'))]), TZ)).toBe(1);
    // Đơn nhiều ngày phủ ngày giữa trọn vẹn.
    expect(remoteShareOfDay(workDay([remoteReq(iso('2026-09-09', '08:00'), iso('2026-09-11', '17:00'))]), TZ)).toBe(1);
  });

  it('nửa ngày sáng (08:00-12:00) và nửa ngày chiều (13:00-17:00) là 0.5; sáng + chiều hai đơn là cả ngày', () => {
    const morning = remoteReq(iso(D, '08:00'), iso(D, '12:00'));
    const afternoon = remoteReq(iso(D, '13:00'), iso(D, '17:00'));
    expect(remoteShareOfDay(workDay([morning]), TZ)).toBe(0.5);
    expect(remoteShareOfDay(workDay([afternoon]), TZ)).toBe(0.5);
    expect(remoteShareOfDay(workDay([morning, afternoon]), TZ)).toBe(1);
  });

  it('đơn nhiều ngày: ngày đầu từ 13:00 và ngày cuối đến 12:00 là nửa ngày', () => {
    const multi = remoteReq(iso('2026-09-09', '13:00'), iso(D, '12:00'));
    expect(remoteShareOfDay(workDay([multi]), TZ)).toBe(0.5);
    expect(remoteShareOfDay(workDay([multi], { date: '2026-09-09' }), TZ)).toBe(0.5);
  });

  it('chỉ đơn đã duyệt; ngày không phải ngày làm việc, đơn ngoài giờ ca hoặc không có đơn thì 0', () => {
    expect(remoteShareOfDay(workDay([remoteReq(iso(D, '08:00'), iso(D, '17:00'), 'PENDING')]), TZ)).toBe(0);
    expect(remoteShareOfDay(workDay([remoteReq(iso(D, '08:00'), iso(D, '17:00'), 'REJECTED')]), TZ)).toBe(0);
    expect(remoteShareOfDay(workDay([remoteReq(iso(D, '08:00'), iso(D, '17:00'))], { kind: 'OFF' }), TZ)).toBe(0);
    expect(remoteShareOfDay(workDay([remoteReq(iso(D, '17:00'), iso(D, '20:00'))]), TZ)).toBe(0);
    expect(remoteShareOfDay(workDay([remoteReq(iso(D, '12:00'), iso(D, '13:00'))]), TZ)).toBe(0);
    expect(remoteShareOfDay(workDay([]), TZ)).toBe(0);
  });

  it('đơn không có giờ (loại nhập theo ngày, dữ liệu cũ) hoặc ngày công không có ca tính cả ngày', () => {
    expect(remoteShareOfDay(workDay([remoteReq(null, null)]), TZ)).toBe(1);
    expect(remoteShareOfDay(workDay([remoteReq(iso(D, '08:00'), iso(D, '12:00'))], { shiftStart: null, shiftEnd: null }), TZ)).toBe(1);
  });
});
