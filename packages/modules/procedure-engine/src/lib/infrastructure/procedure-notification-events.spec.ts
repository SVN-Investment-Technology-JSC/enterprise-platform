import { PROCEDURE_SYSTEM_ACTOR_ID, type ProcedureInstance } from '@enterprise-platform/contracts-procedure-engine';
import { procedureNotificationEvents } from './procedure-notification-events.js';

function instance(
  patch: Partial<ProcedureInstance> = {},
): ProcedureInstance {
  return {
    id: '50000000-0000-4000-8000-000000000001',
    code: 'QT-001',
    title: 'Đề nghị mua sắm',
    definitionId: '50000000-0000-4000-8000-000000000002',
    definitionCode: 'MUA-SAM',
    definitionName: 'Mua sắm',
    definitionVersion: 1,
    status: 'running',
    currentStepId: '50000000-0000-4000-8000-000000000003',
    initiatedBy: '50000000-0000-4000-8000-000000000004',
    startedAt: '2026-10-01T08:00:00.000Z',
    steps: [
      {
        id: '50000000-0000-4000-8000-000000000003',
        definitionStepId: '50000000-0000-4000-8000-000000000005',
        key: 'approve',
        order: 1,
        name: 'Phê duyệt',
        status: 'active',
        currentRoleStage: 'A',
        assignments: [
          {
            id: '50000000-0000-4000-8000-000000000006',
            role: 'A',
            subjectType: 'user',
            subjectId: '50000000-0000-4000-8000-000000000007',
          },
        ],
        startedAt: '2026-10-01T08:00:00.000Z',
        slaHours: 2,
        slaDueAt: '2026-10-01T10:00:00.000Z',
      },
    ],
    activity: [],
    ...patch,
  };
}

