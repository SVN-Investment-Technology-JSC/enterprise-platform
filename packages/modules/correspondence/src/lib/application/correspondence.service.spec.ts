import {
  CORRESPONDENCE_EVENTS,
  DEFAULT_CORRESPONDENCE_SETTINGS,
  LEDGER_VIEW_LIMIT,
  type CatalogItem,
  type CorrespondenceSettings,
  type Register,
  type Workflow,
  type WorkflowStep,
} from '@enterprise-platform/contracts-correspondence';
import {
  CorrespondenceForbiddenError,
  CorrespondenceValidationError,
  LetterNotFoundError,
  LetterStageConflictError,
} from '../domain/correspondence.error.js';
import { formatSequenceNo } from '../domain/letter-rules.js';
import type { OrganizationSnapshot } from '../domain/organization.js';
import { CORRESPONDENCE_FILING_ROOT, CorrespondenceService, flowOf } from './correspondence.service.js';
import {
  FileStoreMissingError,
  type AssignmentRecord,
  type AttachmentRecord,
  type CommentRecord,
  type CorrespondenceActor,
  type CorrespondenceStore,
  type FileStore,
  type HistoryRecord,
  type LetterRecord,
  type LetterTransaction,
  type OutboxEvent,
  type StepRecord,
} from './ports.js';

const TENANT = 'tenant-1';
const TODAY = '2026-11-12';

function actor(userId: string, overrides: Partial<CorrespondenceActor> = {}): CorrespondenceActor {
  return {
    tenantId: TENANT,
    userId,
    displayName: userId,
    isTenantAdmin: false,
    canRegister: false,
    canCreateOutgoing: false,
    canPublish: false,
    canArchive: false,
    canDirect: false,
    canReadAll: false,
    canReadConfidential: false,
    canReadReports: false,
    canConfigure: false,
    ...overrides,
  };
}

const clerk = actor('u-clerk', {
  canDeleteLetter: true,
  canRevokeLetter: true,
  canRegister: true,
  canCreateOutgoing: true,
  canPublish: true,
  canArchive: true,
  canReadAll: true,
  canReadReports: true,
});
const leader = actor('u-leader', { canDirect: true });
const accountant = actor('u-accountant', { canCreateOutgoing: true });
const financeHead = actor('u-fin-head', { canCreateOutgoing: true });
const lawyer = actor('u-lawyer');
const legalHead = actor('u-legal-head');
const outsider = actor('u-outsider');
const configurer = actor('u-config', { canConfigure: true, canManageDelegations: true, canManage: true });

const organization: OrganizationSnapshot = {
  nodes: [
    { id: 'unit-company', name: 'Công ty', kind: 'unit' },
    { id: 'unit-finance', name: 'Phòng Kế toán', parentId: 'unit-company', kind: 'unit' },
    { id: 'pos-fin-head', name: 'Kế toán trưởng', parentId: 'unit-finance', kind: 'position' },
    { id: 'pos-accountant', name: 'Kế toán viên', parentId: 'unit-finance', kind: 'position' },
    { id: 'unit-legal', name: 'Phòng Pháp chế', parentId: 'unit-company', kind: 'unit' },
    { id: 'pos-legal-head', name: 'Trưởng phòng pháp chế', parentId: 'unit-legal', kind: 'position' },
    { id: 'pos-lawyer', name: 'Chuyên viên pháp chế', parentId: 'unit-legal', kind: 'position' },
    { id: 'unit-empty', name: 'Phòng chưa có người', parentId: 'unit-company', kind: 'unit' },
  ],
  members: [
    { userId: 'u-fin-head', name: 'KTT', nodeId: 'pos-fin-head', positionName: 'Kế toán trưởng', isHead: true },
    { userId: 'u-accountant', name: 'Kế toán', nodeId: 'pos-accountant', positionName: 'Kế toán viên', isHead: false },
    { userId: 'u-legal-head', name: 'TP Pháp chế', nodeId: 'pos-legal-head', isHead: true },
    { userId: 'u-lawyer', name: 'Pháp chế', nodeId: 'pos-lawyer', isHead: false },
  ],
  degraded: false,
};

const INCOMING_STEPS: WorkflowStep[] = [
  { key: 'dept-process', name: 'Phòng ban xử lý', type: 'process' },
  { key: 'unit-check', name: 'Trưởng phòng kiểm tra', approver: { type: 'handling_unit_heads' } },
  { key: 'sign', name: 'Lãnh đạo xem xét', approver: { type: 'choose', pool: 'leaders' } },
];
const OUTGOING_STEPS: WorkflowStep[] = [
  { key: 'clerk-check', name: 'Văn thư kiểm tra', type: 'check' },
  { key: 'unit-head', name: 'Trưởng phòng soạn thảo duyệt', approver: { type: 'handling_unit_heads' } },
  { key: 'sign', name: 'Lãnh đạo duyệt ban hành', approver: { type: 'users', userIds: ['u-leader'] }, rejectTo: 'handlers' },
];

function catalogSeed(): CatalogItem[] {
  const item = (kind: CatalogItem['kind'], code: string, name: string, extra: Partial<CatalogItem> = {}): CatalogItem => ({
    id: `${kind}-${code}`,
    kind,
    code,
    name,
    sortOrder: 0,
    isActive: true,
    ...extra,
  });
  return [
    item('letter_type', 'finance', 'Tài chính – thuế', { defaultDueDays: 5 }),
    item('letter_type', 'quick', 'Thông báo', { sortOrder: 5, workflowId: 'wf-none', outgoingWorkflowId: 'wf-out-none' }),
    item('letter_type', 'old', 'Đã bỏ', { isActive: false, sortOrder: 9 }),
    item('urgency', 'normal', 'Thường'),
    item('urgency', 'urgent', 'Khẩn', { highlight: true, sortOrder: 1 }),
    item('confidentiality', 'normal', 'Thường'),
    item('confidentiality', 'confidential', 'Mật', { restricted: true, sortOrder: 1 }),
  ];
}

function fakeStore() {
  const letters = new Map<string, LetterRecord>();
  const steps: (StepRecord & { letterId: string })[] = [];
  const assignments: AssignmentRecord[] = [];
  const attachments: AttachmentRecord[] = [];
  const comments: (CommentRecord & { letterId: string })[] = [];
  const history = new Map<string, HistoryRecord[]>();
  const outbox: OutboxEvent[] = [];
  const audits: { userId: string; kind: string; summary: string; details?: Record<string, unknown> }[] = [];
  const counters = new Map<string, number>();
  let catalog = catalogSeed();
  const workflows: Workflow[] = [
    { id: 'wf-in', name: 'Xem xét công văn đến', direction: 'incoming', isActive: true, isDefault: true, steps: INCOMING_STEPS, updatedAt: TODAY },
    { id: 'wf-none', name: 'Không cần duyệt', direction: 'incoming', isActive: true, isDefault: false, steps: [INCOMING_STEPS[0]], updatedAt: TODAY },
    { id: 'wf-out', name: 'Duyệt công văn đi', direction: 'outgoing', isActive: true, isDefault: true, steps: OUTGOING_STEPS, updatedAt: TODAY },
    { id: 'wf-out-none', name: 'Ban hành ngay', direction: 'outgoing', isActive: true, isDefault: false, steps: [OUTGOING_STEPS[0]], updatedAt: TODAY },
  ];
  let settings: CorrespondenceSettings = DEFAULT_CORRESPONDENCE_SETTINGS;
  const register = (id: string, direction: Register['direction'], name: string, numberFormat: string, extra: Partial<Register> = {}): Register => ({
    id,
    direction,
    name,
    numberFormat,
    confidential: false,
    letterTypes: [],
    isDefault: true,
    isActive: true,
    sortOrder: 0,
    issuedThisYear: 0,
    inUse: false,
    ...extra,
  });
  const registers: Register[] = [
    register('reg-in', 'incoming', 'Sổ công văn đến', '{so}/CVĐ'),
    register('reg-out', 'outgoing', 'Sổ công văn đi', '{so}/CV'),
  ];
  const registerName = (registerId?: string) => registers.find((item) => item.id === registerId)?.name;
  let sequence = 0;
  const id = (prefix: string) => `${prefix}-${++sequence}`;
  const next = (kind: string, year: number) => {
    const value = (counters.get(`${kind}:${year}`) ?? 0) + 1;
    counters.set(`${kind}:${year}`, value);
    return value;
  };
  const stepsOf = (letterId: string) => steps.filter((step) => step.letterId === letterId).sort((a, b) => a.seq - b.seq);
  const assignmentsOf = (letterId: string) => assignments.filter((item) => item.letterId === letterId);
  const commentsOf = (letterId: string) => comments.filter((item) => item.letterId === letterId);
  const mentionsOf = (letterId: string) => [...new Set(commentsOf(letterId).flatMap((item) => item.mentionedUserIds))];
  const patchAssignment = (assignmentId: string, patch: Partial<AssignmentRecord>) => {
    const index = assignments.findIndex((item) => item.id === assignmentId);
    assignments[index] = { ...assignments[index], ...patch };
  };

  const transaction = (letterId: string): LetterTransaction => ({
    get letter() {
      return letters.get(letterId) as LetterRecord;
    },
    get steps() {
      return stepsOf(letterId);
    },
    get assignments() {
      return assignmentsOf(letterId);
    },
    get mentionedUserIds() {
      return mentionsOf(letterId);
    },
    update: async (patch) => {
      const merged = { ...(letters.get(letterId) as LetterRecord), ...patch };
      const updated = { ...merged, registerName: registerName(merged.registerId) };
      letters.set(letterId, updated);
      return updated;
    },
    nextNumber: async (kind, year) => next(kind, year),
    nextRegisterNumber: async (registerId, year) => next(`register:${registerId}`, year),
    replaceSteps: async (definitions) => {
      for (let index = steps.length - 1; index >= 0; index -= 1) if (steps[index].letterId === letterId) steps.splice(index, 1);
      definitions.forEach((step, index) =>
        steps.push({
          id: id('step'),
          letterId,
          seq: index + 1,
          name: step.name,
          kind: step.type ?? 'approve',
          approver: (step.type ?? 'approve') === 'process' ? undefined : step.approver,
          directs: step.directs,
          mode: step.mode,
          units: (step.type ?? 'approve') === 'process' ? step.units : undefined,
          lockUnits: (step.type ?? 'approve') === 'process' ? step.lockUnits : undefined,
          rejectTo: step.rejectTo,
          status: 'waiting',
          assigneeUserIds: [],
        }),
      );
    },
    updateStep: async (stepId, update) => {
      const index = steps.findIndex((step) => step.id === stepId);
      const current = steps[index];
      steps[index] = {
        ...current,
        ...(update.status !== undefined ? { status: update.status } : {}),
        ...(update.chosenUserId !== undefined ? { chosenUserId: update.chosenUserId ?? undefined } : {}),
        ...(update.assigneeUserIds !== undefined ? { assigneeUserIds: update.assigneeUserIds } : {}),
        ...(update.requiredUserIds !== undefined ? { requiredUserIds: update.requiredUserIds } : {}),
        ...(update.approvedBy !== undefined ? { approvedBy: update.approvedBy } : {}),
        ...(update.actedBy !== undefined ? { actedBy: update.actedBy ?? undefined, actedAt: update.actedBy ? TODAY : undefined } : {}),
        ...(update.decision !== undefined ? { decision: update.decision ?? undefined } : {}),
        ...(update.note !== undefined ? { note: update.note ?? undefined } : {}),
      };
    },
    assign: async (units) => {
      for (const unit of units) {
        const existing = assignments.find((item) => item.letterId === letterId && item.unitId === unit.unitId);
        if (existing) {
          patchAssignment(existing.id, { status: 'pending', submittedAt: undefined, handlerUserId: unit.handlerUserId, role: unit.role ?? 'lead' });
        } else {
          assignments.push({
            id: id('assignment'),
            letterId,
            unitId: unit.unitId,
            unitName: unit.unitName,
            role: unit.role ?? 'lead',
            round: 1,
            status: 'pending',
            handlerUserId: unit.handlerUserId,
          });
        }
      }
    },
    removeAssignments: async (ids) => {
      for (const assignmentId of ids) assignments.splice(assignments.findIndex((item) => item.id === assignmentId), 1);
    },
    setHandler: async (assignmentId, handlerUserId) => patchAssignment(assignmentId, { handlerUserId: handlerUserId ?? undefined }),
    submitAssignment: async (assignmentId, input) =>
      patchAssignment(assignmentId, { status: 'submitted', responseNote: input.note, submittedBy: input.userId, submittedAt: TODAY }),
    reopenAssignments: async (ids, reason) => {
      for (const assignmentId of ids) {
        const current = assignments.find((item) => item.id === assignmentId) as AssignmentRecord;
        patchAssignment(assignmentId, { status: 'pending', round: current.round + 1, revisionReason: reason, submittedAt: undefined });
      }
    },
    addAttachment: async (input) => {
      const created: AttachmentRecord = { ...input, id: id('attachment'), letterId, versionNo: 1, createdAt: TODAY };
      attachments.push(created);
      return created;
    },
    setAttachmentVersion: async (attachmentId, input) => {
      const index = attachments.findIndex((item) => item.id === attachmentId);
      attachments[index] = { ...attachments[index], ...input, sizeBytes: undefined };
    },
    removeAttachment: async (attachmentId) => {
      attachments.splice(attachments.findIndex((item) => item.id === attachmentId), 1);
    },
    addComment: async (input) => {
      const created = { ...input, id: id('comment'), letterId, at: TODAY };
      comments.push(created);
      return created;
    },
    history: async (entry) => {
      history.set(letterId, [...(history.get(letterId) ?? []), { ...entry, id: id('history'), at: new Date().toISOString() }]);
    },
    outbox: async (event) => {
      outbox.push(event);
    },
  });

  const store: CorrespondenceStore = {
    tablesReady: async () => true,
    settings: async () => settings,
    saveSettings: async (_tenant, _user, value) => {
      settings = value;
    },
    recordAudit: async (_tenant, entry) => {
      audits.push({ ...entry });
    },
    catalog: async () =>
      catalog.map((item) => ({
        ...item,
        inUse: [...letters.values()].some((letter) =>
          item.kind === 'letter_type' ? letter.kind === item.code : item.kind === 'urgency' ? letter.urgency === item.code : letter.confidentiality === item.code,
        ),
      })),
    saveCatalogItem: async (_tenant, _user, itemId, input) => {
      const saved: CatalogItem = {
        id: itemId ?? id('catalog'),
        kind: input.kind,
        code: input.code,
        name: input.name,
        sortOrder: input.sortOrder,
        isActive: input.isActive,
        defaultDueDays: input.defaultDueDays ?? undefined,
        workflowId: input.workflowId ?? undefined,
        outgoingWorkflowId: input.outgoingWorkflowId ?? undefined,
        defaultUnitIds: input.defaultUnitIds,
        highlight: input.highlight,
        restricted: input.restricted,
        abbreviation: input.abbreviation ?? undefined,
        numberFormat: input.numberFormat ?? undefined,
      };
      catalog = [...catalog.filter((item) => item.id !== saved.id), saved];
      return saved;
    },
    deleteCatalogItem: async () => false,
    workflows: async () => workflows,
    saveWorkflow: async (_tenant, _user, workflowId, input) => {
      if (input.isDefault) {
        workflows.forEach((item, index) => {
          if (item.direction === input.direction) workflows[index] = { ...item, isDefault: false };
        });
      }
      const saved: Workflow = {
        ...input,
        id: workflowId ?? id('wf'),
        description: input.description ?? undefined,
        startName: input.startName ?? undefined,
        endName: input.endName ?? undefined,
        conditions: input.conditions ?? undefined,
        endActor: input.endActor ?? undefined,
        updatedAt: TODAY,
      };
      const index = workflows.findIndex((item) => item.id === saved.id);
      if (index >= 0) workflows[index] = saved;
      else workflows.push(saved);
      return saved;
    },
    deleteWorkflow: async (_tenant, workflowId) => {
      const types = catalog.filter((item) => item.workflowId === workflowId || item.outgoingWorkflowId === workflowId).map((item) => item.name);
      const used = [...letters.values()].filter((letter) => !letter.deletedAt && (letter.workflowId === workflowId || letter.chosenWorkflowId === workflowId));
      if (types.length > 0 || used.length > 0) return { deleted: false, types, letters: used.map((letter) => letter.incomingNo), letterCount: used.length };
      const index = workflows.findIndex((item) => item.id === workflowId);
      if (index >= 0) workflows.splice(index, 1);
      return { deleted: index >= 0, types: [], letters: [], letterCount: 0 };
    },
    registers: async () => registers,
    saveRegister: async (_tenant, _user, registerId, input) => {
      if (input.isDefault) registers.forEach((item, index) => {
        if (item.direction === input.direction && item.id !== registerId) registers[index] = { ...item, isDefault: false };
      });
      const saved = register(registerId ?? id('register'), input.direction, input.name, input.numberFormat, { ...input });
      const index = registers.findIndex((item) => item.id === saved.id);
      if (index >= 0) registers[index] = saved;
      else registers.push(saved);
      return saved;
    },
    deleteRegister: async () => false,
    createLetter: async (_tenant, input, numbering, after) => {
      const year = Number(input.receivedOn.slice(0, 4));
      const inRegister = 'registerId' in numbering ? numbering.registerId : undefined;
      const seq = inRegister ? next(`register:${inRegister}`, year) : next('draft', year);
      const letter: LetterRecord = {
        ...input,
        id: id('letter'),
        year,
        seq,
        incomingNo: 'registerId' in numbering ? numbering.format(seq) : formatSequenceNo(seq, numbering.suffix),
        registerId: inRegister,
        registerName: registerName(inRegister),
        createdAt: TODAY,
        updatedAt: TODAY,
      };
      letters.set(letter.id, letter);
      await after(transaction(letter.id));
      return letters.get(letter.id) as LetterRecord;
    },
    withLetter: async (_tenant, letterId, work) => {
      if (!letters.has(letterId) || letters.get(letterId)?.deletedAt) throw new LetterNotFoundError();
      // Lỗi giữa chừng không để lại thay đổi, như rollback.
      const snapshot = {
        letters: new Map(letters),
        steps: steps.map((step) => ({ ...step })),
        assignments: [...assignments],
        attachments: [...attachments],
        comments: [...comments],
        outbox: outbox.length,
      };
      try {
        return await work(transaction(letterId));
      } catch (error) {
        letters.clear();
        snapshot.letters.forEach((value, key) => letters.set(key, value));
        steps.splice(0, steps.length, ...snapshot.steps);
        assignments.splice(0, assignments.length, ...snapshot.assignments);
        attachments.splice(0, attachments.length, ...snapshot.attachments);
        comments.splice(0, comments.length, ...snapshot.comments);
        outbox.splice(snapshot.outbox);
        throw error;
      }
    },
    findLetter: async (_tenant, letterId) => (letters.get(letterId)?.deletedAt ? undefined : letters.get(letterId)),
    listLetters: async (_tenant, filter) =>
      [...letters.values()]
        .filter((letter) => !letter.deletedAt)
        .filter((letter) => !filter.direction || letter.direction === filter.direction)
        .filter((letter) => !filter.stages || filter.stages.includes(letter.stage))
        .filter((letter) => !filter.year || letter.year === filter.year)
        .filter((letter) => !filter.registerId || letter.registerId === filter.registerId)
        .filter((letter) => (!filter.fromDate || letter.receivedOn >= filter.fromDate) && (!filter.toDate || letter.receivedOn <= filter.toDate))
        .filter((letter) => !filter.kind || letter.kind === filter.kind)
        .map((letter) => ({ ...letter, steps: stepsOf(letter.id), assignments: assignmentsOf(letter.id), mentionedUserIds: mentionsOf(letter.id) })),
    countArchived: async () =>
      [...letters.values()].filter((letter) => !letter.deletedAt && (letter.stage === 'archived' || letter.stage === 'revoking')).length,
    steps: async (_tenant, letterId) => stepsOf(letterId),
    assignments: async (_tenant, letterId) => assignmentsOf(letterId),
    attachments: async (_tenant, letterId) => attachments.filter((item) => item.letterId === letterId),
    findAttachment: async (_tenant, attachmentId) => attachments.find((item) => item.id === attachmentId),
    attachmentsOf: async (_tenant, letterIds) =>
      attachments
        .filter((item) => letterIds.includes(item.letterId))
        .map((item) => ({ ...item, unitName: assignments.find((assignment) => assignment.id === item.assignmentId)?.unitName })),
    completeAttachment: async (_tenant, attachmentId, sizeBytes) => {
      const index = attachments.findIndex((item) => item.id === attachmentId);
      attachments[index] = { ...attachments[index], sizeBytes };
    },
    comments: async (_tenant, letterId) => commentsOf(letterId),
    history: async (_tenant, letterId) => history.get(letterId) ?? [],
    userNames: async () =>
      new Map([
        ['u-leader', 'Nguyễn Văn An'],
        ['u-leader-2', 'Trần Minh Châu'],
        ['u-clerk', 'Lê Thu Hà'],
        ['u-fin-head', 'KTT'],
        ['u-legal-head', 'TP Pháp chế'],
        ['u-accountant', 'Kế toán'],
        ['u-lawyer', 'Pháp chế'],
      ]),
    people: async () =>
      ['u-leader', 'u-leader-2', 'u-clerk', 'u-fin-head', 'u-legal-head', 'u-accountant', 'u-lawyer', 'u-outsider'].map((userId) => ({ userId, name: userId })),
    leaders: async () => [
      { userId: 'u-leader', name: 'Nguyễn Văn An' },
      { userId: 'u-leader-2', name: 'Trần Minh Châu' },
    ],
  };
  return {
    store,
    letters,
    steps,
    assignments,
    workflows,
    outbox,
    audits,
    history,
    setSettings: (value: Partial<CorrespondenceSettings>) => {
      settings = { ...settings, ...value };
    },
  };
}

