'use client';
import { useCallback, useEffect, useState } from 'react';
import { Loader2, MessageSquareText, Send } from 'lucide-react';
import type { HrmPayslipFeedbackThread } from '@enterprise-platform/contracts-hrm';
import { formatDateTime } from '@enterprise-platform/shared-ui';
import { hrmFetch } from '../hrm-api';
import { Button } from './button';
import { toast } from './toast';

export const PAYSLIP_FEEDBACK_MAX = 2000;

/** Dòng trạng thái ngắn của trao đổi (dùng cả ở danh sách phiếu và danh sách của HR). */
export function feedbackStatusText(status: HrmPayslipFeedbackThread['status'], side: 'EMPLOYEE' | 'HR'): string {
  if (status === 'OPEN') return side === 'HR' ? 'Chờ trả lời' : 'Chờ nhân sự trả lời';
  if (status === 'ANSWERED') return 'Nhân sự đã trả lời';
  return '';
}

/**
 * Trao đổi, khiếu nại trên một phiếu lương. `side = EMPLOYEE`: nhân viên xem và gửi trên phiếu của mình (trong hạn).
 * `side = HR`: người giữ quyền trả lời xem và trả lời.
 */
export function PayslipFeedbackPanel({
  payslipId,
  side,
  onChanged,
  autoFocus = false,
}: {
  payslipId: string;
  side: 'EMPLOYEE' | 'HR';
  onChanged?: (thread: HrmPayslipFeedbackThread) => void;
  /** Đặt con trỏ vào ô nhập ngay khi mở (bấm nút "Trao đổi với HR"). */
  autoFocus?: boolean;
}) {
  const path = side === 'EMPLOYEE' ? `/my-payslips/${payslipId}/feedback` : `/payslips/${payslipId}/feedback`;
  const [thread, setThread] = useState<HrmPayslipFeedbackThread | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [sending, setSending] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setThread((await hrmFetch<{ data: HrmPayslipFeedbackThread }>(path)).data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Không tải được trao đổi');
    } finally {
      setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    setMessage('');
    void load();
  }, [load]);

  async function send() {
    const text = message.trim();
    if (!text) return;
    setSending(true);
    try {
      const result = await hrmFetch<{ data: HrmPayslipFeedbackThread }>(path, {
        method: 'POST',
        body: JSON.stringify({ message: text }),
      });
      setThread(result.data);
      setMessage('');
      onChanged?.(result.data);
      toast.success(side === 'EMPLOYEE' ? 'Đã gửi cho phòng nhân sự' : 'Đã gửi trả lời');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Không gửi được');
    } finally {
      setSending(false);
    }
  }

  const deadline = thread?.deadline ? formatDateTime(thread.deadline) : '';
  const title = side === 'EMPLOYEE' ? 'Trao đổi với phòng nhân sự' : 'Trao đổi với nhân viên';

  return (
    <section aria-label={title} data-testid="payslip-feedback" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 print:hidden">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
          <MessageSquareText aria-hidden="true" className="size-4 text-blue-600" />
          {title}
        </h3>
        {thread?.status ? (
          <span className={`text-xs font-semibold ${thread.status === 'OPEN' ? 'text-amber-700' : 'text-emerald-700'}`}>
            {feedbackStatusText(thread.status, side)}
          </span>
        ) : null}
      </div>

      {loading ? (
        <p className="flex items-center gap-2 text-xs text-slate-500">
          <Loader2 className="size-3.5 animate-spin" /> Đang tải...
        </p>
      ) : error ? (
        <p role="alert" className="text-xs text-red-700">
          {error}
        </p>
      ) : (
        <>
          {thread && thread.messages.length > 0 ? (
            <ol className="space-y-2">
              {thread.messages.map((m) => {
                const mine = m.side === side;
                return (
                  <li key={m.id} className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
                    <div
                      className={`max-w-[85%] rounded-lg border px-3 py-2 text-xs ${
                        mine ? 'border-blue-100 bg-blue-50 text-slate-800' : 'border-slate-200 bg-slate-50 text-slate-800'
                      }`}
                    >
                      <div className="mb-0.5 text-[12px] text-slate-500">
                        <strong className="font-semibold text-slate-700">{m.authorName || (m.side === 'HR' ? 'Nhân sự' : 'Nhân viên')}</strong>
                        {' · '}
                        {formatDateTime(m.createdAt)}
                      </div>
                      <p className="whitespace-pre-wrap break-words">{m.body}</p>
                    </div>
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="text-xs text-slate-500">
              {side === 'EMPLOYEE'
                ? 'Có thắc mắc về phiếu lương này? Gửi cho phòng nhân sự ngay tại đây.'
                : 'Chưa có trao đổi.'}
            </p>
          )}

          {thread?.canSend ? (
            <div className="space-y-2">
              <textarea
                aria-label={side === 'EMPLOYEE' ? 'Nội dung gửi phòng nhân sự' : 'Nội dung trả lời'}
                value={message}
                maxLength={PAYSLIP_FEEDBACK_MAX}
                rows={3}
                autoFocus={autoFocus}
                onChange={(e) => setMessage(e.currentTarget.value)}
                placeholder={side === 'EMPLOYEE' ? 'Ví dụ: Tháng này em làm thêm 2 buổi chủ nhật nhưng chưa thấy tính.' : 'Nhập câu trả lời'}
                className="w-full resize-y rounded-lg border border-slate-200 px-3 py-2 text-xs outline-none focus:border-blue-400"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] text-slate-500">
                  {side === 'EMPLOYEE' && deadline ? `Gửi được đến ${deadline}` : ''}
                </span>
                <Button
                  type="button"
                  size="sm"
                  disabled={!message.trim() || sending}
                  onClick={() => void send()}
                  className="h-8 gap-1.5 text-xs font-semibold"
                >
                  {sending ? <Loader2 className="size-3.5 animate-spin" /> : <Send className="size-3.5" />}
                  {side === 'EMPLOYEE' ? 'Gửi' : 'Trả lời'}
                </Button>
              </div>
            </div>
          ) : side === 'EMPLOYEE' && thread ? (
            <p className="text-[12px] text-slate-500">
              {thread.deadline ? `Đã hết hạn trao đổi (${deadline}). Liên hệ trực tiếp phòng nhân sự nếu cần.` : 'Công ty chưa mở trao đổi trên phiếu lương.'}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}
