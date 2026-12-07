/**
 * Giãn nhịp việc nền theo khoá (thường là tenant): trả `true` ở lần đầu và sau mỗi `intervalMs`, còn lại trả `false`.
 * Mốc được đặt NGAY khi trả `true` (trước khi việc chạy) nên một lần lỗi không làm tick 1 giây gọi lại liên tục.
 * `intervalMs <= 0` tắt giãn nhịp (mọi lần đều chạy), dùng cho test hoặc khi cần chạy mỗi tick như trước.
 */
export function createIntervalGate(
  intervalMs: number,
  now: () => number = Date.now,
): (key: string) => boolean {
  const lastRun = new Map<string, number>();
  return (key) => {
    if (!(intervalMs > 0)) return true;
    const at = now();
    const previous = lastRun.get(key);
    if (previous !== undefined && at - previous < intervalMs) return false;
    lastRun.set(key, at);
    return true;
  };
}
