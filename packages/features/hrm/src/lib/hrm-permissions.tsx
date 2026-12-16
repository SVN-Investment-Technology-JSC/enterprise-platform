'use client';
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import type { HrmAction } from '@enterprise-platform/contracts-identity';
import {
  HRM_PERMISSIONS_INVALIDATED_EVENT,
  hrmFetch,
} from './hrm-api';
import { hubPagePermissions } from './hrm-hub-tabs';

/** Làm mới quyền NGAY và bỏ qua phần máy chủ đang giữ (đơn mới được giao cho người này). */
export const HRM_PERMISSIONS_REFRESH_FRESH_EVENT = 'hrm:permissions-refresh-fresh';

/**
 * Phạm vi xem theo nhánh (cấp ở màn Phân quyền) mở những màn XEM nào: người có phạm vi được thấy menu, tab và danh sách
 * như người có quyền xem tương ứng, còn máy chủ tự giới hạn đúng nhánh. Chỉ dùng để hiện màn hình (`anyView`), không dùng
 * cho nút thao tác (`can`/`any` giữ nguyên quyền thật).
 */
export const BRANCH_VIEW_ACTIONS: Record<string, readonly HrmAction[]> = {
  'hrm.request': ['hrm.request.read'],
  'hrm.attendance': ['hrm.timesheet.read'],
  'hrm.employee': ['hrm.employee.read'],
  // Tab Quyết định nhân sự; máy chủ lọc đúng nhánh và che lương. Hợp đồng (`hrm.contract`) hiện trong hồ sơ nhân viên,
  // không có màn riêng nên không cần mở thêm quyền xem.
  'hrm.decision': ['hrm.appointment.read.unit'],
};

/** Quyền dùng để hiện màn hình: quyền thật cộng quyền xem suy từ phạm vi nhánh. */
export function viewActionsOf(actions: readonly string[], dataScopes: readonly string[]): string[] {
  return [...new Set([...actions, ...dataScopes.flatMap((area) => BRANCH_VIEW_ACTIONS[area] ?? [])])];
}

