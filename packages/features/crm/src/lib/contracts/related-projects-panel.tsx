'use client';

import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { ExternalLink, Plus, Unlink } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { CrmDialog, Field } from '../components/crm-ui';
import { useDebounced } from '../components/use-debounced';
import { errorMessage } from '../crm-api';
import local from '../orders/fulfillment.module.scss';
import styles from '../sales.module.scss';
import { Card, DataTable, DateCell, ErrorState, IconAction, TextCell, actionsColumn, type DataColumn } from '../ui';
import {
  usePlacements,
  linkObject,
  listProjectWorkItems,
  placementHref,
  searchProjects,
  unlinkContract,
  type ContractPlacements,
  type CrmLinkKind,
  type ProjectOptionLite,
  type RelatedPlacementLite,
  type WorkItemOptionLite,
} from './related-projects';

/** Tên hồ sơ trong câu xác nhận gỡ ("Hợp đồng không còn hiện ở..."). */
const NOUN: Record<CrmLinkKind, string> = {
  'crm.contract': 'Hợp đồng',
  'crm.customer': 'Khách hàng',
  'crm.opportunity': 'Cơ hội',
  'crm.quote': 'Báo giá',
  'crm.order': 'Đơn hàng',
};

/**
 * Khung "Dự án liên quan" của một hồ sơ Kinh doanh: dự án, công việc đang gắn hồ sơ này; gắn ở đây hay ở dự án đều là một liên
 * kết (bảng `related_objects` của Không gian làm việc, không có bảng mới).
 */
export function RelatedProjectsPanel({
  kind = 'crm.contract',
  contractId,
  placements,
  onReload,
}: {
  kind?: CrmLinkKind;
  /** Id hồ sơ (tên cũ giữ cho hợp đồng). */
  contractId: string;
  placements: ContractPlacements;
  onReload: () => Promise<void>;
}) {
  const [linking, setLinking] = useState(false);
  if (placements.state === 'hidden') return null;
  if (placements.state === 'error') return <ErrorState compact message={placements.message} onRetry={() => void onReload()} />;

  async function unlink(row: RelatedPlacementLite) {
    try {
      await unlinkContract(row.id);
      toast.success('Đã gỡ liên kết.');
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không gỡ được liên kết.'));
    }
    await onReload();
  }

  const columns: DataColumn<RelatedPlacementLite>[] = [
    {
      title: 'Dự án',
      key: 'project',
      width: 280,
      sortValue: (row) => row.projectName,
      render: (_: unknown, row) => <TextCell value={`${row.projectCode} · ${row.projectName}`} />,
    },
    {
      title: 'Công việc',
      key: 'workItem',
      width: 280,
      sortValue: (row) => row.entityLabel ?? '',
      render: (_: unknown, row) => <TextCell value={row.entityType === 'work_item' ? row.entityLabel ?? 'Công việc' : 'Cả dự án'} />,
    },
    { title: 'Người gắn', dataIndex: 'createdByName', width: 180, render: (value: string | undefined) => <TextCell value={value ?? ''} /> },
    { title: 'Ngày gắn', dataIndex: 'createdAt', width: 130, render: (value: string) => <DateCell value={value} /> },
    actionsColumn<RelatedPlacementLite>(
      (row) => (
        <>
          <IconAction
            label={row.entityType === 'work_item' ? 'Mở công việc' : 'Mở dự án'}
            icon={<ExternalLink size={15} />}
            onClick={() => window.open(placementHref(row), '_blank', 'noopener')}
          />
          {row.canRemove ? (
            <IconAction
              label="Gỡ liên kết"
              icon={<Unlink size={15} />}
              danger
              confirm={{
                title: 'Gỡ liên kết này?',
                description: `${NOUN[kind]} không còn hiện ở ${row.projectCode}. ${NOUN[kind]} và dự án không bị xoá.`,
                okText: 'Gỡ liên kết',
                onConfirm: () => unlink(row),
              }}
            />
          ) : null}
        </>
      ),
      96,
    ),
  ];

  return (
    <Card flush aria-label="Liên quan">
      <div className={local.tableTools}>
        <span className={local.toolsNote}>Chỉ hiện dự án bạn tham gia.</span>
        <span className={local.tableToolsEnd}>
          <button type="button" className={styles.buttonGhost} onClick={() => setLinking(true)}>
            <Plus size={14} /> Gắn dự án, công việc
          </button>
        </span>
      </div>
      <DataTable<RelatedPlacementLite>
        tableId="crm.contract.related-projects"
        aria-label="Bảng dự án, công việc liên quan"
        rowKey="id"
        columns={columns}
        rows={placements.items}
        clientSort
        noun="liên kết"
        empty={{ title: 'Chưa gắn dự án hay công việc nào' }}
      />
      {linking ? (
        <LinkDialog
          kind={kind}
          contractId={contractId}
          onClose={() => setLinking(false)}
          onLinked={() => {
            setLinking(false);
            toast.success('Đã gắn liên kết.');
            void onReload();
          }}
        />
      ) : null}
    </Card>
  );
}

