import { SocialForbiddenError } from '../domain/social.error.js';
import type { DirectoryRecord, PeopleProfilePort } from './ports/people-profile.port.js';
import type { SocialActor } from './social-actor.js';
import { SocialDirectoryService } from './social-directory.service.js';

const TENANT = '10000000-0000-4000-8000-000000000001';
const A = '20000000-0000-4000-8000-00000000000a';
const B = '20000000-0000-4000-8000-00000000000b';
const C = '20000000-0000-4000-8000-00000000000c';

const actor = (overrides: Partial<SocialActor> = {}): SocialActor => ({
  tenantId: TENANT,
  userId: A,
  displayName: 'An',
  isTenantAdmin: false,
  canRead: true,
  canWrite: true,
  canModerate: false,
  canManage: false,
  canReadDirectory: true,
  ...overrides,
});

function people(records: readonly DirectoryRecord[]): PeopleProfilePort {
  return {
    profileOf: jest.fn(async () => undefined),
    birthdays: jest.fn(async () => []),
    listBirthdayPeople: jest.fn(async () => []),
    listDirectory: jest.fn(async () => records),
    listActiveUserIds: jest.fn(async () => []),
    canOpenInHrm: jest.fn(async () => false),
  };
}

const clock = () => new Date('2026-12-08T03:00:00.000Z');

describe('SocialDirectoryService', () => {
  it('sorts by Vietnamese name, trims values and drops empty fields', async () => {
    const service = new SocialDirectoryService(
      people([
        { user: { id: C, name: 'Đào' }, phone: ' 0903 ', unitName: '  ' },
        { user: { id: B, name: 'Bình' }, unitName: 'Phòng Kế toán', position: 'Kế toán', email: 'b@x.vn', employeeCode: 'NV2' },
        { user: { id: A, name: 'An' }, phone: '0901 234 567' },
      ]),
      clock,
    );
    const result = await service.directory(actor());
    expect(result.generatedAt).toBe('2026-12-08T03:00:00.000Z');
    expect(result.people.map((person) => person.displayName)).toEqual(['An', 'Bình', 'Đào']);
    expect(result.people[0]).toEqual({ userId: A, displayName: 'An', phone: '0901 234 567' });
    expect(result.people[1]).toEqual({
      userId: B,
      displayName: 'Bình',
      unitName: 'Phòng Kế toán',
      position: 'Kế toán',
      email: 'b@x.vn',
      employeeCode: 'NV2',
    });
    expect(result.people[2]).toEqual({ userId: C, displayName: 'Đào', phone: '0903' });
    expect(JSON.stringify(result)).not.toContain('""');
  });

  it('keeps people without a phone (HRM unavailable) and returns an empty list when nobody is found', async () => {
    const service = new SocialDirectoryService(people([{ user: { id: A, name: 'An' }, unitName: 'Phòng A' }]), clock);
    expect((await service.directory(actor())).people).toEqual([{ userId: A, displayName: 'An', unitName: 'Phòng A' }]);
    const empty = await new SocialDirectoryService(people([]), clock).directory(actor());
    expect(empty.people).toEqual([]);
  });

  it('skips rows without an id or a name', async () => {
    const service = new SocialDirectoryService(
      people([
        { user: { id: A, name: '   ' } },
        { user: { id: '', name: 'Không id' } },
        { user: { id: B, name: 'Bình' } },
      ]),
      clock,
    );
    expect((await service.directory(actor())).people.map((person) => person.userId)).toEqual([B]);
  });

  it('is allowed for tenant admins and for the directory permission, and forbidden otherwise', async () => {
    const port = people([{ user: { id: A, name: 'An' } }]);
    const service = new SocialDirectoryService(port, clock);
    await expect(service.directory(actor({ canReadDirectory: false, isTenantAdmin: true }))).resolves.toBeDefined();
    await expect(service.directory(actor({ canReadDirectory: false }))).rejects.toBeInstanceOf(SocialForbiddenError);
    expect(port.listDirectory).toHaveBeenCalledTimes(1);
  });

  it('asks only for the caller tenant', async () => {
    const port = people([]);
    await new SocialDirectoryService(port, clock).directory(actor());
    expect(port.listDirectory).toHaveBeenCalledWith(TENANT);
  });
});
