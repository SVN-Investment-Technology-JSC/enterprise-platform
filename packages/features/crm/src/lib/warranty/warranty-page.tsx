'use client';

import {
  CRM_LIST_PAGE_SIZE,
  WARRANTY_CAUSE_LABELS,
  WARRANTY_SOURCE_LABELS,
  WARRANTY_STATUS_LABELS,
  type CrmWarehouseOption,
  type WarrantyCause,
  type WarrantyCaseSummary,
  type WarrantyLookupItem,
  type WarrantyStatus,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { Plus, ScanSearch, Search, Settings, ShieldCheck } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { useDebounced } from '../components/use-debounced';
import { usePagedList } from '../components/use-paged-list';
import {
  createWarrantyCase,
  errorMessage,
  listWarrantyCases,
  loadWarehouses,
  loadWarrantySettings,
  lookupWarranty,
  saveWarrantySettings,
} from '../crm-api';
import { labelOptions, useCrm } from '../crm-context';
import { formatDay, warehouseOptions } from '../fulfillment.model';
import { personName } from '../sales.model';
import styles from '../sales.module.scss';
import {
  Callout,
  Card,
  DataTable,
  DateCell,
  FilterBar,
  FilterItem,
  FormSection,
  InfoItem,
  InfoList,
  LoadingState,
  NUMERIC_COLUMN,
  PageHeader,
  PersonChip,
  PersonSelect,
  PrimaryCell,
  SearchInput,
  toSortParam,
  type DataColumn,
  type SortState,
} from '../ui';
import local from '../orders/fulfillment.module.scss';
import { WARRANTY_STATUS_TONE, coverageLabel, parseSerials } from './warranty.model';

/** Được tiếp nhận, xử lý bảo hành (`crm.warranty.write`). */
export function useCanWriteWarranty(): boolean {
  const { capabilities } = useCrm();
  return capabilities.isTenantAdmin || capabilities.canWriteWarranty;
}

/**
 * Bảo hành, đổi trả (T6-08): tra cứu hạn bảo hành theo serial, tiếp nhận yêu cầu, danh sách yêu cầu trong phạm vi dữ
 * liệu (sắp xếp mọi cột ở server). Chi tiết (kiểm định, hướng xử lý, chứng từ) ở `WarrantyDetail`.
 */
export function WarrantyPage({ onOpen }: { onOpen: (id: string) => void }) {
  const { people, capabilities } = useCrm();
  const canWrite = useCanWriteWarranty();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const [intake, setIntake] = useState<{ serials: string[] } | null>(null);
  const [configuring, setConfiguring] = useState(false);
  const q = useDebounced(search.trim(), 350);
  const query = { q, status: (status || undefined) as WarrantyStatus | undefined, sort: toSortParam(sort) };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listWarrantyCases({ ...query, page, limit: pageSize }));

  const columns = useMemo<DataColumn<WarrantyCaseSummary>[]>(
    () => [
      // Không có cột mã yêu cầu: ô chính là khách hàng, dòng phụ là nguyên nhân (ô tìm kiếm vẫn tìm theo mã).
      {
        title: 'Khách hàng',
        dataIndex: 'customerName',
        width: 280,
        render: (value: string, row) => (
          <PrimaryCell
            title={
              <span className={local.inline}>
                {value}
                {row.chargeable ? <StatusPill tone="warning">Có phí</StatusPill> : null}
              </span>
            }
            sub={WARRANTY_CAUSE_LABELS[row.cause]}
          />
        ),
      },
      {
        title: 'Serial',
        dataIndex: 'serials',
        width: 220,
        render: (_: unknown, row) => (row.serials.length ? <span className={local.serials}>{row.serials.join(', ')}</span> : <span className={local.sub}>{row.lineCount} dòng không serial</span>),
      },
      { title: 'Số dòng', dataIndex: 'lineCount', width: 90, ...NUMERIC_COLUMN },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 150,
        render: (value: WarrantyStatus) => <StatusPill tone={WARRANTY_STATUS_TONE[value]}>{WARRANTY_STATUS_LABELS[value]}</StatusPill>,
      },
      {
        title: 'Người xử lý',
        dataIndex: 'assigneeUserId',
        width: 190,
        render: (value: string | null) => <PersonChip name={value ? personName(people, value) : undefined} userId={value} />,
      },
      {
        title: 'Phụ trách đơn',
        dataIndex: 'ownerUserId',
        width: 190,
        render: (value: string) => <PersonChip name={value ? personName(people, value) : undefined} userId={value} />,
      },
      { title: 'Tiếp nhận', dataIndex: 'createdAt', width: 140, render: (value: string) => <DateCell value={value} withTime /> },
    ],
    [people],
  );

  const filtered = Boolean(search || status);
  const resetFilters = () => {
    setSearch('');
    setStatus('');
  };
  const intakeButton = canWrite ? (
    <button type="button" className={styles.buttonPrimary} onClick={() => setIntake({ serials: [] })}>
      <Plus size={15} /> Tiếp nhận yêu cầu
    </button>
  ) : null;

  return (
    <div className={styles.page}>
      <PageHeader
        title="Bảo hành, đổi trả"
        count={list.loading && !list.items.length ? undefined : list.total}
        description="Tra cứu hạn bảo hành theo serial, tiếp nhận và theo dõi yêu cầu bảo hành. Bấm một dòng để mở yêu cầu."
        actions={
          <>
            {capabilities.isTenantAdmin || capabilities.canManage ? (
              <button type="button" className={styles.buttonGhost} onClick={() => setConfiguring(true)}>
                <Settings size={14} /> Kho bảo hành
              </button>
            ) : null}
            {intakeButton}
          </>
        }
      />
      <SerialLookup canWrite={canWrite} onOpen={onOpen} onIntake={(serials) => setIntake({ serials })} />
      <Card flush aria-label="Yêu cầu bảo hành">
        <FilterBar active={filtered} onReset={resetFilters}>
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo mã yêu cầu, serial, tên khách…" aria-label="Tìm yêu cầu bảo hành" />
          <FilterItem wide>
            <SearchableSelect options={labelOptions(WARRANTY_STATUS_LABELS)} value={status} placeholder="Mọi trạng thái" clearable onChange={setStatus} />
          </FilterItem>
        </FilterBar>
        <DataTable<WarrantyCaseSummary>
          tableId="crm.warranty.cases"
          aria-label="Bảng yêu cầu bảo hành"
          rowKey="id"
          columns={columns}
          rows={list.items}
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          sort={sort}
          onSortChange={setSort}
          onRowClick={(row) => onOpen(row.id)}
          noun="yêu cầu"
          empty={
            filtered
              ? {
                  title: 'Không có yêu cầu phù hợp bộ lọc',
                  description: 'Thử bỏ bớt điều kiện lọc hoặc tìm bằng từ khác.',
                  action: (
                    <button type="button" className={styles.buttonGhost} onClick={resetFilters}>
                      Xoá bộ lọc
                    </button>
                  ),
                }
              : {
                  title: 'Chưa có yêu cầu bảo hành nào',
                  description: canWrite ? 'Tra cứu serial ở trên hoặc tiếp nhận yêu cầu mới.' : undefined,
                  icon: <ShieldCheck size={22} />,
                  action: intakeButton ?? undefined,
                }
          }
          pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
        />
      </Card>
      {intake ? (
        <IntakeDialog
          initialSerials={intake.serials}
          onClose={() => setIntake(null)}
          onCreated={(id) => {
            setIntake(null);
            onOpen(id);
          }}
        />
      ) : null}
      {configuring ? <WarrantySettingsDialog onClose={() => setConfiguring(false)} /> : null}
    </div>
  );
}

