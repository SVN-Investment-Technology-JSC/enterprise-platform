import { useEffect, useState } from 'react';

/** Đếm lùi số giây tới khi được gửi lại mã; `key` đổi (mã mới) thì đếm lại từ `seconds` ngay ở lần vẽ đầu. */
export function useCountdown(seconds: number, key: string): number {
  const [state, setState] = useState({ key, left: seconds });
  useEffect(() => {
    setState({ key, left: seconds });
    if (seconds <= 0) return;
    const started = Date.now();
    const timer = window.setInterval(() => {
      const left = Math.max(0, seconds - Math.floor((Date.now() - started) / 1000));
      setState({ key, left });
      if (left === 0) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [seconds, key]);
  return state.key === key ? state.left : seconds;
}
