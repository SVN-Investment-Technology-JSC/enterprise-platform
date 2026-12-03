'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { downloadFromUrl } from '../download-file';
import { checkInstallerAvailable, createLinkCode, DesktopAssistantApiError, listDesktopDevices } from './desktop-assistant-api';
import type { DesktopDevice } from './desktop-assistant-contract';

/**
 * Luồng cài một chạm (hợp đồng mục 1b). `idle` chưa bấm; `starting` đang xin mã; `waiting` đã tải bộ cài và chờ người dùng chạy
 * tệp rồi mở trợ lý; `linked` đã thấy máy mới; `expired` hết 15 phút chưa thấy máy; `error` không bắt đầu được.
 */
export type DesktopInstallPhase = 'idle' | 'starting' | 'waiting' | 'linked' | 'expired' | 'error';

export interface DesktopInstallState {
  readonly phase: DesktopInstallPhase;
  /**
   * `install` (mặc định): cài trợ lý, tải bộ cài. `switch`: máy ĐÃ có trợ lý, chuyển nó sang tài khoản này (mục 5i): không tải gì,
   * người dùng tự bấm liên kết `svnerp-assistant://link?code=`.
   */
  readonly mode?: 'install' | 'switch';
  /** Chỉ `switch`: đã chờ quá lâu mà chưa thấy trợ lý nhận mã, nhiều khả năng máy này chưa có trợ lý (gợi ý bấm Cài trợ lý). */
  readonly stale?: boolean;
  /** Mã một lần cho đường dẫn dự phòng `svnerp-assistant://`; chỉ có khi đang `waiting`, bỏ ngay khi xong. */
  readonly deviceCode?: string;
  /** Đường tải bộ cài (cho nút "Tải lại"); chỉ có khi đang `waiting`. */
  readonly downloadUrl?: string;
  readonly error?: string;
  /** Máy vừa liên kết. */
  readonly device?: DesktopDevice;
}

export interface DesktopInstallOptions {
  /** Chu kỳ hỏi danh sách máy (mặc định 3 giây). */
  readonly pollMs?: number;
  /** Thời gian chờ tối đa (mặc định 15 phút, bằng hạn của mã). */
  readonly timeoutMs?: number;
  /** Chỉ `switch`: sau chừng này mà chưa thấy trợ lý thì gợi ý cài (mặc định 20 giây). */
  readonly staleMs?: number;
  /** Cách bắt đầu tải bộ cài (nhận đường tải); chỉ để kiểm thử. Mặc định: mở đường tải bằng thẻ `<a download>` ẩn. */
  readonly startDownload?: (downloadUrl: string) => void;
  readonly now?: () => number;
  readonly onLinked?: (device: DesktopDevice) => void;
}

const POLL_MS = 3_000;
const STALE_MS = 20_000;
const TIMEOUT_MS = 15 * 60_000;
/** Chênh lệch đồng hồ cho phép khi chỉ còn cách so ngày liên kết (không lấy được danh sách máy lúc bắt đầu). */
const CLOCK_SKEW_MS = 2 * 60_000;

function isNewDevice(device: DesktopDevice, baseline: ReadonlySet<string> | undefined, startedAt: number): boolean {
  if (baseline) return !baseline.has(device.id);
  const created = Date.parse(device.createdAt);
  return Number.isFinite(created) && created >= startedAt - CLOCK_SKEW_MS;
}

/**
 * Bấm một nút: xin mã một lần, kiểm tra đường tải còn dùng được, tải bộ cài (tên tệp mang sẵn mã nên chạy xong là app tự cài và tự
 * liên kết), rồi hỏi danh sách máy mỗi vài giây tới khi thấy máy mới (đã liên kết) hoặc hết hạn. KHÔNG tự mở đường dẫn
 * `svnerp-assistant://`: đó chỉ là phương án dự phòng, người dùng tự bấm (tránh hộp thoại lặp).
 */
export function useDesktopInstall(options: DesktopInstallOptions = {}) {
  const { pollMs = POLL_MS, timeoutMs = TIMEOUT_MS, staleMs = STALE_MS, startDownload, now = Date.now, onLinked } = options;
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

  const begin = useCallback(async (mode: 'install' | 'switch') => {
    stop();
    const token = run.current;
    setState({ phase: 'starting', mode });

    // Máy đã liên kết từ trước: để biết máy nào là máy mới. Không lấy được thì so theo ngày liên kết.
    let baseline: Set<string> | undefined;
    try {
      baseline = new Set((await listDesktopDevices()).map((device) => device.id));
    } catch {
      baseline = undefined;
    }

    let code: string;
    let downloadUrl: string;
    try {
      const link = await createLinkCode();
      code = link.deviceCode;
      downloadUrl = link.downloadUrl;
      // Chuyển tài khoản không tải gì nên không cần đường tải.
      if (mode === 'install') await checkInstallerAvailable(downloadUrl);
    } catch (cause) {
      if (token !== run.current) return;
      setState({
        phase: 'error',
        mode,
        error:
          cause instanceof DesktopAssistantApiError
            ? cause.message
            : mode === 'switch'
              ? 'Không bắt đầu được việc chuyển trợ lý. Vui lòng thử lại.'
              : 'Không bắt đầu được việc cài đặt. Vui lòng thử lại.',
      });
      return;
    }
    if (token !== run.current) return;

    const startedAt = now();
    // Tên tệp do máy chủ đặt (`SVN-ERP-Assistant-<mã>.exe`): mã nằm trong tên tệp nên app tự liên kết, không cần đối số tên.
    if (mode === 'install') (startDownload ?? ((url: string) => downloadFromUrl(url)))(downloadUrl);
    setState({ phase: 'waiting', mode, deviceCode: code, ...(mode === 'install' ? { downloadUrl } : {}) });
    let stale = false;

    const tick = async () => {
      if (token !== run.current) return;
      if (now() - startedAt >= timeoutMs) {
        setState({ phase: 'expired', mode });
        return;
      }
      if (mode === 'switch' && !stale && now() - startedAt >= staleMs) {
        stale = true;
        setState((current) => (current.phase === 'waiting' ? { ...current, stale: true } : current));
      }
      try {
        const fresh = (await listDesktopDevices()).find((device) => isNewDevice(device, baseline, startedAt));
        if (token !== run.current) return;
        if (fresh) {
          setState({ phase: 'linked', mode, device: fresh });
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
  }, [now, onLinkedRef, pollMs, staleMs, startDownload, stop, timeoutMs]);

  const start = useCallback(() => begin('install'), [begin]);
  /** Máy đã có trợ lý: xin mã để chuyển nó sang tài khoản này (không tải bộ cài). */
  const startSwitch = useCallback(() => begin('switch'), [begin]);

  const reset = useCallback(() => {
    stop();
    setState({ phase: 'idle' });
  }, [stop]);

  return { state, start, startSwitch, reset };
}
