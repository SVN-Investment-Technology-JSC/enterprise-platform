'use client';

import { DEFAULT_CONNECT_CALL_SETTINGS, type ConnectMeetingView, type CreateConnectMeetingBody } from '@enterprise-platform/contracts-connect';
import { UserPlus } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { PersonPicker } from '../staff-contact';
import { Dialog } from '../ui-parts';
import ui from '../ui.module.css';
import { copyToClipboard, staffMeetingsApi, type StaffMeetingsApi } from './connect-meetings-api';
import { MeetingForm, MeetingListCard, upcomingMeetings } from './customer-meetings-page';

/**
 * NHÂN VIÊN mời khách họp online từ một hội thoại (mẫu màn 14): "Họp ngay" (mở phòng họp nội bộ `/meet/<mã>` ở cửa sổ mới, khách nhận thẻ mời trong chat và đẩy)
 * hoặc "Lên lịch họp" (thẻ mời + nhắc trước giờ). Mời thêm đồng nghiệp ngoài thành viên hội thoại. Danh sách cuộc họp sắp tới của hội thoại ở dưới (Tham gia / Sao chép link / Huỷ).
 */
export function StaffMeetingDialog({
  conversationId,
  customerName,
  meId,
  onClose,
  api = staffMeetingsApi,
  now: clock = Date.now,
}: {
  readonly conversationId: string;
  readonly customerName: string;
  readonly meId: string;
  readonly onClose: () => void;
  readonly api?: StaffMeetingsApi;
  readonly now?: () => number;
}) {
  const [config, setConfig] = useState({ maxScheduleDays: DEFAULT_CONNECT_CALL_SETTINGS.meetingMaxScheduleDays, defaultMinutes: DEFAULT_CONNECT_CALL_SETTINGS.meetingDefaultMinutes });
  const [items, setItems] = useState<readonly ConnectMeetingView[]>([]);
  const [colleagues, setColleagues] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const now = clock();
  const load = useCallback(async () => {
    try {
      setItems((await api.list(conversationId)).items);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không tải được cuộc họp của hội thoại.');
    }
  }, [api, conversationId]);
  useEffect(() => {
    void api
      .settings()
      .then((s) => setConfig({ maxScheduleDays: s.meetingMaxScheduleDays, defaultMinutes: s.meetingDefaultMinutes }))
      .catch(() => undefined);
    void load();
  }, [api, load]);
  const submit = async (body: CreateConnectMeetingBody) => {
    // "Họp ngay": mở cửa sổ ngay trong cú bấm (trình duyệt chặn popup mở sau khi chờ mạng), gán địa chỉ khi máy chủ trả.
    const popup = !body.scheduledAt && typeof window !== 'undefined' ? window.open('', '_blank') : null;
    try {
      const { conversationId: _ignored, ...rest } = body;
      void _ignored;
      const meeting = await api.create(conversationId, { ...rest, ...(colleagues.length ? { staffUserIds: colleagues } : {}) });
      if (!body.scheduledAt) {
        if (popup) popup.location.href = meeting.joinPath;
        else if (typeof window !== 'undefined') window.open(meeting.joinPath, '_blank', 'noopener');
        onClose();
        return;
      }
      setNotice('Đã lên lịch họp và gửi lời mời vào cuộc trò chuyện.');
      setColleagues([]);
      await load();
    } catch (cause) {
      popup?.close();
      throw cause;
    }
  };
  const upcoming = upcomingMeetings(items, now);
  return (
    <Dialog label="Họp online với khách" onClose={onClose} wide>
      <span className={ui.dialogSub} style={{ marginTop: -6 }}>
        Khách nhận thẻ mời trong cuộc trò chuyện và vào phòng họp ngay trên cổng khách; biên bản họp tự gắn vào cuộc trò chuyện (và đơn hàng nếu có).
      </span>
      <MeetingForm mode="now" config={config} conversationId={conversationId} defaultTitle={`Họp với ${customerName}`.slice(0, 120)} now={now} onSubmit={submit} onCancel={onClose} />
      <button type="button" className={`${ui.btn} ${ui.sm}`} style={{ justifySelf: 'start' }} onClick={() => setPicking(true)}>
        <UserPlus size={15} aria-hidden="true" /> Mời thêm đồng nghiệp{colleagues.length ? ` (${colleagues.length})` : ''}
      </button>
      {notice ? (
        <p className={ui.muted} role="status">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p className={ui.err} role="alert">
          {error}
        </p>
      ) : null}
      {upcoming.length > 0 ? (
        <div style={{ display: 'grid', gap: 6 }}>
          <b>Sắp diễn ra</b>
          {upcoming.map((meeting) => (
            <MeetingListCard
              key={meeting.id}
              meeting={meeting}
              now={now}
              onJoin={(m) => window.open(m.joinPath, '_blank', 'noopener')}
              onCopy={(m) => void copyToClipboard(m.copyLink).then((ok) => setNotice(ok ? 'Đã sao chép link cuộc họp.' : m.copyLink))}
              onCancel={(m) =>
                void api
                  .cancel(m.id)
                  .then(load)
                  .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : 'Chưa huỷ được cuộc họp.'))
              }
            />
          ))}
        </div>
      ) : null}
      {picking ? (
        <PersonPicker
          meId={meId}
          title="Mời thêm đồng nghiệp vào cuộc họp"
          multi
          confirmLabel="Chọn"
          exclude={colleagues}
          onConfirm={(ids) => setColleagues((list) => [...new Set([...list, ...ids])])}
          onClose={() => setPicking(false)}
        />
      ) : null}
    </Dialog>
  );
}
