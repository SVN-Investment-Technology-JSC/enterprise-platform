'use client';

import {
  REPORT_AUDIENCE_LABELS,
  reportSections,
  visibleReportBlocks,
  type ReportCenterCatalog,
  type ReportCenterCatalogItem,
  type ReportDocument,
  type ReportExportFormat,
} from '@enterprise-platform/contracts-workspace';
import { ArrowLeft, ChevronRight, FileSpreadsheet, FileText, FileType, ListChecks, Printer, RefreshCw, Table2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { emptyForm, formToParams, groupByAudience, missingRequired, saveBlob, type ReportFormState } from '../../report-center-model';
import { hiddenFieldCount, readHiddenFields, writeHiddenFields } from '../../report-hidden-fields';
import * as api from '../../workspace-api';
import { ReportDocumentView } from './report-document-view';
import { ReportFieldPicker } from './report-field-picker';
import { ReportParamsForm } from './report-params';
import styles from './report-center.module.scss';

/** Báo lỗi của server (đã là tiếng Việt) hoặc câu mặc định. */
const messageOf = (cause: unknown, fallback: string): string => (cause as { message?: string } | null)?.message ?? fallback;

/** Một báo cáo đang mở: form tham số, kết quả xem trước và các nút xuất. */
function ReportRunner({
  item,
  onBack,
  canExport = true,
}: {
  readonly item: ReportCenterCatalogItem;
  readonly onBack: () => void;
  /** Được xuất tệp (`workspace.report.export`); tắt thì ẩn nút xuất và in (bản in đi qua cùng đường xuất PDF). */
  readonly canExport?: boolean;
}) {
  const [form, setForm] = useState<ReportFormState>(() => emptyForm(item.key));
  const [doc, setDoc] = useState<ReportDocument>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<ReportExportFormat | 'print'>();
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => readHiddenFields(item.key));
  const [picking, setPicking] = useState(false);
  const sequence = useRef(0);

  const params = useMemo(() => formToParams(form), [form]);
  const blocked = missingRequired(item, form);
  const sections = useMemo(() => (doc ? reportSections(doc.blocks) : []), [doc]);
  const omitted = useMemo(() => hiddenFieldCount(sections, hidden), [sections, hidden]);
  const nothingLeft = doc !== undefined && doc.blocks.length > 0 && visibleReportBlocks(doc.blocks, hidden).length === 0;
  const exportParams = useMemo(() => (hidden.size > 0 ? { ...params, hide: [...hidden].join(',') } : params), [params, hidden]);

  const reload = useCallback(async () => {
    const run = ++sequence.current;
    if (blocked) {
      setDoc(undefined);
      setError(undefined);
      return;
    }
    setLoading(true);
    try {
      const loaded = await api.loadReportCenterReport(item.key, params);
      if (run === sequence.current) {
        setDoc(loaded);
        setError(undefined);
      }
    } catch (cause) {
      if (run === sequence.current) {
        setDoc(undefined);
        setError(messageOf(cause, 'Không tải được báo cáo.'));
      }
    } finally {
      if (run === sequence.current) setLoading(false);
    }
  }, [item.key, params, blocked]);

  // Đổi tham số thì tải lại sau một nhịp ngắn (gõ ngày liên tục không bắn từng lượt).
  useEffect(() => {
    const timer = setTimeout(() => void reload(), 250);
    return () => clearTimeout(timer);
  }, [reload]);

  const download = async (format: ReportExportFormat) => {
    setBusy(format);
    setError(undefined);
    try {
      const file = await api.fetchReportCenterFile(item.key, exportParams, format);
      saveBlob(file.blob, file.fileName);
    } catch (cause) {
      setError(messageOf(cause, 'Không xuất được tệp.'));
    } finally {
      setBusy(undefined);
    }
  };

  /** In: mở bản PDF A4 trong thẻ mới (đúng bố cục giấy) rồi người dùng in từ trình xem PDF. */
  const print = async () => {
    setBusy('print');
    setError(undefined);
    const popup = window.open('', '_blank');
    try {
      const file = await api.fetchReportCenterFile(item.key, exportParams, 'pdf');
      const url = URL.createObjectURL(file.blob);
      if (popup) popup.location.href = url;
      else saveBlob(file.blob, file.fileName);
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (cause) {
      popup?.close();
      setError(messageOf(cause, 'Không mở được bản in.'));
    } finally {
      setBusy(undefined);
    }
  };

  const disabled = blocked !== undefined || loading || busy !== undefined || nothingLeft;
  return (
    <div className={styles.root}>
      <button type="button" className={styles.back} onClick={onBack}>
        <ArrowLeft size={14} /> Trung tâm báo cáo
      </button>
      <div className={styles.pageHead}>
        <div>
          <h2>{item.name}</h2>
        </div>
        <div className={styles.actions}>
          <button type="button" className={styles.actionButton} aria-label="Tải lại" disabled={blocked !== undefined} onClick={() => void reload()}>
            <RefreshCw size={14} /> Tải lại
          </button>
          <button type="button" className={styles.actionButton} disabled={blocked !== undefined || !doc} onClick={() => setPicking(true)}>
            <ListChecks size={14} /> Chọn nội dung{omitted > 0 ? ` (đã bỏ ${omitted})` : ''}
          </button>
          {canExport ? (
            <>
              <button type="button" className={`${styles.actionButton} ${styles.primary}`} disabled={disabled} onClick={() => void download('xlsx')}>
                <FileSpreadsheet size={14} /> Xuất Excel
              </button>
              <button type="button" className={`${styles.actionButton} ${styles.primary}`} disabled={disabled} onClick={() => void download('pdf')}>
                <FileText size={14} /> Xuất PDF
              </button>
              <button type="button" className={`${styles.actionButton} ${styles.primary}`} disabled={disabled} onClick={() => void download('docx')}>
                <FileType size={14} /> Xuất Word
              </button>
              <button type="button" className={styles.actionButton} disabled={disabled} onClick={() => void download('csv')}>
                <Table2 size={14} /> CSV
              </button>
              <button type="button" className={styles.actionButton} disabled={disabled} onClick={() => void print()}>
                <Printer size={14} /> In
              </button>
            </>
          ) : null}
        </div>
      </div>
      <ReportParamsForm item={item} form={form} onChange={(patch) => setForm((current) => ({ ...current, ...patch }))} />
      {blocked ? <p className={styles.hint}>{blocked}</p> : null}
      {error ? (
        <p role="alert" className={styles.alert}>
          {error}
        </p>
      ) : null}
      {loading && !doc ? <p className={styles.loading}>Đang dựng báo cáo…</p> : null}
      {doc ? (
        <div aria-busy={loading}>
          <ReportDocumentView doc={doc} hidden={hidden} />
        </div>
      ) : null}
      {nothingLeft ? <p className={styles.hint}>Mọi nội dung đang bị bỏ. Bấm Chọn nội dung để chọn lại.</p> : null}
      {picking ? (
        <ReportFieldPicker
          sections={sections}
          hidden={hidden}
          onClose={() => setPicking(false)}
          onApply={(next) => {
            setHidden(next);
            writeHiddenFields(item.key, next);
            setPicking(false);
          }}
        />
      ) : null}
    </div>
  );
}

/** Thư viện báo cáo nhóm theo đối tượng; bấm một thẻ để mở báo cáo. */
export function ReportCenter() {
  const [catalog, setCatalog] = useState<ReportCenterCatalog>();
  const [error, setError] = useState<string>();
  const [activeKey, setActiveKey] = useState<string>();

  useEffect(() => {
    let alive = true;
    api
      .loadReportCenterCatalog()
      .then((loaded) => alive && setCatalog(loaded))
      .catch((cause) => alive && setError(messageOf(cause, 'Không tải được danh sách báo cáo.')));
    return () => {
      alive = false;
    };
  }, []);

  const active = catalog?.items.find((item) => item.key === activeKey);
  if (active) return <ReportRunner key={active.key} item={active} onBack={() => setActiveKey(undefined)} canExport={catalog?.canExport !== false} />;

  if (!catalog) {
    return error ? (
      <p role="alert" className={styles.alert}>
        {error}
      </p>
    ) : (
      <p className={styles.loading}>Đang tải thư viện báo cáo…</p>
    );
  }
  const groups = groupByAudience(catalog.items);
  if (groups.length === 0) return <p className={styles.hint}>Bạn chưa có báo cáo nào trong Trung tâm báo cáo. Hãy liên hệ quản trị công ty.</p>;
  return (
    <div className={styles.root}>
      {groups.map((group) => (
        <section key={group.audience} className={styles.group} aria-label={REPORT_AUDIENCE_LABELS[group.audience]}>
          <div className={styles.groupHead}>
            <h3>{REPORT_AUDIENCE_LABELS[group.audience]}</h3>
          </div>
          <div className={styles.cards}>
            {group.items.map((item) => (
              <button key={item.key} type="button" className={styles.card} onClick={() => setActiveKey(item.key)}>
                <strong>{item.name}</strong>
                <span className={styles.cardFoot}>
                  <span>
                    Mở báo cáo <ChevronRight size={14} style={{ verticalAlign: 'middle' }} />
                  </span>
                  {item.hasMoney && !catalog.canSeeMoney ? <span className={styles.tag}>Không gồm số tiền</span> : null}
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
