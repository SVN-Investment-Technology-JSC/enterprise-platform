'use client';

import {
  CONTRACT_STATUSES,
  type Contract,
  type ContractStatus,
  type CreateContractRequest,
  type CreateCustomerRequest,
  type Customer,
  type CustomerSummary,
  type DocumentSummary,
  type ProjectSummary,
  type UpdateContractRequest,
  type UpdateCustomerRequest,
  isSelectableProjectStatus,
} from '@enterprise-platform/contracts-workspace';
import { SearchableSelect, downloadFromUrl } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Download, FileText, Pencil, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { formatVnd, formatVndWhileTyping, parseVndInput, toVndInput } from '../money';
import { explicitTableStyle, useColumnOrder, useColumnWidths } from '../column-order';
import * as api from '../workspace-api';
import { CONTRACT_STATUS_LABELS, CONTRACT_STATUS_TONE, formatDate } from '../workspace-labels';
import styles from '../workspace.module.scss';
import { ErrorToast } from './error-toast';
import { Dialog, Field } from './dialog';
import { Confirm } from './confirm-box';
import { ReorderableTh, ResetColumnLayoutButton } from './reorderable-th';
import { Tooltip } from './tooltip';
import { useFillViewportHeight } from './use-fill-viewport';

const messageOf = (cause: unknown, fallback: string): string =>
  (cause as { message?: string })?.message ?? fallback;

/** Huy hiệu trạng thái hợp đồng, cùng kiểu với các huy hiệu khác trong module. */
function ContractStatusBadge({ status }: { status: ContractStatus }) {
  const tone = CONTRACT_STATUS_TONE[status];
  return (
    <span className={styles.pill} style={{ background: tone.bg, color: tone.fg }}>
      {CONTRACT_STATUS_LABELS[status]}
    </span>
  );
}

/** Cột bảng hợp đồng theo thứ tự mặc định; cột Thao tác luôn đứng cuối, không kéo. */
const CONTRACT_COLUMNS = ['code', 'name', 'project', 'status', 'value', 'signedDate'] as const;
const CONTRACT_COLUMN_DEFAULTS: readonly string[] = CONTRACT_COLUMNS;
const CONTRACT_COLUMN_PINNED: readonly string[] = ['code'];
/** Bề rộng cột Thao tác (hai nút 32px, khoảng cách 12px, lề 12px hai bên) khi bảng ở chế độ độ rộng tường minh. */
const CONTRACT_ACTIONS_WIDTH = 100;
const CONTRACT_COLUMN_LABELS: Record<string, string> = {
  code: 'Mã',
  name: 'Tên hợp đồng',
  project: 'Dự án',
  status: 'Trạng thái',
  value: 'Giá trị',
  signedDate: 'Ngày ký',
};

export interface CustomersViewProps {
  /**
   * Bật chế độ "ngữ cảnh dự án": chỉ hiện đúng một khách hàng (của dự án đang
   * mở), không có danh sách trái và không có nút "Thêm khách hàng". Vắng prop
   * này là trang Khách hàng đầy đủ như cũ.
   */
  readonly scoped?: boolean;
  /** Khách hàng chủ quản của dự án đang mở; rỗng nghĩa là dự án chưa gắn khách hàng. */
  readonly scopeCustomerId?: string;
  /**
   * Dự án đang mở (chỉ ở chế độ scoped). Có thì hiện thêm mục "Tài liệu khách
   * hàng" của chính dự án đó bên cạnh hợp đồng.
   */
  readonly scopeProjectId?: string;
  /** Mở chi tiết một dự án (khi bấm liên kết dự án của hợp đồng). */
  readonly onOpenProject?: (projectId: string) => void;
  /**
   * Tenant bật Bán hàng (D1): khách hàng do Bán hàng quản lý, ở đây chỉ xem
   * (không thêm, sửa, xoá khách). Hợp đồng vẫn quản lý ở Workspace như cũ.
   */
  readonly customersReadOnly?: boolean;
  /** Được tạo, sửa khách hàng và hợp đồng (`workspace.customer.write`). Mặc định bật; server kiểm lại. */
  readonly canWriteCustomers?: boolean;
  /** Được xoá khách hàng và hợp đồng (`workspace.customer.delete`). Mặc định bật; server kiểm lại. */
  readonly canDeleteCustomers?: boolean;
}

