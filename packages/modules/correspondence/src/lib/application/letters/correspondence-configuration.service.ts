import {
  CATALOG_CODE_PATTERN,
  CATALOG_KINDS,
  DISPATCH_MODES,
  LETTER_DIRECTIONS,
  conditionSet,
  numberFormatError,
  type CatalogItem,
  type CorrespondenceSettings,
  type Delegation,
  type LetterCondition,
  type LetterDirection,
  type QuickCatalogItemRequest,
  type Register,
  type SaveCatalogItemRequest,
  type SaveRegisterRequest,
  type SaveWorkflowRequest,
  type Workflow,
} from '@enterprise-platform/contracts-correspondence';
import { normalizeCondition, normalizeSteps } from '../../domain/approvers.js';
import { CorrespondenceForbiddenError, CorrespondenceValidationError } from '../../domain/correspondence.error.js';
import { type CorrespondenceActor } from '../ports.js';
import {
  MAX_UNITS_PER_LETTER,
  unitCodeList,
  optionalNumberFormat,
  foldName,
  catalogCode,
  requireText,
  optionalText,
  requireEnum,
  parseOptional,
} from '../core/letter-helpers.js';
import { CorrespondenceCore } from '../core/correspondence-core.js';

/** Cấu hình: cài đặt, danh mục, quy trình, sổ đăng ký. */
export class CorrespondenceConfiguration extends CorrespondenceCore {
  async saveSettings(actor: CorrespondenceActor, input: CorrespondenceSettings): Promise<CorrespondenceSettings> {
    const canConfig = actor.isTenantAdmin || actor.canConfigure;
    const canManageDelegations = actor.isTenantAdmin || actor.canManageDelegations === true;
    if (!canConfig && !canManageDelegations) {
      throw new CorrespondenceForbiddenError('Bạn không có quyền cấu hình văn thư.');
    }
    const current = await this.store.settings(actor.tenantId);
    const nextDelegations = await this.delegationList(actor.tenantId, input?.delegations);
    const delegationsChanged = JSON.stringify(nextDelegations) !== JSON.stringify(current.delegations ?? []);
    if (delegationsChanged && !canManageDelegations) {
      throw new CorrespondenceForbiddenError('Bạn không có quyền quản lý ủy quyền duyệt công văn.');
    }
    if (delegationsChanged && !actor.isTenantAdmin) {
      // Không tự ủy quyền cho chính mình thay người khác (đòi bước duyệt, kể cả công văn mật, của họ): việc đó cần quản trị tenant.
      const before = new Set((current.delegations ?? []).map(delegationKey));
      const selfServing = nextDelegations.some(
        (item) => !before.has(delegationKey(item)) && item.toUserId === actor.userId && item.fromUserId !== actor.userId,
      );
      if (selfServing) {
        throw new CorrespondenceForbiddenError(
          'Không thể tự ủy quyền cho chính mình thay người khác. Nhờ quản trị tenant, hoặc để người ủy quyền tự đặt.',
        );
      }
    }
    let settings: CorrespondenceSettings;
    if (!canConfig) {
      settings = { ...current, delegations: nextDelegations };
    } else {
      const days = Number(input?.defaultDueDays);
      if (!Number.isInteger(days) || days < 0 || days > 365) {
        throw new CorrespondenceValidationError('Hạn xử lý mặc định là số ngày từ 0 đến 365.');
      }
      const clerkUserIds = await this.clerkList(actor.tenantId, input?.clerkUserIds);
      const clerksChanged = [...clerkUserIds].sort().join() !== [...(current.clerkUserIds ?? [])].sort().join();
      // Người làm văn thư tự có quyền tiếp nhận, ban hành, lưu trữ, xem công văn: chỉ quản trị mới chỉ định (chặn tự nâng quyền).
      if (clerksChanged && !this.canAssignClerks(actor)) {
        throw new CorrespondenceForbiddenError('Chỉ quản trị văn thư hoặc quản trị tenant mới đổi được danh sách người làm văn thư.');
      }
      const sealedBefore = current.restrictedHandlersOnly === true;
      const sealedNext = input?.restrictedHandlersOnly === true;
      if (sealedBefore && !sealedNext && !this.canAssignClerks(actor)) {
        throw new CorrespondenceForbiddenError('Chỉ quản trị văn thư hoặc quản trị tenant mới tắt được chế độ công văn mật chỉ người liên quan.');
      }
      settings = {
        incomingSuffix: requireText(input?.incomingSuffix, 'Ký hiệu số đến', 30),
        outgoingSuffix: requireText(input?.outgoingSuffix, 'Ký hiệu số đi', 30),
        archivePrefix: requireText(input?.archivePrefix, 'Tiền tố số hồ sơ', 20),
        defaultDueDays: days,
        dispatchMode: parseOptional(input?.dispatchMode, DISPATCH_MODES, 'Cách giao phòng ban') ?? 'all',
        clerkUserIds,
        delegations: nextDelegations,
        orgCode: optionalText(input?.orgCode, 'Ký hiệu cơ quan', 20) ?? '',
        unitCodes: unitCodeList(input?.unitCodes),
        ...(sealedNext ? { restrictedHandlersOnly: true } : {}),
      };
    }
    await this.store.saveSettings(actor.tenantId, actor.userId, settings);
    await this.auditSettings(actor, current, settings);
    return settings;
  }

