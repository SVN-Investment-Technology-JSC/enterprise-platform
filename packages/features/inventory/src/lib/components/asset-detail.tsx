'use client';

import type {
  Asset,
  AssetTaskItem,
  InstalledMaterial,
  InventoryCatalogSettings,
  Material,
  UpdateAssetRequest,
} from '@enterprise-platform/contracts-inventory';
import { useEffect, useState, useMemo } from 'react';
import { useInventoryPermissions } from '../inventory-permissions';
import {
  updateAsset,
  loadMaintenanceHistoryForAsset,
  createMaintenanceIncidentForAsset,
} from '../inventory-api';
import {
  ASSET_CRITICALITY_LABEL,
  ASSET_STATUS_LABEL,
  ASSET_TYPE_LABEL,
} from '../inventory-labels';
import { AssetCriticalityBadge, AssetStatusBadge } from './asset-badges';
import { AssetDocumentPanel } from './asset-document-panel';
import { AssetStructurePanel } from './asset-structure-panel';
import { DrawerField } from './material-drawer-sections';
import { SparePartPanel } from './spare-part-panel';
import { IncidentRecordDialog, type IncidentLogRecord } from './incident-record-dialog';
import { Popconfirm, SearchableSelect, VnNumberInput, formatDate, toast } from '@enterprise-platform/shared-ui';
import { Folder, Link2, Plus, QrCode, X } from 'lucide-react';
import { Button } from '../ui/button';
import { cn } from '../ui/cn';
import { Input } from '../ui/input';
import { Label } from '../ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableWrap } from '../ui/table';
import { PrintQrDialog } from './print-qr-dialog';

const PILL = 'inline-flex items-center rounded-full border px-[0.55rem] py-[0.15rem] text-xs font-bold tracking-[0.02em]';
const PILL_TONE = {
  success: 'border-emerald-200 bg-emerald-50 text-emerald-700',
  info: 'border-blue-200 bg-blue-50 text-blue-700',
  warn: 'border-amber-200 bg-amber-50 text-amber-700',
  danger: 'border-red-200 bg-red-50 text-red-700',
} as const;
/** Khung nội dung của tab: nền trắng viền slate-200 bo xl, tiêu đề text-sm font-bold như Panel của Tổng quan. */
const CARD = 'rounded-xl border border-slate-200 bg-white p-4 shadow-sm';
const CARD_HEAD = 'mb-3 flex flex-wrap items-center justify-between gap-3 [&_h3]:m-0 [&_h3]:text-sm [&_h3]:font-bold [&_h3]:text-slate-800';
const EDIT_BOX = 'flex flex-col gap-3 rounded-lg border border-blue-300 bg-slate-50 p-4';
const EDIT_HEAD = 'flex flex-col gap-1 border-b border-dashed border-slate-300 pb-2';
const EDIT_BADGE = 'inline-flex items-center gap-[0.35rem] text-sm font-bold text-blue-700';
const EDIT_ACTIONS = 'flex flex-wrap items-center justify-between gap-3 pt-1';

type AssetSubTab = 'overview' | 'structure' | 'documents' | 'history' | 'bom' | 'maintenance-plan';

interface SubTabItem {
  id: AssetSubTab;
  label: string;
}

const SUB_TABS: readonly SubTabItem[] = [
  { id: 'overview', label: 'Thông số' },
  { id: 'structure', label: 'Cấu trúc' },
  { id: 'bom', label: 'Phụ tùng (BOM)' },
  { id: 'documents', label: 'Tài liệu' },
  { id: 'history', label: 'Lịch sử vận hành' },
  { id: 'maintenance-plan', label: 'Kế hoạch bảo trì' },
];

/** Trạng thái lệnh bảo trì (module Bảo trì) hiển thị trong kế hoạch bảo dưỡng. */
const MAINTENANCE_STATUS_LABEL: Readonly<Record<string, string>> = {
  planned: 'Đã lên lịch',
  generated: 'Đã tạo phiếu',
  dispatch_pending: 'Chờ giao việc',
  in_progress: 'Đang thực hiện',
  blocked: 'Đang vướng',
  completed: 'Đã hoàn thành',
  failed: 'Không đạt',
};

/**
 * Chuỗi tài sản cha từ gốc tới cha trực tiếp, theo `parentId`. Dừng khi gặp
 * vòng lặp hoặc cha không có trong danh sách đã tải.
 */
export function assetLocationChain(asset: Pick<Asset, 'id' | 'parentId'>, assets: readonly Asset[]): string[] {
  const byId = new Map(assets.map((item) => [item.id, item]));
  const names: string[] = [];
  const seen = new Set<string>([asset.id]);
  let parentId = asset.parentId;
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    names.unshift(parent.name);
    parentId = parent.parentId;
  }
  return names;
}