function fakeFiles() {
  const created: Parameters<FileStore['create']>[1][] = [];
  const versions: { documentId: string; fileName: string }[] = [];
  const trashed: string[] = [];
  const folderUpdates: { folderId: string; docNumber?: string }[] = [];
  const state = { missingFolder: false };
  const files: FileStore = {
    create: async (_tenant, input) => {
      if (input.folderId && state.missingFolder) {
        state.missingFolder = false;
        throw new FileStoreMissingError();
      }
      created.push(input);
      return {
        folderId: input.folderId ?? `folder-${created.length}`,
        documentId: `doc-${created.length}`,
        versionId: `version-${created.length}`,
        uploadUrl: `https://files.example/${created.length}`,
        expiresInSeconds: 300,
      };
    },
    addVersion: async (_tenant, documentId, input) => {
      versions.push({ documentId, fileName: input.fileName });
      return { versionId: `${documentId}-v${versions.length + 1}`, versionNo: versions.length + 1, uploadUrl: 'https://files.example/v', expiresInSeconds: 300 };
    },
    complete: async () => undefined,
    download: async (_tenant, documentId) => ({
      downloadUrl: `https://files.example/download/${documentId}`,
      expiresInSeconds: 300,
      fileName: 'scan.pdf',
      contentType: 'application/pdf',
    }),
    trash: async (_tenant, documentId) => {
      trashed.push(documentId);
    },
    updateFolder: async (_tenant, folderId, input) => {
      folderUpdates.push({ folderId, docNumber: input.docNumber });
    },
  };
  return { files, created, versions, trashed, folderUpdates, state };
}

function setup() {
  const fake = fakeStore();
  const files = fakeFiles();
  const service = new CorrespondenceService(fake.store, files.files, { snapshot: async () => organization }, () => TODAY);
  return { ...fake, ...files, service };
}

const intake = {
  senderOrg: 'Sở Tài chính TP. Đà Nẵng',
  senderRef: '1234/STC-QLNS',
  subject: 'Yêu cầu giải trình số liệu quyết toán thuế TNDN năm 2025',
  kind: 'finance',
};

/** Tiếp nhận rồi giao Kế toán (cả phòng) và Pháp chế (người xử lý: chuyên viên). */
async function dispatched(service: CorrespondenceService, extra: { confidentiality?: string } = {}) {
  const letter = await service.create(clerk, { ...intake, ...extra });
  return service.dispatch(clerk, letter.id, {
    kind: 'finance',
    urgency: 'urgent',
    confidentiality: extra.confidentiality,
    units: [{ unitId: 'unit-finance' }, { unitId: 'unit-legal', handlerUserId: 'u-lawyer' }],
    note: 'Hai phòng phối hợp soạn văn bản giải trình.',
  });
}

/** Hai phòng đã gửi kết quả: đang ở bước "Trưởng phòng kiểm tra". */
async function reviewing(service: CorrespondenceService) {
  const letter = await dispatched(service);
  const [finance, legal] = letter.assignments;
  await service.respond(accountant, letter.id, finance.id, { note: 'Đã đối chiếu số liệu.' });
  return service.respond(lawyer, letter.id, legal.id, { note: 'Đã rà soát căn cứ pháp lý.' });
}

/** Công văn đi do kế toán soạn, đã gửi văn thư kiểm tra. */
async function outgoingChecking(service: CorrespondenceService) {
  const letter = await service.createOutgoing(accountant, { subject: 'Giải trình số liệu quyết toán', recipient: 'Sở Tài chính', kind: 'finance' });
  return service.sendToClerk(accountant, letter.id, {});
}

describe('Công văn đến – tiếp nhận, giao phòng ban', () => {
  it('cấp số đến, hạn theo loại văn bản; thanh tiến trình vẽ theo quy trình sẽ áp dụng', async () => {
    const { service } = setup();
    const letter = await service.create(clerk, intake);
    expect(letter).toMatchObject({ direction: 'incoming', incomingNo: '01/CVĐ', displayNo: '01/CVĐ', stage: 'received', dueOn: '2026-11-17' });
    expect(letter.workflowName).toBe('Xem xét công văn đến');
    expect(letter.flow.map((node) => [node.label, node.state, node.approval])).toEqual([
      ['Văn thư tiếp nhận', 'current', false],
      ['Phòng ban xử lý', 'todo', false],
      ['Trưởng phòng kiểm tra', 'todo', true],
      ['Lãnh đạo xem xét', 'todo', true],
      ['Văn thư hoàn tất, lưu trữ', 'todo', false],
    ]);
    expect(letter.flow[2].people).toBe('Trưởng phòng ban xử lý');
    expect(letter.flow[3].people).toBe('Lãnh đạo được chọn khi trình');
    expect(letter.actions).toMatchObject({ dispatch: true, cancel: true, edit: true, approve: false });
    await expect(service.create(leader, intake)).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    await expect(service.create(clerk, { ...intake, kind: 'old' })).rejects.toThrow('đã ngừng dùng');
  });

  it('đơn vị cha không mang nhân sự của phòng con: giao "Công ty" không có ai nhận, người phòng con không xử lý thay', async () => {
    const { service } = setup();
    const letter = await service.create(clerk, intake);
    await expect(service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-company' }] })).rejects.toThrow(
      'Công ty chưa có nhân sự nào trong sơ đồ tổ chức để nhận công văn.',
    );
    await expect(service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-company', handlerUserId: 'u-accountant' }] })).rejects.toThrow(
      'Người xử lý được chọn không thuộc Công ty.',
    );
    const directory = await service.directory(clerk);
    expect(directory.units.find((unit) => unit.id === 'unit-company')?.members).toEqual([]);
    expect(directory.units.find((unit) => unit.id === 'unit-finance')?.members.map((member) => member.userId)).toEqual(['u-fin-head', 'u-accountant']);
  });

  it('giao phòng ban: cả phòng cùng nhận hoặc một người xử lý; báo đúng người', async () => {
    const { service, outbox } = setup();
    const letter = await dispatched(service);
    expect(letter).toMatchObject({ stage: 'processing', urgencyHighlight: true, assignmentsTotal: 2 });
    expect(letter.assignments.map((item) => [item.unitName, item.handlerName])).toEqual([
      ['Phòng Kế toán', undefined],
      ['Phòng Pháp chế', 'Pháp chế'],
    ]);
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.assigned });
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(['u-fin-head', 'u-accountant', 'u-lawyer']);
    expect(letter.flow.find((node) => node.state === 'current')).toMatchObject({ label: 'Phòng ban xử lý', people: 'Phòng Kế toán, Phòng Pháp chế (Pháp chế)' });
    expect(letter.flow[2].people).toBe('KTT, TP Pháp chế');
    await expect(service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-finance' }] })).rejects.toBeInstanceOf(
      LetterStageConflictError,
    );
  });

  it('cấu hình "phải chọn người xử lý" bắt văn thư chọn một người cho mỗi phòng, người đó phải thuộc phòng', async () => {
    const { service, setSettings } = setup();
    setSettings({ dispatchMode: 'handler' });
    const letter = await service.create(clerk, intake);
    await expect(service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-finance' }] })).rejects.toThrow(
      'Chọn người xử lý cho Phòng Kế toán',
    );
    await expect(
      service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-finance', handlerUserId: 'u-lawyer' }] }),
    ).rejects.toThrow('không thuộc Phòng Kế toán');
    await expect(service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-empty' }] })).rejects.toThrow(
      'Chọn người xử lý',
    );
    const done = await service.dispatch(clerk, letter.id, {
      kind: 'finance',
      urgency: 'normal',
      units: [{ unitId: 'unit-finance', handlerUserId: 'u-accountant' }],
    });
    expect(done.assignments[0]).toMatchObject({ handlerUserId: 'u-accountant' });
  });

  it('người xử lý được phân công thì chỉ người đó (hay trưởng phòng, văn thư) gửi kết quả; trưởng phòng đổi được người', async () => {
    const { service, outbox } = setup();
    const letter = await dispatched(service);
    const [finance, legal] = letter.assignments;
    await expect(service.respond(legalHead, letter.id, finance.id, { note: 'x' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    await expect(service.respond(outsider, letter.id, finance.id, { note: 'x' })).rejects.toBeInstanceOf(LetterNotFoundError);
    const reassigned = await service.assignHandler(legalHead, letter.id, legal.id, { handlerUserId: 'u-legal-head' });
    expect(reassigned.assignments[1].handlerName).toBe('TP Pháp chế');
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.handlerAssigned });
    await expect(service.respond(lawyer, letter.id, legal.id, { note: 'x' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    await expect(service.assignHandler(financeHead, letter.id, finance.id, { handlerUserId: 'u-lawyer' })).rejects.toThrow('không thuộc Phòng Kế toán');
  });

  it('đủ kết quả các phòng thì sang bước duyệt đầu: trưởng các phòng xử lý', async () => {
    const { service, outbox } = setup();
    const letter = await reviewing(service);
    expect(letter).toMatchObject({ stage: 'reviewing', currentStepName: 'Trưởng phòng kiểm tra', assignmentsDone: 2 });
    expect(letter.currentAssigneeNames).toEqual(['KTT', 'TP Pháp chế']);
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.stepAssigned });
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(['u-fin-head', 'u-legal-head']);
    expect(letter.flow.map((node) => node.state)).toEqual(['done', 'done', 'current', 'todo', 'todo']);
  });

  it('phòng ban trả về văn thư khi không thuộc phòng mình; văn thư giao lại', async () => {
    const { service } = setup();
    const letter = await dispatched(service);
    const back = await service.returnLetter(lawyer, letter.id, { target: 'clerk', reason: 'Không thuộc phạm vi pháp chế.' });
    expect(back.stage).toBe('received');
    const again = await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-finance' }] });
    expect(again.assignments.map((item) => item.unitName)).toEqual(['Phòng Kế toán']);
  });

  it('loại văn bản gắn quy trình không có bước duyệt: xử lý xong là chờ văn thư hoàn tất', async () => {
    const { service, outbox } = setup();
    const letter = await service.create(clerk, { ...intake, kind: 'quick' });
    expect(letter.flow.map((node) => node.label)).toEqual(['Văn thư tiếp nhận', 'Phòng ban xử lý', 'Văn thư hoàn tất, lưu trữ']);
    const done = await service.dispatch(clerk, letter.id, { kind: 'quick', urgency: 'normal', units: [{ unitId: 'unit-finance' }] });
    const closed = await service.respond(accountant, letter.id, done.assignments[0].id, { note: 'Đã nắm.' });
    expect(closed.stage).toBe('closing');
    expect(outbox.at(-1)).toMatchObject({
      type: CORRESPONDENCE_EVENTS.approved,
      payload: { notifyPermissions: ['correspondence.letter.archive'] },
    });
  });
});

describe('Công văn đến – duyệt, không đạt, hoàn tất', () => {
  it('đạt thì sang bước sau; bước để người duyệt chọn lãnh đạo thì phải chọn đúng nhóm', async () => {
    const { service } = setup();
    const letter = await reviewing(service);
    expect(await service.stepChoice(financeHead, letter.id)).toMatchObject({
      stepName: 'Lãnh đạo xem xét',
      candidates: [expect.objectContaining({ userId: 'u-leader' }), expect.objectContaining({ userId: 'u-leader-2' })],
    });
    await expect(service.approve(financeHead, letter.id, {})).rejects.toThrow('Chọn người cho bước "Lãnh đạo xem xét".');
    await expect(service.approve(financeHead, letter.id, { nextAssigneeUserId: 'u-accountant' })).rejects.toBeInstanceOf(
      CorrespondenceValidationError,
    );
    await expect(service.approve(lawyer, letter.id, { nextAssigneeUserId: 'u-leader' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    const next = await service.approve(financeHead, letter.id, { nextAssigneeUserId: 'u-leader', note: 'Số liệu khớp.' });
    expect(next).toMatchObject({ stage: 'reviewing', currentStepName: 'Lãnh đạo xem xét', currentAssigneeNames: ['Nguyễn Văn An'] });
    expect(next.flow[2]).toMatchObject({ state: 'done', people: 'KTT' });
    expect(next.flow[3]).toMatchObject({ state: 'current', people: 'Nguyễn Văn An' });
  });

  it('không đạt mặc định trả về bước trước, có lý do; bước trước duyệt lại thì không phải chọn lại lãnh đạo', async () => {
    const { service, outbox } = setup();
    const letter = await reviewing(service);
    await service.approve(financeHead, letter.id, { nextAssigneeUserId: 'u-leader' });
    const before = await service.detail(leader, letter.id);
    expect(before.actions).toMatchObject({ approve: true, defaultReturnTarget: 'previous-step', returnTargets: ['previous-step', 'handlers', 'clerk'] });
    await expect(service.returnLetter(leader, letter.id, { target: 'previous-step', reason: '' })).rejects.toThrow('Lý do không được để trống.');
    const back = await service.returnLetter(leader, letter.id, { target: 'previous-step', reason: 'Bổ sung bảng đối chiếu.' });
    expect(back).toMatchObject({ stage: 'reviewing', currentStepName: 'Trưởng phòng kiểm tra' });
    expect(back.steps[2]).toMatchObject({ status: 'waiting', decision: 'returned', note: 'Bổ sung bảng đối chiếu.' });
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.returned, payload: { reason: 'Bổ sung bảng đối chiếu.' } });
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(['u-fin-head', 'u-legal-head']);
    // Người trả lại vẫn xem được công văn.
    await expect(service.detail(leader, letter.id)).resolves.toBeDefined();
    const again = await service.approve(legalHead, letter.id, {});
    expect(again.currentAssigneeNames).toEqual(['Nguyễn Văn An']);
  });

  it('không đạt ở bước duyệt đầu trả về phòng ban xử lý; chỉ phòng được chọn phải làm lại', async () => {
    const { service } = setup();
    const letter = await reviewing(service);
    const legal = letter.assignments[1];
    const back = await service.returnLetter(financeHead, letter.id, {
      target: 'handlers',
      reason: 'Thiếu căn cứ pháp lý.',
      assignmentIds: [legal.id],
    });
    expect(back).toMatchObject({ stage: 'processing', assignmentsDone: 1 });
    expect(back.assignments[1]).toMatchObject({ status: 'pending', round: 2, revisionReason: 'Thiếu căn cứ pháp lý.' });
    // Bước phòng ban xử lý chạy lại; các bước duyệt sau nó chờ phòng ban gửi lại kết quả.
    expect(back.steps.map((step) => [step.type, step.status])).toEqual([
      ['process', 'active'],
      ['approve', 'waiting'],
      ['approve', 'waiting'],
    ]);
    const resent = await service.respond(lawyer, letter.id, legal.id, { note: 'Đã bổ sung.' });
    expect(resent).toMatchObject({ stage: 'reviewing', currentStepName: 'Trưởng phòng kiểm tra' });
  });

  it('duyệt xong thì văn thư hoàn tất, cấp số hồ sơ, ghi lên thư mục hồ sơ', async () => {
    const { service, outbox, folderUpdates } = setup();
    const letter = await reviewing(service);
    await service.createAttachment(clerk, letter.id, { kind: 'incoming', fileName: 'scan.pdf', contentType: 'application/pdf', sizeBytes: 10 });
    await service.approve(financeHead, letter.id, { nextAssigneeUserId: 'u-leader' });
    const closing = await service.approve(leader, letter.id, { note: 'Đồng ý.' });
    expect(closing.stage).toBe('closing');
    expect(outbox.at(-1)).toMatchObject({
      type: CORRESPONDENCE_EVENTS.approved,
      payload: { recipientUserIds: ['u-clerk'], notifyPermissions: ['correspondence.letter.archive'] },
    });
    expect(closing.actions.returnTargets).toEqual([]);
    expect((await service.detail(clerk, letter.id)).actions.returnTargets).toEqual(['previous-step', 'handlers']);
    const archived = await service.complete(clerk, letter.id, { note: 'Đã gửi văn bản giải trình.' });
    expect(archived).toMatchObject({ stage: 'archived', archiveCode: 'HS-2026-0001', completionNote: 'Đã gửi văn bản giải trình.' });
    expect(archived.flow.every((node) => node.state === 'done')).toBe(true);
    expect(archived.flow.at(-1)).toMatchObject({ label: 'Văn thư hoàn tất, lưu trữ', people: 'Lê Thu Hà · Hồ sơ HS-2026-0001' });
    expect(folderUpdates).toEqual([{ folderId: 'folder-1', docNumber: 'HS-2026-0001' }]);
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.completed });
  });
});

