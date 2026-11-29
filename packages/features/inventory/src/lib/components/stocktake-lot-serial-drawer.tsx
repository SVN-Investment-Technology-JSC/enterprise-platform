'use client';

import type { StocktakeLotAllocation, StocktakeSerialAllocation } from '@enterprise-platform/contracts-inventory';
import { VnNumberInput, formatDate } from '@enterprise-platform/shared-ui';
import { useState } from 'react';
import { X, Plus, Trash2, Layers, QrCode } from 'lucide-react';
import { Button, Input } from '../ui';
import { cn } from '../ui/cn';
import { DataTable, type DataColumn } from '../ui/data-table';
import { ENTRY_NUMBER_INPUT_CLASS, EntryCell, EntryRow, EntryTable, type EntryColumn } from '../ui/entry-table';

type SerialRow = StocktakeSerialAllocation & { readonly index: number };

export interface StocktakeLotSerialDrawerProps {
  materialCode: string;
  materialName: string;
  unit: string;
  systemQuantity: number;
  actualQuantity?: number;
  isSerialized?: boolean;
  isLotTracked?: boolean;
  lotAllocations?: readonly StocktakeLotAllocation[];
  serialAllocations?: readonly StocktakeSerialAllocation[];
  readOnly?: boolean;
  onClose: () => void;
  onSave: (data: {
    actualQuantity: number;
    lotAllocations?: StocktakeLotAllocation[];
    serialAllocations?: StocktakeSerialAllocation[];
  }) => void;
}

