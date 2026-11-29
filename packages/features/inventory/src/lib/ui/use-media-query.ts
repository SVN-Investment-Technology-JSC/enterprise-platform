'use client';

import { useEffect, useState } from 'react';

/** `true` khi cửa sổ khớp `query` (ví dụ `(min-width: 768px)`); lần vẽ đầu là `false` để khớp với máy chủ. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, [query]);
  return matches;
}
