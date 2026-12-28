'use client';

import type {
  CrmCustomerOption,
  CustomerSummary,
  ProjectFromProposalResponse,
  ProjectProposalSource,
  ProposalItemType,
} from '@enterprise-platform/contracts-workspace';
import { useAssistantEmbed } from '@enterprise-platform/feature-module-shell';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { FileText, Loader2, Plus, Sparkles, Trash2, Upload } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  PROPOSAL_ACCEPT,
  PROPOSAL_ITEM_TYPE_LABELS,
  addChildItem,
  addRootItem,
  countDraftItems,
  draftError,
  draftFromProposal,
  draftToRequest,
  fileError,
  flattenDraft,
  matchCustomer,
  proposalErrorMessage,
  removeItem,
  updateItem,
  type DraftItem,
  type ProposalDraft,
} from '../project-proposal-model';
import * as api from '../workspace-api';
import styles from '../workspace.module.scss';
import own from './project-from-contract-dialog.module.scss';
import { Checkbox } from '../ui/checkbox';
import { DatePickField } from './date-pick-field';
import { Dialog, Field } from './dialog';
import { Input, Textarea } from './form-controls';

/** Bản nháp chuyển từ card Trợ lý sang trang Dự án ("Mở trong Dự án"), giữ trong `sessionStorage` của tab. */
export const PROPOSAL_DRAFT_STORAGE_KEY = 'workspace.projectProposalDraft';
const STORED_DRAFT_TTL_MS = 60 * 60 * 1000;

export interface StoredProposalDraft {
  readonly draft: ProposalDraft;
  readonly source: ProjectProposalSource;
  readonly savedAt: number;
}

export function readStoredProposalDraft(): StoredProposalDraft | undefined {
  try {
    const raw = window.sessionStorage.getItem(PROPOSAL_DRAFT_STORAGE_KEY);
    window.sessionStorage.removeItem(PROPOSAL_DRAFT_STORAGE_KEY);
    if (!raw) return undefined;
    const stored = JSON.parse(raw) as StoredProposalDraft;
    if (!stored?.draft || Date.now() - stored.savedAt > STORED_DRAFT_TTL_MS) return undefined;
    return stored;
  } catch {
    return undefined;
  }
}

type Step = 'source' | 'reading' | 'draft' | 'creating' | 'done';
type CrmFileChoice = { readonly kind: 'document'; readonly id: string } | { readonly kind: 'upload' } | { readonly kind: 'info' };

export interface ProjectFromContractDialogProps {
  readonly open: boolean;
  /** Hợp đồng Kinh doanh đang Hiệu lực (mở từ Kinh doanh hoặc card Trợ lý); vắng là tải tệp lên. */
  readonly crmContractId?: string;
  /** Bản nháp mang sang từ card Trợ lý: mở thẳng bước bản nháp. */
  readonly initialDraft?: StoredProposalDraft;
  /** Tenant bật Bán hàng: chọn khách ở Bán hàng. */
  readonly customersManagedByCrm?: boolean;
  /** Có quyền tạo hợp đồng Workspace (hiện lựa chọn lưu hợp đồng khi tải tệp). */
  readonly canWriteCustomers?: boolean;
  readonly onClose: () => void;
  /** Bấm "Mở dự án" ở bước kết quả. */
  readonly onOpenProject: (result: ProjectFromProposalResponse) => void;
  /** Dự án vừa tạo xong (trước khi người dùng bấm mở): trang cha nạp lại danh sách. */
  readonly onCreated?: (result: ProjectFromProposalResponse) => void;
}

/**
 * "Tạo dự án từ hợp đồng": 1) chọn nguồn (tệp hoặc hợp đồng Kinh doanh), 2) xem và sửa bản nháp AI đề xuất, 3) kết quả.
 * Không tạo gì trước khi người dùng bấm "Tạo dự án". Trong card Trợ lý (`useAssistantEmbed`) hộp thoại nằm tại chỗ.
 */