export function StocktakeLotSerialDrawer({
  materialCode,
  materialName,
  unit,
  systemQuantity,
  actualQuantity,
  isSerialized,
  isLotTracked,
  lotAllocations = [],
  serialAllocations = [],
  readOnly = false,
  onClose,
  onSave,
}: StocktakeLotSerialDrawerProps) {
  // Quản lý tab bên trong drawer nếu vừa theo dõi lô vừa có sê-ri
  const [tab, setTab] = useState<'lots' | 'serials'>(isLotTracked ? 'lots' : 'serials');

  // Local state cho Lô
  const [lots, setLots] = useState<StocktakeLotAllocation[]>(() => {
    if (lotAllocations.length > 0) return [...lotAllocations];
    return [
      {
        lotNumber: 'LOT-2026-Q1',
        systemQty: systemQuantity,
        actualQty: actualQuantity ?? systemQuantity,
        expiryDate: '2027-12-31',
      },
    ];
  });

  // Local state cho Sê-ri
  const [serials, setSerials] = useState<StocktakeSerialAllocation[]>(() => {
    if (serialAllocations.length > 0) return [...serialAllocations];
    // Giả lập danh sách sê-ri từ số tồn sổ sách
    const initialSerials: StocktakeSerialAllocation[] = [];
    const count = Math.min(Math.max(systemQuantity, 1), 10);
    for (let i = 1; i <= count; i++) {
      initialSerials.push({
        serialNumber: `SN-${materialCode}-${String(i).padStart(4, '0')}`,
        status: 'FOUND',
      });
    }
    return initialSerials;
  });

  const [newSerialInput, setNewSerialInput] = useState('');
  const [newLotNumber, setNewLotNumber] = useState('');
  const [newLotQty, setNewLotQty] = useState<number>(0);

  // Tính tổng thực đếm từ Lô hoặc Sê-ri
  const totalLotActual = lots.reduce((sum, l) => sum + (Number(l.actualQty) || 0), 0);
  const totalFoundSerials = serials.filter((s) => s.status === 'FOUND' || s.status === 'EXTRA').length;

  const handleAddLot = () => {
    if (!newLotNumber.trim() || newLotQty <= 0) return;
    setLots((prev) => [
      ...prev,
      {
        lotNumber: newLotNumber.trim().toUpperCase(),
        systemQty: 0,
        actualQty: newLotQty,
      },
    ]);
    setNewLotNumber('');
    setNewLotQty(0);
  };

  const handleAddSerial = () => {
    if (!newSerialInput.trim()) return;
    const sn = newSerialInput.trim().toUpperCase();
    if (serials.some((s) => s.serialNumber === sn)) return;
    setSerials((prev) => [
      ...prev,
      {
        serialNumber: sn,
        status: 'EXTRA', // Quét thêm được ngoài danh sách sổ sách
      },
    ]);
    setNewSerialInput('');
  };

  const handleApply = () => {
    if (isLotTracked) {
      onSave({
        actualQuantity: totalLotActual,
        lotAllocations: lots,
        serialAllocations: isSerialized ? serials : undefined,
      });
    } else if (isSerialized) {
      onSave({
        actualQuantity: totalFoundSerials,
        serialAllocations: serials,
      });
    }
    onClose();
  };

  const lotColumns: EntryColumn[] = [
    { key: 'lot', header: 'Số lô', width: 150 },
    { key: 'system', header: 'Tồn sổ', width: 90, align: 'right' },
    { key: 'actual', header: 'Thực đếm', width: 116, align: 'right' },
    { key: 'difference', header: 'Lệch', width: 80, align: 'right' },
    { key: 'unit', header: 'ĐVT', width: 68 },
    ...(!readOnly ? [{ key: 'actions', header: 'Thao tác', width: 100, align: 'right' as const }] : []),
  ];

  const serialColumns: DataColumn<SerialRow>[] = [
    { key: 'serial', header: 'Số sê-ri', width: 240, minWidth: 140, sortValue: (serial) => serial.serialNumber, render: (serial) => <span className="break-all font-mono text-sm text-slate-800">{serial.serialNumber}</span> },
    {
      key: 'status',
      header: 'Đối soát',
      width: 150,
      minWidth: 110,
      sortValue: (serial) => serial.status,
      render: (serial) =>
        serial.status === 'EXTRA' ? (
          <span className="rounded bg-blue-100 px-1.5 py-px text-xs font-semibold text-blue-700">Phát hiện thừa</span>
        ) : serial.status === 'MISSING' ? (
          <span className="rounded bg-red-100 px-1.5 py-px text-xs font-semibold text-red-700">Không tìm thấy</span>
        ) : (
          <span className="rounded bg-green-100 px-1.5 py-px text-xs font-semibold text-green-700">Khớp sổ sách</span>
        ),
    },
    ...(!readOnly
      ? [
          {
            key: 'actions',
            header: 'Thao tác',
            width: 160,
            minWidth: 130,
            align: 'right' as const,
            sortValue: false as const,
            render: (serial: SerialRow) => (
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setSerials((prev) =>
                      prev.map((item, i) => (i === serial.index ? { ...item, status: item.status === 'FOUND' ? 'MISSING' : 'FOUND' } : item)),
                    );
                  }}
                >
                  {serial.status === 'FOUND' ? 'Báo mất' : 'Đã tìm thấy'}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  onClick={() => setSerials((prev) => prev.filter((_, i) => i !== serial.index))}
                  className="text-slate-400"
                  title="Xóa sê-ri này"
                  aria-label={`Xóa sê-ri ${serial.serialNumber}`}
                >
                  <Trash2 size={13} />
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div
      className="fixed inset-0 z-[1050] flex justify-end bg-black/45 backdrop-blur-[4px]"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex h-full w-[640px] max-w-[100vw] flex-col bg-white shadow-[-4px_0_20px_rgba(0,0,0,0.15)]">
        {/* Header Drawer */}
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm font-semibold text-slate-800">{materialCode}</span>
              <h3 className="m-0 text-base font-bold text-slate-900">
                Đối soát chi tiết {isLotTracked && isSerialized ? 'Lô & Sê-ri' : isLotTracked ? 'Theo Lô hàng' : 'Cá thể Sê-ri'}
              </h3>
            </div>
            <p className="mb-0 mt-[3px] text-sm text-slate-500">
              {materialName} · Sổ sách: <strong>{systemQuantity} {unit}</strong>
            </p>
          </div>
          <Button type="button" variant="ghost" size="icon" onClick={onClose} className="text-slate-500">
            <X size={18} />
          </Button>
        </div>

        {/* Sub-Tabs nếu cả 2 */}
        {isLotTracked && isSerialized ? (
          <div className="flex border-b border-slate-200 bg-white px-5">
            <button
              type="button"
              onClick={() => setTab('lots')}
              className={cn(
                'cursor-pointer border-0 border-b-2 bg-transparent px-[14px] py-2 text-sm font-medium',
                tab === 'lots' ? 'border-blue-600 font-semibold text-blue-600' : 'border-transparent text-slate-500',
              )}
            >
              Kiểm đếm theo Lô ({lots.length})
            </button>
            <button
              type="button"
              onClick={() => setTab('serials')}
              className={cn(
                'cursor-pointer border-0 border-b-2 bg-transparent px-[14px] py-2 text-sm font-medium',
                tab === 'serials' ? 'border-blue-600 font-semibold text-blue-600' : 'border-transparent text-slate-500',
              )}
            >
              Quét mã Sê-ri ({serials.length})
            </button>
          </div>
        ) : null}

        {/* Drawer Body Scrollable */}
        <div className="flex-1 overflow-y-auto p-5">
          {/* TAB LÔ */}
          {tab === 'lots' && isLotTracked ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between rounded-md border border-green-200 bg-green-50 px-[14px] py-3">
                <div>
                  <span className="text-sm text-green-800">Tổng thực đếm các Lô:</span>
                  <div className="text-xl font-extrabold text-green-700">
                    {totalLotActual} {unit}
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-sm text-green-800">Chênh lệch sổ sách:</span>
                  <div
                    className={cn(
                      'text-base font-bold',
                      totalLotActual === systemQuantity
                        ? 'text-green-700'
                        : totalLotActual > systemQuantity
                          ? 'text-blue-600'
                          : 'text-red-600',
                    )}
                  >
                    {totalLotActual - systemQuantity > 0 ? `+${totalLotActual - systemQuantity}` : totalLotActual - systemQuantity} {unit}
                  </div>
                </div>
              </div>

              {!readOnly ? (
                <div className="flex gap-2 rounded-md border border-slate-200 bg-slate-50 p-[10px]">
                  <Input
                    type="text"
                    placeholder="Mã số Lô mới..."
                    value={newLotNumber}
                    onChange={(e) => setNewLotNumber(e.target.value)}
                    className="h-8 flex-[2] text-sm"
                  />
                  <VnNumberInput
                    maxDecimals={3}
                    aria-label="Số lượng thực đếm của lô mới"
                    placeholder="SL thực đếm"
                    value={newLotQty ? String(newLotQty) : ''}
                    onChange={(value) => setNewLotQty(Number(value) || 0)}
                    className={cn(ENTRY_NUMBER_INPUT_CLASS, 'flex-1')}
                    style={{ textAlign: 'right' }}
                  />
                  <Button type="button" onClick={handleAddLot} className="text-sm font-semibold">
                    <Plus size={14} /> Thêm Lô
                  </Button>
                </div>
              ) : null}

              <EntryTable aria-label="Số lượng thực đếm theo lô" columns={lotColumns}>
                {lots.map((lot, idx) => {
                  const diff = (Number(lot.actualQty) || 0) - (Number(lot.systemQty) || 0);
                  return (
                    <EntryRow key={idx}>
                      <EntryCell>
                        <div className="flex items-center gap-1.5 font-medium">
                          <Layers size={13} color="#64748b" className="shrink-0" />
                          <span className="break-all">{lot.lotNumber}</span>
                        </div>
                        {lot.expiryDate ? <span className="text-xs text-slate-500">HSD: {formatDate(lot.expiryDate)}</span> : null}
                      </EntryCell>
                      <EntryCell align="right" className="tabular-nums">{lot.systemQty}</EntryCell>
                      <EntryCell align="right">
                        {readOnly ? (
                          <span className="font-semibold tabular-nums">{lot.actualQty}</span>
                        ) : (
                          <VnNumberInput
                            maxDecimals={3}
                            aria-label={`Thực đếm lô ${lot.lotNumber}`}
                            value={String(lot.actualQty)}
                            onChange={(value) => {
                              const val = Number(value) || 0;
                              setLots((prev) => prev.map((item, i) => (i === idx ? { ...item, actualQty: val } : item)));
                            }}
                            className={ENTRY_NUMBER_INPUT_CLASS}
                            style={{ textAlign: 'right' }}
                          />
                        )}
                      </EntryCell>
                      <EntryCell align="right" className={cn('font-semibold tabular-nums', diff === 0 ? 'text-emerald-700' : diff > 0 ? 'text-blue-700' : 'text-red-700')}>
                        {diff > 0 ? `+${diff}` : diff}
                      </EntryCell>
                      <EntryCell>{unit}</EntryCell>
                      {!readOnly ? (
                        <EntryCell align="right">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => setLots((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-slate-400"
                            title="Xóa dòng lô này"
                            aria-label={`Xóa lô ${lot.lotNumber}`}
                          >
                            <Trash2 size={13} />
                          </Button>
                        </EntryCell>
                      ) : null}
                    </EntryRow>
                  );
                })}
              </EntryTable>
            </div>
          ) : null}

          {/* TAB SÊ-RI */}
          {(tab === 'serials' || !isLotTracked) && isSerialized ? (
            <div className="flex flex-col gap-4">
              <div className="flex items-center justify-between rounded-md border border-slate-200 bg-slate-50 px-[14px] py-3">
                <div>
                  <span className="text-sm text-slate-500">Tổng sê-ri xác nhận có mặt:</span>
                  <div className="text-xl font-extrabold text-blue-600">
                    {totalFoundSerials} / {serials.length} chiếc
                  </div>
                </div>
                <div className="text-right">
                  <span className="text-sm text-slate-500">So với sổ sách:</span>
                  <div
                    className={cn(
                      'text-base font-bold',
                      totalFoundSerials === systemQuantity ? 'text-green-700' : 'text-red-600',
                    )}
                  >
                    {totalFoundSerials === systemQuantity ? 'Đủ 100%' : `Lệch ${totalFoundSerials - systemQuantity} chiếc`}
                  </div>
                </div>
              </div>

              {!readOnly ? (
                <div className="flex gap-2 rounded-md border border-green-200 bg-green-50 p-[10px]">
                  <Input
                    type="text"
                    placeholder="Quét mã vạch hoặc gõ số Sê-ri..."
                    value={newSerialInput}
                    onChange={(e) => setNewSerialInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleAddSerial();
                    }}
                    className="h-8 flex-1 text-sm"
                  />
                  <Button
                    type="button"
                    onClick={handleAddSerial}
                    className="bg-green-600 text-sm font-semibold text-white hover:bg-green-700"
                  >
                    <QrCode size={14} /> Quét / Thêm
                  </Button>
                </div>
              ) : null}

              <DataTable<SerialRow>
                tableId="inventory.stocktake.serials"
                aria-label="Sê-ri đối soát"
                columns={serialColumns}
                rows={serials.map((serial, index) => ({ ...serial, index }))}
                rowKey={(serial) => serial.serialNumber}
                pagination={{ defaultPageSize: 10 }}
                empty="Chưa có sê-ri nào. Quét hoặc gõ số sê-ri để thêm."
                className="rounded-md border border-slate-200"
              />
            </div>
          ) : null}
        </div>

        {/* Footer Actions */}
        <div className="flex justify-end gap-[10px] border-t border-slate-200 bg-white px-5 py-[14px]">
          <Button type="button" variant="outline" onClick={onClose}>
            Đóng
          </Button>
          {!readOnly ? (
            <Button type="button" onClick={handleApply} className="font-bold">
              Áp dụng số thực đếm ({isLotTracked ? totalLotActual : totalFoundSerials} {unit})
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
