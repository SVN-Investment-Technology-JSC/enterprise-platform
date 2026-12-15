'use client';

import { CRM_LIST_PAGE_SIZE, type OpportunitySummary, type Pipeline } from '@enterprise-platform/contracts-crm';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { List, Plus, SquareKanban, Target } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StatusPill } from '../components/crm-ui';
import { useDebounced } from '../components/use-debounced';
import { usePagedList } from '../components/use-paged-list';
import { listOpportunities } from '../crm-api';
import { useCanWrite, useCrm } from '../crm-context';
import { defaultPipeline, personName, stageFilterOptions, stageTone } from '../sales.model';
import styles from '../sales.module.scss';
import {
  Card,
  DataTable,
  DateCell,
  FilterBar,
  FilterItem,
  MoneyCell,
  NUMERIC_COLUMN,
  PageHeader,
  PersonChip,
  PersonSelect,
  PrimaryCell,
  SearchInput,
  TextCell,
  toSortParam,
  type DataColumn,
  type SortState,
} from '../ui';
import { MyStageTasks } from './my-stage-tasks';
import view from './opportunities.module.scss';
import { OpportunityDetailView } from './opportunity-detail';
import { OpportunityFormDialog } from './opportunity-dialogs';
import { OpportunityKanban } from './opportunity-kanban';
import { isCloseDateOverdue } from './opportunity-view.model';
import { usePipelines } from './use-pipelines';

type Mode = 'table' | 'board';

type EmptyView = { title: string; description?: ReactNode; action?: ReactNode };

const MODES: readonly { id: Mode; label: string; icon: ReactNode }[] = [
  { id: 'table', label: 'Danh sách', icon: <List size={14} /> },
  { id: 'board', label: 'Kanban', icon: <SquareKanban size={14} /> },
];

/**
 * Dự án bán hàng: hai cách xem (danh sách phẳng một hàng tiêu đề, kanban kéo thả đổi giai đoạn) cùng một thanh lọc (tìm tên,
 * người phụ trách, luồng, giai đoạn). Có `focusId` thì hiện trang chi tiết dự án; danh sách vẫn giữ bộ lọc, cách xem
 * phía sau để quay lại đúng chỗ.
 */
export function OpportunitiesPage({
  focusId,
  onFocus,
  onOpenCustomer,
  onOpenQuote,
  onOpenContract,
}: {
  focusId?: string;
  onFocus: (id: string | undefined) => void;
  onOpenCustomer: (id: string) => void;
  onOpenQuote: (id: string) => void;
  onOpenContract?: (id: string) => void;
}) {
  const { people, currentUserId } = useCrm();
  const canWrite = useCanWrite();
  // Mặc định là danh sách phẳng; muốn gom theo khách thì sắp xếp cột Khách hàng.
  const [mode, setMode] = useState<Mode>('table');
  const [search, setSearch] = useState('');
  const [ownerUserId, setOwnerUserId] = useState('');
  const [stage, setStage] = useState('');
  const [pipelineId, setPipelineId] = useState('');
  const { pipelines } = usePipelines();
  const [creating, setCreating] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [count, setCount] = useState<number>();
  const q = useDebounced(search.trim(), 350);
  // Kanban luôn cần một luồng: chưa chọn thì dùng luồng mặc định.
  const boardPipeline: Pipeline | undefined = pipelines.find((item) => item.id === pipelineId) ?? defaultPipeline(pipelines);
  const pipelineOptions = pipelines.map((item) => ({ value: item.id, label: item.name }));
  const bump = useCallback(() => setRefresh((value) => value + 1), []);

  const filtered = Boolean(search || ownerUserId || (mode !== 'board' && (stage || pipelineId)));
  const resetFilters = () => {
    setSearch('');
    setOwnerUserId('');
    setStage('');
    if (mode !== 'board') setPipelineId('');
  };
  const create = () => setCreating(true);
  const empty: EmptyView = filtered
    ? {
        title: 'Không có dự án bán hàng phù hợp bộ lọc',
        description: 'Thử bỏ bớt điều kiện lọc hoặc tìm bằng từ khác.',
        action: (
          <button type="button" className={styles.buttonGhost} onClick={resetFilters}>
            Xoá bộ lọc
          </button>
        ),
      }
    : {
        title: 'Chưa có dự án bán hàng nào',
        description: canWrite ? 'Tạo dự án đầu tiên, hoặc chuyển đổi từ lead.' : undefined,
        action: canWrite ? (
          <button type="button" className={styles.buttonPrimary} onClick={create}>
            <Plus size={15} /> Thêm dự án bán hàng
          </button>
        ) : undefined,
      };

  const changeMode = (next: Mode) => {
    if (next === mode) return;
    setMode(next);
    setCount(undefined);
  };

  return (
    <>
      {/* Mở chi tiết thì chỉ ẩn danh sách (không bỏ) để quay lại giữ nguyên bộ lọc, cách xem, trang đang xem. */}
      <div className={styles.page} style={focusId ? { display: 'none' } : undefined}>
        <PageHeader
          title="Dự án bán hàng"
          count={count}
          description="Dự án bán hàng theo luồng và giai đoạn. Bấm một dòng hoặc thẻ để mở dự án."
          actions={
            canWrite ? (
              <button type="button" className={styles.buttonPrimary} onClick={create}>
                <Plus size={15} /> Thêm dự án bán hàng
              </button>
            ) : null
          }
        />
        <MyStageTasks refresh={refresh} onOpen={onFocus} />
        <Card flush aria-label="Danh sách dự án bán hàng">
          <FilterBar
            active={filtered}
            onReset={resetFilters}
            end={
              <div className={view.viewSwitch} role="tablist" aria-label="Cách xem">
                {MODES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={mode === item.id}
                    className={mode === item.id ? view.viewOptionActive : view.viewOption}
                    onClick={() => changeMode(item.id)}
                  >
                    {item.icon}
                    {item.label}
                  </button>
                ))}
              </div>
            }
          >
            <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo tên dự án bán hàng…" aria-label="Tìm dự án bán hàng" />
            <FilterItem wide>
              <PersonSelect people={people} currentUserId={currentUserId} value={ownerUserId} placeholder="Mọi người phụ trách" onChange={setOwnerUserId} />
            </FilterItem>
            {pipelines.length > 1 ? (
              <FilterItem>
                <SearchableSelect
                  options={pipelineOptions}
                  value={mode === 'board' ? (boardPipeline?.id ?? '') : pipelineId}
                  placeholder="Mọi luồng"
                  clearable={mode !== 'board'}
                  onChange={(value) => {
                    setPipelineId(value);
                    setStage('');
                  }}
                />
              </FilterItem>
            ) : null}
            {mode !== 'board' ? (
              <FilterItem>
                <SearchableSelect options={stageFilterOptions(pipelines, pipelineId)} value={stage} placeholder="Mọi giai đoạn" clearable onChange={setStage} />
              </FilterItem>
            ) : null}
          </FilterBar>
          {mode === 'board' ? (
            <OpportunityKanban q={q} ownerUserId={ownerUserId} pipeline={boardPipeline} refresh={refresh} onOpen={onFocus} onTotals={setCount} />
          ) : (
            <OpportunityTable q={q} ownerUserId={ownerUserId} stage={stage} pipelineId={pipelineId} refresh={refresh} empty={empty} onOpen={onFocus} onTotal={setCount} />
          )}
        </Card>
      </div>
      {creating ? (
        <OpportunityFormDialog
          onClose={() => setCreating(false)}
          onSaved={(saved) => {
            setCreating(false);
            bump();
            onFocus(saved.id);
          }}
        />
      ) : null}
      {focusId ? (
        <OpportunityDetailView
          key={focusId}
          opportunityId={focusId}
          onBack={() => onFocus(undefined)}
          onChanged={bump}
          onOpenCustomer={onOpenCustomer}
          onOpenQuote={onOpenQuote}
          onOpenContract={onOpenContract}
        />
      ) : null}
    </>
  );
}

