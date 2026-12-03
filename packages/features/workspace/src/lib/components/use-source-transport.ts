'use client';

import type { TransportInput, TransportSourceType } from '@enterprise-platform/contracts-workspace';
import {
  EMPTY_TRANSPORT,
  toTransportPayload,
  transportError,
  type TransportFieldValue,
} from '@enterprise-platform/shared-ui';
import { useCallback, useEffect, useState } from 'react';
import { getSourceTransport } from '../workspace-api';

export interface SourceTransportState {
  readonly value: TransportFieldValue;
  readonly setValue: (next: TransportFieldValue) => void;
  /** Lỗi cần sửa trước khi lưu; `null` nếu hợp lệ. */
  readonly problem: string | null;
  /**
   * Khối gửi lên API. `undefined`: không đụng tới phương tiện · `null`: bỏ phương tiện đã chọn trước đó ·
   * còn lại: lựa chọn mới.
   */
  readonly payload: () => TransportInput | null | undefined;
}

/**
 * Trạng thái khối "Phương tiện di chuyển" của form công việc hoặc lịch họp: nạp lựa chọn hiện có khi sửa và dựng khối gửi
 * lên API. Chỉ còn phương tiện ngoài tự sắp xếp; xe công ty và tài xế do Lịch (tab Điều xe) điều, không chọn ở đây.
 * Công việc cũ đã gắn xe công ty thì giữ nguyên (không đụng tới) cho tới khi người dùng đổi sang phương tiện ngoài.
 */
export function useSourceTransport(options: {
  open: boolean;
  sourceType: TransportSourceType;
  /** Rỗng khi tạo mới. */
  sourceId?: string;
}): SourceTransportState {
  const { open, sourceType, sourceId } = options;
  const [value, setValue] = useState<TransportFieldValue>(EMPTY_TRANSPORT);
  const [existing, setExisting] = useState<'unknown' | 'none' | 'some'>(sourceId ? 'unknown' : 'none');

  // Mỗi lần mở form: bắt đầu lại; sửa thì nạp phương tiện hiện có.
  useEffect(() => {
    if (!open) return;
    setValue(EMPTY_TRANSPORT);
    setExisting(sourceId ? 'unknown' : 'none');
    if (!sourceId) return;
    let cancelled = false;
    getSourceTransport(sourceType, sourceId)
      .then(({ data }) => {
        if (cancelled) return;
        if (!data) {
          setExisting('none');
          return;
        }
        // Xe công ty đã đặt từ trước: không còn khối chọn xe, để nguyên ("không rõ" thì lưu form không đụng tới).
        if (data.mode !== 'EXTERNAL') {
          setExisting('unknown');
          return;
        }
        setExisting('some');
        setValue({ mode: 'EXTERNAL', detail: data.detail ?? '' });
      })
      .catch(() => {
        // Không đọc được thì để "không rõ": lưu form không đụng tới phương tiện đang có.
        if (!cancelled) setExisting('unknown');
      });
    return () => {
      cancelled = true;
    };
  }, [open, sourceType, sourceId]);

  const payload = useCallback((): TransportInput | null | undefined => {
    if (value.mode === '') {
      // Chỉ bỏ phương tiện khi chắc chắn nguồn đang có; chưa biết thì không đụng tới.
      return existing === 'some' ? null : undefined;
    }
    return toTransportPayload(value) ?? undefined;
  }, [value, existing]);

  return { value, setValue, problem: transportError(value), payload };
}
