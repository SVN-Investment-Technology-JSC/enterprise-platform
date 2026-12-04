'use client';

import { CRM_ASSISTANT_ACTIONS, CRM_LIST_PAGE_SIZE, LEAD_STATUS_LABELS, type Lead, type LeadStatus } from '@enterprise-platform/contracts-crm';
import { useAssistantSaved } from '@enterprise-platform/feature-module-shell';
import { SearchableSelect, VnNumberInput, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { ArrowRightLeft, Building2, Paperclip, Pencil, Plus, Target, UserPlus } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { useDebounced } from '../components/use-debounced';
import { usePagedList } from '../components/use-paged-list';
import { convertLead, createLead, errorMessage, listLeads, updateLead } from '../crm-api';
import { labelOptions, useCanWrite, useCrm } from '../crm-context';
import { DocumentsPanel } from '../documents';
import { personName, taxCodeLooksValid } from '../sales.model';
import styles from '../sales.module.scss';
import {
  Callout,
  Card,
  ChipGroup,
  CodeCell,
  DataTable,
  DateCell,
  FilterBar,
  FilterItem,
  FormDrawer,
  FormSection,
  IconAction,
  InfoItem,
  InfoList,
  PageHeader,
  PersonChip,
  PersonSelect,
  PrimaryCell,
  SearchInput,
  Steps,
  TextCell,
  actionsColumn,
  formatDisplayDate,
  toSortParam,
  type ChipOption,
  type DataColumn,
  type SortState,
} from '../ui';
import {
  EDITABLE_LEAD_STATUS_LABELS,
  LEAD_STATUS_TONE,
  canConvertLead,
  convertLeadBody,
  leadEmptyTitle,
  leadSteps,
  type LeadStatusFilter,
} from './lead.model';
import local from './leads.module.scss';

const STATUS_CHIPS: readonly ChipOption<LeadStatusFilter>[] = [
  { value: '', label: 'Tất cả' },
  ...(Object.keys(LEAD_STATUS_LABELS) as LeadStatus[]).map((value) => ({ value, label: LEAD_STATUS_LABELS[value] })),
];

function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max).trimEnd()}…` : text;
}

/**
 * Lead: danh sách (tìm, lọc trạng thái bằng chip, người phụ trách; sắp xếp mọi cột ở server), xem chi tiết trong
 * ngăn kéo (các bước, thông tin, tài liệu), thêm, sửa và "Chuyển thành khách hàng và dự án bán hàng" (một thao tác,
 * một transaction ở server; MST trùng khách có sẵn thì gắn vào khách đó).
 */
export function LeadsPage({ onOpenCustomer, onOpenOpportunity }: { onOpenCustomer: (id: string) => void; onOpenOpportunity: (id: string) => void }) {
  const { people, currentUserId } = useCrm();
  const canWrite = useCanWrite();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<LeadStatusFilter>('');
  const [ownerUserId, setOwnerUserId] = useState('');
  const [sort, setSort] = useState<SortState>();
  const [pageSize, setPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const [editing, setEditing] = useState<Lead | 'new' | null>(null);
  const [converting, setConverting] = useState<Lead | null>(null);
  const [viewing, setViewing] = useState<Lead | null>(null);
  const q = useDebounced(search.trim(), 350);
  const query = { q, status: status || undefined, ownerUserId, sort: toSortParam(sort) };
  const list = usePagedList(JSON.stringify({ ...query, pageSize }), pageSize, (page) => listLeads({ ...query, page, limit: pageSize }));
  useAssistantSaved([CRM_ASSISTANT_ACTIONS.createLead.key], list.reload);

  const columns = useMemo<DataColumn<Lead>[]>(
    () => [
      {
        title: 'Tên lead',
        dataIndex: 'name',
        width: 280,
        render: (value: string, row) => <PrimaryCell title={value} sub={row.need ? shorten(row.need, 120) : undefined} />,
      },
      { title: 'Người liên hệ', dataIndex: 'contactName', width: 170, render: (value: string | null) => <TextCell value={value} /> },
      {
        title: 'Điện thoại',
        dataIndex: 'phone',
        width: 140,
        render: (value: string | null) =>
          value ? (
            <a className={local.link} href={`tel:${value}`}>
              {value}
            </a>
          ) : (
            <TextCell value={null} />
          ),
      },
      { title: 'Email', dataIndex: 'email', width: 210, render: (value: string | null) => <TextCell value={value} /> },
      { title: 'Mã số thuế', dataIndex: 'taxCode', width: 140, render: (value: string | null) => <CodeCell value={value} /> },
      { title: 'Nguồn', dataIndex: 'source', width: 140, render: (value: string | null) => <TextCell value={value} /> },
      {
        title: 'Trạng thái',
        dataIndex: 'status',
        width: 150,
        render: (value: LeadStatus) => <StatusPill tone={LEAD_STATUS_TONE[value]}>{LEAD_STATUS_LABELS[value]}</StatusPill>,
      },
      {
        title: 'Người phụ trách',
        dataIndex: 'ownerUserId',
        width: 190,
        render: (value: string) => <PersonChip name={value ? personName(people, value) : undefined} userId={value} />,
      },
      { title: 'Ngày tạo', dataIndex: 'createdAt', width: 120, render: (value: string) => <DateCell value={value} /> },
      actionsColumn<Lead>(
        (row) => (
          <>
            <IconAction label="Tài liệu" icon={<Paperclip size={15} />} onClick={() => setViewing(row)} />
            {row.status === 'CONVERTED' ? (
              <>
                {row.convertedCustomerId ? (
                  <IconAction label="Mở khách hàng" icon={<Building2 size={15} />} onClick={() => onOpenCustomer(row.convertedCustomerId as string)} />
                ) : null}
                {row.convertedOpportunityId ? (
                  <IconAction label="Mở dự án bán hàng" icon={<Target size={15} />} onClick={() => onOpenOpportunity(row.convertedOpportunityId as string)} />
                ) : null}
              </>
            ) : canWrite ? (
              <>
                {canConvertLead(row) ? (
                  <IconAction label="Chuyển thành khách hàng và dự án bán hàng" icon={<ArrowRightLeft size={15} />} onClick={() => setConverting(row)} />
                ) : null}
                <IconAction label="Sửa" icon={<Pencil size={15} />} onClick={() => setEditing(row)} />
              </>
            ) : null}
          </>
        ),
        116,
      ),
    ],
    [people, canWrite, onOpenCustomer, onOpenOpportunity],
  );

  const filtered = Boolean(search || status || ownerUserId);
  const resetFilters = () => {
    setSearch('');
    setStatus('');
    setOwnerUserId('');
  };

  return (
    <div className={styles.page}>
      <PageHeader
        title="Lead"
        count={list.loading && !list.items.length ? undefined : list.total}
        description="Khách tiềm năng chưa thành khách hàng. Chăm sóc, rồi chuyển thành khách hàng và dự án bán hàng bằng một thao tác."
        actions={
          canWrite ? (
            <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
              <Plus size={15} /> Thêm lead
            </button>
          ) : null
        }
      />
      <Card flush aria-label="Danh sách lead">
        <FilterBar active={filtered} onReset={resetFilters}>
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo tên, mã số thuế…" aria-label="Tìm lead" />
          <ChipGroup aria-label="Lọc theo trạng thái" options={STATUS_CHIPS} value={status} onChange={setStatus} />
          <FilterItem wide>
            <PersonSelect people={people} currentUserId={currentUserId} value={ownerUserId} placeholder="Mọi người phụ trách" onChange={setOwnerUserId} />
          </FilterItem>
        </FilterBar>
        <DataTable<Lead>
          tableId="crm.leads"
          aria-label="Bảng lead"
          rowKey="id"
          columns={columns}
          rows={list.items}
          loading={list.loading}
          error={list.error}
          onRetry={list.reload}
          sort={sort}
          onSortChange={setSort}
          onRowClick={setViewing}
          noun="lead"
          empty={{
            title: leadEmptyTitle(status, filtered),
            description: filtered ? 'Thử bỏ bớt điều kiện lọc hoặc tìm bằng từ khác.' : canWrite ? 'Thêm lead khi có khách hỏi hàng, gặp ở hội chợ hay được giới thiệu.' : undefined,
            icon: <UserPlus size={22} />,
            action: filtered ? (
              <button type="button" className={styles.buttonGhost} onClick={resetFilters}>
                Xoá bộ lọc
              </button>
            ) : canWrite ? (
              <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
                <Plus size={15} /> Thêm lead
              </button>
            ) : undefined,
          }}
          pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange: setPageSize }}
        />
      </Card>
      {viewing ? (
        <LeadDetailDrawer
          lead={viewing}
          canWrite={canWrite}
          onClose={() => setViewing(null)}
          onEdit={() => {
            setViewing(null);
            setEditing(viewing);
          }}
          onConvert={() => {
            setViewing(null);
            setConverting(viewing);
          }}
          onOpenCustomer={onOpenCustomer}
          onOpenOpportunity={onOpenOpportunity}
        />
      ) : null}
      {editing ? (
        <LeadFormDialog
          lead={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            list.reload();
          }}
        />
      ) : null}
      {converting ? (
        <ConvertLeadDialog
          lead={converting}
          onClose={() => setConverting(null)}
          onConverted={(opportunityId) => {
            setConverting(null);
            list.reload();
            onOpenOpportunity(opportunityId);
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Chi tiết lead (chỉ xem) trong ngăn kéo: các bước, thông tin, nhu cầu, tài liệu, và các nút Sửa, Chuyển đổi. Hộp
 * con của phần tài liệu (tải lên, xem trước) đang mở thì Esc không đóng ngăn kéo.
 */
function LeadDetailDrawer({
  lead,
  canWrite,
  onClose,
  onEdit,
  onConvert,
  onOpenCustomer,
  onOpenOpportunity,
}: {
  lead: Lead;
  canWrite: boolean;
  onClose: () => void;
  onEdit: () => void;
  onConvert: () => void;
  onOpenCustomer: (id: string) => void;
  onOpenOpportunity: (id: string) => void;
}) {
  const { people } = useCrm();
  const [layerOpen, setLayerOpen] = useState(false);
  const converted = lead.status === 'CONVERTED';
  const editable = canWrite && !converted;

  return (
    <FormDrawer
      readOnly
      size="lg"
      title={lead.name}
      subtitle={<StatusPill tone={LEAD_STATUS_TONE[lead.status]}>{LEAD_STATUS_LABELS[lead.status]}</StatusPill>}
      onClose={layerOpen ? () => undefined : onClose}
      footerStart={
        editable ? (
          <>
            <button type="button" className={styles.buttonGhost} onClick={onEdit}>
              <Pencil size={14} /> Sửa
            </button>
            {canConvertLead(lead) ? (
              <button type="button" className={styles.buttonPrimary} onClick={onConvert}>
                <ArrowRightLeft size={15} /> Chuyển thành khách hàng và dự án
              </button>
            ) : null}
          </>
        ) : null
      }
    >
      <Steps aria-label="Tiến trình lead" steps={leadSteps(lead, lead.convertedAt ? formatDisplayDate(lead.convertedAt) : undefined)} />
      {converted ? (
        <Callout
          tone="success"
          title="Lead đã chuyển thành khách hàng và dự án bán hàng"
          actions={
            <>
              {lead.convertedCustomerId ? (
                <button type="button" className={styles.buttonGhost} onClick={() => onOpenCustomer(lead.convertedCustomerId as string)}>
                  <Building2 size={14} /> Khách hàng
                </button>
              ) : null}
              {lead.convertedOpportunityId ? (
                <button type="button" className={styles.buttonGhost} onClick={() => onOpenOpportunity(lead.convertedOpportunityId as string)}>
                  <Target size={14} /> Dự án bán hàng
                </button>
              ) : null}
            </>
          }
        >
          {lead.convertedAt ? `Ngày ${formatDisplayDate(lead.convertedAt, true)}.` : null}
        </Callout>
      ) : null}
      <InfoList columns={2}>
        <InfoItem label="Người liên hệ">{lead.contactName}</InfoItem>
        <InfoItem label="Mã số thuế">{lead.taxCode ? <span className={styles.mono}>{lead.taxCode}</span> : null}</InfoItem>
        <InfoItem label="Điện thoại">
          {lead.phone ? (
            <a className={local.link} href={`tel:${lead.phone}`}>
              {lead.phone}
            </a>
          ) : null}
        </InfoItem>
        <InfoItem label="Email">
          {lead.email ? (
            <a className={local.link} href={`mailto:${lead.email}`}>
              {lead.email}
            </a>
          ) : null}
        </InfoItem>
        <InfoItem label="Nguồn">{lead.source}</InfoItem>
        <InfoItem label="Người phụ trách">
          <PersonChip name={lead.ownerUserId ? personName(people, lead.ownerUserId) : undefined} userId={lead.ownerUserId} />
        </InfoItem>
        <InfoItem label="Ngày tạo">{formatDisplayDate(lead.createdAt, true)}</InfoItem>
        <InfoItem label="Cập nhật">{formatDisplayDate(lead.updatedAt, true)}</InfoItem>
        <InfoItem label="Nhu cầu" wide>
          {lead.need ? <span className={local.multiline}>{lead.need}</span> : null}
        </InfoItem>
        <InfoItem label="Ghi chú" wide>
          {lead.note ? <span className={local.multiline}>{lead.note}</span> : null}
        </InfoItem>
      </InfoList>
      <DocumentsPanel entityType="lead" entityId={lead.id} showTitle onLayerChange={setLayerOpen} />
    </FormDrawer>
  );
}

export function LeadFormDialog({
  lead,
  draft,
  onClose,
  onSaved,
}: {
  lead?: Lead;
  /** Bản nháp Trợ lý gửi vào form đang mở: chỉ ghi đè các ô có trong đó. */
  draft?: Readonly<Record<string, string>>;
  onClose: () => void;
  onSaved: (saved: Lead) => void;
}) {
  const { people, currentUserId } = useCrm();
  const [initial] = useState(() => ({
    name: lead?.name ?? '',
    contactName: lead?.contactName ?? '',
    taxCode: lead?.taxCode ?? '',
    phone: lead?.phone ?? '',
    email: lead?.email ?? '',
    source: lead?.source ?? '',
    need: lead?.need ?? '',
    note: lead?.note ?? '',
    ownerUserId: lead?.ownerUserId ?? '',
    status: (lead?.status ?? 'NEW') as Exclude<LeadStatus, 'CONVERTED'>,
  }));
  const [form, setForm] = useState(initial);
  const [submitting, setSubmitting] = useState(false);
  const [nameError, setNameError] = useState<string>();
  const [error, setError] = useState<string>();
  const set = (key: keyof typeof form, value: string) => setForm((current) => ({ ...current, [key]: value }));
  useEffect(() => {
    if (draft) setForm((current) => ({ ...current, ...draft }));
  }, [draft]);
  const taxCodeError = taxCodeLooksValid(form.taxCode) ? undefined : 'Mã số thuế gồm 10 số hoặc 10 số-3 số.';
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  async function submit() {
    if (!form.name.trim()) {
      setNameError('Vui lòng nhập tên lead.');
      return;
    }
    setNameError(undefined);
    if (taxCodeError) return setError(taxCodeError);
    setSubmitting(true);
    setError(undefined);
    const nullable = (value: string) => value.trim() || null;
    const fields = {
      name: form.name.trim(),
      contactName: nullable(form.contactName),
      taxCode: nullable(form.taxCode),
      phone: nullable(form.phone),
      email: nullable(form.email),
      source: nullable(form.source),
      need: nullable(form.need),
      note: nullable(form.note),
      ownerUserId: form.ownerUserId || null,
    };
    try {
      const saved = lead ? await updateLead(lead.id, { ...fields, status: form.status, version: lead.version }) : await createLead(fields);
      toast.success('Đã lưu lead.');
      onSaved(saved);
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được lead.'));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      drawer
      title={lead ? 'Sửa lead' : 'Thêm lead'}
      subtitle={lead ? lead.name : 'Chỉ tên là bắt buộc; thông tin khác bổ sung dần khi chăm sóc.'}
      submitting={submitting}
      dirty={dirty}
      error={error}
      footerStart={<span className={styles.fieldHint}>Các trường có * là bắt buộc</span>}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection title="Lead">
        <Field label="Tên lead (công ty hoặc cá nhân)" required wide error={nameError}>
          <input
            className={styles.input}
            value={form.name}
            maxLength={300}
            onChange={(event) => {
              set('name', event.target.value);
              if (nameError && event.target.value.trim()) setNameError(undefined);
            }}
          />
        </Field>
        <Field label="Mã số thuế" error={taxCodeError}>
          <input className={styles.input} value={form.taxCode} maxLength={14} inputMode="numeric" onChange={(event) => set('taxCode', event.target.value)} />
        </Field>
        <Field label="Nguồn">
          <input className={styles.input} value={form.source} maxLength={100} placeholder="Ví dụ: Hội chợ, giới thiệu, website" onChange={(event) => set('source', event.target.value)} />
        </Field>
      </FormSection>
      <FormSection title="Người liên hệ">
        <Field label="Người liên hệ" wide>
          <input className={styles.input} value={form.contactName} maxLength={200} onChange={(event) => set('contactName', event.target.value)} />
        </Field>
        <Field label="Điện thoại">
          <input className={styles.input} type="tel" value={form.phone} maxLength={50} onChange={(event) => set('phone', event.target.value)} />
        </Field>
        <Field label="Email">
          <input className={styles.input} type="email" value={form.email} maxLength={200} onChange={(event) => set('email', event.target.value)} />
        </Field>
      </FormSection>
      <FormSection title="Phụ trách">
        <Field label="Người phụ trách" hint={lead ? undefined : 'Để trống thì là bạn'}>
          <PersonSelect
            people={people}
            currentUserId={currentUserId}
            value={form.ownerUserId}
            placeholder="Chọn người phụ trách"
            onChange={(value) => set('ownerUserId', value)}
          />
        </Field>
        {lead ? (
          <Field label="Trạng thái">
            <SearchableSelect options={labelOptions(EDITABLE_LEAD_STATUS_LABELS)} value={form.status} onChange={(value) => set('status', value || 'NEW')} />
          </Field>
        ) : null}
      </FormSection>
      <FormSection title="Nhu cầu và ghi chú" columns={1}>
        <Field label="Nhu cầu">
          <textarea className={styles.textarea} rows={3} value={form.need} maxLength={4000} placeholder="Sản phẩm, số lượng, thời điểm cần hàng…" onChange={(event) => set('need', event.target.value)} />
        </Field>
        <Field label="Ghi chú">
          <textarea className={styles.textarea} rows={2} value={form.note} maxLength={2000} onChange={(event) => set('note', event.target.value)} />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}

function ConvertLeadDialog({ lead, onClose, onConverted }: { lead: Lead; onClose: () => void; onConverted: (opportunityId: string) => void }) {
  const [opportunityName, setOpportunityName] = useState(lead.name);
  const [expectedValue, setExpectedValue] = useState('');
  const [expectedCloseDate, setExpectedCloseDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const dirty = opportunityName !== lead.name || Boolean(expectedValue) || Boolean(expectedCloseDate);

  async function submit() {
    setSubmitting(true);
    setError(undefined);
    try {
      const result = await convertLead(lead.id, convertLeadBody({ opportunityName, expectedValue, expectedCloseDate }));
      toast.success(
        result.attachedToExistingCustomer
          ? 'Đã tạo dự án bán hàng và gắn vào khách hàng có cùng mã số thuế.'
          : 'Đã tạo khách hàng và dự án bán hàng từ lead.',
      );
      onConverted(result.opportunityId);
    } catch (cause) {
      setError(errorMessage(cause, 'Không chuyển đổi được lead.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      wide
      title="Chuyển thành khách hàng và dự án bán hàng"
      subtitle={lead.name}
      submitLabel="Chuyển đổi"
      submitting={submitting}
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <Steps
        aria-label="Kết quả chuyển đổi"
        steps={[
          { id: 'lead', label: 'Lead', sub: lead.name, state: 'done' },
          { id: 'customer', label: 'Khách hàng', sub: lead.taxCode ? `MST ${lead.taxCode}` : 'Tạo mới', state: 'current' },
          { id: 'opportunity', label: 'Dự án bán hàng', sub: 'Tạo mới, mở ngay sau khi chuyển', state: 'current' },
        ]}
      />
      <Callout tone="info">
        {lead.taxCode
          ? 'Nếu đã có khách hàng cùng mã số thuế, dự án sẽ được gắn vào khách đó thay vì tạo khách mới.'
          : 'Lead chưa có mã số thuế nên hệ thống sẽ tạo khách hàng mới.'}
      </Callout>
      <FormSection>
        <Field label="Tên dự án bán hàng" wide hint="Để trống thì lấy tên lead.">
          <input className={styles.input} value={opportunityName} maxLength={300} onChange={(event) => setOpportunityName(event.target.value)} />
        </Field>
        <Field label="Giá trị dự kiến (đồng)">
          <VnNumberInput className={styles.input} maxDecimals={0} value={expectedValue} placeholder="0" onChange={setExpectedValue} />
        </Field>
        <Field label="Ngày chốt dự kiến">
          <DatePickerInput value={expectedCloseDate || undefined} onChange={setExpectedCloseDate} height={38} aria-label="Ngày chốt dự kiến" />
        </Field>
      </FormSection>
    </CrmDialog>
  );
}
