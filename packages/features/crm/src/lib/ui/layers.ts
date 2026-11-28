'use client';

import { useCallback, useEffect, useRef } from 'react';

/**
 * Ngăn xếp các lớp nổi (hộp thoại, ngăn kéo, xem trước tệp). Esc chỉ được xử lý ở lớp trên cùng, để hộp con mở trong
 * ngăn kéo không làm đóng (hoặc rung) luôn ngăn kéo phía dưới.
 */
const stack: symbol[] = [];

export function useLayer(): () => boolean {
  const id = useRef(Symbol('crm-layer'));
  useEffect(() => {
    const own = id.current;
    stack.push(own);
    return () => {
      const index = stack.lastIndexOf(own);
      if (index >= 0) stack.splice(index, 1);
    };
  }, []);
  return useCallback(() => stack[stack.length - 1] === id.current, []);
}