describe('Công văn đi', () => {
  it('phòng ban soạn: số dự thảo, phòng soạn theo sơ đồ tổ chức, quy trình cấu hình hiện sẵn trên thanh tiến trình', async () => {
    const { service } = setup();
    const draft = await service.createOutgoing(accountant, { subject: 'Giải trình', recipient: 'Sở Tài chính', kind: 'finance' });
    expect(draft).toMatchObject({
      direction: 'outgoing',
      stage: 'drafting',
      displayNo: '1/DT',
      authorUnitName: 'Phòng Kế toán',
      senderOrg: 'Phòng Kế toán',
      recipient: 'Sở Tài chính',
    });
    expect(draft.flow.map((node) => [node.label, node.state, node.people])).toEqual([
      ['Phòng ban soạn thảo', 'current', 'Kế toán · Phòng Kế toán'],
      ['Văn thư kiểm tra', 'todo', undefined],
      ['Trưởng phòng soạn thảo duyệt', 'todo', 'KTT'],
      ['Lãnh đạo duyệt ban hành', 'todo', 'Nguyễn Văn An'],
      ['Văn thư ban hành, lưu trữ', 'todo', undefined],
    ]);
    expect(draft.actions).toMatchObject({ sendToClerk: true, edit: true, cancel: true });
    await expect(service.createOutgoing(lawyer, { subject: 'x', recipient: 'y' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    // Mặc định phòng của người soạn; chọn lại được phòng khác có trong sơ đồ tổ chức.
    const forLegal = await service.createOutgoing(accountant, { subject: 'x', recipient: 'y', authorUnitId: 'unit-legal' });
    expect(forLegal).toMatchObject({ authorUnitName: 'Phòng Pháp chế' });
    await expect(service.createOutgoing(accountant, { subject: 'x', recipient: 'y', authorUnitId: 'unit-gone' })).rejects.toThrow(
      'Phòng ban soạn thảo không còn trong sơ đồ tổ chức.',
    );
    // Cùng phòng soạn thì xem được; phòng khác thì không.
    await expect(service.detail(financeHead, draft.id)).resolves.toBeDefined();
    await expect(service.detail(lawyer, draft.id)).rejects.toBeInstanceOf(LetterNotFoundError);
  });

  it('gửi văn thư kiểm tra, văn thư trả lại người soạn, gửi lại, trình duyệt theo quy trình', async () => {
    const { service, outbox } = setup();
    const checking = await outgoingChecking(service);
    expect(checking.stage).toBe('checking');
    expect(outbox.at(-1)).toMatchObject({
      type: CORRESPONDENCE_EVENTS.sentToClerk,
      payload: { notifyPermissions: ['correspondence.letter.register'] },
    });
    const clerkView = await service.detail(clerk, checking.id);
    expect(clerkView.actions).toMatchObject({ submit: true, returnTargets: ['handlers'], defaultReturnTarget: 'handlers' });
    const back = await service.returnLetter(clerk, checking.id, { target: 'handlers', reason: 'Sai thể thức trình bày.' });
    expect(back.stage).toBe('drafting');
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(['u-accountant']);
    await service.sendToClerk(accountant, checking.id, { note: 'Đã sửa thể thức.' });
    const submitted = await service.submit(clerk, checking.id, {});
    expect(submitted).toMatchObject({ stage: 'reviewing', currentStepName: 'Trưởng phòng soạn thảo duyệt', currentAssigneeNames: ['KTT'] });
    const signed = await service.approve(financeHead, checking.id, {});
    expect(signed.currentAssigneeNames).toEqual(['Nguyễn Văn An']);
  });

  it('bước có cấu hình "không đạt về người soạn" thì mặc định trả người soạn; về bước trước thì văn thư kiểm tra lại', async () => {
    const { service } = setup();
    const checking = await outgoingChecking(service);
    await service.submit(clerk, checking.id, {});
    const firstStep = await service.detail(financeHead, checking.id);
    expect(firstStep.actions.defaultReturnTarget).toBe('previous-step');
    const toClerk = await service.returnLetter(financeHead, checking.id, { target: 'previous-step', reason: 'Văn thư soát lại số liệu.' });
    expect(toClerk.stage).toBe('checking');
    await service.submit(clerk, checking.id, {});
    await service.approve(financeHead, checking.id, {});
    const atLeader = await service.detail(leader, checking.id);
    expect(atLeader.actions.defaultReturnTarget).toBe('handlers');
    const toAuthor = await service.returnLetter(leader, checking.id, { target: 'handlers', reason: 'Viết lại đoạn kết.' });
    expect(toAuthor.stage).toBe('drafting');
  });

  it('duyệt xong văn thư đánh số đi, ban hành, lưu trữ và theo dõi tình trạng gửi', async () => {
    const { service, outbox } = setup();
    const checking = await outgoingChecking(service);
    await service.submit(clerk, checking.id, {});
    await service.approve(financeHead, checking.id, {});
    const ready = await service.approve(leader, checking.id, {});
    expect(ready.stage).toBe('publishing');
    expect(outbox.at(-1)).toMatchObject({ payload: { notifyPermissions: ['correspondence.letter.publish'], recipientUserIds: ['u-accountant'] } });
    await expect(service.publish(accountant, checking.id, { recipient: 'Sở Tài chính' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    const published = await service.publish(clerk, checking.id, { recipient: 'Sở Tài chính', deliveryMethod: 'Bưu điện' });
    expect(published).toMatchObject({
      stage: 'archived',
      outgoingNo: '01/CV',
      displayNo: '01/CV',
      deliveryStatus: 'sent',
      deliveryMethod: 'Bưu điện',
      archiveCode: 'HS-2026-0001',
    });
    expect(published.actions.updateDelivery).toBe(true);
    const delivered = await service.updateDelivery(clerk, checking.id, { status: 'received', deliveredOn: '2026-11-14' });
    expect(delivered).toMatchObject({ deliveryStatus: 'received', deliveredOn: '2026-11-14' });
  });

  it('quy trình đi không có bước duyệt: văn thư xác nhận là chờ ban hành', async () => {
    const { service } = setup();
    const draft = await service.createOutgoing(accountant, { subject: 'Thông báo nghỉ lễ', recipient: 'Toàn công ty', kind: 'quick' });
    await service.sendToClerk(accountant, draft.id, {});
    const ready = await service.submit(clerk, draft.id, {});
    expect(ready.stage).toBe('publishing');
  });

  it('trả lời công văn đến: gắn công văn liên quan, người soạn phải xem được công văn đến', async () => {
    const { service } = setup();
    const incoming = await dispatched(service);
    const reply = await service.createOutgoing(accountant, { subject: 'Trả lời', recipient: 'Sở Tài chính', relatedLetterId: incoming.id });
    expect(reply).toMatchObject({ relatedLetterId: incoming.id, relatedLetterNo: '01/CVĐ' });
    const other = await service.create(clerk, intake);
    await expect(service.createOutgoing(accountant, { subject: 'x', recipient: 'y', relatedLetterId: other.id })).rejects.toThrow(
      'không còn hay bạn không xem được',
    );
  });
});

describe('Trao đổi, huỷ, quyền xem', () => {
  it('nhắc tên trong trao đổi: người được nhắc nhận thông báo và xem được công văn', async () => {
    const { service, outbox } = setup();
    const letter = await dispatched(service);
    await expect(service.detail(outsider, letter.id)).rejects.toBeInstanceOf(LetterNotFoundError);
    const after = await service.comment(accountant, letter.id, {
      body: '@u-outsider xem giúp số liệu quý 3',
      mentionedUserIds: ['u-outsider', 'u-ghost', 'u-accountant'],
    });
    expect(after.comments).toHaveLength(1);
    expect(after.comments[0]).toMatchObject({ stepLabel: 'Phòng ban xử lý', mentions: [{ userId: 'u-outsider' }] });
    const mentioned = outbox.find((event) => event.type === CORRESPONDENCE_EVENTS.mentioned);
    expect(mentioned?.payload['recipientUserIds']).toEqual(['u-outsider']);
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.commented });
    await expect(service.detail(outsider, letter.id)).resolves.toMatchObject({ id: letter.id });
    await expect(service.comment(outsider, letter.id, { body: '' })).rejects.toThrow('Nội dung trao đổi không được để trống.');
  });

  it('công văn mật: quyền bình luận không mặc nhiên cho nhắc tên', async () => {
    const { service, outbox } = setup();
    const letter = await dispatched(service, { confidentiality: 'confidential' });
    const visible = { ...accountant, canReadConfidential: true };
    expect((await service.detail(visible, letter.id)).actions).toMatchObject({ comment: true, mention: false });
    await expect(service.comment(visible, letter.id, { body: 'Kiểm tra nội bộ' })).resolves.toMatchObject({ id: letter.id });
    const input = { body: 'Nhờ xem giúp', mentionedUserIds: ['u-outsider'] };
    const eventCount = outbox.length;
    await expect(service.comment(visible, letter.id, input)).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    expect(outbox).toHaveLength(eventCount);
    await expect(service.detail(outsider, letter.id)).rejects.toBeInstanceOf(LetterNotFoundError);
    await service.comment({ ...visible, canMentionConfidential: true }, letter.id, input);
    await expect(service.detail(outsider, letter.id)).resolves.toMatchObject({ id: letter.id });
  });

  it('huỷ công văn cần lý do; công văn đã huỷ không thao tác tiếp', async () => {
    const { service, outbox } = setup();
    const letter = await reviewing(service);
    await expect(service.cancel(financeHead, letter.id, { reason: 'x' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    const cancelled = await service.cancel(clerk, letter.id, { reason: 'Cơ quan gửi đã thu hồi.' });
    expect(cancelled).toMatchObject({ stage: 'cancelled', cancelReason: 'Cơ quan gửi đã thu hồi.' });
    expect(cancelled.steps.map((step) => step.status)).toEqual(['done', 'skipped', 'skipped']);
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(expect.arrayContaining(['u-accountant', 'u-lawyer', 'u-fin-head', 'u-legal-head']));
    expect(cancelled.actions).toMatchObject({ approve: false, cancel: false, comment: false, returnTargets: [] });
    await expect(service.approve(financeHead, letter.id, {})).rejects.toBeInstanceOf(LetterStageConflictError);
  });

  it('người soạn tự huỷ được dự thảo của mình khi đang soạn', async () => {
    const { service } = setup();
    const draft = await service.createOutgoing(accountant, { subject: 'Nháp', recipient: 'x' });
    await expect(service.cancel(financeHead, draft.id, { reason: 'x' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    await expect(service.cancel(accountant, draft.id, { reason: 'Soạn nhầm.' })).resolves.toMatchObject({ stage: 'cancelled' });
  });

  it('công văn mật chỉ người liên quan và người có quyền xem mật thấy', async () => {
    const { service } = setup();
    const letter = await dispatched(service, { confidentiality: 'confidential' });
    await expect(service.detail(actor('u-reader', { canReadAll: true }), letter.id)).rejects.toBeInstanceOf(LetterNotFoundError);
    await expect(service.detail(actor('u-secret', { canReadConfidential: true }), letter.id)).resolves.toBeDefined();
    await expect(service.detail(accountant, letter.id)).resolves.toBeDefined();
    expect((await service.list(actor('u-reader', { canReadAll: true }), { box: 'incoming' })).map((item) => item.id)).toEqual([]);
  });

  it('hộp "Việc của tôi" theo bước: văn thư, phòng ban, người duyệt', async () => {
    const { service } = setup();
    const letter = await reviewing(service);
    expect((await service.list(financeHead, { box: 'mine' })).map((item) => item.id)).toEqual([letter.id]);
    expect(await service.list(accountant, { box: 'mine' })).toEqual([]);
    const draft = await service.createOutgoing(accountant, { subject: 'Nháp', recipient: 'x' });
    expect((await service.list(accountant, { box: 'mine' })).map((item) => item.id)).toEqual([draft.id]);
    expect((await service.list(accountant, { box: 'outgoing' })).map((item) => item.id)).toEqual([draft.id]);
  });
});

describe('Huỷ công văn đã ban hành, xoá công văn đã huỷ', () => {
  /** Công văn đi kế toán soạn (có tệp dự thảo), duyệt qua trưởng phòng và lãnh đạo, văn thư đã ban hành. */
  async function published(service: CorrespondenceService) {
    const draft = await service.createOutgoing(accountant, { subject: 'Giải trình số liệu quyết toán', recipient: 'Sở Tài chính', kind: 'finance' });
    await service.createAttachment(accountant, draft.id, { kind: 'draft', fileName: 'du-thao.docx', contentType: 'application/msword', sizeBytes: 10 });
    await service.sendToClerk(accountant, draft.id, {});
    await service.submit(clerk, draft.id, {});
    await service.approve(financeHead, draft.id, {});
    await service.approve(leader, draft.id, {});
    return service.publish(clerk, draft.id, { recipient: 'Sở Tài chính' });
  }

  it('văn thư đề nghị thu hồi kèm lý do; người duyệt cuối theo cấu hình xác nhận, đồng ý thì công văn bị huỷ', async () => {
    const { service, outbox } = setup();
    const letter = await published(service);
    expect(letter.actions).toMatchObject({ requestRevoke: true, cancel: false });
    expect((await service.detail(accountant, letter.id)).actions.requestRevoke).toBe(false);
    await expect(service.requestRevoke(accountant, letter.id, { kind: 'recall', reason: 'x' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    await expect(service.requestRevoke(clerk, letter.id, { kind: 'recall', reason: '  ' })).rejects.toBeInstanceOf(CorrespondenceValidationError);
    await expect(service.requestRevoke(clerk, letter.id, { kind: 'burn' as never, reason: 'x' })).rejects.toBeInstanceOf(CorrespondenceValidationError);

    await expect(service.requestRevoke({ ...clerk, canRevokeLetter: false }, letter.id, { kind: 'recall', reason: 'x' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    const pending = await service.requestRevoke(clerk, letter.id, { kind: 'recall', reason: 'Sai số liệu mục 2.' });
    expect(pending).toMatchObject({
      stage: 'revoking',
      stageLabel: 'Chờ duyệt huỷ',
      revoke: { kind: 'recall', kindLabel: 'Thu hồi', reason: 'Sai số liệu mục 2.', approverNames: ['Nguyễn Văn An'] },
    });
    expect(pending.flow.at(-1)).toMatchObject({ key: 'revoke', state: 'current', people: 'Nguyễn Văn An' });
    expect(pending.flow.slice(0, -1).every((node) => node.state === 'done')).toBe(true);
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.revokeRequested, payload: { recipientUserIds: ['u-leader'] } });

    // Người xác nhận thấy việc trong "Cần tôi xử lý"; người soạn, văn thư không xác nhận thay được.
    expect((await service.list(leader, { box: 'mine' })).map((item) => item.id)).toContain(letter.id);
    expect((await service.overview(leader)).awaitingMe).toBe(1);
    expect((await service.detail(leader, letter.id)).actions).toMatchObject({ decideRevoke: true, withdrawRevoke: false });
    await expect(service.decideRevoke(clerk, letter.id, { approve: true })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    // Vẫn nằm trong kho lưu trữ cho tới khi được đồng ý.
    expect((await service.list(clerk, { box: 'archive' })).map((item) => item.id)).toContain(letter.id);

    const cancelled = await service.decideRevoke(leader, letter.id, { approve: true, note: 'Đồng ý thu hồi.' });
    expect(cancelled).toMatchObject({ stage: 'cancelled', cancelReason: 'Thu hồi: Sai số liệu mục 2.', revoke: { kind: 'recall' } });
    expect(cancelled.flow.at(-1)).toMatchObject({ key: 'revoke', state: 'done', people: 'Nguyễn Văn An' });
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.cancelled });
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(expect.arrayContaining(['u-clerk', 'u-accountant', 'u-fin-head']));
    expect(cancelled.history.map((item) => item.action)).toEqual(expect.arrayContaining(['revoke-request', 'revoke-approve']));
    await expect(service.decideRevoke(leader, letter.id, { approve: false })).rejects.toBeInstanceOf(LetterStageConflictError);
  });

  it('không đồng ý huỷ thì công văn về lại đã lưu trữ, văn thư được báo; văn thư rút được đề nghị', async () => {
    const { service, outbox } = setup();
    const letter = await published(service);
    await service.requestRevoke(clerk, letter.id, { kind: 'amend', reason: 'Ban hành văn bản thay thế.' });
    const kept = await service.decideRevoke(leader, letter.id, { approve: false, note: 'Giữ nguyên, ra văn bản bổ sung.' });
    expect(kept).toMatchObject({ stage: 'archived', revoke: undefined, archiveCode: 'HS-2026-0001' });
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.revokeRejected, payload: { recipientUserIds: ['u-clerk'] } });

    await service.requestRevoke(clerk, letter.id, { kind: 'recall', reason: 'Lần hai.' });
    expect((await service.detail(clerk, letter.id)).actions).toMatchObject({ withdrawRevoke: true, decideRevoke: false });
    const withdrawn = await service.withdrawRevoke(clerk, letter.id);
    expect(withdrawn).toMatchObject({ stage: 'archived', revoke: undefined });
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.revokeWithdrawn, payload: { recipientUserIds: ['u-leader'] } });
  });

  it('quy trình không có bước duyệt thì không có người xác nhận: đề nghị là huỷ luôn', async () => {
    const { service } = setup();
    const draft = await service.createOutgoing(accountant, { subject: 'Thông báo nghỉ lễ', recipient: 'Toàn công ty', kind: 'quick' });
    await service.sendToClerk(accountant, draft.id, {});
    await service.submit(clerk, draft.id, {});
    await service.publish(clerk, draft.id, { recipient: 'Toàn công ty' });
    const cancelled = await service.requestRevoke(clerk, draft.id, { kind: 'recall', reason: 'Đổi lịch nghỉ.' });
    expect(cancelled).toMatchObject({ stage: 'cancelled', cancelReason: 'Thu hồi: Đổi lịch nghỉ.' });
  });

  it('xoá công văn đã huỷ: văn thư mới xoá được, công văn biến mất khỏi danh sách, tệp vào Thùng rác', async () => {
    const { service, trashed } = setup();
    const letter = await published(service);
    // Chưa huỷ thì chưa xoá được (sai bước).
    await expect(service.remove(clerk, letter.id)).rejects.toBeInstanceOf(LetterStageConflictError);
    await service.requestRevoke(clerk, letter.id, { kind: 'recall', reason: 'Sai số liệu.' });
    const cancelled = await service.decideRevoke(leader, letter.id, { approve: true });
    expect(cancelled.actions.remove).toBe(false);
    expect((await service.detail(clerk, letter.id)).actions.remove).toBe(true);
    await expect(service.remove(accountant, letter.id)).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    await expect(service.remove({ ...clerk, canDeleteLetter: false }, letter.id)).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    await service.remove(clerk, letter.id);
    await expect(service.detail(clerk, letter.id)).rejects.toBeInstanceOf(LetterNotFoundError);
    expect((await service.list(clerk, { box: 'outgoing' })).map((item) => item.id)).not.toContain(letter.id);
    expect(trashed).toEqual(['doc-1']);
    await expect(service.remove(clerk, letter.id)).rejects.toBeInstanceOf(LetterNotFoundError);
  });
});

describe('Quy trình động: các bước giữa cấu hình tự do', () => {
  it('công văn đến: lãnh đạo chỉ đạo chọn phòng ban, phòng ban xử lý, trưởng phòng duyệt, văn thư rà soát', async () => {
    const { service } = setup();
    await service.saveWorkflow(configurer, undefined, {
      name: 'Lãnh đạo chỉ đạo trước',
      direction: 'incoming',
      isDefault: true,
      startName: 'Văn thư vào sổ',
      endName: 'Lưu hồ sơ',
      steps: [
        { key: 'direct', name: 'Lãnh đạo chỉ đạo', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } },
        { key: 'process', name: 'Phòng ban xử lý', type: 'process' },
        { key: 'head', name: 'Trưởng phòng kiểm tra', type: 'approve', approver: { type: 'handling_unit_heads' } },
        { key: 'review', name: 'Văn thư rà soát', type: 'check' },
      ],
    });
    const letter = await service.create(clerk, intake);
    expect(letter.flow.map((node) => [node.kind, node.label])).toEqual([
      ['start', 'Văn thư vào sổ'],
      ['approve', 'Lãnh đạo chỉ đạo'],
      ['process', 'Phòng ban xử lý'],
      ['approve', 'Trưởng phòng kiểm tra'],
      ['check', 'Văn thư rà soát'],
      ['end', 'Lưu hồ sơ'],
    ]);
    // Bước đầu là duyệt: văn thư không phải chọn phòng ban.
    const directing = await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal' });
    expect(directing).toMatchObject({ stage: 'reviewing', currentStepName: 'Lãnh đạo chỉ đạo', currentAssigneeNames: ['Nguyễn Văn An'] });
    // Bước sau là phòng ban xử lý: lãnh đạo chọn phòng, ý kiến là chỉ đạo.
    await expect(service.approve(leader, letter.id, {})).rejects.toThrow('Chọn phòng ban xử lý cho bước "Phòng ban xử lý".');
    const processing = await service.approve(leader, letter.id, { note: 'Kế toán làm giải trình.', units: [{ unitId: 'unit-finance' }] });
    expect(processing).toMatchObject({ stage: 'processing', instruction: 'Kế toán làm giải trình.' });
    expect(processing.assignments.map((item) => item.unitName)).toEqual(['Phòng Kế toán']);
    const headStep = await service.respond(accountant, letter.id, processing.assignments[0].id, { note: 'Đã giải trình.' });
    expect(headStep).toMatchObject({ stage: 'reviewing', currentStepName: 'Trưởng phòng kiểm tra', currentAssigneeNames: ['KTT'] });
    const checking = await service.approve(financeHead, letter.id, {});
    expect(checking).toMatchObject({ stage: 'checking', stageLabel: 'Văn thư rà soát' });
    const clerkView = await service.detail(clerk, letter.id);
    expect(clerkView.actions).toMatchObject({ submit: true, defaultReturnTarget: 'previous-step' });
    // Văn thư trả lại bước liền trước (trưởng phòng), trưởng phòng duyệt lại.
    const back = await service.returnLetter(clerk, letter.id, { target: 'previous-step', reason: 'Thiếu chữ ký nháy.' });
    expect(back).toMatchObject({ stage: 'reviewing', currentStepName: 'Trưởng phòng kiểm tra' });
    await service.approve(financeHead, letter.id, {});
    const closing = await service.submit(clerk, letter.id, {});
    expect(closing.stage).toBe('closing');
    expect(closing.flow.map((node) => node.state)).toEqual(['done', 'done', 'done', 'done', 'done', 'current']);
  });

  it('công văn đi: lãnh đạo duyệt trước, văn thư kiểm tra sau rồi ban hành', async () => {
    const { service } = setup();
    await service.saveWorkflow(configurer, undefined, {
      name: 'Duyệt trước, kiểm tra sau',
      direction: 'outgoing',
      isDefault: true,
      steps: [
        { key: 'sign', name: 'Lãnh đạo duyệt', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } },
        { key: 'check', name: 'Văn thư kiểm tra thể thức', type: 'check' },
      ],
    });
    const draft = await service.createOutgoing(accountant, { subject: 'Báo cáo quý', recipient: 'Sở', kind: 'finance' });
    const sent = await service.sendToClerk(accountant, draft.id, {});
    expect(sent).toMatchObject({ stage: 'reviewing', currentStepName: 'Lãnh đạo duyệt' });
    const checking = await service.approve(leader, draft.id, {});
    expect(checking.stage).toBe('checking');
    // Văn thư trả người soạn thì quy trình chạy lại từ đầu.
    expect((await service.detail(clerk, draft.id)).actions.returnTargets).toEqual(['previous-step', 'handlers']);
    const ready = await service.submit(clerk, draft.id, {});
    expect(ready.stage).toBe('publishing');
  });

  it('cấu hình bước: loại bước, bước duyệt phải có người duyệt, không để hai bước phòng ban liền nhau', async () => {
    const { service } = setup();
    const saved = await service.saveWorkflow(configurer, undefined, {
      name: 'Đủ loại',
      direction: 'incoming',
      steps: [
        { key: 'p', name: '', type: 'process' } as never,
        { key: 'c', name: 'Văn thư soát', type: 'check', approver: { type: 'users', userIds: ['u'] } } as never,
        { key: 'a', name: 'Duyệt', approver: { type: 'users', userIds: ['u-leader'] } },
      ],
    });
    expect(saved.steps.map((step) => [step.type, step.name, Boolean(step.approver)])).toEqual([
      ['process', 'Phòng ban xử lý', false],
      // Bước kiểm tra giữ người làm riêng nếu chọn.
      ['check', 'Văn thư soát', true],
      ['approve', 'Duyệt', true],
    ]);
    await expect(
      service.saveWorkflow(configurer, undefined, {
        name: 'Sai',
        direction: 'incoming',
        steps: [
          { key: 'p1', name: 'Phòng ban A', type: 'process' },
          { key: 'p2', name: 'Phòng ban B', type: 'process' },
        ],
      }),
    ).rejects.toThrow('đều là phòng ban xử lý, đứng liền nhau');
    // Bút phê giao phòng ban mà phía sau không có bước phòng ban xử lý: phòng được giao không có việc.
    await expect(
      service.saveWorkflow(configurer, undefined, {
        name: 'Thiếu bước phòng ban',
        direction: 'incoming',
        steps: [
          { key: 'direct', name: 'Giao phòng ban', type: 'approve', directs: true, approver: { type: 'users', userIds: ['u-leader'] } },
          { key: 'sign', name: 'Lãnh đạo duyệt và ký', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } },
        ],
      }),
    ).rejects.toThrow('Bước "Giao phòng ban" có bút phê nhưng phía sau không có bước Phòng ban xử lý');
    await expect(
      service.saveWorkflow(configurer, undefined, { name: 'Thiếu', direction: 'incoming', steps: [{ key: 'a', name: 'Duyệt', type: 'approve' }] }),
    ).rejects.toThrow('chưa chọn cách xác định người duyệt');
  });
});

describe('Quy trình chuẩn văn bản đến: dựng bằng cấu hình', () => {
  /** Tiếp nhận → Lãnh đạo bút phê → Văn thư phân phối theo bút phê → Đơn vị chủ trì, phối hợp xử lý → Hoàn tất. */
  async function standardFlow(service: CorrespondenceService) {
    await service.saveWorkflow(configurer, undefined, {
      name: 'Văn bản đến theo chuẩn',
      direction: 'incoming',
      isDefault: true,
      steps: [
        { key: 'directive', name: 'Lãnh đạo bút phê', type: 'approve', directs: true, approver: { type: 'users', userIds: ['u-leader'] } },
        { key: 'distribute', name: 'Văn thư phân phối', type: 'check' },
        { key: 'process', name: 'Đơn vị xử lý', type: 'process' },
      ],
    });
  }

  it('lãnh đạo bút phê đơn vị chủ trì, phối hợp, thời hạn; văn thư phân phối theo bút phê', async () => {
    const { service } = setup();
    await standardFlow(service);
    const letter = await service.create(clerk, intake);
    const presented = await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'urgent' });
    expect(presented).toMatchObject({ stage: 'reviewing', currentStepName: 'Lãnh đạo bút phê' });
    expect(presented.steps[0]).toMatchObject({ directs: true });
    const directed = await service.approve(leader, letter.id, {
      note: 'Kế toán chủ trì, Pháp chế phối hợp, trả lời Sở trước 20/11.',
      dueOn: '2026-11-20',
      units: [{ unitId: 'unit-finance', role: 'lead' }, { unitId: 'unit-legal', role: 'support', handlerUserId: 'u-lawyer' }],
    });
    expect(directed).toMatchObject({ stage: 'checking', stageLabel: 'Văn thư phân phối', dueOn: '2026-11-20' });
    expect(directed.directive).toMatchObject({
      note: 'Kế toán chủ trì, Pháp chế phối hợp, trả lời Sở trước 20/11.',
      dueOn: '2026-11-20',
      stepName: 'Lãnh đạo bút phê',
      byName: 'Nguyễn Văn An',
      units: [
        { unitId: 'unit-finance', unitName: 'Phòng Kế toán', role: 'lead' },
        { unitId: 'unit-legal', unitName: 'Phòng Pháp chế', role: 'support', handlerName: 'Pháp chế' },
      ],
    });
    expect(directed.history.at(-1)?.summary).toBe('Lãnh đạo bút phê: bút phê; giao Phòng Kế toán (chủ trì), Phòng Pháp chế (phối hợp)');
    // Văn thư không chọn lại: giao đúng theo bút phê.
    const distributed = await service.submit(clerk, letter.id, {});
    expect(distributed).toMatchObject({ stage: 'processing', instruction: 'Kế toán chủ trì, Pháp chế phối hợp, trả lời Sở trước 20/11.' });
    expect(distributed.assignments.map((item) => [item.unitName, item.role, item.handlerUserId])).toEqual([
      ['Phòng Kế toán', 'lead', undefined],
      ['Phòng Pháp chế', 'support', 'u-lawyer'],
    ]);
    const [list] = await service.list(clerk, { box: 'incoming' });
    expect(list.unitNames).toEqual(['Phòng Kế toán (chủ trì)', 'Phòng Pháp chế (phối hợp)']);
    await expect(service.approve(leader, letter.id, {})).rejects.toBeInstanceOf(LetterStageConflictError);
  });

  it('ủy quyền: cấp phó được ủy quyền bút phê thay trong khoảng ngày, ghi rõ duyệt thay ai', async () => {
    const { service } = setup();
    await standardFlow(service);
    const leaderTwo = actor('u-leader-2');
    await expect(
      service.saveSettings(configurer, {
        ...DEFAULT_CORRESPONDENCE_SETTINGS,
        delegations: [{ fromUserId: 'u-leader', toUserId: 'u-leader', fromDate: '2026-11-10', toDate: '2026-11-15' }],
      }),
    ).rejects.toThrow('người được ủy quyền phải khác người ủy quyền');
    await expect(
      service.saveSettings(configurer, {
        ...DEFAULT_CORRESPONDENCE_SETTINGS,
        delegations: [{ fromUserId: 'u-leader', toUserId: 'u-leader-2', fromDate: '2026-11-15', toDate: '2026-11-10' }],
      }),
    ).rejects.toThrow('đến ngày phải sau từ ngày');
    await service.saveSettings(configurer, {
      ...DEFAULT_CORRESPONDENCE_SETTINGS,
      delegations: [{ fromUserId: 'u-leader', toUserId: 'u-leader-2', fromDate: '2026-11-10', toDate: '2026-11-15', note: 'TGĐ đi công tác' }],
    });
    const letter = await service.create(clerk, intake);
    const presented = await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal' });
    expect(presented.currentAssigneeNames).toEqual(['Nguyễn Văn An', 'Trần Minh Châu']);
    expect((await service.list(leaderTwo, { box: 'mine' })).map((item) => item.id)).toContain(letter.id);
    const done = await service.approve(leaderTwo, letter.id, { units: [{ unitId: 'unit-finance' }] });
    expect(done.history.at(-1)?.summary).toContain('(ủy quyền của Nguyễn Văn An)');

    // Hết hạn ủy quyền: chỉ người ủy quyền.
    await service.saveSettings(configurer, {
      ...DEFAULT_CORRESPONDENCE_SETTINGS,
      delegations: [{ fromUserId: 'u-leader', toUserId: 'u-leader-2', fromDate: '2026-11-01', toDate: '2026-11-05' }],
    });
    const later = await service.create(clerk, intake);
    expect((await service.dispatch(clerk, later.id, { kind: 'finance', urgency: 'normal' })).currentAssigneeNames).toEqual(['Nguyễn Văn An']);
  });

  it('tách quyền quản lý ủy quyền duyệt khỏi cấu hình chung', async () => {
    const { service } = setup();
    const configOnly = actor('u-config-only', { canConfigure: true, canManageDelegations: false });
    const delegator = actor('u-deleg', { canConfigure: false, canManageDelegations: true });

    const saved = await service.saveSettings(configOnly, {
      ...DEFAULT_CORRESPONDENCE_SETTINGS,
      incomingSuffix: 'CV-NEW',
    });
    expect(saved.incomingSuffix).toBe('CV-NEW');

    await expect(
      service.saveSettings(configOnly, {
        ...saved,
        delegations: [{ fromUserId: 'u-leader', toUserId: 'u-leader-2', fromDate: '2026-11-10', toDate: '2026-11-15' }],
      }),
    ).rejects.toThrow('Bạn không có quyền quản lý ủy quyền duyệt công văn.');

    const updated = await service.saveSettings(delegator, {
      ...saved,
      incomingSuffix: 'SHOULD-BE-IGNORED',
      delegations: [{ fromUserId: 'u-leader', toUserId: 'u-leader-2', fromDate: '2026-11-10', toDate: '2026-11-15' }],
    });
    expect(updated.incomingSuffix).toBe('CV-NEW');
    expect(updated.delegations).toHaveLength(1);
  });

  it('tiếp nhận: phân loại sơ bộ (bì, niêm phong, số tờ, số bản), văn bản gửi đích danh báo người nhận', async () => {
    const { service, outbox } = setup();
    await expect(service.create(clerk, { ...intake, envelopeStatus: 'burnt' as never })).rejects.toThrow('Tình trạng bì');
    await expect(service.create(clerk, { ...intake, pageCount: -1 })).rejects.toThrow('Số tờ là số từ 0 đến 10000.');
    const letter = await service.create(clerk, {
      ...intake,
      confidentiality: 'confidential',
      envelopeStatus: 'damaged',
      sealed: true,
      pageCount: 12,
      copyCount: 2,
      addressedTo: 'Công đoàn công ty',
      addressedUserId: 'u-lawyer',
    });
    expect(letter).toMatchObject({
      envelopeStatus: 'damaged',
      sealed: true,
      pageCount: 12,
      copyCount: 2,
      addressedTo: 'Công đoàn công ty',
      addressedUserName: 'Pháp chế',
    });
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.addressed, payload: { recipientUserIds: ['u-lawyer'] } });
    // Người nhận đích danh xem được công văn mật gửi mình.
    await expect(service.detail(lawyer, letter.id)).resolves.toBeDefined();
    const edited = await service.update(clerk, letter.id, { pageCount: 13, addressedTo: '' });
    expect(edited).toMatchObject({ pageCount: 13, addressedTo: undefined, copyCount: 2 });
  });

  it('theo dõi, đôn đốc: văn thư nhắc người đang xử lý; danh sách theo hạn, quá hạn lên đầu', async () => {
    const { service, outbox } = setup();
    const late = await service.create(clerk, { ...intake, receivedOn: '2026-11-01', dueOn: '2026-11-05' });
    const soon = await dispatched(service);
    await service.create(clerk, { ...intake, dueOn: undefined });
    const tracking = await service.list(clerk, { box: 'tracking' });
    expect(tracking.map((item) => item.id).slice(0, 2)).toEqual([late.id, soon.id]);
    expect(soon.actions.remind).toBe(true);
    // Người đang phải xử lý không tự đôn đốc mình; không ghi lý do, lời nhắn thì không gửi được.
    await expect(service.remind(accountant, soon.id, { reason: 'late', note: 'x' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    await expect(service.remind(clerk, soon.id, { note: 'Gửi ngay' } as never)).rejects.toThrow('Lý do đôn đốc');
    await expect(service.remind(clerk, soon.id, { reason: 'urgent', note: '' })).rejects.toThrow('Lời nhắn đôn đốc');
    const reminded = await service.remind(clerk, soon.id, { reason: 'urgent', note: 'Sở hỏi lại, gửi kết quả trước 15h hôm nay.' });
    expect(reminded.history.at(-1)).toMatchObject({
      action: 'remind',
      summary: 'Đôn đốc bước "Phòng ban xử lý" (cần xử lý gấp (hoả tốc)): Phòng Kế toán, Phòng Pháp chế',
      note: 'Sở hỏi lại, gửi kết quả trước 15h hôm nay.',
    });
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.reminded, payload: { reason: 'urgent' } });
    expect(String(outbox.at(-1)?.payload['summary'])).toMatch(/^\[GẤP\] u-clerk đôn đốc công văn .* Lý do: cần xử lý gấp \(hoả tốc\)\. Sở hỏi lại/);
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(expect.arrayContaining(['u-fin-head', 'u-accountant', 'u-lawyer']));
    // Không nhắc dồn dập cùng bước.
    await expect(service.remind(clerk, soon.id, { reason: 'late', note: 'Nhắc lại' })).rejects.toThrow('đôn đốc lại sau 30 phút');
    // Bộ phận tổng hợp (xem báo cáo) cũng đôn đốc được; chọn riêng phòng cần nhắc.
    const legal = soon.assignments.find((item) => item.unitName === 'Phòng Pháp chế');
    await service.remind(actor('u-outsider', { canReadReports: true, canReadAll: true }), soon.id, {
      reason: 'late',
      note: 'Quá hạn nội bộ, đề nghị gửi trong ngày.',
      assignmentIds: [legal?.id ?? ''],
    });
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(['u-lawyer']);
  });

  it('văn thư → TGĐ chỉ đạo → phòng ban xử lý → TGĐ duyệt kết quả → văn thư hoàn tất; TGĐ không đạt thì phòng ban làm lại', async () => {
    const { service, outbox } = setup();
    await service.saveWorkflow(configurer, undefined, {
      name: 'Qua TGĐ trước và sau phòng ban',
      direction: 'incoming',
      isDefault: true,
      steps: [
        { key: 'direct', name: 'TGĐ chỉ đạo', type: 'approve', directs: true, approver: { type: 'users', userIds: ['u-leader'] } },
        { key: 'process', name: 'Phòng ban xử lý', type: 'process' },
        { key: 'sign', name: 'TGĐ duyệt kết quả', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } },
      ],
    });
    const letter = await service.create(clerk, intake);
    expect(letter.flow.map((node) => [node.kind, node.label])).toEqual([
      ['start', 'Văn thư tiếp nhận'],
      ['approve', 'TGĐ chỉ đạo'],
      ['process', 'Phòng ban xử lý'],
      ['approve', 'TGĐ duyệt kết quả'],
      ['end', 'Văn thư hoàn tất, lưu trữ'],
    ]);
    // Văn thư trình TGĐ, không chọn phòng ban.
    const directing = await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal' });
    expect(directing).toMatchObject({ stage: 'reviewing', currentStepName: 'TGĐ chỉ đạo', currentAssigneeNames: ['Nguyễn Văn An'] });
    // TGĐ bút phê: phòng chủ trì, phối hợp, hạn.
    const processing = await service.approve(leader, letter.id, {
      note: 'Kế toán chủ trì, Pháp chế phối hợp.',
      dueOn: '2026-11-25',
      units: [{ unitId: 'unit-finance', role: 'lead' }, { unitId: 'unit-legal', role: 'support', handlerUserId: 'u-lawyer' }],
    });
    expect(processing).toMatchObject({ stage: 'processing', dueOn: '2026-11-25', instruction: 'Kế toán chủ trì, Pháp chế phối hợp.' });
    const [finance, legal] = processing.assignments;
    // Không chặn thứ tự: phòng chủ trì gửi được ngay dù phòng phối hợp chưa gửi; bước chờ đủ hai phòng.
    const leadView = await service.detail(accountant, letter.id);
    expect(leadView.assignments[0]).toMatchObject({ canRespond: true });
    expect(leadView.assignments[0]).not.toHaveProperty('waitingFor');
    expect((await service.list(accountant, { box: 'mine' })).map((item) => item.id)).toContain(letter.id);
    const afterLead = await service.respond(accountant, letter.id, finance.id, { note: 'Đã lập báo cáo.' });
    expect(afterLead).toMatchObject({ stage: 'processing' });
    // Phối hợp gửi sau cùng: đủ phòng thì qua bước.
    const signing = await service.respond(lawyer, letter.id, legal.id, { note: 'Đã rà soát.' });
    // Cùng TGĐ ở bước sau vẫn phải duyệt kết quả, không tự bỏ qua.
    expect(signing).toMatchObject({ stage: 'reviewing', currentStepName: 'TGĐ duyệt kết quả', currentAssigneeNames: ['Nguyễn Văn An'] });
    expect((await service.detail(leader, letter.id)).actions).toMatchObject({ approve: true, defaultReturnTarget: 'previous-step' });
    // TGĐ không đạt: trả phòng ban, chỉ phòng được chọn làm lại; gửi lại thì về TGĐ.
    const back = await service.returnLetter(leader, letter.id, { target: 'previous-step', reason: 'Bổ sung số liệu quý 3.', assignmentIds: [finance.id] });
    expect(back.stage).toBe('processing');
    expect(back.assignments.map((item) => item.status)).toEqual(['pending', 'submitted']);
    const again = await service.respond(accountant, letter.id, finance.id, { note: 'Đã bổ sung.' });
    expect(again).toMatchObject({ stage: 'reviewing', currentStepName: 'TGĐ duyệt kết quả' });
    // TGĐ đạt: về văn thư chốt.
    const closing = await service.approve(leader, letter.id, { note: 'Đồng ý.' });
    expect(closing.stage).toBe('closing');
    const archived = await service.complete(clerk, letter.id, {});
    expect(archived.stage).toBe('archived');
    expect(archived.flow.every((node) => node.state === 'done')).toBe(true);
  });
});

describe('Quy trình động: người làm bước, cách xong bước, để biết, trả về bước bất kỳ', () => {
  const leaderTwo = actor('u-leader-2');
  async function flow(service: CorrespondenceService, steps: WorkflowStep[]) {
    await service.saveWorkflow(configurer, undefined, { name: 'Thử', direction: 'incoming', isDefault: true, steps });
    return service.create(clerk, intake);
  }

  it('bước kiểm tra giao người riêng: chỉ người đó làm, văn thư không làm thay', async () => {
    const { service } = setup();
    const letter = await flow(service, [
      { key: 'p', name: 'Phòng ban xử lý', type: 'process' },
      { key: 'c', name: 'Pháp chế rà soát', type: 'check', approver: { type: 'users', userIds: ['u-legal-head'] } },
    ]);
    const processing = await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-finance' }] });
    const checking = await service.respond(accountant, letter.id, processing.assignments[0].id, { note: 'Xong.' });
    expect(checking).toMatchObject({ stage: 'checking', currentStepName: 'Pháp chế rà soát', currentAssigneeNames: ['TP Pháp chế'] });
    expect((await service.detail(clerk, letter.id)).actions.submit).toBe(false);
    await expect(service.submit(clerk, letter.id, {})).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    expect((await service.list(legalHead, { box: 'mine' })).map((item) => item.id)).toContain(letter.id);
    const closing = await service.submit(legalHead, letter.id, {});
    expect(closing.stage).toBe('closing');
  });

  it('tất cả cùng duyệt: đủ người trong nhóm duyệt mới sang bước sau, người đã duyệt không duyệt lại', async () => {
    const { service } = setup();
    const letter = await flow(service, [
      { key: 'board', name: 'Ban giám đốc duyệt', type: 'approve', mode: 'all', approver: { type: 'users', userIds: ['u-leader', 'u-leader-2'] } },
    ]);
    await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal' });
    const half = await service.approve(leader, letter.id, { note: 'Đồng ý.' });
    expect(half).toMatchObject({ stage: 'reviewing', currentStepName: 'Ban giám đốc duyệt' });
    expect(half.steps[0]).toMatchObject({ mode: 'all', requiredCount: 2, approvedBy: [{ userId: 'u-leader', name: 'Nguyễn Văn An' }] });
    expect(half.history.at(-1)?.summary).toBe('Ban giám đốc duyệt: đạt (1/2 người)');
    expect((await service.detail(leader, letter.id)).actions.approve).toBe(false);
    await expect(service.approve(leader, letter.id, {})).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    expect((await service.list(leader, { box: 'mine' })).map((item) => item.id)).not.toContain(letter.id);
    expect((await service.detail(leaderTwo, letter.id)).actions.approve).toBe(true);
    const done = await service.approve(leaderTwo, letter.id, {});
    expect(done.stage).toBe('closing');
  });

  it('phòng chủ trì gửi là xong: không chờ phòng phối hợp', async () => {
    const { service } = setup();
    const letter = await flow(service, [{ key: 'p', name: 'Phòng ban xử lý', type: 'process', mode: 'lead' }]);
    const processing = await service.dispatch(clerk, letter.id, {
      kind: 'finance',
      urgency: 'normal',
      units: [{ unitId: 'unit-finance', role: 'lead' }, { unitId: 'unit-legal', role: 'support' }],
    });
    const closing = await service.respond(accountant, letter.id, processing.assignments[0].id, { note: 'Chủ trì xong.' });
    expect(closing.stage).toBe('closing');
  });

  it('phòng nhận để biết: được xem, không phải gửi kết quả, không chặn bước; không giao được chỉ phòng để biết', async () => {
    const { service } = setup();
    const letter = await flow(service, [{ key: 'p', name: 'Phòng ban xử lý', type: 'process' }]);
    await expect(
      service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-legal', role: 'info' }] }),
    ).rejects.toThrow('chọn ít nhất một phòng chủ trì hoặc phối hợp');
    const processing = await service.dispatch(clerk, letter.id, {
      kind: 'finance',
      urgency: 'normal',
      units: [{ unitId: 'unit-finance', role: 'lead' }, { unitId: 'unit-legal', role: 'info' }],
    });
    expect(processing.assignments.map((item) => [item.unitName, item.role])).toEqual([
      ['Phòng Kế toán', 'lead'],
      ['Phòng Pháp chế', 'info'],
    ]);
    const [list] = await service.list(clerk, { box: 'incoming' });
    expect(list).toMatchObject({ assignmentsDone: 0, assignmentsTotal: 1 });
    const lawyerView = await service.detail(lawyer, letter.id);
    expect(lawyerView.assignments[1]).toMatchObject({ role: 'info', canRespond: false });
    await expect(service.respond(lawyer, letter.id, processing.assignments[1].id, { note: 'x' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    expect((await service.list(lawyer, { box: 'mine' })).map((item) => item.id)).not.toContain(letter.id);
    const closing = await service.respond(accountant, letter.id, processing.assignments[0].id, { note: 'Xong.' });
    expect(closing.stage).toBe('closing');
  });

  it('trả về đúng một bước bất kỳ đã qua; các bước sau đó chạy lại', async () => {
    const { service } = setup();
    const letter = await flow(service, [
      { key: 'a', name: 'Kế toán trưởng duyệt', type: 'approve', approver: { type: 'users', userIds: ['u-fin-head'] } },
      { key: 'b', name: 'Phó giám đốc duyệt', type: 'approve', approver: { type: 'users', userIds: ['u-leader-2'] } },
      { key: 'c', name: 'Giám đốc duyệt', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } },
    ]);
    await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal' });
    await service.approve(financeHead, letter.id, {});
    await service.approve(leaderTwo, letter.id, {});
    const atDirector = await service.detail(leader, letter.id);
    expect(atDirector.actions.returnSteps).toEqual([
      { seq: 1, name: 'Kế toán trưởng duyệt' },
      { seq: 2, name: 'Phó giám đốc duyệt' },
    ]);
    await expect(service.returnLetter(leader, letter.id, { target: 'step', stepSeq: 3, reason: 'x' })).rejects.toThrow('Chọn một bước đã xong');
    const back = await service.returnLetter(leader, letter.id, { target: 'step', stepSeq: 1, reason: 'Số liệu chưa khớp.' });
    expect(back).toMatchObject({ stage: 'reviewing', currentStepName: 'Kế toán trưởng duyệt' });
    expect(back.steps.map((step) => step.status)).toEqual(['active', 'waiting', 'waiting']);
    expect(back.history.at(-1)?.summary).toBe('Giám đốc duyệt: không đạt, trả về Kế toán trưởng duyệt');
  });

  it('cấu hình: cách xong chỉ hợp với loại bước của nó', async () => {
    const { service } = setup();
    await expect(
      service.saveWorkflow(configurer, undefined, {
        name: 'Sai',
        direction: 'incoming',
        steps: [{ key: 'c', name: 'Kiểm tra', type: 'check', mode: 'all' }],
      }),
    ).rejects.toThrow('cách xong bước không hợp lệ');
    const saved = await service.saveWorkflow(configurer, undefined, {
      name: 'Đúng',
      direction: 'incoming',
      steps: [
        { key: 'p', name: 'Phòng ban xử lý', type: 'process', mode: 'lead' },
        { key: 'c', name: 'Thư ký rà soát', type: 'check', approver: { type: 'users', userIds: ['u-leader-2'] } },
        { key: 'a', name: 'Ban giám đốc', type: 'approve', mode: 'all', approver: { type: 'users', userIds: ['u-leader', 'u-leader-2'] } },
      ],
    });
    expect(saved.steps.map((step) => [step.type, step.mode, step.approver?.type])).toEqual([
      ['process', 'lead', undefined],
      ['check', undefined, 'users'],
      ['approve', 'all', 'users'],
    ]);
  });
});

describe('Sổ đăng ký, số và ký hiệu văn bản, người ký, phát hành nội bộ', () => {
  it('số đi theo mẫu của loại văn bản: ký hiệu loại, cơ quan, đơn vị; người ký, số bản, phòng nhận nội bộ', async () => {
    const { service, outbox } = setup();
    await service.saveSettings(configurer, { ...DEFAULT_CORRESPONDENCE_SETTINGS, orgCode: 'SVN', unitCodes: [{ unitId: 'unit-finance', code: 'TCKT' }] });
    const { catalog } = await service.config(configurer);
    const typeOf = (code: string) => catalog.find((item) => item.kind === 'letter_type' && item.code === code) as CatalogItem;
    await expect(service.saveCatalogItem(configurer, typeOf('quick').id, { ...typeOf('quick'), numberFormat: 'TB-SVN' })).rejects.toThrow('phải có {so}');
    await service.saveCatalogItem(configurer, typeOf('quick').id, { ...typeOf('quick'), abbreviation: 'TB', numberFormat: '{so}/{loai}-{coquan}' });
    // Công văn: số, ký hiệu cơ quan, đơn vị soạn thảo.
    await service.saveCatalogItem(configurer, typeOf('finance').id, { ...typeOf('finance'), numberFormat: '{so}/{coquan}-{donvi}' });

    const notice = await service.createOutgoing(accountant, { subject: 'Thông báo nghỉ lễ', recipient: 'Toàn công ty', kind: 'quick' });
    await service.sendToClerk(accountant, notice.id, {});
    await service.submit(clerk, notice.id, {});
    expect(await service.publish(clerk, notice.id, { recipient: 'Toàn công ty' })).toMatchObject({ outgoingNo: '01/TB-SVN', registerName: 'Sổ công văn đi' });

    const checking = await outgoingChecking(service);
    await service.submit(clerk, checking.id, {});
    await service.approve(financeHead, checking.id, {});
    await service.approve(leader, checking.id, {});
    await expect(service.publish(clerk, checking.id, { recipient: 'Sở', copyCount: 0 })).rejects.toThrow('Số bản');
    await expect(service.publish(clerk, checking.id, { recipient: 'Sở', internalUnitIds: ['unit-none'] })).rejects.toThrow('không có trong sơ đồ tổ chức');
    const published = await service.publish(clerk, checking.id, {
      recipient: 'Sở Tài chính',
      signerTitle: 'Tổng giám đốc',
      copyCount: 3,
      internalUnitIds: ['unit-legal'],
    });
    // Người ký mặc định là người duyệt bước cuối.
    expect(published).toMatchObject({ outgoingNo: '02/SVN-TCKT', signerName: 'Nguyễn Văn An', signerTitle: 'Tổng giám đốc', copyCount: 3 });
    expect(published.assignments.map((item) => [item.unitName, item.role])).toEqual([['Phòng Pháp chế', 'info']]);
    expect(published.history.at(-1)?.summary).toContain('nội bộ: Phòng Pháp chế');
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(expect.arrayContaining(['u-legal-head', 'u-lawyer']));
    expect((await service.list(lawyer, { box: 'outgoing' })).map((item) => item.id)).toContain(checking.id);
  });

  it('sổ mật: văn bản có độ mật vào sổ mật, cấp số riêng; văn thư chọn được sổ; lọc theo sổ', async () => {
    const { service } = setup();
    const base = { direction: 'incoming' as const, name: 'Sổ thử', numberFormat: '{so}/M' };
    await expect(service.saveRegister(configurer, undefined, { ...base, numberFormat: 'M/CVĐ' })).rejects.toThrow('phải có {so}');
    await expect(service.saveRegister(configurer, undefined, { ...base, numberFormat: '{so}/{xyz}' })).rejects.toThrow('phần không hiểu');
    await expect(service.saveRegister(configurer, undefined, { ...base, isDefault: true, confidential: true })).rejects.toThrow('không là sổ mật');
    await expect(service.saveRegister(configurer, undefined, { ...base, letterTypes: ['nope'] })).rejects.toThrow('không còn trong danh mục');
    await expect(service.saveRegister(clerk, undefined, base)).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    const secret = await service.saveRegister(configurer, undefined, { ...base, name: 'Sổ văn bản mật đến', confidential: true });
    const normal = await service.create(clerk, intake);
    const confidential = await service.create(clerk, { ...intake, confidentiality: 'confidential' });
    expect([normal.incomingNo, normal.registerName]).toEqual(['01/CVĐ', 'Sổ công văn đến']);
    expect([confidential.incomingNo, confidential.registerName]).toEqual(['01/M', 'Sổ văn bản mật đến']);
    expect(confidential.history[0]?.summary).toBe('Tiếp nhận, vào Sổ văn bản mật đến số 01/M');
    const chosen = await service.create(clerk, { ...intake, registerId: secret.id });
    expect(chosen.incomingNo).toBe('02/M');
    expect((await service.list(clerk, { box: 'incoming', registerId: secret.id })).map((item) => item.id).sort()).toEqual([confidential.id, chosen.id].sort());
    await expect(service.create(clerk, { ...intake, registerId: 'reg-out' })).rejects.toThrow('không còn dùng');
  });
});

describe('Định tuyến theo điều kiện: quy trình, bước có điều kiện, phòng ban cố định, thư riêng', () => {
  const leaderTwo = actor('u-leader-2');

  it('quy trình có điều kiện độ mật được chọn trước quy trình mặc định', async () => {
    const { service } = setup();
    await expect(
      service.saveWorkflow(configurer, undefined, { name: 'Sai', direction: 'incoming', conditions: { confidentiality: ['nope'] }, steps: [] }),
    ).rejects.toThrow('không còn trong danh mục');
    await service.saveWorkflow(configurer, undefined, {
      name: 'Văn bản mật',
      direction: 'incoming',
      conditions: { confidentiality: ['confidential'] },
      steps: [{ key: 'a', name: 'Giám đốc xem mật', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } }],
    });
    const secret = await service.create(clerk, { ...intake, confidentiality: 'confidential' });
    const normal = await service.create(clerk, intake);
    expect(secret.workflowName).toBe('Văn bản mật');
    expect(normal.workflowName).toBe('Xem xét công văn đến');
    const dispatched = await service.dispatch(clerk, secret.id, { kind: 'finance', urgency: 'normal', confidentiality: 'confidential' });
    expect(dispatched).toMatchObject({ currentStepName: 'Giám đốc xem mật' });
  });

  it('bước có điều kiện: hoả tốc bỏ qua phó giám đốc; không để bước có điều kiện giữa hai bước phòng ban', async () => {
    const { service } = setup();
    await expect(
      service.saveWorkflow(configurer, undefined, {
        name: 'Sai',
        direction: 'incoming',
        steps: [
          { key: 'p1', name: 'Phòng A', type: 'process' },
          { key: 'a', name: 'Duyệt', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] }, condition: { urgency: ['urgent'] } },
          { key: 'p2', name: 'Phòng B', type: 'process' },
        ],
      }),
    ).rejects.toThrow('nằm giữa hai bước phòng ban');
    await service.saveWorkflow(configurer, undefined, {
      name: 'Có điều kiện',
      direction: 'incoming',
      isDefault: true,
      steps: [
        { key: 'deputy', name: 'Phó giám đốc', type: 'approve', approver: { type: 'users', userIds: ['u-leader-2'] }, condition: { urgency: ['urgent'], skip: true } },
        { key: 'director', name: 'Giám đốc', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } },
      ],
    });
    const urgent = await service.create(clerk, intake);
    const normal = await service.create(clerk, intake);
    // Chưa phân loại hoả tốc: thanh tiến trình còn bước phó giám đốc.
    expect(urgent.flow.map((node) => node.label)).toContain('Phó giám đốc');
    const fast = await service.dispatch(clerk, urgent.id, { kind: 'finance', urgency: 'urgent' });
    expect(fast).toMatchObject({ currentStepName: 'Giám đốc' });
    expect(fast.steps.map((step) => step.name)).toEqual(['Giám đốc']);
    expect((await service.dispatch(clerk, normal.id, { kind: 'finance', urgency: 'normal' })).currentStepName).toBe('Phó giám đốc');
    expect((await service.detail(leaderTwo, normal.id)).actions.approve).toBe(true);
  });

  it('phòng ban cố định: giao sẵn khi không ai chọn; khoá thì luôn giao đúng phòng đó', async () => {
    const { service } = setup();
    await expect(
      service.saveWorkflow(configurer, undefined, {
        name: 'Sai',
        direction: 'incoming',
        steps: [{ key: 'p', name: 'Pháp chế', type: 'process', units: [{ unitId: 'unit-gone', role: 'lead' }] }],
      }),
    ).rejects.toThrow('không còn trong sơ đồ tổ chức');
    await expect(
      service.saveWorkflow(configurer, undefined, { name: 'Sai', direction: 'incoming', steps: [{ key: 'p', name: 'P', type: 'process', lockUnits: true }] }),
    ).rejects.toThrow('khoá phòng ban thì phải chọn');
    await service.saveWorkflow(configurer, undefined, {
      name: 'Luôn qua Pháp chế',
      direction: 'incoming',
      isDefault: true,
      steps: [{ key: 'p', name: 'Pháp chế rà soát', type: 'process', units: [{ unitId: 'unit-legal', role: 'lead' }], lockUnits: true }],
    });
    const letter = await service.create(clerk, intake);
    const processing = await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-finance' }] });
    expect(processing.assignments.map((item) => item.unitName)).toEqual(['Phòng Pháp chế']);
    expect(processing.steps[0]).toMatchObject({ units: [{ unitId: 'unit-legal', role: 'lead' }], lockUnits: true });

    await service.saveWorkflow(configurer, undefined, {
      name: 'Gợi ý Pháp chế',
      direction: 'incoming',
      isDefault: true,
      steps: [{ key: 'p', name: 'Phòng ban xử lý', type: 'process', units: [{ unitId: 'unit-legal', role: 'lead' }] }],
    });
    const free = await service.create(clerk, intake);
    expect((await service.dispatch(clerk, free.id, { kind: 'finance', urgency: 'normal' })).assignments.map((item) => item.unitName)).toEqual(['Phòng Pháp chế']);
    const chosen = await service.create(clerk, intake);
    expect(
      (await service.dispatch(clerk, chosen.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-finance' }] })).assignments.map((item) => item.unitName),
    ).toEqual(['Phòng Kế toán']);
  });

  it('thư riêng gửi đích danh: chuyển thẳng người nhận, nhận xong không lập hồ sơ; trả văn thư thì thành công văn thường', async () => {
    const { service } = setup();
    await expect(service.create(clerk, { ...intake, personal: true })).rejects.toThrow('phải chọn người nhận đích danh');
    const letter = await service.create(clerk, { ...intake, personal: true, addressedUserId: 'u-lawyer', addressedTo: 'Anh Pháp chế' });
    expect(letter).toMatchObject({ stage: 'closing', personal: true });
    expect(letter.history.at(-1)?.summary).toBe('Thư riêng gửi đích danh: không bóc bì, chuyển thẳng người nhận');
    expect((await service.detail(clerk, letter.id)).actions.complete).toBe(false);
    const own = await service.detail(lawyer, letter.id);
    expect(own.actions).toMatchObject({ complete: true, returnTargets: ['clerk'] });
    expect((await service.list(lawyer, { box: 'mine' })).map((item) => item.id)).toContain(letter.id);
    const received = await service.complete(lawyer, letter.id, {});
    expect(received).toMatchObject({ stage: 'archived', archiveCode: undefined });
    expect(received.history.at(-1)?.summary).toBe('Người nhận đích danh đã nhận thư');

    const work = await service.create(clerk, { ...intake, personal: true, addressedUserId: 'u-lawyer' });
    const back = await service.returnLetter(lawyer, work.id, { target: 'clerk', reason: 'Là việc chung của phòng, nhờ văn thư vào luồng.' });
    expect(back).toMatchObject({ stage: 'received', personal: undefined });
    expect((await service.detail(clerk, work.id)).actions.dispatch).toBe(true);
  });
});

describe('Lọc danh sách công văn', () => {
  it('lọc theo khoảng ngày vào sổ và loại văn bản; ngày sai báo lỗi', async () => {
    const { service } = setup();
    const october = await service.create(clerk, { ...intake, receivedOn: '2026-10-20', dueOn: '2026-10-30' });
    const november = await service.create(clerk, { ...intake, receivedOn: '2026-11-03', dueOn: '2026-11-20' });
    const notice = await service.create(clerk, { ...intake, kind: 'quick', receivedOn: '2026-11-05', dueOn: '2026-11-20' });
    const ids = async (query: Parameters<CorrespondenceService['list']>[1]) => (await service.list(clerk, query)).map((item) => item.id).sort();
    expect(await ids({ box: 'incoming', fromDate: '2026-11-01', toDate: '2026-11-30' })).toEqual([november.id, notice.id].sort());
    expect(await ids({ box: 'incoming', toDate: '2026-10-31' })).toEqual([october.id]);
    expect(await ids({ box: 'incoming', fromDate: '2026-11-01', kind: 'finance' })).toEqual([november.id]);
    await expect(service.list(clerk, { box: 'incoming', fromDate: '01/11/2026' })).rejects.toThrow('Từ ngày');
  });
});

describe('Công văn đi: gửi với danh nghĩa cá nhân hay cả phòng ban', () => {
  it('cá nhân: chỉ người soạn gửi được, hiện tên người soạn; cả phòng: người cùng phòng gửi được', async () => {
    const { service } = setup();
    const personal = await service.createOutgoing(accountant, { subject: 'Đề xuất', recipient: 'Sở', kind: 'finance' });
    expect(personal).toMatchObject({ sentAs: 'person', authorName: 'Kế toán', authorUnitName: 'Phòng Kế toán' });
    expect((await service.detail(financeHead, personal.id)).actions.sendToClerk).toBe(false);
    await expect(service.sendToClerk(financeHead, personal.id, {})).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    const shared = await service.createOutgoing(accountant, { subject: 'Báo cáo phòng', recipient: 'Sở', kind: 'finance', sentAs: 'unit' });
    expect(shared.sentAs).toBe('unit');
    expect((await service.detail(financeHead, shared.id)).actions.sendToClerk).toBe(true);
    // Người soạn đổi sang cả phòng khi đang soạn.
    const switched = await service.update(accountant, personal.id, { sentAs: 'unit' });
    expect(switched.sentAs).toBe('unit');
    await expect(service.createOutgoing(accountant, { subject: 'X', recipient: 'Y', sentAs: 'team' as never })).rejects.toThrow('Gửi với danh nghĩa');
  });
});

describe('Đôn đốc: người đang chờ bước hiện tại', () => {
  it('người giao bước, người làm bước kế tiếp, phòng chủ trì (còn phối hợp chưa gửi) đôn đốc được; người ngoài thì không', async () => {
    const { service, outbox } = setup();
    await service.saveWorkflow(configurer, undefined, {
      name: 'TGĐ giao, phòng ban, TGĐ duyệt',
      direction: 'incoming',
      isDefault: true,
      steps: [
        { key: 'give', name: 'TGĐ giao phòng ban', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } },
        { key: 'p', name: 'Phòng ban xử lý', type: 'process' },
        { key: 'sign', name: 'Phó TGĐ duyệt', type: 'approve', approver: { type: 'users', userIds: ['u-leader-2'] } },
      ],
    });
    const letter = await service.create(clerk, intake);
    await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal' });
    const processing = await service.approve(leader, letter.id, {
      units: [{ unitId: 'unit-finance', role: 'lead' }, { unitId: 'unit-legal', role: 'support', handlerUserId: 'u-lawyer' }],
    });
    // TGĐ (người giao) và Phó TGĐ (bước kế tiếp, xem được mọi công văn) chờ phòng ban; phòng chủ trì chờ Pháp chế.
    expect((await service.detail(leader, letter.id)).actions.remind).toBe(true);
    expect((await service.detail(actor('u-leader-2', { canReadAll: true }), letter.id)).actions.remind).toBe(true);
    expect((await service.detail(actor('u-outsider', { canReadAll: true }), letter.id)).actions.remind).toBe(false);
    expect((await service.detail(accountant, letter.id)).actions.remind).toBe(true);
    expect((await service.detail(lawyer, letter.id)).actions.remind).toBe(false);
    await service.remind(accountant, letter.id, { reason: 'other', note: 'Pháp chế gửi ý kiến để phòng tổng hợp.' });
    // Không chọn phòng: nhắc các phòng còn lại, trừ phòng của người nhắc.
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(['u-lawyer']);
    expect(processing.stage).toBe('processing');
  });
});

describe('Phòng ban xử lý: không chặn thứ tự gửi', () => {
  const flow = async () => {
    const ctx = setup();
    await ctx.service.saveWorkflow(configurer, undefined, {
      name: 'TGĐ giao, phòng ban, TGĐ duyệt',
      direction: 'incoming',
      isDefault: true,
      steps: [
        { key: 'give', name: 'TGĐ giao phòng ban', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } },
        { key: 'p', name: 'Phòng ban xử lý', type: 'process' },
        { key: 'sign', name: 'Phó TGĐ duyệt', type: 'approve', approver: { type: 'users', userIds: ['u-leader-2'] } },
      ],
    });
    const letter = await ctx.service.create(clerk, intake);
    await ctx.service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal' });
    const processing = await ctx.service.approve(leader, letter.id, {
      units: [{ unitId: 'unit-finance', role: 'lead' }, { unitId: 'unit-legal', role: 'support', handlerUserId: 'u-lawyer' }],
    });
    return { ...ctx, letter: processing };
  };
  const leadNotices = (outbox: { type: string }[]) => outbox.filter((event) => event.type === CORRESPONDENCE_EVENTS.assigned).length;

  it('chủ trì gửi trước: chưa qua bước, phối hợp gửi xong thì qua; không báo chủ trì "tổng hợp" nữa', async () => {
    const { service, outbox, letter } = await flow();
    const [finance, legal] = letter.assignments;
    expect((await service.respond(accountant, letter.id, finance.id, { note: 'Đã lập báo cáo.' })).stage).toBe('processing');
    const before = leadNotices(outbox);
    const next = await service.respond(lawyer, letter.id, legal.id, { note: 'Đã rà soát.' });
    expect(next).toMatchObject({ stage: 'reviewing', currentStepName: 'Phó TGĐ duyệt' });
    expect(leadNotices(outbox)).toBe(before);
  });

  it('phối hợp gửi trước, chủ trì chưa gửi: báo phòng chủ trì; chủ trì gửi xong thì qua bước', async () => {
    const { service, outbox, letter } = await flow();
    const [finance, legal] = letter.assignments;
    expect((await service.respond(lawyer, letter.id, legal.id, { note: 'Đã rà soát.' })).stage).toBe('processing');
    expect(outbox.at(-1)).toMatchObject({ type: CORRESPONDENCE_EVENTS.assigned });
    expect(outbox.at(-1)?.payload['recipientUserIds']).toEqual(expect.arrayContaining(['u-fin-head', 'u-accountant']));
    expect((await service.respond(accountant, letter.id, finance.id, { note: 'Đã tổng hợp.' })).stage).toBe('reviewing');
  });
});

