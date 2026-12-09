'use client';

import { DesktopPageFrame } from '@enterprise-platform/shared-ui';
import { CorrespondenceScreen } from './correspondence-screen';

/** Đường dẫn trang Công văn của trợ lý máy tính, TÍNH CẢ basePath của app Văn thư. */
export const DESKTOP_CORRESPONDENCE_PATH = '/modules/correspondence/desktop/cong-van';

/**
 * Khu Công văn của trợ lý máy tính (`/modules/correspondence/desktop/cong-van?embed=1`): màn Văn thư của web (công văn đến/đi theo quyền, chi
 * tiết và tệp, xử lý/duyệt, tiếp nhận, soạn công văn đi) trong khung riêng. Quyền xem và xử lý do máy chủ quyết định như web; trang không có
 * thanh bên nên các màn chuyển bằng dải tab ngang. Khung phân hệ trong màn lo cầu nối với app (`ownsBridge=false`).
 */
export function DesktopCorrespondencePage({ search }: { readonly search: string }) {
  return (
    <DesktopPageFrame path={DESKTOP_CORRESPONDENCE_PATH} search={search} title="Công văn" ownsBridge={false} flush>
      {() => <CorrespondenceScreen desktop />}
    </DesktopPageFrame>
  );
}
