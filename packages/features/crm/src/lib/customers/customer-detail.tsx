'use client';

import {
  CRM_LIST_PAGE_SIZE,
  type CustomerContact,
  type CustomerDetail as CustomerDetailData,
  type OpportunitySummary,
} from '@enterprise-platform/contracts-crm';
import { toast } from '@enterprise-platform/shared-ui';
import { Building2, Mail, MapPin, MessageSquare, Pencil, Phone, Plus, Receipt, Star, Target, Trash2, UserRound, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ActivityPanel } from '../activities/activity-panel';
import { CustomerMailPanel } from './customer-mail-panel';
import { CrmDialog, Field, ReadOnlyPill, StatusPill } from '../components/crm-ui';
import { usePagedList } from '../components/use-paged-list';
import {
  addContact,
  deleteContact,
  errorMessage,
  getCustomer,
  listOpportunities,
  setPrimaryContact,
  updateContact,
} from '../crm-api';
import { CrmReadOnlyScope, useCanWrite, useCrm } from '../crm-context';
import { DocumentsPanel } from '../documents';
import { formatMoney, personName, stageTone } from '../sales.model';
import styles from '../sales.module.scss';
import { OpportunityFormDialog } from '../opportunities/opportunity-dialogs';
import {
  Card,
  DataTable,
  DateCell,
  DetailHeader,
  DetailLayout,
  DetailPage,
  EmptyState,
  ErrorState,
  FormSection,
  IconAction,
  InfoItem,
  InfoList,
  LoadingState,
  MetaItem,
  MoneyCell,
  NumberCell,
  PersonChip,
  PrimaryCell,
  TabBar,
  TextCell,
  actionsColumn,
  formatDisplayDate,
  toSortParam,
  type DataColumn,
  type SortState,
  type TabItem,
} from '../ui';
import { CustomerFormDialog } from './customer-form';
import { kindTone } from './customer-list';
import { primaryContactOf } from './customer.model';
import { CustomerTimeline } from './customer-timeline';
import local from './customers.module.scss';
import { ProfileNotePanel } from './profile-note-panel';
import { RelatedProjectsPanel } from '../contracts/related-projects-panel';
import { usePlacements } from '../contracts/related-projects';

type Tab = 'info' | 'contacts' | 'opportunities' | 'activities' | 'documents' | 'related' | 'mail' | 'timeline';

/**
 * Hồ sơ khách hàng: đầu trang (mã, phân loại, tên, MST, địa bàn, liên hệ nhanh), các tab có số đếm (thông tin, người
 * liên hệ, dự án bán hàng, hoạt động, tài liệu, dòng thời gian) và cột tóm tắt bên phải (người phụ trách, liên hệ
 * chính, ngày tạo).
 */
