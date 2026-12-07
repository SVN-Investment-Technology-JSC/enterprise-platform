'use client';

import { useEffect, useState } from 'react';
import { hrmFetch } from '../../hrm-api';
import type { ApprovalCounts } from './approvals-model';

/** Khoá loại đơn của máy chủ (chữ thường) về khoá của màn Duyệt đơn (`source.kind`). */
const KIND_OF: Readonly<Record<string, string>> = {
  leave: 'LEAVE',
  ot: 'OT',
  business_trip: 'BUSINESS_TRIP',
  correction: 'ATTENDANCE',
  custom: 'CUSTOM',
};

export interface ServerApprovalCounts {
  counts: ApprovalCounts;
  /** Số "Chờ tôi duyệt" theo loại đơn (khoá `source.kind`). */
  mineByKind: Record<string, number>;
}

export interface ApprovalCountsQuery {
  search: string;
  department: string;
  from: string;
  to: string;
  currentStep: string;
}

const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/** Đọc phản hồi `GET /request-approval-counts`; sai hình dạng thì trả null (màn hình tự đếm từ danh sách đã tải). */
export function parseApprovalCounts(body: unknown): ServerApprovalCounts | null {
  const data = (body as { data?: Record<string, unknown> } | null | undefined)?.data;
  if (!data || typeof data.mine !== 'number' || typeof data.all !== 'number') return null;
  const mineByKind: Record<string, number> = {};
  const byKind = (data.byKind ?? {}) as Record<string, { mine?: unknown }>;
  for (const [key, value] of Object.entries(byKind)) {
    const kind = KIND_OF[key];
    if (kind) mineByKind[kind] = num(value?.mine);
  }
  return {
    counts: { all: num(data.all), mine: num(data.mine), processing: num(data.processing), done: num(data.done) },
    mineByKind,
  };
}

/**
 * Số đơn ở cả bốn tab do máy chủ đếm (một lời gọi, theo đúng phạm vi xem và các bộ lọc tìm kiếm / phòng ban / ngày công /
 * bước duyệt). `version` đổi (sau khi tải lại danh sách: duyệt, từ chối, hoàn duyệt, rút lại duyệt) thì đọc lại ngay;
 * đổi bộ lọc thì đọc lại sau một nhịp ngắn. Lỗi thì giữ số cũ, không có thì trả null.
 */
export function useApprovalCounts(query: ApprovalCountsQuery, version: number, enabled = true): ServerApprovalCounts | null {
  const [value, setValue] = useState<ServerApprovalCounts | null>(null);
  const { search, department, from, to, currentStep } = query;
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const params = new URLSearchParams();
    if (search.trim()) params.set('search', search.trim());
    if (department) params.set('department', department);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    if (currentStep) params.set('currentStep', currentStep);
    const timer = setTimeout(
      () => {
        void Promise.resolve(hrmFetch<unknown>(`/request-approval-counts${params.toString() ? `?${params.toString()}` : ''}`)).then(
          (res) => {
            const parsed = parseApprovalCounts(res);
            if (!cancelled && parsed) setValue(parsed);
          },
          () => undefined,
        );
      },
      search ? 300 : 0,
    );
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [search, department, from, to, currentStep, version, enabled]);
  return value;
}