describe('Sổ theo dõi công văn (báo cáo)', () => {
  it('công văn đến theo số đến, kèm người nhận; công văn đi đã ban hành trước, dự thảo sau; theo năm; người ngoài không xem được', async () => {
    const { service } = setup();
    const first = await dispatched(service);
    await service.respond(accountant, first.id, first.assignments[0].id, { note: 'Đã đối chiếu.' });
    const second = await service.create(clerk, { ...intake, addressedTo: 'Công đoàn', addressedUserId: 'u-lawyer' });
    await service.create(clerk, { ...intake, receivedOn: '2025-12-30', dueOn: '2026-01-05' });
    const incoming = await service.ledger(clerk, 'incoming', 2026);
    expect(incoming.map((item) => item.id)).toEqual([first.id, second.id]);
    // Người nhận: người xử lý của phòng (đã gửi kết quả hay được phân công); người nhận đích danh.
    expect(incoming[0].receiverNames).toEqual(['Kế toán', 'Pháp chế']);
    expect(incoming[1].receiverNames).toEqual(['Công đoàn', 'Pháp chế']);
    expect((await service.ledger(clerk, 'incoming', 2025)).map((item) => item.incomingNo)).toEqual(['01/CVĐ']);

    const draft = await service.createOutgoing(accountant, { subject: 'Dự thảo', recipient: 'Sở', kind: 'quick' });
    const issued = await service.createOutgoing(accountant, { subject: 'Thông báo', recipient: 'Toàn công ty', kind: 'quick' });
    await service.sendToClerk(accountant, issued.id, {});
    await service.submit(clerk, issued.id, {});
    await service.publish(clerk, issued.id, { recipient: 'Toàn công ty', copyCount: 2 });
    const outgoing = await service.ledger(clerk, 'outgoing', 2026);
    expect(outgoing.map((item) => [item.id, item.outgoingNo])).toEqual([
      [issued.id, '01/CV'],
      [draft.id, undefined],
    ]);
    expect(outgoing[0]).toMatchObject({ copyCount: 2, recipient: 'Toàn công ty' });
    await expect(service.ledger(lawyer, 'incoming', 2026)).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    await expect(service.ledger(clerk, 'sideways', 2026)).rejects.toThrow('Luồng công văn');
    await expect(service.ledger(clerk, 'incoming', 2026, true)).rejects.toThrow('Bạn không có quyền xuất sổ công văn.');
    await expect(service.list(clerk, { box: 'incoming' }, true)).rejects.toThrow('Bạn không có quyền xuất sổ công văn.');
    const exporter = { ...clerk, canExportLedger: true };
    expect(await service.ledger(exporter, 'incoming', 2026, true)).toEqual(incoming);
    expect(await service.list(exporter, { box: 'incoming' }, true)).toEqual(await service.list(clerk, { box: 'incoming' }));
    await expect(service.ledger({ ...lawyer, canExportLedger: true }, 'incoming', 2026, true)).rejects.toThrow(
      'Bạn không có quyền xem sổ theo dõi công văn.',
    );
  });
});

