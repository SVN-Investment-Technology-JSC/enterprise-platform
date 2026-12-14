'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { AlertTriangle } from 'lucide-react';

/**
 * Lỗi của một trang con chỉ thay phần nội dung, thanh điều hướng và các trang khác vẫn dùng được
 * (trước đây lỗi render rơi lên boundary gốc và thay cả ứng dụng).
 */
export default function TenantError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div
      role="alert"
      className="flex min-h-[50vh] w-full items-center justify-center p-6"
    >
      <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-xs">
        <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-xl bg-red-100 text-red-700">
          <AlertTriangle aria-hidden className="size-6" />
        </div>
        <h2 className="text-lg font-bold text-slate-900">Trang này gặp lỗi</h2>
        <p className="mt-1 text-sm text-slate-500">
          Các trang khác vẫn dùng bình thường. Hãy thử lại hoặc quay về bảng điều khiển.
        </p>
        <div className="mt-5 flex justify-center gap-3">
          <Link
            href="/dashboard"
            className="inline-flex h-9 items-center rounded-lg border border-slate-200 px-4 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            Về bảng điều khiển
          </Link>
          <button
            type="button"
            onClick={reset}
            className="inline-flex h-9 items-center rounded-lg bg-blue-600 px-4 text-sm font-medium text-white hover:bg-blue-700"
          >
            Thử lại
          </button>
        </div>
      </div>
    </div>
  );
}
