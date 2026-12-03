'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { createLinkCode, listDesktopDevices } from './desktop-assistant-api';
import { desktopAssistantLinkUrl, type DesktopDevice } from './desktop-assistant-contract';

/**
 * Chuyển trợ lý trên máy này sang tài khoản đang đăng nhập (hợp đồng mục 5i), bằng MỘT cú bấm:
 * - mã một lần được xin sẵn ở nền khi thẻ/trang hiện (sống 15 phút; xin lại khi còn dưới 2 phút, hoặc khi tab quay lại mà mã sắp hết);
 * - nút là thẻ `<a href="svnerp-assistant://link?code=…">` thật: bấm là trình duyệt mở app ngay, không chờ gì trước;
 * - sau khi bấm, hỏi danh sách máy mỗi 1,5 giây trong 2 phút đầu rồi thưa dần; thấy máy mới là xong.
 */
export type DesktopSwitchPhase = 'idle' | 'waiting' | 'linked';

export interface DesktopSwitchOptions {
  /** Có xin mã sẵn không (chỉ khi thẻ/trang đang hiện trên Windows). */
  readonly enabled: boolean;
  readonly pollFastMs?: number;
  /** Bao lâu đầu hỏi nhanh. */
  readonly fastWindowMs?: number;
  readonly pollSlowMs?: number;
  /** Sau chừng này chưa thấy trợ lý thì gợi ý cài. */
  readonly staleMs?: number;
  /** Hỏi tối đa (bằng hạn của mã). */
  readonly timeoutMs?: number;
  /** Xin lại mã khi còn dưới chừng này. */
  readonly renewBeforeMs?: number;
  readonly now?: () => number;
  readonly onLinked?: (device: DesktopDevice) => void;
}

export interface DesktopSwitch {
  /** Liên kết mở app; vắng khi đang xin mã hoặc xin lỗi. */
  readonly href?: string;
  readonly phase: DesktopSwitchPhase;
  /** Đã chờ quá `staleMs` mà chưa thấy trợ lý. */
  readonly stale: boolean;
  readonly device?: DesktopDevice;
  /** Không xin được mã (lỗi mạng, giới hạn tần suất). */
  readonly error: boolean;
  /** Gắn vào `onClick` của thẻ `<a>`: KHÔNG chặn mở liên kết, chỉ bắt đầu chờ. */
  readonly onOpen: () => void;
  /** Xin lại mã (sau khi lỗi). */
  readonly retry: () => void;
  readonly reset: () => void;
}

const SECOND = 1_000;

function isNewDevice(device: DesktopDevice, baseline: ReadonlySet<string> | undefined, startedAt: number): boolean {
  if (baseline) return !baseline.has(device.id);
  const created = Date.parse(device.createdAt);
  return Number.isFinite(created) && created >= startedAt - 2 * 60 * SECOND;
}