export function ProjectFromContractDialog({
  open,
  crmContractId,
  initialDraft,
  customersManagedByCrm = false,
  canWriteCustomers = true,
  onClose,
  onOpenProject,
  onCreated,
}: ProjectFromContractDialogProps) {
  const embedded = useAssistantEmbed();
  const [step, setStep] = useState<Step>('source');
  const [file, setFile] = useState<File>();
  const [crmChoice, setCrmChoice] = useState<CrmFileChoice>({ kind: 'info' });
  const [crmContract, setCrmContract] = useState<api.CrmContractBrief>();
  const [crmFiles, setCrmFiles] = useState<readonly api.CrmContractFile[]>([]);
  const [crmLoading, setCrmLoading] = useState(false);
  const [source, setSource] = useState<ProjectProposalSource>();
  const [draft, setDraft] = useState<ProposalDraft>();
  const [result, setResult] = useState<ProjectFromProposalResponse>();
  const [error, setError] = useState<string>();
  const abort = useRef<AbortController | undefined>(undefined);
  const fileInput = useRef<HTMLInputElement>(null);

  // Mở lại thì về trạng thái đầu (hoặc bản nháp mang sang).
  useEffect(() => {
    if (!open) return;
    setFile(undefined);
    setCrmChoice({ kind: 'info' });
    setResult(undefined);
    setError(undefined);
    if (initialDraft) {
      setDraft(initialDraft.draft);
      setSource(initialDraft.source);
      setStep('draft');
    } else {
      setDraft(undefined);
      setSource(undefined);
      setStep('source');
    }
  }, [open, initialDraft]);

  // Nguồn Kinh doanh: thẻ hợp đồng và các tệp đính kèm có thể đọc.
  useEffect(() => {
    if (!open || !crmContractId || initialDraft) return;
    let alive = true;
    setCrmLoading(true);
    Promise.all([api.loadCrmContractBrief(crmContractId), api.listCrmContractFiles(crmContractId).catch(() => [])])
      .then(([contract, files]) => {
        if (!alive) return;
        setCrmContract(contract);
        setCrmFiles(files);
        // Có tệp Word thì chọn sẵn tệp đó (đọc đủ điều khoản hơn chỉ dữ liệu hệ thống).
        const word = files.find((item) => /\.docx?$/i.test(item.fileName)) ?? files[0];
        setCrmChoice(word ? { kind: 'document', id: word.id } : { kind: 'info' });
      })
      .catch((cause) => alive && setError(proposalErrorMessage(cause, 'Không đọc được hợp đồng ở phân hệ Kinh doanh.')))
      .finally(() => alive && setCrmLoading(false));
    return () => {
      alive = false;
    };
  }, [open, crmContractId, initialDraft]);

  // Đóng hộp thoại hay rời trang khi đang đọc thì huỷ chờ.
  useEffect(() => () => abort.current?.abort(), []);

  const needsFile = !crmContractId || crmChoice.kind === 'upload';
  const canRead = Boolean(needsFile ? file : crmContract);

  const read = async () => {
    if (needsFile && file) {
      const problem = fileError(file);
      if (problem) {
        setError(problem);
        return;
      }
    }
    setError(undefined);
    setStep('reading');
    const controller = new AbortController();
    abort.current = controller;
    try {
      const proposal = await api.proposeProjectFromContract(
        {
          ...(needsFile && file ? { file } : {}),
          ...(crmContractId ? { crmContractId } : {}),
          ...(crmContractId && crmChoice.kind === 'document' ? { crmDocumentId: crmChoice.id } : {}),
        },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setDraft(draftFromProposal(proposal));
      setSource(proposal.source);
      setStep('draft');
    } catch (cause) {
      if (controller.signal.aborted) {
        setStep('source');
        return;
      }
      setError(proposalErrorMessage(cause));
      setStep('source');
    } finally {
      abort.current = undefined;
    }
  };

  const create = async () => {
    if (!draft) return;
    const problem = draftError(draft);
    if (problem) {
      setError(problem);
      return;
    }
    setError(undefined);
    setStep('creating');
    try {
      const created = await api.createProjectFromProposal(draftToRequest(draft));
      setResult(created);
      setStep('done');
      onCreated?.(created);
    } catch (cause) {
      setError(proposalErrorMessage(cause, 'Không tạo được dự án.'));
      setStep('draft');
    }
  };

  /** Card Trợ lý: mang bản nháp sang trang Dự án của chính tab này để sửa trên màn rộng. */
  const openInProjects = () => {
    if (!draft || !source) return;
    const stored: StoredProposalDraft = { draft, source, savedAt: Date.now() };
    try {
      window.sessionStorage.setItem(PROPOSAL_DRAFT_STORAGE_KEY, JSON.stringify(stored));
    } catch {
      setError('Không mang được bản nháp sang trang Dự án.');
      return;
    }
    const target = window.top ?? window;
    target.location.assign('/modules/workspace?fromProposalDraft=1#projects');
  };

  // Về bước chọn nguồn ngay, không chờ request tự kết thúc; kết quả đến muộn bị bỏ (xem `controller.signal.aborted`).
  const cancelReading = () => {
    abort.current?.abort();
    setStep('source');
  };

  const close = () => {
    abort.current?.abort();
    onClose();
  };

  const title = step === 'done' ? 'Đã tạo dự án' : 'Tạo dự án từ hợp đồng';
  const subtitle =
    step === 'source'
      ? 'AI đọc hợp đồng và đề xuất giai đoạn, công việc, mốc. Bạn xem và sửa bản nháp trước khi tạo.'
      : step === 'draft' || step === 'creating'
        ? 'Bản nháp do AI đề xuất: kiểm tra, sửa rồi bấm "Tạo dự án". Chưa có gì được tạo.'
        : undefined;

  return (
    <Dialog
      open={open}
      title={title}
      subtitle={subtitle}
      size={step === 'draft' || step === 'creating' ? 'extraWide' : 'default'}
      submitLabel={step === 'done' ? 'Mở dự án' : step === 'draft' || step === 'creating' ? 'Tạo dự án' : 'Đọc hợp đồng'}
      submittingLabel={step === 'creating' ? 'Đang tạo dự án…' : 'Đang đọc…'}
      submitting={step === 'creating'}
      submitDisabled={step === 'source' ? !canRead || crmLoading : false}
      cancelLabel={step === 'done' ? 'Đóng' : 'Huỷ'}
      hideFooter={step === 'reading'}
      guardDiscard={step !== 'done'}
      error={error}
      onClose={close}
      onSubmit={() => {
        if (step === 'source') void read();
        else if (step === 'draft') void create();
        else if (step === 'done' && result) onOpenProject(result);
      }}
    >
      {step === 'source' ? (
        <SourceStep
          crmContractId={crmContractId}
          crmContract={crmContract}
          crmFiles={crmFiles}
          crmLoading={crmLoading}
          crmChoice={crmChoice}
          onCrmChoice={(choice) => {
            setCrmChoice(choice);
            setError(undefined);
          }}
          file={file}
          fileInput={fileInput}
          onFile={(picked) => {
            setFile(picked);
            setError(picked ? fileError(picked) : undefined);
          }}
        />
      ) : null}

      {step === 'reading' ? (
        <div className={own.reading} role="status" aria-live="polite">
          <Loader2 size={28} className={own.spin} />
          <strong>Đang đọc hợp đồng…</strong>
          <span>Hợp đồng dài có thể mất 1 đến 3 phút. Vui lòng giữ cửa sổ này.</span>
          <button type="button" className={styles.buttonGhost} onClick={cancelReading}>
            Huỷ đọc
          </button>
        </div>
      ) : null}

      {(step === 'draft' || step === 'creating') && draft ? (
        <DraftStep
          draft={draft}
          source={source}
          disabled={step === 'creating'}
          customersManagedByCrm={customersManagedByCrm}
          canWriteCustomers={canWriteCustomers}
          onChange={(next) => {
            setDraft(next);
            setError(undefined);
          }}
          onOpenInProjects={embedded ? openInProjects : undefined}
        />
      ) : null}

      {step === 'done' && result ? <ResultStep result={result} /> : null}
    </Dialog>
  );
}

/* ========================================================================= Bước 1 */

function SourceStep({
  crmContractId,
  crmContract,
  crmFiles,
  crmLoading,
  crmChoice,
  onCrmChoice,
  file,
  fileInput,
  onFile,
}: {
  crmContractId?: string;
  crmContract?: api.CrmContractBrief;
  crmFiles: readonly api.CrmContractFile[];
  crmLoading: boolean;
  crmChoice: CrmFileChoice;
  onCrmChoice: (choice: CrmFileChoice) => void;
  file?: File;
  fileInput: React.RefObject<HTMLInputElement | null>;
  onFile: (file: File | undefined) => void;
}) {
  // Kéo tệp vào vùng nét đứt hoặc bấm để chọn; kiểm định dạng, dung lượng ở `onFile` như khi chọn bằng nút.
  const [dragging, setDragging] = useState(false);
  const open = () => fileInput.current?.click();
  const filePicker = (
    <div
      role="button"
      tabIndex={0}
      aria-label="Kéo tệp hợp đồng vào đây hoặc chọn từ máy"
      className={[styles.filePickerDrop, dragging ? styles.filePickerDropOver : ''].filter(Boolean).join(' ')}
      onClick={open}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      }}
      onDragOver={(event) => {
        event.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        const dropped = event.dataTransfer.files?.[0];
        if (dropped) onFile(dropped);
      }}
    >
      <input
        ref={fileInput}
        type="file"
        accept={PROPOSAL_ACCEPT}
        style={{ display: 'none' }}
        aria-label="Tệp hợp đồng"
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => {
          onFile(event.target.files?.[0]);
          // Cho chọn lại đúng tệp đó sau khi báo lỗi.
          event.target.value = '';
        }}
      />
      <span className={styles.filePickerIcon} aria-hidden>
        {file ? <FileText size={20} /> : <Upload size={20} />}
      </span>
      <span className={styles.filePickerText}>
        {file ? (
          <>
            <strong>{file.name}</strong> · {formatSize(file.size)}
            <br />
            <span className={styles.muted}>
              Kéo tệp khác vào đây hoặc <b>chọn tệp khác</b>
            </span>
          </>
        ) : (
          <>
            Kéo tệp hợp đồng vào đây hoặc <b>chọn từ máy</b>
            <br />
            <span className={styles.muted}>Word (.docx, .doc) hoặc PDF có chữ, tối đa 20 MB.</span>
          </>
        )}
      </span>
    </div>
  );

  if (!crmContractId) {
    return (
      <div className={own.sources}>
        <Field label="Tệp hợp đồng" required hint="Bản scan (ảnh chụp) chưa được hỗ trợ; vui lòng dùng bản Word của hợp đồng.">
          {filePicker}
        </Field>
      </div>
    );
  }

  return (
    <div className={own.sources}>
      <div className={own.sourceCard}>
        {crmLoading ? (
          <span className={styles.muted}>Đang tải hợp đồng…</span>
        ) : crmContract ? (
          <>
            <span className={own.sourceTitle}>
              {crmContract.code} · {crmContract.title}
            </span>
            <span className={styles.muted}>{crmContract.customerName}</span>
          </>
        ) : (
          <span className={styles.muted}>Không tải được hợp đồng.</span>
        )}
      </div>
      <div role="radiogroup" aria-label="Nội dung đọc">
        {crmFiles.map((item) => (
          <label key={item.id} className={own.option}>
            <input
              type="radio"
              name="proposal-source"
              checked={crmChoice.kind === 'document' && crmChoice.id === item.id}
              onChange={() => onCrmChoice({ kind: 'document', id: item.id })}
            />
            Tệp đính kèm: {item.fileName}
            {item.sizeBytes ? <span className={styles.muted}> · {formatSize(item.sizeBytes)}</span> : null}
          </label>
        ))}
        <label className={own.option}>
          <input type="radio" name="proposal-source" checked={crmChoice.kind === 'upload'} onChange={() => onCrmChoice({ kind: 'upload' })} />
          Tải tệp hợp đồng khác từ máy
        </label>
        {crmChoice.kind === 'upload' ? filePicker : null}
        <label className={own.option}>
          <input type="radio" name="proposal-source" checked={crmChoice.kind === 'info'} onChange={() => onCrmChoice({ kind: 'info' })} />
          Chỉ dùng thông tin hợp đồng trên hệ thống (dòng hàng, đợt thanh toán)
        </label>
      </div>
      <p className={styles.fieldHint}>Dữ liệu hợp đồng trên hệ thống luôn được đọc kèm. Đơn giá và giá trị không gửi cho AI.</p>
    </div>
  );
}