describe('procedureNotificationEvents', () => {
  it('emits an assignment carrying organization roles when the step is held by a unit or position', () => {
    const base = instance();
    const orgInstance = instance({
      steps: [
        {
          ...base.steps[0],
          currentRoleStage: 'A',
          assignments: [
            { id: 'a1', role: 'A', subjectType: 'organization_unit', subjectId: 'unit-1' },
            { id: 'a2', role: 'A', subjectType: 'position', subjectId: 'position-1' },
            { id: 'a3', role: 'R', subjectType: 'organization_unit', subjectId: 'unit-2' },
            { id: 'a4', role: 'S', subjectType: 'organization_unit', subjectId: 'unit-3' },
          ],
        },
      ],
    });

    const [event] = procedureNotificationEvents([], [orgInstance]);

    expect(event.type).toBe('procedure.assignment.created');
    expect(event.payload).toEqual(
      expect.objectContaining({
        assigneeUserIds: [],
        // Chỉ các vai đang đến lượt (A); vai R chưa tới lượt, vai S (người khởi tạo) không cần báo.
        assignments: [
          { subjectType: 'organization_unit', subjectId: 'unit-1', role: 'A' },
          { subjectType: 'position', subjectId: 'position-1', role: 'A' },
        ],
      }),
    );
  });

  it('emits an assignment when a running instance enters a new current step', () => {
    const events = procedureNotificationEvents([], [instance()]);

    expect(events).toContainEqual({
      type: 'procedure.assignment.created',
      aggregateType: 'procedure-instance',
      aggregateId: '50000000-0000-4000-8000-000000000001',
      payload: expect.objectContaining({
        instanceId: '50000000-0000-4000-8000-000000000001',
        stepInstanceId: '50000000-0000-4000-8000-000000000003',
        assigneeUserIds: ['50000000-0000-4000-8000-000000000007'],
      }),
    });
  });

  describe('hồ sơ nối tiếp kế thừa người khởi tạo', () => {
    const INITIATOR = '50000000-0000-4000-8000-000000000004';
    const atS = (patch: Partial<ProcedureInstance> = {}) => {
      const base = instance();
      return instance({
        sourceType: 'linked_procedure',
        sourceId: 'parent',
        steps: [
          {
            ...base.steps[0],
            currentRoleStage: 'S',
            assignments: [{ id: 's1', role: 'S', subjectType: 'everyone', subjectId: 'everyone' }],
          },
        ],
        activity: [
          {
            id: 'from',
            action: 'comment',
            actorId: PROCEDURE_SYSTEM_ACTOR_ID,
            actorName: 'Hệ thống',
            summary: 'Nối tiếp từ QT-000',
            createdAt: '2026-10-01T08:00:00.000Z',
          },
        ],
        ...patch,
      });
    };
    const assigned = (before: ProcedureInstance[], after: ProcedureInstance) =>
      procedureNotificationEvents(before, [after]).find((event) => event.type === 'procedure.assignment.created');

    it('hệ thống vừa mở hồ sơ, bước đầu là vai S: báo "Đến lượt bạn xử lý" cho người khởi tạo', () => {
      expect(assigned([], atS())?.payload).toEqual(expect.objectContaining({ assigneeUserIds: [INITIATOR], assignments: [] }));
    });

    it('không báo khi người khởi tạo là Hệ thống, hồ sơ không phải nối tiếp, hoặc bước S quay lại sau đó', () => {
      expect(assigned([], atS({ initiatedBy: PROCEDURE_SYSTEM_ACTOR_ID }))).toBeUndefined();
      expect(assigned([], atS({ sourceType: 'manual', sourceId: undefined }))).toBeUndefined();
      const known = atS();
      expect(assigned([{ ...known, currentStepId: 'other' }], known)).toBeUndefined();
    });
  });

  describe('báo người tạo mỗi lần hồ sơ được xử lý ở một bước', () => {
    const REQUESTER = '50000000-0000-4000-8000-000000000004';
    const NEXT_ASSIGNEE = '50000000-0000-4000-8000-000000000009';
    const PROCESSED = 'procedure.step.processed';
    const processed = (before: ProcedureInstance, after: ProcedureInstance) =>
      procedureNotificationEvents([before], [after]).filter((e) => e.type === PROCESSED);
    const entry = (patch: Partial<ProcedureInstance['activity'][number]>) =>
      ({
        id: 'act-1',
        action: 'approve',
        actorId: 'checker',
        actorName: 'Kế toán',
        summary: '',
        createdAt: '2026-10-01T08:30:00.000Z',
        stepInstanceId: 'step-1',
        ...patch,
      }) as ProcedureInstance['activity'][number];
    const step = (patch: Partial<ProcedureInstance['steps'][number]>): ProcedureInstance['steps'][number] => ({
      id: 'step-1',
      definitionStepId: 'd1',
      key: 'k',
      order: 1,
      name: 'Kế toán kiểm tra',
      status: 'active',
      currentRoleStage: 'R',
      assignments: [
        { id: 'a', role: 'R', subjectType: 'user', subjectId: 'checker' },
        { id: 'c', role: 'A', subjectType: 'user', subjectId: 'chief' },
      ],
      ...patch,
    });
    const second = (patch: Partial<ProcedureInstance['steps'][number]> = {}) =>
      step({
        id: 'step-2',
        order: 2,
        name: 'Giám đốc duyệt',
        status: 'pending',
        assignments: [{ id: 'b', role: 'A', subjectType: 'user', subjectId: NEXT_ASSIGNEE }],
        currentRoleStage: 'A',
        ...patch,
      });
    /** Hồ sơ trước và sau khi Kế toán xong bước 1 và hồ sơ sang bước 2. */
    const advance = (over: Partial<ProcedureInstance> = {}) => {
      const before = instance({ currentStepId: 'step-1', steps: [step({ status: 'active' }), second()] });
      const after = instance({
        currentStepId: 'step-2',
        steps: [step({ status: 'completed' }), second({ status: 'active' })],
        activity: [entry({})],
        ...over,
      });
      return { before, after };
    };
    /** Kế toán xong pha R, hồ sơ vẫn ở bước 1 nhưng chuyển sang pha A của Kế toán trưởng. */
    const phaseChange = (over: Partial<ProcedureInstance> = {}) => {
      const before = instance({ currentStepId: 'step-1', steps: [step({ status: 'active' }), second()] });
      const after = instance({
        currentStepId: 'step-1',
        steps: [step({ status: 'ready', currentRoleStage: 'A' }), second()],
        activity: [entry({ action: 'complete' })],
        ...over,
      });
      return { before, after };
    };

    it('xong cả bước, hồ sơ còn chạy: báo người tạo, nêu bước kế tiếp và người xử lý', () => {
      const { before, after } = advance();
      const events = processed(before, after);
      expect(events).toHaveLength(1);
      expect(events[0].payload).toEqual(
        expect.objectContaining({
          instanceCode: 'QT-001',
          kind: 'step',
          stepName: 'Kế toán kiểm tra',
          currentStepName: 'Giám đốc duyệt',
          actorName: 'Kế toán',
          recipientUserIds: [REQUESTER],
          actorUserId: 'checker',
        }),
      );
    });

    it('xong một pha, hồ sơ chuyển sang pha duyệt của cùng bước: vẫn báo người tạo', () => {
      const { before, after } = phaseChange();
      const events = processed(before, after);
      expect(events).toHaveLength(1);
      expect(events[0].payload).toEqual(
        expect.objectContaining({
          kind: 'stage',
          stepName: 'Kế toán kiểm tra',
          currentStepName: 'Kế toán kiểm tra',
          waiting: 'duyệt',
          recipientUserIds: [REQUESTER],
        }),
      );
    });

    it('xong pha xem xét trong cùng bước: báo NGAY người giữ pha kế (Kế toán trưởng) là tới lượt họ', () => {
      const { before, after } = phaseChange();
      expect(procedureNotificationEvents([before], [after])).toContainEqual(
        expect.objectContaining({
          type: 'procedure.assignment.created',
          payload: expect.objectContaining({ stepInstanceId: 'step-1', assigneeUserIds: ['chief'] }),
        }),
      );
    });

    it('pha kế trong cùng bước giao cho chức danh / đơn vị: gửi kèm để worker giải ra người', () => {
      const { before, after } = phaseChange();
      after.steps[0].assignments = [
        { id: 'a', role: 'R', subjectType: 'user', subjectId: 'checker' },
        { id: 'c', role: 'A', subjectType: 'position', subjectId: 'chief-accountant' },
      ];
      expect(procedureNotificationEvents([before], [after])).toContainEqual(
        expect.objectContaining({
          type: 'procedure.assignment.created',
          payload: expect.objectContaining({
            assigneeUserIds: [],
            assignments: [{ subjectType: 'position', subjectId: 'chief-accountant', role: 'A' }],
          }),
        }),
      );
    });

    it('người tạo cũng là người giữ pha kế trong cùng bước: nhận thông báo tới lượt, không báo trùng "vừa được xử lý"', () => {
      const { before, after } = phaseChange();
      after.steps[0].assignments = [{ id: 'c', role: 'A', subjectType: 'user', subjectId: REQUESTER }];
      expect(processed(before, after)).toHaveLength(0);
      expect(procedureNotificationEvents([before], [after])).toContainEqual(
        expect.objectContaining({
          type: 'procedure.assignment.created',
          payload: expect.objectContaining({ assigneeUserIds: [REQUESTER] }),
        }),
      );
    });

    it('lưu lại hồ sơ cùng bước, cùng pha thì không báo giao việc lại', () => {
      const { after } = phaseChange();
      expect(procedureNotificationEvents([after], [after]).map((e) => e.type)).not.toContain('procedure.assignment.created');
    });

    it('hồ sơ bị trả lại: báo người tạo, nêu bước được trả về', () => {
      const before = instance({ currentStepId: 'step-2', steps: [step({ status: 'completed' }), second({ status: 'active' })] });
      const after = instance({
        currentStepId: 'step-1',
        steps: [step({ status: 'active' }), second({ status: 'returned' })],
        activity: [entry({ action: 'return', actorId: 'boss', actorName: 'Giám đốc', stepInstanceId: 'step-2' })],
      });
      const [event] = processed(before, after);
      expect(event.payload).toEqual(
        expect.objectContaining({ kind: 'return', currentStepName: 'Kế toán kiểm tra', actorName: 'Giám đốc' }),
      );
    });

    describe('lý do trả lại, từ chối trong thông báo', () => {
      const CHILD = { id: 'child', sourceType: 'auto_from_parent', sourceId: 'parent' } as const;
      const returned = (over: Partial<ProcedureInstance> = {}, comment = 'Thiếu báo giá thứ ba') => {
        const before = instance({ currentStepId: 'step-2', steps: [step({ status: 'completed' }), second({ status: 'active' })], ...over });
        const after = {
          ...before,
          currentStepId: 'step-1',
          steps: [step({ status: 'active' }), second({ status: 'returned' })],
          activity: [entry({ action: 'return', actorId: 'boss', actorName: 'Giám đốc', stepInstanceId: 'step-2', comment })],
        };
        const rejected = {
          ...before,
          status: 'rejected' as const,
          activity: [entry({ action: 'reject', actorId: 'boss', actorName: 'Giám đốc', stepInstanceId: 'step-2', comment })],
        };
        return { before, after, rejected };
      };
      const payloads = ({ before, after, rejected }: ReturnType<typeof returned>, others: ProcedureInstance[] = []) =>
        [after, rejected]
          .flatMap((next) => procedureNotificationEvents([before, ...others], [next]))
          .map((event) => [event.type, event.payload['notifyReason']]);

      it('hồ sơ thường: cả người giữ bước được trả về, người tạo và thông báo từ chối đều có lý do', () => {
        const data = returned();
        expect(payloads(data)).toEqual([
          [PROCESSED, 'Thiếu báo giá thứ ba'],
          ['procedure.assignment.created', 'Thiếu báo giá thứ ba'],
          ['procedure.instance.completed', 'Thiếu báo giá thứ ba'],
        ]);
        expect(procedureNotificationEvents([data.before], [data.after])[1].payload).toEqual(
          expect.objectContaining({
            kind: 'return',
            caseTitle: 'Đề nghị mua sắm',
            currentStepName: 'Kế toán kiểm tra',
            actorName: 'Giám đốc',
            assigneeUserIds: ['checker'],
          }),
        );
      });

      it('đơn nhân sự và hồ sơ con của nó, hồ sơ mất gốc, nội dung lương: không có lý do', () => {
        const parent = instance({ id: 'parent', sourceType: 'hrm_request' });
        const hidden = [
          payloads(returned({ sourceType: 'hrm_request' })),
          payloads(returned({ sourceType: 'hrm_secondment' })),
          payloads(returned(CHILD), [parent]),
          payloads(returned({ id: 'child', sourceType: 'linked_procedure', sourceId: 'parent' }), [parent]),
          payloads(returned(CHILD)),
          ...[
            'CHI LƯƠNG tháng 11', 'Phiếu chi PC-2611-0031 - Lương khối văn phòng', 'Đề Nghị Tăng Lương', 'Thanh Toán Lương Tháng 11',
            'Duyệt Bảng Lương', 'Chi Lương Phòng Kỹ Thuật', 'Quyết toán: Lương khoán', 'Lương BGĐ tháng 11', 'Lương Văn phòng',
          ].map((title) => payloads(returned({ sourceType: 'finance_voucher', title }))),
          payloads(returned({}, 'Lương tháng 11 chưa khớp')),
          payloads(returned({}, 'Lương Giám đốc đang ghi 45 triệu, sửa lại')),
        ].flat();
        expect(hidden).toHaveLength(48);
        expect(hidden.filter(([, reason]) => reason !== undefined)).toEqual([]);
        expect(payloads(returned(CHILD), [instance({ id: 'parent' })])[0]).toEqual([PROCESSED, 'Thiếu báo giá thứ ba']);
        // Tạm ứng chi phí là hồ sơ công việc bình thường.
        expect(payloads(returned({ title: 'Kiểm tra chất lượng máy đo' }, 'Chưa trừ tạm ứng đợt 1'))[0]).toEqual([
          PROCESSED,
          'Chưa trừ tạm ứng đợt 1',
        ]);
      });
    });

    it('hoàn duyệt: báo người tạo bước được mở lại', () => {
      const before = instance({ currentStepId: 'step-2', steps: [step({ status: 'completed' }), second({ status: 'active' })] });
      const after = instance({
        currentStepId: 'step-1',
        steps: [step({ status: 'ready', currentRoleStage: 'A' }), second()],
        activity: [entry({ action: 'withdraw' })],
      });
      const [event] = processed(before, after);
      expect(event.payload).toEqual(expect.objectContaining({ kind: 'withdraw', stepName: 'Kế toán kiểm tra' }));
    });

    it('người nhận bước kế vẫn được báo bước mới như cũ', () => {
      const { before, after } = advance();
      expect(procedureNotificationEvents([before], [after])).toContainEqual(
        expect.objectContaining({
          type: 'procedure.assignment.created',
          payload: expect.objectContaining({ assigneeUserIds: [NEXT_ASSIGNEE] }),
        }),
      );
    });

    it('người tạo hộ cũng được báo, không trùng người', () => {
      const { before, after } = advance({ createdOnBehalfBy: { userId: 'proxy', name: 'Thư ký' } });
      const [event] = processed(before, after);
      expect(event.payload['recipientUserIds']).toEqual([REQUESTER, 'proxy']);
    });

    it('người tạo là người xử lý bước kế (đã nhận "bước mới") thì không báo trùng', () => {
      const { before, after } = advance();
      after.steps[1].assignments = [{ id: 'b', role: 'A', subjectType: 'user', subjectId: REQUESTER }];
      expect(processed(before, after)).toHaveLength(0);
    });

    it('người tạo tự xử lý thì không tự báo cho mình', () => {
      const { before, after } = advance({ activity: [entry({ actorId: REQUESTER })] });
      expect(processed(before, after)).toHaveLength(0);
    });

    it('bước cuối (hồ sơ kết thúc) chỉ có thông báo kết thúc, không báo thêm theo bước', () => {
      const { before, after } = advance();
      const done = { ...after, status: 'completed' as const, currentStepId: undefined, completedAt: '2026-10-01T09:00:00.000Z' };
      const types = procedureNotificationEvents([before], [done]).map((e) => e.type);
      expect(types).toContain('procedure.instance.completed');
      expect(types).not.toContain(PROCESSED);
    });

    it('trao đổi không phải xử lý: không báo', () => {
      const { before, after } = advance({ activity: [entry({ action: 'comment' })] });
      expect(processed(before, after)).toHaveLength(0);
    });

    it('lưu lại hồ sơ không đổi thì không báo lại', () => {
      const { after } = advance();
      expect(processed(after, after)).toHaveLength(0);
    });
  });


  it('routes a terminal result back to the initiator', () => {
    const before = instance();
    const after = instance({
      status: 'completed',
      currentStepId: undefined,
      completedAt: '2026-10-01T09:00:00.000Z',
    });

    expect(procedureNotificationEvents([before], [after])).toContainEqual({
      type: 'procedure.instance.completed',
      aggregateType: 'procedure-instance',
      aggregateId: after.id,
      payload: expect.objectContaining({
        requesterUserId: before.initiatedBy,
        status: 'completed',
      }),
    });
  });
  it('emits reversed and adjustment-requested events for the S holders when an instance is reversed', () => {
    const base = instance();
    const done = instance({
      status: 'completed',
      currentStepId: undefined,
      sourceType: 'manual',
      steps: [
        {
          ...base.steps[0],
          status: 'completed',
          assignments: [
            ...base.steps[0].assignments,
            { id: 's1', role: 'S', subjectType: 'user', subjectId: 'user-s' },
            { id: 's2', role: 'S', subjectType: 'position', subjectId: 'position-s' },
          ],
        },
      ],
    });
    const reversed: ProcedureInstance = {
      ...done,
      status: 'reversed',
      reversal: {
        reversedAt: '2026-10-09T08:00:00.000Z',
        reversedBy: 'admin',
        reversedByName: 'Quản trị',
        reason: 'Sai số ngày',
        adjustmentRequested: true,
      },
    };

    const events = procedureNotificationEvents([done], [reversed]);
    expect(events.map((event) => event.type)).toEqual([
      'procedure.instance.reversed',
      'procedure.instance.adjustment_requested',
    ]);
    expect(events[0].payload).toEqual(
      expect.objectContaining({ sourceType: 'manual', reason: 'Sai số ngày' }),
    );
    expect(events[1].payload).toEqual(
      expect.objectContaining({
        assigneeUserIds: ['user-s'],
        assignments: [{ subjectType: 'position', subjectId: 'position-s', role: 'S' }],
        launchUrl: `/modules/procedure?adjustFrom=${done.id}#workspace`,
      }),
    );

    // Không tạo lại sự kiện khi trạng thái không đổi.
    expect(procedureNotificationEvents([reversed], [reversed])).toEqual([]);

    // Đơn HRM: chỉ báo huỷ hiệu lực; HRM tự mời người gửi đơn lập đơn mới.
    const hrmDone = { ...done, sourceType: 'hrm_request' as const, sourceId: 'link-1' };
    expect(
      procedureNotificationEvents([hrmDone], [{ ...reversed, sourceType: 'hrm_request', sourceId: 'link-1' }]).map(
        (event) => event.type,
      ),
    ).toEqual(['procedure.instance.reversed']);
  });
});

