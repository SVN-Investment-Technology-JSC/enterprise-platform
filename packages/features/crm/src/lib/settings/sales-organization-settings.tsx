'use client';

/**
 * Cấu hình, thẻ "Tổ chức báo giá" (plan mục 16.4, task P3C6-05, D3-24, D3-25): danh mục công ty con, pháp nhân phát hành
 * báo giá. Bảng tên, MST, điện thoại, mặc định, trạng thái; thêm, sửa, đặt mặc định, tắt hoặc bật, xoá. Ngăn kéo form
 * chia nhóm, kiểm bằng `validateSalesOrganization` trước khi gọi API; logo tải như ảnh của trình thiết kế bố cục, xem
 * trước ngay trong form. Server kiểm quyền `crm.manage` và kiểm lại dữ liệu.
 */
import {
  SALES_ORGANIZATION_FIELD_LABELS,
  SALES_ORGANIZATION_LIMITS,
  SALES_ORGANIZATION_REQUIRED_FIELDS,
  validateSalesOrganization,
  type SalesOrganization,
  type SalesOrganizationError,
  type SalesOrganizationField,
  type SalesOrganizationSummary,
  type SaveSalesOrganizationRequest,
} from '@enterprise-platform/contracts-crm';
import { toast, VnNumberInput } from '@enterprise-platform/shared-ui';
import { Building2, ImagePlus, Pencil, Plus, Star, Trash2, X, ZoomIn } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import {
  createSalesOrganization,
  deleteSalesOrganization,
  errorMessage,
  getSalesOrganization,
  listSalesOrganizations,
  updateSalesOrganization,
  type CrmApiError,
} from '../crm-api';
import { useCrm } from '../crm-context';
import { readLayoutImage } from '../quote-layout/layout-image';
import { clearSalesOrganizationCache } from '../quotes/use-sales-organizations';
import styles from '../sales.module.scss';
import {
  actionsColumn,
  Card,
  CodeCell,
  DataTable,
  FilePreview,
  FilterBar,
  FormSection,
  IconAction,
  LoadingState,
  PrimaryCell,
  SearchInput,
  TextCell,
  type DataColumn,
} from '../ui';
import local from './sales-organization-settings.module.scss';
import { ActiveSwitch, SettingsHeader } from './settings-kit';
import { filterBySearch } from './settings.model';

type TextField = keyof typeof SALES_ORGANIZATION_LIMITS;
type FormTexts = Readonly<Record<TextField, string>>;

/** Các nhóm ô trong ngăn kéo; ô rộng chiếm cả hàng. */
const FORM_SECTIONS: readonly { title: string; hint?: string; fields: readonly { field: TextField; wide?: boolean }[] }[] = [
  { title: 'Pháp nhân', fields: [{ field: 'name', wide: true }, { field: 'shortName' }, { field: 'code' }, { field: 'taxCode' }] },
  { title: 'Liên hệ', fields: [{ field: 'address', wide: true }, { field: 'phone' }, { field: 'email' }, { field: 'website' }] },
  {
    title: 'Tài khoản và người đại diện',
    hint: 'In ở chân báo giá khi mẫu có các ô này.',
    fields: [{ field: 'bankAccount' }, { field: 'bankName' }, { field: 'representative' }, { field: 'representativeTitle' }],
  },
];
const FORM_FIELDS = FORM_SECTIONS.flatMap((section) => section.fields);

const REQUIRED = new Set<string>(SALES_ORGANIZATION_REQUIRED_FIELDS);

const label = (field: SalesOrganizationField) => SALES_ORGANIZATION_FIELD_LABELS[field];

function textsOf(row?: SalesOrganization): FormTexts {
  return Object.fromEntries(FORM_FIELDS.map(({ field }) => [field, row?.[field] ?? ''])) as FormTexts;
}