  /** Ghi nhật ký từng phần cấu hình văn thư thật sự đổi: người làm văn thư, ủy quyền, chế độ mật, cài đặt chung. */
  private async auditSettings(actor: CorrespondenceActor, before: CorrespondenceSettings, after: CorrespondenceSettings): Promise<void> {
    const sorted = (ids: readonly string[] | undefined) => [...(ids ?? [])].sort();
    if (sorted(before.clerkUserIds).join() !== sorted(after.clerkUserIds).join()) {
      await this.audit(actor, 'settings.clerks', `Đổi danh sách người làm văn thư (${before.clerkUserIds?.length ?? 0} → ${after.clerkUserIds.length} người)`, {
        before: before.clerkUserIds ?? [],
        after: after.clerkUserIds,
      });
    }
    if (JSON.stringify(before.delegations ?? []) !== JSON.stringify(after.delegations ?? [])) {
      await this.audit(actor, 'settings.delegations', `Đổi ủy quyền duyệt công văn (${before.delegations?.length ?? 0} → ${after.delegations.length} ủy quyền)`, {
        before: before.delegations ?? [],
        after: after.delegations,
      });
    }
    if ((before.restrictedHandlersOnly === true) !== (after.restrictedHandlersOnly === true)) {
      await this.audit(actor, 'settings.restricted_view', `${after.restrictedHandlersOnly === true ? 'Bật' : 'Tắt'} chế độ công văn mật chỉ hiện cho người liên quan trực tiếp`);
    }
    const rest = (value: CorrespondenceSettings) =>
      JSON.stringify({ ...value, clerkUserIds: undefined, delegations: undefined, restrictedHandlersOnly: undefined });
    if (rest(before) !== rest(after)) {
      await this.audit(actor, 'settings', 'Đổi cài đặt chung của sổ văn thư', {
        before: { ...before, clerkUserIds: undefined, delegations: undefined },
        after: { ...after, clerkUserIds: undefined, delegations: undefined },
      });
    }
  }

