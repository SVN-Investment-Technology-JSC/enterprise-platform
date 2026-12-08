import type { SocialDirectory, SocialDirectoryPerson } from '@enterprise-platform/contracts-social';
import { mayReadDirectory } from '../domain/social-principal.js';
import { SocialForbiddenError } from '../domain/social.error.js';
import type { PeopleProfilePort } from './ports/people-profile.port.js';
import type { SocialActor } from './social-actor.js';

/**
 * Danh bạ nhân viên (trang `/directory`): tên, phòng ban, chức danh, số điện thoại, email, mã nhân viên của người đang làm
 * việc. Dữ liệu từ Tenant Core + HRM qua `PeopleProfilePort`, không lưu lại. Cùng quyền với hồ sơ đồng nghiệp và sinh nhật
 * (`social.directory.read`, quản trị tenant luôn được).
 */
export class SocialDirectoryService {
  constructor(
    private readonly people: PeopleProfilePort,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async directory(actor: SocialActor): Promise<SocialDirectory> {
    if (!mayReadDirectory(actor)) {
      throw new SocialForbiddenError('Bạn không có quyền xem danh bạ.');
    }
    const records = await this.people.listDirectory(actor.tenantId);
    const people: SocialDirectoryPerson[] = [];
    for (const record of records) {
      const displayName = record.user.name?.trim();
      if (!record.user.id || !displayName) continue;
      people.push({
        userId: record.user.id,
        displayName,
        ...(record.employeeCode?.trim() ? { employeeCode: record.employeeCode.trim() } : {}),
        ...(record.position?.trim() ? { position: record.position.trim() } : {}),
        ...(record.unitName?.trim() ? { unitName: record.unitName.trim() } : {}),
        ...(record.phone?.trim() ? { phone: record.phone.trim() } : {}),
        ...(record.email?.trim() ? { email: record.email.trim() } : {}),
      });
    }
    people.sort(
      (left, right) => left.displayName.localeCompare(right.displayName, 'vi') || left.userId.localeCompare(right.userId),
    );
    return { people, generatedAt: this.clock().toISOString() };
  }
}