const HrmPermissionsContext = createContext<{
  actions: readonly string[];
  /** Khu vực HRM có phạm vi xem theo nhánh (khoá trong `HRM_DATA_SCOPE`: `hrm.request`, `hrm.employee`, `hrm.decision`…). */
  dataScopes: readonly string[];
  loading: boolean;
  error: string;
  displayName: string;
  /** Mã người dùng hiện tại (từ /capabilities). */
  userId: string;
}>({ actions: [], dataScopes: [], loading: true, error: '', displayName: '', userId: '' });
export function HrmPermissionsProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState({
    actions: [] as string[],
    dataScopes: [] as string[],
    loading: true,
    error: '',
    displayName: '',
    userId: '',
  });
  useEffect(() => {
    let active = true;
    async function refresh(fresh = false) {
      try {
        const result = await hrmFetch<{
          data: { actions: string[]; displayName: string; userId?: string; dataScopes?: string[] };
        }>(fresh ? '/capabilities?fresh=1' : '/capabilities');
        if (active)
          // Không đổi state khi dữ liệu y nguyên để các màn đang mở không phải render lại mỗi lần làm mới.
          setState((prev) =>
            !prev.loading &&
            !prev.error &&
            prev.displayName === (result.data.displayName || '') &&
            prev.userId === (result.data.userId || '') &&
            prev.actions.length === result.data.actions.length &&
            prev.actions.every((a, i) => a === result.data.actions[i]) &&
            prev.dataScopes.join('|') === (result.data.dataScopes ?? []).join('|')
              ? prev
              : {
                  actions: result.data.actions,
                  dataScopes: result.data.dataScopes ?? [],
                  displayName: result.data.displayName || '',
                  userId: result.data.userId || '',
                  loading: false,
                  error: '',
                },
          );
      } catch (error) {
        if (active)
          setState({
            actions: [],
            dataScopes: [],
            displayName: '',
            userId: '',
            loading: false,
            error:
              error instanceof Error
                ? error.message
                : 'Không tải được quyền HRM',
          });
      }
    }
    let lastAt = Date.now();
    const run = () => {
      lastAt = Date.now();
      void refresh();
    };
    // Màn duyệt / Bàn làm việc thấy đơn được giao riêng mà năng lực chưa có: hỏi lại ngay, bỏ qua kết quả máy chủ đang giữ.
    const runFresh = () => {
      lastAt = Date.now();
      void refresh(true);
    };
    run();
    // Quyền ít đổi: làm mới định kỳ 2 phút; quay lại cửa sổ chỉ làm mới nếu đã quá 30 giây; sự kiện đổi quyền thì làm mới ngay.
    const timer = setInterval(run, 120000);
    const focused = () => {
      if (Date.now() - lastAt > 30000) run();
    };
    window.addEventListener('focus', focused);
    window.addEventListener(HRM_PERMISSIONS_INVALIDATED_EVENT, run);
    window.addEventListener(HRM_PERMISSIONS_REFRESH_FRESH_EVENT, runFresh);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', focused);
      window.removeEventListener(HRM_PERMISSIONS_INVALIDATED_EVENT, run);
      window.removeEventListener(HRM_PERMISSIONS_REFRESH_FRESH_EVENT, runFresh);
    };
  }, []);
  return (
    <HrmPermissionsContext.Provider value={state}>
      {children}
    </HrmPermissionsContext.Provider>
  );
}
export function useHrmPermissions() {
  const state = useContext(HrmPermissionsContext);
  // Hàm can/any ổn định theo danh sách quyền để các hook phụ thuộc vào chúng không chạy lại mỗi lần render.
  return useMemo(() => {
    const granted = new Set(state.actions);
    const viewActions = viewActionsOf(state.actions, state.dataScopes);
    const viewable = new Set(viewActions);
    return {
      ...state,
      viewActions,
      can: (permission: HrmAction) => granted.has(permission),
      any: (permissions: readonly HrmAction[]) => permissions.some((p) => granted.has(p)),
      /** Hiện màn hình/menu/tab: tính cả phạm vi xem theo nhánh. */
      anyView: (permissions: readonly HrmAction[]) => permissions.some((p) => viewable.has(p)),
    };
  }, [state]);
}
/**
 * Quyền hiện từng trang: có BẤT KỲ quyền trong danh sách là thấy mục menu và vào được trang.
 * Dùng chung cho menu và chặn trang (hrm-shell). Không dùng hrm.read làm điều kiện hiện menu.
 * Mọi route mới của HRM phải có mục ở đây.
 */
/**
 * Giám sát chấm công theo ngày: người xem chấm công/bảng công thấy toàn công ty, người quản lý (có quyền duyệt) chỉ thấy
 * cấp dưới theo sơ đồ tổ chức. Danh sách này phải khớp với `HrmAttendanceMonitorController`.
 */
export const ATTENDANCE_MONITOR_PERMISSIONS: HrmAction[] = [
  'hrm.attendance.read',
  'hrm.timesheet.read',
  'hrm.request.approve',
  'hrm.attendance.read.unit',
];

export const hrmPagePermissions: Record<string, HrmAction[]> = {
  '/': ['hrm.self.read', 'hrm.dashboard.read'],
  '/attendance-monitor': ATTENDANCE_MONITOR_PERMISSIONS,
  '/approvals': [
    'hrm.request.approve',
    'hrm.request.approve.all',
    'hrm.request.read',
    'hrm.request.manage',
    'hrm.advance.read',
  ],
  // Cá nhân
  '/my-work': hubPagePermissions('/my-work'),
  '/requests': ['hrm.self.read'],
  '/profile': hubPagePermissions('/profile'),
  // Trang gộp tab: quyền trang = hợp quyền các tab (hrm-hub-tabs.ts); từng tab tự ẩn theo quyền riêng.
  '/employees': hubPagePermissions('/employees'),
  // Điều động nhân viên: trang riêng ở nhóm Quản lý, chỉ người có quyền lập lệnh điều động.
  '/secondments': ['hrm.secondment.manage'],
  '/leave': hubPagePermissions('/leave'),
  // Tiền lương: bảng lương, mức lương nhân viên, tạm ứng và thiết lập lương (cấu hình lương không còn nằm trong Cấu hình).
  '/payroll': hubPagePermissions('/payroll'),
  '/timekeeping': hubPagePermissions('/timekeeping'),
  '/reports': hubPagePermissions('/reports'),
  // Hệ thống
  '/settings': hubPagePermissions('/settings'),
};
