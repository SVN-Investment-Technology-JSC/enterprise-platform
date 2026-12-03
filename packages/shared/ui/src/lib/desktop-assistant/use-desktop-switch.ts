'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { listDesktopDevices } from './desktop-assistant-api';
import { desktopAssistantLinkUrl, type DesktopDevice } from './desktop-assistant-contract';
import type { DesktopLinkCodeSource } from './use-desktop-link-code';
import { writeDeviceMark } from './assistant-invite-model';

/**
 * Chuyển trợ lý trên máy này sang tài khoản đang đăng nhập (hợp đồng mục 5i), bằng MỘT cú bấm. Mã lấy từ nguồn mã chung của thẻ/trang
 * (`useDesktopLinkCode`, dùng chung với nút Cài): nút là thẻ `<a href="svnerp-assistant://link?code=…">` thật, bấm là mở app ngay. Sau
 * khi bấm, hỏi danh sách máy mỗi 1,5 giây trong 2 phút đầu rồi thưa dần; thấy máy mới là xong.
 */
export type DesktopSwitchPhase = 'idle' | 'waiting' | 'linked';

export interface DesktopSwitchOptions {
  readonly pollFastMs?: number;
  /** Bao lâu đầu hỏi nhanh. */
  readonly fastWindowMs?: number;
  readonly pollSlowMs?: number;
  /** Sau chừng này chưa thấy trợ lý thì gợi ý cài. */
  readonly staleMs?: number;
  /** Hỏi tối đa (bằng hạn của mã). */
  readonly timeoutMs?: number;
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

export function useDesktopSwitch(source: DesktopLinkCodeSource, options: DesktopSwitchOptions = {}): DesktopSwitch {
  const {
    pollFastMs = 1_500,
    fastWindowMs = 2 * 60 * SECOND,
    pollSlowMs = 5 * SECOND,
    staleMs = 15 * SECOND,
    timeoutMs = 15 * 60 * SECOND,
    now = Date.now,
    onLinked,
  } = options;
  const [phase, setPhase] = useState<DesktopSwitchPhase>('idle');
  const [stale, setStale] = useState(false);
  const [device, setDevice] = useState<DesktopDevice>();
  const pollTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const run = useRef(0);
  const latest = useRef({ source, onLinked, now });
  latest.current = { source, onLinked, now };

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
    const known = latest.current.source.code?.baseline;
    setPhase('waiting');
    setStale(false);
    const tick = async () => {
      if (token !== run.current) return;
      const elapsed = latest.current.now() - startedAt;
      if (elapsed >= timeoutMs) {
        // Mã đã hết hạn: về như chưa bấm; nguồn mã xin mã mới để bấm lại được.
        setPhase('idle');
        setStale(false);
        latest.current.source.consume();
        return;
      }
      if (elapsed >= staleMs) setStale(true);
      try {
        const fresh = (await listDesktopDevices()).find((item) => isNewDevice(item, known, startedAt));
        if (token !== run.current) return;
        if (fresh) {
          setDevice(fresh);
          // Trợ lý trên chính máy này vừa chuyển sang tài khoản đang đăng nhập (máy mới của tài khoản): ghi dấu máy.
          writeDeviceMark(fresh.id);
          setPhase('linked');
          // Mã đã được đổi: lần sau cần mã mới.
          latest.current.source.consume();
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
    href: source.code ? desktopAssistantLinkUrl(source.code.deviceCode) : undefined,
    phase,
    stale,
    device,
    error: source.error,
    onOpen,
    retry: source.retry,
    reset,
  };
}