  async saveCatalogItem(actor: CorrespondenceActor, id: string | undefined, input: SaveCatalogItemRequest): Promise<CatalogItem> {
    this.requireConfigure(actor);
    const kind = requireEnum(input?.kind, CATALOG_KINDS, 'Loại danh mục');
    const code = String(input?.code ?? '').trim().toLowerCase();
    if (!CATALOG_CODE_PATTERN.test(code)) {
      throw new CorrespondenceValidationError('Mã chỉ gồm chữ thường không dấu, số, gạch ngang, gạch dưới (tối đa 40 ký tự).');
    }
    const existing = id ? (await this.store.catalog(actor.tenantId)).find((item) => item.id === id) : undefined;
    if (id && !existing) throw new CorrespondenceValidationError('Mục danh mục không còn, tải lại trang.');
    if (existing && (existing.kind !== kind || (existing.inUse && existing.code !== code))) {
      throw new CorrespondenceValidationError('Mục đã có công văn dùng nên không đổi được mã hay loại.');
    }
    // Bỏ cờ mật của một độ mật biến công văn mật đang có thành công văn thường (ai có quyền xem mọi công văn sẽ thấy): chỉ quản trị.
    if (existing?.restricted && kind === 'confidentiality' && input?.restricted !== true && !this.canAssignClerks(actor)) {
      throw new CorrespondenceForbiddenError('Chỉ quản trị văn thư hoặc quản trị tenant mới bỏ được cờ mật của một độ mật.');
    }
    const due = input?.defaultDueDays as unknown;
    const defaultDueDays = due === undefined || due === null || due === '' ? null : Number(due);
    if (defaultDueDays !== null && (!Number.isInteger(defaultDueDays) || defaultDueDays < 0 || defaultDueDays > 365)) {
      throw new CorrespondenceValidationError('Hạn xử lý mặc định là số ngày từ 0 đến 365.');
    }
    const workflows = await this.store.workflows(actor.tenantId);
    const workflowFor = (value: unknown, direction: LetterDirection) => {
      const wanted = optionalText(value, 'Quy trình', 64);
      if (!wanted) return null;
      if (!workflows.some((item) => item.id === wanted && item.direction === direction)) {
        throw new CorrespondenceValidationError(`Quy trình ${direction === 'incoming' ? 'công văn đến' : 'công văn đi'} được chọn không còn.`);
      }
      return wanted;
    };
    const defaultUnitIds = [...new Set((Array.isArray(input?.defaultUnitIds) ? input.defaultUnitIds : []).map(String).filter(Boolean))];
    if (defaultUnitIds.length > MAX_UNITS_PER_LETTER) throw new CorrespondenceValidationError(`Tối đa ${MAX_UNITS_PER_LETTER} phòng ban gợi ý.`);
    const sortOrder = Number(input?.sortOrder ?? 0);
    const letterType = kind === 'letter_type';
    const saved = await this.store.saveCatalogItem(actor.tenantId, actor.userId, id, {
      kind,
      code,
      name: requireText(input?.name, 'Tên', 120),
      sortOrder: Number.isInteger(sortOrder) ? sortOrder : 0,
      isActive: input?.isActive !== false,
      defaultDueDays: letterType ? defaultDueDays : null,
      workflowId: letterType ? workflowFor(input?.workflowId, 'incoming') : null,
      outgoingWorkflowId: letterType ? workflowFor(input?.outgoingWorkflowId, 'outgoing') : null,
      defaultUnitIds: letterType ? defaultUnitIds : [],
      highlight: kind === 'urgency' && input?.highlight === true,
      restricted: kind === 'confidentiality' && input?.restricted === true,
      abbreviation: letterType ? (optionalText(input?.abbreviation, 'Ký hiệu viết tắt', 20) ?? null) : null,
      numberFormat: letterType ? optionalNumberFormat(input?.numberFormat) : null,
    });
    const restrictedChanged = kind === 'confidentiality' && Boolean(existing?.restricted) !== saved.restricted;
    await this.audit(
      actor,
      kind === 'confidentiality' ? 'catalog.confidentiality' : 'catalog',
      `${id ? 'Sửa' : 'Thêm'} mục danh mục "${saved.name}" (${kind})${restrictedChanged ? `, cờ mật ${saved.restricted ? 'bật' : 'tắt'}` : ''}`,
      { kind, code: saved.code, isActive: saved.isActive, restricted: saved.restricted },
    );
    return saved;
  }