/** Thân tạo hoặc sửa: đủ các trường (PATCH gửi đủ như tạo). */
export function organizationBody(
  texts: FormTexts,
  extra: { logo: string | null; isDefault: boolean; active: boolean; sortOrder: string },
): SaveSalesOrganizationRequest {
  const optional = (value: string) => value.trim() || null;
  return {
    code: optional(texts.code),
    name: texts.name.trim(),
    shortName: optional(texts.shortName),
    address: texts.address.trim(),
    taxCode: texts.taxCode.trim(),
    phone: texts.phone.trim(),
    email: texts.email.trim(),
    website: optional(texts.website),
    bankAccount: optional(texts.bankAccount),
    bankName: optional(texts.bankName),
    representative: optional(texts.representative),
    representativeTitle: optional(texts.representativeTitle),
    logo: extra.logo,
    isDefault: extra.isDefault,
    active: extra.active,
    sortOrder: extra.sortOrder.trim() === '' ? 0 : Number(extra.sortOrder),
  };
}

/** Thân sửa từ chi tiết đã lưu, đè phần đổi (đặt mặc định, tắt, bật). */
function bodyFromSaved(row: SalesOrganization, change: { isDefault?: boolean; active?: boolean }): SaveSalesOrganizationRequest {
  return {
    ...organizationBody(textsOf(row), { logo: row.logo, isDefault: row.isDefault, active: row.active, sortOrder: String(row.sortOrder) }),
    ...change,
  };
}

/** Lỗi đầu tiên theo từng trường. */
function errorMap(errors: readonly SalesOrganizationError[] | undefined): Partial<Record<SalesOrganizationField, string>> {
  const map: Partial<Record<SalesOrganizationField, string>> = {};
  for (const error of errors ?? []) if (!map[error.field]) map[error.field] = error.message;
  return map;
}