export function useDesktopSwitch(options: DesktopSwitchOptions): DesktopSwitch {
  const {
    enabled,
    pollFastMs = 1_500,
    fastWindowMs = 2 * 60 * SECOND,
    pollSlowMs = 5 * SECOND,
    staleMs = 15 * SECOND,
    timeoutMs = 15 * 60 * SECOND,
    renewBeforeMs = 2 * 60 * SECOND,
    now = Date.now,
    onLinked,
  } = options;
  const [code, setCode] = useState<{ readonly deviceCode: string; readonly expiresAt: number }>();
  const [error, setError] = useState(false);
  const [phase, setPhase] = useState<DesktopSwitchPhase>('idle');
  const [stale, setStale] = useState(false);
  const [device, setDevice] = useState<DesktopDevice>();
  /** Máy đã có lúc xin mã: lấy cùng lúc với mã, để trợ lý nhận mã nhanh tới đâu cũng không lẫn máy cũ với máy mới. */
  const baseline = useRef<Set<string> | undefined>(undefined);
  const fetching = useRef(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const run = useRef(0);
  const latest = useRef({ phase, code, onLinked, now });
  latest.current = { phase, code, onLinked, now };

  const fetchCode = useCallback(async () => {
    if (fetching.current) return;
    fetching.current = true;
    try {
      const [link, devices] = await Promise.all([createLinkCode(), listDesktopDevices().catch(() => undefined)]);
      baseline.current = devices ? new Set(devices.map((item) => item.id)) : undefined;
      setCode({ deviceCode: link.deviceCode, expiresAt: latest.current.now() + link.expiresIn * SECOND });
      setError(false);
    } catch {
      setError(true);
    } finally {
      fetching.current = false;
    }
  }, []);

  // Xin mã sẵn khi bật; xin lại khi còn dưới 2 phút (chỉ khi chưa bấm: đã bấm thì mã đó đang được dùng). Xin lỗi thì KHÔNG tự xin
  // lại liên tục (tránh dội máy chủ đang giới hạn tần suất): chờ người dùng bấm "Thử lại" hoặc tab quay lại.
  useEffect(() => {
    if (!enabled || error) return undefined;
    if (!code) {
      void fetchCode();
      return undefined;
    }
    if (phase !== 'idle') return undefined;
    const wait = Math.max(0, code.expiresAt - renewBeforeMs - latest.current.now());
    const timer = setTimeout(() => void fetchCode(), wait);
    return () => clearTimeout(timer);
  }, [code, enabled, error, fetchCode, phase, renewBeforeMs]);

  // Tab quay lại sau khi ẩn lâu (hẹn giờ bị trình duyệt làm chậm): mã sắp hết hoặc đã lỗi thì xin lại ngay.
  useEffect(() => {
    if (!enabled) return undefined;
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || latest.current.phase !== 'idle') return;
      const current = latest.current.code;
      if (!current || current.expiresAt - latest.current.now() < renewBeforeMs) void fetchCode();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [enabled, fetchCode, renewBeforeMs]);

  const stop = useCallback(() => {
    run.current += 1;
    if (pollTimer.current !== undefined) clearTimeout(pollTimer.current);
    pollTimer.current = undefined;
  }, []);
  useEffect(() => stop, [stop]);

  const onOpen = useCallback(() => {
    stop();
    const token = run.current;
    const startedAt = latest.current.now();
    const known = baseline.current;
    setPhase('waiting');
    setStale(false);
    const tick = async () => {
      if (token !== run.current) return;
      const elapsed = latest.current.now() - startedAt;
      if (elapsed >= timeoutMs) {
        // Mã đã hết hạn: về như chưa bấm, xin mã mới để bấm lại được.
        setPhase('idle');
        setStale(false);
        setCode(undefined);
        return;
      }
      if (elapsed >= staleMs) setStale(true);
      try {
        const fresh = (await listDesktopDevices()).find((item) => isNewDevice(item, known, startedAt));
        if (token !== run.current) return;
        if (fresh) {
          setDevice(fresh);
          setPhase('linked');
          // Mã đã dùng: lần sau cần mã mới.
          setCode(undefined);
          latest.current.onLinked?.(fresh);
          return;
        }
      } catch {
        // Lỗi tạm thời: hỏi tiếp.
      }
      if (token !== run.current) return;
      pollTimer.current = setTimeout(() => void tick(), elapsed < fastWindowMs ? pollFastMs : pollSlowMs);
    };
    pollTimer.current = setTimeout(() => void tick(), pollFastMs);
  }, [fastWindowMs, pollFastMs, pollSlowMs, staleMs, stop, timeoutMs]);

  const reset = useCallback(() => {
    stop();
    setPhase('idle');
    setStale(false);
    setDevice(undefined);
  }, [stop]);

  return {
    href: code ? desktopAssistantLinkUrl(code.deviceCode) : undefined,
    phase,
    stale,
    device,
    error,
    onOpen,
    retry: () => {
      setError(false);
      void fetchCode();
    },
    reset,
  };
}
