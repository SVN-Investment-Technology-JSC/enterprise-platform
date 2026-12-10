'use client';

import { createContext, useContext } from 'react';

export const InventoryPermissionsContext = createContext({
  canManage: false,
  canWriteTransactions: false,
  canWriteQuality: false,
  canApproveDocuments: false,
  canReverseDocuments: false,
  canCreateStocktake: false,
  canApproveStocktake: false,
  /** Xem được giá vốn; mặc định true để máy chủ cũ (chưa trả cờ này) vẫn hiện cột giá như trước. */
  canReadCost: true,
});

/** UI capabilities only; every mutation is independently authorized by the API. */
export const useInventoryPermissions = () => useContext(InventoryPermissionsContext);
