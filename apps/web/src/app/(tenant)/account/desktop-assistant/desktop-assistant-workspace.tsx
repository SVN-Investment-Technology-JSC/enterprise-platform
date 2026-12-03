'use client';

import {
  DesktopAssistantApiError,
  DesktopInstallSteps,
  DesktopSwitchEntry,
  DesktopSwitchProgress,
  Popconfirm,
  approveLinkRequest,
  describeLinkRequest,
  formatDateTime,
  isUserCode,
  listDesktopDevices,
  markBrowserLinked,
  normalizeUserCode,
  revokeDesktopDevice,
  useDesktopInstall,
  type DesktopDevice,
  type LinkRequestInfo,
} from '@enterprise-platform/shared-ui';
import { ArrowLeft, BellRing, Download, Loader2, Monitor, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';

/** Số máy tối đa mỗi người (khớp hợp đồng với máy chủ); máy mới liên kết thì máy cũ nhất bị gỡ. */
const MAX_DEVICES = 5;

const CATEGORIES = [
  { name: 'Thông báo', text: 'Giao việc, quy trình, chờ duyệt, lịch, điều xe và mọi thông báo trên chuông.' },
  { name: 'Chat nội bộ', text: 'Chat công ty, chat 1-1 và chat nhóm, nhắn ngay trong trợ lý.' },
  { name: 'Chat công việc', text: 'Tin nhắn trong công việc, dự án và khi có người nhắc tên bạn.' },
] as const;

export function DesktopAssistantWorkspace({ initialCode }: { initialCode?: string }) {
  const [reloadKey, setReloadKey] = useState(0);
  const onLinked = useCallback(() => setReloadKey((value) => value + 1), []);
  return (
    <div className="flex max-w-[860px] flex-col gap-4 text-[14px] text-slate-900">
      <div>
        <Link
          href="/account"
          className="mb-1.5 inline-flex items-center gap-1 text-[13px] font-medium text-blue-600 hover:underline"
        >
          <ArrowLeft className="size-3.5" aria-hidden />
          Tài khoản của tôi
        </Link>
        <h1 className="m-0 text-[22px] font-bold tracking-[-0.3px]">Trợ lý SVN ERP cho Windows: chat và thông báo</h1>
        <p className="m-0 mt-1 text-slate-600">
          Trợ lý là một biểu tượng nổi trên màn hình Windows: bấm vào để chat nội bộ và chat công việc (đầy đủ như web: tệp, ảnh,
          đính kèm) và xem thông báo hệ thống, không cần mở trình duyệt.
        </p>
      </div>

      {initialCode ? <LinkCard initialCode={initialCode} onLinked={onLinked} /> : null}
      <InstallCard onLinked={onLinked} />
      {initialCode ? null : (
        <details className="rounded-[14px] border border-slate-200 bg-white px-4 py-3">
          <summary className="w-fit cursor-pointer font-semibold text-blue-700">Gặp sự cố? Liên kết bằng mã</summary>
          <div className="mt-3">
            <LinkCard onLinked={onLinked} />
          </div>
        </details>
      )}
      <DevicesCard reloadKey={reloadKey} />
      <HowItWorksCard />
    </div>
  );
}

function Card({ title, description, children, highlight }: { title: string; description?: string; children: ReactNode; highlight?: boolean }) {
  return (
    <section
      className={`flex flex-col gap-3 rounded-[14px] border bg-white p-4 ${highlight ? 'border-blue-300 ring-2 ring-blue-100' : 'border-slate-200'}`}
    >
      <div>
        <h2 className="m-0 text-[16px] font-bold">{title}</h2>
        {description ? <p className="m-0 mt-0.5 text-slate-600">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** Đồng ý hoặc từ chối yêu cầu liên kết của một máy bằng mã trên trợ lý. */
function LinkCard({ initialCode, onLinked }: { initialCode?: string; onLinked: () => void }) {
  const [code, setCode] = useState(() => (initialCode ? normalizeUserCode(initialCode) : ''));
  const [info, setInfo] = useState<LinkRequestInfo | null>(null);
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<{ approved: boolean; deviceName: string | null }>();
  const valid = isUserCode(code);
  const fromLink = Boolean(initialCode);

  // Có tên máy thì hiện để đối chiếu; server chưa hỗ trợ thì thôi, vẫn đồng ý được bằng mã.
  useEffect(() => {
    setInfo(null);
    if (!valid) return undefined;
    let active = true;
    void describeLinkRequest(code).then((value) => active && setInfo(value));
    return () => {
      active = false;
    };
  }, [code, valid]);

  async function submit(approve: boolean) {
    if (!valid || busy) return;
    setBusy(approve ? 'approve' : 'deny');
    setError(undefined);
    try {
      const result = await approveLinkRequest(code, approve);
      setDone(result);
      if (approve) {
        toast.success('Đã liên kết trợ lý với tài khoản của bạn.');
        onLinked();
      }
    } catch (cause) {
      setError(cause instanceof DesktopAssistantApiError ? cause.message : 'Không xử lý được yêu cầu liên kết. Vui lòng thử lại.');
    } finally {
      setBusy(null);
    }
  }

  if (done) {
    const where = done.deviceName ? ` máy ${done.deviceName}` : '';
    return (
      <Card title={done.approved ? 'Đã liên kết' : 'Đã từ chối'} highlight>
        <p role="status" className="m-0 text-slate-700">
          {done.approved
            ? `Đã liên kết${where} với tài khoản của bạn. Bạn có thể quay lại trợ lý, nó sẽ tự nhận kết quả sau vài giây.`
            : `Đã từ chối yêu cầu liên kết${where}. Trợ lý sẽ không nhận thông báo của bạn.`}
        </p>
        <div>
          <Button variant="outline" onClick={() => { setDone(undefined); setCode(''); }}>
            Liên kết máy khác
          </Button>
        </div>
      </Card>
    );
  }

  return (
    <Card
      title="Liên kết máy với tài khoản"
      description={
        fromLink
          ? 'Một trợ lý đang xin liên kết với tài khoản của bạn. Chỉ đồng ý khi mã dưới đây khớp mã đang hiện trên trợ lý.'
          : 'Trợ lý đã chạy mà chưa tự liên kết và đang hiện một mã? Nhập mã đó để liên kết máy ấy với tài khoản của bạn.'
      }
      highlight={fromLink}
    >
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          void submit(true);
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="text-[12px] font-semibold uppercase tracking-wide text-slate-500">Mã liên kết</span>
          <input
            value={code}
            onChange={(event) => {
              setCode(normalizeUserCode(event.target.value.slice(0, 12)));
              setError(undefined);
            }}
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            placeholder="WXYZ-2345"
            aria-invalid={code.length > 0 && !valid}
            className="h-10 w-[180px] rounded-lg border border-slate-300 bg-white px-3 font-mono text-[16px] tracking-[0.12em] outline-none focus-visible:border-blue-500 focus-visible:ring-2 focus-visible:ring-blue-200"
          />
        </label>
        <Button type="submit" size="lg" disabled={!valid || busy !== null}>
          {busy === 'approve' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          Đồng ý liên kết
        </Button>
        <Button type="button" size="lg" variant="outline" disabled={!valid || busy !== null} onClick={() => void submit(false)}>
          {busy === 'deny' ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          Từ chối
        </Button>
      </form>
      {info ? (
        <p className="m-0 text-slate-700">
          Máy xin liên kết: <strong>{info.deviceName}</strong>
          {info.appVersion ? <span className="text-slate-500"> · trợ lý {info.appVersion}</span> : null}
          {info.expiresAt ? <span className="text-slate-500"> · mã hết hạn {formatDateTime(info.expiresAt)}</span> : null}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="m-0 rounded-lg bg-red-50 px-3 py-2 text-red-700">
          {error}
        </p>
      ) : null}
    </Card>
  );
}

function InstallCard({ onLinked }: { onLinked: () => void }) {
  const { state, start, startSwitch, reset } = useDesktopInstall({ onLinked });
  const idle = state.phase === 'idle';
  const busy = state.phase === 'starting';
  return (
    <Card
      title="Cài trợ lý thông báo"
      description="Dành cho máy tính Windows 10 và 11 (64-bit). Chạy ở khay hệ thống, rất nhẹ, không cần quyền quản trị."
      highlight={state.phase !== 'linked'}
    >
      {idle || busy ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button size="lg" disabled={busy} onClick={() => void start()}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Download className="size-4" aria-hidden />}
              Đồng ý cài trợ lý
            </Button>
            <span className="text-[13px] text-slate-500">
              Bấm một lần: tải bộ cài, mở tệp vừa tải là trợ lý tự cài và tự liên kết với tài khoản này.
            </span>
          </div>
          <DesktopSwitchEntry busy={busy} onSwitch={() => void startSwitch()} />
        </div>
      ) : state.mode === 'switch' && (state.phase === 'waiting' || state.phase === 'linked') ? (
        <div className="flex flex-col gap-3">
          <DesktopSwitchProgress state={state} onInstall={() => void start()} />
          <div>
            <Button variant="outline" onClick={reset}>
              {state.phase === 'linked' ? 'Xong' : 'Hủy'}
            </Button>
          </div>
        </div>
      ) : state.phase === 'error' || state.phase === 'expired' ? (
        <div className="flex flex-col gap-3">
          <p role="alert" className="m-0 rounded-lg bg-red-50 px-3 py-2 text-red-700">
            {state.phase === 'expired'
              ? 'Đã quá 15 phút mà trợ lý chưa liên kết. Bấm "Thử lại" để lấy mã mới.'
              : (state.error ?? 'Không bắt đầu được việc cài đặt. Vui lòng thử lại.')}
          </p>
          <div className="flex gap-2">
            <Button size="lg" onClick={() => void (state.mode === 'switch' ? startSwitch() : start())}>
              Thử lại
            </Button>
            <Button size="lg" variant="outline" onClick={reset}>
              Hủy
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <DesktopInstallSteps state={state} />
          {state.phase === 'linked' ? (
            <div>
              <Button variant="outline" onClick={reset}>
                Cài cho máy khác
              </Button>
            </div>
          ) : null}
        </div>
      )}
      <p className="m-0 text-[13px] text-slate-500">macOS: sắp có.</p>
    </Card>
  );
}

function DevicesCard({ reloadKey }: { reloadKey: number }) {
  const [devices, setDevices] = useState<DesktopDevice[]>();
  const [error, setError] = useState<string>();
  const [removing, setRemoving] = useState<string>();

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const list = await listDesktopDevices();
      // Cờ xấp xỉ cho thẻ mời ở trang đăng nhập (xem `markBrowserLinked`).
      markBrowserLinked(list.length > 0);
      setDevices(list);
    } catch (cause) {
      setDevices(undefined);
      setError(cause instanceof DesktopAssistantApiError ? cause.message : 'Không tải được danh sách máy đã liên kết.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  async function remove(device: DesktopDevice) {
    setRemoving(device.id);
    try {
      await revokeDesktopDevice(device.id);
      setDevices((current) => current?.filter((item) => item.id !== device.id));
      toast.success(`Đã gỡ máy ${device.deviceName}.`);
    } catch (cause) {
      toast.error(cause instanceof DesktopAssistantApiError ? cause.message : 'Không gỡ được máy này.');
    } finally {
      setRemoving(undefined);
    }
  }

  return (
    <Card title="Máy đã liên kết" description={`Mỗi người liên kết tối đa ${MAX_DEVICES} máy. Gỡ một máy thì trợ lý trên máy đó ngừng nhận thông báo ngay.`}>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-red-50 px-3 py-2 text-red-700">
          <span>{error}</span>
          <Button variant="outline" onClick={() => void load()}>
            <RefreshCw className="size-3.5" aria-hidden />
            Thử lại
          </Button>
        </div>
      ) : devices === undefined ? (
        <p role="status" className="m-0 flex items-center gap-2 text-slate-500">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          Đang tải danh sách máy...
        </p>
      ) : devices.length === 0 ? (
        <div className="flex items-center gap-3 rounded-lg border border-dashed border-slate-300 px-4 py-5 text-slate-600">
          <BellRing className="size-5 flex-none text-slate-400" aria-hidden />
          <span>Chưa có máy nào liên kết. Tải và cài trợ lý ở trên để nhận thông báo khi bạn không mở ERP.</span>
        </div>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y divide-slate-100 p-0">
          {devices.map((device) => (
            <li key={device.id} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
              <span className="grid size-9 flex-none place-items-center rounded-lg bg-slate-100 text-slate-600">
                <Monitor className="size-[18px]" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold">{device.deviceName}</span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-medium ${device.online ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}
                  >
                    <span className={`size-1.5 rounded-full ${device.online ? 'bg-emerald-500' : 'bg-slate-400'}`} aria-hidden />
                    {device.online ? 'Đang kết nối' : 'Ngoại tuyến'}
                  </span>
                </div>
                <p className="m-0 text-[13px] text-slate-500">
                  {device.appVersion ? `Phiên bản ${device.appVersion} · ` : ''}
                  Liên kết {formatDateTime(device.createdAt)}
                  {device.lastSeenAt ? ` · Kết nối lần cuối ${formatDateTime(device.lastSeenAt)}` : ' · Chưa kết nối lần nào'}
                </p>
              </div>
              <Popconfirm
                title={`Gỡ máy ${device.deviceName}?`}
                description="Trợ lý trên máy này sẽ ngừng nhận thông báo ngay. Muốn dùng lại thì liên kết lại từ trợ lý."
                okText="Gỡ máy"
                cancelText="Hủy"
                okType="danger"
                placement="bottom-end"
                loading={removing === device.id}
                onConfirm={() => remove(device)}
              >
                <Button variant="destructive" disabled={removing === device.id}>
                  <Trash2 className="size-3.5" aria-hidden />
                  Gỡ
                </Button>
              </Popconfirm>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function HowItWorksCard() {
  return (
    <Card title="Trợ lý làm được gì">
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {CATEGORIES.map((category) => (
          <li key={category.name} className="flex flex-col gap-0.5 rounded-lg bg-slate-50 px-3 py-2">
            <span className="font-semibold">{category.name}</span>
            <span className="text-slate-600">{category.text}</span>
          </li>
        ))}
      </ul>
      <p className="m-0 text-slate-600">
        Trợ lý chỉ hiện thông báo khi bạn <strong>không mở web ERP</strong>. Đang mở web thì web đã tự báo, trợ lý im lặng nhưng vẫn
        ghi thông báo vào danh sách riêng của nó để bạn xem lại. Mỗi mục có thể bật hoặc tắt riêng trong cài đặt của trợ lý.
      </p>
      <p className="m-0 text-slate-600">
        <strong>Chat ngay trong trợ lý</strong>: bấm biểu tượng nổi để mở khung có ba tab Thông báo, Chat nội bộ, Chat công việc; gửi tin,
        ảnh, tệp, kéo thả, dán ảnh, nhắc tên, trả lời, ghim như trên web. Bấm vào thông báo chat là mở đúng cuộc trò chuyện ngay trong
        trợ lý; thông báo khác (hồ sơ, công việc, lịch) mở đúng trang trên web.
      </p>
      <p className="m-0 text-slate-600">
        <strong>Một tài khoản mỗi máy</strong>: trợ lý gắn cố định với tài khoản đã liên kết, đăng xuất web không tắt trợ lý. Người khác dùng
        máy này muốn nhận thông báo và chat của mình thì đăng nhập web bằng tài khoản của họ rồi bấm &quot;Chuyển trợ lý sang tài khoản này&quot;;
        tài khoản cũ sẽ ngừng nhận trên máy này.
      </p>
    </Card>
  );
}
