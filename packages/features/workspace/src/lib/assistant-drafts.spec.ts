import {
  assistantUnavailableReason,
  projectFromContractUnavailableReason,
  eventDraftToForm,
  standaloneTaskDraftToForm,
  workItemDraftToForm,
  workItemsDraftToForm,
  workspaceHref,
} from './assistant-drafts';

/** Mốc ISO của một giờ địa phương, để test không phụ thuộc múi giờ máy chạy. */
const at = (day: number, hour: number, minute = 0) =>
  new Date(2026, 9, day, hour, minute).toISOString();

describe('eventDraftToForm', () => {
  it('đổi giờ bắt đầu, kết thúc thành ngày và giờ của form', () => {
    expect(
      eventDraftToForm({
        title: '  Họp giao ban  ',
        eventType: 'meeting',
        location: 'Phòng 301',
        startAt: at(20, 14),
        endAt: at(20, 15, 30),
        allDay: false,
      }),
    ).toEqual({
      title: 'Họp giao ban',
      eventType: 'meeting',
      location: 'Phòng 301',
      date: '2026-10-20',
      startTime: '14:00',
      endTime: '15:30',
      allDay: false,
    });
  });

  it('thiếu giờ kết thúc thì lấy giờ bắt đầu cộng 60 phút, không qua nửa đêm', () => {
    expect(eventDraftToForm({ startAt: at(20, 9, 15) })).toMatchObject({ endTime: '10:15' });
    expect(eventDraftToForm({ startAt: at(20, 23, 30) })).toMatchObject({ endTime: '23:59' });
    // Kết thúc trước bắt đầu là sai: dùng mặc định.
    expect(eventDraftToForm({ startAt: at(20, 14), endAt: at(20, 13) })).toMatchObject({
      endTime: '15:00',
    });
  });

  it('bỏ người tổ chức và mã trùng khỏi người được mời', () => {
    expect(
      eventDraftToForm(
        { participantUserIds: ['me', 'binh', 'binh', '', 7] },
        { organizerUserId: 'me' },
      ),
    ).toEqual({ participantUserIds: ['binh'] });
  });

  it('bỏ qua giá trị sai, chỉ trả ô có trong bản nháp', () => {
    expect(
      eventDraftToForm({
        title: 42,
        eventType: 'party',
        startAt: 'chiều mai',
        allDay: 'yes',
        participantUserIds: 'binh',
      }),
    ).toEqual({});
  });
});

describe('workItemDraftToForm', () => {
  it('điền dự án, loại, ưu tiên, ngày và giờ ước lượng', () => {
    expect(
      workItemDraftToForm({
        projectId: 'p1',
        title: 'Khảo sát hiện trường',
        itemType: 'milestone',
        priority: 'high',
        assigneeUserId: 'binh',
        participantUserIds: ['binh', 'an'],
        plannedStart: '2026-10-20',
        plannedEnd: at(25, 10),
        estimateHours: 4.5,
      }),
    ).toEqual({
      projectId: 'p1',
      title: 'Khảo sát hiện trường',
      itemType: 'milestone',
      priority: 'high',
      assigneeUserId: 'binh',
      participantUserIds: ['an'],
      plannedStart: '2026-10-20',
      plannedEnd: '2026-10-25',
      estimateHours: '4.5',
    });
  });

  it('không nói người phụ trách thì dùng người mặc định', () => {
    expect(workItemDraftToForm({ title: 'Việc' }, { defaultAssigneeUserId: 'me' })).toEqual({
      title: 'Việc',
      assigneeUserId: 'me',
    });
    expect(
      workItemDraftToForm({ assigneeUserId: 'binh' }, { defaultAssigneeUserId: 'me' }),
    ).toEqual({ assigneeUserId: 'binh' });
  });

  it('bỏ qua loại, ngày và giờ ước lượng không hợp lệ', () => {
    expect(
      workItemDraftToForm({
        itemType: 'epic',
        priority: 'critical',
        plannedStart: '2026-13-45',
        estimateHours: -2,
      }),
    ).toEqual({});
  });
});