/** Khung tự tải liên kết (cho màn không có sẵn hook), không hiện gì khi người xem không dùng được Dự án. */
export function RelatedProjectsSection({
  kind,
  objectId,
  frame,
}: {
  kind: CrmLinkKind;
  objectId: string;
  /** Khung bao (tiêu đề...) chỉ vẽ khi có khung liên kết. */
  frame?: (panel: ReactNode) => ReactNode;
}) {
  const { placements, reload } = usePlacements(kind, objectId);
  if (placements.state === 'hidden') return null;
  const panel = <RelatedProjectsPanel kind={kind} contractId={objectId} placements={placements} onReload={reload} />;
  return <>{frame ? frame(panel) : panel}</>;
}

function LinkDialog({ kind, contractId, onClose, onLinked }: { kind: CrmLinkKind; contractId: string; onClose: () => void; onLinked: () => void }) {
  const [projects, setProjects] = useState<readonly ProjectOptionLite[]>([]);
  const [project, setProject] = useState<ProjectOptionLite>();
  const [workItems, setWorkItems] = useState<readonly WorkItemOptionLite[]>([]);
  const [workItemId, setWorkItemId] = useState('');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const query = useDebounced(search.trim(), 300);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    searchProjects(query)
      .then((items) => {
        if (!cancelled) setProjects(items);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause, 'Không tải được danh sách dự án.'));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [query]);

  const projectId = project?.id;
  useEffect(() => {
    setWorkItems([]);
    setWorkItemId('');
    if (!projectId) return undefined;
    let cancelled = false;
    listProjectWorkItems(projectId)
      .then((items) => {
        if (!cancelled) setWorkItems(items);
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause, 'Không tải được công việc của dự án.'));
      });
    return () => {
      cancelled = true;
    };
  }, [projectId]);

  async function save() {
    if (!project) return setError('Vui lòng chọn dự án.');
    setSaving(true);
    setError(undefined);
    try {
      await linkObject(kind, contractId, { projectId: project.id, workItemId: workItemId || undefined });
      onLinked();
    } catch (cause) {
      setError(errorMessage(cause, 'Không gắn được liên kết.'));
      setSaving(false);
    }
  }

  // Dự án đã chọn có thể không nằm trong kết quả tìm mới: giữ lại để ô chọn còn hiện tên.
  const shown = project && !projects.some((item) => item.id === project.id) ? [project, ...projects] : projects;
  return (
    <CrmDialog open title="Gắn dự án, công việc" submitLabel="Gắn" submitting={saving} dirty={Boolean(project)} error={error} onClose={onClose} onSubmit={() => void save()}>
      <Field label="Dự án" required>
        <SearchableSelect
          options={shown.map((item) => ({ value: item.id, label: `${item.code} · ${item.name}` }))}
          value={project?.id ?? ''}
          placeholder="Chọn dự án"
          searchPlaceholder="Tìm theo mã, tên dự án…"
          emptyText={loading ? 'Đang tìm…' : 'Không có dự án nào khớp.'}
          onSearchChange={setSearch}
          onChange={(next) => setProject(shown.find((item) => item.id === next))}
        />
      </Field>
      <Field label="Công việc" hint="Bỏ trống: gắn vào cả dự án">
        <SearchableSelect
          options={workItems.map((item) => ({ value: item.id, label: `${item.code} · ${item.title}` }))}
          value={workItemId}
          placeholder={project ? 'Cả dự án' : 'Chọn dự án trước'}
          disabled={!project}
          clearable
          onChange={setWorkItemId}
        />
      </Field>
    </CrmDialog>
  );
}