  /**
   * Thêm nhanh mục danh mục lúc nhập công văn (nút "+" cạnh ô chọn): người cấu hình và văn thư
   * làm được. Chỉ cần tên; mã tự sinh từ tên, xếp cuối danh mục, các tuỳ chọn khác để mặc định
   * (sửa thêm trong Cấu hình). Tên đã có thì trả mục đó, không tạo trùng.
   */
  async quickAddCatalogItem(original: CorrespondenceActor, input: QuickCatalogItemRequest): Promise<CatalogItem> {
    const actor = await this.effective(original);
    if (!actor.canConfigure && !actor.isTenantAdmin && !actor.canRegister) {
      throw new CorrespondenceForbiddenError('Bạn không có quyền thêm danh mục văn thư.');
    }
    const kind = requireEnum(input?.kind, CATALOG_KINDS, 'Loại danh mục');
    // Độ mật quyết định công văn có là công văn mật không: thêm mới thuộc người cấu hình, không để văn thư thêm nhanh.
    if (kind === 'confidentiality' && !actor.canConfigure && !actor.isTenantAdmin) {
      throw new CorrespondenceForbiddenError('Thêm độ mật mới cần quyền cấu hình văn thư.');
    }
    const name = requireText(input?.name, 'Tên', 120).replace(/\s+/g, ' ');
    const items = (await this.store.catalog(actor.tenantId)).filter((item) => item.kind === kind);
    const same = items.find((item) => foldName(item.name) === foldName(name));
    if (same) {
      if (!same.isActive) throw new CorrespondenceValidationError(`"${same.name}" đã có nhưng đang ngừng dùng. Vào Cấu hình để dùng lại.`);
      return same;
    }
    const base = catalogCode(name);
    const taken = new Set(items.map((item) => item.code));
    let code = base;
    for (let index = 2; taken.has(code); index += 1) code = `${base.slice(0, 36)}-${index}`;
    return this.store.saveCatalogItem(actor.tenantId, actor.userId, undefined, {
      kind,
      code,
      name,
      sortOrder: items.reduce((max, item) => Math.max(max, item.sortOrder), 0) + 10,
      isActive: true,
      defaultDueDays: null,
      workflowId: null,
      outgoingWorkflowId: null,
      defaultUnitIds: [],
      highlight: false,
      restricted: false,
      abbreviation: null,
      numberFormat: null,
    });
  }

  async deleteCatalogItem(actor: CorrespondenceActor, id: string): Promise<void> {
    this.requireConfigure(actor);
    const target = (await this.store.catalog(actor.tenantId)).find((item) => item.id === id);
    if (!(await this.store.deleteCatalogItem(actor.tenantId, id))) {
      throw new CorrespondenceValidationError('Mục đã có công văn dùng nên không xoá được; hãy ngừng dùng.');
    }
    await this.audit(actor, 'catalog', `Xoá mục danh mục "${target?.name ?? id}"`, { kind: target?.kind, code: target?.code });
  }

