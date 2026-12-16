'use client';

import {
  CRM_NO_CAPABILITIES,
  type CrmCapabilities,
  type CrmPerson,
  type CustomerGroup,
  type CustomerKindOption,
} from '@enterprise-platform/contracts-crm';
import type { SearchableSelectOption } from '@enterprise-platform/shared-ui';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { listGroups, listKinds, listPeople } from './crm-api';

/**
 * Dữ liệu dùng chung cho mọi màn Bán hàng: quyền (để ẩn hiện), danh bạ chọn
 * người, nhóm khách, phân loại khách. Tải một lần khi mở phân hệ.
 */
export interface CrmContextValue {
  readonly capabilities: CrmCapabilities;
  readonly currentUserId?: string;
  /** Người dùng vào được Kho (`GET v1/status`): chỉ để hiện link sang chứng từ Kho; Kho vẫn tự kiểm quyền. */
  readonly canAccessInventory?: boolean;
  /** Người dùng xem được phiếu thu Tài chính (`GET v1/status`): chỉ để hiện nút "Xem phiếu thu"; Tài chính vẫn tự kiểm quyền. */
  readonly canViewFinanceVouchers?: boolean;
  readonly people: readonly CrmPerson[];
  readonly groups: readonly CustomerGroup[];
  readonly reloadGroups: () => void;
  readonly kinds: readonly CustomerKindOption[];
  readonly reloadKinds: () => void;
  /** Đang xem một bản ghi chỉ thấy nhờ phạm vi xem theo nhánh: mọi cờ ghi đã tắt trong `capabilities`. */
  readonly readOnly?: boolean;
}

const CrmContext = createContext<CrmContextValue>({
  capabilities: CRM_NO_CAPABILITIES,
  people: [],
  groups: [],
  reloadGroups: () => undefined,
  kinds: [],
  reloadKinds: () => undefined,
});

export function CrmDataProvider({
  capabilities,
  currentUserId,
  canAccessInventory = false,
  canViewFinanceVouchers = false,
  children,
}: {
  capabilities: CrmCapabilities;
  currentUserId?: string;
  canAccessInventory?: boolean;
  canViewFinanceVouchers?: boolean;
  children: ReactNode;
}) {
  const [people, setPeople] = useState<readonly CrmPerson[]>([]);
  const [groups, setGroups] = useState<readonly CustomerGroup[]>([]);

  const [kinds, setKinds] = useState<readonly CustomerKindOption[]>([]);

  const reloadGroups = useCallback(() => {
    listGroups().then(setGroups).catch(() => undefined);
  }, []);
  const reloadKinds = useCallback(() => {
    listKinds().then(setKinds).catch(() => undefined);
  }, []);

  useEffect(() => {
    // Danh bạ lỗi (Tenant Core chậm) thì ô chọn người trống; thao tác khác vẫn chạy.
    listPeople().then(setPeople).catch(() => undefined);
    reloadGroups();
    reloadKinds();
  }, [reloadGroups, reloadKinds]);

  const value = useMemo(
    () => ({ capabilities, currentUserId, canAccessInventory, canViewFinanceVouchers, people, groups, reloadGroups, kinds, reloadKinds }),
    [capabilities, currentUserId, canAccessInventory, canViewFinanceVouchers, people, groups, reloadGroups, kinds, reloadKinds],
  );
  return <CrmContext.Provider value={value}>{children}</CrmContext.Provider>;
}

/**
 * Quyền khi xem bản ghi chỉ thấy nhờ phạm vi xem theo nhánh: giữ quyền đọc (xem toàn bộ, công nợ, báo cáo, tài liệu nội
 * bộ, giá vốn), tắt mọi quyền ghi, duyệt, xoá. Máy chủ vẫn chặn (403); đây chỉ để giao diện không hiện nút.
 */
export function readOnlyCapabilities(capabilities: CrmCapabilities): CrmCapabilities {
  return {
    ...CRM_NO_CAPABILITIES,
    canReadAll: capabilities.canReadAll,
    canReadReceivable: capabilities.canReadReceivable,
    canReadReport: capabilities.canReadReport,
    canReadInternalDocument: capabilities.canReadInternalDocument,
    canViewQuoteCost: capabilities.canViewQuoteCost,
  };
}

/**
 * Bọc màn chi tiết của bản ghi có `readOnly` (máy chủ gắn khi bản ghi chỉ thấy nhờ phạm vi nhánh): mọi khối con dùng
 * `useCrm`/`useCanWrite` thấy quyền chỉ đọc nên không hiện nút sửa, xoá, chuyển giai đoạn, lập báo giá...
 */
export function CrmReadOnlyScope({ readOnly, children }: { readOnly: boolean | undefined; children: ReactNode }) {
  const parent = useContext(CrmContext);
  const value = useMemo(
    () => (readOnly ? { ...parent, capabilities: readOnlyCapabilities(parent.capabilities), readOnly: true } : parent),
    [parent, readOnly],
  );
  if (!readOnly) return <>{children}</>;
  return <CrmContext.Provider value={value}>{children}</CrmContext.Provider>;
}

export function useCrm(): CrmContextValue {
  return useContext(CrmContext);
}

/** Được thêm, sửa khách hàng, lead, cơ hội, hoạt động. */
export function useCanWrite(): boolean {
  const { capabilities } = useCrm();
  return capabilities.isTenantAdmin || capabilities.canWriteOpportunity;
}

/** Tuỳ chọn người cho ô chọn; người đã nghỉ chỉ để tra tên nên bị bỏ. */
export function peopleOptions(people: readonly CrmPerson[]): SearchableSelectOption[] {
  return people.filter((person) => !person.inactive).map((person) => ({ value: person.userId, label: person.displayName }));
}

export function groupOptions(groups: readonly CustomerGroup[]): SearchableSelectOption[] {
  return groups.map((group) => ({ value: group.id, label: group.name, badge: group.code }));
}

export function kindOptions(kinds: readonly CustomerKindOption[]): SearchableSelectOption[] {
  return kinds.map((kind) => ({ value: kind.code, label: kind.name }));
}

/** Tuỳ chọn từ bảng nhãn (`{ KEY: 'Nhãn' }`). */
export function labelOptions(labels: Readonly<Record<string, string>>): SearchableSelectOption[] {
  return Object.entries(labels).map(([value, label]) => ({ value, label }));
}
