'use client';

import type { SocialUserRef } from '@enterprise-platform/contracts-social';
import { cn } from '../utils';
import { PersonHover } from './person-card';
import { useState } from 'react';
import { SingleImageLightbox } from './image-lightbox';
import { Avatar, useAvatarUrl } from './ui';

/**
 * Ảnh đại diện dùng chung của Mạng nội bộ: rê chuột hiện thẻ hồ sơ rút gọn, bấm để sang trang cá nhân (hỏi lại nếu đang
 * soạn dở). Mọi nơi hiện ảnh một người khác nên dùng component này để cách ứng xử giống nhau.
 *
 * - `link={false}`: ảnh nằm trong một liên kết hay nút khác (thẻ kết quả tìm kiếm, dòng sinh nhật...). Vẫn hiện thẻ hồ sơ khi
 *   rê chuột, nhưng không tự là liên kết (tránh lồng `<a>`); bấm thì để phần tử bao ngoài xử lý.
 * - `hover={false}`: chỉ vẽ ảnh, không thẻ hồ sơ (ảnh của chính mình trong ô soạn, tiêu đề trang cá nhân...).
 */
export function UserAvatar({
  user,
  size = 32,
  link = true,
  hover = true,
  viewable = false,
  className,
}: {
  readonly user: SocialUserRef;
  readonly size?: number;
  readonly link?: boolean;
  readonly hover?: boolean;
  /** Bấm vào ảnh thì phóng to trong hộp xem ảnh (thay vì sang trang cá nhân); người chưa có ảnh vẫn là liên kết như cũ. */
  readonly viewable?: boolean;
  readonly className?: string;
}) {
  const avatarUrl = useAvatarUrl(user);
  const [open, setOpen] = useState(false);
  const zoomable = viewable && Boolean(avatarUrl);
  const avatar = zoomable ? (
    <>
      <button
        type="button"
        className="inline-flex cursor-zoom-in rounded-full border-0 bg-transparent p-0 leading-none outline-none focus-visible:ring-3 focus-visible:ring-ring/40"
        aria-label={`Xem ảnh đại diện của ${user.name}`}
        onClick={() => setOpen(true)}
      >
        <Avatar user={user} size={size} />
      </button>
    </>
  ) : (
    <Avatar user={user} size={size} />
  );
  const lightbox =
    open && avatarUrl ? (
      <SingleImageLightbox
        image={{ key: 'avatar', url: avatarUrl, alt: `Ảnh đại diện của ${user.name}`, fileName: `${user.name}.jpg` }}
        onClose={() => setOpen(false)}
      />
    ) : null;
  if (!hover) {
    return (
      <>
        {avatar}
        {lightbox}
      </>
    );
  }
  return (
    <>
    <PersonHover
      userId={user.id}
      name={user.name}
      label={user.name}
      asLink={link && !zoomable}
      className={cn('inline-flex shrink-0 rounded-full leading-none no-underline outline-none focus-visible:ring-3 focus-visible:ring-ring/40', className)}
    >
      {avatar}
    </PersonHover>
    {lightbox}
    </>
  );
}