describe('Chọn quy trình riêng cho công văn lúc tạo', () => {
  it('không chọn thì theo cấu hình; chọn thì công văn chạy đúng quy trình đó, kể cả khi trả về ô đầu; quy trình ngừng dùng thì báo', async () => {
    const { service } = setup();
    const special = await service.saveWorkflow(configurer, undefined, {
      name: 'Qua Giám đốc trực tiếp',
      direction: 'incoming',
      steps: [{ key: 'd', name: 'Giám đốc xem', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } }],
    });
    const outgoingFlow = (await service.config(configurer)).workflows.find((item) => item.direction === 'outgoing') as Workflow;
    await expect(service.create(clerk, { ...intake, workflowId: outgoingFlow.id })).rejects.toThrow('không còn dùng hay không đúng luồng');
    const normal = await service.create(clerk, intake);
    expect(normal).toMatchObject({ workflowName: 'Xem xét công văn đến', chosenWorkflowId: undefined });
    const chosen = await service.create(clerk, { ...intake, workflowId: special.id });
    expect(chosen).toMatchObject({ workflowName: 'Qua Giám đốc trực tiếp', chosenWorkflowId: special.id });
    expect(chosen.flow.map((node) => node.label)).toContain('Giám đốc xem');
    const directing = await service.dispatch(clerk, chosen.id, { kind: 'finance', urgency: 'normal' });
    expect(directing).toMatchObject({ currentStepName: 'Giám đốc xem', workflowName: 'Qua Giám đốc trực tiếp' });
    // Trả về ô đầu rồi chuyển lại: vẫn quy trình đã chọn.
    await service.returnLetter(leader, chosen.id, { target: 'clerk', reason: 'Phân loại lại.' });
    expect((await service.dispatch(clerk, chosen.id, { kind: 'finance', urgency: 'normal' })).currentStepName).toBe('Giám đốc xem');

    // Văn thư đổi quy trình lúc phân loại.
    const changed = await service.dispatch(clerk, normal.id, { kind: 'finance', urgency: 'normal', workflowId: special.id });
    expect(changed).toMatchObject({ currentStepName: 'Giám đốc xem', chosenWorkflowId: special.id });

    // Quy trình đã chọn ngừng dùng: báo khi chuyển bước.
    const later = await service.create(clerk, { ...intake, workflowId: special.id });
    await service.saveWorkflow(configurer, special.id, { name: special.name, direction: 'incoming', isActive: false, steps: special.steps });
    await expect(service.dispatch(clerk, later.id, { kind: 'finance', urgency: 'normal' })).rejects.toThrow('không còn dùng');
  });

  it('công văn đi: chọn quy trình lúc soạn, đổi được lúc gửi đi', async () => {
    const { service } = setup();
    const quick = await service.saveWorkflow(configurer, undefined, {
      name: 'Đi nhanh',
      direction: 'outgoing',
      steps: [{ key: 'sign', name: 'Giám đốc ký', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } }],
    });
    const draft = await service.createOutgoing(accountant, { subject: 'Báo cáo', recipient: 'Sở', kind: 'finance', workflowId: quick.id });
    expect(draft).toMatchObject({ chosenWorkflowId: quick.id, workflowName: 'Đi nhanh' });
    const sent = await service.sendToClerk(accountant, draft.id, {});
    expect(sent).toMatchObject({ stage: 'reviewing', currentStepName: 'Giám đốc ký' });
    const other = await service.createOutgoing(accountant, { subject: 'Khác', recipient: 'Sở', kind: 'finance' });
    expect((await service.sendToClerk(accountant, other.id, { workflowId: quick.id })).currentStepName).toBe('Giám đốc ký');
  });
});