describe('procedureStepActedEvents (xong phần của mình, bước còn chờ người khác)', () => {
  const STEP = '50000000-0000-4000-8000-000000000003';
  const ME = '50000000-0000-4000-8000-000000000007';
  const OTHER = '50000000-0000-4000-8000-000000000008';
  const two = (patch: Partial<ProcedureInstance> = {}) => {
    const base = instance();
    return instance({
      steps: [
        {
          ...base.steps[0],
          assignments: [
            { id: 'a1', role: 'A', subjectType: 'user', subjectId: ME },
            { id: 'a2', role: 'A', subjectType: 'user', subjectId: OTHER },
          ],
        },
      ],
      ...patch,
    });
  };
  const approve = (id: string, actorId: string, action = 'approve') =>
    ({ id, action, actorId, actorName: 'X', summary: '', createdAt: '2026-10-01T09:00:00.000Z', stepInstanceId: STEP }) as ProcedureInstance['activity'][number];
  const acted = (before: ProcedureInstance, after: ProcedureInstance) =>
    procedureNotificationEvents([before], [after]).filter((event) => event.type === 'procedure.step.acted');

  it('một người duyệt phần mình, bước vẫn chờ người kia: báo để xoá thông báo của riêng người đó', () => {
    const before = two();
    const after = two({ activity: [approve('act-1', ME)] });
    expect(acted(before, after)).toEqual([
      {
        type: 'procedure.step.acted',
        aggregateType: 'procedure-instance',
        aggregateId: before.id,
        payload: { instanceId: before.id, userIds: [ME] },
      },
    ]);
  });

  it('sang lượt mới, trả lại, hồ sơ kết thúc hay không có thao tác mới: không phát (đã có luật đóng khác)', () => {
    const before = two({ activity: [approve('act-1', ME)] });
    expect(acted(before, two({ activity: [approve('act-1', ME)] }))).toEqual([]);
    expect(acted(before, two({ status: 'completed', activity: [approve('act-2', OTHER), approve('act-1', ME)] }))).toEqual([]);
    expect(acted(two(), two({ activity: [approve('act-1', ME, 'return')] }))).toEqual([]);
    expect(acted(two(), two({ currentStepId: null as never, activity: [approve('act-1', ME)] }))).toEqual([]);
  });
});

