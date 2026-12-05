'use client';

import {
  SOCIAL_REPORT_NOTE_MAX,
  SOCIAL_REPORT_REASON_MAX,
  SOCIAL_REPORT_STATUSES,
  SOCIAL_REPORT_STATUS_LABELS,
  SOCIAL_REPORT_SUGGESTED_REASONS,
  SOCIAL_REPORT_TARGET_LABELS,
  type ResolveSocialReportRequest,
  type SocialReport,
  type SocialReportListQuery,
  type SocialReportPage,
  type SocialReportStatus,
} from '@enterprise-platform/contracts-social';
import { Check, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { errorMessage } from '../../social-api';
import { formatRelativeTime } from '../../social.model';
import { SocialLink } from '../../social-navigation';
import { Button } from '../../ui/button';
import { Tabs, TabsList, TabsTrigger } from '../../ui/tabs';
import { Textarea } from '../../ui/textarea';
import { Dialog, Field, userSubtitle } from '../ui';
import { UserAvatar } from '../user-avatar';
import { ALERT, BADGE, CONFIRM_TEXT, EMPTY_LINE, PANEL, REASON, ROW, ROW_LIST, ROW_META, ROW_TEXT, ROW_TITLE, SKELETON } from './group-ui';
import { appendUnique, reportReasonError } from './groups.model';
import {
  createReport,
  listGroupReports,
  listModerationReports,
  resolveGroupReport,
  resolveModerationReport,
} from './social-groups-api';

/** Hộp báo cáo vi phạm một nhóm: chọn lý do gợi ý hoặc tự viết. */
export function GroupReportDialog({
  open,
  groupId,
  groupName,
  onClose,
  onDone,
}: {
  readonly open: boolean;
  readonly groupId: string;
  readonly groupName: string;
  readonly onClose: () => void;
  readonly onDone: () => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (open) {
      setReason('');
      setError(undefined);
      setBusy(false);
    }
  }, [open]);

  const submit = async () => {
    const problem = reportReasonError(reason);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(undefined);
    try {
      await createReport({ targetType: 'group', targetId: groupId, reason: reason.trim() });
      onDone();
    } catch (cause) {
      setError(errorMessage(cause, 'Không gửi được báo cáo.'));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title="Báo cáo nhóm"
      submitLabel="Gửi báo cáo"
      submittingLabel="Đang gửi…"
      submitting={busy}
      submitDisabled={reason.trim().length === 0}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <p className={CONFIRM_TEXT}>Gửi báo cáo về nhóm "{groupName}" tới người quản trị xem xét.</p>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Lý do gợi ý">
        {SOCIAL_REPORT_SUGGESTED_REASONS.map((item) => (
          <Button
            key={item}
            type="button"
            variant="outline"
            size="sm"
            className="h-[26px] rounded-full px-2.5 text-[12.5px] font-normal text-slate-600 data-[active=true]:border-amber-400 data-[active=true]:bg-amber-50 data-[active=true]:font-semibold data-[active=true]:text-zinc-900"
            data-active={reason === item}
            onClick={() => setReason(item)}
          >
            {item}
          </Button>
        ))}
      </div>
      <Field label="Lý do" required hint={`${reason.length}/${SOCIAL_REPORT_REASON_MAX}`}>
        <Textarea
          rows={3}
          value={reason}
          maxLength={SOCIAL_REPORT_REASON_MAX}
          placeholder="Mô tả vấn đề của nhóm này"
          onChange={(event) => setReason(event.target.value)}
        />
      </Field>
    </Dialog>
  );
}

type ResolveReport = (reportId: string, body: ResolveSocialReportRequest) => Promise<SocialReport>;

function ResolveDialog({
  report,
  decision,
  resolve,
  onClose,
  onResolved,
}: {
  readonly report?: SocialReport;
  readonly decision: ResolveSocialReportRequest['status'];
  readonly resolve: ResolveReport;
  readonly onClose: () => void;
  readonly onResolved: (report: SocialReport) => void;
}) {
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    setNote('');
    setError(undefined);
    setBusy(false);
  }, [report]);

  const submit = async () => {
    if (!report) return;
    setBusy(true);
    setError(undefined);
    try {
      onResolved(await resolve(report.id, { status: decision, note: note.trim() || undefined }));
    } catch (cause) {
      setError(errorMessage(cause, 'Không xử lý được báo cáo.'));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={Boolean(report)}
      title={decision === 'resolved' ? 'Đánh dấu đã xử lý' : 'Bỏ qua báo cáo'}
      submitLabel={decision === 'resolved' ? 'Đã xử lý' : 'Bỏ qua'}
      submittingLabel="Đang lưu…"
      submitting={busy}
      error={error}
      onSubmit={() => void submit()}
      onClose={onClose}
    >
      <Field label="Ghi chú" hint={`${note.length}/${SOCIAL_REPORT_NOTE_MAX}`}>
        <Textarea
          rows={3}
          value={note}
          maxLength={SOCIAL_REPORT_NOTE_MAX}
          placeholder="Ghi chú cách xử lý (không bắt buộc)"
          onChange={(event) => setNote(event.target.value)}
        />
      </Field>
    </Dialog>
  );
}