describe('Xoá quy trình', () => {
  it('công văn đã xoá không chặn; loại văn bản đang gắn, công văn còn đó thì báo rõ cái gì đang dùng', async () => {
    const { service } = setup();
    const tax = await service.saveWorkflow(configurer, undefined, {
      name: 'Quy trình công văn đến của tài chính - thuế',
      direction: 'incoming',
      steps: [{ key: 'a', name: 'Lãnh đạo duyệt', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } }],
    });
    // Công văn chạy theo quy trình, rồi huỷ, xoá.
    const letter = await service.create(clerk, { ...intake, workflowId: tax.id });
    await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal' });
    await expect(service.deleteWorkflow(configurer, tax.id)).rejects.toThrow(
      'Không xoá được "Quy trình công văn đến của tài chính - thuế": có 1 công văn đã chạy hay đang chọn quy trình này (01/CVĐ). Công văn đã chạy cần giữ lịch sử, hãy ngừng dùng quy trình.',
    );
    await service.cancel(clerk, letter.id, { reason: 'Nhập nhầm.' });
    await service.remove(clerk, letter.id);
    // Gắn với loại văn bản: báo tên loại.
    const { catalog } = await service.config(configurer);
    const finance = catalog.find((item) => item.code === 'finance') as CatalogItem;
    await service.saveCatalogItem(configurer, finance.id, { ...finance, workflowId: tax.id });
    await expect(service.deleteWorkflow(configurer, tax.id)).rejects.toThrow('đang gắn với loại văn bản Tài chính – thuế (gỡ ở Cấu hình, Danh mục)');
    await service.saveCatalogItem(configurer, finance.id, { ...finance, workflowId: null });
    await expect(service.deleteWorkflow(configurer, tax.id)).resolves.toBeUndefined();
    expect((await service.config(configurer)).workflows.some((item) => item.id === tax.id)).toBe(false);
  });
});

