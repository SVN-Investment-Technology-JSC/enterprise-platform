'use client';

import { PROMOTION_KIND_LABELS, type OpportunityPromotion, type PromotionCatalogItem } from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Field } from '../components/crm-ui';
import { addOpportunityPromotion, errorMessage, listOpportunityPromotions, listPromotionCatalog, removeOpportunityPromotion } from '../crm-api';
import { PROMOTION_NOT_DEDUCTED_NOTE, promotionOption, promotionStateLabel, promotionValueLabel, selectableCatalog, todayIso } from '../promotions.model';
import styles from '../sales.module.scss';
import { Card, DataTable, IconAction, PrimaryCell, TextCell, actionsColumn, type DataColumn } from '../ui';
import view from './opportunities.module.scss';

/**
 * Khuyến mãi của dự án: các lựa chọn lấy từ danh mục Cài đặt, báo giá của dự án chọn lại từ tập này. Nút thêm, bỏ
 * chỉ hiện khi `canEdit`; server vẫn kiểm quyền. `onCountChange` báo số khuyến mãi cho số đếm trên tab.
 */
export function OpportunityPromotionsPanel({
  opportunityId,
  canEdit,
  onCountChange,
}: {
  opportunityId: string;
  canEdit: boolean;
  onCountChange?: (count: number) => void;
}) {
  const [items, setItems] = useState<readonly OpportunityPromotion[]>([]);
  const [catalog, setCatalog] = useState<readonly PromotionCatalogItem[]>([]);
  const [catalogId, setCatalogId] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    setLoading(true);
    return listOpportunityPromotions(opportunityId)
      .then((rows) => {
        setItems(rows);
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được khuyến mãi của dự án.')))
      .finally(() => setLoading(false));
  }, [opportunityId]);
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (!canEdit) return;
    // Lỗi tải danh mục chỉ làm trống ô chọn; người dùng vẫn xem được danh sách đã chọn.
    listPromotionCatalog()
      .then(setCatalog)
      .catch(() => setCatalog([]));
  }, [canEdit]);
  useEffect(() => {
    if (!loading) onCountChange?.(items.length);
  }, [items.length, loading, onCountChange]);

  const options = useMemo(() => selectableCatalog(catalog, new Set(items.map((item) => item.catalog.id))).map(promotionOption), [catalog, items]);

  async function add() {
    if (!catalogId) return;
    setBusy(true);
    try {
      setItems(await addOpportunityPromotion(opportunityId, { catalogId, note: note.trim() || null }));
      setCatalogId('');
      setNote('');
      toast.success('Đã thêm khuyến mãi vào dự án.');
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không thêm được khuyến mãi.'));
    } finally {
      setBusy(false);
    }
  }

  const remove = useCallback(
    async (linkId: string) => {
      try {
        setItems(await removeOpportunityPromotion(opportunityId, linkId));
        toast.success('Đã bỏ khuyến mãi khỏi dự án.');
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không bỏ được khuyến mãi.'));
      }
    },
    [opportunityId],
  );

  const today = todayIso();
  const columns = useMemo<DataColumn<OpportunityPromotion>[]>(() => {
    const all: DataColumn<OpportunityPromotion>[] = [
      {
        title: 'Khuyến mãi',
        key: 'name',
        dataIndex: ['catalog', 'name'],
        width: 260,
        render: (_: unknown, row) => <PrimaryCell title={row.catalog.name} sub={row.catalog.code} />,
      },
      {
        title: 'Loại',
        key: 'kind',
        width: 170,
        sortValue: (row) => PROMOTION_KIND_LABELS[row.catalog.kind],
        render: (_: unknown, row) => PROMOTION_KIND_LABELS[row.catalog.kind],
      },
      {
        title: 'Mức giảm',
        key: 'value',
        width: 140,
        sortValue: (row) => row.catalog.value,
        render: (_: unknown, row) => promotionValueLabel(row.catalog),
      },
      {
        title: 'Hiệu lực',
        key: 'state',
        width: 170,
        sortValue: (row) => promotionStateLabel(row.catalog, today),
        render: (_: unknown, row) => promotionStateLabel(row.catalog, today),
      },
      { title: 'Ghi chú', dataIndex: 'note', width: 220, render: (value: string | null) => <TextCell value={value} /> },
    ];
    if (canEdit) {
      all.push(
        actionsColumn<OpportunityPromotion>(
          (row) => (
            <IconAction
              label="Bỏ khuyến mãi"
              danger
              icon={<Trash2 size={15} />}
              confirm={{ title: 'Bỏ khuyến mãi này khỏi dự án?', okText: 'Bỏ', onConfirm: () => remove(row.id) }}
            />
          ),
          64,
        ),
      );
    }
    return all;
  }, [canEdit, today, remove]);

  return (
    <Card flush title="Khuyến mãi của dự án" subtitle={PROMOTION_NOT_DEDUCTED_NOTE} aria-label="Khuyến mãi của dự án">
      <DataTable<OpportunityPromotion>
        tableId="crm.opportunity.promotions"
        aria-label="Bảng khuyến mãi của dự án"
        rowKey="id"
        columns={columns}
        rows={items}
        loading={loading}
        error={error}
        onRetry={() => void reload()}
        clientSort
        noun="khuyến mãi"
        empty={{
          title: 'Dự án chưa có khuyến mãi nào.',
          description: canEdit ? 'Chọn từ danh mục khuyến mãi còn hiệu lực ở ô bên dưới.' : undefined,
        }}
      />
      {canEdit ? (
        <div className={view.inlineForm}>
          <Field label="Khuyến mãi hoặc chính sách chiết khấu">
            <SearchableSelect
              options={options}
              value={catalogId}
              placeholder="Chọn từ danh mục còn hiệu lực"
              emptyText="Không còn mục nào để thêm. Cấu hình danh mục ở Cài đặt."
              onChange={setCatalogId}
            />
          </Field>
          <Field label="Ghi chú">
            <input aria-label="Ghi chú khuyến mãi" className={styles.input} value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} />
          </Field>
          <button type="button" className={styles.buttonPrimary} disabled={!catalogId || busy} onClick={() => void add()}>
            <Plus size={14} /> Thêm khuyến mãi
          </button>
        </div>
      ) : null}
    </Card>
  );
}
