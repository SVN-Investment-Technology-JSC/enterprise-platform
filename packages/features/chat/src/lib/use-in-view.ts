import { useEffect, useState, type RefCallback } from 'react';

/** Đã từng hiện trong (gần) khung nhìn chưa: ảnh chỉ xin URL ký sẵn khi cuộn tới, không xin hàng loạt lúc mở luồng tin. */
export function useInView<T extends Element>(): [RefCallback<T>, boolean] {
  const [node, setNode] = useState<T | null>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    }, { rootMargin: '160px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, seen]);
  return [setNode, seen];
}