export function CustomerDetail({
  customerId,
  onBack,
  onOpenOpportunity,
  onOpenQuote,
  onOpenContract,
  onOpenOrder,
  onOpenWarranty,
}: {
  customerId: string;
  onBack: () => void;
  onOpenOpportunity: (id: string) => void;
  onOpenQuote?: (id: string) => void;
  onOpenContract?: (id: string) => void;
  onOpenOrder?: (id: string) => void;
  onOpenWarranty?: (id: string) => void;
}) {
  const [customer, setCustomer] = useState<CustomerDetailData>();
  // Khách chỉ thấy nhờ phạm vi xem theo nhánh: chỉ xem, không nút sửa, thêm (máy chủ vẫn chặn 403).
  const canWrite = useCanWrite() && !customer?.readOnly;
  const [error, setError] = useState<string>();
  const [tab, setTab] = useState<Tab>('info');
  const [editing, setEditing] = useState(false);
  const [creatingOpportunity, setCreatingOpportunity] = useState(false);
  const [activityCount, setActivityCount] = useState<number>();
  const [documentCount, setDocumentCount] = useState<number>();

  // Danh sách dự án tải ngay khi mở hồ sơ để tab có số đếm; sắp xếp mọi cột ở server.
  const [opportunitySort, setOpportunitySort] = useState<SortState>();
  const [opportunityPageSize, setOpportunityPageSize] = useState(CRM_LIST_PAGE_SIZE);
  const [opportunityRefresh, setOpportunityRefresh] = useState(0);
  const opportunityQuery = { customerId, sort: toSortParam(opportunitySort) };
  const opportunities = usePagedList(
    JSON.stringify({ ...opportunityQuery, pageSize: opportunityPageSize, refresh: opportunityRefresh }),
    opportunityPageSize,
    (page) => listOpportunities({ ...opportunityQuery, includeBranch: true, page, limit: opportunityPageSize }),
  );

  // Dự án, công việc đã gắn khách hàng này (liên kết của Không gian làm việc); ẩn khi người xem không dùng được Dự án.
  const related = usePlacements('crm.customer', customerId);

  const load = useCallback(() => {
    setError(undefined);
    getCustomer(customerId)
      .then((next) => {
        setCustomer(next);
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được khách hàng.')));
  }, [customerId]);

  useEffect(() => load(), [load]);

  if (!customer) {
    return (
      <DetailPage>
        <DetailHeader backLabel="Khách hàng" onBack={onBack} title={error ? 'Không mở được khách hàng' : 'Đang tải hồ sơ khách hàng…'} />
        <Card>{error ? <ErrorState message={error} onRetry={load} /> : <LoadingState lines={6} />}</Card>
      </DetailPage>
    );
  }

  const opportunityCount = opportunities.loading && !opportunities.items.length ? undefined : opportunities.total;
  const tabs: TabItem<Tab>[] = [
    { id: 'info', label: 'Thông tin' },
    { id: 'contacts', label: 'Người liên hệ', count: customer.contacts.length },
    { id: 'opportunities', label: 'Dự án bán hàng', count: opportunityCount },
    { id: 'activities', label: 'Hoạt động', count: activityCount },
    // Tài liệu chưa mở theo phạm vi xem theo nhánh: khách chỉ xem thì không có tab này.
    ...(customer.readOnly ? [] : [{ id: 'documents' as const, label: 'Tài liệu', count: documentCount }]),
    ...(related.placements.state === 'hidden'
      ? []
      : [{ id: 'related' as const, label: 'Dự án liên quan', count: related.placements.state === 'ready' ? related.placements.items.length : undefined }]),
    { id: 'mail', label: 'Thư' },
    { id: 'timeline', label: 'Dòng thời gian' },
  ];
  const place = [customer.province, customer.region].filter(Boolean).join(' · ');

  const main = (
    <>
      <TabBar aria-label="Hồ sơ khách hàng" tabs={tabs} value={tab} onChange={setTab} />
      <div role="tabpanel" aria-label={tabs.find((item) => item.id === tab)?.label} className={local.tabPanel}>
        {tab === 'info' ? <InfoTab customer={customer} canWrite={canWrite} onSaved={setCustomer} /> : null}
        {tab === 'contacts' ? <ContactsTab customer={customer} onChanged={setCustomer} /> : null}
        {tab === 'opportunities' ? (
          <OpportunitiesTab
            list={opportunities}
            sort={opportunitySort}
            onSortChange={setOpportunitySort}
            pageSize={opportunityPageSize}
            onPageSizeChange={setOpportunityPageSize}
            onOpen={onOpenOpportunity}
            onCreate={canWrite ? () => setCreatingOpportunity(true) : undefined}
          />
        ) : null}
        {tab === 'activities' ? <ActivityPanel scope={{ customerId: customer.id }} onTotalChange={setActivityCount} /> : null}
        {tab === 'documents' && !customer.readOnly ? <DocumentsPanel entityType="customer" entityId={customer.id} onCountChange={setDocumentCount} /> : null}
        {tab === 'related' ? (
          <RelatedProjectsPanel kind="crm.customer" contractId={customer.id} placements={related.placements} onReload={related.reload} />
        ) : null}
        {tab === 'mail' ? <CustomerMailPanel customerId={customer.id} emails={customer.contacts.map((contact) => contact.email).filter((email): email is string => !!email)} /> : null}
        {tab === 'timeline' ? (
          <CustomerTimeline
            customerId={customer.id}
            onOpenOpportunity={onOpenOpportunity}
            onOpenQuote={onOpenQuote}
            onOpenContract={onOpenContract}
            onOpenOrder={onOpenOrder}
            onOpenWarranty={onOpenWarranty}
          />
        ) : null}
      </div>
    </>
  );

  return (
    <CrmReadOnlyScope readOnly={customer.readOnly}>
    <DetailPage>
      <DetailHeader
        backLabel="Khách hàng"
        onBack={onBack}
        code={customer.code}
        status={
          <>
            <StatusPill tone={kindTone(customer.kind)}>{customer.kindName}</StatusPill>
            {customer.readOnly ? <ReadOnlyPill /> : null}
          </>
        }
        title={customer.name}
        meta={
          <>
            {customer.taxCode ? (
              <MetaItem icon={<Receipt size={14} />} title="Mã số thuế">
                MST <span className={styles.mono}>{customer.taxCode}</span>
              </MetaItem>
            ) : null}
            {customer.groupName ? (
              <MetaItem icon={<Building2 size={14} />} title="Nhóm khách hàng">
                {customer.groupName}
              </MetaItem>
            ) : null}
            {place ? (
              <MetaItem icon={<MapPin size={14} />} title="Tỉnh/thành, khu vực">
                {place}
              </MetaItem>
            ) : null}
            {customer.phone ? (
              <MetaItem icon={<Phone size={14} />} title="Điện thoại">
                <a className={local.link} href={`tel:${customer.phone}`}>
                  {customer.phone}
                </a>
              </MetaItem>
            ) : null}
            {customer.email ? (
              <MetaItem icon={<Mail size={14} />} title="Email">
                <a className={local.link} href={`mailto:${customer.email}`}>
                  {customer.email}
                </a>
              </MetaItem>
            ) : null}
          </>
        }
        actions={
          <>
            {/* ERP Connect (W4): bảng điều khiển đa đơn + chat với khách đã gắn (trang Khách hàng của ERP; quyền và phạm vi kiểm ở máy chủ). */}
            <a className={styles.buttonGhost} href={`/customers?crm=${encodeURIComponent(customer.id)}`} title="Bảng điều khiển đơn hàng và chat với khách (ERP Connect)">
              <MessageSquare size={14} /> Đơn hàng &amp; chat
            </a>
            {canWrite ? (
              <>
                <button type="button" className={styles.buttonGhost} onClick={() => setEditing(true)}>
                  <Pencil size={14} /> Sửa thông tin
                </button>
                <button type="button" className={styles.buttonPrimary} onClick={() => setCreatingOpportunity(true)}>
                  <Plus size={15} /> Thêm dự án bán hàng
                </button>
              </>
            ) : null}
          </>
        }
      />
      <DetailLayout main={main} aside={<CustomerAside customer={customer} onShowContacts={() => setTab('contacts')} />} />
      {editing ? (
        <CustomerFormDialog
          customer={customer}
          onClose={() => setEditing(false)}
          onSaved={(saved) => {
            setCustomer(saved);
            setEditing(false);
          }}
        />
      ) : null}
      {creatingOpportunity ? (
        <OpportunityFormDialog
          customer={customer}
          onClose={() => setCreatingOpportunity(false)}
          onSaved={() => {
            setCreatingOpportunity(false);
            setOpportunityRefresh((value) => value + 1);
            setTab('opportunities');
          }}
        />
      ) : null}
    </DetailPage>
    </CrmReadOnlyScope>
  );

}

function CustomerAside({ customer: data, onShowContacts }: { customer: CustomerDetailData; onShowContacts: () => void }) {
  const { people } = useCrm();
  const primary = primaryContactOf(data.contacts);
  return (
    <>
      <Card title="Người phụ trách">
        <PersonChip name={data.ownerUserId ? personName(people, data.ownerUserId) : undefined} userId={data.ownerUserId} size={32} sub="Phụ trách khách hàng" />
      </Card>
      <Card
        title="Liên hệ chính"
        extra={
          data.contacts.length ? (
            <button type="button" className={styles.linkButton} onClick={onShowContacts}>
              Xem cả {data.contacts.length}
            </button>
          ) : null
        }
      >
        {primary ? (
          <div className={local.contactCard}>
            <PersonChip name={primary.fullName} userId={primary.id} size={32} sub={primary.title ?? undefined} />
            <div className={local.contactLinks}>
              {primary.phone ? (
                <a className={`${local.link} ${local.linkIcon}`} href={`tel:${primary.phone}`}>
                  <Phone size={13} /> {primary.phone}
                </a>
              ) : null}
              {primary.email ? (
                <a className={`${local.link} ${local.linkIcon}`} href={`mailto:${primary.email}`}>
                  <Mail size={13} /> {primary.email}
                </a>
              ) : null}
            </div>
          </div>
        ) : (
          <EmptyState
            compact
            icon={<UserRound size={20} />}
            title="Chưa có người liên hệ"
            action={
              <button type="button" className={styles.buttonGhost} onClick={onShowContacts}>
                Mở tab Người liên hệ
              </button>
            }
          />
        )}
      </Card>
      <Card title="Hồ sơ">
        <InfoList columns={1}>
          <InfoItem label="Hạn mức tín dụng">{data.creditLimit === null ? null : formatMoney(data.creditLimit)}</InfoItem>
          <InfoItem label="Thời hạn thanh toán">{data.paymentTermDays === null ? null : `${data.paymentTermDays} ngày`}</InfoItem>
          <InfoItem label="Ngày tạo">{formatDisplayDate(data.createdAt, true)}</InfoItem>
          <InfoItem label="Cập nhật lần cuối">{formatDisplayDate(data.updatedAt, true)}</InfoItem>
        </InfoList>
      </Card>
    </>
  );
}

function InfoTab({ customer, canWrite, onSaved }: { customer: CustomerDetailData; canWrite: boolean; onSaved: (customer: CustomerDetailData) => void }) {
  return (
    <>
      <Card title="Thông tin chung" icon={<Building2 size={16} />}>
        <InfoList columns={2}>
          <InfoItem label="Mã số thuế">{customer.taxCode ? <span className={styles.mono}>{customer.taxCode}</span> : null}</InfoItem>
          <InfoItem label="Phân loại">
            <StatusPill tone={kindTone(customer.kind)}>{customer.kindName}</StatusPill>
          </InfoItem>
          <InfoItem label="Nhóm">{customer.groupName}</InfoItem>
          <InfoItem label="Ngành">{customer.industry}</InfoItem>
          <InfoItem label="Tỉnh/thành">{customer.province}</InfoItem>
          <InfoItem label="Khu vực">{customer.region}</InfoItem>
          <InfoItem label="Điện thoại">
            {customer.phone ? (
              <a className={local.link} href={`tel:${customer.phone}`}>
                {customer.phone}
              </a>
            ) : null}
          </InfoItem>
          <InfoItem label="Email">
            {customer.email ? (
              <a className={local.link} href={`mailto:${customer.email}`}>
                {customer.email}
              </a>
            ) : null}
          </InfoItem>
          <InfoItem label="Địa chỉ" wide>
            {customer.address}
          </InfoItem>
          <InfoItem label="Ghi chú" wide>
            {customer.note ? <span className={local.note}>{customer.note}</span> : null}
          </InfoItem>
        </InfoList>
      </Card>
      <Card title="Điều khoản thương mại">
        <InfoList columns={2}>
          <InfoItem label="Hạn mức tín dụng">{customer.creditLimit === null ? null : formatMoney(customer.creditLimit)}</InfoItem>
          <InfoItem label="Thời hạn thanh toán">{customer.paymentTermDays === null ? null : `${customer.paymentTermDays} ngày`}</InfoItem>
        </InfoList>
      </Card>
      <ProfileNotePanel customer={customer} canEdit={canWrite} onSaved={onSaved} />
    </>
  );
}

function ContactsTab({ customer, onChanged }: { customer: CustomerDetailData; onChanged: (customer: CustomerDetailData) => void }) {
  const canWrite = useCanWrite();
  const [editing, setEditing] = useState<CustomerContact | 'new' | null>(null);

  const run = useCallback(
    async (operation: () => Promise<CustomerDetailData>, success: string) => {
      try {
        onChanged(await operation());
        toast.success(success);
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không lưu được người liên hệ.'));
      }
    },
    [onChanged],
  );

  const columns = useMemo<DataColumn<CustomerContact>[]>(
    () => [
      {
        title: 'Họ tên',
        dataIndex: 'fullName',
        width: 240,
        render: (value: string, row) => (
          <span className={local.nameCell}>
            <PrimaryCell title={value} />
            {row.isPrimary ? <StatusPill tone="success">Liên hệ chính</StatusPill> : null}
          </span>
        ),
      },
      { title: 'Chức vụ', dataIndex: 'title', width: 170, render: (value: string | null) => <TextCell value={value} /> },
      {
        title: 'Điện thoại',
        dataIndex: 'phone',
        width: 150,
        render: (value: string | null) =>
          value ? (
            <a className={local.link} href={`tel:${value}`}>
              {value}
            </a>
          ) : (
            <TextCell value={null} />
          ),
      },
      {
        title: 'Email',
        dataIndex: 'email',
        width: 230,
        render: (value: string | null) =>
          value ? (
            <a className={local.link} href={`mailto:${value}`}>
              {value}
            </a>
          ) : (
            <TextCell value={null} />
          ),
      },
      { title: 'Ghi chú', dataIndex: 'note', width: 260, render: (value: string | null) => <TextCell value={value} /> },
      ...(canWrite
        ? [
            actionsColumn<CustomerContact>(
              (row) => (
                <>
                  {!row.isPrimary ? (
                    <IconAction
                      label="Đặt làm liên hệ chính"
                      icon={<Star size={15} />}
                      onClick={() => void run(() => setPrimaryContact(customer.id, row.id), 'Đã đổi người liên hệ chính.')}
                    />
                  ) : null}
                  <IconAction label="Sửa" icon={<Pencil size={15} />} onClick={() => setEditing(row)} />
                  <IconAction
                    danger
                    label="Xoá"
                    icon={<Trash2 size={15} />}
                    confirm={{
                      title: 'Xoá người liên hệ này?',
                      description: row.isPrimary ? 'Người liên hệ cũ nhất còn lại sẽ thành người liên hệ chính.' : undefined,
                      onConfirm: () => run(() => deleteContact(customer.id, row.id), 'Đã xoá người liên hệ.'),
                    }}
                  />
                </>
              ),
              116,
            ),
          ]
        : []),
    ],
    [canWrite, customer.id, run],
  );

  return (
    <Card
      flush
      title="Người liên hệ"
      icon={<Users size={16} />}
      extra={
        canWrite ? (
          <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
            <Plus size={15} /> Thêm người liên hệ
          </button>
        ) : null
      }
    >
      <DataTable<CustomerContact>
        tableId="crm.customer.contacts"
        aria-label="Bảng người liên hệ"
        rowKey="id"
        columns={columns}
        rows={customer.contacts}
        clientSort
        onRowClick={canWrite ? (row) => setEditing(row) : undefined}
        noun="người liên hệ"
        empty={{
          title: 'Chưa có người liên hệ',
          description: canWrite ? 'Thêm người làm việc trực tiếp với bạn: người mua hàng, kế toán, giám đốc.' : undefined,
          icon: <UserRound size={22} />,
          action: canWrite ? (
            <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
              <Plus size={15} /> Thêm người liên hệ
            </button>
          ) : undefined,
        }}
      />
      {editing ? (
        <ContactDialog
          contact={editing === 'new' ? undefined : editing}
          first={customer.contacts.length === 0}
          onClose={() => setEditing(null)}
          onSubmit={async (body) => {
            const saved = editing === 'new' ? await addContact(customer.id, body) : await updateContact(customer.id, editing.id, body);
            onChanged(saved);
            setEditing(null);
            toast.success('Đã lưu người liên hệ.');
          }}
        />
      ) : null}
    </Card>
  );
}

interface ContactBody {
  fullName: string;
  title: string | null;
  phone: string | null;
  email: string | null;
  note: string | null;
  isPrimary: boolean;
}

function ContactDialog({
  contact,
  first,
  onClose,
  onSubmit,
}: {
  contact?: CustomerContact;
  first: boolean;
  onClose: () => void;
  onSubmit: (body: ContactBody) => Promise<void>;
}) {
  const [initial] = useState(() => ({
    fullName: contact?.fullName ?? '',
    title: contact?.title ?? '',
    phone: contact?.phone ?? '',
    email: contact?.email ?? '',
    note: contact?.note ?? '',
    isPrimary: contact?.isPrimary ?? first,
  }));
  const [form, setForm] = useState(initial);
  const [submitting, setSubmitting] = useState(false);
  const [nameError, setNameError] = useState<string>();
  const [error, setError] = useState<string>();
  const set = <K extends keyof typeof initial>(key: K, value: (typeof initial)[K]) => setForm((current) => ({ ...current, [key]: value }));
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);

  async function submit() {
    if (!form.fullName.trim()) {
      setNameError('Vui lòng nhập họ tên người liên hệ.');
      return;
    }
    setNameError(undefined);
    setSubmitting(true);
    setError(undefined);
    try {
      await onSubmit({
        fullName: form.fullName.trim(),
        title: form.title.trim() || null,
        phone: form.phone.trim() || null,
        email: form.email.trim() || null,
        note: form.note.trim() || null,
        isPrimary: form.isPrimary,
      });
    } catch (cause) {
      setError(errorMessage(cause, 'Không lưu được người liên hệ.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      wide
      title={contact ? 'Sửa người liên hệ' : 'Thêm người liên hệ'}
      submitting={submitting}
      dirty={dirty}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      <FormSection>
        <Field label="Họ tên" required error={nameError}>
          <input
            className={styles.input}
            value={form.fullName}
            maxLength={200}
            onChange={(event) => {
              set('fullName', event.target.value);
              if (nameError && event.target.value.trim()) setNameError(undefined);
            }}
          />
        </Field>
        <Field label="Chức vụ">
          <input className={styles.input} value={form.title} maxLength={200} placeholder="Ví dụ: Trưởng phòng vật tư" onChange={(event) => set('title', event.target.value)} />
        </Field>
        <Field label="Điện thoại">
          <input className={styles.input} type="tel" value={form.phone} maxLength={50} onChange={(event) => set('phone', event.target.value)} />
        </Field>
        <Field label="Email">
          <input className={styles.input} type="email" value={form.email} maxLength={200} onChange={(event) => set('email', event.target.value)} />
        </Field>
        <Field label="Ghi chú" wide>
          <textarea className={styles.textarea} rows={2} value={form.note} maxLength={1000} onChange={(event) => set('note', event.target.value)} />
        </Field>
      </FormSection>
      <label className={styles.checkbox}>
        <input type="checkbox" checked={form.isPrimary} disabled={contact?.isPrimary || first} onChange={(event) => set('isPrimary', event.target.checked)} />
        Người liên hệ chính
      </label>
    </CrmDialog>
  );
}

function OpportunitiesTab({
  list,
  sort,
  onSortChange,
  pageSize,
  onPageSizeChange,
  onOpen,
  onCreate,
}: {
  list: ReturnType<typeof usePagedList<OpportunitySummary>>;
  sort: SortState | undefined;
  onSortChange: (sort: SortState | undefined) => void;
  pageSize: number;
  onPageSizeChange: (pageSize: number) => void;
  onOpen: (id: string) => void;
  onCreate?: () => void;
}) {
  const { people } = useCrm();
  const columns = useMemo<DataColumn<OpportunitySummary>[]>(
    () => [
      { title: 'Dự án bán hàng', dataIndex: 'name', width: 300, render: (value: string) => <PrimaryCell title={value} /> },
      {
        title: 'Giai đoạn',
        dataIndex: 'stageInfo',
        width: 170,
        render: (_: unknown, row) => <StatusPill tone={stageTone(row.stageInfo.semantic)}>{row.stageInfo.name}</StatusPill>,
      },
      { title: 'Xác suất', dataIndex: 'probability', width: 100, align: 'right', render: (value: number) => <NumberCell value={value} suffix="%" /> },
      { title: 'Giá trị dự kiến', dataIndex: 'expectedValue', width: 160, align: 'right', render: (value: number | null) => <MoneyCell value={value} /> },
      { title: 'Ngày chốt dự kiến', dataIndex: 'expectedCloseDate', width: 150, render: (value: string | null) => <DateCell value={value} /> },
      {
        title: 'Người phụ trách',
        dataIndex: 'ownerUserId',
        width: 190,
        render: (value: string) => <PersonChip name={value ? personName(people, value) : undefined} userId={value} />,
      },
      { title: 'Cập nhật', dataIndex: 'updatedAt', width: 140, render: (value: string) => <DateCell value={value} withTime /> },
    ],
    [people],
  );
  return (
    <Card
      flush
      title="Dự án bán hàng"
      icon={<Target size={16} />}
      extra={
        onCreate ? (
          <button type="button" className={styles.buttonPrimary} onClick={onCreate}>
            <Plus size={15} /> Thêm dự án bán hàng
          </button>
        ) : null
      }
    >
      <DataTable<OpportunitySummary>
        tableId="crm.customer.opportunities"
        aria-label="Bảng dự án bán hàng của khách"
        rowKey="id"
        columns={columns}
        rows={list.items}
        loading={list.loading}
        error={list.error}
        onRetry={list.reload}
        sort={sort}
        onSortChange={onSortChange}
        onRowClick={(row) => onOpen(row.id)}
        noun="dự án bán hàng"
        empty={{
          title: 'Chưa có dự án bán hàng nào',
          description: onCreate ? 'Tạo dự án để theo dõi cơ hội, báo giá và hợp đồng với khách này.' : undefined,
          icon: <Target size={22} />,
          action: onCreate ? (
            <button type="button" className={styles.buttonPrimary} onClick={onCreate}>
              <Plus size={15} /> Thêm dự án bán hàng
            </button>
          ) : undefined,
        }}
        pagination={{ page: list.page, total: list.total, pageSize, onChange: list.goTo, onPageSizeChange }}
      />
    </Card>
  );
}