export function AssetDetail({
  asset,
  assets = [],
  materials,
  childMaterials = [],
  onHandByCode,
  availableByCode,
  busy,
  catalog: _catalog,
  units: _units,
  onSaved,
  onRename,
  onRetire,
  onAddChild,
  installed,
  onSelectAsset,
}: {
  asset: Asset;
  /** Toàn bộ tài sản đã tải, để hiện vị trí theo chuỗi tài sản cha. */
  assets?: readonly Asset[];
  materials?: readonly Material[];
  childMaterials?: readonly InstalledMaterial[];
  onHandByCode?: ReadonlyMap<string, number>;
  availableByCode?: ReadonlyMap<string, number>;
  busy?: boolean;
  /** Cấu hình module: trường nào được hiện. Bỏ trống thì hiện hết. */
  catalog?: InventoryCatalogSettings;
  units?: readonly string[];
  onSaved: () => void;
  onRename?: (asset: Asset, name: string) => void;
  onRetire?: (asset: Asset) => void;
  onAddChild?: (asset: Asset) => void;
  /** Mọi vật tư đã lắp (cả cây), để tab Cấu trúc hiện số lượng và ĐVT của từng phần tử. */
  installed?: readonly InstalledMaterial[];
  /** Chọn một phần tử khác trong cây (bấm dòng ở tab Cấu trúc). */
  onSelectAsset?: (id: string) => void;
}) {
  const [activeSubTab, setActiveSubTab] = useState<AssetSubTab>('overview');
  const { canManage, canWriteAssets = canManage } = useInventoryPermissions();
  const [editing, setEditing] = useState<'specs' | 'tasks'>();
  const [editingBasic, setEditingBasic] = useState(false);
  const [editName, setEditName] = useState(asset.name);
  const [editSerialNumber, setEditSerialNumber] = useState(asset.serialNumber ?? '');
  const [editStatus, setEditStatus] = useState(asset.status);
  const [editCriticality, setEditCriticality] = useState(asset.criticality);
  const [specRows, setSpecRows] = useState<{ key: string; value: string }[]>([]);
  const [taskRows, setTaskRows] = useState<AssetTaskItem[]>([]);
  const [saving, setSaving] = useState(false);
  const [showQrModal, setShowQrModal] = useState(false);

  // Chỉ hiện thông số đã khai báo thật; chưa có thì để trống và mời khai báo.
  const specs = Object.entries(asset.specs ?? {});
  const taskTemplate = asset.taskTemplate ?? [];
  const locationChain = useMemo(() => assetLocationChain(asset, assets), [asset, assets]);

  // Tự động đóng các form chỉnh sửa (thông số, tổng quan, đầu việc) khi chuyển sang node khác trên cây
  useEffect(() => {
    setEditing(undefined);
    setEditingBasic(false);
    setEditName(asset.name);
    setEditSerialNumber(asset.serialNumber ?? '');
    setEditStatus(asset.status);
    setEditCriticality(asset.criticality);
    setSpecRows([]);
    setTaskRows([]);
  }, [asset.code, asset.name, asset.serialNumber, asset.status, asset.criticality]);

  const openSpecs = () => {
    setSpecRows(specs.map(([key, value]) => ({ key, value: String(value) })));
    setEditing('specs');
  };

  const openTasks = () => {
    setTaskRows(taskTemplate.map((task) => ({ ...task })));
    setEditing('tasks');
  };

  const save = async (patch: UpdateAssetRequest) => {
    setSaving(true);
    try {
      await updateAsset(asset.code, patch);
      setEditing(undefined);
      onSaved();
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : 'Không lưu được.');
    } finally {
      setSaving(false);
    }
  };

  // Runtime Meter state (cho phép xem và ghi nhận giờ máy chạy)
  const [meterHours, setMeterHours] = useState<number>(() => {
    const raw = (asset.specs as Record<string, unknown> | undefined)?.['operatingHours'];
    return typeof raw === 'number' ? raw : 0;
  });

  // Cập nhật lại giờ máy chạy khi đổi thiết bị
  useEffect(() => {
    const raw = (asset.specs as Record<string, unknown> | undefined)?.['operatingHours'];
    setMeterHours(typeof raw === 'number' ? raw : 0);
  }, [asset.code, asset.specs]);

  const [hasMaintenanceModule, setHasMaintenanceModule] = useState(false);
  const [maintenanceOccurrences, setMaintenanceOccurrences] = useState<Array<{
    id: string;
    kind: 'preventive' | 'incident';
    code?: string;
    title: string;
    description?: string;
    status: string;
    priority: string;
    dueAt: string;
    completedAt?: string;
    assigneeName?: string;
    createdByName?: string;
    procedureInstanceCode?: string;
  }>>([]);
  const [isSyncingHistory, setIsSyncingHistory] = useState(false);

  // Tải dữ liệu từ module Bảo trì (nếu hệ thống có bật module)
  useEffect(() => {
    let active = true;
    setIsSyncingHistory(true);
    loadMaintenanceHistoryForAsset(asset.code)
      .then((res) => {
        if (!active) return;
        if (res && Array.isArray(res.items)) {
          setHasMaintenanceModule(true);
          setMaintenanceOccurrences(res.items);
        } else {
          setHasMaintenanceModule(false);
          setMaintenanceOccurrences([]);
        }
      })
      .catch(() => {
        if (active) setHasMaintenanceModule(false);
      })
      .finally(() => {
        if (active) setIsSyncingHistory(false);
      });

    return () => {
      active = false;
    };
  }, [asset.code]);

  // Nhật ký ghi nhận trong phiên này theo từng mã tài sản (Map assetCode -> IncidentLogRecord[]); không có dữ liệu mẫu.
  const [historyLogsByAsset, setHistoryLogsByAsset] = useState<Record<string, IncidentLogRecord[]>>({});

  const currentAssetLogs = useMemo(
    () => historyLogsByAsset[asset.code] ?? [],
    [historyLogsByAsset, asset.code],
  );

  const [isIncidentOpen, setIsIncidentOpen] = useState(false);

  // Hợp nhất dữ liệu Timeline từ cả 2 nguồn: Lịch sử nội bộ Kho & Lịch sử phiếu Bảo trì
  const mergedTimeline = useMemo(() => {
    const list: Array<{
      id: string;
      date: string;
      title: string;
      badge: string;
      badgeType: 'success' | 'warn' | 'danger' | 'info';
      desc: string;
      actor: string;
      source: 'inventory_local' | 'maintenance_module';
      code?: string;
    }> = [];

    // Nguồn 1: Lịch sử từ Module Bảo trì
    for (const occ of maintenanceOccurrences) {
      const isIncident = occ.kind === 'incident';
      const isCompleted = occ.status === 'completed';
      const isFailed = occ.status === 'failed';
      const dateStr = occ.completedAt
        ? formatDate(occ.completedAt)
        : occ.dueAt
        ? formatDate(occ.dueAt)
        : '—';

      list.push({
        id: `maint-${occ.id}`,
        date: dateStr,
        title: occ.title,
        badge: isIncident ? 'Sự cố (CMMS)' : 'Bảo dưỡng định kỳ',
        badgeType: isFailed ? 'danger' : isCompleted ? 'success' : isIncident ? 'warn' : 'info',
        desc: occ.description || (occ.code ? `Phiếu bảo trì hệ thống: ${occ.code}` : 'Lệnh thực hiện bảo trì tự động.'),
        actor: occ.assigneeName || occ.createdByName || 'Đội Bảo trì Kỹ thuật',
        source: 'maintenance_module',
        code: occ.code,
      });
    }

    // Nguồn 2: Lịch sử nội bộ Inventory của riêng thiết bị này
    for (const log of currentAssetLogs) {
      list.push({
        id: log.id,
        date: log.date,
        title: log.title,
        badge: log.badge,
        badgeType: log.badgeType,
        desc: log.desc,
        actor: log.actor,
        source: log.source || 'inventory_local',
        code: log.workOrderRef,
      });
    }

    return list;
  }, [maintenanceOccurrences, currentAssetLogs]);

  // KPIs thích ứng tự động theo dữ liệu thực tế
  const computedStats = useMemo(() => {
    const totalEvents = mergedTimeline.length;
    const incidents = mergedTimeline.filter(
      (item) => item.badgeType === 'danger' || item.badgeType === 'warn' || item.badge.includes('Sự cố'),
    );
    const incidentCount = incidents.length;

    // MTBF: Giờ chạy / số lần sự cố
    const mtbf = incidentCount > 0 ? Math.round(meterHours / incidentCount) : meterHours;

    // Chưa có dữ liệu thời gian dừng máy và thời gian sửa thật, nên không ước tính
    // độ sẵn sàng hay MTTR: hiện "—" thay vì số bịa.
    return {
      meterHours: meterHours.toLocaleString('vi-VN'),
      availabilityRate: '—',
      mtbf: incidentCount > 0 ? `${mtbf.toLocaleString('vi-VN')} giờ` : '— (Chưa có sự cố)',
      mttr: '—',
      incidentCount,
      totalCount: totalEvents,
    };
  }, [meterHours, mergedTimeline]);

  const handleAddIncidentLog = async (newLog: IncidentLogRecord) => {
    setHistoryLogsByAsset((prev) => ({
      ...prev,
      [asset.code]: [newLog, ...(prev[asset.code] ?? [])],
    }));
    setIsIncidentOpen(false);

    // Nếu người dùng chọn đồng bộ và hệ thống có module Bảo trì:
    if (newLog.syncToMaintenance) {
      try {
        const ok = await createMaintenanceIncidentForAsset({
          assetCode: asset.code,
          title: newLog.title,
          description: newLog.desc,
          priority: newLog.severity === 'CRITICAL' || newLog.severity === 'HIGH' ? 'High' : 'Normal',
        });
        if (ok) {
          // Tải lại lịch sử từ Bảo trì để nhận mã phiếu chính thức
          loadMaintenanceHistoryForAsset(asset.code).then((res) => {
            if (res && Array.isArray(res.items)) {
              setMaintenanceOccurrences(res.items);
            }
          });
        }
      } catch {
        // Ghi log lỗi nền, không làm gián đoạn UI
      }
    }
  };

  // Kế hoạch bảo dưỡng: chỉ lấy lệnh bảo dưỡng định kỳ thật từ module Bảo trì.
  const maintenancePlans = maintenanceOccurrences.filter((occ) => occ.kind === 'preventive');

  // Thanh lý là việc của quản lý kho: người chỉ khai thiết bị không chọn được, trừ khi thiết bị vốn đã thanh lý.
  const statusOptions = Object.entries(ASSET_STATUS_LABEL)
    .filter(([value]) => value !== 'DISPOSED' || canManage || asset.status === 'DISPOSED')
    .map(([value, label]) => ({ value, label: String(label) }));
  const criticalityOptions = Object.entries(ASSET_CRITICALITY_LABEL).map(([value, label]) => ({
    value,
    label: String(label),
  }));

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      {/* Đầu chi tiết: tên, mã, tình trạng, cấp trọng yếu, vị trí; nút thao tác */}
      <header className="flex-none border-b border-slate-200 px-4 py-3">
        {editingBasic ? (
            <div className="flex flex-col gap-3 rounded-lg border border-blue-300 bg-slate-50 p-4">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold uppercase tracking-[0.04em] text-slate-500">{ASSET_TYPE_LABEL[asset.type] ?? asset.type}</span>
                <span className="font-mono text-xs text-slate-500">{asset.code}</span>
              </div>

              {/* Tên thiết bị */}
              <div className="flex flex-col gap-1">
                <Label required className="text-slate-600">
                  Tên thiết bị
                </Label>
                <Input
                  autoFocus
                  type="text"
                  value={editName}
                  className="text-sm"
                  onChange={(e) => setEditName(e.target.value)}
                />
              </div>

              {/* 3 cột: Trạng thái, Mức độ quan trọng, Serial */}
              <div className="grid grid-cols-[1.1fr_1fr_1fr] gap-2.5">
                <div className="flex flex-col gap-1">
                  <Label className="text-slate-600">Trạng thái vận hành</Label>
                  <SearchableSelect
                    options={statusOptions}
                    value={editStatus}
                    onChange={(value) => setEditStatus((value || editStatus) as typeof asset.status)}
                    clearable={false}
                    searchInDropdown
                    hideDropdownSearch
                    className="w-full"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <Label className="text-slate-600">Độ quan trọng</Label>
                  <SearchableSelect
                    options={criticalityOptions}
                    value={editCriticality}
                    onChange={(value) => setEditCriticality((value || editCriticality) as typeof asset.criticality)}
                    clearable={false}
                    searchInDropdown
                    hideDropdownSearch
                    className="w-full"
                  />
                </div>

                <div className="flex flex-col gap-1">
                  <Label className="text-slate-600">Số Serial / Khung</Label>
                  <Input
                    type="text"
                    placeholder="Tùy chọn"
                    value={editSerialNumber}
                    onChange={(e) => setEditSerialNumber(e.target.value)}
                  />
                </div>
              </div>

              {/* Nút thao tác lưu / hủy */}
              <div className="mt-1 flex items-center gap-2">
                <Button
                  type="button"
                  disabled={saving || busy || !editName.trim()}
                  onClick={async () => {
                    await save({
                      name: editName.trim(),
                      status: editStatus,
                      criticality: editCriticality,
                      serialNumber: editSerialNumber.trim() || undefined,
                    });
                    setEditingBasic(false);
                  }}
                >
                  {saving ? 'Đang lưu…' : 'Lưu thay đổi'}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={saving || busy}
                  onClick={() => {
                    setEditName(asset.name);
                    setEditSerialNumber(asset.serialNumber ?? '');
                    setEditStatus(asset.status);
                    setEditCriticality(asset.criticality);
                    setEditingBasic(false);
                  }}
                >
                  Hủy
                </Button>
              </div>
            </div>
        ) : (
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
              <div className="flex min-w-[16rem] flex-1 flex-col gap-1">
                <span className="text-xs font-bold uppercase tracking-[0.04em] text-slate-500">{ASSET_TYPE_LABEL[asset.type] ?? asset.type}</span>
                <h2 className="m-0 break-words text-xl font-bold leading-snug text-slate-900">{asset.name}</h2>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canWriteAssets ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    disabled={busy}
                    onClick={() => {
                      setEditName(asset.name);
                      setEditSerialNumber(asset.serialNumber ?? '');
                      setEditStatus(asset.status);
                      setEditCriticality(asset.criticality);
                      setEditingBasic(true);
                    }}
                  >
                    Chỉnh sửa
                  </Button>
                ) : null}
                {onAddChild ? (
                  <Button type="button" size="lg" disabled={busy} onClick={() => onAddChild(asset)}>
                    <Plus aria-hidden="true" />
                    Thêm thiết bị con
                  </Button>
                ) : null}
                <Button type="button" variant="outline" size="lg" onClick={() => setShowQrModal(true)}>
                  In mã QR
                </Button>
                {onRetire ? (
                  <Popconfirm
                    title={childMaterials.length > 0 ? `Thanh lý cụm ${asset.name}?` : `Thanh lý ${asset.name}?`}
                    description={
                      childMaterials.length > 0
                        ? 'Thiết bị này đang chứa các chi tiết/vật tư con. Xác nhận để mở form tháo dỡ và thanh lý hoàn kho.'
                        : `Xác nhận để mở form tháo dỡ và thanh lý hoàn kho cho thiết bị ${asset.code}.`
                    }
                    okText="Tiếp tục"
                    okType="danger"
                    placement="bottom-end"
                    disabled={busy}
                    onConfirm={() => onRetire(asset)}
                  >
                    <Button
                      type="button"
                      variant="outline"
                      size="lg"
                      className="border-red-300 text-red-600 hover:text-red-600"
                      disabled={busy}
                      aria-label={`Tháo dỡ / Thanh lý ${asset.name}`}
                    >
                      Thanh lý
                    </Button>
                  </Popconfirm>
                ) : null}
              </div>
            </div>
            <div className="flex flex-wrap gap-x-6 gap-y-3">
              <DrawerField label="Mã thiết bị">
                <span className="font-mono text-sm">{asset.code}</span>
              </DrawerField>
              <DrawerField label="Tình trạng">
                <AssetStatusBadge status={asset.status} />
              </DrawerField>
              <DrawerField label="Cấp trọng yếu">
                <AssetCriticalityBadge criticality={asset.criticality} />
              </DrawerField>
              <div className="min-w-[9rem] flex-1">
                <DrawerField label="Vị trí lắp đặt">
                  <span data-testid="asset-location">{locationChain.length > 0 ? locationChain.join(' › ') : 'Chưa có vị trí'}</span>
                </DrawerField>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Các tab con của chi tiết: cùng kiểu với tab của Kho hàng */}
      <div className="flex flex-none flex-wrap gap-0.5 border-b border-slate-200 px-3 py-2" role="tablist" aria-label="Thông tin thiết bị">
        {SUB_TABS.map((tab) => {
          const isActive = activeSubTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={cn(
                'inline-flex h-9 cursor-pointer items-center whitespace-nowrap rounded-md border-0 px-2 text-sm font-medium transition-colors',
                isActive ? 'bg-primary font-semibold text-primary-foreground' : 'bg-transparent text-slate-600 hover:bg-slate-100 hover:text-slate-900',
              )}
              onClick={() => setActiveSubTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4" role="tabpanel">
      {/* ========================================================================= */}
      {/* TAB 1: TỔNG QUAN THAM SỐ                                                  */}
      {/* ========================================================================= */}
      {activeSubTab === 'overview' ? (
        <div className="grid gap-4">
          {/* Technical Specs Card */}
          <section className={CARD}>
            <div className={CARD_HEAD}>
              <h3>Thông số kỹ thuật &amp; Đặc tính danh định</h3>
              {editing !== 'specs' && canWriteAssets ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={openSpecs}
                >
                  {specs.length === 0 ? 'Khai báo' : 'Chỉnh sửa'}
                </Button>
              ) : null}
            </div>

            {editing === 'specs' ? (
              <div className={EDIT_BOX}>
                <div className={EDIT_HEAD}>
                  <span className={EDIT_BADGE}>Chế độ chỉnh sửa thông số</span>
                </div>

                <TableWrap className="rounded-md border border-slate-200 bg-white">
                  <Table className="table-fixed">
                    <TableHead>
                      <TableRow>
                        <TableHeaderCell className="w-[46%] py-2 px-2.5">Tên thông số / Thuộc tính</TableHeaderCell>
                        <TableHeaderCell className="w-[46%] py-2 px-2.5">Giá trị danh định</TableHeaderCell>
                        <TableHeaderCell className="w-[8%] text-center py-2 px-1.5">Xoá</TableHeaderCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {specRows.map((row, index) => (
                        <TableRow key={index}>
                          <TableCell className="py-1.5 px-2">
                            <Input
                                                            placeholder="VD: Điện áp định mức, Công suất…"
                              value={row.key}
                              onChange={(event) =>
                                setSpecRows((rows) =>
                                  rows.map((item, position) =>
                                    position === index ? { ...item, key: event.target.value } : item,
                                  ),
                                )
                              }
                            />
                          </TableCell>
                          <TableCell className="py-1.5 px-2">
                            <Input
                                                            placeholder="VD: 110kV, 40MVA, 50Hz…"
                              value={row.value}
                              onChange={(event) =>
                                setSpecRows((rows) =>
                                  rows.map((item, position) =>
                                    position === index ? { ...item, value: event.target.value } : item,
                                  ),
                                )
                              }
                            />
                          </TableCell>
                          <TableCell className="text-center py-1.5 px-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="icon-sm"
                              className="border-red-100 text-red-600 hover:border-red-300 hover:bg-red-100 hover:text-red-600"
                              onClick={() => setSpecRows((rows) => rows.filter((_, p) => p !== index))}
                              title="Xoá dòng thông số này"
                              aria-label="Xoá dòng"
                            >
                              <X size={14} />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                      {specRows.length === 0 ? (
                        <TableRow className="hover:bg-transparent">
                          <TableCell colSpan={3} className="p-5 text-center text-sm text-slate-500">
                            Chưa có thông số nào. Nhấn <strong>+ Thêm thông số mới</strong> để bắt đầu khai báo.
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </TableBody>
                  </Table>
                </TableWrap>

                <div className={EDIT_ACTIONS}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="border-dashed border-blue-500 text-blue-600 hover:border-solid hover:bg-blue-50 hover:text-blue-600"
                    onClick={() => setSpecRows((rows) => [...rows, { key: '', value: '' }])}
                  >
                    + Thêm thông số mới
                  </Button>

                  <div className="flex items-center gap-[0.6rem]">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setEditing(undefined)}
                      disabled={saving}
                    >
                      Hủy bỏ
                    </Button>
                    <Button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        save({
                          specs: Object.fromEntries(
                            specRows
                              .filter((row) => row.key.trim())
                              .map((row) => [row.key.trim(), row.value]),
                          ),
                        })
                      }
                    >
                      {saving ? 'Đang lưu…' : 'Lưu thông số'}
                    </Button>
                  </div>
                </div>
              </div>
            ) : specs.length === 0 ? (
              <p className="m-0 py-4 text-center text-sm text-slate-500">Chưa nhập thông số kỹ thuật</p>
            ) : (
              <div className="grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2">
                {specs.map(([key, value]) => (
                  <DrawerField key={key} label={key}>
                    {String(value)}
                  </DrawerField>
                ))}
              </div>
            )}
          </section>

          {/* Định danh: mã QR, hãng, serial, năm sản xuất (vị trí lắp đặt nằm ở đầu chi tiết) */}
          <section className={CARD}>
            <div className={CARD_HEAD}>
              <h3>Định danh số</h3>
            </div>
            <div className="grid gap-4">
              <div className="flex items-center gap-3">
                <div className="grid size-12 shrink-0 place-items-center rounded-lg border border-slate-200 bg-white text-slate-500">
                  <QrCode size={24} aria-hidden="true" />
                </div>
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm font-semibold text-slate-800">Mã phản hồi nhanh (QR Code)</span>
                  {asset.qrCode ? (
                    <span className="text-xs text-slate-500">Mã quét: {asset.qrCode}</span>
                  ) : (
                    <span className="text-xs text-slate-500">Chưa có mã QR</span>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-3">
                <DrawerField label="Hãng sản xuất">{asset.manufacturer?.trim() || '—'}</DrawerField>
                <DrawerField label="Số serial">{asset.serialNumber?.trim() || '—'}</DrawerField>
                <DrawerField label="Năm sản xuất">{asset.manufactureYear ?? '—'}</DrawerField>
              </div>
            </div>
          </section>
        </div>
      ) : null}

      {/* ========================================================================= */}
      {/* TAB: CẤU TRÚC (cây phần tử, vật tư lắp đặt, phụ tùng bên dưới)             */}
      {/* ========================================================================= */}
      {activeSubTab === 'structure' ? (
        <AssetStructurePanel asset={asset} assets={assets} installed={installed} onHandByCode={onHandByCode} onSelectAsset={onSelectAsset} />
      ) : null}

      {/* ========================================================================= */}
      {/* TAB 2: TÀI LIỆU                                                           */}
      {/* ========================================================================= */}
      {activeSubTab === 'documents' ? (
        <AssetDocumentPanel assetCode={asset.code} busy={busy} />
      ) : null}

      {/* ========================================================================= */}
      {/* TAB 3: LỊCH SỬ VẬN HÀNH - SỰ CỐ                                           */}
      {/* ========================================================================= */}
      {activeSubTab === 'history' ? (
        <div className="grid gap-4">
          {/* Chế độ vận hành: Độc lập hay Tích hợp Bảo trì */}
          <div
            className={cn(
              'flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg border px-4 py-2.5',
              hasMaintenanceModule ? 'border-green-200 bg-green-50' : 'border-slate-200 bg-slate-50',
            )}
          >
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center">
                {hasMaintenanceModule ? <Link2 size={16} color="#166534" /> : <Folder size={16} color="#475569" />}
              </span>
              <span className={cn('text-sm font-semibold', hasMaintenanceModule ? 'text-green-800' : 'text-slate-600')}>
                {hasMaintenanceModule
                  ? 'Chế độ Tích hợp CMMS: Tự động đồng bộ với module Bảo trì thiết bị'
                  : 'Chế độ Độc lập (Standalone AMM): Quản lý nhật ký vận hành & sự cố nội bộ tài sản'}
              </span>
              {isSyncingHistory ? (
                <span className="text-xs text-slate-500 italic">(Đang đồng bộ…)</span>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs text-slate-500">
                Tổng cộng: <strong>{computedStats.totalCount}</strong> bản ghi (
                <strong className={computedStats.incidentCount > 0 ? 'text-red-600' : 'text-green-600'}>
                  {computedStats.incidentCount}
                </strong>{' '}
                sự cố)
              </span>
            </div>
          </div>

          {/* Chỉ số tính tự động từ dữ liệu thật: nhãn nhỏ phía trên, số lớn, chú thích phía dưới */}
          <div className="grid grid-cols-2 gap-3 min-[1500px]:grid-cols-4">
            {[
              { label: 'Giờ chạy tích luỹ', value: `${computedStats.meterHours} giờ`, hint: 'Theo công tơ giờ máy', tone: 'text-blue-700' },
              { label: 'Tỷ lệ sẵn sàng', value: computedStats.availabilityRate, hint: 'Availability', tone: 'text-emerald-700' },
              { label: 'Chỉ số MTBF', value: computedStats.mtbf, hint: 'Thời gian giữa hai sự cố', tone: 'text-slate-900' },
              { label: 'Chỉ số MTTR', value: computedStats.mttr, hint: 'Thời gian sửa trung bình', tone: 'text-slate-900' },
            ].map((stat) => (
              <div key={stat.label} className="flex min-w-0 flex-col gap-1 rounded-xl border border-slate-200 bg-white p-3 shadow-sm">
                <div className="text-xs font-bold text-slate-500">{stat.label}</div>
                <div className={cn('break-words text-xl font-bold tabular-nums', stat.tone)}>{stat.value}</div>
                <div className="text-xs text-slate-500">{stat.hint}</div>
              </div>
            ))}
          </div>

          {/* Timeline Card */}
          <section className={CARD}>
            <div className={CARD_HEAD}>
              <div>
                <h3>Nhật ký vận hành, bảo dưỡng &amp; Lịch sử sự cố</h3>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsIncidentOpen(true)}
                disabled={!canManage}
              >
                <span>+</span> Ghi nhận sự cố
              </Button>
            </div>

            <div className="mt-4 pl-2">
              {mergedTimeline.length === 0 ? (
                <div className="py-8 px-0 text-center text-slate-500 text-sm">
                  Chưa có nhật ký vận hành nào.
                </div>
              ) : (
                mergedTimeline.map((item) => (
                  <div
                    key={item.id}
                    className="relative border-l-2 border-slate-200 pb-5 pl-6 last:border-l-transparent last:pb-0"
                  >
                    <span className="absolute top-1 -left-[0.41rem] size-3 rounded-full border-2 border-white bg-blue-600 shadow-[0_0_0_2px_#bfdbfe]" />
                    <div className="flex items-center gap-2 mb-1 flex-wrap">
                      <span className="text-sm font-bold text-blue-700">
                        {item.date}
                      </span>
                      <strong className="text-sm">{item.title}</strong>

                      {/* Tag phân loại sự kiện */}
                      <span
                        className={cn(
                          PILL,
                          item.badgeType === 'success'
                            ? PILL_TONE.success
                            : item.badgeType === 'warn'
                              ? PILL_TONE.warn
                              : item.badgeType === 'danger'
                                ? PILL_TONE.danger
                                : PILL_TONE.info,
                          'px-2 py-0.5',
                        )}
                      >
                        {item.badge}
                      </span>

                      {/* Tag nguồn gốc dữ liệu */}
                      <span className={cn(PILL, 'px-2 py-0.5', item.source === 'maintenance_module' ? PILL_TONE.info : 'border-slate-200 bg-slate-50 text-slate-600')}>
                        {item.source === 'maintenance_module' ? 'Lệnh Bảo trì CMMS' : 'Nhật ký nội bộ'}
                      </span>

                      {/* Mã phiếu liên kết (nếu có): chữ mono, không nền màu */}
                      {item.code ? <span className="font-mono text-xs text-slate-500">{item.code}</span> : null}
                    </div>
                    <p className="mt-0 mx-0 mb-1.5 text-sm text-slate-600">
                      {item.desc}
                    </p>
                    <small className="text-slate-500 text-xs">
                      Người phụ trách / Thực hiện: <strong>{item.actor}</strong>
                    </small>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      ) : null}

      {/* ========================================================================= */}
      {/* TAB 4: PHỤ TÙNG (BOM)                                                     */}
      {/* ========================================================================= */}
      {activeSubTab === 'bom' ? (
        <SparePartPanel
          assetCode={asset.code}
          materials={materials ?? []}
          childMaterials={childMaterials}
          onHandByCode={onHandByCode}
          availableByCode={availableByCode}
          busy={busy}
        />
      ) : null}

      {/* ========================================================================= */}
      {/* TAB 5: KẾ HOẠCH BẢO TRÌ                                                   */}
      {/* ========================================================================= */}
      {activeSubTab === 'maintenance-plan' ? (
        <div className="grid gap-4">
          {/* Preventive Maintenance Plans */}
          <section className={CARD}>
            <div className={CARD_HEAD}>
              <div>
                <h3>Kế hoạch Bảo dưỡng Phòng ngừa Định kỳ (PM Schedules)</h3>
              </div>
            </div>

            <div className="grid gap-3 mt-3">
              {maintenancePlans.length === 0 ? (
                <p className="m-0 py-4 text-center text-sm text-slate-500">
                  Chưa có kế hoạch bảo dưỡng định kỳ nào cho thiết bị này.
                </p>
              ) : (
                maintenancePlans.map((plan) => (
                  <div key={plan.id} className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <div className="flex justify-between items-center mb-2">
                      <div>
                        <strong className="text-sm text-slate-900">{plan.title}</strong>
                        {plan.code ? (
                          <span className="ml-2 font-mono text-xs text-slate-500">({plan.code})</span>
                        ) : null}
                      </div>
                      <span className={cn(PILL, PILL_TONE.info)}>
                        {MAINTENANCE_STATUS_LABEL[plan.status] ?? plan.status}
                      </span>
                    </div>
                    {plan.description ? (
                      <p className="mt-1.5 mx-0 mb-2.5 text-sm text-slate-600">{plan.description}</p>
                    ) : null}
                    <div className="text-xs text-slate-500">
                      Hạn thực hiện: <strong>{plan.dueAt ? formatDate(plan.dueAt) : '—'}</strong>
                      {plan.assigneeName ? (
                        <>
                          {' '}· Người thực hiện: <strong>{plan.assigneeName}</strong>
                        </>
                      ) : null}
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>

          {/* Default Task Template */}
          <section className={CARD}>
            <div className={CARD_HEAD}>
              <div>
                <h3>Đầu việc bảo trì mặc định (Procedure Task Template)</h3>
              </div>
              {editing !== 'tasks' && canWriteAssets ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={openTasks}
                >
                  {taskTemplate.length === 0 ? '+ Khai báo' : 'Chỉnh sửa'}
                </Button>
              ) : null}
            </div>

            {editing === 'tasks' ? (
              <div className={EDIT_BOX}>
                <div className={EDIT_HEAD}>
                  <span className={EDIT_BADGE}>Chế độ chỉnh sửa đầu việc quy trình</span>
                </div>

                <TableWrap className="rounded-md border border-slate-200 bg-white">
                  <Table className="table-fixed">
                    <TableHead>
                      <TableRow>
                        <TableHeaderCell className="w-[18%] py-2 px-2.5">Mã bước</TableHeaderCell>
                        <TableHeaderCell className="w-[54%] py-2 px-2.5">Tên đầu việc bảo trì</TableHeaderCell>
                        <TableHeaderCell className="w-[20%] py-2 px-2.5 text-right">Thời lượng (phút)</TableHeaderCell>
                        <TableHeaderCell className="w-[8%] text-center py-2 px-1.5">Xoá</TableHeaderCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {taskRows.map((task, index) => (
                        <TableRow key={index}>
                          <TableCell className="py-1.5 px-2">
                            <Input
                                                            placeholder="Mã (T1, T2…)"
                              value={task.key}
                              onChange={(event) =>
                                setTaskRows((rows) =>
                                  rows.map((item, position) =>
                                    position === index ? { ...item, key: event.target.value } : item,
                                  ),
                                )
                              }
                            />
                          </TableCell>
                          <TableCell className="py-1.5 px-2">
                            <Input
                                                            placeholder="Mô tả công việc bảo trì chi tiết…"
                              value={task.name}
                              onChange={(event) =>
                                setTaskRows((rows) =>
                                  rows.map((item, position) =>
                                    position === index ? { ...item, name: event.target.value } : item,
                                  ),
                                )
                              }
                            />
                          </TableCell>
                          <TableCell className="py-1.5 px-2">
                            <VnNumberInput
                              className="h-9 w-full min-w-0 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-right text-sm tabular-nums outline-none placeholder:text-slate-400 focus-visible:border-blue-600 focus-visible:ring-2 focus-visible:ring-blue-100"
                              placeholder="Phút"
                              maxDecimals={0}
                              value={task.durationMinutes ? String(task.durationMinutes) : ''}
                              onChange={(canonical) =>
                                setTaskRows((rows) =>
                                  rows.map((item, position) =>
                                    position === index ? { ...item, durationMinutes: Number(canonical) || 0 } : item,
                                  ),
                                )
                              }
                            />
                          </TableCell>
                          <TableCell className="text-center py-1.5 px-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="icon-sm"
                              className="border-red-100 text-red-600 hover:border-red-300 hover:bg-red-100 hover:text-red-600"
                              onClick={() => setTaskRows((rows) => rows.filter((_, p) => p !== index))}
                              title="Xoá đầu việc này"
                              aria-label="Xoá dòng"
                            >
                              <X size={14} />
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                      {taskRows.length === 0 ? (
                        <TableRow className="hover:bg-transparent">
                          <TableCell colSpan={4} className="p-5 text-center text-sm text-slate-500">
                            Chưa có đầu việc nào. Nhấn <strong>+ Thêm đầu việc</strong> để bắt đầu thiết lập quy trình.
                          </TableCell>
                        </TableRow>
                      ) : null}
                    </TableBody>
                  </Table>
                </TableWrap>

                <div className={EDIT_ACTIONS}>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="border-dashed border-blue-500 text-blue-600 hover:border-solid hover:bg-blue-50 hover:text-blue-600"
                    onClick={() =>
                      setTaskRows((rows) => [
                        ...rows,
                        { key: `T${rows.length + 1}`, name: '', durationMinutes: 30 },
                      ])
                    }
                  >
                    + Thêm đầu việc
                  </Button>

                  <div className="flex items-center gap-[0.6rem]">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => setEditing(undefined)}
                      disabled={saving}
                    >
                      Hủy bỏ
                    </Button>
                    <Button
                      type="button"
                      disabled={saving}
                      onClick={() =>
                        save({
                          taskTemplate: taskRows
                            .filter((row) => row.name.trim())
                            .map((row) => ({
                              key: row.key.trim() || `T${taskRows.indexOf(row) + 1}`,
                              name: row.name.trim(),
                              durationMinutes: row.durationMinutes || undefined,
                            })),
                        })
                      }
                    >
                      {saving ? 'Đang lưu…' : 'Lưu đầu việc'}
                    </Button>
                  </div>
                </div>
              </div>
            ) : taskTemplate.length === 0 ? (
              <p className="text-slate-500 text-sm m-0">
                Chưa có đầu việc bảo trì mặc định nào được cấu hình.
              </p>
            ) : (
              <div className="grid gap-2">
                {taskTemplate.map((task) => (
                  <div
                    key={task.key}
                    className="flex items-center justify-between py-2 px-3 rounded-md bg-slate-50 text-sm"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold text-slate-600">
                        {task.key}
                      </span>
                      <span>{task.name}</span>
                    </div>
                    <span className="text-xs text-slate-500">
                      {task.durationMinutes ? `${task.durationMinutes} phút` : '—'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      ) : null}

      </div>

      {/* Dialog Ghi nhận sự cố thiết bị */}
      {isIncidentOpen ? (
        <IncidentRecordDialog
          asset={asset}
          onCancel={() => setIsIncidentOpen(false)}
          onSubmit={handleAddIncidentLog}
        />
      ) : null}

      {/* In mã QR thật: nội dung là chính mã thiết bị; dùng chung hộp thoại in của Kho. */}
      {showQrModal ? (
        <PrintQrDialog
          items={[{ code: asset.code, name: asset.name, unit: asset.unit }]}
          onClose={() => setShowQrModal(false)}
        />
      ) : null}
    </div>
  );
}
