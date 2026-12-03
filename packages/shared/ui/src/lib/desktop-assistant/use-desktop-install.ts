'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { downloadFromUrl } from '../download-file';
import { createLinkCode, DesktopAssistantApiError, listDesktopDevices } from './desktop-assistant-api';
import { DESKTOP_ASSISTANT_DOWNLOAD_URL, type DesktopDevice } from './desktop-assistant-contract';

/**
 * Luồng cài một chạm (hợp đồng mục 1b). `idle` chưa bấm; `starting` đang xin mã; `waiting` đã tải bộ cài và chờ người dùng chạy
 * tệp rồi mở trợ lý; `linked` đã thấy máy mới; `expired` hết 15 phút chưa thấy máy; `error` không bắt đầu được.
 */
export type DesktopInstallPhase = 'idle' | 'starting' | 'waiting' | 'linked' | 'expired' | 'error';

export interface DesktopInstallState {
  readonly phase: DesktopInstallPhase;
  /** Mã một lần cho nút "Mở trợ lý để hoàn tất"; chỉ có khi đang `waiting`, bỏ ngay khi xong. */
  readonly deviceCode?: string;
  readonly error?: string;
  /** Máy vừa liên kết. */
  readonly device?: DesktopDevice;
}

export interface DesktopInstallOptions {
  /** Chu kỳ hỏi danh sách máy (mặc định 3 giây). */
  readonly pollMs?: number;
  /** Thời gian chờ tối đa (mặc định 15 phút, bằng hạn của mã). */
  readonly timeoutMs?: number;
  /** Cách bắt đầu tải bộ cài; chỉ để kiểm thử. */
  readonly startDownload?: () => void;
  readonly now?: () => number;
  readonly onLinked?: (device: DesktopDevice) => void;
}

const POLL_MS = 3_000;
const TIMEOUT_MS = 15 * 60_000;
/** Chênh lệch đồng hồ cho phép khi chỉ còn cách so ngày liên kết (không lấy được danh sách máy lúc bắt đầu). */
const CLOCK_SKEW_MS = 2 * 60_000;

function isNewDevice(device: DesktopDevice, baseline: ReadonlySet<string> | undefined, startedAt: number): boolean {
  if (baseline) return !baseline.has(device.id);
  const created = Date.parse(device.createdAt);
  return Number.isFinite(created) && created >= startedAt - CLOCK_SKEW_MS;
}

/**
 * Bấm một nút: xin mã một lần, bắt đầu tải bộ cài, rồi hỏi danh sách máy mỗi vài giây tới khi thấy máy mới (đã liên kết) hoặc
 * hết hạn. KHÔNG tự mở đường dẫn của app: nút "Mở trợ lý để hoàn tất" là `<a href>` để chính người dùng bấm (tránh hộp thoại lặp).
 */
export function useDesktopInstall(options: DesktopInstallOptions = {}) {
  const { pollMs = POLL_MS, timeoutMs = TIMEOUT_MS, startDownload, now = Date.now, onLinked } = options;
  const [state, setState] = useState<DesktopInstallState>({ phase: 'idle' });
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const run = useRef(0);
  const onLinkedRef = useRef(onLinked);
  onLinkedRef.current = onLinked;

  const stop = useCallback(() => {
    run.current += 1;
    if (timer.current !== undefined) clearTimeout(timer.current);
    timer.current = undefined;
  }, []);

  useEffect(() => stop, [stop]);

  const start = useCallback(async () => {
    stop();
    const token = run.current;
    setState({ phase: 'starting' });

    // Máy đã liên kết từ trước: để biết máy nào là máy mới. Không lấy được thì so theo ngày liên kết.
    let baseline: Set<string> | undefined;
    try {
      baseline = new Set((await listDesktopDevices()).map((device) => device.id));
    } catch {
      baseline = undefined;
    }

    let code: string;
    try {
      code = (await createLinkCode()).deviceCode;
    } catch (cause) {
      if (token !== run.current) return;
      setState({
        phase: 'error',
        error: cause instanceof DesktopAssistantApiError ? cause.message : 'Không bắt đầu được việc cài đặt. Vui lòng thử lại.',
      });
      return;
    }
    if (token !== run.current) return;

    const startedAt = now();
    (startDownload ?? (() => downloadFromUrl(DESKTOP_ASSISTANT_DOWNLOAD_URL, 'erp-assistant.exe')))();
    setState({ phase: 'waiting', deviceCode: code });

    const tick = async () => {
      if (token !== run.current) return;
      if (now() - startedAt >= timeoutMs) {
        setState({ phase: 'expired' });
        return;
      }
      try {
        const fresh = (await listDesktopDevices()).find((device) => isNewDevice(device, baseline, startedAt));
        if (token !== run.current) return;
        if (fresh) {
          setState({ phase: 'linked', device: fresh });
          onLinkedRef.current?.(fresh);
          return;
        }
      } catch {
        // Lỗi tạm thời (mạng chập chờn): vẫn hỏi tiếp tới khi hết hạn.
      }
      if (token !== run.current) return;
      timer.current = setTimeout(() => void tick(), pollMs);
    };
    timer.current = setTimeout(() => void tick(), pollMs);
  }, [now, onLinkedRef, pollMs, startDownload, stop, timeoutMs]);

  const reset = useCallback(() => {
    stop();
    setState({ phase: 'idle' });
  }, [stop]);

  return { state, start, reset };
}