/** Danh sách: phân trang và sắp xếp mọi cột ở server (`sort`), chọn số dòng mỗi trang. */
function OpportunityTable({
  q,
  ownerUserId,
  stage,
  pipelineId,
  refresh,
  empty,
  onOpen,
  onTotal,
}: {
  q: string;
  ownerUserId: string;
  stage: string;
  pipelineId: string;
  refresh: number;
  empty: EmptyView;
  onOpen: (id: string) => void;
  onTotal: (total: number | undefined) => void;
}) {
  const { people } = useCrm();
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const query = { q, ownerUserId, stage: stage || undefined, pipelineId: pipelineId || undefined, sort: toSortParam(sort) };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listOpportunities({ ...query, includeBranch: true, page, limit: pageSize }));
  const total = list.loading && !list.items.length ? undefined : list.total;
  useEffect(() => onTotal(total), [onTotal, total]);

  // Dự án vừa sửa, đổi giai đoạn: tải lại trang đang xem (giữ trang, không về trang 1).
  const { reload } = list;
  const seen = useRef(refresh);
  useEffect(() => {
    if (seen.current === refresh) return;
    seen.current = refresh;
    reload();
  }, [refresh, reload]);

  const columns = useMemo<DataColumn<OpportunitySummary>[]>(
    () => [
      {
        title: 'Dự án bán hàng',
        dataIndex: 'name',
        width: 320,
        render: (value: string, row) => <PrimaryCell title={value} sub={row.pipeline.name} />,
      },
      { title: 'Khách hàng', dataIndex: 'customerName', width: 260, render: (value: string) => <TextCell value={value} /> },
      {
        title: 'Giai đoạn',
        dataIndex: 'stage',
        width: 200,
        render: (_: unknown, row) => (
          <span className={view.stageCell}>
            <StatusPill tone={stageTone(row.stageInfo.semantic)}>{row.stageInfo.name}</StatusPill>
            <span className={view.muted}>{row.probability}%</span>
          </span>
        ),
      },
      { title: 'Giá trị dự kiến', dataIndex: 'expectedValue', width: 160, ...NUMERIC_COLUMN, render: (value: number | null) => <MoneyCell value={value} /> },
      {
        title: 'Ngày chốt',
        dataIndex: 'expectedCloseDate',
        width: 120,
        render: (value: string | null, row) => <DateCell value={value} overdue={isCloseDateOverdue(row)} />,
      },
      {
        title: 'Người phụ trách',
        dataIndex: 'ownerUserId',
        width: 190,
        render: (value: string) => <PersonChip name={personName(people, value) || undefined} userId={value} />,
      },
    ],
    [people],
  );

  return (
    <DataTable<OpportunitySummary>
      tableId="crm.opportunities"
      aria-label="Bảng dự án bán hàng"
      rowKey="id"
      columns={columns}
      rows={list.items}
      loading={list.loading}
      error={list.error}
      onRetry={list.reload}
      sort={sort}
      onSortChange={setSort}
      onRowClick={(row) => onOpen(row.id)}
      noun="dự án bán hàng"
      empty={{ ...empty, icon: <Target size={22} /> }}
      pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
    />
  );
}
