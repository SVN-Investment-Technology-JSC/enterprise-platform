'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { downloadFromUrl } from '../download-file';
import { checkInstallerAvailable, createLinkCode, DesktopAssistantApiError, listDesktopDevices } from './desktop-assistant-api';
import type { DesktopLinkCodeSource, PreparedLinkCode } from './use-desktop-link-code';
import { writeDeviceMark } from './assistant-invite-model';
import type { DesktopDevice } from './desktop-assistant-contract';

/**
 * Luồng cài một chạm (hợp đồng mục 1b). `idle` chưa bấm; `starting` đang xin mã; `waiting` đã tải bộ cài và chờ người dùng chạy
 * tệp rồi mở trợ lý; `linked` đã thấy máy mới; `expired` hết 15 phút chưa thấy máy; `error` không bắt đầu được.
 */
export type DesktopInstallPhase = 'idle' | 'starting' | 'waiting' | 'linked' | 'expired' | 'error';

export interface DesktopInstallState {
  readonly phase: DesktopInstallPhase;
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
  /** Cách bắt đầu tải bộ cài (nhận đường tải); chỉ để kiểm thử. Mặc định: mở đường tải bằng thẻ `<a download>` ẩn. */
  readonly startDownload?: (downloadUrl: string) => void;
  readonly now?: () => number;
  readonly onLinked?: (device: DesktopDevice) => void;
  /**
   * Nguồn mã chung của thẻ/trang (`useDesktopLinkCode`): cài dùng ĐÚNG mã đang có (mã cũng dùng cho liên kết chuyển tài khoản), không xin
   * mã thứ hai. Vắng thì tự xin một mã như trước.
   */
  readonly linkCode?: DesktopLinkCodeSource;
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
 * Bấm một nút: xin mã một lần, kiểm tra đường tải còn dùng được, tải bộ cài (tên tệp mang sẵn mã nên chạy xong là app tự cài và tự
 * liên kết), rồi hỏi danh sách máy mỗi vài giây tới khi thấy máy mới (đã liên kết) hoặc hết hạn. KHÔNG tự mở đường dẫn
 * `svnerp-assistant://`: đó chỉ là phương án dự phòng, người dùng tự bấm (tránh hộp thoại lặp).
 */
export function useDesktopInstall(options: DesktopInstallOptions = {}) {
  const { pollMs = POLL_MS, timeoutMs = TIMEOUT_MS, startDownload, now = Date.now, onLinked, linkCode } = options;
  const linkCodeRef = useRef(linkCode);
  linkCodeRef.current = linkCode;
  /** Đang chuẩn bị (xin mã, kiểm đường tải): bấm lần nữa thì bỏ qua, không khởi động lại luồng. */
  const preparing = useRef(false);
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
    if (preparing.current) return;
    preparing.current = true;
    stop();
    const token = run.current;
    setState({ phase: 'starting' });

    let baseline: ReadonlySet<string> | undefined;
    let code: string;
    let downloadUrl: string;
    try {
      let prepared: PreparedLinkCode;
      if (linkCodeRef.current) {
        prepared = await linkCodeRef.current.ensure();
      } else {
        // Không có nguồn mã chung: tự xin, kèm danh sách máy để nhận ra máy mới.
        const [link, devices] = await Promise.all([createLinkCode(), listDesktopDevices().catch(() => undefined)]);
        prepared = {
          deviceCode: link.deviceCode,
          downloadUrl: link.downloadUrl,
          expiresAt: now() + link.expiresIn * 1000,
          ...(devices ? { baseline: new Set(devices.map((device) => device.id)) } : {}),
        };
      }
      code = prepared.deviceCode;
      downloadUrl = prepared.downloadUrl;
      baseline = prepared.baseline;
      try {
        await checkInstallerAvailable(downloadUrl);
      } catch (cause) {
        // Bước kiểm trước chỉ để báo lỗi thân thiện: bị huỷ hay mất mạng (status 0) thì vẫn cho tải thẳng.
        if (!(cause instanceof DesktopAssistantApiError) || cause.status !== 0) throw cause;
      }
    } catch (cause) {
      preparing.current = false;
      if (token !== run.current) return;
      setState({
        phase: 'error',
        error: cause instanceof DesktopAssistantApiError ? cause.message : 'Không bắt đầu được việc cài đặt. Vui lòng thử lại.',
      });
      return;
    }
    preparing.current = false;
    if (token !== run.current) return;

    const startedAt = now();
    // Tên tệp do máy chủ đặt (`SVN-ERP-Assistant-<mã>.exe`): mã nằm trong tên tệp nên app tự liên kết, không cần đối số tên.
    (startDownload ?? ((url: string) => downloadFromUrl(url)))(downloadUrl);
    setState({ phase: 'waiting', deviceCode: code, downloadUrl });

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
          // Máy MỚI vừa liên kết qua bộ cài tải từ trình duyệt này: chính là máy này (dấu máy cho lời mời).
          writeDeviceMark(fresh.id);
          // Mã đã được trợ lý đổi: lần sau cần mã mới.
          linkCodeRef.current?.consume();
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
    preparing.current = false;
    setState({ phase: 'idle' });
  }, [stop]);

  return { state, start, reset };
}
