/** Phần thuần (không NestJS, không DB) của nhắc hẹn chat với khách: dùng ở bộ quét của worker và có test riêng. */

export interface ReminderParticipant {
  readonly type: 'staff' | 'customer';
  readonly id: string;
}

/**
 * Người nhận một lần nhắc: "Nhắc tôi" → chỉ người tạo (nếu còn trong hội thoại khi là khách / thành viên nhóm); "Cả cuộc" → mọi thành viên đang ở
 * trong hội thoại, cộng người phụ trách và nhân viên của hội thoại riêng (hội thoại 1-1 với khách không nhất thiết có nhân viên là thành viên).
 * Nhân viên đã nghỉ (không còn hoạt động) bị bỏ ở bên gọi (`activeStaff`).
 */
export function reminderRecipients(input: {
  readonly audience: 'SELF' | 'ALL';
  readonly creator: ReminderParticipant;
  readonly kind: 'direct' | 'group';
  readonly participants: readonly ReminderParticipant[];
  readonly assignedUserId: string | null;
  readonly peerStaffId: string | null;
}): { readonly staff: string[]; readonly customers: string[] } {
  const inConversation = (p: ReminderParticipant) => input.participants.some((m) => m.type === p.type && m.id === p.id);
  if (input.audience === 'SELF') {
    const c = input.creator;
    // Khách đã rời / nhân viên đã rời nhóm thì thôi nhắc; nhân viên ở hội thoại 1-1 với khách thường không phải thành viên nên vẫn nhắc.
    if ((c.type === 'customer' || input.kind === 'group') && !inConversation(c)) return { staff: [], customers: [] };
    return c.type === 'staff' ? { staff: [c.id], customers: [] } : { staff: [], customers: [c.id] };
  }
  const staff = new Set(input.participants.filter((p) => p.type === 'staff').map((p) => p.id));
  if (input.kind === 'direct') {
    if (input.assignedUserId) staff.add(input.assignedUserId);
    if (input.peerStaffId) staff.add(input.peerStaffId);
    // Người tạo (nhân viên) luôn nhận nhắc mình đặt cho cả cuộc ở hội thoại riêng với khách.
    if (input.creator.type === 'staff') staff.add(input.creator.id);
  }
  const customers = [...new Set(input.participants.filter((p) => p.type === 'customer').map((p) => p.id))];
  return { staff: [...staff], customers };
}

/** Chữ thông báo cho khách (dựng sẵn, như `connect.notice` khác). */
export function customerReminderText(title: string, creatorName: string, byCustomer: boolean): string {
  return (byCustomer ? `Nhắc hẹn: ${title}` : `Nhắc hẹn từ ${creatorName}: ${title}`).slice(0, 200);
}
