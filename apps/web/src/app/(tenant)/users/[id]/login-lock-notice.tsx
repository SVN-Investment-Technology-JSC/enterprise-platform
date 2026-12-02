'use client';

import { LockOpen, ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/components/ui/sonner';
import { useGetUserLoginLockQuery, useUnlockUserLoginMutation } from '@/store/tenant-api';
import { errorMessage } from '../../authorization/user-permission-grants-dialog';

const BTN =
  'inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-3 text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-60';

/** "còn ~N phút" (làm tròn lên); dưới 1 phút ghi "dưới 1 phút". */
export function lockRemainingLabel(retryAfterSeconds: number): string {
  if (retryAfterSeconds <= 60) return 'dưới 1 phút';
  return `khoảng ${Math.ceil(retryAfterSeconds / 60)} phút`;
}

function formatTime(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Báo "đang bị chặn đăng nhập" khi người dùng nhập sai mật khẩu quá nhiều lần, kèm nút "Mở khoá đăng nhập" cho người có quyền
 * sửa người dùng. Chỉ tải trạng thái của MỘT người đang xem (không gọi cho cả danh sách) và không hiện gì khi không bị chặn.
 */
export function LoginLockNotice({ userId, userName }: { userId: string; userName: string }) {
  const { data } = useGetUserLoginLockQuery(userId, { refetchOnMountOrArgChange: true });
  const [unlock, { isLoading }] = useUnlockUserLoginMutation();
  const [confirming, setConfirming] = useState(false);
  if (!data?.blocked) return null;

  async function submit() {
    if (isLoading) return;
    try {
      await unlock(userId).unwrap();
      toast.success(`Đã mở khoá đăng nhập cho "${userName}".`);
      setConfirming(false);
    } catch (cause) {
      toast.error(errorMessage(cause, 'Không thể mở khoá đăng nhập.'));
    }
  }

  return (
    <>
      <div
        role="status"
        data-testid="login-lock-notice"
        className="flex flex-wrap items-center gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-800"
      >
        <ShieldAlert className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          <b>Đang bị chặn đăng nhập</b> do nhập sai mật khẩu {data.failures} lần (còn {lockRemainingLabel(data.retryAfterSeconds)}
          {data.lastFailureAt ? `, lần sai gần nhất lúc ${formatTime(data.lastFailureAt)}` : ''}).
        </span>
        <button
          type="button"
          data-testid="open-unlock-login"
          className={`${BTN} border border-red-300 bg-white text-red-700 hover:bg-red-100`}
          onClick={() => setConfirming(true)}
        >
          <LockOpen className="size-4" aria-hidden />
          Mở khoá đăng nhập
        </button>
      </div>
      <Dialog open={confirming} onOpenChange={(next) => !isLoading && setConfirming(next)}>
        <DialogContent data-testid="unlock-login-dialog" className="max-w-md rounded-[10px] p-6">
          <DialogHeader>
            <DialogTitle>Mở khoá đăng nhập?</DialogTitle>
            <DialogDescription>
              Xoá số lần nhập sai của <b className="text-[#18181b]">{userName}</b> để người này đăng nhập lại ngay. Thao tác được ghi vào nhật ký.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-2 flex flex-wrap justify-end gap-2">
            <button type="button" className={`${BTN} border border-[#e5e7eb] bg-white text-slate-700 hover:bg-[#f4f6f9]`} disabled={isLoading} onClick={() => setConfirming(false)}>
              Hủy
            </button>
            <button type="button" data-testid="confirm-unlock-login" className={`${BTN} bg-[#ffc90a] font-bold text-[#18181b] hover:bg-[#ffd84d]`} disabled={isLoading} onClick={() => void submit()}>
              {isLoading ? 'Đang mở khoá…' : 'Mở khoá'}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
