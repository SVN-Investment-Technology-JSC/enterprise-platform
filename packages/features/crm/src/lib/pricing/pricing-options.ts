'use client';

import type { SearchableSelectOption } from '@enterprise-platform/shared-ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useDebounced } from '../components/use-debounced';
import { listCustomers, searchCatalog } from '../crm-api';

/** Gộp tuỳ chọn, bỏ trùng theo `value`, giữ thứ tự xuất hiện đầu tiên. */
export function mergeOptions(...groups: readonly (readonly SearchableSelectOption[])[]): SearchableSelectOption[] {
  const seen = new Set<string>();
  const merged: SearchableSelectOption[] = [];
  for (const group of groups) {
    for (const option of group) {
      if (seen.has(option.value)) continue;
      seen.add(option.value);
      merged.push(option);
    }
  }
  return merged;
}

/**
 * Tuỳ chọn tìm ở server cho ô chọn (khách hàng, mặt hàng): mở ra là 100 mục đầu; gõ thì trễ 300ms rồi hỏi server theo
 * chữ đã gõ. Mục đã chọn vẫn giữ trong danh sách để ô hiện đúng tên. Lỗi mạng thì giữ danh sách cũ.
 */
function useRemoteOptions(load: (q: string) => Promise<SearchableSelectOption[]>) {
  const [search, setSearch] = useState('');
  const [options, setOptions] = useState<SearchableSelectOption[]>([]);
  const [known, setKnown] = useState<SearchableSelectOption[]>([]);
  const q = useDebounced(search.trim(), 300);
  const loadRef = useRef(load);
  loadRef.current = load;

  useEffect(() => {
    let alive = true;
    loadRef
      .current(q)
      .then((next) => {
        if (!alive) return;
        setOptions(next);
        setKnown((current) => mergeOptions(current, next));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [q]);

  return { options, known, onSearchChange: setSearch };
}

/** Khách hàng cho ô chọn của Thử tính giá, chính sách chiết khấu. */
export function useCustomerOptions(selected: readonly SearchableSelectOption[] = []) {
  const remote = useRemoteOptions((q) =>
    listCustomers({ ...(q ? { q } : {}), limit: 100 }).then((page) => page.items.map((customer) => ({ value: customer.id, label: customer.name, badge: customer.code }))),
  );
  // Khách vừa thêm nhanh: giữ trong danh sách dù kết quả tìm sau đó không có khách này.
  const [added, setAdded] = useState<readonly SearchableSelectOption[]>([]);
  const options = useMemo(() => mergeOptions(added, remote.options, selected), [added, remote.options, selected]);
  return {
    options,
    find: (id: string) => [...added, ...remote.known].find((option) => option.value === id),
    onSearchChange: remote.onSearchChange,
    add: (option: SearchableSelectOption) => setAdded((current) => [option, ...current.filter((item) => item.value !== option.value)]),
  };
}

/** Mặt hàng trong danh mục Kho cho tiêu chí "Mặt hàng" của chính sách chiết khấu. */
export function useMaterialOptions(selected: readonly SearchableSelectOption[] = []) {
  const remote = useRemoteOptions((q) =>
    searchCatalog({ search: q, cursor: null }).then((page) =>
      page.items.map((material) => ({ value: material.id, label: material.name, badge: material.code, description: material.unit ?? undefined })),
    ),
  );
  const options = useMemo(() => mergeOptions(remote.options, selected), [remote.options, selected]);
  return { options, onSearchChange: remote.onSearchChange };
}
