'use client';

import { OrgPeopleTree, type PeopleIndex } from '@enterprise-platform/shared-ui';

/**
 * Cây đơn vị và người (tab "Tất cả" của ô chọn người). Cài đặt dùng chung nằm ở shared-ui (`OrgPeopleTree`, cũng là cây
 * chọn thành viên của Chat); Lịch chỉ đặt nhãn "đã chọn ở vai trò khác" và cho danh sách chiếm hết khung bảng chọn.
 */
export function PeopleTree({
  index,
  selected,
  locked,
  onChange,
}: {
  readonly index: PeopleIndex;
  readonly selected: readonly string[];
  /** Người đã giữ vai trò khác: hiện mờ, không chọn thêm ở đây. */
  readonly locked: ReadonlySet<string>;
  readonly onChange: (next: string[]) => void;
}) {
  return <OrgPeopleTree index={index} selected={selected} locked={locked} lockedLabel="Đã chọn ở vai trò khác" fill onChange={onChange} />;
}