describe('workItemsDraftToForm', () => {
  const people = [
    { userId: 'minh', displayName: 'Lê Quang Minh' },
    { userId: 'minh-2', displayName: 'Trần Minh' },
    { userId: 'ha', displayName: 'Nguyễn Thu Hà' },
    { userId: 'ha-linh', displayName: 'Phạm Hà Linh' },
    { userId: 'an-1', displayName: 'Vũ An' },
    { userId: 'an-2', displayName: 'Vũ An' },
    { userId: 'thanh', displayName: 'Đỗ Thanh' },
    { userId: 'thành', displayName: 'Lý Thành' },
    { userId: 'thuy', displayName: 'Mai Thuý' },
    { userId: 'hào', displayName: 'Trần Văn Hào' },
    { userId: 'hòa', displayName: 'Nguyễn Thị Hòa' },
    { userId: 'na', displayName: 'Bùi Lê Na' },
  ];
  const assigneeOf = (assignee: string, members: string[] = []) =>
    workItemsDraftToForm({ items: [{ title: 'Việc', assignee }] }, people, new Set(members)).rows?.[0];

  it('mỗi phần tử có tên thành một việc, kèm hạn và mô tả', () => {
    expect(
      workItemsDraftToForm(
        {
          projectId: 'p1',
          items: [
            { title: ' Gửi báo giá ', description: 'Kèm bản vẽ', assignee: 'nguyễn thu hà', plannedEnd: '2026-12-12' },
            { description: 'Không có tên' },
            null,
            { title: 'Đặt phòng họp' },
          ],
        },
        people,
        new Set(),
      ),
    ).toEqual({
      projectId: 'p1',
      rows: [
        { title: 'Gửi báo giá', description: 'Kèm bản vẽ', assigneeUserId: 'ha', plannedEnd: '2026-12-12' },
        { title: 'Đặt phòng họp' },
      ],
    });
  });

  it('gọi tắt thì lấy người duy nhất khớp, thành viên dự án trước', () => {
    expect(assigneeOf('Thu Hà')).toEqual({ title: 'Việc', assigneeUserId: 'ha' });
    // "Hà" là tên riêng: không nhầm sang "Phạm Hà Linh" dù người đó ở trong dự án.
    expect(assigneeOf('Hà', ['ha-linh'])).toMatchObject({ assigneeUserId: 'ha' });
    expect(assigneeOf('Minh', ['minh'])).toMatchObject({ assigneeUserId: 'minh' });
  });

  it('tên khác nhau ở dấu là hai người; ghi không dấu thì so không dấu', () => {
    expect(assigneeOf('Thành', ['thanh'])).toMatchObject({ assigneeUserId: 'thành' });
    expect(assigneeOf('Thúy')).toMatchObject({ assigneeUserId: 'thuy' });
    expect(assigneeOf('Hòa', ['hào'])).toMatchObject({ assigneeUserId: 'hòa' });
    expect(assigneeOf('Lê An', ['na'])).toMatchObject({ description: 'Người làm: Lê An' });
    expect(assigneeOf('ly thanh')).toMatchObject({ assigneeUserId: 'thành' });
    expect(assigneeOf('thanh')).toMatchObject({ description: 'Người làm: thanh' });
  });

  it('không rõ là ai thì để trống, ghi tên vào mô tả', () => {
    for (const name of ['Minh', 'Vũ An', 'Bình']) {
      expect(assigneeOf(name)).toEqual({ title: 'Việc', description: `Người làm: ${name}` });
    }
  });

  it('không có việc nào thì không đụng tới các việc đang có trên form', () => {
    expect(workItemsDraftToForm({ items: [] }, people, new Set())).toEqual({});
    expect(workItemsDraftToForm({ items: 'họp' }, people, new Set())).toEqual({});
  });
});