describe('procedureMentionEvents (thông báo "bạn được nhắc")', () => {
  const activity = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    action: 'comment' as const,
    actorId: 'user-actor',
    actorName: 'Đậu Bá Kiên',
    summary: 'Đã gửi trao đổi.',
    comment: 'Nhờ @Tài Búa xem giúp',
    createdAt: '2026-10-01T08:00:00.000Z',
    ...extra,
  });
  const mentionEvents = (before: ProcedureInstance, after: ProcedureInstance) =>
    procedureNotificationEvents([before], [after]).filter(
      (event) => event.type === 'procedure.mention.created',
    );

  it('báo từng người được nhắc, kèm tên người gửi, mã hồ sơ và đường dẫn mở hồ sơ', () => {
    const after = instance({ activity: [activity('c1', { mentions: ['user-b', 'user-c'] })] });
    expect(mentionEvents(instance(), after)).toEqual([
      {
        type: 'procedure.mention.created',
        aggregateType: 'procedure-instance',
        aggregateId: after.id,
        payload: {
          mentionId: 'c1',
          threadId: after.id,
          instanceId: after.id,
          instanceCode: 'QT-001',
          mentionedUserIds: ['user-b', 'user-c'],
          actorUserId: 'user-actor',
          excerpt: 'Đậu Bá Kiên · QT-001: Nhờ @Tài Búa xem giúp',
          deepLink: `/procedures/instances/${after.id}`,
          sourceType: 'procedure_comment',
        },
      },
    ]);
  });

  it('không báo cho chính người gửi, và không phát gì khi chỉ nhắc chính mình', () => {
    const after = instance({ activity: [activity('c1', { mentions: ['user-actor', 'user-b'] })] });
    const [event] = mentionEvents(instance(), after);
    expect(event.payload.mentionedUserIds).toEqual(['user-b']);

    const self = instance({ activity: [activity('c2', { mentions: ['user-actor'] })] });
    expect(mentionEvents(instance(), self)).toEqual([]);
  });

  it('chỉ báo trao đổi MỚI: ghi lại hồ sơ không báo lại lần nhắc cũ', () => {
    const old = instance({ activity: [activity('c1', { mentions: ['user-b'] })] });
    expect(mentionEvents(old, old)).toEqual([]);
  });

  it('sửa trao đổi: chỉ người MỚI được nhắc nhận thông báo, người đã được báo thì không báo lại', () => {
    const old = instance({ activity: [activity('c1', { mentions: ['user-b'] })] });
    const edited = instance({
      activity: [activity('c1', { mentions: ['user-b', 'user-c'], editedAt: '2026-10-01T08:05:00.000Z', comment: 'Nhờ @B và @C' })],
    });
    const [event] = mentionEvents(old, edited);
    expect(event.payload.mentionedUserIds).toEqual(['user-c']);
    expect(mentionEvents(old, instance({ activity: [activity('c1', { mentions: ['user-b'], editedAt: '2026-10-01T08:05:00.000Z' })] }))).toEqual([]);
    // Sửa bỏ bớt người được nhắc: không báo gì.
    const trimmed = instance({ activity: [activity('c1', { mentions: [], editedAt: '2026-10-01T08:05:00.000Z' })] });
    expect(mentionEvents(old, trimmed)).toEqual([]);
  });

  it('không báo khi trao đổi không nhắc ai, hoặc khi mục không phải trao đổi', () => {
    const plain = instance({ activity: [activity('c1')] });
    const approve = instance({
      activity: [activity('a1', { action: 'approve', mentions: ['user-b'] })],
    });
    expect(mentionEvents(instance(), plain)).toEqual([]);
    expect(mentionEvents(instance(), approve)).toEqual([]);
  });

  it('cắt người nhận ở giới hạn và cắt trích đoạn ở 160 ký tự', () => {
    const mentions = Array.from({ length: 30 }, (_, i) => `user-${i}`);
    const after = instance({ activity: [activity('c1', { mentions, comment: 'x'.repeat(500) })] });
    const [event] = mentionEvents(instance(), after);
    expect(event.payload.mentionedUserIds as string[]).toHaveLength(20);
    expect((event.payload.excerpt as string).length).toBe(160);
  });
});

