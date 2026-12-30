'use client';

import {
  QUOTE_SIGNALS,
  type QuoteChangesRequest,
  type QuoteDetail,
  type QuoteReviewEntry,
  type QuoteSignal,
  type QuoteExcelTemplate,
} from '@enterprise-platform/contracts-crm';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { ChevronDown, FileSpreadsheet, MessagesSquare, TableProperties, Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { CrmDialog } from '../components/crm-ui';
import { useCrm } from '../crm-context';
import { getQuoteExcelSettings, postQuoteReview, quoteReviews } from '../crm-api';
import { ActionMenu } from '../ui/actions';
import { exportTemplates } from './quote-excel-library';
import { quoteFormErrorMessage } from './quote-form-edit.model';
import { QuoteSheetDialog, RowValues } from './quote-sheet-dialog';
import { exportCustomerSheet } from './quote-sheet.model';
import styles from './quote-review.module.scss';
import salesStyles from '../sales.module.scss';

function feedbackAction(r: NonNullable<QuoteReviewEntry['feedback']>['rows'][number]) {
  if (r.remove) return 'Bỏ khỏi nháp';
  if (r.add) return 'Đã thêm';
  return (
    [r.quantity ? 'Nhận số lượng' : '', r.price ? 'Nhận giá' : '', r.acceptCode ? 'Nhận mã' : ''].filter(Boolean).join(', ') ||
    (r.original ? 'Giữ nguyên' : 'Để sau')
  );
}
const time = (t: string) =>
  new Date(t).toLocaleString('vi-VN', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function ExcelDetails({ data }: { data: NonNullable<QuoteReviewEntry['feedback']> }) {
  return (
    <details>
      <summary>
        {data.file} · {data.sheet} {data.templateName ? ' · ' + data.templateName : ''} · So với bản {data.base}
      </summary>
      <p>
        Tổng khi nhận phản hồi {data.previousTotal.toLocaleString('vi-VN')} đ → {data.draftTotal.toLocaleString('vi-VN')} đ
        {data.confirmedAmounts && ' · Sales đã xác nhận tính lại thành tiền.'}
      </p>
      <div className={styles.grid}>
        <table>
          <thead>
            <tr>
              <th>Hạng mục</th>
              <th>Bản đã gửi</th>
              <th>Phản hồi</th>
              <th>Sales xử lý</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row, i) => (
              <tr key={i}>
                <td>
                  {row.original?.name ?? row.incoming?.name}
                  {row.original && row.incoming && row.original.name !== row.incoming.name && (
                    <small>Khách ghi “{row.incoming.name}”</small>
                  )}
                  {row.original && row.incoming && row.original.origin !== row.incoming.origin && (
                    <small>
                      {row.original.origin} → {row.incoming.origin}
                    </small>
                  )}
                </td>
                <td>
                  <RowValues row={row.original} />
                </td>
                <td>
                  <RowValues row={row.incoming} original={row.original} />
                  {row.keyChanged && <small>Mã dòng trong tệp đã thay đổi.</small>}
                </td>
                <td>{feedbackAction(row)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

type Mode = QuoteChangesRequest['source'] | 'REVIEW';
type Props = {
  detail: QuoteDetail;
  busy: boolean;
  dirty: boolean;
  editable: boolean;
  sent: boolean;
  run: (work: () => Promise<QuoteDetail>, success?: string) => Promise<boolean>;
  /** Chỗ cạnh nút "Thêm dòng" của khối dòng hàng: nút "Nhập Excel" hiện ở đó. */
  importSlot: HTMLElement | null;
  /** Báo cho màn cha biết lúc nào nhập được từ tệp (để gợi ý ở bảng trống). */
  onImportReady: (ready: boolean) => void;
};

function ExcelExport({ detail, profiles, disabled }: {
  detail: QuoteDetail;
  profiles: QuoteExcelTemplate[];
  disabled: boolean;
}) {
  const [exporting, setExporting] = useState(false);
  const choices = exportTemplates(profiles);
  const multiple = choices.length > 1;
  async function download(template: QuoteExcelTemplate) {
    if (disabled || exporting) return;
    setExporting(true);
    try { await exportCustomerSheet(detail, template); }
    catch { toast.error('Không xuất được tệp Excel.'); }
    finally { setExporting(false); }
  }
  const button = (
    <button
      type="button"
      disabled={disabled || exporting}
      aria-haspopup={multiple ? 'menu' : undefined}
      title={disabled ? undefined : multiple ? 'Chọn mẫu để xuất Excel' : 'Xuất theo mẫu ' + choices[0].name}
      onClick={multiple ? undefined : () => void download(choices[0])}
    >
      <Download size={16} aria-hidden="true" />
      {exporting ? 'Đang xuất…' : 'Xuất Excel chi tiết'}
      {multiple && <ChevronDown size={14} aria-hidden="true" />}
    </button>
  );
  if (!multiple || disabled || exporting) return button;
  return (
    <ActionMenu button={button} actions={choices.map((item) => ({
      key: item.id,
      label: item.name + (item.isDefault ? ' · Mặc định' : ''),
      icon: <FileSpreadsheet size={15} />,
      onClick: () => void download(item),
    }))} />
  );
}

export function QuoteReviewTools({ detail, editable, sent, busy, dirty, run, importSlot, onImportReady }: Props) {
  const { capabilities: c, currentUserId } = useCrm();
  const sales = c.canWriteQuote && detail.ownerUserId === currentUserId;
  const manager = c.isTenantAdmin || c.canManage || c.canApproveQuote;
  const allowed = sales || manager;
  const canEdit = sales || c.isTenantAdmin || c.canManage;
  const [entries, setEntries] = useState<QuoteReviewEntry[]>([]);
  const [profiles, setProfiles] = useState<QuoteExcelTemplate[]>([]);
  const [profileState, setProfileState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!allowed) return;
    let active = true;
    setProfileState('loading');
    void getQuoteExcelSettings().then(({ templates }) => {
      if (!active) return;
      setProfiles(templates.filter((item) => item.active));
      setProfileState('ready');
    }).catch(() => { if (active) setProfileState('error'); });
    return () => { active = false; };
  }, [allowed, retry, detail.id]);
  const [mode, setMode] = useState<Mode>();
  const [text, setText] = useState('');
  const [next, setNext] = useState('');
  const [pct, setPct] = useState('');
  const [suggested, setSuggested] = useState<number>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [signal, setSignal] = useState<QuoteSignal>(sales ? 'ACTIVE' : 'ADVICE');
  const [reload, setReload] = useState(0);
  const v = detail.version;
  const closed = ['ACCEPTED', 'DECLINED', 'EXPIRED', 'SUPERSEDED'].includes(v.status);
  useEffect(() => {
    if (!allowed) return;
    let ignore = false;
    const load = () =>
      quoteReviews(detail.id)
        .then((list) => {
          if (!ignore) {
            setEntries(list);
            setError('');
          }
        })
        .catch(() => {
          if (!ignore) setError('Không tải được trao đổi. Vui lòng tải lại.');
        });
    void load();
    const timer = setInterval(() => {
      if (!document.hidden && !mode) void load();
    }, 60000);
    return () => {
      ignore = true;
      clearInterval(timer);
    };
  }, [detail.id, v.versionNo, v.revision, allowed, reload, mode]);
  const canImport = canEdit && !sent && editable && !v.lines.length;
  const importReady = canImport && !!v.priceListId && profileState === 'ready';
  useEffect(() => {
    onImportReady(importReady);
    return () => onImportReady(false);
  }, [importReady, onImportReady]);
  if (!allowed) return null;
  const last = entries[0];
  const close = () => {
    setMode(undefined);
    setText('');
    setPct('');
    setNext('');
    setSuggested(undefined);
    setError('');
  };
  const save = async () => {
    if (closed) {
      close();
      return;
    }
    setSaving(true);
    setError('');
    try {
      const list = await postQuoteReview(detail.id, v.versionNo, {
        revision: v.revision,
        signal,
        text,
        nextAt: next ? new Date(next).toISOString() : null,
        reduction: signal === 'ADVICE' && pct ? Number(pct) : null,
      });
      setEntries(list);
      close();
      toast.success('Đã lưu trao đổi nội bộ.');
    } catch (e) {
      setError(quoteFormErrorMessage(e, 'Không lưu được trao đổi.'));
    } finally {
      setSaving(false);
    }
  };
  const disabled = busy || dirty;
  const opts = Object.entries(QUOTE_SIGNALS)
    .filter(([k]) => (k === 'ADVICE' ? manager : sales))
    .map(([value, label]) => ({ value, label }));
  return (
    <section className={styles.tools} aria-label="Excel và hỗ trợ Sales">
      <div className={styles.actions}>
        {profileState === 'error' && <button type="button" onClick={() => setRetry((n) => n + 1)}>Không tải được mẫu Excel · Thử lại</button>}
        {canEdit && sent && (
          <button
            type="button"
            disabled={disabled || !v.priceListId || profileState !== 'ready'}
            title={!v.priceListId ? 'Chọn và lưu bảng giá trước khi nhập' : 'Đọc tệp Excel'}
            onClick={() => setMode('FEEDBACK')}
          >
            <FileSpreadsheet size={16} />
            Nhận phản hồi Excel
          </button>
        )}
        {canEdit && editable && !!v.lines.length && (
          <button type="button" disabled={disabled} onClick={() => setMode('EDIT')}>
            <TableProperties size={16} />
            Sửa hàng loạt
          </button>
        )}
        {!!v.lines.length && (
          <ExcelExport detail={detail} profiles={profiles} disabled={disabled || profileState !== 'ready'} />
        )}
        <button type="button" disabled={disabled} onClick={() => setMode('REVIEW')}>
          <MessagesSquare size={16} />
          Trao đổi nội bộ {entries.length ? `(${entries.length})` : ''}
        </button>
      </div>
      {dirty ? (
        <small>Lưu các thay đổi trước khi thao tác.</small>
      ) : last ? (
        <div className={styles.latest}>
          <strong>
            {QUOTE_SIGNALS[last.signal]} · {last.author}
          </strong>{' '}
          {last.text}
          {last.nextAt && <span> · Hẹn {time(last.nextAt)}</span>}
        </div>
      ) : error ? (
        <small>{error}</small>
      ) : null}
      {canImport && importSlot && createPortal(
        <button
          type="button"
          className={salesStyles.buttonGhost}
          disabled={disabled || !v.priceListId || profileState !== 'ready'}
          title={!v.priceListId ? 'Chọn và lưu bảng giá trước khi nhập' : 'Đọc tệp Excel'}
          onClick={() => setMode('INITIAL')}
        >
          <FileSpreadsheet size={14} aria-hidden="true" /> Nhập Excel
        </button>,
        importSlot,
      )}
      {mode && mode !== 'REVIEW' && (
        <QuoteSheetDialog profiles={profiles} mode={mode} detail={detail} busy={busy} run={run} close={close} percent={suggested} />
      )}
      {mode === 'REVIEW' && (
        <CrmDialog
          open
          extraWide
          title="Theo dõi và hỗ trợ Sales"
          subtitle={`${detail.code}  /  ${detail.customerName}  /  Phiên bản ${v.versionNo}`}
          submitLabel={closed ? 'Đóng' : signal === 'ADVICE' ? 'Gửi đề xuất cho Sales' : 'Cập nhật theo dõi'}
          submitting={saving}
          onSubmit={() => void save()}
          onClose={close}
          dirty={!!text}
          submitDisabled={!closed && (!text.trim() || (signal === 'ADVICE' && !!pct && !(Number(pct) > 0 && Number(pct) < 100)))}
          error={error}
        >
          <div className={styles.dialog}>
            {!closed && (
              <>
                <div className={styles.flex}>
                  <SearchableSelect height={38} value={signal} options={opts} onChange={(s) => setSignal(s as QuoteSignal)} />
                  <label>
                    Hẹn tiếp theo <input type="datetime-local" value={next} onChange={(e) => setNext(e.target.value)} />
                  </label>
                  {signal === 'ADVICE' && (
                    <label>
                      Đề nghị giảm (%){' '}
                      <input type="number" min="0" max="99.99" step="0.01" value={pct} onChange={(e) => setPct(e.target.value)} />
                    </label>
                  )}
                </div>
                <textarea
                  rows={3}
                  maxLength={1500}
                  aria-label="Trao đổi"
                  placeholder={
                    signal === 'ADVICE'
                      ? 'Gợi ý nguồn nhập, phương án giá hoặc cách trao đổi với khách…'
                      : 'Ghi phản hồi của khách, ngân sách, lý do đánh giá và nội dung cần hỗ trợ…'
                  }
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
                <small>
                  Chỉ Sales phụ trách và quản lý có quyền xem. Đề xuất chưa làm thay đổi đơn giá hoặc trạng thái duyệt.
                </small>
              </>
            )}
            <div className={styles.sum}>
              <b>Lịch sử trao đổi và phản hồi Excel</b>
              <button type="button" onClick={() => setReload((v) => v + 1)}>
                Tải lại
              </button>
            </div>
            {!entries.length && <small>Chưa có trao đổi.</small>}
            {entries.map((item) => (
              <article key={item.id} className={styles.entry}>
                <div className={styles.sum}>
                  <b>
                    {QUOTE_SIGNALS[item.signal]} · {item.author}
                  </b>
                  <span>
                    Phiên bản {item.version} · {time(item.at)}
                  </span>
                </div>
                <p>{item.text}</p>
                {!!item.nextAt && <small>Hẹn {time(item.nextAt)}</small>}
                {!!item.reduction && (
                  <div className={styles.flex}>
                    <b>Đề xuất giảm {item.reduction}%</b>
                    {sales && editable && last.id === item.id && item.version === v.versionNo && !text && (
                      <button
                        type="button"
                        onClick={() => {
                          setSuggested(item.reduction ?? undefined);
                          setMode('EDIT');
                        }}
                      >
                        Xem thử trên nháp
                      </button>
                    )}
                  </div>
                )}
                {item.feedback && <ExcelDetails data={item.feedback} />}
              </article>
            ))}
          </div>
        </CrmDialog>
      )}
    </section>
  );
}