/** Mục "Báo cáo" của nhóm (quản trị nhóm): hàng đợi báo cáo theo trạng thái. */
export function GroupReports({
  groupId,
  onChanged,
  focusReportId,
}: {
  readonly groupId: string;
  readonly onChanged: () => void;
  /** Báo cáo từ liên kết thông báo (`?report=<id>`): tô và cuộn tới. */
  readonly focusReportId?: string;
}) {
  const load = useCallback((query: SocialReportListQuery) => listGroupReports(groupId, query), [groupId]);
  const resolve = useCallback<ResolveReport>((reportId, body) => resolveGroupReport(groupId, reportId, body), [groupId]);
  return <ReportQueue label="Báo cáo của nhóm" load={load} resolve={resolve} onChanged={onChanged} focusReportId={focusReportId} />;
}

/**
 * Thẻ "Báo cáo vi phạm" của trang Chờ duyệt (kiểm duyệt viên): báo cáo bài, bình luận trên Tường công ty và trong nhóm
 * công khai. Báo cáo của nhóm riêng tư chỉ ở mục Báo cáo của nhóm đó.
 */
export function ModerationReports({
  onChanged,
  focusReportId,
}: {
  readonly onChanged?: () => void;
  /** Báo cáo từ liên kết thông báo (`?report=<id>`): tô và cuộn tới. */
  readonly focusReportId?: string;
}) {
  return (
    <ReportQueue
      label="Báo cáo vi phạm"
      load={listModerationReports}
      resolve={resolveModerationReport}
      onChanged={onChanged}
      focusReportId={focusReportId}
    />
  );
}