describe('procedureSubtaskAssignmentEvents (thông báo "bạn được giao đầu việc")', () => {
  const STEP_ID = '50000000-0000-4000-8000-000000000003';
  const subtask = (title: string, assigneeId: string | undefined, extra: Record<string, unknown> = {}) => ({
    id: `${title}-${assigneeId}-${Math.random()}`,
    instanceId: '50000000-0000-4000-8000-000000000001',
    stepInstanceId: STEP_ID,
    title,
    order: 1,
    assigneeId,
    weight: 25,
    status: 'open' as const,
    createdAt: '2026-10-01T09:00:00.000Z',
    assignedById: 'user-e',
    assignedByName: 'Hồ Thọ',
    ...extra,
  });
  const assigned = (before: ProcedureInstance, after: ProcedureInstance) =>
    procedureNotificationEvents([before], [after]).filter((event) => event.type === 'procedure.subtask.assigned');

  it('mỗi người nhận một thông báo cho cả lần lưu, kèm số việc, tên việc, tên bước và đường dẫn mở hồ sơ', () => {
    const after = instance({
      subtasks: [
        subtask('Tháo vỏ máy', 'user-khoa'),
        subtask('Thay dây curoa', 'user-khoa'),
        subtask('Lắp lại', 'user-nam'),
        subtask('Chạy thử', undefined),
      ],
    });
    const events = assigned(instance(), after);
    expect(events).toHaveLength(2);
    const khoa = events.find((event) => (event.payload.recipientUserIds as string[])[0] === 'user-khoa');
    expect(khoa?.payload).toMatchObject({
      instanceId: after.id,
      instanceCode: 'QT-001',
      title: 'Đề nghị mua sắm',
      stepInstanceId: STEP_ID,
      stepName: 'Phê duyệt',
      subtaskCount: 2,
      subtaskTitles: ['Tháo vỏ máy', 'Thay dây curoa'],
      recipientUserIds: ['user-khoa'],
      actorUserId: 'user-e',
      actorName: 'Hồ Thọ',
      deepLink: `/procedures/instances/${after.id}`,
    });
    const nam = events.find((event) => (event.payload.recipientUserIds as string[])[0] === 'user-nam');
    expect(nam?.payload).toMatchObject({ subtaskCount: 1, subtaskTitles: ['Lắp lại'] });
  });

  it('không báo lại khi lưu phân rã mà người nhận không đổi (dù id đầu việc đổi hết)', () => {
    const first = instance({ subtasks: [subtask('Tháo vỏ máy', 'user-khoa'), subtask('Lắp lại', 'user-nam')] });
    const resaved = instance({ subtasks: [subtask('Tháo vỏ máy', 'user-khoa'), subtask('Lắp lại', 'user-nam')] });
    expect(assigned(first, resaved)).toEqual([]);
    // Người nhận đã làm xong việc rồi lưu lại phân rã (đầu việc về lại "mở") cũng không bị báo lại.
    const done = instance({
      subtasks: [subtask('Tháo vỏ máy', 'user-khoa', { status: 'completed' }), subtask('Lắp lại', 'user-nam')],
    });
    expect(assigned(done, resaved)).toEqual([]);
  });

  it('báo người mới khi đổi người nhận, và chỉ báo phần việc thêm khi giao thêm', () => {
    const before = instance({ subtasks: [subtask('Tháo vỏ máy', 'user-khoa'), subtask('Lắp lại', 'user-nam')] });
    const after = instance({
      subtasks: [
        subtask('Tháo vỏ máy', 'user-khoa'),
        subtask('Lắp lại', 'user-binh'),
        subtask('Vệ sinh', 'user-khoa'),
      ],
    });
    const events = assigned(before, after);
    const byUser = Object.fromEntries(
      events.map((event) => [(event.payload.recipientUserIds as string[])[0], event.payload]),
    );
    expect(Object.keys(byUser).sort()).toEqual(['user-binh', 'user-khoa']);
    expect(byUser['user-binh']).toMatchObject({ subtaskCount: 1, subtaskTitles: ['Lắp lại'] });
    expect(byUser['user-khoa']).toMatchObject({ subtaskCount: 1, subtaskTitles: ['Vệ sinh'] });
  });

  it('không báo chính người lưu phân rã khi họ tự nhận việc, không báo việc đã xong / bỏ / chưa giao ai', () => {
    const after = instance({
      subtasks: [
        subtask('Chạy thử', 'user-e'),
        subtask('Đã bỏ', 'user-khoa', { status: 'cancelled' }),
        subtask('Đã xong', 'user-khoa', { status: 'completed' }),
        subtask('Chưa giao', undefined),
      ],
    });
    expect(assigned(instance(), after)).toEqual([]);
  });

  it('hai việc trùng tên giao cùng người: chỉ việc thêm ra mới được tính là mới', () => {
    const before = instance({ subtasks: [subtask('Siết bu lông', 'user-khoa')] });
    const after = instance({ subtasks: [subtask('Siết bu lông', 'user-khoa'), subtask('Siết bu lông', 'user-khoa')] });
    const [event] = assigned(before, after);
    expect(event?.payload).toMatchObject({ subtaskCount: 1 });
  });

  it('hồ sơ mới tạo (chưa có bản trước) hay hồ sơ đã kết thúc thì không phát', () => {
    const withTasks = instance({ subtasks: [subtask('Tháo vỏ máy', 'user-khoa')] });
    expect(procedureNotificationEvents([], [withTasks]).filter((e) => e.type === 'procedure.subtask.assigned')).toEqual([]);
    expect(assigned(instance(), { ...withTasks, status: 'completed' })).toEqual([]);
  });

  it('cắt danh sách tên việc ở 3 tên nhưng vẫn ghi đủ số lượng', () => {
    const after = instance({
      subtasks: ['A', 'B', 'C', 'D', 'E'].map((title) => subtask(title, 'user-khoa')),
    });
    const [event] = assigned(instance(), after);
    expect(event?.payload).toMatchObject({ subtaskCount: 5, subtaskTitles: ['A', 'B', 'C'] });
  });
});