describe('Ô đầu, ô cuối cấu hình được', () => {
  it('tự chuyển bước đầu khi vào sổ: giao phòng ban gợi ý của loại văn bản', async () => {
    const { service, outbox } = setup();
    await service.saveCatalogItem(configurer, 'letter_type-finance', {
      kind: 'letter_type',
      code: 'finance',
      name: 'Tài chính – thuế',
      defaultDueDays: 7,
      defaultUnitIds: ['unit-finance', 'unit-legal'],
    });
    await service.saveWorkflow(configurer, undefined, {
      name: 'Vào sổ là giao',
      direction: 'incoming',
      isDefault: true,
      autoStart: true,
      steps: [{ key: 'p', name: 'Phòng ban xử lý', type: 'process' }],
    });
    const letter = await service.create(clerk, intake);
    expect(letter).toMatchObject({ stage: 'processing' });
    expect(letter.assignments.map((item) => [item.unitName, item.role])).toEqual([
      ['Phòng Kế toán', 'lead'],
      ['Phòng Pháp chế', 'support'],
    ]);
    expect(outbox.some((event) => event.type === CORRESPONDENCE_EVENTS.assigned)).toBe(true);
    // Loại văn bản không có phòng gợi ý: văn thư chuyển tay như thường.
    expect((await service.create(clerk, { ...intake, kind: 'quick' })).stage).toBe('received');
  });

  it('người làm ô cuối theo cấu hình, không cấp số hồ sơ khi tắt lưu trữ', async () => {
    const { service } = setup();
    await expect(
      service.saveWorkflow(configurer, undefined, {
        name: 'Sai',
        direction: 'incoming',
        endActor: { type: 'choose', pool: 'leaders' },
        steps: [],
      }),
    ).rejects.toThrow('Ô cuối không dùng được luật');
    await service.saveWorkflow(configurer, undefined, {
      name: 'Pháp chế chốt',
      direction: 'incoming',
      isDefault: true,
      endName: 'Pháp chế hoàn tất',
      endActor: { type: 'users', userIds: ['u-legal-head'] },
      archive: false,
      steps: [{ key: 'p', name: 'Phòng ban xử lý', type: 'process' }],
    });
    const letter = await service.create(clerk, intake);
    const processing = await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-finance' }] });
    const closing = await service.respond(accountant, letter.id, processing.assignments[0].id, { note: 'Xong.' });
    expect(closing).toMatchObject({ stage: 'closing' });
    expect(closing.flow.at(-1)).toMatchObject({ label: 'Pháp chế hoàn tất', state: 'current', people: 'TP Pháp chế' });
    expect((await service.detail(clerk, letter.id)).actions.complete).toBe(false);
    expect((await service.detail(legalHead, letter.id)).actions.complete).toBe(true);
    expect((await service.list(legalHead, { box: 'mine' })).map((item) => item.id)).toContain(letter.id);
    const done = await service.complete(legalHead, letter.id, {});
    expect(done).toMatchObject({ stage: 'archived', stageLabel: 'Đã hoàn tất', archiveCode: undefined });
  });

  it('tự hoàn tất / tự ban hành khi xong bước cuối', async () => {
    const { service } = setup();
    await service.saveWorkflow(configurer, undefined, {
      name: 'Tự hoàn tất',
      direction: 'incoming',
      isDefault: true,
      autoEnd: true,
      steps: [{ key: 'p', name: 'Phòng ban xử lý', type: 'process' }],
    });
    const letter = await service.create(clerk, intake);
    const processing = await service.dispatch(clerk, letter.id, { kind: 'finance', urgency: 'normal', units: [{ unitId: 'unit-finance' }] });
    const done = await service.respond(accountant, letter.id, processing.assignments[0].id, { note: 'Xong.' });
    expect(done).toMatchObject({ stage: 'archived', archiveCode: 'HS-2026-0001' });
    expect(done.history.at(-1)?.summary).toBe('Tự động: Hoàn tất; lưu trữ hồ sơ số HS-2026-0001');

    await service.saveWorkflow(configurer, undefined, {
      name: 'Duyệt là ban hành',
      direction: 'outgoing',
      isDefault: true,
      autoEnd: true,
      steps: [{ key: 'a', name: 'Lãnh đạo duyệt', type: 'approve', approver: { type: 'users', userIds: ['u-leader'] } }],
    });
    const draft = await service.createOutgoing(accountant, { subject: 'Thông báo', recipient: 'Toàn công ty', kind: 'finance' });
    await service.sendToClerk(accountant, draft.id, {});
    const issued = await service.approve(leader, draft.id, {});
    expect(issued).toMatchObject({ stage: 'archived', outgoingNo: '01/CV', recipient: 'Toàn công ty', deliveryStatus: 'sent' });
  });
});

describe('Tệp kèm: lưu ở Hệ dùng chung, có phiên bản', () => {
  it('xếp vào thư mục năm / luồng / hồ sơ của công văn; tệp sau vào thẳng thư mục hồ sơ', async () => {
    const { service, created } = setup();
    const letter = await service.create(clerk, intake);
    const ticket = await service.createAttachment(clerk, letter.id, {
      kind: 'incoming',
      fileName: 'scan.pdf',
      contentType: 'application/pdf',
      sizeBytes: 1024,
    });
    expect(ticket).toMatchObject({ uploadUrl: 'https://files.example/1', attachment: { versionNo: 1, canVersion: true } });
    expect(created[0]).toMatchObject({ rootName: CORRESPONDENCE_FILING_ROOT, partner: 'Sở Tài chính TP. Đà Nẵng' });
    expect(created[0].path?.map((segment) => segment.name)).toEqual([
      '2026',
      'Công văn đến',
      '01/CVĐ - Yêu cầu giải trình số liệu quyết toán thuế TNDN năm 2025',
    ]);
    await service.createAttachment(clerk, letter.id, { kind: 'reference', fileName: 'b.pdf', contentType: 'application/pdf', sizeBytes: 1 });
    expect(created[1]).toMatchObject({ folderId: 'folder-1' });
    expect(created[1].path).toBeUndefined();

    const draft = await service.createOutgoing(accountant, { subject: 'Giải trình', recipient: 'Sở Tài chính' });
    await service.createAttachment(accountant, draft.id, { kind: 'draft', fileName: 'du-thao.docx', contentType: 'application/msword', sizeBytes: 5 });
    expect(created[2].path?.map((segment) => segment.name)).toEqual(['2026', 'Công văn đi', '1/DT - Giải trình']);
  });

  it('phòng ban đính kèm kết quả cho phòng mình; tải phiên bản mới, phiên bản cũ giữ ở kho', async () => {
    const { service, versions } = setup();
    const letter = await dispatched(service);
    const [finance, legal] = letter.assignments;
    await expect(
      service.createAttachment(accountant, letter.id, { kind: 'draft', assignmentId: legal.id, fileName: 'a.docx', contentType: 'x', sizeBytes: 1 }),
    ).rejects.toBeInstanceOf(CorrespondenceValidationError);
    const ticket = await service.createAttachment(accountant, letter.id, {
      kind: 'draft',
      assignmentId: finance.id,
      fileName: 'ket-qua.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 100,
    });
    await service.completeAttachment(accountant, letter.id, ticket.attachment.id, 100);
    await expect(
      service.addAttachmentVersion(lawyer, letter.id, ticket.attachment.id, { fileName: 'x.docx', contentType: 'x', sizeBytes: 1 }),
    ).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    const version = await service.addAttachmentVersion(financeHead, letter.id, ticket.attachment.id, {
      fileName: 'ket-qua-v2.docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 120,
      note: 'Sửa số liệu',
    });
    expect(version.attachment).toMatchObject({ versionNo: 2, fileName: 'ket-qua-v2.docx', sizeBytes: undefined, uploadedBy: 'u-fin-head' });
    expect(versions).toEqual([{ documentId: 'doc-1', fileName: 'ket-qua-v2.docx' }]);
    await service.completeAttachment(financeHead, letter.id, ticket.attachment.id, 120);
    const detail = await service.detail(accountant, letter.id);
    expect(detail.attachments[0]).toMatchObject({ versionNo: 2, sizeBytes: 120, canVersion: true });
    expect(detail.history.at(-1)).toMatchObject({ action: 'version' });
  });

  it('đính kèm tệp ở bước đang xử lý: tải xong thì báo người khác ở bước đó (không báo người tải, không báo lại khi gọi xong lần nữa); phiên bản mới báo lại', async () => {
    const { service, outbox } = setup();
    const letter = await dispatched(service);
    const [finance] = letter.assignments;
    const ticket = await service.createAttachment(accountant, letter.id, {
      kind: 'draft',
      assignmentId: finance.id,
      fileName: 'ket-qua.docx',
      contentType: 'application/msword',
      sizeBytes: 100,
    });
    // Mới xin tải lên (chưa xong): chưa báo.
    expect(outbox.filter((event) => event.type === CORRESPONDENCE_EVENTS.attached)).toHaveLength(0);
    await service.completeAttachment(accountant, letter.id, ticket.attachment.id, 100);
    const attached = outbox.filter((event) => event.type === CORRESPONDENCE_EVENTS.attached);
    expect(attached).toHaveLength(1);
    const payload = attached[0].payload as { recipientUserIds: string[]; summary: string; fileName: string };
    // Hai phòng được giao: trưởng đơn vị Kế toán, người xử lý và trưởng đơn vị Pháp chế; người tải lên không nhận.
    expect([...payload.recipientUserIds].sort()).toEqual(['u-fin-head', 'u-lawyer', 'u-legal-head']);
    expect(payload.summary).toContain('ket-qua.docx');
    expect(payload.summary).toContain('Phòng ban xử lý');
    expect(payload.fileName).toBe('ket-qua.docx');
    // Gọi "xong" lần nữa (thử lại mạng): không báo trùng.
    await service.completeAttachment(accountant, letter.id, ticket.attachment.id, 100);
    expect(outbox.filter((event) => event.type === CORRESPONDENCE_EVENTS.attached)).toHaveLength(1);
    // Phiên bản mới do trưởng phòng tải: báo lại, lần này người kế toán nhận.
    await service.addAttachmentVersion(financeHead, letter.id, ticket.attachment.id, { fileName: 'ket-qua-v2.docx', contentType: 'application/msword', sizeBytes: 120 });
    await service.completeAttachment(financeHead, letter.id, ticket.attachment.id, 120);
    const again = outbox.filter((event) => event.type === CORRESPONDENCE_EVENTS.attached);
    expect(again).toHaveLength(2);
    expect((again[1].payload as { recipientUserIds: string[] }).recipientUserIds).toContain('u-accountant');
    expect((again[1].payload as { recipientUserIds: string[] }).recipientUserIds).not.toContain('u-fin-head');
  });

  it('ở bước phòng ban: gửi kết quả, trao đổi đều báo các phòng chủ trì / phối hợp khác (trưởng đơn vị, người xử lý)', async () => {
    const { service, outbox } = setup();
    const letter = await dispatched(service);
    const [finance] = letter.assignments;
    await service.comment(accountant, letter.id, { body: 'Pháp chế xem giúp điều 3.' });
    const commented = outbox.filter((event) => event.type === CORRESPONDENCE_EVENTS.commented).at(-1);
    expect(commented?.payload['recipientUserIds']).toEqual(expect.arrayContaining(['u-fin-head', 'u-lawyer', 'u-legal-head']));
    expect(commented?.payload['recipientUserIds']).not.toContain('u-accountant');
    await service.respond(accountant, letter.id, finance.id, { note: 'Đã đối chiếu số liệu.' });
    const responded = outbox.filter((event) => event.type === CORRESPONDENCE_EVENTS.responded);
    expect(responded).toHaveLength(1);
    expect([...(responded[0].payload['recipientUserIds'] as string[])].sort()).toEqual(['u-lawyer', 'u-legal-head']);
    expect(String(responded[0].payload['summary'])).toContain('Đã đối chiếu số liệu.');
  });

  it('văn thư đính kèm khi đang tiếp nhận (chưa giao): không báo ai', async () => {
    const { service, outbox } = setup();
    const letter = await service.create(clerk, intake);
    const ticket = await service.createAttachment(clerk, letter.id, { kind: 'incoming', fileName: 'scan.pdf', contentType: 'application/pdf', sizeBytes: 1 });
    await service.completeAttachment(clerk, letter.id, ticket.attachment.id, 1);
    expect(outbox.filter((event) => event.type === CORRESPONDENCE_EVENTS.attached)).toHaveLength(0);
  });

  it('xem trước lấy URL chế độ xem; tệp chưa tải xong thì chưa mở được', async () => {
    const { service } = setup();
    const letter = await service.create(clerk, intake);
    const ticket = await service.createAttachment(clerk, letter.id, { kind: 'incoming', fileName: 'scan.pdf', contentType: 'application/pdf', sizeBytes: 1 });
    await expect(service.download(clerk, letter.id, ticket.attachment.id, 'preview')).rejects.toThrow('chưa tải lên xong');
    await service.completeAttachment(clerk, letter.id, ticket.attachment.id, 1);
    await expect(service.download(clerk, letter.id, ticket.attachment.id, 'preview')).resolves.toMatchObject({ contentType: 'application/pdf' });
    await expect(service.download(outsider, letter.id, ticket.attachment.id, 'preview')).rejects.toBeInstanceOf(LetterNotFoundError);
  });
});

describe('Cây lưu trữ', () => {
  it('năm › công văn đến / đi › hồ sơ › tệp, chỉ công văn người xem thấy, bỏ công văn đã huỷ', async () => {
    const { service } = setup();
    const letter = await dispatched(service);
    await service.createAttachment(clerk, letter.id, { kind: 'incoming', fileName: 'scan.pdf', contentType: 'application/pdf', sizeBytes: 1 });
    await service.createAttachment(accountant, letter.id, {
      kind: 'draft',
      assignmentId: letter.assignments[0].id,
      fileName: 'ket-qua.xlsx',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sizeBytes: 1,
    });
    await service.createOutgoing(accountant, { subject: 'Giải trình', recipient: 'Sở Tài chính' });
    const cancelled = await service.create(clerk, { ...intake, subject: 'Trùng' });
    await service.cancel(clerk, cancelled.id, { reason: 'Trùng.' });

    const tree = await service.archiveTree(clerk);
    expect(tree.rootName).toBe(CORRESPONDENCE_FILING_ROOT);
    expect(tree.years.map((year) => year.year)).toEqual([2026]);
    expect(tree.years[0].groups.map((group) => [group.label, group.dossiers.map((dossier) => dossier.folderName)])).toEqual([
      ['Công văn đến', ['01/CVĐ - Yêu cầu giải trình số liệu quyết toán thuế TNDN năm 2025']],
      ['Công văn đi', ['1/DT - Giải trình']],
    ]);
    expect(tree.years[0].groups[0].dossiers[0].files.map((file) => [file.fileName, file.unitName])).toEqual([
      ['scan.pdf', undefined],
      ['ket-qua.xlsx', 'Phòng Kế toán'],
    ]);
    const forLawyer = await service.archiveTree(lawyer);
    expect(forLawyer.years[0].groups.map((group) => group.label)).toEqual(['Công văn đến']);
    expect((await service.archiveTree(outsider)).years).toEqual([]);
  });
});

