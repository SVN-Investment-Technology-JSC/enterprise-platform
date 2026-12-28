'use client';

import {
  CONNECT_INCIDENT_PRIORITY_LABEL,
  CONNECT_WORK_KIND_INFO,
  CONNECT_WORK_KINDS,
  type ConnectIncidentPriority,
  type ConnectWorkCapabilities,
  type ConnectWorkCreated,
  type ConnectWorkDraft,
  type ConnectWorkKind,
  type ConnectWorkPaymentTerm,
  type CreateConnectWorkBody,
} from '@enterprise-platform/contracts-connect';
import { SearchableSelect } from '@enterprise-platform/shared-ui';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { ConnectCardIcon } from '../erp-card';
import { Dialog } from '../ui-parts';
import ui from '../ui.module.css';
import { workApi, type WorkApi } from './work-api';
import { notifyWorkLinksChanged } from './work-state';
import css from './work.module.css';

/** "30 phút", "4 giờ", "1 giờ 30 phút" (như mẫu "SLA phản hồi 30 phút · Hạn xử lý 4 giờ"). */
export function slaMinutesText(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  if (m < 60) return `${m} phút`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} giờ ${m % 60} phút` : `${h} giờ`;
}

/** Ba mức như mẫu màn 16 (Thấp vẫn có ở Bảo trì nhưng không đưa lên form chat). */
const LEVELS: readonly ConnectIncidentPriority[] = ['Emergency', 'High', 'Normal'];

interface Props {
  readonly conversationId: string;
  /** Tin gốc; vắng = tin khách gần nhất (nút "Tạo ticket từ chat"). */
  readonly messageId?: string | null;
  readonly caps: ConnectWorkCapabilities;
  /** Chỉ cho chọn các loại này (nút "Tạo ticket từ chat": Maintenance / Support). */
  readonly only?: readonly ConnectWorkKind[];
  /** Loại gợi ý theo từ khoá (dòng tô vàng). */
  readonly suggested?: ConnectWorkKind | null;
  /** Mở thẳng form của một loại (bỏ bước chọn). */
  readonly initialKind?: ConnectWorkKind;
  readonly onClose: () => void;
  /** Mở một hội thoại (chat phiếu vừa tạo). */
  readonly onOpenConversation?: (conversationId: string) => void;
  readonly api?: WorkApi;
}

/**
 * "⚡ Biến thành…" (mẫu màn 15) → form điền sẵn (màn 16 cho Maintenance) → kết quả. Chỉ hiện loại nhân viên được tạo (quyền + phân hệ đang bật,
 * máy chủ kiểm lại). Nội dung và ảnh/tệp của tin gốc tự đính kèm.
 */
export function WorkDialog({ conversationId, messageId, caps, only, suggested, initialKind, onClose, onOpenConversation, api = workApi }: Props) {
  const allowed = useMemo(() => caps.kinds.filter((k) => k.allowed && (!only || only.includes(k.kind))).map((k) => k.kind), [caps, only]);
  const [kind, setKind] = useState<ConnectWorkKind | null>(initialKind && allowed.includes(initialKind) ? initialKind : allowed.length === 1 ? (allowed[0] ?? null) : null);
  const [created, setCreated] = useState<ConnectWorkCreated | null>(null);

  if (created) {
    const link = created.link;
    return (
      <Dialog label="Đã tạo" onClose={onClose}>
        <div className={css.done}>
          <div className={css.doneCard} data-kind={link.kind}>
            <b><ConnectCardIcon name={link.icon} /> {link.code ? `${link.code} ` : ''}{link.title}</b>
            <span className={ui.muted}>{[link.statusLabel, link.ownerName].filter(Boolean).join(' · ')}</span>
          </div>
          {created.warnings.length ? <div className={css.warn}>{created.warnings.map((w) => <span key={w}>{w}</span>)}</div> : null}
          <div className={ui.actions}>
            {created.ticketConversationId && onOpenConversation ? (
              <button type="button" className={`${ui.btn} ${ui.primary}`} onClick={() => { onOpenConversation(created.ticketConversationId as string); onClose(); }}>Mở chat phiếu</button>
            ) : null}
            {link.staffPath ? <a className={ui.btn} href={link.staffPath} target="_blank" rel="noreferrer">Mở trong ERP</a> : null}
            <button type="button" className={ui.btn} onClick={onClose}>Đóng</button>
          </div>
        </div>
      </Dialog>
    );
  }

  if (!kind) {
    return (
      <Dialog label="Biến thành…" onClose={onClose}>
        <div className={css.chooser} role="menu" aria-label="Biến thành">
          {allowed.length === 0 ? <p className={ui.muted}>Bạn chưa được tạo loại nghiệp vụ nào từ chat.</p> : null}
          {CONNECT_WORK_KINDS.filter((k) => allowed.includes(k)).map((k) => {
            const info = CONNECT_WORK_KIND_INFO[k];
            return (
              <button key={k} type="button" role="menuitem" className={css.chooserRow} data-suggested={k === suggested ? 'true' : undefined} onClick={() => setKind(k)}>
                <span className={css.chooserIcon} aria-hidden="true"><ConnectCardIcon name={info.icon} size={16} /></span>
                {k === suggested ? <b>{info.label}</b> : info.label}
              </button>
            );
          })}
          <p className={css.chooserHint}>Chỉ hiện loại bạn được phép tạo. Hệ thống gợi ý loại phù hợp bằng từ khoá.</p>
        </div>
      </Dialog>
    );
  }

  return (
    <WorkForm
      api={api}
      kind={kind}
      conversationId={conversationId}
      messageId={messageId ?? null}
      tenantName={caps.tenantName}
      onBack={allowed.length > 1 && !initialKind ? () => setKind(null) : undefined}
      onClose={onClose}
      onCreated={(result) => {
        notifyWorkLinksChanged();
        setCreated(result);
      }}
    />
  );
}

function WorkForm({ api, kind, conversationId, messageId, tenantName, onBack, onClose, onCreated }: {
  readonly api: WorkApi;
  readonly kind: ConnectWorkKind;
  readonly conversationId: string;
  readonly messageId: string | null;
  readonly tenantName: string;
  readonly onBack?: () => void;
  readonly onClose: () => void;
  readonly onCreated: (result: ConnectWorkCreated) => void;
}) {
  const info = CONNECT_WORK_KIND_INFO[kind];
  const [draft, setDraft] = useState<ConnectWorkDraft>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [attach, setAttach] = useState(true);
  // Công việc
  const [projectId, setProjectId] = useState('');
  const [projectName, setProjectName] = useState('');
  const [projects, setProjects] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [assignee, setAssignee] = useState<{ userId: string; name: string } | null>(null);
  const [people, setPeople] = useState<Array<{ userId: string; name: string }>>([]);
  const [peopleQuery, setPeopleQuery] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [taskPriority, setTaskPriority] = useState<'low' | 'normal' | 'high' | 'urgent'>('normal');
  // Dự án / hợp đồng
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [value, setValue] = useState('');
  // Hoá đơn
  const [contractId, setContractId] = useState('');
  const [terms, setTerms] = useState<ConnectWorkPaymentTerm[]>([]);
  const [termId, setTermId] = useState('');
  // Sự cố
  const [asset, setAsset] = useState('');
  const [level, setLevel] = useState<ConnectIncidentPriority>('High');
  const [handler, setHandler] = useState<string | null>(null);
  const [handlerQuery, setHandlerQuery] = useState('');
  const [response, setResponse] = useState(30);
  const [resolveHours, setResolveHours] = useState(4);
  // Hỗ trợ
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [cause, setCause] = useState('TECHNICAL_FAULT');

  useEffect(() => {
    let alive = true;
    api.draft(conversationId, kind, messageId).then((d) => {
      if (!alive) return;
      setDraft(d);
      setTitle(d.title);
      setDescription(d.description);
      if (d.task) {
        setProjectId(d.task.projectId ?? '');
        setProjectName(d.task.projectName ?? '');
      }
      if (d.maintenance) {
        const p = d.maintenance.suggestedPriority === 'Low' ? 'Normal' : d.maintenance.suggestedPriority;
        setLevel(p);
        setResponse(d.maintenance.sla[p].responseMinutes);
        setResolveHours(Math.round((d.maintenance.sla[p].resolveMinutes / 60) * 10) / 10);
        const firstFree = d.maintenance.assignees.find((a) => a.free);
        if (firstFree) setHandler(firstFree.userId);
      }
    }).catch((cause: unknown) => alive && setError(cause instanceof Error ? cause.message : 'Không tải được form.'));
    return () => {
      alive = false;
    };
  }, [api, conversationId, kind, messageId]);

  // Ô chọn dự án và người: tìm theo chữ gõ (trễ 250 ms).
  useEffect(() => {
    if (kind !== 'task') return undefined;
    const timer = setTimeout(() => void api.projects(projectName && !projectId ? projectName : '').then((r) => setProjects(r.items)).catch(() => setProjects([])), 250);
    return () => clearTimeout(timer);
  }, [api, kind, projectName, projectId]);
  useEffect(() => {
    if (kind !== 'task' && kind !== 'support') return undefined;
    const timer = setTimeout(() => void api.people(peopleQuery).then((r) => setPeople(r.items)).catch(() => setPeople([])), 250);
    return () => clearTimeout(timer);
  }, [api, kind, peopleQuery]);
  useEffect(() => {
    if (kind !== 'invoice' || !contractId) return setTerms([]);
    void api.paymentTerms(contractId).then((r) => setTerms(r.items)).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không tải được đợt thanh toán.'));
    return undefined;
  }, [api, kind, contractId]);

  const pickLevel = (next: ConnectIncidentPriority) => {
    setLevel(next);
    const sla = draft?.maintenance?.sla[next];
    if (sla) {
      setResponse(sla.responseMinutes);
      setResolveHours(Math.round((sla.resolveMinutes / 60) * 10) / 10);
    }
  };

  const maintenance = draft?.maintenance;
  const assetMatch = maintenance?.assets.find((a) => a.code.toLowerCase() === asset.trim().toLowerCase() || `${a.name} (${a.code})`.toLowerCase() === asset.trim().toLowerCase());
  const handlers = (maintenance?.assignees ?? []).filter((a) => !handlerQuery.trim() || a.name.toLowerCase().includes(handlerQuery.trim().toLowerCase())).slice(0, 30);

  const submit = async () => {
    setError(undefined);
    const body: CreateConnectWorkBody = {
      kind,
      conversationId,
      messageId: draft?.source?.id ?? messageId,
      title,
      description,
      attachFiles: attach,
      ...(kind === 'task' ? { task: { projectId: projectId || undefined, assigneeUserId: assignee?.userId ?? null, dueDate: dueDate || null, priority: taskPriority } } : {}),
      ...(kind === 'project' ? { project: { startDate: startDate || null, endDate: endDate || null } } : {}),
      ...(kind === 'contract' ? { contract: { ...(startDate ? { validFrom: startDate } : {}), validTo: endDate || null, value: value ? Number(value.replace(/\D/g, '')) : null } } : {}),
      ...(kind === 'invoice' ? { invoice: { contractId, paymentTermId: termId } } : {}),
      ...(kind === 'maintenance'
        ? { maintenance: { assetCode: assetMatch?.code ?? null, assetLabel: assetMatch ? null : asset.trim(), priority: level, assigneeId: handler, slaResponseMinutes: response, slaResolveMinutes: Math.round(resolveHours * 60) } }
        : {}),
      ...(kind === 'support'
        ? { support: { cause, assigneeUserId: assignee?.userId ?? null, lines: (draft?.support?.items ?? []).filter((i) => picked.has(i.key)).map((i) => (i.serial ? { serial: i.serial } : { orderLineId: i.orderLineId, quantity: i.quantity })) } }
        : {}),
    };
    setBusy(true);
    try {
      onCreated(await api.create(body));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tạo được.');
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = Boolean(draft) && !busy && title.trim().length > 0 && (
    kind === 'task' ? Boolean(projectId) :
    kind === 'invoice' ? Boolean(contractId && termId) :
    kind === 'maintenance' ? asset.trim().length > 0 :
    kind === 'support' ? picked.size > 0 :
    true
  );

  const head = (
    <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
      {onBack ? <button type="button" className={ui.link} onClick={onBack} aria-label="Chọn loại khác">‹</button> : null}
      <ConnectCardIcon name={info.icon} size={16} /> {info.formTitle}
    </h2>
  );

  return (
    <Dialog label={info.formTitle} onClose={onClose} wide head={head}>
      {!draft && !error ? <p className={ui.muted}>Đang tải…</p> : null}
      {draft ? (
        <>
          {draft.source ? (
            <div className={css.quote}>
              <span>“{draft.source.body.length > 160 ? `${draft.source.body.slice(0, 160)}…` : draft.source.body || '(tệp đính kèm)'}”</span>
              <small>{draft.source.attachments.length ? 'Nội dung & ảnh/video tự đính kèm từ chat' : 'Nội dung tự đính kèm từ chat'} · {draft.customer?.name ?? draft.source.senderName}</small>
            </div>
          ) : <p className={ui.muted}>Chưa có tin nào của khách: điền nội dung yêu cầu.</p>}
          {draft.warnings.length ? <div className={css.warn}>{draft.warnings.map((w) => <span key={w}>{w}</span>)}</div> : null}

          {kind === 'maintenance' && maintenance ? (
            <>
              <label className={ui.field}>
                <span className={ui.label}>Thiết bị</span>
                <input className={ui.input} list="connect-work-assets" value={asset} placeholder="Chọn thiết bị hoặc gõ tên (vd. Máy ép #3 – Line B)" onChange={(e) => setAsset(e.target.value)} aria-label="Thiết bị" />
                <datalist id="connect-work-assets">{maintenance.assets.slice(0, 500).map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}</datalist>
                {asset.trim() && !assetMatch ? <span className={ui.muted} style={{ fontSize: 12 }}>Thiết bị của khách (không có trong Kho): ghi đúng tên đã gõ.</span> : null}
              </label>
              <div className={ui.field}>
                <span className={ui.label}>Mức độ</span>
                <div className={css.levels} role="group" aria-label="Mức độ">
                  {LEVELS.map((l) => (
                    <button key={l} type="button" className={css.level} data-level={l} aria-pressed={level === l} onClick={() => pickLevel(l)}>{l === 'Emergency' ? '● ' : ''}{CONNECT_INCIDENT_PRIORITY_LABEL[l]}</button>
                  ))}
                </div>
              </div>
              <div className={ui.field}>
                <span className={ui.label}>Điều người xử lý ({maintenance.tenantName || tenantName})</span>
                {maintenance.assignees.length > 6 ? <input className={ui.input} placeholder="Tìm người xử lý" value={handlerQuery} onChange={(e) => setHandlerQuery(e.target.value)} aria-label="Tìm người xử lý" /> : null}
                <div className={css.people} role="listbox" aria-label="Người xử lý">
                  {handlers.length === 0 ? <span className={ui.muted} style={{ padding: 8, fontSize: 12.5 }}>Không có người trong danh sách (vẫn tạo được phiếu, giao sau).</span> : null}
                  {handlers.map((a) => (
                    <button key={a.userId} type="button" role="option" aria-selected={handler === a.userId} className={css.person} onClick={() => setHandler(handler === a.userId ? null : a.userId)}>
                      <span className={css.check} aria-hidden="true" />
                      <span style={{ flex: 1 }}>{a.name}</span>
                      {a.free ? <span className={css.free}>đang rảnh</span> : <span className={css.busy}>{a.open} phiếu đang mở</span>}
                    </button>
                  ))}
                </div>
              </div>
              {maintenance.slaEnabled ? (
                <div className={ui.field}>
                  <span className={ui.label}>SLA phản hồi</span>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <input className={ui.input} style={{ width: 90 }} type="number" min={1} value={response} onChange={(e) => setResponse(Math.max(1, Number(e.target.value) || 1))} aria-label="SLA phản hồi (phút)" />
                    <span className={ui.muted}>phút · Hạn xử lý</span>
                    <input className={ui.input} style={{ width: 90 }} type="number" min={0.5} step={0.5} value={resolveHours} onChange={(e) => setResolveHours(Math.max(0.5, Number(e.target.value) || 0.5))} aria-label="Hạn xử lý (giờ)" />
                    <span className={ui.muted}>giờ</span>
                  </div>
                  <span className={ui.muted} style={{ fontSize: 12 }}>{slaMinutesText(response)} · Hạn xử lý {slaMinutesText(resolveHours * 60)}</span>
                </div>
              ) : null}
            </>
          ) : null}

          <label className={ui.field}>
            <span className={ui.label}>{kind === 'project' ? 'Tên dự án' : kind === 'contract' ? 'Tên hợp đồng' : 'Tiêu đề'}</span>
            <input className={ui.input} value={title} maxLength={255} onChange={(e) => setTitle(e.target.value)} aria-label="Tiêu đề" />
          </label>
          {kind !== 'invoice' ? (
            <label className={ui.field}>
              <span className={ui.label}>Mô tả</span>
              <textarea className={ui.input} rows={3} value={description} maxLength={4000} onChange={(e) => setDescription(e.target.value)} aria-label="Mô tả" />
            </label>
          ) : null}
          {draft.source?.attachments.length && kind !== 'invoice' ? (
            <label className={ui.switchRow}><input type="checkbox" checked={attach} onChange={(e) => setAttach(e.target.checked)} /> Kèm {draft.source.attachments.length} tệp của tin {kind === 'maintenance' ? '(chép vào phiếu)' : '(ghi tên tệp vào mô tả)'}</label>
          ) : null}

          {kind === 'task' ? (
            <>
              <label className={ui.field}>
                <span className={ui.label}>Dự án nhận việc</span>
                <input className={ui.input} list="connect-work-projects" value={projectId ? (projects.find((p) => p.id === projectId)?.name ?? projectName) : projectName} placeholder="Chọn dự án" aria-label="Dự án"
                  onChange={(e) => {
                    const match = projects.find((p) => p.name === e.target.value || `${p.code} ${p.name}` === e.target.value);
                    setProjectId(match?.id ?? '');
                    setProjectName(e.target.value);
                  }} />
                <datalist id="connect-work-projects">{projects.map((p) => <option key={p.id} value={p.name}>{p.code}</option>)}</datalist>
              </label>
              <PersonField label="Giao cho" people={people} query={peopleQuery} value={assignee} onQuery={setPeopleQuery} onChange={setAssignee} />
              <div style={{ display: 'flex', gap: 8 }}>
                <label className={ui.field} style={{ flex: 1 }}><span className={ui.label}>Hạn</span><input className={ui.input} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} aria-label="Hạn" /></label>
                <label className={ui.field} style={{ flex: 1 }}>
                  <span className={ui.label}>Ưu tiên</span>
                  <SearchableSelect
                    options={[{ value: 'low', label: 'Thấp' }, { value: 'normal', label: 'Bình thường' }, { value: 'high', label: 'Cao' }, { value: 'urgent', label: 'Khẩn' }]}
                    value={taskPriority}
                    clearable={false}
                    searchInDropdown
                    hideDropdownSearch
                    onChange={(v) => setTaskPriority(v as typeof taskPriority)}
                  />
                </label>
              </div>
            </>
          ) : null}

          {kind === 'project' || kind === 'contract' ? (
            <div style={{ display: 'flex', gap: 8 }}>
              <label className={ui.field} style={{ flex: 1 }}><span className={ui.label}>{kind === 'contract' ? 'Hiệu lực từ' : 'Bắt đầu'}</span><input className={ui.input} type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} aria-label={kind === 'contract' ? 'Hiệu lực từ' : 'Bắt đầu'} /></label>
              <label className={ui.field} style={{ flex: 1 }}><span className={ui.label}>{kind === 'contract' ? 'Hiệu lực đến' : 'Kết thúc'}</span><input className={ui.input} type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} aria-label={kind === 'contract' ? 'Hiệu lực đến' : 'Kết thúc'} /></label>
            </div>
          ) : null}
          {kind === 'contract' ? (
            <label className={ui.field}>
              <span className={ui.label}>Giá trị (VND, gồm VAT)</span>
              <input className={ui.input} inputMode="numeric" value={value ? Number(value.replace(/\D/g, '') || 0).toLocaleString('vi-VN') : ''} onChange={(e) => setValue(e.target.value.replace(/\D/g, ''))} aria-label="Giá trị" />
            </label>
          ) : null}

          {kind === 'invoice' ? (
            <>
              <label className={ui.field}>
                <span className={ui.label}>Hợp đồng</span>
                <SearchableSelect
                  options={[{ value: '', label: 'Chọn hợp đồng' }, ...(draft.invoice?.contracts ?? []).map((c) => ({ value: c.id, label: `${c.code} ${c.title} · ${c.statusLabel}` }))]}
                  value={contractId}
                  placeholder="Chọn hợp đồng"
                  clearable={false}
                  searchInDropdown
                  onChange={(v) => { setContractId(v); setTermId(''); }}
                />
              </label>
              <label className={ui.field}>
                <span className={ui.label}>Đợt thanh toán</span>
                <SearchableSelect
                  options={[{ value: '', label: 'Chọn đợt' }, ...terms.map((t) => ({ value: t.id, label: `Đợt ${t.seq}: ${t.name} · ${t.amount.toLocaleString('vi-VN')}đ · ${t.statusLabel}` }))]}
                  value={termId}
                  placeholder="Chọn đợt"
                  disabled={!contractId}
                  clearable={false}
                  searchInDropdown
                  onChange={(v) => setTermId(v)}
                />
              </label>
            </>
          ) : null}

          {kind === 'support' ? (
            <>
              <div className={ui.field}>
                <span className={ui.label}>Hàng cần hỗ trợ</span>
                <div className={css.items}>
                  {(draft.support?.items ?? []).length === 0 ? <span className={ui.muted} style={{ fontSize: 12.5 }}>Chưa có hàng đã giao cho khách này.</span> : null}
                  {(draft.support?.items ?? []).map((i) => (
                    <label key={i.key} className={css.item} data-disabled={i.openCaseId ? 'true' : undefined}>
                      <input type="checkbox" disabled={Boolean(i.openCaseId)} checked={picked.has(i.key)} onChange={(e) => setPicked((cur) => { const next = new Set(cur); if (e.target.checked) next.add(i.key); else next.delete(i.key); return next; })} />
                      <span>
                        <b>{i.materialName}</b>{i.serial ? ` · ${i.serial}` : ` · SL ${i.quantity}`}{i.orderCode ? ` · ${i.orderCode}` : ''}
                        <br /><span className={ui.muted} style={{ fontSize: 12 }}>{i.openCaseId ? 'Đang có yêu cầu bảo hành mở' : i.coverageText}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              <label className={ui.field}>
                <span className={ui.label}>Nguyên nhân</span>
                <SearchableSelect
                  options={(draft.support?.causes ?? []).map((c) => ({ value: c.value, label: c.label }))}
                  value={cause}
                  clearable={false}
                  searchInDropdown
                  hideDropdownSearch
                  onChange={(v) => setCause(v)}
                />
              </label>
              <PersonField label="Người xử lý" people={people} query={peopleQuery} value={assignee} onQuery={setPeopleQuery} onChange={setAssignee} />
            </>
          ) : null}
        </>
      ) : null}
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
      {kind === 'maintenance' ? (
        <button type="button" className={css.urgentBtn} disabled={!canSubmit} onClick={() => void submit()}>{busy ? 'Đang tạo…' : <><AlertTriangle size={14} aria-hidden="true" /> Tạo phiếu & điều người ngay</>}</button>
      ) : (
        <div className={ui.actions}>
          <button type="button" className={ui.btn} onClick={onClose}>Huỷ</button>
          <button type="button" className={`${ui.btn} ${ui.primary}`} disabled={!canSubmit} onClick={() => void submit()}>{busy ? 'Đang tạo…' : kind === 'invoice' ? 'Gửi hoá đơn' : 'Tạo'}</button>
        </div>
      )}
    </Dialog>
  );
}

function PersonField({ label, people, query, value, onQuery, onChange }: {
  readonly label: string;
  readonly people: ReadonlyArray<{ userId: string; name: string }>;
  readonly query: string;
  readonly value: { userId: string; name: string } | null;
  readonly onQuery: (q: string) => void;
  readonly onChange: (person: { userId: string; name: string } | null) => void;
}) {
  return (
    <div className={ui.field}>
      <span className={ui.label}>{label}</span>
      {value ? (
        <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span className={ui.tag}>{value.name}</span>
          <button type="button" className={ui.link} onClick={() => onChange(null)}>Bỏ</button>
        </span>
      ) : (
        <>
          <input className={ui.input} placeholder="Tìm nhân viên" value={query} onChange={(e) => onQuery(e.target.value)} aria-label={label} />
          {query.trim() ? (
            <div className={css.people}>
              {people.slice(0, 8).map((p) => <button key={p.userId} type="button" className={css.person} onClick={() => { onChange(p); onQuery(''); }}>{p.name}</button>)}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