export function SalesOrganizationSettings() {
  const { capabilities } = useCrm();
  const canManage = capabilities.isTenantAdmin || capabilities.canManage;
  const [items, setItems] = useState<SalesOrganizationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [editing, setEditing] = useState<SalesOrganizationSummary | 'new' | null>(null);
  const [busyId, setBusyId] = useState<string>();
  const [search, setSearch] = useState('');

  const reload = useCallback(() => {
    setLoading(true);
    listSalesOrganizations(true)
      .then((rows) => {
        setItems([...rows].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'vi')));
        setError(undefined);
      })
      .catch((cause) => setError(errorMessage(cause, 'Không tải được danh sách tổ chức báo giá.')))
      .finally(() => setLoading(false));
  }, []);
  useEffect(reload, [reload]);

  /** Sau mọi thay đổi: tải lại bảng và bỏ cache để màn báo giá trong phiên đọc bản mới. */
  const changed = useCallback(() => {
    clearSalesOrganizationCache();
    reload();
  }, [reload]);

  const patch = useCallback(
    async (row: SalesOrganizationSummary, change: { isDefault?: boolean; active?: boolean }, done: string) => {
      setBusyId(row.id);
      try {
        // Danh sách không có logo: đọc chi tiết để gửi đủ trường, không làm mất logo.
        const saved = await getSalesOrganization(row.id);
        await updateSalesOrganization(row.id, bodyFromSaved(saved, change));
        toast.success(done);
        changed();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không cập nhật được tổ chức báo giá.'));
      } finally {
        setBusyId(undefined);
      }
    },
    [changed],
  );

  const remove = useCallback(
    async (row: SalesOrganizationSummary) => {
      try {
        await deleteSalesOrganization(row.id);
        toast.success('Đã xoá tổ chức báo giá.');
        changed();
      } catch (cause) {
        toast.error(errorMessage(cause, 'Không xoá được tổ chức báo giá.'));
      }
    },
    [changed],
  );

  const columns: DataColumn<SalesOrganizationSummary>[] = [
    {
      title: 'Tên',
      dataIndex: 'name',
      width: 300,
      render: (value: string, row) => (
        <span className={local.nameCell}>
          <PrimaryCell title={value} sub={[row.code, row.shortName].filter(Boolean).join(' · ') || undefined} />
          {row.isDefault ? <StatusPill tone="success">Mặc định</StatusPill> : null}
        </span>
      ),
    },
    { title: 'MST', dataIndex: 'taxCode', width: 150, render: (value: string) => <CodeCell value={value} /> },
    { title: 'Điện thoại', dataIndex: 'phone', width: 150, render: (value: string) => <TextCell value={value} /> },
    { title: 'Email', dataIndex: 'email', width: 200, render: (value: string) => <TextCell value={value} /> },
    { title: 'Địa chỉ', dataIndex: 'address', width: 280, render: (value: string) => <TextCell value={value} /> },
    {
      title: 'Trạng thái',
      dataIndex: 'active',
      width: 150,
      render: (active: boolean, row) =>
        canManage ? (
          <ActiveSwitch
            checked={active}
            label={`Dùng tổ chức ${row.name}`}
            busy={busyId === row.id}
            onChange={() => void patch(row, { active: !row.active }, row.active ? 'Đã tắt tổ chức báo giá.' : 'Đã bật lại tổ chức báo giá.')}
          />
        ) : (
          <StatusPill tone={active ? 'success' : 'neutral'}>{active ? 'Đang dùng' : 'Đã tắt'}</StatusPill>
        ),
    },
  ];
  if (canManage) {
    columns.push(
      actionsColumn<SalesOrganizationSummary>(
        (row) => (
          <>
            <IconAction label="Sửa" icon={<Pencil size={15} />} onClick={() => setEditing(row)} />
            {!row.isDefault && row.active ? (
              <IconAction
                label="Đặt mặc định"
                icon={<Star size={15} />}
                disabled={busyId === row.id}
                onClick={() => void patch(row, { isDefault: true }, 'Đã đặt tổ chức mặc định.')}
              />
            ) : null}
            <IconAction
              label="Xoá"
              icon={<Trash2 size={15} />}
              danger
              confirm={{
                title: 'Xoá tổ chức báo giá?',
                description: row.inUse ? 'Tổ chức đã có báo giá, chỉ tắt được.' : 'Không hoàn tác được.',
                okText: 'Xoá',
                onConfirm: () => remove(row),
              }}
            />
          </>
        ),
        112,
      ),
    );
  }

  const rows = filterBySearch(items, search, (row) => [row.name, row.shortName, row.code, row.taxCode, row.phone, row.email]);
  const add = canManage ? (
    <button type="button" className={styles.buttonPrimary} onClick={() => setEditing('new')}>
      <Plus size={15} /> Thêm tổ chức
    </button>
  ) : null;

  return (
    <>
      <SettingsHeader
        tab="sales-organizations"
        count={loading && !items.length ? undefined : items.length}
        description="Công ty con, pháp nhân đứng tên trên báo giá. Tổ chức mặc định được chọn sẵn khi lập báo giá mới."
        actions={add}
      />
      <Card flush aria-label="Tổ chức báo giá">
        <FilterBar active={Boolean(search)} onReset={() => setSearch('')}>
          <SearchInput value={search} onChange={setSearch} placeholder="Tìm theo tên, mã số thuế, điện thoại…" aria-label="Tìm tổ chức báo giá" />
        </FilterBar>
        <DataTable<SalesOrganizationSummary>
          tableId="crm.settings.sales-organizations"
          aria-label="Bảng tổ chức báo giá"
          rowKey="id"
          columns={columns}
          rows={rows}
          loading={loading}
          error={error}
          onRetry={reload}
          clientSort
          noun="tổ chức"
          onRowClick={canManage ? (row) => setEditing(row) : undefined}
          empty={
            search
              ? { title: 'Không có tổ chức phù hợp', description: 'Thử tìm bằng từ khác.' }
              : { title: 'Chưa có tổ chức báo giá nào', description: canManage ? 'Thêm pháp nhân đứng tên trên báo giá.' : undefined, icon: <Building2 size={22} />, action: add ?? undefined }
          }
        />
      </Card>
      {editing && canManage ? (
        <SalesOrganizationDialog
          row={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            changed();
          }}
        />
      ) : null}
    </>
  );
}