  async saveWorkflow(actor: CorrespondenceActor, id: string | undefined, input: SaveWorkflowRequest): Promise<Workflow> {
    this.requireConfigure(actor);
    const direction = requireEnum(input?.direction, LETTER_DIRECTIONS, 'Luồng công văn');
    const steps = normalizeSteps(input?.steps);
    const conditions = normalizeCondition(input?.conditions);
    // Mã trong điều kiện, phòng ban cố định phải còn trong danh mục / sơ đồ tổ chức.
    const [catalog, snapshot] = await Promise.all([this.catalogMap(actor.tenantId), this.organization.snapshot(actor.tenantId)]);
    const checkCodes = (condition: LetterCondition | undefined, where: string) => {
      for (const [field, kind] of [['kinds', 'letter_type'], ['urgency', 'urgency'], ['confidentiality', 'confidentiality']] as const) {
        if ((condition?.[field] ?? []).some((code) => !catalog.get(kind)?.has(code))) {
          throw new CorrespondenceValidationError(`${where}: điều kiện có mục không còn trong danh mục.`);
        }
      }
    };
    checkCodes(conditions, 'Quy trình');
    for (const step of steps) {
      checkCodes(step.condition, `Bước "${step.name}"`);
      if ((step.units ?? []).some((unit) => !snapshot.nodes.some((node) => node.id === unit.unitId && node.kind === 'unit'))) {
        throw new CorrespondenceValidationError(`Bước "${step.name}": phòng ban cố định không còn trong sơ đồ tổ chức.`);
      }
    }
    const isDefault = input?.isDefault === true;
    const isActive = input?.isActive !== false;
    if (isDefault && !isActive) throw new CorrespondenceValidationError('Quy trình mặc định phải đang dùng.');
    const existing = id ? (await this.store.workflows(actor.tenantId)).find((item) => item.id === id) : undefined;
    if (id && !existing) throw new CorrespondenceValidationError('Quy trình không còn, tải lại trang.');
    if (existing && existing.direction !== direction) {
      throw new CorrespondenceValidationError('Không đổi được luồng của quy trình đã có; tạo quy trình mới cho luồng kia.');
    }
    if (existing?.isDefault && !isDefault) {
      throw new CorrespondenceValidationError('Đặt một quy trình khác làm mặc định trước khi bỏ cờ mặc định của quy trình này.');
    }
    const savedWorkflow = await this.store.saveWorkflow(actor.tenantId, actor.userId, id, {
      name: requireText(input?.name, 'Tên quy trình', 160),
      description: optionalText(input?.description, 'Mô tả', 2000) ?? null,
      direction,
      isActive,
      isDefault,
      startName: optionalText(input?.startName, 'Tên ô đầu', 160) ?? null,
      endName: optionalText(input?.endName, 'Tên ô cuối', 160) ?? null,
      autoStart: direction === 'incoming' && input?.autoStart === true,
      endActor: input?.autoEnd === true || !input?.endActor ? null : this.endActorRule(input.endActor),
      autoEnd: input?.autoEnd === true,
      archive: input?.archive !== false,
      steps,
      conditions: conditionSet(conditions) ? conditions : null,
    });
    await this.audit(actor, 'workflow', `${id ? 'Sửa' : 'Thêm'} quy trình "${savedWorkflow.name}" (${direction}, ${steps.length} bước)`, {
      workflowId: savedWorkflow.id,
      isActive,
      isDefault,
    });
    return savedWorkflow;
  }

  async deleteWorkflow(actor: CorrespondenceActor, id: string): Promise<void> {
    this.requireConfigure(actor);
    const workflow = (await this.store.workflows(actor.tenantId)).find((item) => item.id === id);
    if (workflow?.isDefault) throw new CorrespondenceValidationError('Không xoá được quy trình mặc định; chọn quy trình mặc định khác trước.');
    if (!workflow) throw new CorrespondenceValidationError('Quy trình không còn, tải lại trang.');
    const result = await this.store.deleteWorkflow(actor.tenantId, id);
    if (!result.deleted) {
      // Nói rõ cái gì đang dùng quy trình: loại văn bản phải gỡ trước; công văn đã chạy thì giữ lịch sử, ngừng dùng.
      const reasons = [
        result.types.length > 0 ? `đang gắn với loại văn bản ${result.types.join(', ')} (gỡ ở Cấu hình, Danh mục)` : '',
        result.letterCount > 0
          ? `có ${result.letterCount} công văn đã chạy hay đang chọn quy trình này (${result.letters.join(', ')}${result.letterCount > result.letters.length ? ', …' : ''})`
          : '',
      ].filter(Boolean);
      throw new CorrespondenceValidationError(
        `Không xoá được "${workflow.name}": ${reasons.join('; ')}.${result.letterCount > 0 ? ' Công văn đã chạy cần giữ lịch sử, hãy ngừng dùng quy trình.' : ''}`,
      );
    }
    await this.audit(actor, 'workflow', `Xoá quy trình "${workflow.name}"`, { workflowId: id });
  }