/** Hàng đợi báo cáo theo trạng thái (dùng chung cho nhóm và kiểm duyệt viên): xem, đánh dấu đã xử lý hoặc bỏ qua. */
function ReportQueue({
  label,
  load: fetchPage,
  resolve,
  onChanged,
  focusReportId,
}: {
  readonly label: string;
  readonly load: (query: SocialReportListQuery) => Promise<SocialReportPage>;
  readonly resolve: ResolveReport;
  readonly onChanged?: () => void;
  readonly focusReportId?: string;
}) {
  const [status, setStatus] = useState<SocialReportStatus>('open');
  const [items, setItems] = useState<readonly SocialReport[]>([]);
  const [cursor, setCursor] = useState<string>();
  const [openCount, setOpenCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string>();
  const [target, setTarget] = useState<{ readonly report: SocialReport; readonly decision: 'resolved' | 'dismissed' }>();
  const generation = useRef(0);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    setLoading(true);
    setError(undefined);
    try {
      const page = await fetchPage({ status });
      if (mine !== generation.current) return;
      setItems(page.items);
      setCursor(page.nextCursor);
      setOpenCount(page.openCount);
    } catch (cause) {
      if (mine === generation.current) setError(errorMessage(cause, 'Không tải được báo cáo.'));
    } finally {
      if (mine === generation.current) setLoading(false);
    }
  }, [fetchPage, status]);

  useEffect(() => {
    void load();
  }, [load]);

  const loadMore = async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const page = await fetchPage({ status, cursor });
      setItems((current) => appendUnique(current, page.items));
      setCursor(page.nextCursor);
    } catch (cause) {
      setError(errorMessage(cause, 'Không tải thêm được báo cáo.'));
    } finally {
      setLoadingMore(false);
    }
  };

  // Báo cáo từ liên kết: cuộn tới khi đã có trong danh sách; không thấy (đã xử lý, ở trang sau) thì báo một dòng.
  const focusRef = useRef<HTMLLIElement>(null);
  const focusFound = Boolean(focusReportId && items.some((report) => report.id === focusReportId));
  useEffect(() => {
    if (focusFound) focusRef.current?.scrollIntoView?.({ block: 'center' });
  }, [focusFound, focusReportId]);

  return (
    <section className={PANEL} aria-label={label}>
      <Tabs value={status} onValueChange={(value) => setStatus(value as SocialReportStatus)}>
        <TabsList aria-label="Trạng thái báo cáo">
          {SOCIAL_REPORT_STATUSES.map((key) => (
            <TabsTrigger key={key} value={key}>
              {SOCIAL_REPORT_STATUS_LABELS[key]}
              {key === 'open' && openCount > 0 ? <span className={BADGE}>{openCount}</span> : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      {error ? (
        <p role="alert" className={ALERT}>
          <span>{error}</span>
          <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
            Thử lại
          </Button>
        </p>
      ) : null}

      {focusReportId && !loading && !error && !focusFound ? (
        <p role="status" className={EMPTY_LINE}>
          Báo cáo trong thông báo không có ở danh sách này; có thể đã được xử lý.
        </p>
      ) : null}

      {loading ? (
        <ul className={`${ROW_LIST} gap-1.5`} aria-busy="true">
          {[0, 1, 2].map((key) => (
            <li key={key} className={`${SKELETON} h-14`} />
          ))}
        </ul>
      ) : items.length === 0 && !error ? (
        <p className={EMPTY_LINE}>
          {status === 'open' ? 'Không có báo cáo nào đang chờ xử lý.' : 'Chưa có báo cáo nào ở trạng thái này.'}
        </p>
      ) : (
        <ul className={ROW_LIST}>
          {items.map((report) => (
            <li
              key={report.id}
              ref={report.id === focusReportId ? focusRef : undefined}
              aria-current={report.id === focusReportId ? 'true' : undefined}
              className={`${ROW} items-start${report.id === focusReportId ? ' rounded-lg px-2 ring-2 ring-inset ring-blue-500' : ''}`}
            >
              <UserAvatar user={report.reporter} size={32} />
              <div className={ROW_TEXT}>
                <span className={ROW_TITLE}>
                  <b>{report.reporter.name}</b> báo cáo {SOCIAL_REPORT_TARGET_LABELS[report.targetType].toLowerCase()}
                  {report.target ? (
                    <>
                      :{' '}
                      {report.target.postId ? (
                        <SocialLink
                          className="text-blue-700 hover:underline"
                          to={{
                            name: 'post',
                            postId: report.target.postId,
                            commentId: report.target.commentId,
                          }}
                        >
                          {report.target.label}
                        </SocialLink>
                      ) : (
                        report.target.label
                      )}
                    </>
                  ) : null}
                </span>
                <span className={ROW_META}>
                  {[userSubtitle(report.reporter), formatRelativeTime(report.createdAt)].filter(Boolean).join(' · ')}
                </span>
                <p className={REASON}>{report.reason}</p>
                {report.status !== 'open' ? (
                  <span className={ROW_META}>
                    {SOCIAL_REPORT_STATUS_LABELS[report.status]}
                    {report.handledBy ? ` bởi ${report.handledBy.name}` : ''}
                    {report.handleNote ? `: ${report.handleNote}` : ''}
                  </span>
                ) : null}
              </div>
              {report.status === 'open' ? (
                <div className="flex flex-none items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    className="h-8 gap-1.5 px-3.5 text-[13px] font-semibold"
                    onClick={() => setTarget({ report, decision: 'resolved' })}
                  >
                    <Check size={14} aria-hidden="true" />
                    Đã xử lý
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-8 gap-1.5 px-3.5 text-[13px]"
                    onClick={() => setTarget({ report, decision: 'dismissed' })}
                  >
                    <X size={14} aria-hidden="true" />
                    Bỏ qua
                  </Button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {cursor ? (
        <div className="flex justify-center py-1">
          <Button type="button" variant="outline" disabled={loadingMore} onClick={() => void loadMore()}>
            {loadingMore ? 'Đang tải…' : 'Xem thêm'}
          </Button>
        </div>
      ) : null}

      <ResolveDialog
        report={target?.report}
        decision={target?.decision ?? 'resolved'}
        resolve={resolve}
        onClose={() => setTarget(undefined)}
        onResolved={(report) => {
          setTarget(undefined);
          setItems((current) => current.filter((item) => item.id !== report.id));
          setOpenCount((count) => Math.max(0, count - 1));
          onChanged?.();
        }}
      />
    </section>
  );
}