/** Tra cứu hạn bảo hành theo serial (TC-WAR-01): đơn, khách, ngày giao, hạn còn lại. */
function SerialLookup({
  canWrite,
  onOpen,
  onIntake,
}: {
  canWrite: boolean;
  onOpen: (id: string) => void;
  onIntake: (serials: string[]) => void;
}) {
  const [serial, setSerial] = useState('');
  const [result, setResult] = useState<WarrantyLookupItem | null>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);

  async function lookup() {
    const value = serial.trim();
    if (!value) return setError('Vui lòng nhập số serial.');
    setLoading(true);
    setError(undefined);
    try {
      const [first] = await lookupWarranty({ serial: value });
      setResult(first ?? null);
    } catch (cause) {
      setResult(undefined);
      setError(errorMessage(cause, 'Không tra cứu được serial.'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Card title="Tra cứu hạn bảo hành" subtitle="Nhập số serial để xem đơn, khách, ngày giao và hạn bảo hành còn lại." icon={<ScanSearch size={15} />}>
      <form
        className={local.allocationBar}
        onSubmit={(event) => {
          event.preventDefault();
          void lookup();
        }}
      >
        <div className={local.toolsField}>
          <input
            className={styles.input}
            placeholder="Nhập số serial, ví dụ SN031"
            value={serial}
            maxLength={100}
            onChange={(event) => {
              setSerial(event.target.value);
              if (error) setError(undefined);
            }}
            aria-label="Số serial"
          />
        </div>
        <button type="submit" className={styles.buttonGhost} disabled={loading}>
          <Search size={14} /> {loading ? 'Đang tra…' : 'Tra cứu'}
        </button>
      </form>
      {error ? (
        <Callout tone="danger" role="alert">
          {error}
        </Callout>
      ) : null}
      {result === null ? <Callout tone="info">Không tìm thấy serial này trong các lần giao hàng.</Callout> : null}
      {result ? (
        <InfoList columns={3}>
          <InfoItem label="Serial">
            <span className={local.stack}>
              <span className={styles.mono}>{result.serial}</span>
              <span className={local.sub}>
                {result.materialCode} {result.materialName}
              </span>
            </span>
          </InfoItem>
          <InfoItem label="Khách hàng">{result.customerName}</InfoItem>
          <InfoItem label="Đơn, đợt giao">
            {[
              result.orderCode,
              result.deliveryCode,
              result.contractCode ? `Hợp đồng ${result.contractCode}` : null,
              result.replacementOf ? `Hàng thay thế của ${result.replacementOf.serial ?? ''} (${result.replacementOf.caseCode})` : null,
            ]
              .filter(Boolean)
              .join(' · ') || undefined}
          </InfoItem>
          <InfoItem label="Ngày giao">{formatDay(result.coverage.deliveredOn) || 'Chưa rõ'}</InfoItem>
          <InfoItem label="Hạn bảo hành">
            <span className={local.stack}>
              <span>
                <StatusPill tone={result.coverage.expired ? 'danger' : 'success'}>{coverageLabel(result.coverage)}</StatusPill>
              </span>
              <span className={local.sub}>
                {WARRANTY_SOURCE_LABELS[result.coverage.source]}
                {result.coverage.months ? `, ${result.coverage.months} tháng` : ''}
              </span>
            </span>
          </InfoItem>
          <InfoItem label="Yêu cầu">
            {result.openCaseId ? (
              <button type="button" className={styles.linkButton} onClick={() => onOpen(result.openCaseId as string)}>
                Đang có yêu cầu bảo hành mở
              </button>
            ) : canWrite ? (
              <button type="button" className={styles.buttonPrimary} onClick={() => onIntake([result.serial ?? ''])}>
                <Plus size={14} /> {result.coverage.expired ? 'Tiếp nhận (có phí)' : 'Tiếp nhận yêu cầu'}
              </button>
            ) : (
              <span className={local.sub}>Chưa có yêu cầu mở</span>
            )}
          </InfoItem>
        </InfoList>
      ) : null}
    </Card>
  );
}

/** Phiếu tiếp nhận: nguyên nhân bắt buộc (WAR-02), mỗi dòng một serial cùng một khách. */
function IntakeDialog({
  initialSerials,
  onClose,
  onCreated,
}: {
  initialSerials: readonly string[];
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { people, currentUserId } = useCrm();
  const [cause, setCause] = useState('');
  const [serials, setSerials] = useState(initialSerials.join('\n'));
  const [description, setDescription] = useState('');
  const [assigneeUserId, setAssigneeUserId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<{ cause?: string; serials?: string }>({});
  const parsed = parseSerials(serials);
  const dirty = Boolean(cause || description.trim() || assigneeUserId || serials !== initialSerials.join('\n'));

  async function save() {
    const errors = {
      cause: cause ? undefined : 'Vui lòng chọn nguyên nhân bảo hành, đổi trả.',
      serials: parsed.length ? undefined : 'Vui lòng nhập ít nhất một serial.',
    };
    setFieldErrors(errors);
    if (errors.cause || errors.serials) return;
    setSaving(true);
    setError(undefined);
    try {
      const created = await createWarrantyCase({
        cause: cause as WarrantyCause,
        description: description.trim() || null,
        assigneeUserId: assigneeUserId || null,
        lines: parsed.map((serial) => ({ serial })),
      });
      toast.success(`Đã tiếp nhận yêu cầu ${created.code}${created.chargeable ? ' (có phí)' : ''}.`);
      onCreated(created.id);
    } catch (cause) {
      setError(errorMessage(cause, 'Không tiếp nhận được yêu cầu.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <CrmDialog
      open
      wide
      title="Tiếp nhận yêu cầu bảo hành"
      subtitle="Hạn bảo hành và phí tính theo từng serial; mọi serial phải cùng một khách."
      submitLabel="Tiếp nhận"
      submitting={saving}
      dirty={dirty}
      error={error}
      footerStart="Các trường có * là bắt buộc"
      onClose={onClose}
      onSubmit={() => void save()}
    >
      <FormSection>
        <Field label="Nguyên nhân" required error={fieldErrors.cause}>
          <SearchableSelect
            options={labelOptions(WARRANTY_CAUSE_LABELS)}
            value={cause}
            placeholder="Chọn nguyên nhân"
            onChange={(value) => {
              setCause(value);
              setFieldErrors((current) => ({ ...current, cause: undefined }));
            }}
          />
        </Field>
        <Field label="Người xử lý" hint="Bỏ trống: chính bạn">
          <PersonSelect people={people} currentUserId={currentUserId} value={assigneeUserId} placeholder="Chính bạn" onChange={setAssigneeUserId} aria-label="Người xử lý" />
        </Field>
        <Field label="Serial" required wide error={fieldErrors.serials} hint={parsed.length ? `${parsed.length} serial · mỗi dòng một serial` : 'Mỗi dòng một serial, cùng một khách'}>
          <textarea
            className={styles.textarea}
            rows={5}
            maxLength={5000}
            value={serials}
            onChange={(event) => {
              setSerials(event.target.value);
              setFieldErrors((current) => ({ ...current, serials: undefined }));
            }}
          />
        </Field>
        <Field label="Mô tả lỗi, yêu cầu của khách" wide>
          <textarea className={styles.textarea} rows={3} maxLength={4000} value={description} onChange={(event) => setDescription(event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

/**
 * Kho cách ly nhận hàng bảo hành, kho lỗi nhận hàng kiểm định Lỗi, kho nhập lại hàng Đạt (`crm.manage`). Chọn từ danh
 * mục kho của Kho; không có kho mặc định, chưa chọn thì nhận hàng, chuyển kho bảo hành bị chặn.
 */
function WarrantySettingsDialog({ onClose }: { onClose: () => void }) {
  const [initial, setInitial] = useState<{ quarantine: string; defect: string; restock: string }>();
  const [quarantine, setQuarantine] = useState('');
  const [defect, setDefect] = useState('');
  const [restock, setRestock] = useState('');
  const [warehouses, setWarehouses] = useState<readonly CrmWarehouseOption[]>([]);
  const [warehouseError, setWarehouseError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const [fieldErrors, setFieldErrors] = useState<{ quarantine?: string; defect?: string }>({});
  const dirty = Boolean(initial) && JSON.stringify({ quarantine, defect, restock }) !== JSON.stringify(initial);

  useEffect(() => {
    loadWarrantySettings()
      .then((settings) => {
        const loaded = {
          quarantine: settings.quarantineWarehouseCode ?? '',
          defect: settings.defectWarehouseCode ?? '',
          restock: settings.restockWarehouseCode ?? '',
        };
        setInitial(loaded);
        setQuarantine(loaded.quarantine);
        setDefect(loaded.defect);
        setRestock(loaded.restock);
        const current = [settings.quarantineWarehouseCode, settings.defectWarehouseCode, settings.restockWarehouseCode].filter((code): code is string => !!code);
        return loadWarehouses(current)
          .then(setWarehouses)
          .catch((cause) => setWarehouseError(errorMessage(cause, 'Không tải được danh sách kho.')));
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được cấu hình.')));
  }, []);

  async function save() {
    const errors = { quarantine: quarantine ? undefined : 'Vui lòng chọn kho cách ly.', defect: defect ? undefined : 'Vui lòng chọn kho hàng lỗi.' };
    setFieldErrors(errors);
    if (errors.quarantine || errors.defect) return;
    setSaving(true);
    setError(undefined);
    try {
      await saveWarrantySettings({
        quarantineWarehouseCode: quarantine,
        defectWarehouseCode: defect,
        restockWarehouseCode: restock || null,
      });
      toast.success('Đã lưu kho bảo hành.');
      onClose();
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được cấu hình.'));
    } finally {
      setSaving(false);
    }
  }

  const select = (value: string, onChange: (value: string) => void, placeholder: string, clearable = false) => (
    <SearchableSelect
      options={warehouseOptions(warehouses, value || null)}
      value={value}
      placeholder={placeholder}
      searchPlaceholder="Tìm theo mã hoặc tên kho"
      emptyText="Không có kho phù hợp"
      clearable={clearable}
      onChange={onChange}
    />
  );

  return (
    <CrmDialog
      open
      title="Kho bảo hành"
      subtitle="Kho của phân hệ Kho dùng khi nhận hàng bảo hành và xử lý sau kiểm định."
      submitting={saving}
      submitDisabled={!initial}
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void save()}
    >
      {warehouseError ? <Callout tone="warning">{warehouseError}</Callout> : null}
      {initial ? (
        <FormSection columns={1}>
          <Field label="Kho cách ly" required hint="Nhận hàng khách gửi bảo hành trước khi kiểm định" error={fieldErrors.quarantine}>
            {select(quarantine, (value) => {
              setQuarantine(value);
              setFieldErrors((current) => ({ ...current, quarantine: undefined }));
            }, 'Chọn kho cách ly')}
          </Field>
          <Field label="Kho hàng lỗi" required hint="Nhận hàng kiểm định Lỗi" error={fieldErrors.defect}>
            {select(defect, (value) => {
              setDefect(value);
              setFieldErrors((current) => ({ ...current, defect: undefined }));
            }, 'Chọn kho hàng lỗi')}
          </Field>
          <Field label="Kho nhập lại hàng Đạt" hint="Dùng khi không biết kho đã xuất serial, dòng hàng">
            {select(restock, setRestock, 'Chọn kho nhập lại', true)}
          </Field>
        </FormSection>
      ) : error ? null : (
        <LoadingState lines={3} label="Đang tải cấu hình" />
      )}
    </CrmDialog>
  );
}