describe('Người làm văn thư được chỉ định', () => {
  it('làm được việc văn thư, nhận thông báo thay người giữ quyền, tên hiện ở bước của văn thư', async () => {
    const { service, outbox, setSettings } = setup();
    setSettings({ clerkUserIds: ['u-lawyer'] });
    // Người được chỉ định làm được việc văn thư dù chưa có quyền trong Phân quyền.
    expect((await service.status(lawyer)).capabilities).toMatchObject({ canRegister: true, canPublish: true, canCreateOutgoing: true });
    const draft = await service.createOutgoing(accountant, { subject: 'Giải trình', recipient: 'Sở Tài chính', kind: 'finance' });
    expect(draft.flow[1]).toMatchObject({ label: 'Văn thư kiểm tra', people: 'Pháp chế' });
    expect(draft.flow.at(-1)).toMatchObject({ label: 'Văn thư ban hành, lưu trữ', people: 'Pháp chế' });
    await service.sendToClerk(accountant, draft.id, {});
    expect(outbox.at(-1)).toMatchObject({
      type: CORRESPONDENCE_EVENTS.sentToClerk,
      payload: { recipientUserIds: ['u-lawyer'], notifyPermissions: [] },
    });
    // Việc chờ văn thư: chỉ người được chỉ định thấy trong "Cần tôi xử lý"; văn thư khác vẫn làm thay được.
    expect((await service.list(lawyer, { box: 'mine' })).map((item) => item.id)).toEqual([draft.id]);
    expect(await service.list(clerk, { box: 'mine' })).toEqual([]);
    const submitted = await service.submit(lawyer, draft.id, {});
    expect(submitted.flow[1]).toMatchObject({ state: 'done', people: 'Pháp chế' });
  });

  it('chỉ chọn được người dùng đang hoạt động, tối đa 10 người', async () => {
    const { service } = setup();
    await expect(
      service.saveSettings(configurer, { ...DEFAULT_CORRESPONDENCE_SETTINGS, clerkUserIds: ['u-ghost'] }),
    ).rejects.toThrow('không còn hoạt động');
    await expect(
      service.saveSettings(configurer, { ...DEFAULT_CORRESPONDENCE_SETTINGS, clerkUserIds: Array.from({ length: 11 }, (_, index) => `u-${index}`) }),
    ).rejects.toThrow('tối đa 10');
    const saved = await service.saveSettings(configurer, { ...DEFAULT_CORRESPONDENCE_SETTINGS, clerkUserIds: ['u-clerk', 'u-clerk', 'u-lawyer'] });
    expect(saved.clerkUserIds).toEqual(['u-clerk', 'u-lawyer']);
  });
});

describe('Cấu hình động', () => {
  it('quy trình theo luồng, mỗi luồng một mặc định; không đổi được luồng của quy trình đã có', async () => {
    const { service, workflows } = setup();
    await expect(service.saveWorkflow(configurer, undefined, { name: 'x', steps: [] } as never)).rejects.toThrow('Luồng công văn');
    const saved = await service.saveWorkflow(configurer, undefined, {
      name: 'Đi nhanh',
      direction: 'outgoing',
      isDefault: true,
      steps: [{ key: 'a', name: 'TGĐ duyệt', approver: { type: 'users', userIds: ['u-leader'] }, rejectTo: 'clerk' }],
    });
    expect(saved).toMatchObject({ direction: 'outgoing', isDefault: true });
    expect(saved.steps[0]).toMatchObject({ rejectTo: 'clerk' });
    expect(workflows.find((item) => item.id === 'wf-in')?.isDefault).toBe(true);
    expect(workflows.find((item) => item.id === 'wf-out')?.isDefault).toBe(false);
    await expect(service.saveWorkflow(configurer, saved.id, { ...saved, direction: 'incoming' })).rejects.toThrow('Không đổi được luồng');
    await expect(
      service.saveWorkflow(configurer, undefined, {
        name: 'Sai',
        direction: 'incoming',
        steps: [{ key: 'a', name: 'A', approver: { type: 'users', userIds: ['u'] }, rejectTo: 'nowhere' as never }],
      }),
    ).rejects.toThrow('nơi trả về khi không đạt không hợp lệ');
    await expect(service.saveWorkflow(leader, undefined, { name: 'x', direction: 'incoming', steps: [] })).rejects.toBeInstanceOf(
      CorrespondenceForbiddenError,
    );
  });

  it('loại văn bản gắn quy trình đúng luồng và phòng ban gợi ý', async () => {
    const { service } = setup();
    await expect(
      service.saveCatalogItem(configurer, undefined, { kind: 'letter_type', code: 'contract', name: 'Hợp đồng', outgoingWorkflowId: 'wf-in' }),
    ).rejects.toThrow('Quy trình công văn đi được chọn không còn.');
    const saved = await service.saveCatalogItem(configurer, undefined, {
      kind: 'letter_type',
      code: 'contract',
      name: 'Hợp đồng',
      workflowId: 'wf-none',
      outgoingWorkflowId: 'wf-out-none',
      defaultUnitIds: ['unit-legal', 'unit-legal'],
    });
    expect(saved).toMatchObject({ workflowId: 'wf-none', outgoingWorkflowId: 'wf-out-none', defaultUnitIds: ['unit-legal'] });
  });

  it('thêm nhanh danh mục lúc nhập: văn thư và người cấu hình thêm được, mã tự sinh, không tạo trùng tên', async () => {
    const { service } = setup();
    await expect(service.quickAddCatalogItem(accountant, { kind: 'letter_type', name: 'Tờ trình' })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    const added = await service.quickAddCatalogItem(clerk, { kind: 'letter_type', name: '  Chỉ đạo - điều  hành ' });
    expect(added).toMatchObject({ kind: 'letter_type', code: 'chi-dao-dieu-hanh', name: 'Chỉ đạo - điều hành', isActive: true });
    const again = await service.quickAddCatalogItem(configurer, { kind: 'letter_type', name: 'chỉ đạo - ĐIỀU HÀNH' });
    expect(again.id).toBe(added.id);
    const other = await service.quickAddCatalogItem(configurer, { kind: 'urgency', name: 'Hoả tốc' });
    expect(other).toMatchObject({ kind: 'urgency', code: 'hoa-toc' });
    await expect(service.quickAddCatalogItem(clerk, { kind: 'letter_type', name: ' ' })).rejects.toBeInstanceOf(CorrespondenceValidationError);
  });

  it('cách giao phòng ban lưu trong cấu hình sổ', async () => {
    const { service } = setup();
    const saved = await service.saveSettings(configurer, { ...DEFAULT_CORRESPONDENCE_SETTINGS, dispatchMode: 'handler' });
    expect(saved.dispatchMode).toBe('handler');
    await expect(service.saveSettings(configurer, { ...DEFAULT_CORRESPONDENCE_SETTINGS, dispatchMode: 'x' as never })).rejects.toThrow(
      'Cách giao phòng ban',
    );
  });
});

describe('Báo cáo', () => {
  it('đếm công văn đến, đi, đã xong, trễ hạn theo tháng, loại văn bản và phòng ban', async () => {
    const { service } = setup();
    await dispatched(service);
    await service.createOutgoing(accountant, { subject: 'Giải trình', recipient: 'Sở Tài chính', kind: 'finance' });
    const cancelled = await service.create(clerk, intake);
    await service.cancel(clerk, cancelled.id, { reason: 'Trùng.' });
    const report = await service.report(clerk);
    expect(report.year).toBe(2026);
    expect(report.totals).toEqual({ incoming: 1, outgoing: 1, completed: 0, open: 2, late: 0 });
    expect(report.byMonth[10]).toMatchObject({ label: 'Tháng 11', incoming: 1, outgoing: 1 });
    expect(report.byType).toEqual([expect.objectContaining({ label: 'Tài chính – thuế', incoming: 1, outgoing: 1 })]);
    expect(report.byUnit.map((row) => [row.label, row.incoming, row.outgoing])).toEqual([
      ['Phòng Kế toán', 1, 1],
      ['Phòng Pháp chế', 1, 0],
    ]);
    await expect(service.report(accountant)).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    await expect(service.report(clerk, '1999')).rejects.toThrow('Năm báo cáo không hợp lệ.');
  });
});

describe('flowOf', () => {
  it('công văn đã huỷ giữ các bước đã xong', () => {
    const nodes = flowOf('incoming', 'cancelled', [
      { seq: 1, name: 'A', status: 'done' },
      { seq: 2, name: 'B', status: 'skipped' },
    ]);
    expect(nodes.map((node) => node.state)).toEqual(['done', 'done', 'todo', 'todo']);
  });
});

describe('Chặn tự nâng quyền và đường lấy số lượng lớn (VT-01, VT-02, VT-03, VT-04, VT-09)', () => {
  const configOnly = actor('u-outsider', { canConfigure: true });
  const manager = actor('u-manage', { canConfigure: true, canManageDelegations: true, canManage: true });
  const admin = actor('u-admin', { isTenantAdmin: true });
  const delegator = actor('u-lawyer', { canManageDelegations: true });

  it('VT-01: người chỉ có cấu hình không đổi được danh sách người làm văn thư; quản trị văn thư và quản trị tenant đổi được, có nhật ký', async () => {
    const { service, audits } = setup();
    await expect(service.saveSettings(configOnly, { ...DEFAULT_CORRESPONDENCE_SETTINGS, clerkUserIds: ['u-outsider'] })).rejects.toThrow(
      'Chỉ quản trị văn thư hoặc quản trị tenant mới đổi được danh sách người làm văn thư.',
    );
    const saved = await service.saveSettings(manager, { ...DEFAULT_CORRESPONDENCE_SETTINGS, clerkUserIds: ['u-lawyer'] });
    expect(saved.clerkUserIds).toEqual(['u-lawyer']);
    expect(audits).toEqual([expect.objectContaining({ userId: 'u-manage', kind: 'settings.clerks', details: { before: [], after: ['u-lawyer'] } })]);
    // Lưu lại mà không đổi danh sách (cách giao diện luôn gửi cả cấu hình): người cấu hình vẫn lưu được mục khác.
    const again = await service.saveSettings(configOnly, { ...saved, incomingSuffix: 'CVD' });
    expect(again).toMatchObject({ clerkUserIds: ['u-lawyer'], incomingSuffix: 'CVD' });
    await expect(service.saveSettings(configOnly, { ...saved, clerkUserIds: [] })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    const byAdmin = await service.saveSettings(admin, { ...saved, clerkUserIds: ['u-lawyer', 'u-clerk'] });
    expect(byAdmin.clerkUserIds).toEqual(['u-lawyer', 'u-clerk']);
    expect(audits.map((entry) => entry.kind)).toEqual(['settings.clerks', 'settings', 'settings.clerks', 'settings']);
    expect((await service.status(manager)).capabilities.canAssignClerks).toBe(true);
    expect((await service.status(configOnly)).capabilities.canAssignClerks).toBe(false);
  });

  it('VT-01: bỏ cờ mật của độ mật đang có chỉ quản trị làm được; thêm nhanh độ mật cần quyền cấu hình', async () => {
    const { service, audits } = setup();
    const confidential = (await service.config(configOnly)).catalog.find((item) => item.kind === 'confidentiality' && item.code === 'confidential');
    expect(confidential?.restricted).toBe(true);
    const lowered = { kind: 'confidentiality' as const, code: 'confidential', name: 'Mật', restricted: false };
    await expect(service.saveCatalogItem(configOnly, confidential?.id, lowered)).rejects.toThrow('Chỉ quản trị văn thư hoặc quản trị tenant mới bỏ được cờ mật');
    // Giữ nguyên cờ mật (sửa tên) thì người cấu hình vẫn làm được.
    await expect(service.saveCatalogItem(configOnly, confidential?.id, { ...lowered, name: 'Mật (nội bộ)', restricted: true })).resolves.toMatchObject({ restricted: true });
    const done = await service.saveCatalogItem(manager, confidential?.id, lowered);
    expect(done.restricted).toBe(false);
    expect(audits.at(-1)).toMatchObject({ userId: 'u-manage', kind: 'catalog.confidentiality', summary: expect.stringContaining('cờ mật tắt') });
    await expect(service.quickAddCatalogItem(clerk, { kind: 'confidentiality', name: 'Bí mật mới' })).rejects.toThrow('Thêm độ mật mới cần quyền cấu hình văn thư.');
    await expect(service.quickAddCatalogItem(clerk, { kind: 'urgency', name: 'Hoả tốc' })).resolves.toMatchObject({ name: 'Hoả tốc' });
    await expect(service.quickAddCatalogItem(configOnly, { kind: 'confidentiality', name: 'Bí mật mới' })).resolves.toMatchObject({ name: 'Bí mật mới' });
  });

  it('VT-02: không tự ủy quyền cho mình thay người khác; ủy quyền của chính mình và ủy quyền đã có không bị chặn; quản trị tenant được', async () => {
    const { service, audits } = setup();
    const range = { fromDate: '2026-11-10', toDate: '2026-11-15' };
    await expect(
      service.saveSettings(delegator, {
        ...DEFAULT_CORRESPONDENCE_SETTINGS,
        delegations: [{ fromUserId: 'u-leader', toUserId: 'u-lawyer', ...range }],
      }),
    ).rejects.toThrow('Không thể tự ủy quyền cho chính mình thay người khác.');
    // Văn thư đặt ủy quyền giữa hai người khác: việc bình thường.
    const saved = await service.saveSettings(delegator, {
      ...DEFAULT_CORRESPONDENCE_SETTINGS,
      delegations: [{ fromUserId: 'u-leader', toUserId: 'u-leader-2', ...range }],
    });
    expect(saved.delegations).toHaveLength(1);
    expect(audits.at(-1)).toMatchObject({ userId: 'u-lawyer', kind: 'settings.delegations' });
    // Người ủy quyền tự đặt: được (ủy quyền việc của chính mình).
    const mine = actor('u-leader', { canManageDelegations: true });
    const withOwn = await service.saveSettings(mine, {
      ...saved,
      delegations: [...saved.delegations, { fromUserId: 'u-leader', toUserId: 'u-leader-2', fromDate: '2026-12-01', toDate: '2026-12-05' }],
    });
    expect(withOwn.delegations).toHaveLength(2);
    // Quản trị tenant được đặt cả khi người nhận là chính mình.
    await expect(
      service.saveSettings(actor('u-leader-2', { isTenantAdmin: true }), {
        ...withOwn,
        delegations: [...withOwn.delegations, { fromUserId: 'u-leader', toUserId: 'u-leader-2', fromDate: '2026-12-10', toDate: '2026-12-12' }],
      }),
    ).resolves.toBeDefined();
  });

  it('VT-03: người không có quyền xuất sổ chỉ nhận tối đa 1.000 dòng; có quyền xuất thì nhận đủ và có nhật ký', async () => {
    const { service, audits } = setup();
    for (let index = 0; index < LEDGER_VIEW_LIMIT + 3; index += 1) await service.create(clerk, intake);
    expect(await service.ledger(clerk, 'incoming', 2026)).toHaveLength(LEDGER_VIEW_LIMIT);
    expect((await service.ledgerResult(clerk, 'incoming', 2026)).truncated).toBe(true);
    const exporter = { ...clerk, canExportLedger: true };
    const full = await service.ledgerResult(exporter, 'incoming', 2026, true);
    expect(full.items).toHaveLength(LEDGER_VIEW_LIMIT + 3);
    expect(full.truncated).toBe(false);
    expect(audits.at(-1)).toMatchObject({ userId: 'u-clerk', kind: 'ledger.export', details: { direction: 'incoming', year: 2026, rows: LEDGER_VIEW_LIMIT + 3 } });
    // Bỏ cờ xuất không đi vòng được: vẫn cắt ở mức xem.
    expect((await service.ledgerResult(clerk, 'incoming', 2026, false)).items).toHaveLength(LEDGER_VIEW_LIMIT);
    expect(((await service.ledgerResult(admin, 'incoming', 2026, false))).items).toHaveLength(LEDGER_VIEW_LIMIT + 3);
  }, 60_000);

  it('VT-04: cấu hình "mật chỉ người liên quan" bỏ việc cả phòng được giao tự thấy công văn mật; mặc định tắt thì như trước', async () => {
    const { service, setSettings } = setup();
    const letter = await dispatched(service, { confidentiality: 'confidential' });
    const visible = async (viewer: ReturnType<typeof actor>) => {
      try {
        await service.detail(viewer, letter.id);
        return true;
      } catch {
        return false;
      }
    };
    // Mặc định: cả phòng Kế toán (không chỉ định người xử lý) thấy.
    expect(await visible(accountant)).toBe(true);
    setSettings({ restrictedHandlersOnly: true });
    expect(await visible(accountant)).toBe(false);
    expect(await visible(financeHead)).toBe(true);
    expect(await visible(lawyer)).toBe(true);
    expect(await visible(legalHead)).toBe(true);
    expect(await visible(clerk)).toBe(true);
    expect(await visible(outsider)).toBe(false);
    // Công văn thường không bị ảnh hưởng.
    const plain = await dispatched(service);
    await expect(service.detail(accountant, plain.id)).resolves.toBeDefined();
  });

  it('VT-04: tắt chế độ "mật chỉ người liên quan" sau khi bật cần quản trị văn thư; bật thì người cấu hình làm được', async () => {
    const { service, audits } = setup();
    const on = await service.saveSettings(configOnly, { ...DEFAULT_CORRESPONDENCE_SETTINGS, restrictedHandlersOnly: true });
    expect(on.restrictedHandlersOnly).toBe(true);
    expect(audits.at(-1)).toMatchObject({ kind: 'settings.restricted_view' });
    await expect(service.saveSettings(configOnly, { ...on, restrictedHandlersOnly: false })).rejects.toBeInstanceOf(CorrespondenceForbiddenError);
    const off = await service.saveSettings(manager, { ...on, restrictedHandlersOnly: false });
    expect(off.restrictedHandlersOnly).toBeUndefined();
  });

  it('VT-09: lỗi ghi nhật ký không làm hỏng việc cấu hình', async () => {
    const fake = setup();
    const failing = new CorrespondenceService(
      { ...fake.store, recordAudit: async () => Promise.reject(new Error('mất bảng')) },
      fake.files,
      { snapshot: async () => organization },
      () => TODAY,
    );
    await expect(failing.saveSettings(manager, { ...DEFAULT_CORRESPONDENCE_SETTINGS, clerkUserIds: ['u-lawyer'] })).resolves.toMatchObject({ clerkUserIds: ['u-lawyer'] });
  });
});