function SalesOrganizationDialog({ row, onClose, onSaved }: { row?: SalesOrganizationSummary; onClose: () => void; onSaved: () => void }) {
  // Sửa: đọc chi tiết (có logo) trước khi hiện form.
  const [saved, setSaved] = useState<SalesOrganization | null | undefined>(row ? undefined : null);
  const [loadError, setLoadError] = useState<string>();

  useEffect(() => {
    if (!row) return undefined;
    let active = true;
    getSalesOrganization(row.id)
      .then((detail) => active && setSaved(detail))
      .catch((cause) => active && setLoadError(errorMessage(cause, 'Không tải được tổ chức báo giá.')));
    return () => {
      active = false;
    };
  }, [row]);

  if (row && saved === undefined) {
    return (
      <CrmDialog open drawer wide title="Sửa tổ chức báo giá" subtitle={row.name} error={loadError} submitDisabled onClose={onClose} onSubmit={() => undefined}>
        {loadError ? <p className={styles.muted}>Đóng ngăn này rồi thử lại.</p> : <LoadingState lines={8} />}
      </CrmDialog>
    );
  }
  return <SalesOrganizationForm saved={saved ?? undefined} onClose={onClose} onSaved={onSaved} />;
}

function SalesOrganizationForm({ saved, onClose, onSaved }: { saved?: SalesOrganization; onClose: () => void; onSaved: () => void }) {
  const initialTexts = useRef(textsOf(saved)).current;
  const [texts, setTexts] = useState<FormTexts>(initialTexts);
  const [logo, setLogo] = useState<string | null>(saved?.logo ?? null);
  const [isDefault, setIsDefault] = useState(saved?.isDefault ?? false);
  const [sortOrder, setSortOrder] = useState(saved ? String(saved.sortOrder) : '');
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<SalesOrganizationField, string>>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [logoBusy, setLogoBusy] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const fileInput = useRef<HTMLInputElement | null>(null);

  const dirty =
    JSON.stringify(texts) !== JSON.stringify(initialTexts) ||
    logo !== (saved?.logo ?? null) ||
    isDefault !== (saved?.isDefault ?? false) ||
    sortOrder !== (saved ? String(saved.sortOrder) : '');

  const setText = (field: TextField, value: string) => {
    setTexts((current) => ({ ...current, [field]: value }));
    setFieldErrors((current) => ({ ...current, [field]: undefined }));
  };

  async function pickLogo(file: File | undefined) {
    if (!file) return;
    setLogoBusy(true);
    const result = await readLayoutImage(file);
    setLogoBusy(false);
    if (result.ok) {
      setLogo(result.dataUrl);
      setFieldErrors((current) => ({ ...current, logo: undefined }));
    } else {
      setFieldErrors((current) => ({ ...current, logo: result.message }));
    }
  }

  async function submit() {
    if (sortOrder.trim() && !/^\d+$/.test(sortOrder.trim())) {
      setFieldErrors({ sortOrder: 'Thứ tự là số nguyên từ 0 đến 9999.' });
      return setError('Thứ tự là số nguyên từ 0 đến 9999.');
    }
    const body = organizationBody(texts, { logo, isDefault, active: saved?.active ?? true, sortOrder });
    const checked = validateSalesOrganization(body);
    if (!checked.ok) {
      setFieldErrors(errorMap(checked.errors));
      return setError(checked.errors[0]?.message);
    }
    setFieldErrors({});
    setError(undefined);
    setSubmitting(true);
    try {
      if (saved) await updateSalesOrganization(saved.id, body);
      else await createSalesOrganization(body);
      toast.success(saved ? 'Đã lưu tổ chức báo giá.' : 'Đã thêm tổ chức báo giá.');
      onSaved();
    } catch (cause) {
      setFieldErrors(errorMap((cause as CrmApiError | undefined)?.fieldErrors));
      setError(errorMessage(cause, 'Không lưu được tổ chức báo giá.'));
      setSubmitting(false);
    }
  }

  return (
    <CrmDialog
      open
      drawer
      wide
      title={saved ? 'Sửa tổ chức báo giá' : 'Thêm tổ chức báo giá'}
      subtitle={saved ? saved.name : 'Các ô có dấu * là bắt buộc.'}
      dirty={dirty}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {FORM_SECTIONS.map((section) => (
        <FormSection key={section.title} title={section.title} hint={section.hint}>
          {section.fields.map(({ field, wide }) => (
            <Field key={field} label={label(field)} required={REQUIRED.has(field)} error={fieldErrors[field]} wide={wide}>
              <input
                className={styles.input}
                value={texts[field]}
                maxLength={SALES_ORGANIZATION_LIMITS[field]}
                aria-invalid={fieldErrors[field] ? true : undefined}
                inputMode={field === 'phone' ? 'tel' : field === 'email' ? 'email' : undefined}
                onChange={(event) => setText(field, event.target.value)}
              />
            </Field>
          ))}
        </FormSection>
      ))}
      <FormSection title="Hiển thị trên báo giá">
        <div className={local.logoField}>
          <span className={styles.fieldLabel}>{label('logo')}</span>
          <div className={local.logoRow}>
            {logo ? (
              <button type="button" className={local.logoPreviewButton} aria-label="Xem logo cỡ lớn" title="Xem logo cỡ lớn" onClick={() => setPreviewing(true)}>
                <span className={local.logoPreview}>
                  <img src={logo} alt="Logo tổ chức" />
                </span>
              </button>
            ) : (
              <button type="button" className={local.logoEmpty} disabled={logoBusy} onClick={() => fileInput.current?.click()}>
                <ImagePlus size={20} aria-hidden="true" />
                <span>{logoBusy ? 'Đang xử lý…' : 'Chọn ảnh logo'}</span>
              </button>
            )}
            <div className={local.logoActions}>
              {logo ? (
                <>
                  <button type="button" className={styles.buttonGhost} disabled={logoBusy} onClick={() => fileInput.current?.click()}>
                    <ImagePlus size={14} aria-hidden="true" /> {logoBusy ? 'Đang xử lý…' : 'Đổi logo'}
                  </button>
                  <button type="button" className={styles.buttonGhost} onClick={() => setPreviewing(true)}>
                    <ZoomIn size={14} aria-hidden="true" /> Xem lớn
                  </button>
                  <button type="button" className={styles.buttonDangerGhost} onClick={() => setLogo(null)}>
                    <X size={14} aria-hidden="true" /> Bỏ logo
                  </button>
                </>
              ) : null}
            </div>
            <input
              ref={fileInput}
              type="file"
              accept="image/png,image/jpeg"
              hidden
              aria-label="Tải logo"
              data-testid="organization-logo-input"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                void pickLogo(file);
              }}
            />
          </div>
          {fieldErrors.logo ? (
            <span className={styles.fieldError} role="alert">
              {fieldErrors.logo}
            </span>
          ) : (
            <span className={styles.fieldHint}>PNG hoặc JPEG, nền trong suốt in đẹp nhất.</span>
          )}
        </div>
        <Field label={label('sortOrder')} hint="Số nhỏ đứng trước trong ô chọn tổ chức" error={fieldErrors.sortOrder}>
          <VnNumberInput className={styles.input} maxDecimals={0} maxLength={5} value={sortOrder} onChange={setSortOrder} />
        </Field>
        <div className={styles.field}>
          <span className={styles.fieldLabel}>Mặc định</span>
          <label className={styles.checkbox}>
            <input type="checkbox" checked={isDefault} onChange={(event) => setIsDefault(event.target.checked)} />
            Chọn sẵn khi lập báo giá mới
          </label>
        </div>
      </FormSection>
      {previewing && logo ? (
        <FilePreview
          files={[{ id: 'logo', name: 'Logo tổ chức.png', contentType: logo.startsWith('data:image/jpeg') ? 'image/jpeg' : 'image/png', resolveUrl: () => Promise.resolve(logo) }]}
          index={0}
          onIndexChange={() => undefined}
          onClose={() => setPreviewing(false)}
        />
      ) : null}
    </CrmDialog>
  );
}
