'use client';
import { useEffect, useState } from 'react';
import type { HrmCareerEvent } from '@enterprise-platform/contracts-hrm';
import { HrmApiError, hrmFetch } from './hrm-api';

/**
 * Giao diện web xin thêm quyết định chờ hiệu lực và mốc lương. Mốc lương máy chủ chỉ trả khi người xem có quyền xem
 * lương của người đó; ứng dụng di động không gửi tham số này nên dữ liệu của nó giữ như cũ.
 */
export const CAREER_EVENTS_QUERY = '?include=pending,salary';

export const myCareerEventsPath = () => `/my-profile/career-events${CAREER_EVENTS_QUERY}`;
export const employeeCareerEventsPath = (employeeId: string) =>
  `/employees/${employeeId}/career-events${CAREER_EVENTS_QUERY}`;

export interface CareerEventsState {
  readonly events: readonly HrmCareerEvent[];
  readonly loading: boolean;
  readonly error: string;
  /** Máy chủ từ chối (403): nhân viên ngoài phạm vi xem của người dùng. */
  readonly forbidden: boolean;
  /** Đã tải xong ít nhất một lần cho nhân viên hiện tại. */
  readonly loaded: boolean;
}

const IDLE: CareerEventsState = { events: [], loading: false, error: '', forbidden: false, loaded: false };

/** Quá trình công tác của một nhân viên (`GET employees/:id/career-events`); chỉ tải khi `enabled`. */
export function useEmployeeCareerEvents(employeeId: string | null | undefined, enabled: boolean): CareerEventsState {
  const [state, setState] = useState<CareerEventsState & { key: string }>({ ...IDLE, key: '' });
  const key = employeeId ?? '';

  useEffect(() => {
    if (!enabled || !employeeId) return;
    let active = true;
    setState({ ...IDLE, loading: true, key: employeeId });
    hrmFetch<{ data: HrmCareerEvent[] }>(employeeCareerEventsPath(employeeId))
      .then((payload) => {
        if (active) setState({ ...IDLE, events: payload?.data ?? [], loaded: true, key: employeeId });
      })
      .catch((error: unknown) => {
        if (!active) return;
        const forbidden = error instanceof HrmApiError && error.status === 403;
        setState({
          ...IDLE,
          loaded: true,
          forbidden,
          error: forbidden ? '' : 'Không tải được quá trình công tác. Vui lòng thử lại.',
          key: employeeId,
        });
      });
    return () => {
      active = false;
    };
  }, [employeeId, enabled]);

  return state.key === key ? state : IDLE;
}