describe('standaloneTaskDraftToForm', () => {
  it('mỗi người giữ một vai: người phụ trách, cùng thực hiện, theo dõi', () => {
    expect(
      standaloneTaskDraftToForm({
        title: 'Soạn báo giá',
        assigneeUserId: 'binh',
        participantUserIds: ['binh', 'an'],
        followerUserIds: ['an', 'chi', 'binh'],
        dueDate: '2026-10-31',
        priority: 'urgent',
      }),
    ).toEqual({
      title: 'Soạn báo giá',
      assigneeUserId: 'binh',
      participantUserIds: ['an'],
      followerUserIds: ['chi'],
      dueDate: '2026-10-31',
      priority: 'urgent',
    });
  });

  it('không nói người phụ trách thì dùng người mặc định', () => {
    expect(standaloneTaskDraftToForm({}, { defaultAssigneeUserId: 'me' })).toEqual({
      assigneeUserId: 'me',
    });
  });
});

describe('assistantUnavailableReason', () => {
  const capabilities = {
    isTenantAdmin: false,
    canManage: false,
    canWriteTasks: true,
    canWriteDocuments: false,
    canDeleteDocuments: false,
  };
  const status = { tenantId: 't1', schemaExists: true, tablesReady: true, capabilities };

  it('mở form khi có quyền ghi, hoặc chưa biết trạng thái', () => {
    expect(assistantUnavailableReason(status)).toBeUndefined();
    expect(assistantUnavailableReason(undefined)).toBeUndefined();
    // Server bản cũ chưa trả quyền: không tự chặn.
    expect(assistantUnavailableReason({ ...status, capabilities: undefined })).toBeUndefined();
    expect(
      assistantUnavailableReason({
        ...status,
        capabilities: { ...capabilities, canWriteTasks: false, isTenantAdmin: true },
      }),
    ).toBeUndefined();
  });

  it('báo lý do khi dữ liệu đang khởi tạo hoặc thiếu quyền ghi', () => {
    expect(assistantUnavailableReason({ ...status, tablesReady: false })).toMatch(/khởi tạo/);
    expect(
      assistantUnavailableReason({
        ...status,
        capabilities: { ...capabilities, canWriteTasks: false },
      }),
    ).toMatch(/không có quyền/);
  });
});

describe('workspaceHref', () => {
  it('mở đúng chỗ của bản ghi vừa tạo', () => {
    expect(workspaceHref.event('e1', 'p1')).toBe('/modules/workspace?project=p1#projects/calendar/e1');
    expect(workspaceHref.event('e1')).toBe('/modules/workspace#my-work');
    expect(workspaceHref.workItem('w1', 'p1')).toBe(
      '/modules/workspace?project=p1#projects/work-item/w1',
    );
    expect(workspaceHref.standaloneTask('t1')).toBe('/modules/workspace#tasks/t1');
  });
});

describe('projectFromContractUnavailableReason', () => {
  const capabilities = { isTenantAdmin: false, canManage: false, canWriteTasks: true, canWriteDocuments: false, canDeleteDocuments: false };
  const status = { tenantId: 't1', schemaExists: true, tablesReady: true, capabilities };

  it('mở được khi có quyền tạo dự án và máy chủ bật AI; chưa biết trạng thái thì không tự chặn', () => {
    expect(projectFromContractUnavailableReason({ ...status, capabilities: { ...capabilities, canProposeProjectFromContract: true } })).toBeUndefined();
    expect(projectFromContractUnavailableReason(undefined)).toBeUndefined();
    expect(projectFromContractUnavailableReason({ ...status, capabilities: undefined })).toBeUndefined();
  });

  it('báo thiếu quyền tạo dự án, hoặc tính năng chưa bật (kể cả máy chủ cũ không có cờ)', () => {
    expect(projectFromContractUnavailableReason({ ...status, capabilities: { ...capabilities, canCreateProjects: false } })).toMatch(/quyền tạo dự án/);
    expect(projectFromContractUnavailableReason(status)).toMatch(/chưa được bật/);
  });
});