/** Trang Bán hàng, nơi tạo và sửa khách hàng khi tenant bật phân hệ này. */
const CRM_CUSTOMERS_PATH = '/modules/crm';

/** Ghi chú cho màn khách hàng chỉ đọc: khách hàng sửa ở Bán hàng. */
function CrmManagedNotice() {
  return (
    <p className={styles.notice} role="status">
      Khách hàng do phân hệ CRM quản lý; ở đây chỉ xem. Thêm hoặc sửa khách hàng tại{' '}
      <a href={CRM_CUSTOMERS_PATH}>CRM</a>.
    </p>
  );
}

export function CustomersView({
  scoped = false,
  scopeCustomerId,
  scopeProjectId,
  onOpenProject,
  customersReadOnly = false,
  canWriteCustomers = true,
  canDeleteCustomers = true,
}: CustomersViewProps = {}) {
  const [customers, setCustomers] = useState<readonly CustomerSummary[]>([]);
  const [listLoaded, setListLoaded] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const [detail, setDetail] = useState<{
    customer: Customer;
    contracts: readonly Contract[];
  }>();
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [error, setError] = useState<string>();
  /** Tài liệu khách hàng của dự án đang mở (chỉ chế độ scoped). */
  const [customerDocs, setCustomerDocs] = useState<readonly DocumentSummary[]>([]);
  /** Dự án để chọn trong form hợp đồng và tra tên hiện trong bảng. */
  const [projects, setProjects] = useState<readonly ProjectSummary[]>([]);

  const columns = useColumnOrder(
    'customers',
    undefined,
    CONTRACT_COLUMN_DEFAULTS,
    CONTRACT_COLUMN_PINNED,
  );
  const sizing = useColumnWidths('customers', undefined, CONTRACT_COLUMN_DEFAULTS);
  const explicitStyle = explicitTableStyle(columns.order, sizing.widths);
  const tableStyle = explicitStyle
    ? {
        ...explicitStyle,
        width: explicitStyle.width + CONTRACT_ACTIONS_WIDTH,
        minWidth: explicitStyle.minWidth + CONTRACT_ACTIONS_WIDTH,
      }
    : undefined;

  const [customerForm, setCustomerForm] = useState<{ open: boolean; edit?: Customer }>({
    open: false,
  });
  const [contractForm, setContractForm] = useState<{ open: boolean; edit?: Contract }>({
    open: false,
  });

  const reloadList = useCallback(async (query: string) => {
    try {
      const items = await api.listCustomers(query || undefined);
      setCustomers(items);
      setError(undefined);
    } catch (cause) {
      setError(messageOf(cause, 'Không tải được danh sách khách hàng.'));
    } finally {
      setListLoaded(true);
    }
  }, []);

  // Gõ vào ô tìm kiếm thì hỏi lại server, nhưng chờ một nhịp để không gọi mỗi phím.
  useEffect(() => {
    const timer = setTimeout(() => void reloadList(search), 250);
    return () => clearTimeout(timer);
  }, [search, reloadList]);

  const openCustomer = useCallback(async (id: string) => {
    setSelectedId(id);
    setLoadingDetail(true);
    try {
      const data = await api.getCustomer(id);
      setDetail({ customer: data.customer, contracts: data.contracts });
      setError(undefined);
    } catch (cause) {
      setDetail(undefined);
      setError(messageOf(cause, 'Không tải được khách hàng.'));
    } finally {
      setLoadingDetail(false);
    }
  }, []);

  const refreshDetail = useCallback(async () => {
    if (selectedId) await openCustomer(selectedId);
  }, [selectedId, openCustomer]);

  // Ngữ cảnh dự án: mở thẳng khách hàng của dự án đang xem, không qua danh sách.
  useEffect(() => {
    if (scoped && scopeCustomerId) void openCustomer(scopeCustomerId);
  }, [scoped, scopeCustomerId, openCustomer]);

  // Tài liệu khách hàng của dự án đang mở. Chỉ lấy ở chế độ scoped — trang
  // Khách hàng đầy đủ không gắn với một dự án nào.
  useEffect(() => {
    if (!scoped || !scopeProjectId) {
      setCustomerDocs([]);
      return;
    }
    let alive = true;
    api
      .listDocuments({ projectId: scopeProjectId, audience: 'customer' })
      .then((page) => alive && setCustomerDocs(page.items))
      .catch(() => alive && setCustomerDocs([]));
    return () => {
      alive = false;
    };
  }, [scoped, scopeProjectId]);

  // Danh sách dự án: nạp một lần để làm ô chọn trong form và tra tên trong bảng.
  useEffect(() => {
    let alive = true;
    api
      .listAllProjects()
      .then((items) => alive && setProjects(items))
      .catch(() => alive && setProjects([]));
    return () => {
      alive = false;
    };
  }, []);

  const projectNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of projects) map.set(project.id, project.name);
    return map;
  }, [projects]);

  const openDocument = useCallback(async (documentId: string) => {
    try {
      const ticket = await api.getDownloadTicket(documentId);
      downloadFromUrl(ticket.downloadUrl, ticket.fileName);
    } catch (cause) {
      setError(messageOf(cause, 'Không mở được tài liệu.'));
    }
  }, []);

  const selectedSummary = useMemo(
    () => customers.find((customer) => customer.id === selectedId),
    [customers, selectedId],
  );

  /* ----------------------------------------------------- Khách hàng (CRUD) */

  const handleCreateCustomer = useCallback(
    async (body: CreateCustomerRequest) => {
      const created = await api.createCustomer(body);
      await reloadList(search);
      await openCustomer(created.id);
    },
    [reloadList, search, openCustomer],
  );

  const handleUpdateCustomer = useCallback(
    async (id: string, body: UpdateCustomerRequest) => {
      await api.updateCustomer(id, body);
      await reloadList(search);
      await refreshDetail();
    },
    [reloadList, search, refreshDetail],
  );

  const handleDeleteCustomer = useCallback(
    async (id: string) => {
      try {
        await api.deleteCustomer(id);
        setDetail(undefined);
        setSelectedId(undefined);
        await reloadList(search);
        setError(undefined);
      } catch (cause) {
        // Server chặn khi khách hàng còn hợp đồng hoặc dự án: nói rõ cho người dùng.
        setError(messageOf(cause, 'Không xoá được khách hàng.'));
      }
    },
    [reloadList, search],
  );

  /* -------------------------------------------------------- Hợp đồng (CRUD) */

  const handleCreateContract = useCallback(
    async (body: CreateContractRequest) => {
      await api.createContract(body);
      await refreshDetail();
      await reloadList(search);
    },
    [refreshDetail, reloadList, search],
  );

  const handleUpdateContract = useCallback(
    async (id: string, body: UpdateContractRequest) => {
      await api.updateContract(id, body);
      await refreshDetail();
    },
    [refreshDetail],
  );

  const handleDeleteContract = useCallback(
    async (id: string) => {
      try {
        await api.deleteContract(id);
        await refreshDetail();
        await reloadList(search);
        setError(undefined);
      } catch (cause) {
        setError(messageOf(cause, 'Không xoá được hợp đồng.'));
      }
    },
    [refreshDetail, reloadList, search],
  );

  /* ------------------------------------------------------------- Render */

  // Khung chiếm đúng phần cao còn lại của màn hình (thay cho con số tính cứng trong SCSS).
  const splitRef = useRef<HTMLDivElement>(null);
  useFillViewportHeight(splitRef);

  return (
    <div ref={splitRef} className={scoped ? styles.scopePane : styles.taskSplit}>
      {scoped ? null : (
      <section className={styles.taskListPane} aria-label="Danh sách khách hàng">
        {customersReadOnly ? <CrmManagedNotice /> : null}
        <div className={styles.taskListHead}>
          {customersReadOnly || !canWriteCustomers ? null : (
          <button
            type="button"
            className={styles.buttonPrimary}
            onClick={() => setCustomerForm({ open: true })}
          >
            <Plus size={15} /> Thêm khách hàng
          </button>
          )}
          <Tooltip content="Tải lại">
            <button
              type="button"
              className={styles.iconButton}
              aria-label="Tải lại"
              onClick={() => void reloadList(search)}
            >
              <RefreshCw size={15} />
            </button>
          </Tooltip>
        </div>

        <div className={styles.taskListFilters} style={{ gridTemplateColumns: '1fr' }}>
          <label className={styles.taskSearch}>
            <Search size={14} aria-hidden />
            <input
              value={search}
              placeholder="Tìm theo mã hoặc tên"
              aria-label="Tìm khách hàng"
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>

        {error && !detail ? (
          <p role="alert" className={styles.alert}>
            {error}
          </p>
        ) : null}

        <ul className={styles.taskList}>
          {customers.map((customer) => {
            const active = customer.id === selectedId;
            return (
              <li key={customer.id}>
                <button
                  type="button"
                  className={active ? styles.taskRowActive : styles.taskRow}
                  onClick={() => void openCustomer(customer.id)}
                >
                  <span className={styles.treeCode}>{customer.code}</span>
                  <Tooltip content={customer.name} side="top" align="start">
                    <span className={styles.taskRowTitle}>{customer.name}</span>
                  </Tooltip>
                  <span className={styles.taskRowMeta}>
                    <span className={styles.muted}>{customer.contractCount} hợp đồng</span>
                    <span className={styles.muted}>·</span>
                    <span className={styles.muted}>{customer.projectCount} dự án</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        {listLoaded && customers.length === 0 ? (
          <p className={styles.emptyRow}>
            {search ? 'Không có khách hàng nào khớp.' : 'Chưa có khách hàng nào.'}
          </p>
        ) : null}
        {!listLoaded ? <p className={styles.emptyRow}>Đang tải…</p> : null}
      </section>
      )}

      <section className={styles.taskDetailPane} aria-label="Chi tiết khách hàng">
        {!selectedId ? (
          <div className={styles.emptyState}>
            <p>
              {scoped
                ? 'Dự án này chưa gắn khách hàng.'
                : 'Chọn một khách hàng để xem chi tiết và hợp đồng.'}
            </p>
          </div>
        ) : loadingDetail && !detail ? (
          <p className={styles.muted}>Đang tải khách hàng…</p>
        ) : detail ? (
          <div className={styles.taskDetail}>
            <ErrorToast message={error} />

            <header className={styles.panelHeadRow}>
              <div>
                <h2 className={styles.detailHeading}>Khách hàng</h2>
                <div className={styles.taskRowTitle}>
                  <span className={styles.treeCode}>{detail.customer.code}</span>
                  {detail.customer.name}
                </div>
                <p className={styles.muted}>
                  {selectedSummary?.contractCount ?? detail.contracts.length} hợp đồng ·{' '}
                  {selectedSummary?.projectCount ?? 0} dự án
                </p>
              </div>
              {customersReadOnly || (!canWriteCustomers && !canDeleteCustomers) ? null : (
              <div className={styles.rowActions}>
                {canWriteCustomers ? (
                <button
                  type="button"
                  className={styles.buttonGhost}
                  onClick={() => setCustomerForm({ open: true, edit: detail.customer })}
                >
                  <Pencil size={15} /> Sửa
                </button>
                ) : null}
                {canDeleteCustomers ? (
                <Confirm
                  title="Bạn có chắc chắn muốn xoá khách hàng này?"
                  description="Chỉ xoá được khi khách hàng chưa có hợp đồng và dự án nào."
                  okText="Xoá"
                  okType="danger"
                  onConfirm={() => handleDeleteCustomer(detail.customer.id)}
                >
                  <button type="button" className={styles.buttonDanger}>
                    <Trash2 size={15} /> Xoá
                  </button>
                </Confirm>
                ) : null}
              </div>
              )}
            </header>
            {customersReadOnly && scoped ? <CrmManagedNotice /> : null}

            {detail.customer.note ? (
              <p className={styles.description}>{detail.customer.note}</p>
            ) : null}

            <div className={styles.panelHeadRow}>
              <h3 className={styles.subHeading}>Hợp đồng</h3>
              <div className={styles.rowActions}>
                <ResetColumnLayoutButton order={columns} sizing={sizing} />
                {canWriteCustomers ? (
                <button
                  type="button"
                  className={styles.buttonSmall}
                  onClick={() => setContractForm({ open: true })}
                >
                  <Plus size={14} /> Thêm hợp đồng
                </button>
                ) : null}
              </div>
            </div>

            {detail.contracts.length === 0 ? (
              <p className={styles.emptyRow}>Khách hàng này chưa có hợp đồng nào.</p>
            ) : (
              <div className={styles.tableCard}>
                <div className={styles.tableScroll}>
                  <table
                    className={`${styles.table} ${styles.contractTable}${
                      sizing.customized ? ` ${styles.columnsResized}` : ''
                    }`}
                    style={tableStyle}
                  >
                    <thead>
                      <tr>
                        {columns.order.map((id) => (
                          <ReorderableTh
                            key={id}
                            tableKey="customers"
                            id={id}
                            order={columns.order}
                            pinned={CONTRACT_COLUMN_PINNED}
                            onMove={columns.move}
                            sizing={sizing}
                            label={CONTRACT_COLUMN_LABELS[id] ?? id}
                            className={id === 'value' ? styles.numeric : undefined}
                          >
                            {CONTRACT_COLUMN_LABELS[id]}
                          </ReorderableTh>
                        ))}
                        <th
                          aria-label="Thao tác"
                          style={tableStyle ? { width: CONTRACT_ACTIONS_WIDTH } : undefined}
                        />
                      </tr>
                    </thead>
                    <tbody>
                      {detail.contracts.map((contract) => {
                        const cells: Record<string, ReactNode> = {
                              code: (
                          <td key="code" className={styles.cellNowrap}>{contract.code}</td>
                              ),
                              name: (
                          <td key="name" className={styles.contractName}>{contract.name}</td>
                              ),
                              project: (
                          <td key="project">
                            {contract.projectId ? (
                              <Tooltip content="Mở dự án">
                                <button
                                  type="button"
                                  className={styles.linkButton}
                                  onClick={() => onOpenProject?.(contract.projectId as string)}
                                >
                                  {projectNameById.get(contract.projectId) ?? 'Dự án'}
                                </button>
                              </Tooltip>
                            ) : (
                              <span className={styles.muted}>—</span>
                            )}
                          </td>
                              ),
                              status: (
                          <td key="status">
                            <ContractStatusBadge status={contract.status} />
                          </td>
                              ),
                              value: (
                          <td key="value" className={styles.numeric}>{formatVnd(contract.value)}</td>
                              ),
                              signedDate: (
                          <td key="signedDate" className={styles.cellNowrap}>
                            {contract.signedDate ? formatDate(contract.signedDate) : '—'}
                          </td>
                              ),
                        };
                        return (
                        <tr key={contract.id}>
                          {columns.order.map((id) => cells[id])}
                          <td>
                            <div className={styles.rowActions}>
                              {canWriteCustomers ? (
                              <Tooltip content="Sửa">
                                <button
                                  type="button"
                                  className={styles.iconButton}
                                  aria-label="Sửa hợp đồng"
                                  onClick={() => setContractForm({ open: true, edit: contract })}
                                >
                                  <Pencil size={15} />
                                </button>
                              </Tooltip>
                              ) : null}
                              {canDeleteCustomers ? (
                              <Confirm
                                title="Bạn có chắc chắn muốn xoá hợp đồng này?"
                                description="Hợp đồng bị xoá hẳn, không hoàn tác được."
                                okText="Xoá"
                                okType="danger"
                                onConfirm={() => handleDeleteContract(contract.id)}
                              >
                                <span className={styles.tooltipAnchor}>
                                  <Tooltip content="Xoá">
                                    <button type="button" className={styles.iconButton} aria-label="Xoá hợp đồng">
                                      <Trash2 size={15} />
                                    </button>
                                  </Tooltip>
                                </span>
                              </Confirm>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {scoped && scopeProjectId ? (
              <>
                <div className={styles.panelHeadRow}>
                  <h3 className={styles.subHeading}>Tài liệu khách hàng</h3>
                </div>
                {customerDocs.length === 0 ? (
                  <p className={styles.emptyRow}>
                    Dự án này chưa có tài liệu khách hàng nào.
                  </p>
                ) : (
                  <ul className={styles.customerDocList}>
                    {customerDocs.map((document) => (
                      <li key={document.id} className={styles.customerDocRow}>
                        <Tooltip content={document.name}>
                          <button
                            type="button"
                            className={styles.customerDocName}
                            onClick={() => void openDocument(document.id)}
                          >
                            <FileText size={15} aria-hidden />
                            <span className={styles.customerDocText}>{document.name}</span>
                          </button>
                        </Tooltip>
                        <Tooltip content="Tải xuống">
                          <button
                            type="button"
                            className={styles.iconButton}
                            aria-label={`Tải xuống ${document.name}`}
                            onClick={() => void openDocument(document.id)}
                          >
                            <Download size={15} />
                          </button>
                        </Tooltip>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : null}
          </div>
        ) : (
          <div className={styles.emptyState}>
            <p>{error ?? 'Không tải được khách hàng.'}</p>
          </div>
        )}
      </section>

      <CustomerFormDialog
        open={customerForm.open}
        customer={customerForm.edit}
        onClose={() => setCustomerForm({ open: false })}
        onCreate={handleCreateCustomer}
        onUpdate={(body) =>
          customerForm.edit
            ? handleUpdateCustomer(customerForm.edit.id, body)
            : Promise.resolve()
        }
      />

      <ContractFormDialog
        open={contractForm.open}
        contract={contractForm.edit}
        customerId={detail?.customer.id ?? ''}
        projects={projects}
        onClose={() => setContractForm({ open: false })}
        onCreate={handleCreateContract}
        onUpdate={(body) =>
          contractForm.edit
            ? handleUpdateContract(contractForm.edit.id, body)
            : Promise.resolve()
        }
      />
    </div>
  );
}

/* ========================================================================= */

interface CustomerFormDialogProps {
  readonly open: boolean;
  /** Rỗng nghĩa là tạo mới; có nghĩa là sửa khách hàng đó. */
  readonly customer?: Customer;
  readonly onClose: () => void;
  readonly onCreate: (body: CreateCustomerRequest) => Promise<void>;
  readonly onUpdate: (body: UpdateCustomerRequest) => Promise<void>;
}

function CustomerFormDialog({
  open,
  customer,
  onClose,
  onCreate,
  onUpdate,
}: CustomerFormDialogProps) {
  const [form, setForm] = useState({ code: '', name: '', note: '' });
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(
      customer
        ? { code: customer.code, name: customer.name, note: customer.note ?? '' }
        : { code: '', name: '', note: '' },
    );
    setError(undefined);
    setSubmitting(false);
  }, [open, customer]);

  const set = (patch: Partial<typeof form>) => setForm((current) => ({ ...current, ...patch }));

  const submit = async () => {
    setError(undefined);
    setSubmitting(true);
    try {
      if (customer) {
        await onUpdate({ name: form.name, note: form.note.trim() || null });
      } else {
        await onCreate({
          code: form.code.trim(),
          name: form.name,
          note: form.note.trim() || undefined,
        });
      }
      onClose();
    } catch (cause) {
      setError(messageOf(cause, 'Không lưu được khách hàng.'));
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={customer ? 'Sửa khách hàng' : 'Khách hàng mới'}
      subtitle={customer ? `Mã khách hàng ${customer.code} không thay đổi được.` : undefined}
      submitLabel={customer ? 'Lưu thay đổi' : 'Tạo khách hàng'}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {customer ? null : (
        <Field label="Mã khách hàng" required>
          <input
            value={form.code}
            required
            maxLength={32}
            placeholder="Ví dụ: KH-001"
            onChange={(event) => set({ code: event.target.value })}
          />
        </Field>
      )}

      <Field label="Tên khách hàng" required>
        <input
          value={form.name}
          required
          maxLength={180}
          onChange={(event) => set({ name: event.target.value })}
        />
      </Field>

      <Field label="Ghi chú">
        <textarea
          rows={3}
          value={form.note}
          onChange={(event) => set({ note: event.target.value })}
        />
      </Field>
    </Dialog>
  );
}

/* ========================================================================= */

interface ContractFormDialogProps {
  readonly open: boolean;
  /** Rỗng nghĩa là tạo mới; có nghĩa là sửa hợp đồng đó. */
  readonly contract?: Contract;
  /** Khách hàng chủ quản khi tạo hợp đồng mới. */
  readonly customerId: string;
  /** Dự án để chọn (tuỳ chọn) gắn vào hợp đồng. */
  readonly projects: readonly ProjectSummary[];
  readonly onClose: () => void;
  readonly onCreate: (body: CreateContractRequest) => Promise<void>;
  readonly onUpdate: (body: UpdateContractRequest) => Promise<void>;
}

interface ContractFormState {
  code: string;
  name: string;
  status: ContractStatus;
  /** Chuỗi người dùng gõ, có dấu chấm ngăn nghìn; đọc bằng `parseVndInput`. */
  value: string;
  signedDate: string;
  note: string;
  /** Dự án gắn với hợp đồng; rỗng nghĩa là không gắn. */
  projectId: string;
}

const emptyContractForm = (): ContractFormState => ({
  code: '',
  name: '',
  status: 'draft',
  value: '',
  signedDate: '',
  note: '',
  projectId: '',
});

function ContractFormDialog({
  open,
  contract,
  customerId,
  projects,
  onClose,
  onCreate,
  onUpdate,
}: ContractFormDialogProps) {
  const [form, setForm] = useState<ContractFormState>(emptyContractForm());
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm(
      contract
        ? {
            code: contract.code,
            name: contract.name,
            status: contract.status,
            value: toVndInput(contract.value),
            signedDate: contract.signedDate?.slice(0, 10) ?? '',
            note: contract.note ?? '',
            projectId: contract.projectId ?? '',
          }
        : emptyContractForm(),
    );
    setError(undefined);
    setSubmitting(false);
  }, [open, contract]);

  const set = (patch: Partial<ContractFormState>) =>
    setForm((current) => ({ ...current, ...patch }));

  const submit = async () => {
    setError(undefined);

    // Chuỗi rỗng là "không đặt"; chuỗi không đọc được phải báo lỗi chứ không lưu sai.
    const parsed = parseVndInput(form.value);
    if (parsed === undefined) {
      setError('Giá trị hợp đồng: không đọc được số.');
      return;
    }
    if ((parsed ?? 0) < 0) {
      setError('Giá trị hợp đồng không được là số âm.');
      return;
    }

    setSubmitting(true);
    try {
      if (contract) {
        await onUpdate({
          name: form.name,
          status: form.status,
          // `null` xoá giá trị đã đặt; số đọc được thì ghi đè.
          value: parsed,
          signedDate: form.signedDate || null,
          note: form.note.trim() || null,
          // `null` gỡ liên kết dự án; có id thì gắn lại.
          projectId: form.projectId || null,
        });
      } else {
        await onCreate({
          customerId,
          code: form.code.trim(),
          name: form.name,
          status: form.status,
          value: parsed ?? undefined,
          signedDate: form.signedDate || undefined,
          note: form.note.trim() || undefined,
          projectId: form.projectId || undefined,
        });
      }
      onClose();
    } catch (cause) {
      setError(messageOf(cause, 'Không lưu được hợp đồng.'));
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={contract ? 'Sửa hợp đồng' : 'Hợp đồng mới'}
      subtitle={
        contract ? `Mã hợp đồng ${contract.code} không thay đổi được.` : undefined
      }
      submitLabel={contract ? 'Lưu thay đổi' : 'Tạo hợp đồng'}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {contract ? null : (
        <Field label="Mã hợp đồng" required>
          <input
            value={form.code}
            required
            maxLength={32}
            placeholder="Ví dụ: HD-2026-001"
            onChange={(event) => set({ code: event.target.value })}
          />
        </Field>
      )}

      <Field label="Tên hợp đồng" required>
        <input
          value={form.name}
          required
          maxLength={180}
          onChange={(event) => set({ name: event.target.value })}
        />
      </Field>

      <div className={styles.fieldRow}>
        <Field label="Trạng thái">
          <SearchableSelect
            options={CONTRACT_STATUSES.map((status) => ({
              value: status,
              label: CONTRACT_STATUS_LABELS[status],
            }))}
            value={form.status}
            onChange={(value) => set({ status: value as ContractStatus })}
          />
        </Field>
        <Field label="Giá trị (VND)">
          <input
            inputMode="decimal"
            value={form.value}
            placeholder="Ví dụ 2.500.000.000"
            onChange={(event) => set({ value: formatVndWhileTyping(event.target.value) })}
          />
        </Field>
      </div>

      <div className={styles.fieldRow}>
        <Field label="Ngày ký">
          <DatePickerInput
            height={38}
            value={form.signedDate}
            onChange={(value) => set({ signedDate: value })}
          />
        </Field>
        <Field label="Dự án">
          <SearchableSelect
            clearable
            placeholder="Chọn dự án"
            // Chỉ chào mời dự án đang thực hiện; dự án đang gắn từ trước vẫn hiện để không mất lựa chọn.
            options={projects
              .filter((project) => isSelectableProjectStatus(project.status) || project.id === form.projectId)
              .map((project) => ({
              value: project.id,
              label: project.name,
              description: project.code,
            }))}
            value={form.projectId}
            onChange={(value) => set({ projectId: value })}
          />
        </Field>
      </div>

      <Field label="Ghi chú">
        <textarea
          rows={3}
          value={form.note}
          onChange={(event) => set({ note: event.target.value })}
        />
      </Field>
    </Dialog>
  );
}