describe('procedureCommentDeletedEvents (xoá trao đổi thì thông báo của nó cũng biến mất)', () => {
  const trace = (id: string) => ({
    id,
    actorId: 'user-actor',
    actorName: 'Đậu Bá Kiên',
    createdAt: '2026-10-01T08:00:00.000Z',
    deletedAt: '2026-10-01T09:00:00.000Z',
    deletedBy: 'user-actor',
    deletedByName: 'Đậu Bá Kiên',
  });
  const deletions = (before: ProcedureInstance, after: ProcedureInstance) =>
    procedureNotificationEvents([before], [after]).filter((event) => event.type === 'procedure.comment.deleted');

  it('phát một sự kiện chỉ mang định danh cho mỗi trao đổi vừa xoá', () => {
    const before = instance();
    const after = instance({ deletedComments: [trace('c2'), trace('c1')] });
    expect(deletions(before, after)).toEqual([
      {
        type: 'procedure.comment.deleted',
        aggregateType: 'procedure-instance',
        aggregateId: after.id,
        payload: { commentId: 'c2', instanceId: after.id, deletedBy: 'user-actor' },
      },
      {
        type: 'procedure.comment.deleted',
        aggregateType: 'procedure-instance',
        aggregateId: after.id,
        payload: { commentId: 'c1', instanceId: after.id, deletedBy: 'user-actor' },
      },
    ]);
  });

  it('chỉ phát cho trao đổi mới xoá: ghi lại hồ sơ có dấu vết cũ thì không phát lại', () => {
    const before = instance({ deletedComments: [trace('c1')] });
    expect(deletions(before, instance({ deletedComments: [trace('c1')] }))).toEqual([]);
    expect(deletions(before, instance({ deletedComments: [trace('c2'), trace('c1')] })).map((event) => event.payload.commentId)).toEqual(['c2']);
  });

  it('hồ sơ không có trao đổi nào bị xoá, hoặc hồ sơ mới tạo, thì không phát gì', () => {
    expect(deletions(instance(), instance())).toEqual([]);
    expect(procedureNotificationEvents([], [instance({ deletedComments: [trace('c1')] })]).filter((event) => event.type === 'procedure.comment.deleted')).toEqual([]);
  });
});
