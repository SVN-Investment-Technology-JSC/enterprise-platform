'use client';

import { createContext, useContext } from 'react';

interface InventoryUiPermissions {
  readonly canManage: boolean;
  /** Khai, sửa hồ sơ thiết bị; bỏ trống = theo `canManage`. */
  readonly canWriteAssets?: boolean;
  readonly canWriteTransactions: boolean;
  readonly canWriteQuality: boolean;
  readonly canApproveDocuments: boolean;
  readonly canReverseDocuments: boolean;
  readonly canCreateStocktake: boolean;
  readonly canApproveStocktake: boolean;
  readonly canReadCost: boolean;
  readonly canWriteCost: boolean;
}

export const InventoryPermissionsContext = createContext<InventoryUiPermissions>({
  canManage: false,
  canWriteTransactions: false,
  canWriteQuality: false,
  canApproveDocuments: false,
  canReverseDocuments: false,
  canCreateStocktake: false,
  canApproveStocktake: false,
  /** Xem được giá vốn; mặc định true để máy chủ cũ (chưa trả cờ này) vẫn hiện cột giá như trước. */
  canReadCost: true,
  /** Sửa được giá nhập, giá vốn; mặc định true cho máy chủ cũ (chưa trả cờ này), server vẫn chặn khi không có quyền. */
  canWriteCost: true,
});

/** UI capabilities only; every mutation is independently authorized by the API. */
export const useInventoryPermissions = () => useContext(InventoryPermissionsContext);
