'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createLinkCode, listDesktopDevices } from './desktop-assistant-api';

/** Một mã liên kết đã xin, kèm danh sách máy lúc xin (để nhận ra máy MỚI sau khi trợ lý nhận mã). */
export interface PreparedLinkCode {
  readonly deviceCode: string;
  readonly downloadUrl: string;
  /** Epoch ms. */
  readonly expiresAt: number;
  /** Id các máy đã có lúc xin mã; vắng khi không lấy được danh sách. */
  readonly baseline?: ReadonlySet<string>;
}

export interface DesktopLinkCodeSource {
  /** Mã hiện có (còn hạn), nếu có. */
  readonly code?: PreparedLinkCode;
  /** Lần xin mã gần nhất bị lỗi (không tự xin lại liên tục). */
  readonly error: boolean;
  /**
   * Trả mã còn hạn (còn trên 2 phút); không có thì xin MỘT mã. Nhiều nơi gọi cùng lúc dùng chung một lần xin, không bao giờ xin mã
   * thứ hai khi mã đang có còn dùng được. Ném lỗi nếu không xin được.
   */
  readonly ensure: () => Promise<PreparedLinkCode>;
  /** Mã đã được trợ lý đổi (đã liên kết): bỏ đi để lần sau xin mã mới. */
  readonly consume: () => void;
  /** Xin lại sau lỗi. */
  readonly retry: () => void;
}

export interface DesktopLinkCodeOptions {
  /** Xin sẵn mã ở nền (thẻ/trang đang hiện trên Windows). Tắt thì chỉ xin khi có nơi gọi `ensure`. */
  readonly prefetch: boolean;
  readonly renewBeforeMs?: number;
  readonly now?: () => number;
}

const SECOND = 1_000;

/**
 * MỘT mã liên kết cho cả trang/thẻ: nút "Cài trợ lý" (tải bộ cài mang mã) và liên kết "Chuyển sang tài khoản này"
 * (`svnerp-assistant://link?code=`) dùng chung mã này. Xin sẵn khi bật, xin lại khi còn dưới 2 phút (hoặc khi tab quay lại mà mã sắp
 * hết). Trước đây mỗi nơi tự xin mã nên bấm cài cùng lúc với lần xin sẵn tạo hai mã, máy chủ cũ xoá mã trước và lượt kiểm đường tải
 * bị hỏng.
 */
export function useDesktopLinkCode(options: DesktopLinkCodeOptions): DesktopLinkCodeSource {
  const { prefetch, renewBeforeMs = 2 * 60 * SECOND, now = Date.now } = options;
  const [code, setCode] = useState<PreparedLinkCode>();
  const [error, setError] = useState(false);
  const codeRef = useRef<PreparedLinkCode | undefined>(undefined);
  const inflight = useRef<Promise<PreparedLinkCode> | undefined>(undefined);
  const nowRef = useRef(now);
  nowRef.current = now;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const fresh = useCallback(
    (candidate: PreparedLinkCode | undefined): candidate is PreparedLinkCode =>
      candidate !== undefined && candidate.expiresAt - nowRef.current() > renewBeforeMs,
    [renewBeforeMs],
  );

  const ensure = useCallback((): Promise<PreparedLinkCode> => {
    if (fresh(codeRef.current)) return Promise.resolve(codeRef.current);
    if (inflight.current) return inflight.current;
    const request = (async () => {
      const [link, devices] = await Promise.all([createLinkCode(), listDesktopDevices().catch(() => undefined)]);
      const prepared: PreparedLinkCode = {
        deviceCode: link.deviceCode,
        downloadUrl: link.downloadUrl,
        expiresAt: nowRef.current() + link.expiresIn * SECOND,
        ...(devices ? { baseline: new Set(devices.map((item) => item.id)) } : {}),
      };
      codeRef.current = prepared;
      if (mounted.current) {
        setCode(prepared);
        setError(false);
      }
      return prepared;
    })();
    inflight.current = request;
    request.then(
      () => {
        inflight.current = undefined;
      },
      () => {
        inflight.current = undefined;
        if (mounted.current) setError(true);
      },
    );
    return request;
  }, [fresh]);

  // Xin sẵn; xin lại khi còn dưới 2 phút. Lỗi thì không tự xin lại (chờ "Thử lại" hoặc tab quay lại).
  useEffect(() => {
    if (!prefetch || error) return undefined;
    if (!code) {
      void ensure().catch(() => undefined);
      return undefined;
    }
    const wait = Math.max(0, code.expiresAt - renewBeforeMs - nowRef.current());
    const timer = setTimeout(() => void ensure().catch(() => undefined), wait);
    return () => clearTimeout(timer);
  }, [code, ensure, error, prefetch, renewBeforeMs]);

  useEffect(() => {
    if (!prefetch) return undefined;
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      if (!fresh(codeRef.current)) {
        setError(false);
        void ensure().catch(() => undefined);
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [ensure, fresh, prefetch]);

  const consume = useCallback(() => {
    codeRef.current = undefined;
    setCode(undefined);
  }, []);

  const retry = useCallback(() => {
    setError(false);
    void ensure().catch(() => undefined);
  }, [ensure]);

  return useMemo(() => ({ code, error, ensure, consume, retry }), [code, consume, ensure, error, retry]);
}
