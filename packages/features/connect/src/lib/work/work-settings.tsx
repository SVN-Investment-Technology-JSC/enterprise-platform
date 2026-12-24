'use client';

import { CONNECT_WORK_KIND_INFO, CONNECT_WORK_KINDS, DEFAULT_CONNECT_WORK_KEYWORDS, type ConnectWorkKind, type ConnectWorkSettings } from '@enterprise-platform/contracts-connect';
import { useEffect, useState } from 'react';
import { ConnectCardIcon } from '../erp-card';
import { Hint } from '../ui-parts';
import ui from '../ui.module.css';
import { workApi, type WorkApi } from './work-api';
import { loadWorkCapabilities } from './work-state';

const toText = (words: readonly string[]) => words.join(', ');
const toWords = (text: string) => text.split(/[,\n]/).map((w) => w.trim()).filter(Boolean);

/**
 * Cài đặt Khách hàng → "Biến tin nhắn thành nghiệp vụ" (chỉ quản trị): "Dự án nhận việc từ khách" (Workspace bắt buộc công việc thuộc dự án),
 * bật gợi ý theo từ khoá và danh sách từ khoá từng loại, mở chat phiếu khi tạo sự cố. Lưu ở máy chủ (`PUT work/settings`), không cứng trong code.
 */
export function WorkSettingsSection({ api = workApi }: { readonly api?: WorkApi }) {
  const [value, setValue] = useState<ConnectWorkSettings>();
  const [keywords, setKeywords] = useState<Record<ConnectWorkKind, string>>();
  const [projects, setProjects] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [projectQuery, setProjectQuery] = useState('');
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    api.settings().then((v) => {
      setValue(v);
      setKeywords(Object.fromEntries(CONNECT_WORK_KINDS.map((k) => [k, toText(v.keywords[k])])) as Record<ConnectWorkKind, string>);
    }).catch(() => setValue(undefined));
  }, [api]);
  useEffect(() => {
    if (!value) return undefined;
    const timer = setTimeout(() => void api.projects(projectQuery).then((r) => setProjects(r.items)).catch(() => setProjects([])), 250);
    return () => clearTimeout(timer);
  }, [api, value, projectQuery]);
  if (!value || !keywords) return null;
  const save = (patch: Partial<ConnectWorkSettings>) =>
    api.saveSettings(patch).then((v) => {
      setValue(v);
      setError(undefined);
      setSaved(true);
      void loadWorkCapabilities(api, true);
    }).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Không lưu được.'));
  return (
    <div className={ui.box} aria-label="Biến tin nhắn thành nghiệp vụ">
      <b>Biến tin nhắn thành nghiệp vụ <Hint text="Nhân viên có quyền bấm Biến thành… trên tin của khách để tạo công việc, dự án, hợp đồng, hoá đơn, sự cố, yêu cầu hỗ trợ." /></b>
      <label className={ui.field}>
        <span className={ui.label}>Dự án nhận việc từ khách <Hint text="Công việc tạo từ chat vào dự án này nếu người tạo không chọn dự án khác." /></span>
        <input className={ui.input} list="connect-work-settings-projects" placeholder={value.taskProjectName ?? 'Chọn dự án đang thực hiện'} value={projectQuery} aria-label="Dự án nhận việc từ khách"
          onChange={(e) => {
            setProjectQuery(e.target.value);
            const match = projects.find((p) => p.name === e.target.value);
            if (match) void save({ taskProjectId: match.id, taskProjectName: match.name }).then(() => setProjectQuery(''));
          }} />
        <datalist id="connect-work-settings-projects">{projects.map((p) => <option key={p.id} value={p.name}>{p.code}</option>)}</datalist>
        {value.taskProjectName ? <span className={ui.muted} style={{ fontSize: 12 }}>Đang dùng: {value.taskProjectName} <button type="button" className={ui.link} onClick={() => void save({ taskProjectId: null })}>Bỏ</button></span> : null}
      </label>
      <label className={ui.switchRow}><input type="checkbox" checked={value.ticketChat} onChange={(e) => void save({ ticketChat: e.target.checked })} /> Mở chat phiếu (nhóm có khách, người tạo, người xử lý) khi tạo sự cố</label>
      <label className={ui.switchRow}><input type="checkbox" checked={value.suggestEnabled} onChange={(e) => void save({ suggestEnabled: e.target.checked })} /> Gợi ý loại theo từ khoá (tô viền vàng tin có từ khoá)</label>
      {value.suggestEnabled ? CONNECT_WORK_KINDS.map((kind) => (
        <label key={kind} className={ui.field}>
          <span className={ui.label}><ConnectCardIcon name={CONNECT_WORK_KIND_INFO[kind].icon} /> {CONNECT_WORK_KIND_INFO[kind].label}</span>
          <input className={ui.input} value={keywords[kind]} placeholder={toText(DEFAULT_CONNECT_WORK_KEYWORDS[kind])} aria-label={`Từ khoá ${CONNECT_WORK_KIND_INFO[kind].chip}`} onChange={(e) => setKeywords({ ...keywords, [kind]: e.target.value })} />
        </label>
      )) : null}
      {value.suggestEnabled ? (
        <div className={ui.actions}>
          <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ flex: 'none' }} onClick={() => void save({ keywords: Object.fromEntries(CONNECT_WORK_KINDS.map((k) => [k, toWords(keywords[k])])) as unknown as ConnectWorkSettings['keywords'] })}>Lưu từ khoá</button>
          <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ flex: 'none' }} onClick={() => setKeywords(Object.fromEntries(CONNECT_WORK_KINDS.map((k) => [k, toText(DEFAULT_CONNECT_WORK_KEYWORDS[k])])) as Record<ConnectWorkKind, string>)}>Dùng mặc định</button>
        </div>
      ) : null}
      {saved && !error ? <span className={ui.muted} style={{ fontSize: 12 }}>Đã lưu.</span> : null}
      {error ? <p className={ui.err} role="alert">{error}</p> : null}
    </div>
  );
}
