'use client';

import {
  DesktopAssistantApiError,
  DesktopInstallSteps,
  DesktopSwitchLink,
  Popconfirm,
  approveLinkRequest,
  describeLinkRequest,
  formatDateTime,
  isUserCode,
  listDesktopDevices,
  clearDeviceMark,
  readDeviceMark,
  writeDeviceMark,
  normalizeUserCode,
  isWindowsDesktop,
  revokeDesktopDevice,
  useDesktopInstall,
  useDesktopLinkCode,
  useDesktopSwitch,
  type DesktopDevice,
  type LinkRequestInfo,
} from '@enterprise-platform/shared-ui';
import { ArrowLeft, BellRing, Download, Loader2, Monitor, RefreshCw, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/sonner';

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
        <h1 className="m-0 text-[22px] font-bold tracking-[-0.3px]">Trợ lý desktop ERP</h1>
        <p className="m-0 mt-1 text-slate-600">Chat và nhận thông báo ngay trên màn hình, không cần mở trình duyệt.</p>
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

/** Chờ máy mới (sau khi đồng ý liên kết) tối đa chừng này, hỏi mỗi `NEW_DEVICE_POLL_MS`. */
const NEW_DEVICE_WAIT_MS = 2 * 60_000;
const NEW_DEVICE_POLL_MS = 1_500;

/**
 * Trang mở từ CHÍNH trợ lý (`?code=`, app mở bằng trình duyệt mặc định của máy đó): sau khi đồng ý, chờ máy MỚI xuất hiện (trợ lý đổi mã
 * lấy khoá) rồi ghi dấu máy cho trình duyệt này. Danh sách gốc lấy lúc mở trang, trước khi đồng ý.
 */
function useMarkNewDeviceAfterApprove(enabled: boolean, onFound: () => void) {
  const baseline = useRef<Promise<ReadonlySet<string> | undefined> | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onFoundRef = useRef(onFound);
  onFoundRef.current = onFound;

  useEffect(() => {
    if (!enabled) return undefined;
    baseline.current = listDesktopDevices().then(
      (devices) => new Set(devices.map((device) => device.id)),
      () => undefined,
    );
    return () => {
      if (timer.current !== undefined) clearTimeout(timer.current);
    };
  }, [enabled]);

  return useCallback(async () => {
    if (!enabled) return;
    const known = await baseline.current;
    const approvedAt = Date.now();
    const tick = async () => {
      try {
        const fresh = (await listDesktopDevices()).find((device) =>
          known ? !known.has(device.id) : Date.parse(device.createdAt) >= approvedAt - 2 * 60_000,
        );
        if (fresh) {
          writeDeviceMark(fresh.id);
          onFoundRef.current();
          return;
        }
      } catch {
        // Lỗi tạm thời: hỏi tiếp.
      }
      if (Date.now() - approvedAt < NEW_DEVICE_WAIT_MS) timer.current = setTimeout(() => void tick(), NEW_DEVICE_POLL_MS);
    };
    timer.current = setTimeout(() => void tick(), NEW_DEVICE_POLL_MS);
  }, [enabled]);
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
  const watchNewDevice = useMarkNewDeviceAfterApprove(fromLink, onLinked);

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
        void watchNewDevice();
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
          {done.approved ? `Đã liên kết${where}.` : `Đã từ chối${where}.`}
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
      title="Liên kết máy"
      description={fromLink ? 'Chỉ đồng ý khi mã khớp mã trên trợ lý.' : undefined}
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
  // Liên kết chuyển tài khoản chỉ có ý nghĩa trên Windows (có thể đã có trợ lý). MỘT mã cho cả trang: xin sẵn trên Windows, nút Cài và
  // liên kết chuyển dùng chung mã này (không xin mã thứ hai khi bấm cài).
  const [windows, setWindows] = useState(false);
  useEffect(() => setWindows(isWindowsDesktop(window.navigator.userAgent)), []);
  const linkCode = useDesktopLinkCode({ prefetch: windows });
  const { state, start, reset } = useDesktopInstall({ onLinked, linkCode });
  const idle = state.phase === 'idle';
  const busy = state.phase === 'starting';
  const sw = useDesktopSwitch(linkCode, { onLinked });
  return (
    <Card title="Cài trợ lý" highlight={state.phase !== 'linked'}>
      {idle || busy ? (
        <div className="flex flex-col gap-2">
          <div>
            <Button size="lg" disabled={busy} onClick={() => void start()}>
              {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Download className="size-4" aria-hidden />}
              Cài trợ lý
            </Button>
          </div>
          {windows ? <DesktopSwitchLink sw={sw} onInstall={() => void start()} /> : null}
        </div>
      ) : state.phase === 'error' || state.phase === 'expired' ? (
        <div className="flex flex-col gap-3">
          <p role="alert" className="m-0 rounded-lg bg-red-50 px-3 py-2 text-red-700">
            {state.phase === 'expired' ? 'Mã đã hết hạn.' : (state.error ?? 'Không cài được.')}
          </p>
          <div className="flex gap-2">
            <Button size="lg" onClick={() => void start()}>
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
          {state.phase === 'waiting' && state.downloadUrl ? (
            <div>
              {/* Luôn có cách tải lại bộ cài (cùng mã) ngay trên trang, không giấu trong "Gặp sự cố?". */}
              <a
                href={state.downloadUrl}
                download
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-sm font-medium text-slate-800 no-underline hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300"
              >
                <Download className="size-4" aria-hidden />
                Tải lại bộ cài
              </a>
            </div>
          ) : null}
          {state.phase === 'linked' ? (
            <div>
              <Button variant="outline" onClick={reset}>
                Cài cho máy khác
              </Button>
            </div>
          ) : null}
        </div>
      )}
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
      setDevices(await listDesktopDevices());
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
      // Gỡ đúng trợ lý của máy này: trình duyệt quên dấu máy để lời mời coi như máy chưa cài.
      if (readDeviceMark()?.deviceId === device.id.toLowerCase()) clearDeviceMark();
      setDevices((current) => current?.filter((item) => item.id !== device.id));
      toast.success(`Đã gỡ máy ${device.deviceName}.`);
    } catch (cause) {
      toast.error(cause instanceof DesktopAssistantApiError ? cause.message : 'Không gỡ được máy này.');
    } finally {
      setRemoving(undefined);
    }
  }

  return (
    <Card title="Máy đã liên kết">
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
          <span>Chưa có máy nào.</span>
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
                description="Trợ lý trên máy này sẽ ngừng nhận ngay."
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