/* ========================================================================= Bước 2 */

interface CustomerChoice {
  readonly value: string;
  readonly label: string;
  readonly name: string;
}

function DraftStep({
  draft,
  source,
  disabled,
  customersManagedByCrm,
  canWriteCustomers,
  onChange,
  onOpenInProjects,
}: {
  draft: ProposalDraft;
  source?: ProjectProposalSource;
  disabled: boolean;
  customersManagedByCrm: boolean;
  canWriteCustomers: boolean;
  onChange: (draft: ProposalDraft) => void;
  onOpenInProjects?: () => void;
}) {
  const set = (patch: Partial<ProposalDraft>) => onChange({ ...draft, ...patch });
  const fromCrm = Boolean(source?.crmContractId);
  const lockedCustomer = fromCrm && Boolean(draft.crmCustomerId);
  const [customers, setCustomers] = useState<readonly CustomerChoice[]>([]);
  const [search, setSearch] = useState('');
  const suggested = useRef(false);
  // Bản nháp mới nhất cho lần gợi ý khách đầu tiên; không nạp lại danh sách khách mỗi lần sửa bản nháp.
  const latest = useRef({ draft, onChange });
  latest.current = { draft, onChange };

  // Danh sách khách để chọn; lần đầu thử chọn sẵn theo tên AI đọc được (không chắc thì để trống).
  useEffect(() => {
    if (lockedCustomer) return;
    let alive = true;
    const hint = latest.current.draft.customerHint;
    const load = customersManagedByCrm
      ? api
          .searchCrmCustomers(search.trim() || (suggested.current ? undefined : hint.slice(0, 60) || undefined))
          .then((result) =>
            result.items.map((item: CrmCustomerOption) => ({ value: item.crmCustomerId, label: `${item.code} · ${item.name}`, name: item.name })),
          )
      : api
          .listCustomers(search.trim() || undefined)
          .then((items: readonly CustomerSummary[]) => items.map((item) => ({ value: item.id, label: `${item.code} · ${item.name}`, name: item.name })));
    load
      .then((items) => {
        if (!alive) return;
        setCustomers(items);
        if (!suggested.current) {
          suggested.current = true;
          const { draft: current, onChange: apply } = latest.current;
          const match = hint ? matchCustomer(items, hint) : undefined;
          if (match && !current.customerId && !current.crmCustomerId) {
            apply(customersManagedByCrm ? { ...current, crmCustomerId: match.value } : { ...current, customerId: match.value });
          }
        }
      })
      .catch(() => alive && setCustomers([]));
    return () => {
      alive = false;
    };
  }, [customersManagedByCrm, lockedCustomer, search]);

  // Danh mục Nhóm dự án; AI đã gợi ý một nhóm có trong danh mục, người tạo đổi được.
  const [projectGroups, setProjectGroups] = useState<readonly string[]>([]);
  useEffect(() => {
    let alive = true;
    api
      .listProjectGroups()
      .then((result) => alive && setProjectGroups(result.items.map((group) => group.name)))
      .catch(() => alive && setProjectGroups([]));
    return () => {
      alive = false;
    };
  }, []);

  const rows = useMemo(() => flattenDraft(draft.items), [draft.items]);
  const counts = useMemo(() => countDraftItems(draft.items), [draft.items]);
  const customerValue = customersManagedByCrm ? draft.crmCustomerId : draft.customerId;

  return (
    <>
      {draft.warnings.length ? (
        <ul className={own.warnings} aria-label="Lưu ý từ hợp đồng">
          {draft.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}

      <Field label="Tên dự án" required>
        <Input aria-label="Tên dự án" value={draft.name} maxLength={200} disabled={disabled} onChange={(event) => set({ name: event.target.value })} />
      </Field>
      <div className={styles.fieldRow}>
        <Field label="Khách hàng" hint={!lockedCustomer && draft.customerHint ? `Theo hợp đồng: ${draft.customerHint}` : undefined}>
          {lockedCustomer ? (
            <Input aria-label="Khách hàng" value={draft.customerHint} disabled readOnly />
          ) : (
            <SearchableSelect
              options={customers.map(({ value, label }) => ({ value, label }))}
              value={customerValue}
              placeholder="Chọn khách hàng"
              emptyText="Không có khách hàng phù hợp"
              clearable
              disabled={disabled}
              onSearchChange={setSearch}
              onChange={(value) => set(customersManagedByCrm ? { crmCustomerId: value, customerId: '' } : { customerId: value, crmCustomerId: '' })}
            />
          )}
        </Field>
        <Field label="Ngày bắt đầu">
          <DatePickField aria-label="Ngày bắt đầu" value={draft.startDate} onChange={(value) => set({ startDate: value })} />
        </Field>
        <Field label="Ngày kết thúc">
          <DatePickField aria-label="Ngày kết thúc" value={draft.endDate} min={draft.startDate || undefined} onChange={(value) => set({ endDate: value })} />
        </Field>
      </div>
      <Field label="Nhóm dự án" hint={draft.projectType ? 'Gợi ý theo nội dung hợp đồng; đổi được.' : undefined}>
        <SearchableSelect
          options={projectGroups.map((name) => ({ value: name, label: name }))}
          value={draft.projectType || undefined}
          placeholder="Chọn nhóm dự án"
          emptyText="Chưa có nhóm dự án"
          clearable
          disabled={disabled}
          onChange={(value) => set({ projectType: value })}
        />
      </Field>
      <Field label="Mô tả">
        <Textarea aria-label="Mô tả" rows={2} value={draft.description} maxLength={2000} disabled={disabled} onChange={(event) => set({ description: event.target.value })} />
      </Field>

      <ContractSection draft={draft} fromCrm={fromCrm} disabled={disabled} canWriteCustomers={canWriteCustomers} onChange={set} />

      <div className={own.sectionTitle}>
        <span>Cấu trúc dự án</span>
        <span className={own.summary}>
          {counts.total} mục{counts.ungrounded ? ` · ${counts.ungrounded} mục có căn cứ do AI suy luận (không có nguyên văn trong hợp đồng), nên xem lại` : ''}
        </span>
      </div>
      <div className={own.tree} aria-label="Cây công việc đề xuất">
        {rows.map(({ item, depth }) => (
          <TreeRow
            key={item.key}
            item={item}
            depth={depth}
            disabled={disabled}
            onPatch={(patch) => set({ items: updateItem(draft.items, item.key, patch) })}
            onAddChild={() => set({ items: addChildItem(draft.items, item.key) })}
            onRemove={() => set({ items: removeItem(draft.items, item.key) })}
          />
        ))}
      </div>
      <div className={own.fileRow}>
        <button type="button" className={styles.buttonSmall} disabled={disabled} onClick={() => set({ items: addRootItem(draft.items, 'phase') })}>
          <Plus size={14} /> Thêm giai đoạn
        </button>
        <button type="button" className={styles.buttonSmall} disabled={disabled} onClick={() => set({ items: addRootItem(draft.items, 'milestone') })}>
          <Plus size={14} /> Thêm mốc
        </button>
        {onOpenInProjects ? (
          <button type="button" className={styles.buttonSmall} disabled={disabled} onClick={onOpenInProjects}>
            Mở trong Dự án để sửa trên màn rộng
          </button>
        ) : null}
      </div>
    </>
  );
}

function ContractSection({
  draft,
  fromCrm,
  disabled,
  canWriteCustomers,
  onChange,
}: {
  draft: ProposalDraft;
  fromCrm: boolean;
  disabled: boolean;
  canWriteCustomers: boolean;
  onChange: (patch: Partial<ProposalDraft>) => void;
}) {
  if (fromCrm) {
    return (
      <label className={styles.checkbox}>
        <Checkbox
          checked={draft.contractMode === 'crm'}
          disabled={disabled}
          onCheckedChange={(checked) => onChange({ contractMode: checked ? 'crm' : 'none' })}
        />
        Gắn hợp đồng Kinh doanh {draft.contractCode} với dự án (đối tượng liên quan)
      </label>
    );
  }
  if (!canWriteCustomers) return null;
  return (
    <>
      <label className={styles.checkbox}>
        <Checkbox
          checked={draft.contractMode === 'create'}
          disabled={disabled}
          onCheckedChange={(checked) => onChange({ contractMode: checked ? 'create' : 'none' })}
        />
        Lưu hợp đồng vào khách hàng của dự án
      </label>
      {draft.contractMode === 'create' ? (
        <div className={styles.fieldRow}>
          <Field label="Mã hợp đồng" required>
            <Input aria-label="Mã hợp đồng" value={draft.contractCode} maxLength={32} disabled={disabled} onChange={(event) => onChange({ contractCode: event.target.value })} />
          </Field>
          <Field label="Tên hợp đồng" required>
            <Input aria-label="Tên hợp đồng" value={draft.contractName} maxLength={200} disabled={disabled} onChange={(event) => onChange({ contractName: event.target.value })} />
          </Field>
          <Field label="Giá trị (đồng)">
            <Input
              aria-label="Giá trị hợp đồng"
              inputMode="numeric"
              value={draft.contractValue}
              disabled={disabled}
              onChange={(event) => onChange({ contractValue: event.target.value.replace(/[^\d]/g, '') })}
            />
          </Field>
          <Field label="Ngày ký">
            <DatePickField aria-label="Ngày ký" value={draft.contractSignedDate} onChange={(value) => onChange({ contractSignedDate: value })} />
          </Field>
        </div>
      ) : null}
    </>
  );
}

function TreeRow({
  item,
  depth,
  disabled,
  onPatch,
  onAddChild,
  onRemove,
}: {
  item: DraftItem;
  depth: number;
  disabled: boolean;
  onPatch: (patch: Partial<Omit<DraftItem, 'key' | 'children'>>) => void;
  onAddChild: () => void;
  onRemove: () => void;
}) {
  const types: ProposalItemType[] = depth === 1 ? ['phase', 'task', 'milestone'] : ['task', 'milestone'];
  // Nhóm khung theo Cài đặt: giữ loại và không xoá để dự án mới cùng khung với các dự án khác.
  const frame = Boolean(item.frame);
  return (
    <div className={`${own.row} ${item.itemType === 'phase' ? own.rowPhase : ''}`} style={{ marginLeft: (depth - 1) * 24 }}>
      <SearchableSelect
        options={types.map((type) => ({ value: type, label: PROPOSAL_ITEM_TYPE_LABELS[type] }))}
        value={item.itemType}
        searchInDropdown
        hideDropdownSearch
        dropdownMinWidth={140}
        height={32}
        disabled={disabled || frame}
        onChange={(value) => value && onPatch({ itemType: value as ProposalItemType })}
      />
      <div className={own.titleCell}>
        <Input
          aria-label={`Tên ${PROPOSAL_ITEM_TYPE_LABELS[item.itemType].toLowerCase()}`}
          value={item.title}
          maxLength={200}
          placeholder="Tên công việc"
          disabled={disabled}
          onChange={(event) => onPatch({ title: event.target.value })}
        />
        {item.description ? <span className={own.quote}>{item.description}</span> : null}
        {item.quote ? <span className={own.quote}>Căn cứ: “{item.quote}”</span> : null}
        {item.grounded === false ? (
          <span className={own.ungrounded} title="Câu căn cứ không có nguyên văn trong hợp đồng, thường do AI tổng hợp từ bảng hoặc nhiều điều khoản.">
            <Sparkles size={12} /> AI suy luận
          </span>
        ) : null}
      </div>
      <DatePickField aria-label="Bắt đầu" placeholder="Bắt đầu" value={item.plannedStart} onChange={(value) => onPatch({ plannedStart: value })} />
      <DatePickField aria-label="Kết thúc" placeholder="Kết thúc" value={item.plannedEnd} min={item.plannedStart || undefined} onChange={(value) => onPatch({ plannedEnd: value })} />
      <div className={own.rowActions}>
        {depth < 3 ? (
          <button type="button" className={styles.buttonSmall} aria-label={`Thêm việc con cho ${item.title || 'mục này'}`} disabled={disabled} onClick={onAddChild}>
            <Plus size={14} />
          </button>
        ) : null}
        {frame ? null : (
          <button type="button" className={styles.buttonSmall} aria-label={`Xoá ${item.title || 'mục này'}`} disabled={disabled} onClick={onRemove}>
            <Trash2 size={14} />
          </button>
        )}
      </div>
    </div>
  );
}

/* ========================================================================= Bước 3 */

function ResultStep({ result }: { result: ProjectFromProposalResponse }) {
  const contract = result.contract;
  return (
    <div className={own.result} role="status">
      <p className={own.resultLine}>
        <strong>
          {result.code} · {result.name}
        </strong>
      </p>
      <p className={own.resultLine}>
        Đã tạo {result.tasks.created} công việc
        {result.tasks.failed ? `; ${result.tasks.failed} công việc không tạo được, vui lòng thêm tay trong dự án` : ''}.
      </p>
      <p className={own.resultLine}>
        {contract.status === 'linked'
          ? 'Đã gắn hợp đồng Kinh doanh với dự án.'
          : contract.status === 'created'
            ? 'Đã lưu hợp đồng vào khách hàng và gắn với dự án.'
            : contract.status === 'failed'
              ? `Chưa gắn được hợp đồng: ${contract.message ?? 'vui lòng gắn lại trong dự án.'}`
              : contract.message ?? 'Không lưu hợp đồng.'}
      </p>
      {result.autoMembers?.truncated ? <p className={styles.fieldHint}>Một số thành viên tự thêm theo phòng ban bị cắt bớt.</p> : null}
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