  /** Sổ đăng ký: tên, luồng, mẫu số, sổ mật, loại văn bản; sổ mặc định luôn đang dùng và không là sổ mật. */
  async saveRegister(actor: CorrespondenceActor, id: string | undefined, input: SaveRegisterRequest): Promise<Register> {
    this.requireConfigure(actor);
    const direction = requireEnum(input?.direction, LETTER_DIRECTIONS, 'Luồng');
    const numberFormat = String(input?.numberFormat ?? '').trim();
    const formatError = numberFormatError(numberFormat);
    if (formatError) throw new CorrespondenceValidationError(formatError);
    const [registers, catalog] = await Promise.all([this.store.registers(actor.tenantId), this.store.catalog(actor.tenantId)]);
    const existing = id ? registers.find((item) => item.id === id) : undefined;
    if (id && !existing) throw new CorrespondenceValidationError('Sổ đăng ký không còn, tải lại trang.');
    if (existing?.inUse && existing.direction !== direction) {
      throw new CorrespondenceValidationError('Sổ đã có công văn nên không đổi được luồng.');
    }
    const types = new Set(catalog.filter((item) => item.kind === 'letter_type').map((item) => item.code));
    const letterTypes = [...new Set((Array.isArray(input?.letterTypes) ? input.letterTypes : []).map(String).filter(Boolean))];
    if (letterTypes.some((code) => !types.has(code))) throw new CorrespondenceValidationError('Loại văn bản được chọn không còn trong danh mục.');
    const isDefault = input?.isDefault === true || Boolean(existing?.isDefault);
    const isActive = input?.isActive !== false;
    const confidential = input?.confidential === true;
    if (isDefault && !isActive) throw new CorrespondenceValidationError('Sổ mặc định phải đang dùng; chọn sổ mặc định khác trước.');
    if (isDefault && confidential) throw new CorrespondenceValidationError('Sổ mặc định không là sổ mật.');
    const sortOrder = Number(input?.sortOrder ?? existing?.sortOrder ?? 0);
    const savedRegister = await this.store.saveRegister(actor.tenantId, actor.userId, id, {
      direction,
      name: requireText(input?.name, 'Tên sổ', 160),
      numberFormat,
      confidential,
      letterTypes,
      isDefault,
      isActive,
      sortOrder: Number.isInteger(sortOrder) ? sortOrder : 0,
    });
    await this.audit(actor, 'register', `${id ? 'Sửa' : 'Thêm'} sổ đăng ký "${savedRegister.name}" (${direction}${confidential ? ', sổ mật' : ''})`, {
      registerId: savedRegister.id,
      confidential,
      isActive,
    });
    return savedRegister;
  }

  async deleteRegister(actor: CorrespondenceActor, id: string): Promise<void> {
    this.requireConfigure(actor);
    const register = (await this.store.registers(actor.tenantId)).find((item) => item.id === id);
    if (register?.isDefault) throw new CorrespondenceValidationError('Không xoá được sổ mặc định; chọn sổ mặc định khác trước.');
    if (!(await this.store.deleteRegister(actor.tenantId, id))) {
      throw new CorrespondenceValidationError('Sổ đã có công văn nên không xoá được; hãy ngừng dùng.');
    }
    await this.audit(actor, 'register', `Xoá sổ đăng ký "${register?.name ?? id}"`, { registerId: id });
  }
}

/** Khoá nhận diện một ủy quyền (đủ trường) để biết ủy quyền nào mới hay đã đổi. */
function delegationKey(item: Delegation): string {
  return [item.fromUserId, item.toUserId, item.fromDate, item.toDate, item.note ?? ''].join('|');
}
