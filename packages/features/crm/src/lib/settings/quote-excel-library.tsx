'use client';

import {
  expectedSheetAmount, quoteExcelProblem, type QuoteExcelSettings, type QuoteExcelTemplate, type QuoteExcelField,
} from '@enterprise-platform/contracts-crm';
import { toast } from '@enterprise-platform/shared-ui';
import { Download, FileText, HardHat, Monitor, Wrench } from 'lucide-react';
import { useState } from 'react';
import { CrmDialog, Field, StatusPill } from '../components/crm-ui';
import { copyStandardTemplate, quoteExcelLibrary, sameExcelLayout, type QuoteExcelStandard } from '../quotes/quote-excel-library';
import styles from '../quotes/quote-excel.module.scss';
import form from '../sales.module.scss';

const icons = { basic: FileText, construction: HardHat, equipment: Monitor, service: Wrench };

export function ExcelLibrary({ config, busy, choose }: {
  config: QuoteExcelSettings;
  busy: boolean;
  choose: (standard: QuoteExcelStandard) => void;
}) {
  const [downloading, setDownloading] = useState('');
  async function download(standard: QuoteExcelStandard) {
    setDownloading(standard.kind);
    try {
      const { exportStandardExample } = await import('../quotes/quote-excel-export');
      await exportStandardExample(standard);
    } catch {
      toast.error('Không tải được tệp mẫu Excel.');
    } finally { setDownloading(''); }
  }

  const full = config.templates.length >= 20;
  return (
    <section aria-label="Thư viện mẫu Excel" className={styles.library}>
      <h3>Thư viện mẫu Excel</h3>
      <p>Tải tệp minh họa hoặc thêm một bản sao để công ty sử dụng và chỉnh sửa.</p>
      {full && <small>Đã đạt giới hạn 20 mẫu của công ty.</small>}
      <div className={styles.libraryGrid}>
        {quoteExcelLibrary.map((standard) => {
          const { template, description, kind } = standard;
          const Icon = icons[kind];
          const existing = config.templates.find((item) => sameExcelLayout(item, template));
          return (
            <article key={kind} className={styles.standard} aria-label={template.name}>
              <div className={styles.standardTitle}>
                <span className={styles.icon}><Icon size={19} aria-hidden="true" /></span>
                <strong>{template.name}</strong>
              </div>
              <p>{description}</p>
              <div className={styles.cardActions}>
                <button type="button" disabled={!!downloading || busy} className={form.linkButton}
                  aria-label={'Tải tệp mẫu ' + template.name} onClick={() => void download(standard)}>
                  <Download size={15} aria-hidden="true" />{downloading === kind ? 'Đang tải…' : 'Tải tệp mẫu'}
                </button>
                {existing
                  ? <StatusPill tone={existing.active ? 'success' : 'neutral'}>{existing.active ? 'Đã thêm' : 'Đã tắt'}</StatusPill>
                  : <button type="button" className={form.buttonGhost} disabled={busy || full}
                      aria-label={'Xem và thêm ' + template.name} onClick={() => choose(standard)}>Xem và thêm</button>}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function ExampleTable({ standard }: { standard: QuoteExcelStandard }) {
  const { template, example } = standard;
  const keys = Object.entries(template.columns).sort((a, b) => a[1] - b[1]).map(([key]) => key as QuoteExcelField);
  const values = { ...example, position: 1, amount: expectedSheetAmount(example) };
  return (
    <div className={styles.preview}>
      <table aria-label="Xem trước mẫu chuẩn" className={styles.example}>
        <thead>
          {template.headers.map((header, i) => (
            <tr key={i}>
              {header.map((label, j) => {
                if (!label) return null;
                const merge = template.merges.find(([r, c]) => r === i && c === j);
                return <th key={j} rowSpan={merge ? merge[2] - i + 1 : 1} colSpan={merge ? merge[3] - j + 1 : 1}>{label}</th>;
              })}
            </tr>
          ))}
        </thead>
        <tbody><tr>
          {keys.map((key) => {
            const value = values[key];
            return <td key={key}>{typeof value === 'number' ? value.toLocaleString('vi-VN') : value}</td>;
          })}
        </tr></tbody>
      </table>
    </div>
  );
}

export function AddExcelStandard({ standard, config, busy, error, close, save }: {
  standard: QuoteExcelStandard;
  config: QuoteExcelSettings;
  busy: boolean;
  error: string;
  close: () => void;
  save: (template: QuoteExcelTemplate) => Promise<void>;
}) {
  const [initial] = useState(() => copyStandardTemplate(standard, config.templates));
  const [draft, setDraft] = useState(initial);
  const current = config.templates.find((item) => item.isDefault);
  const duplicate = config.templates.some((item) => item.name.trim().normalize('NFC').toLowerCase() === draft.name.trim().normalize('NFC').toLowerCase());
  const problem = duplicate ? 'Tên mẫu đã có trong công ty. Hãy nhập tên khác.' : quoteExcelProblem(draft);
  return (
    <CrmDialog open extraWide title="Thêm mẫu từ thư viện" subtitle={standard.template.name}
      submitLabel="Thêm vào mẫu công ty" submitting={busy} dirty={initial !== draft} error={problem || error}
      submitDisabled={!!problem} onClose={close} onSubmit={() => { if (!problem) void save(draft); }}>
      <div className={styles.panel}>
        <ExampleTable standard={standard} />
        <small>Dòng minh họa chỉ dùng để xem trước. Sales sẽ xuất dữ liệu từ báo giá thực tế.</small>
        <Field label="Tên mẫu Excel" required>
          <input className={form.input} maxLength={100} value={draft.name}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        </Field>
        {current ? <>
          <label className={styles.check}>
            <input type="checkbox" checked={draft.isDefault} onChange={(e) => setDraft({ ...draft, isDefault: e.target.checked })} />
            Đặt làm mẫu mặc định
          </label>
          <small>{draft.isDefault ? 'Mẫu này sẽ thay thế mẫu mặc định hiện tại' : 'Giữ nguyên mẫu mặc định'} “{current.name}”.</small>
        </> : <p>Đây là mẫu đầu tiên của công ty. CRM sẽ dùng mẫu này làm mặc định khi xuất Excel.</p>}
      </div>
    </CrmDialog>
  );
}
