'use client';

import type { TenantOrganizationSnapshot } from '@enterprise-platform/contracts-organization';
import type {
  CreateProcedureStepInput,
  ProcedureApprovalException,
  ProcedureStepMaterial,
  ProcedureDefinition,
  ProcedureDefinitionBulkActions,
  ETaskSource,
  ProcedureAttributeDefinition,
  ProcedureGatewayDefinition,
  ProcedureRaciAssignment,
  ProcedureRaciRole,
  ProcedureStepDefinition,
  ProcedureValidationReport,
  UpdateProcedureDefinitionRequest,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  buildFlowIndex,
  dominatorStepIds,
  PROCEDURE_APPROVAL_MODE_LABELS,
  PROCEDURE_FINANCE_VOUCHER_KIND_LABELS,
} from '@enterprise-platform/contracts-procedure-engine';
import { AttributeEditor } from './rcsi/attribute-editor';
import { BulkActionsDialog } from './rcsi/bulk-actions-dialog';
import { BulkAssignDialog } from './rcsi/bulk-assign-dialog';
import { DynamicApproverEditor } from './rcsi/dynamic-approver-editor';
import {
  addGateway,
  addStepToBranch,
  branchLetters,
  flowRowInfo,
  insertTrunkStep,
  moveStepToBranch,
  moveTrunkStep,
  removeFlowStep,
  removeGateway,
  replaceGateway,
  type BranchTarget,
  type FlowChange,
} from './rcsi/flow-edit';
import { GatewayEditor } from './rcsi/gateway-editor';
import { gatewayRuleAttributeRefs } from './rcsi/gateway-attribute-usage';
import { ArchivedDrawer } from './rcsi/archived-drawer';
import { OrgPane } from './rcsi/org-pane';
import { multiApproverSummary, StepConfigDialog, type StepConfigChange } from './rcsi/step-config-dialog';
import flowStyles from './rcsi/flow-editors.module.scss';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  buildEveryoneNode,
  buildHeaderTree,
  flattenColumns,
  getAvailableTrees,
  getPositionPreviewData,
  leafCount,
  markTreeBoundaries,
  filterColumnsByText,
  pruneEmpty,
  treeDepth,
  type HeaderNode,
  type MatrixColumn,
} from './rcsi/columns';
import { AppIcon, MinimalPopupForm, SearchableSelect } from '@enterprise-platform/shared-ui';
import {
  Archive,
  Briefcase,
  Building2,
  Check,
  ChevronDown,
  Eye,
  GripVertical,
  Layers,
  Link2,
  Network,
  Plus,
  Search,
  ShieldCheck,
  SquarePen,
  Users,
} from 'lucide-react';
import styles from './rcsi-board.module.scss';

const ROLE_LABEL: Record<ProcedureRaciRole, string> = {
  S: 'Submit — khởi tạo',
  R: 'Review — xem xét',
  E: 'Executor — thực thi',
  C: 'Check — kiểm soát',
  A: 'Approve — phê duyệt',
  I: 'Inform — nhận thông tin',
};

const ROLE_ORDER: readonly ProcedureRaciRole[] = ['S', 'R', 'E', 'C', 'A', 'I'];

/**
 * Màu nhánh cho cây luồng bên trái (QT-U11), khớp đúng dải màu dải màu viền nhánh
 * đang dùng trong scss (`branchStepRow[data-branch='n']`). Nhánh thứ i dùng màu i.
 */
const BRANCH_COLORS: readonly string[] = ['#60a5fa', '#34d399', '#f59e0b', '#a78bfa', '#f472b6', '#94a3b8'];

/** Số quy trình tối đa mỗi trang của ma trận. */
const DEFINITIONS_PER_PAGE = 10;

const E_TASK_SOURCE_OPTIONS: readonly {
  readonly value: ETaskSource;
  readonly label: string;
}[] = [
    { value: 'manual', label: 'Tự khai báo khi thực hiện' },
    { value: 'task_list', label: 'Danh sách đầu việc mẫu' },
    { value: 'equipment_template', label: 'Mẫu theo loại thiết bị' },
    { value: 'inventory_asset', label: 'Theo thiết bị cụ thể' },
    { value: 'inventory_material', label: 'Theo vật tư' },
  ];

/**
 * Một phân công có thuộc về một cột hay không.
 */
function sameSubject(
  assignment: Pick<ProcedureRaciAssignment, 'subjectType' | 'subjectId'>,
  column: Pick<MatrixColumn, 'subjectType' | 'subjectId'>,
): boolean {
  if (assignment.subjectId !== column.subjectId) return false;
  return (assignment.subjectType === 'user') === (column.subjectType === 'user');
}

/**
 * Kiểm tra phân công có thuộc về cột chức danh hay không:
 * - Trùng subjectId/subjectType (hoặc position/unit id tương thích qua sameSubject)
 * - Hoặc là phân công cũ ở cấp đơn vị (organization_unit) gán cho đơn vị của chức danh Quản lý (isHead === true).
 */
function isAssignedToColumn(
  assignment: Pick<ProcedureRaciAssignment, 'subjectType' | 'subjectId'>,
  column: MatrixColumn,
): boolean {
  if (sameSubject(assignment, column)) return true;
  if (
    column.isHead === true &&
    assignment.subjectType === 'organization_unit' &&
    assignment.subjectId === column.unitId
  ) {
    return true;
  }
  return false;
}

interface CellTarget {
  readonly definitionId: string;
  readonly stepId: string;
  readonly column: MatrixColumn;
  readonly anchor: { top: number; left: number };
}

function toStepInput(step: ProcedureStepDefinition): CreateProcedureStepInput {
  return {
    key: step.key,
    order: step.order,
    name: step.name,
    description: step.description,
    linkedDefinitionId: step.linkedDefinitionId,
    slaHours: step.slaHours,
    // Phễu duy nhất của mọi thao tác sửa quy trình: thiếu một trường ở đây là
    // mất trường đó mỗi lần người dùng bấm một ô RACI.
    materials: step.materials?.map((item) => ({ ...item })),
    attributes: step.attributes?.map((item) => ({ ...item })),
    integration: step.integration ? structuredClone(step.integration) : undefined,
    approvalMode: step.approvalMode,
    // Chỉ gửi phần admin cấu hình; bản chụp `resolved` do server ghi lúc công bố.
    exceptionApproval: step.exceptionApproval?.enabled
      ? { enabled: true, exceptionIds: [...step.exceptionApproval.exceptionIds] }
      : undefined,
    assignments: step.assignments.map((item) => ({
      role: item.role,
      subjectType: item.subjectType,
      subjectId: item.subjectId,
      subjectLabel: item.subjectLabel,
      fixedRollbackStepId: item.fixedRollbackStepId,
      eTaskSource: item.eTaskSource,
      eTaskConfig: item.eTaskConfig,
      managerFallback: item.managerFallback,
    })),
  };
}

/** Mã thuộc tính đang được điều kiện rẽ nhánh dùng, theo phạm vi (quy trình / một bước). */
function usedAttributeCodes(definition: ProcedureDefinition, stepId: string | null): Set<string> {
  const codes = new Set<string>();
  for (const gateway of definition.gateways ?? []) {
    for (const branch of gateway.branches) {
      for (const rule of branch.condition?.rules ?? []) {
        // Luật công thức dùng nhiều biến: mỗi biến đều tính là "đang được dùng".
        for (const ref of gatewayRuleAttributeRefs(definition, rule)) {
          if (stepId === null ? ref.scope === 'process' : ref.scope === 'step' && ref.stepId === stepId) {
            codes.add(ref.code);
          }
        }
      }
    }
  }
  return codes;
}

export function RcsiBoard({
  definitions,
  organization,
  materialCatalog,
  groups,
  exceptions,
  busy = false,
  onCreateDefinition,
  onUpdateDefinition,
  onPublishDefinition,
  onReviseDefinition,
  onDeleteDefinition,
  onDeleteArchivedDefinition,
  onChangeGroupDefinition,
  onChangeBulkActionsDefinition,
  onValidateDefinition,
  railCollapsed = false,
  headSlot,
}: {
  /** Ô trên dòng đường dẫn của khung module: nút của trang đặt ở đó. */
  headSlot?: HTMLElement | null;
  /**
   * Rail điều hướng đang thu. Thu rail là để lấy chỗ cho sơ đồ tổ chức, nên
   * panel sơ đồ mở theo; mở rail thì panel ẩn, bấm nút để bật lại.
   */
  railCollapsed?: boolean;
  definitions: readonly ProcedureDefinition[];
  organization?: TenantOrganizationSnapshot;
  busy?: boolean;
  onCreateDefinition?: (input: {
    code: string;
    name: string;
    kind: ProcedureDefinition['kind'];
    category?: string;
  }) => void;
  /** Danh mục nhóm quy trình, lấy từ cấu hình module. */
  groups?: readonly { code: string; label: string }[];
  /** Danh mục ngoại lệ duyệt đang hoạt động, lấy từ cấu hình module. */
  exceptions?: readonly ProcedureApprovalException[];
  onUpdateDefinition?: (
    definitionId: string,
    steps: CreateProcedureStepInput[],
    flow?: Pick<UpdateProcedureDefinitionRequest, 'attributes' | 'gateways'>,
    /** Đổi tên quy trình (bản nháp). */
    meta?: Pick<UpdateProcedureDefinitionRequest, 'name'>,
  ) => void;
  /** Kiểm tra trước khi công bố: trả hết lỗi và cảnh báo. */
  onValidateDefinition?: (definitionId: string) => Promise<ProcedureValidationReport>;
  /** Danh mục vật tư lấy từ Kho, để chọn thay vì gõ mã tự do. */
  materialCatalog?: readonly { code: string; name: string; unit: string }[];
  onDeleteDefinition?: (definitionId: string) => void;
  /** Xoá (mềm) quy trình đã lưu trữ; chỉ quản trị. Vắng mặt thì không hiện nút Xoá. */
  onDeleteArchivedDefinition?: (definitionId: string) => void;
  /** Đổi nhóm quy trình; dùng route riêng nên chạy được cả trên bản đã công bố. */
  onChangeGroupDefinition?: (definitionId: string, category: string | undefined) => void;
  /** Bật / tắt duyệt, không duyệt hàng loạt; route riêng nên chạy được cả trên bản đã công bố. */
  onChangeBulkActionsDefinition?: (definitionId: string, value: ProcedureDefinitionBulkActions) => void;
  onPublishDefinition?: (definitionId: string) => void;
  onReviseDefinition?: (definitionId: string) => void;
}) {
  /**
   * Chế độ hiển thị cột chức danh trên ma trận:
   * - 'compact': Chỉ hiện các chức danh có tham gia trong các quy trình đang mở (Đang tham gia).
   * - 'full': Hiện tất cả chức danh trong toàn công ty để thuận tiện gán vai trò mới (Tất cả chức danh).
   */
  const [mode, setMode] = useState<'compact' | 'full'>('compact');
  /** Từ khoá lọc cột chức danh trên ma trận. */
  const [positionQuery, setPositionQuery] = useState('');
  const [orgPaneOpen, setOrgPaneOpen] = useState(railCollapsed);
  // Cùng logic trang Dự án của Workspace: panel bám theo rail.
  useEffect(() => {
    setOrgPaneOpen(railCollapsed);
  }, [railCollapsed]);
  const [stepConfigTarget, setStepConfigTarget] = useState<{ definitionId: string; stepId: string }>();
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [openRows, setOpenRows] = useState<Set<string>>(() => new Set());
  const [cell, setCell] = useState<CellTarget>();
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [search, setSearch] = useState('');
  const [groupFilter, setGroupFilter] = useState('');
  const [newGroup, setNewGroup] = useState('');
  /** Chỉ giữ trong phiên hiện tại để quy trình vừa tạo luôn dễ nhận biết ở đầu bảng. */
  const [newlyCreatedCode, setNewlyCreatedCode] = useState<string>();

  const [selectedTreeIds, setSelectedTreeIds] = useState<Set<string>>(() => new Set());
  const [treeFilterOpen, setTreeFilterOpen] = useState(false);
  const treeFilterRef = useRef<HTMLDivElement | null>(null);

  const [previewPositionId, setPreviewPositionId] = useState<string>();
  const previewData = useMemo(
    () =>
      previewPositionId ? getPositionPreviewData(organization, previewPositionId) : undefined,
    [organization, previewPositionId],
  );

  // Đóng dropdown bộ lọc sơ đồ khi click ra ngoài hoặc bấm Escape
  useEffect(() => {
    if (!treeFilterOpen) return;
    const handleClickOutside = (event: MouseEvent) => {
      if (treeFilterRef.current && !treeFilterRef.current.contains(event.target as Node)) {
        setTreeFilterOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTreeFilterOpen(false);
    };
    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [treeFilterOpen]);

  const editable = Boolean(onUpdateDefinition);

  /**
   * Quy trình lưu trữ không nằm trên ma trận: chúng chỉ hiện trong ngăn
   * "Sơ đồ lưu trữ", nơi có nút tái kích hoạt.
   */
  const activeDefinitions = useMemo(
    () => definitions.filter((definition) => definition.status !== 'archived'),
    [definitions],
  );
  const archivedDefinitions = useMemo(
    () => definitions.filter((definition) => definition.status === 'archived'),
    [definitions],
  );
  const [archiveOpen, setArchiveOpen] = useState(false);

  const subjectsOf = (list: readonly ProcedureDefinition[]) => {
    const set = new Set<string>();
    for (const definition of list) {
      for (const step of definition.steps) {
        for (const assignment of step.assignments) set.add(assignment.subjectId);
      }
    }
    return set;
  };

  /**
   * Tìm theo tên/mã quy trình **hoặc tên đơn vị tham gia**.
   *
   * Tìm theo đơn vị là nhu cầu thật: người phụ trách một phòng muốn biết phòng
   * mình dính vào những quy trình nào, mà tên phòng không nằm trong tên quy trình.
   */
  const visibleDefinitions = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const filtered = activeDefinitions.filter((definition) => {
      // Lọc nhóm áp trước tìm kiếm: hai bộ lọc cộng dồn chứ không thay nhau.
      if (groupFilter && definition.category !== groupFilter) return false;
      if (!needle) return true;
      if (
        definition.name.toLowerCase().includes(needle) ||
        definition.code.toLowerCase().includes(needle)
      ) {
        return true;
      }
      return definition.steps.some((step) =>
        step.assignments.some((assignment) =>
          (assignment.subjectLabel ?? '').toLowerCase().includes(needle),
        ),
      );
    });

    // Không thay đổi thứ tự chuẩn từ máy chủ; chỉ ghim quy trình vừa tạo lên đầu
    // trong phiên hiện tại. Reload sẽ bỏ trạng thái này và quay về thứ tự chữ cái.
    if (!newlyCreatedCode) return filtered;
    return filtered.sort((left, right) => {
      const leftIsNew = left.code === newlyCreatedCode;
      const rightIsNew = right.code === newlyCreatedCode;
      if (leftIsNew === rightIsNew) return 0;
      return leftIsNew ? -1 : 1;
    });
  }, [activeDefinitions, search, groupFilter, newlyCreatedCode]);

  // Mỗi trang tối đa 10 quy trình. Đổi bộ lọc thì về trang 1, và quy trình
  // vừa tạo (được ghim lên đầu) luôn thấy ngay.
  const [page, setPage] = useState(1);
  useEffect(() => {
    setPage(1);
  }, [search, groupFilter, newlyCreatedCode]);
  const pageCount = Math.max(1, Math.ceil(visibleDefinitions.length / DEFINITIONS_PER_PAGE));
  const currentPage = Math.min(page, pageCount);
  const pagedDefinitions = useMemo(
    () =>
      visibleDefinitions.slice(
        (currentPage - 1) * DEFINITIONS_PER_PAGE,
        currentPage * DEFINITIONS_PER_PAGE,
      ),
    [visibleDefinitions, currentPage],
  );

  const openDefinitions = useMemo(
    () => pagedDefinitions.filter((definition) => openRows.has(definition.id)),
    [pagedDefinitions, openRows],
  );

  const openSubjects = useMemo(() => subjectsOf(openDefinitions), [openDefinitions]);
  // Cột "Đang tham gia" theo các quy trình của trang đang xem.
  const allSubjects = useMemo(() => subjectsOf(pagedDefinitions), [pagedDefinitions]);

  /**
   * Chưa mở quy trình nào thì lọc theo toàn bộ chức danh có tham gia.
   * Mở quy trình nào thì hiển thị chức danh của các quy trình đang mở đó.
   */
  const relevantSubjects = openDefinitions.length > 0 ? openSubjects : allSubjects;

  const availableTrees = useMemo(
    () => getAvailableTrees(organization, relevantSubjects),
    [organization, relevantSubjects],
  );

  // Đồng bộ danh sách sơ đồ được chọn khi danh sách availableTrees thay đổi
  useEffect(() => {
    if (availableTrees.length > 0) {
      setSelectedTreeIds((prev) => {
        const valid = new Set([...prev].filter((id) => availableTrees.some((t) => t.id === id)));
        if (valid.size > 0) {
          if (valid.size === prev.size && [...prev].every((id) => valid.has(id))) {
            return prev;
          }
          return valid;
        }
        return new Set(availableTrees.map((t) => t.id));
      });
    }
  }, [availableTrees]);

  const isAllTreesSelected =
    availableTrees.length > 0 && selectedTreeIds.size === availableTrees.length;

  const totalActive = useMemo(
    () => availableTrees.reduce((acc, t) => acc + t.activePositionCount, 0),
    [availableTrees],
  );
  const totalPositions = useMemo(
    () => availableTrees.reduce((acc, t) => acc + t.positionCount, 0),
    [availableTrees],
  );
  const selectedActive = useMemo(
    () =>
      availableTrees
        .filter((t) => selectedTreeIds.has(t.id))
        .reduce((acc, t) => acc + t.activePositionCount, 0),
    [availableTrees, selectedTreeIds],
  );

  const triggerLabel = useMemo(() => {
    if (availableTrees.length === 0) return 'Chọn sơ đồ';
    if (isAllTreesSelected) {
      if (mode === 'compact') {
        return `Tất cả sơ đồ (${totalActive} đang tham gia)`;
      }
      return `Tất cả sơ đồ (${availableTrees.length})`;
    }
    if (selectedTreeIds.size === 1) {
      const singleTree = availableTrees.find((t) => selectedTreeIds.has(t.id));
      if (!singleTree) return '1 sơ đồ';
      if (mode === 'compact') {
        return `${singleTree.name} (${singleTree.activePositionCount} đang tham gia)`;
      }
      return `${singleTree.name} (${singleTree.positionCount} chức danh)`;
    }
    if (mode === 'compact') {
      return `${selectedTreeIds.size}/${availableTrees.length} sơ đồ (${selectedActive} đang tham gia)`;
    }
    return `${selectedTreeIds.size}/${availableTrees.length} sơ đồ`;
  }, [availableTrees, isAllTreesSelected, selectedTreeIds, mode, totalActive, selectedActive]);

  const fullTree = useMemo(
    () =>
      buildHeaderTree(
        organization,
        undefined,
        selectedTreeIds.size > 0 ? selectedTreeIds : undefined,
      ),
    [organization, selectedTreeIds],
  );

  const tree = useMemo(() => {
    const baseTree = mode === 'full' ? fullTree : pruneEmpty(fullTree, relevantSubjects);
    // Cột "Toàn bộ nhân viên" luôn nằm đầu, ngoài ranh giới giữa các sơ đồ tổ chức.
    return [
      ...filterColumnsByText([buildEveryoneNode()], positionQuery),
      ...markTreeBoundaries(filterColumnsByText(baseTree, positionQuery)),
    ];
  }, [fullTree, mode, relevantSubjects, positionQuery]);
  const columns = useMemo(() => flattenColumns(tree), [tree]);
  const depth = useMemo(() => treeDepth(tree), [tree]);

  const toggleRow = (id: string) =>
    setOpenRows((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  /** Ghi lại cả bản nháp sau khi đổi đúng một ô — server kiểm trên trạng thái đầy đủ. */
  const writeCell = (
    definition: ProcedureDefinition,
    stepId: string,
    column: MatrixColumn,
    change: ProcedureRaciAssignment | undefined,
  ) => {
    if (!onUpdateDefinition) return;
    const steps = definition.steps.map((step) => {
      const input = toStepInput(step);
      if (step.id !== stepId) return input;
      const kept = input.assignments.filter(
        (item) => !isAssignedToColumn(item, column),
      );
      return {
        ...input,
        assignments: change
          ? [
            ...kept,
            {
              role: change.role,
              subjectType: column.subjectType,
              subjectId: column.subjectId,
              subjectLabel: column.label,
              fixedRollbackStepId: change.fixedRollbackStepId,
              eTaskSource: change.eTaskSource,
              eTaskConfig: change.eTaskConfig,
            },
          ]
          : kept,
      };
    });
    onUpdateDefinition(definition.id, steps);
    setCell(undefined);
  };


  /** Đổi danh sách vật tư của một bước; ghi cả bản nháp như mọi thao tác khác. */
  const setStepMaterials = (
    definition: ProcedureDefinition,
    stepId: string,
    materials: ProcedureStepMaterial[],
  ) => {
    if (!onUpdateDefinition) return;
    onUpdateDefinition(
      definition.id,
      definition.steps.map((step) =>
        step.id === stepId
          ? { ...toStepInput(step), materials: materials.length ? materials : undefined }
          : toStepInput(step),
      ),
    );
  };

  /** Quy trình đã công bố mới mở hồ sơ được, nên chỉ những cái đó làm đích nối tiếp. */
  const publishedDefinitions = useMemo(
    () => definitions.filter((item) => item.status === 'published'),
    [definitions],
  );


  const addStep = (definition: ProcedureDefinition, customName?: string) => {
    if (!onUpdateDefinition) return;
    const order = definition.steps.length + 1;
    // Tên mặc định theo số trên trục chính (bước trong nhánh không tính), khớp số hiển thị.
    const inBranch = new Set((definition.gateways ?? []).flatMap((gateway) => gateway.branches.flatMap((branch) => branch.stepIds)));
    const name = customName?.trim() || `Bước ${definition.steps.filter((step) => !inBranch.has(step.id)).length + 1}`;
    if (!openRows.has(definition.id)) {
      setOpenRows((prev) => new Set([...prev, definition.id]));
    }

    // Tìm mã key không bị trùng lặp với bất kỳ bước nào đang có
    const existingKeys = new Set(
      definition.steps.map((s) => s.key.trim().toUpperCase()),
    );
    let nextNum = order;
    while (existingKeys.has(`B${nextNum}`)) {
      nextNum += 1;
    }
    const key = `B${nextNum}`;

    onUpdateDefinition(definition.id, [
      ...definition.steps.map(toStepInput),
      { key, order, name, assignments: [] },
    ]);
  };

  /** Chèn bước mới vào trục chính ngay trước bước `beforeStepId` (kéo thả "Thêm bước" vào giữa); `null` = cuối. */
  const insertStepBefore = (definition: ProcedureDefinition, beforeStepId: string | null, customName?: string) => {
    if (!onUpdateDefinition) return;
    const inBranch = new Set(
      (definition.gateways ?? []).flatMap((gateway) => gateway.branches.flatMap((branch) => branch.stepIds)),
    );
    const name = customName?.trim() || `Bước ${definition.steps.filter((step) => !inBranch.has(step.id)).length + 1}`;
    const change = insertTrunkStep(definition, beforeStepId, name, toStepInput);
    if (!change) return;
    if (!openRows.has(definition.id)) setOpenRows((prev) => new Set([...prev, definition.id]));
    applyFlow(definition, change);
  };

  /** Kéo một bước trên trục chính tới ngay trước bước `beforeStepId`; `null` = xuống cuối trục chính. */
  const moveStepBefore = (definition: ProcedureDefinition, stepId: string, beforeStepId: string | null) => {
    const change = moveTrunkStep(definition, stepId, beforeStepId, toStepInput);
    if (change) applyFlow(definition, change);
  };

  const renameStep = (definition: ProcedureDefinition, stepId: string, newName: string) => {
    if (!onUpdateDefinition || !newName.trim()) return;
    onUpdateDefinition(
      definition.id,
      definition.steps.map((step) =>
        step.id === stepId ? { ...toStepInput(step), name: newName.trim() } : toStepInput(step),
      ),
    );
  };

  const renameDefinition = (definition: ProcedureDefinition, newName: string) => {
    const name = newName.trim();
    if (!onUpdateDefinition || !name || name === definition.name) return;
    onUpdateDefinition(definition.id, definition.steps.map(toStepInput), undefined, { name });
  };

  const removeStep = (definition: ProcedureDefinition, stepId: string) => {
    if (!onUpdateDefinition) return;
    if (definition.steps.length <= 1) {
      window.alert('Quy trình phải còn ít nhất một bước.');
      return;
    }
    // Dọn luôn tham chiếu tới bước bị xoá: khỏi nhánh, khỏi điểm quay về của C.
    applyFlow(definition, removeFlowStep(definition, stepId, toStepInput));
  };

  // ---------------------------------------------------------------- Rẽ nhánh
  const [attributeTarget, setAttributeTarget] = useState<{ definitionId: string; stepId: string | null }>();
  const [gatewayTarget, setGatewayTarget] = useState<{ definitionId: string; gatewayId: string }>();
  const [dynamicTarget, setDynamicTarget] = useState<{ definitionId: string; stepId: string }>();
  const [bulkTarget, setBulkTarget] = useState<{ definitionId: string; stepId: string }>();
  /** Quy trình đang mở hộp thoại "Thao tác hàng loạt". */
  const [bulkActionsTarget, setBulkActionsTarget] = useState<string>();
  const [report, setReport] = useState<{ definitionId: string; report: ProcedureValidationReport }>();

  const applyFlow = (definition: ProcedureDefinition, change: FlowChange) => {
    onUpdateDefinition?.(definition.id, change.steps, { gateways: change.gateways });
  };

  const saveAttributes = (
    definition: ProcedureDefinition,
    stepId: string | null,
    attributes: ProcedureAttributeDefinition[],
  ) => {
    if (!onUpdateDefinition) return;
    if (stepId === null) {
      onUpdateDefinition(definition.id, definition.steps.map(toStepInput), { attributes });
    } else {
      onUpdateDefinition(
        definition.id,
        definition.steps.map((step) =>
          step.id === stepId
            ? { ...toStepInput(step), attributes: attributes.length ? attributes : undefined }
            : toStepInput(step),
        ),
      );
    }
    setAttributeTarget(undefined);
  };

  const saveDynamicApprover = (
    definition: ProcedureDefinition,
    stepId: string,
    next: { role: ProcedureRaciRole; managerFallback: NonNullable<ProcedureRaciAssignment['managerFallback']> } | undefined,
  ) => {
    if (!onUpdateDefinition) return;
    onUpdateDefinition(
      definition.id,
      definition.steps.map((step) => {
        const input = toStepInput(step);
        if (step.id !== stepId) return input;
        const kept = input.assignments.filter((item) => item.subjectType !== 'initiator_manager');
        return {
          ...input,
          assignments: next
            ? [
                ...kept,
                {
                  role: next.role,
                  subjectType: 'initiator_manager' as const,
                  subjectId: '',
                  subjectLabel: 'Quản lý trực tiếp của người khởi tạo',
                  managerFallback: next.managerFallback,
                },
              ]
            : kept,
        };
      }),
    );
    setDynamicTarget(undefined);
  };

  /** Gán (hoặc xoá) một vai cho nhiều cột chức danh của một bước trong MỘT lần ghi. */
  const saveBulkAssign = (
    definition: ProcedureDefinition,
    stepId: string,
    role: ProcedureRaciRole | undefined,
    picked: readonly MatrixColumn[],
  ) => {
    if (!onUpdateDefinition || picked.length === 0) return;
    onUpdateDefinition(
      definition.id,
      definition.steps.map((step) => {
        const input = toStepInput(step);
        if (step.id !== stepId) return input;
        const kept = input.assignments.filter(
          (item) => !picked.some((column) => isAssignedToColumn(item, column)),
        );
        return {
          ...input,
          assignments: role
            ? [
                ...kept,
                ...picked.map((column) => ({
                  role,
                  subjectType: column.subjectType,
                  subjectId: column.subjectId,
                  subjectLabel: column.label,
                })),
              ]
            : kept,
        };
      }),
    );
    setBulkTarget(undefined);
  };

  /** Lưu Dialog Cấu hình bước: SLA + nối tiếp + đổi nhánh trong MỘT lần ghi. */
  const saveStepConfig = (definition: ProcedureDefinition, stepId: string, change: StepConfigChange) => {
    if (!onUpdateDefinition) return;
    const withStep = (step: ProcedureStepDefinition): CreateProcedureStepInput =>
      step.id === stepId
        ? {
            ...toStepInput(step),
            slaHours: change.slaHours,
            linkedDefinitionId: change.linkedDefinitionId,
            integration: change.integration,
            approvalMode: change.approvalMode,
            exceptionApproval: change.exceptionApproval,
          }
        : toStepInput(step);
    if (change.branch !== undefined) {
      applyFlow(definition, moveStepToBranch(definition, stepId, change.branch, withStep));
    } else {
      onUpdateDefinition(definition.id, definition.steps.map(withStep));
    }
    setStepConfigTarget(undefined);
  };

  /**
   * Công bố qua một lượt kiểm tra: có lỗi thì hiện danh sách lỗi thay vì chỉ
   * báo lỗi đầu tiên; chỉ có cảnh báo thì hỏi lại trước khi công bố.
   */
  const publishWithCheck = async (definition: ProcedureDefinition) => {
    if (!onPublishDefinition) return;
    if (!onValidateDefinition) {
      onPublishDefinition(definition.id);
      return;
    }
    try {
      const result = await onValidateDefinition(definition.id);
      if (result.errors.length || result.warnings.length) {
        setReport({ definitionId: definition.id, report: result });
        return;
      }
    } catch {
      // Không kiểm được thì để server tự chặn ở bước công bố.
    }
    onPublishDefinition(definition.id);
  };

  const tableContainerRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const activeScrollerRef = useRef<'table' | 'rail' | null>(null);
  const scrollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [scrollTrackWidth, setScrollTrackWidth] = useState(0);

  const handleTableScroll = () => {
    if (activeScrollerRef.current === 'rail') return;
    activeScrollerRef.current = 'table';
    if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    scrollTimeoutRef.current = setTimeout(() => {
      activeScrollerRef.current = null;
    }, 120);

    if (tableContainerRef.current && railRef.current) {
      const diff = Math.abs(railRef.current.scrollLeft - tableContainerRef.current.scrollLeft);
      if (diff >= 1) {
        railRef.current.scrollLeft = tableContainerRef.current.scrollLeft;
      }
    }
  };

  const handleRailScroll = () => {
    if (activeScrollerRef.current === 'table') return;
    activeScrollerRef.current = 'rail';
    if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    scrollTimeoutRef.current = setTimeout(() => {
      activeScrollerRef.current = null;
    }, 120);

    if (tableContainerRef.current && railRef.current) {
      const diff = Math.abs(tableContainerRef.current.scrollLeft - railRef.current.scrollLeft);
      if (diff >= 1) {
        tableContainerRef.current.scrollLeft = railRef.current.scrollLeft;
      }
    }
  };

  useEffect(() => {
    return () => {
      if (scrollTimeoutRef.current) clearTimeout(scrollTimeoutRef.current);
    };
  }, []);

  useEffect(() => {
    const updateScrollWidth = () => {
      if (!tableContainerRef.current || !railRef.current) return;
      const maxScroll = Math.max(
        0,
        tableContainerRef.current.scrollWidth - tableContainerRef.current.clientWidth,
      );
      const railClientWidth = railRef.current.clientWidth;
      setScrollTrackWidth(railClientWidth + maxScroll);
    };

    updateScrollWidth();

    const container = tableContainerRef.current;
    if (!container) return;

    const observer = new ResizeObserver(() => {
      updateScrollWidth();
    });
    observer.observe(container);

    const tableEl = container.querySelector('table');
    if (tableEl) {
      observer.observe(tableEl);
    }

    window.addEventListener('resize', updateScrollWidth);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', updateScrollWidth);
    };
  }, [columns, openRows, pagedDefinitions]);

  const headActions = (
    <>
      <span className={styles.count}>
        {search.trim() || groupFilter
          ? `${visibleDefinitions.length}/${activeDefinitions.length} quy trình`
          : `${activeDefinitions.length} quy trình`}
      </span>
      <button
        type="button"
        className={styles.headBtn}
        onClick={() => setArchiveOpen(true)}
      >
        <Archive size={15} aria-hidden="true" />
        Lưu trữ ({archivedDefinitions.length})
      </button>
      {onCreateDefinition ? (
        <button
          type="button"
          className={styles.headPrimary}
          onClick={() => setCreateModalOpen(true)}
          disabled={busy}
        >
          <Plus size={15} aria-hidden="true" />
          Thêm quy trình
        </button>
      ) : null}
    </>
  );

  return (
    <section className={orgPaneOpen ? `${styles.board} ${styles.boardSplit}` : styles.board}>
      {headSlot ? createPortal(headActions, headSlot) : <div className={styles.headFallback}>{headActions}</div>}
      <article className={styles.card}>

        {/* WORKSPACE CONTROLS & ACTIONS BELOW HEADER */}
        <div className={styles.workspaceControls}>
          {/* Chuyển chế độ xem */}
          <div className={styles.workspaceToolbar}>
            <div className={styles.toolbarLeft}>
              <label className={styles.positionSearch}>
                <Search size={14} aria-hidden="true" />
                <input
                  type="search"
                  placeholder="Tìm quy trình, đơn vị…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  aria-label="Tìm quy trình"
                />
              </label>
              {groups && groups.length > 0 ? (
                <select
                  className={styles.toolbarSelect}
                  value={groupFilter}
                  onChange={(event) => setGroupFilter(event.target.value)}
                  aria-label="Lọc theo nhóm quy trình"
                >
                  <option value="">Nhóm: Tất cả</option>
                  {groups.map((group) => (
                    <option key={group.code} value={group.code}>
                      {group.label}
                    </option>
                  ))}
                </select>
              ) : null}
              <span className={styles.toolbarDivider} aria-hidden="true" />
              {availableTrees.length > 0 ? (
                <div className={styles.treeFilterContainer} ref={treeFilterRef}>
                  <button
                    type="button"
                    className={`${styles.treeFilterTrigger} ${treeFilterOpen ? styles.treeFilterTriggerOpen : ''
                      }`}
                    onClick={() => setTreeFilterOpen((prev) => !prev)}
                    aria-expanded={treeFilterOpen}
                    aria-haspopup="listbox"
                  >
                    <Layers className={styles.treeFilterTriggerIcon} />
                    <span className={styles.treeFilterTriggerLabel}>
                      {triggerLabel}
                    </span>
                    <ChevronDown
                      className={`${styles.treeFilterTriggerChevron} ${treeFilterOpen ? styles.treeFilterTriggerChevronRotated : ''
                        }`}
                    />
                  </button>

                  {treeFilterOpen ? (
                    <div className={styles.treeFilterPopover} role="listbox">
                      {/* Nhóm 1: Tất cả sơ đồ */}
                      <div className={styles.treeFilterGroup}>
                        {/* <div className={styles.treeFilterGroupLabel}>Chế độ xem</div> */}
                        <div
                          role="option"
                          tabIndex={0}
                          aria-selected={isAllTreesSelected}
                          className={`${styles.treeFilterItem} ${isAllTreesSelected ? styles.treeFilterItemActive : ''
                            }`}
                          onClick={() => {
                            setSelectedTreeIds(new Set(availableTrees.map((t) => t.id)));
                          }}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedTreeIds(new Set(availableTrees.map((t) => t.id)));
                            }
                          }}
                        >
                          <span className={styles.treeFilterCheckWrap}>
                            {isAllTreesSelected ? (
                              <Check className={styles.treeFilterCheck} />
                            ) : null}
                          </span>
                          <span className={styles.treeFilterItemLabel}>Tất cả sơ đồ</span>
                          <span className={styles.treeFilterBadge}>
                            {mode === 'compact'
                              ? `${totalActive} đang tham gia`
                              : `${totalPositions} chức danh`}
                          </span>
                        </div>
                      </div>

                      <div className={styles.treeFilterSeparator} />

                      {/* Nhóm 2: Các sơ đồ cụ thể với checkbox chọn nhiều */}
                      <div className={styles.treeFilterGroup}>
                        <div className={styles.treeFilterGroupLabel}>Sơ đồ tổ chức</div>
                        {availableTrees.map((tree) => {
                          const isSelected = selectedTreeIds.has(tree.id);
                          return (
                            <div
                              key={tree.id}
                              role="option"
                              tabIndex={0}
                              aria-selected={isSelected}
                              className={`${styles.treeFilterItem} ${isSelected ? styles.treeFilterItemActive : ''
                                }`}
                              onClick={() => {
                                setSelectedTreeIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(tree.id)) {
                                    // Không cho bỏ chọn nếu chỉ còn duy nhất 1 sơ đồ
                                    if (next.size <= 1) return prev;
                                    next.delete(tree.id);
                                  } else {
                                    next.add(tree.id);
                                  }
                                  return next;
                                });
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setSelectedTreeIds((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(tree.id)) {
                                      if (next.size <= 1) return prev;
                                      next.delete(tree.id);
                                    } else {
                                      next.add(tree.id);
                                    }
                                    return next;
                                  });
                                }
                              }}
                            >
                              <span
                                className={`${styles.treeFilterCheckbox} ${isSelected ? styles.treeFilterCheckboxChecked : ''
                                  }`}
                              >
                                {isSelected ? (
                                  <Check className={styles.treeFilterCheckboxCheck} />
                                ) : null}
                              </span>
                              <div className={styles.treeFilterTreeContent}>
                                <div className={styles.treeFilterTreeHeader}>
                                  <span className={styles.treeFilterTreeName}>{tree.name}</span>
                                  {tree.isPrimary ? (
                                    <span className={styles.treeFilterPrimaryBadge}>Chính</span>
                                  ) : null}
                                </div>
                                <span className={styles.treeFilterTreeDesc}>
                                  {mode === 'compact'
                                    ? `${tree.activePositionCount} / ${tree.positionCount} đang tham gia`
                                    : `${tree.positionCount} chức danh`}
                                </span>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className={styles.toolbarRight}>
              <label className={styles.positionSearch}>
                <Search size={14} aria-hidden="true" />
                <input
                  value={positionQuery}
                  placeholder="Tìm chức danh…"
                  aria-label="Tìm chức danh"
                  onChange={(event) => setPositionQuery(event.target.value)}
                />
                {positionQuery ? (
                  <button type="button" aria-label="Xoá tìm kiếm" onClick={() => setPositionQuery('')}>
                    ×
                  </button>
                ) : null}
              </label>
              <button
                type="button"
                className={mode === 'compact' ? styles.filterOn : styles.filter}
                onClick={() => setMode('compact')}
              >
                Đang tham gia
              </button>
              <button
                type="button"
                className={mode === 'full' ? styles.filterOn : styles.filter}
                onClick={() => setMode('full')}
              >
                Tất cả chức danh
              </button>
              <button
                type="button"
                className={orgPaneOpen ? styles.orgToggleOn : styles.orgToggle}
                aria-pressed={orgPaneOpen}
                aria-label={orgPaneOpen ? 'Ẩn sơ đồ tổ chức' : 'Hiện sơ đồ tổ chức'}
                title={orgPaneOpen ? 'Ẩn sơ đồ tổ chức' : 'Hiện sơ đồ tổ chức'}
                onClick={() => setOrgPaneOpen((open) => !open)}
              >
                <AppIcon slot="nav.organization" fallback={Network} size={15} />
              </button>
            </div>
          </div>
        </div>

        {/* BẢNG MA TRẬN RCSI HỢP NHẤT (SINGLE TABLE ĐẢM BẢO 100% THẲNG HÀNG) */}
        <div
          className={styles.scroll}
          ref={tableContainerRef}
          onScroll={handleTableScroll}
        >
          <table className={styles.table}>
            <thead className={styles.thead}>
              <tr key="level-0">
                <th className={styles.corner} rowSpan={depth}>
                  <span className={styles.cornerTitle}>Quy trình · Bước</span>
                  <ul className={styles.legend} aria-label="Vai trò">
                    {ROLE_ORDER.map((role) => (
                      <li key={role} title={ROLE_LABEL[role]}>
                        <i className={`${styles.role} ${styles[`role${role}`]}`}>{role}</i>
                        {ROLE_LABEL[role].split('— ')[1] ?? ROLE_LABEL[role]}
                      </li>
                    ))}
                  </ul>
                </th>
                {columns.length === 0 ? (
                  <th className={styles.emptyColumnsHead} rowSpan={depth}>
                    <div className={styles.emptyColumnsBox}>
                      <span>
                        {mode === 'compact'
                          ? 'Không có chức danh nào trong sơ đồ đang chọn tham gia các quy trình này.'
                          : 'Sơ đồ tổ chức chưa có chức danh.'}
                      </span>
                      {mode === 'compact' ? (
                        <button
                          type="button"
                          className={styles.switchModeBtn}
                          onClick={() => setMode('full')}
                        >
                          Xem tất cả chức danh
                        </button>
                      ) : null}
                    </div>
                  </th>
                ) : (
                  renderHeaderLevel(tree, 0, depth, setPreviewPositionId)
                )}
              </tr>
              {columns.length > 0
                ? Array.from({ length: depth - 1 }, (_, level) => (
                  <tr key={`level-${level + 1}`}>
                    {renderHeaderLevel(tree, level + 1, depth, setPreviewPositionId)}
                  </tr>
                ))
                : null}
            </thead>

            <tbody>
              {visibleDefinitions.length === 0 ? (
                <tr className={styles.emptyRow}>
                  <td colSpan={1 + Math.max(1, columns.length)} className={styles.empty}>
                    {activeDefinitions.length === 0
                      ? 'Chưa có quy trình nào.'
                      : 'Không có quy trình nào thuộc nhóm đang lọc.'}
                  </td>
                </tr>
              ) : null}

              {pagedDefinitions.map((definition) => (
                <DefinitionRows
                  key={definition.id}
                  definition={definition}
                  columns={columns}
                  open={openRows.has(definition.id)}
                  editable={editable && definition.status === 'draft'}
                  busy={busy}
                  onToggle={() => toggleRow(definition.id)}
                  onAddStep={(name) => addStep(definition, name)}
                  onInsertStepBefore={(beforeStepId, name) => insertStepBefore(definition, beforeStepId, name)}
                  onMoveStepBefore={(stepId, beforeStepId) => moveStepBefore(definition, stepId, beforeStepId)}
                  onRenameStep={(stepId, name) => renameStep(definition, stepId, name)}
                  onRenameDefinition={(name) => renameDefinition(definition, name)}
                  onRemoveStep={(stepId) => removeStep(definition, stepId)}
                  onPublish={
                    onPublishDefinition ? () => void publishWithCheck(definition) : undefined
                  }
                  onEditAttributes={(stepId) =>
                    setAttributeTarget({ definitionId: definition.id, stepId })
                  }
                  onAddGateway={(stepId) => applyFlow(definition, addGateway(definition, stepId, toStepInput))}
                  onAddBranchStep={(target, name) =>
                    applyFlow(definition, addStepToBranch(definition, target, name, toStepInput))
                  }
                  onEditGateway={(gatewayId) => setGatewayTarget({ definitionId: definition.id, gatewayId })}
                  onConfigureStep={(stepId) => setStepConfigTarget({ definitionId: definition.id, stepId })}
                  onEditDynamicApprover={(stepId) => setDynamicTarget({ definitionId: definition.id, stepId })}
                  onBulkAssign={(stepId) => setBulkTarget({ definitionId: definition.id, stepId })}
                  onRevise={
                    editable && onReviseDefinition
                      ? () => onReviseDefinition(definition.id)
                      : undefined
                  }
                  onPickCell={(stepId, column, anchor) =>
                    setCell({ definitionId: definition.id, stepId, column, anchor })
                  }
                  groups={groups}
                  onEditBulkActions={
                    onChangeBulkActionsDefinition ? () => setBulkActionsTarget(definition.id) : undefined
                  }
                  onChangeGroup={
                    onChangeGroupDefinition
                      ? (category) => onChangeGroupDefinition(definition.id, category)
                      : undefined
                  }
                  onDelete={
                    onDeleteDefinition ? () => onDeleteDefinition(definition.id) : undefined
                  }
                  materialCatalog={materialCatalog}
                  onSetStepMaterials={(stepId, materials) =>
                    setStepMaterials(definition, stepId, materials)
                  }
                  linkTargets={publishedDefinitions}
                />
              ))}
            </tbody>
          </table>
        </div>

        {/* THANH CUỘN NGANG ĐỘC LẬP CHỈ DÀNH CHO CỘT CHỨC DANH & RACI */}
        <div className={styles.bottomScrollbarTrack}>
          <div className={styles.bottomScrollbarSpacer} />
          <div
            className={styles.bottomScrollbarRail}
            ref={railRef}
            onScroll={handleRailScroll}
          >
            <div style={{ width: scrollTrackWidth, height: 1 }} />
          </div>
        </div>

        {visibleDefinitions.length > DEFINITIONS_PER_PAGE ? (
          <div className={styles.pagerRow}>
            <span>
              Hiển thị{' '}
              <strong>
                {(currentPage - 1) * DEFINITIONS_PER_PAGE + 1}–
                {Math.min(currentPage * DEFINITIONS_PER_PAGE, visibleDefinitions.length)}
              </strong>{' '}
              / <strong>{visibleDefinitions.length}</strong> quy trình
            </span>
            <div className={styles.pagerControls}>
              <button
                type="button"
                className={styles.pagerBtn}
                disabled={currentPage <= 1}
                onClick={() => setPage(currentPage - 1)}
              >
                ← Trước
              </button>
              <span className={styles.pagerCurrent}>
                {currentPage} / {pageCount}
              </span>
              <button
                type="button"
                className={styles.pagerBtn}
                disabled={currentPage >= pageCount}
                onClick={() => setPage(currentPage + 1)}
              >
                Sau →
              </button>
            </div>
          </div>
        ) : null}
      </article>

      {orgPaneOpen ? (
        <OrgPane
          organization={organization}
          activePositionName={positionQuery}
          onPickPosition={(name) => {
            // Chọn một chức danh trên sơ đồ là muốn gán việc cho nó: lọc ma trận
            // về đúng cột đó, kể cả khi nó chưa tham gia quy trình nào.
            setMode('full');
            setPositionQuery(name);
          }}
          onClose={() => setOrgPaneOpen(false)}
        />
      ) : null}

      {archiveOpen ? (
        <ArchivedDrawer
          definitions={archivedDefinitions}
          groups={groups}
          busy={busy}
          onReactivate={
            editable && onReviseDefinition ? (id) => onReviseDefinition(id) : undefined
          }
          onDelete={onDeleteArchivedDefinition}
          onClose={() => setArchiveOpen(false)}
        />
      ) : null}

      {cell ? (
        <RolePopover
          target={cell}
          definition={definitions.find((item) => item.id === cell.definitionId)}
          busy={busy}
          onClose={() => setCell(undefined)}
          onApply={(change) => {
            const definition = definitions.find((item) => item.id === cell.definitionId);
            if (definition) writeCell(definition, cell.stepId, cell.column, change);
          }}
        />
      ) : null}

      {(() => {
        const definition = definitions.find((item) => item.id === attributeTarget?.definitionId);
        if (!attributeTarget || !definition) return null;
        const step = definition.steps.find((item) => item.id === attributeTarget.stepId);
        return (
          <AttributeEditor
            title={step ? `Thuộc tính bước “${step.name}”` : `Thuộc tính quy trình “${definition.name}”`}
            attributes={step ? step.attributes : definition.attributes}
            usedCodes={usedAttributeCodes(definition, attributeTarget.stepId)}
            entrySteps={
              step
                ? undefined
                : [...definition.steps]
                    .sort((left, right) => left.order - right.order)
                    .map((item) => ({ key: item.key, label: `${item.order}. ${item.name}` }))
            }
            linkedProcessAttributes={
              step ? (definition.attributes ?? []).filter((item) => item.entryStepKeys?.includes(step.key)) : undefined
            }
            onClose={() => setAttributeTarget(undefined)}
            onSave={(next) => saveAttributes(definition, attributeTarget.stepId, next)}
          />
        );
      })()}

      {(() => {
        const definition = definitions.find((item) => item.id === gatewayTarget?.definitionId);
        const gateway = definition?.gateways?.find((item) => item.id === gatewayTarget?.gatewayId);
        if (!definition || !gateway) return null;
        return (
          <GatewayEditor
            key={gateway.id}
            definition={definition}
            gateway={gateway}
            onClose={() => setGatewayTarget(undefined)}
            onSave={(next: ProcedureGatewayDefinition) => {
              applyFlow(definition, replaceGateway(definition, next, toStepInput));
              setGatewayTarget(undefined);
            }}
            onRemove={() => {
              applyFlow(definition, removeGateway(definition, gateway.id, toStepInput));
              setGatewayTarget(undefined);
            }}
          />
        );
      })()}

      {(() => {
        const definition = definitions.find((item) => item.id === stepConfigTarget?.definitionId);
        const step = definition?.steps.find((item) => item.id === stepConfigTarget?.stepId);
        if (!definition || !step) return null;
        return (
          <StepConfigDialog
            key={step.id}
            definition={definition}
            step={step}
            linkTargets={publishedDefinitions}
            exceptions={exceptions}
            readOnly={!editable || definition.status !== 'draft'}
            onClose={() => setStepConfigTarget(undefined)}
            onSave={(change) => saveStepConfig(definition, step.id, change)}
            onOpenAttributes={() => {
              setStepConfigTarget(undefined);
              setAttributeTarget({ definitionId: definition.id, stepId: step.id });
            }}
          />
        );
      })()}

      {(() => {
        const definition = definitions.find((item) => item.id === dynamicTarget?.definitionId);
        const step = definition?.steps.find((item) => item.id === dynamicTarget?.stepId);
        if (!definition || !step) return null;
        return (
          <DynamicApproverEditor
            stepName={step.name}
            current={step.assignments.find((item) => item.subjectType === 'initiator_manager')}
            organization={organization}
            onClose={() => setDynamicTarget(undefined)}
            onSave={(next) => saveDynamicApprover(definition, step.id, next)}
          />
        );
      })()}

      {(() => {
        const definition = definitions.find((item) => item.id === bulkTarget?.definitionId);
        const step = definition?.steps.find((item) => item.id === bulkTarget?.stepId);
        if (!definition || !step) return null;
        // Mọi chức danh (kể cả khi ma trận đang thu gọn) để gán được cả chức danh chưa tham gia quy trình.
        const positionColumns = flattenColumns(fullTree).filter(
          (column) => column.subjectType === 'position',
        );
        const currentRoles = new Map<string, ProcedureRaciRole>();
        for (const column of positionColumns) {
          const assigned = step.assignments.find((item) => isAssignedToColumn(item, column));
          if (assigned) currentRoles.set(column.key, assigned.role);
        }
        return (
          <BulkAssignDialog
            stepName={step.name}
            columns={positionColumns}
            currentRoles={currentRoles}
            organization={organization}
            onClose={() => setBulkTarget(undefined)}
            onApply={(role, picked) => saveBulkAssign(definition, step.id, role, picked)}
          />
        );
      })()}

      {(() => {
        const definition = bulkActionsTarget
          ? definitions.find((item) => item.id === bulkActionsTarget)
          : undefined;
        if (!definition || !onChangeBulkActionsDefinition) return null;
        return (
          <BulkActionsDialog
            definitionName={definition.name}
            value={definition.bulkActions}
            busy={busy}
            onClose={() => setBulkActionsTarget(undefined)}
            onSave={(value) => {
              onChangeBulkActionsDefinition(definition.id, value);
              setBulkActionsTarget(undefined);
            }}
          />
        );
      })()}

      {report ? (
        <MinimalPopupForm
          isOpen
          title={report.report.errors.length ? 'Chưa công bố được' : 'Kiểm tra trước khi công bố'}
          subtitle={
            report.report.errors.length
              ? `Còn ${report.report.errors.length} lỗi cần sửa trước khi công bố.`
              : 'Không có lỗi, nhưng có điểm nên xem lại.'
          }
          maxWidth="640px"
          onClose={() => setReport(undefined)}
        >
          <div className={flowStyles.editor}>
            <ul className={flowStyles.report}>
              {report.report.errors.map((issue, index) => (
                <li key={`e${index}`} className={flowStyles.reportError}>
                  {issue.message}
                </li>
              ))}
              {report.report.warnings.map((issue, index) => (
                <li key={`w${index}`} className={flowStyles.reportWarning}>
                  {issue.message}
                </li>
              ))}
            </ul>
            <footer className={flowStyles.footer}>
              <span />
              <div className={flowStyles.footerRight}>
                <button type="button" className={flowStyles.cancelButton} onClick={() => setReport(undefined)}>
                  Đóng
                </button>
                {!report.report.errors.length && onPublishDefinition ? (
                  <button
                    type="button"
                    className={flowStyles.submitButton}
                    onClick={() => {
                      onPublishDefinition(report.definitionId);
                      setReport(undefined);
                    }}
                  >
                    Vẫn công bố
                  </button>
                ) : null}
              </div>
            </footer>
          </div>
        </MinimalPopupForm>
      ) : null}

      {/* POPUP FORM DIALOG: THÊM QUY TRÌNH MỚI */}
      {onCreateDefinition ? (
        <MinimalPopupForm
          isOpen={createModalOpen}
          title="Thêm quy trình mới"
          onClose={() => setCreateModalOpen(false)}
        >
          <form
            className={styles.popupBody}
            onSubmit={(event) => {
              event.preventDefault();
              if (!newCode.trim() || !newName.trim()) return;
              const code = newCode.trim().toUpperCase();
              onCreateDefinition({
                code,
                name: newName.trim(),
                kind: 'process',
                category: newGroup || undefined,
              });
              setNewlyCreatedCode(code);
              setNewCode('');
              setNewName('');
              setNewGroup('');
              setCreateModalOpen(false);
            }}
          >
            <div className={styles.formGroup}>
              <label className={styles.formLabel}>
                Mã quy trình <span style={{ color: '#ef4444' }}>*</span>
              </label>
              <input
                className={styles.formInput}
                style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}
                placeholder="QT-MUA-VT"
                value={newCode}
                onChange={(event) => setNewCode(event.target.value)}
                autoFocus
                required
              />
            </div>

            <div className={styles.formGroup}>
              <label className={styles.formLabel}>
                Tên quy trình <span style={{ color: '#ef4444' }}>*</span>
              </label>
              <input
                className={styles.formInput}
                placeholder="Tên quy trình"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                required
              />
            </div>

            {groups && groups.length > 0 ? (
              <div className={styles.formGroup}>
                <label className={styles.formLabel}>Nhóm / Danh mục quy trình</label>
                <select
                  className={styles.formSelect}
                  value={newGroup}
                  onChange={(event) => setNewGroup(event.target.value)}
                >
                  <option value="">Chưa phân nhóm</option>
                  {groups.map((group) => (
                    <option key={group.code} value={group.code}>
                      {group.label}
                    </option>
                  ))}
                </select>
              </div>
            ) : null}

            <div className={styles.popupFoot}>
              <button
                type="button"
                className={styles.ghost}
                onClick={() => setCreateModalOpen(false)}
              >
                Huỷ bỏ
              </button>
              <button
                type="submit"
                className={styles.primarySubmitBtn}
                disabled={busy || !newCode.trim() || !newName.trim()}
              >
                {busy ? 'Đang tạo…' : '+ Tạo Quy Trình'}
              </button>
            </div>
          </form>
        </MinimalPopupForm>
      ) : null}

      {/* POPUP PREVIEW CHỨC DANH (CÂY TỔ CHỨC TRỰC THUỘC & DANH SÁCH NHÂN SỰ) */}
      <MinimalPopupForm
        isOpen={Boolean(previewPositionId && previewData)}
        title={previewData?.position.name || 'Chi tiết chức danh'}
        subtitle={
          previewData
            ? `Sơ đồ: ${previewData.treeInfo?.name || 'Mặc định'} · Đơn vị: ${previewData.lineage.at(-1)?.name || '–'
            }`
            : undefined
        }
        maxWidth="820px"
        popupClassName={styles.positionPreviewPopup}
        onClose={() => setPreviewPositionId(undefined)}
      >
        {previewData ? (
          <div className={styles.positionPreviewContent}>
            <div className={styles.positionPreviewGrid}>
              {/* CỘT TRÁI: CÂY TỔ CHỨC TRỰC THUỘC (Ancestor Lineage Tree) */}
              <div className={styles.previewTreeCol}>
                <div className={styles.previewColHeader}>
                  <Network className={styles.previewColIcon} />
                  <div>
                    <h4 className={styles.previewColTitle}>Cây tổ chức trực thuộc</h4>
                    <div className={styles.previewColSubtitle}>
                      <span>{previewData.treeInfo?.name || 'Sơ đồ tổ chức'}</span>
                      {previewData.treeInfo?.isPrimary ? (
                        <span className={styles.previewPrimaryBadge}>Chính</span>
                      ) : null}
                    </div>
                  </div>
                </div>

                <div className={styles.lineageTimeline}>
                  {previewData.lineage.map((unit) => {
                    return (
                      <div key={unit.id} className={styles.lineageStep}>
                        <div className={styles.lineageNodeIconWrap}>
                          <Building2 className={styles.lineageNodeIcon} />
                        </div>
                        <div className={styles.lineageNodeContent}>
                          <div className={styles.lineageNodeHeader}>
                            <span className={styles.lineageNodeName}>{unit.name}</span>
                            {/* <span className={styles.lineageNodeTag}>
                              {isRoot ? 'Đơn vị gốc' : unit.typeName || 'Đơn vị'}
                            </span> */}
                          </div>
                          {unit.headName ? (
                            <span className={styles.lineageNodeHead}>
                              Trưởng đơn vị: <strong>{unit.headName}</strong>
                            </span>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}

                  {/* NODE CHỨC DANH ĐƯỢC HIGHLIGHT NHẸ (Ở CUỐI NHÁNH) */}
                  <div className={`${styles.lineageStep} ${styles.lineageStepTarget}`}>
                    <div className={styles.lineageTargetIconWrap}>
                      {previewData.isHead ? (
                        <ShieldCheck className={styles.lineageTargetIcon} />
                      ) : (
                        <Briefcase className={styles.lineageTargetIcon} />
                      )}
                    </div>
                    <div className={styles.lineageTargetCard}>
                      <div className={styles.lineageTargetHeader}>
                        <span className={styles.lineageTargetName}>
                          {previewData.position.name}
                        </span>
                        <span className={styles.lineageTargetSelectedBadge}>Đang xem</span>
                      </div>
                      <div className={styles.lineageTargetMeta}>
                        {/* <span>Mã: {previewData.position.key}</span> */}
                        {previewData.isHead ? (
                          <span className={styles.managerBadge}>★ Chức danh Quản lý</span>
                        ) : (
                          <span className={styles.regularBadge}>Chức danh thành viên</span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* CỘT PHẢI: DANH SÁCH NHÂN SỰ BỔ NHIỆM */}
              <div className={styles.previewMembersCol}>
                <div className={styles.previewColHeader}>
                  <Users className={styles.previewColIcon} />
                  <div>
                    <h4 className={styles.previewColTitle}>Nhân sự bổ nhiệm</h4>
                    <div className={styles.previewColSubtitle}>
                      <span>{previewData.members.length} nhân sự thuộc chức danh</span>
                    </div>
                  </div>
                </div>

                <div className={styles.membersList}>
                  {previewData.members.length === 0 ? (
                    <div className={styles.membersEmpty}>
                      <Users className={styles.membersEmptyIcon} />
                      <p className={styles.membersEmptyTitle}>Chưa có nhân sự</p>
                    </div>
                  ) : (
                    previewData.members.map((member) => {
                      const initials =
                        member.displayName
                          .trim()
                          .split(/\s+/)
                          .slice(-2)
                          .map((w) => w[0])
                          .join('')
                          .toUpperCase() || 'NV';
                      return (
                        <div
                          key={member.membershipId || member.userId}
                          className={styles.memberCard}
                        >
                          <div className={styles.memberAvatar}>{initials}</div>
                          <div className={styles.memberInfo}>
                            <div className={styles.memberNameRow}>
                              <span className={styles.memberName}>{member.displayName}</span>
                              {member.isHead ? (
                                <span className={styles.memberHeadBadge}>★ Trưởng đơn vị</span>
                              ) : null}
                            </div>
                            <span className={styles.memberEmail}>{member.email || '–'}</span>
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>

            <div className={styles.positionPreviewActions}>
              <button
                type="button"
                className={styles.positionPreviewCloseBtn}
                onClick={() => setPreviewPositionId(undefined)}
              >
                Đóng
              </button>
            </div>
          </div>
        ) : null}
      </MinimalPopupForm>
    </section>
  );
}

/**
 * Một hàng header. Node lá nằm ở tầng cạn hơn được kéo dài xuống hết bảng bằng
 * rowSpan, nhờ đó lưới header phủ kín mà không chồng ô.
 */
function renderHeaderLevel(
  nodes: readonly HeaderNode[],
  level: number,
  depth: number,
  onPreviewPosition?: (positionId: string) => void,
): ReactNode[] {
  const cells: ReactNode[] = [];

  const walk = (node: HeaderNode, current: number) => {
    if (current === level) {
      const isLeaf = node.children.length === 0;
      cells.push(
        <th
          key={node.key}
          colSpan={isLeaf ? 1 : leafCount(node)}
          rowSpan={isLeaf ? depth - level : 1}
          className={[
            isLeaf ? styles.leafHead : styles.groupHead,
            node.highlight === 'head' ? styles.headOfUnit : '',
            node.isTreeBoundary ? styles.treeBoundaryHead : '',
          ]
            .filter(Boolean)
            .join(' ')}
          title={node.tooltip}
        >
          <span className={styles.headLabel}>
            {node.label}
            {node.highlight === 'head' && node.column?.subjectType === 'position' ? (
              <span className={styles.managerBadge}>★ Quản lý</span>
            ) : null}
          </span>
          {node.caption ? <span className={styles.headCaption}>{node.caption}</span> : null}
          {isLeaf && node.column?.subjectType === 'position' && onPreviewPosition ? (
            <button
              type="button"
              className={styles.positionPreviewBtn}
              onClick={(e) => {
                e.stopPropagation();
                onPreviewPosition(node.column!.subjectId);
              }}
              title="Xem cây tổ chức & danh sách nhân sự"
              aria-label={`Xem cây tổ chức và danh sách nhân sự của ${node.label}`}
            >
              <Eye className={styles.positionPreviewIcon} />
            </button>
          ) : null}
        </th>,
      );
      return;
    }
    for (const child of node.children) walk(child, current + 1);
  };

  for (const node of nodes) walk(node, 0);
  return cells;
}

/**
 * Hàng "Điểm rẽ nhánh" chen ngay sau bước đặt gateway. Không có ô RCSI: điểm rẽ
 * nhánh là node tự động, không ai phải làm gì ở đây.
 */
/**
 * Hàng cuối mỗi nhánh: ô nhập tên để thêm bước vào đúng nhánh đó. Nhánh rỗng
 * luôn có hàng này (cả khi chỉ xem) để thấy nhánh đó đi thẳng tới điểm hợp.
 */
/**
 * Cột cây luồng bên trái mỗi hàng bước (QT-U11) — giống cây commit.
 *
 * Lớp phủ tuyệt đối cao bằng CẢ HÀNG (top:0 → bottom:0) nằm trong ô master cố
 * định bên trái, nên trục chính và lane nhánh vẽ bằng các phần tử dọc full-height
 * luôn thẳng trục (x cố định) và nối liền giữa các hàng dù hàng cao thấp khác
 * nhau. Trục chính là đường dọc xám luôn có ở mọi hàng; lane nhánh là đường màu
 * (nét liền cho bước, nét đứt cho hàng "thêm bước"); chỉ hàng điểm rẽ nhánh và
 * hàng điểm hợp mới vẽ đường cong tách/gộp.
 */
function FlowGutter({
  variant,
  color,
  isJoin = false,
  joinColor,
}: {
  variant: 'trunk' | 'branch' | 'gateway' | 'branchAdd';
  color?: string;
  isJoin?: boolean;
  /** Màu đường cong gộp ở hàng điểm hợp — lấy theo nhánh cuối ngay phía trên. */
  joinColor?: string;
}) {
  const mainX = 9;
  const branchX = 19;
  const branchColor = color ?? BRANCH_COLORS[0];
  const showMergeCurve = variant === 'trunk' && isJoin;
  return (
    <div className={styles.flowGutter} aria-hidden="true">
      {/* Trục chính: đường dọc xám full-height ở mọi hàng → liền mạch khi cuộn. */}
      <span className={styles.flowTrunkLine} />
      {/* Lane nhánh full-height: nét liền cho bước, nét đứt cho hàng thêm bước. */}
      {variant === 'branch' ? (
        <span className={styles.flowBranchLine} style={{ background: branchColor }} />
      ) : null}
      {variant === 'branchAdd' ? (
        <span className={styles.flowBranchLineDashed} style={{ borderColor: branchColor }} />
      ) : null}
      {/* Đường cong chỉ ở hàng điểm rẽ nhánh (tách) và hàng điểm hợp (gộp). */}
      {variant === 'gateway' || showMergeCurve ? (
        <svg className={styles.flowSvg} viewBox="0 0 28 100" preserveAspectRatio="none">
          {variant === 'gateway' ? (
            <path
              d={`M${mainX} 50 C ${mainX} 78 ${branchX} 72 ${branchX} 100`}
              fill="none"
              stroke={branchColor}
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
            />
          ) : (
            <path
              d={`M${branchX} 0 C ${branchX} 28 ${mainX} 22 ${mainX} 50`}
              fill="none"
              stroke={joinColor ?? branchColor}
              strokeWidth="2.5"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>
      ) : null}
      {variant === 'gateway' ? (
        <span className={styles.flowDiamond} style={{ left: mainX }} />
      ) : variant === 'branch' ? (
        <span className={styles.flowNode} style={{ left: branchX, background: branchColor, borderColor: branchColor }} />
      ) : variant === 'branchAdd' ? null : (
        <span className={styles.flowNodeMain} style={{ left: mainX }} />
      )}
    </div>
  );
}

interface StepMenuAction {
  readonly id: string;
  readonly label: string;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  readonly separatorBefore?: boolean;
}

/**
 * Menu chuột phải cho thao tác của một bước (QT-U13).
 *
 * Định vị tuyệt đối theo con trỏ rồi kẹp vào khung nhìn, đóng khi bấm ra ngoài
 * hoặc Escape — cùng khuôn mẫu ContextMenu của Workspace.
 */
function StepContextMenu({
  x,
  y,
  actions,
  onClose,
  onPick,
}: {
  x: number;
  y: number;
  actions: readonly StepMenuAction[];
  onClose: () => void;
  onPick: (actionId: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ left: x, top: y });

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const box = element.getBoundingClientRect();
    setPosition({
      left: Math.min(x, window.innerWidth - box.width - 8),
      top: Math.min(y, window.innerHeight - box.height - 8),
    });
  }, [x, y]);

  useEffect(() => {
    const dismiss = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', dismiss, true);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onClose);
    return () => {
      document.removeEventListener('mousedown', dismiss, true);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  if (actions.length === 0) return null;
  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={ref}
      role="menu"
      className={styles.contextMenu}
      style={{ left: position.left, top: position.top }}
    >
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          role="menuitem"
          disabled={action.disabled}
          className={[
            styles.contextItem,
            action.danger ? styles.contextItemDanger : '',
            action.separatorBefore ? styles.contextItemSeparated : '',
          ]
            .filter(Boolean)
            .join(' ')}
          onClick={() => onPick(action.id)}
        >
          {action.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

function BranchAddRow({
  letter,
  branchIndex,
  label,
  nextNumber,
  empty,
  columns,
  busy,
  onAdd,
}: {
  letter: string;
  branchIndex: number;
  label: string;
  nextNumber: number;
  empty: boolean;
  columns: readonly MatrixColumn[];
  busy: boolean;
  onAdd?: (name: string) => void;
}) {
  // QT-U15: ô nhập "thêm bước vào nhánh" chỉ hiện sau khi bấm dấu cộng.
  const [revealed, setRevealed] = useState(false);
  return (
    <tr className={`${styles.branchStepRow} ${styles.branchAddRow}`} data-branch={branchIndex % 6}>
      <td className={styles.masterCell}>
        {/* QT-U11: nhánh (kể cả nhánh rỗng) nối liền trong cây luồng. */}
        <FlowGutter variant="branchAdd" color={BRANCH_COLORS[branchIndex % 6]} />
       <div className={styles.stepLane}>
        <div className={styles.branchAddInner}>
          {/* QT-U12: chỉ còn nhãn nhánh tối giản. */}
          <span className={styles.branchChip} title={`Nhánh ${letter}: “${label}”`}>
            {letter}
          </span>
          {onAdd ? (
            revealed ? (
            <form
              className={styles.addStepForm}
              onSubmit={(event) => {
                event.preventDefault();
                const input = event.currentTarget.elements.namedItem('branchStepName') as HTMLInputElement | null;
                const name = input?.value.trim() || `Bước ${letter}${nextNumber}`;
                onAdd(name);
                if (input) input.value = '';
                setRevealed(false);
              }}
            >
              <span className={styles.addStepNumberBadge}>+{letter}{nextNumber}</span>
              <input
                name="branchStepName"
                className={styles.addStepInput}
                placeholder={
                  empty
                    ? `Nhánh chưa có bước (đi thẳng tới bước hợp) — nhập tên bước ${letter}1…`
                    : `Thêm bước ${letter}${nextNumber} vào nhánh “${label}”…`
                }
                autoComplete="off"
                autoFocus
                disabled={busy}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setRevealed(false);
                }}
              />
              <button type="submit" className={styles.addStepButton} disabled={busy} title={`Thêm bước vào nhánh ${letter}`}>
                <Plus size={12} aria-hidden="true" /> Thêm vào nhánh
              </button>
              <button
                type="button"
                className={styles.addStepCancel}
                onClick={() => setRevealed(false)}
                aria-label="Huỷ thêm bước"
                title="Huỷ"
              >
                ×
              </button>
            </form>
            ) : (
              <button
                type="button"
                className={styles.addStepReveal}
                disabled={busy}
                onClick={() => setRevealed(true)}
                title={`Thêm bước vào nhánh ${letter}`}
              >
                <span className={styles.addStepNumberBadge}>+{letter}{nextNumber}</span>
                Thêm vào nhánh
              </button>
            )
          ) : (
            <span className={styles.branchEmptyNote}>Không có bước — đi thẳng tới bước hợp nhánh</span>
          )}
        </div>
       </div>
      </td>
      {columns.length === 0 ? (
        <td className={styles.addStepEmptyCell} />
      ) : (
        columns.map((column) => (
          <td
            key={column.key}
            className={`${styles.addStepEmptyCell} ${column.isTreeBoundary ? styles.treeBoundaryCell : ''}`}
          />
        ))
      )}
    </tr>
  );
}

function GatewayRow({
  gateway,
  definition,
  columnSpan,
  editable,
  busy,
  onEdit,
}: {
  gateway: ProcedureGatewayDefinition;
  definition: ProcedureDefinition;
  columnSpan: number;
  editable: boolean;
  busy: boolean;
  onEdit?: () => void;
}) {
  const attributes = new Set(
    gateway.branches.flatMap((branch) =>
      (branch.condition?.rules ?? []).flatMap((rule) => gatewayRuleAttributeRefs(definition, rule)).map((ref) => {
        const owner =
          ref.scope === 'process'
            ? definition.attributes
            : definition.steps.find((step) => step.id === ref.stepId)?.attributes;
        return owner?.find((item) => item.code === ref.code)?.name ?? ref.code;
      }),
    ),
  );
  return (
    <tr className={styles.gatewayRow}>
      <td className={styles.masterCell}>
        {/* QT-U11: điểm rẽ nhánh tách khỏi trục chính sang nhánh. */}
        <FlowGutter variant="gateway" color={BRANCH_COLORS[0]} />
       <div className={styles.stepLane}>
        <div className={styles.gatewayInner}>
          <span className={styles.gatewayDiamond} aria-hidden="true" />
          <div className={styles.gatewayText}>
            <strong>{gateway.name}</strong>
            <span>
              {attributes.size ? `Theo ${[...attributes].join(', ')}` : 'Chưa có điều kiện'} · {gateway.branches.length} nhánh
            </span>
          </div>
          {onEdit ? (
            <button type="button" className={styles.flowToolBtn} disabled={busy} onClick={onEdit}>
              {editable ? 'Cấu hình điều kiện' : 'Xem điều kiện'}
            </button>
          ) : null}
        </div>
       </div>
      </td>
      <td className={styles.gatewayFill} colSpan={columnSpan} />
    </tr>
  );
}

function DefinitionRows({
  definition,
  columns,
  open,
  editable,
  busy,
  onToggle,
  onAddStep,
  onInsertStepBefore,
  onMoveStepBefore,
  onRenameStep,
  onRenameDefinition,
  onRemoveStep,
  onPublish,
  onRevise,
  onDelete,
  groups,
  onChangeGroup,
  onEditBulkActions,
  onPickCell,
  materialCatalog,
  onSetStepMaterials,
  linkTargets,
  onEditAttributes,
  onAddGateway,
  onEditGateway,
  onConfigureStep,
  onEditDynamicApprover,
  onBulkAssign,
  onAddBranchStep,
}: {
  /** stepId = null: thuộc tính cấp quy trình. */
  onEditAttributes?: (stepId: string | null) => void;
  onAddGateway?: (afterStepId: string) => void;
  onAddBranchStep?: (target: BranchTarget, name: string) => void;
  onEditGateway?: (gatewayId: string) => void;
  /** Mở Dialog cấu hình bước (SLA, nối tiếp, nhánh, thuộc tính). */
  onConfigureStep?: (stepId: string) => void;
  onEditDynamicApprover?: (stepId: string) => void;
  /** Mở hộp thoại gán một vai cho nhiều chức danh của bước. */
  onBulkAssign?: (stepId: string) => void;
  definition: ProcedureDefinition;
  columns: readonly MatrixColumn[];
  open: boolean;
  editable: boolean;
  busy: boolean;
  onToggle: () => void;
  onAddStep: (name?: string) => void;
  /** Chèn bước mới trước một bước trên trục chính (`null` = cuối); gọi khi kéo "Thêm bước" thả vào giữa các bước. */
  onInsertStepBefore?: (beforeStepId: string | null, name?: string) => void;
  /** Đổi chỗ một bước trên trục chính bằng kéo thả (`null` = xuống cuối). */
  onMoveStepBefore?: (stepId: string, beforeStepId: string | null) => void;
  onRenameStep?: (stepId: string, name: string) => void;
  /** Đổi tên quy trình ngay trên dòng; chỉ truyền khi quy trình là bản nháp và người dùng được sửa. */
  onRenameDefinition?: (name: string) => void;
  onRemoveStep: (stepId: string) => void;
  onPublish?: () => void;
  onRevise?: () => void;
  onDelete?: () => void;
  groups?: readonly { code: string; label: string }[];
  /** Đổi nhóm — chạy được cả khi quy trình đã công bố, khác mọi thao tác sửa khác. */
  onChangeGroup?: (category: string | undefined) => void;
  /** Mở hộp thoại cài đặt duyệt / không duyệt hàng loạt; chạy được cả khi quy trình đã công bố. */
  onEditBulkActions?: () => void;
  onPickCell: (stepId: string, column: MatrixColumn, anchor: { top: number; left: number }) => void;
  materialCatalog?: readonly { code: string; name: string; unit: string }[];
  onSetStepMaterials?: (stepId: string, materials: ProcedureStepMaterial[]) => void;
  /** Các quy trình đã công bố, để chọn làm bước nối tiếp. */
  linkTargets: readonly ProcedureDefinition[];
}) {
  const [deleteConfirmAnchor, setDeleteConfirmAnchor] = useState<{
    top: number;
    left: number;
    arrowLeft: number;
    placement: 'top' | 'bottom';
  } | null>(null);
  /** QT-U13: menu chuột phải cho các thao tác của một bước. */
  const [stepMenu, setStepMenu] = useState<{ x: number; y: number; stepId: string } | null>(null);
  /** QT-U15: ô nhập "thêm bước trên trục chính" chỉ hiện sau khi bấm dấu cộng. */
  const [trunkAddOpen, setTrunkAddOpen] = useState(false);
  /** Đang kéo: một bước có sẵn (đổi chỗ) hoặc nút "Thêm bước" (chèn bước mới). */
  const [drag, setDrag] = useState<{ kind: 'move'; stepId: string } | { kind: 'new'; name: string } | null>(null);
  /** Bước trục chính đang được rê tới: bước kéo sẽ rơi NGAY TRƯỚC nó; `'end'` = cuối trục chính. */
  const [dropBefore, setDropBefore] = useState<string | 'end' | null>(null);
  const endDrag = () => {
    setDrag(null);
    setDropBefore(null);
  };
  const finishDrop = (beforeStepId: string | null) => {
    const current = drag;
    endDrag();
    if (!current) return;
    if (current.kind === 'move') onMoveStepBefore?.(current.stepId, beforeStepId);
    else onInsertStepBefore?.(beforeStepId, current.name || undefined);
  };
  const canDragSteps = Boolean(editable && onMoveStepBefore && onInsertStepBefore);
  const stepKeyById = new Map(definition.steps.map((step) => [step.id, step.key]));
  const flow = useMemo(() => flowRowInfo(definition), [definition]);
  const letters = useMemo(() => branchLetters(definition), [definition]);
  const orderedSteps = useMemo(
    () => [...definition.steps].sort((left, right) => left.order - right.order),
    [definition.steps],
  );
  const trunkCount = orderedSteps.filter((step) => !flow.get(step.id)?.branch).length;
  const branchRow = (gateway: ProcedureGatewayDefinition, branchIndex: number) => {
    const branch = gateway.branches[branchIndex];
    return (
      <BranchAddRow
        key={`branch-add-${gateway.id}-${branch.id}`}
        letter={letters.get(`${gateway.id}:${branchIndex}`) ?? '?'}
        branchIndex={branchIndex}
        label={branch.label}
        nextNumber={branch.stepIds.length + 1}
        empty={branch.stepIds.length === 0}
        columns={columns}
        busy={busy}
        onAdd={
          editable && onAddBranchStep
            ? (name) => onAddBranchStep({ gatewayId: gateway.id, branchId: branch.id }, name)
            : undefined
        }
      />
    );
  };
  /** Nhánh rỗng đứng liền sau nhánh `from - 1` (theo thứ tự nhánh), tới nhánh có bước kế tiếp. */
  const emptyBranchRows = (gateway: ProcedureGatewayDefinition, from: number) => {
    const rows = [];
    for (let index = from; index < gateway.branches.length && gateway.branches[index].stepIds.length === 0; index += 1) {
      rows.push(branchRow(gateway, index));
    }
    return rows;
  };

  const handleDeleteClick = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (deleteConfirmAnchor) {
      setDeleteConfirmAnchor(null);
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const spaceAbove = rect.top;
    const spaceBelow = window.innerHeight - rect.bottom;
    const placement = spaceAbove > 180 || spaceAbove > spaceBelow ? 'top' : 'bottom';
    const top = placement === 'top' ? rect.top - 8 : rect.bottom + 8;
    const boxWidth = 280;
    const btnCenterX = rect.left + rect.width / 2;
    const left = Math.max(16, Math.min(window.innerWidth - boxWidth - 16, btnCenterX - 36));
    const arrowLeft = Math.max(12, Math.min(boxWidth - 20, btnCenterX - left - 4));
    setDeleteConfirmAnchor({ top, left, arrowLeft, placement });
  };

  /**
   * Phân công thuộc về một cột chức danh.
   * Tự động ánh xạ phân công cũ ở cấp đơn vị sang chức danh Quản lý nếu có.
   */
  const ownedBy = (column: MatrixColumn, assignments: readonly ProcedureRaciAssignment[]) => {
    return assignments.filter((item) => isAssignedToColumn(item, column));
  };

  return (
    <>
      <tr className={styles.definitionRow}>
        <td className={styles.masterCell}>
          <div className={styles.definitionCell}>
            {/* HÀNG 1: Expander + Mã + Tên quy trình [trái] ------- Trạng thái [phải] */}
            <div className={styles.definitionRowTop}>
              {editable && onRenameDefinition ? (
                // Bản nháp: tên sửa ngay trên dòng như tên bước (Enter hoặc rời ô để lưu, Esc để huỷ).
                <div className={styles.definitionNameEdit}>
                  <button
                    type="button"
                    className={styles.rowToggle}
                    onClick={onToggle}
                    aria-expanded={open}
                    aria-label={`${open ? 'Thu gọn' : 'Mở rộng'} quy trình ${definition.name}`}
                  >
                    <span className={styles.expander} aria-hidden="true">
                      {open ? '−' : '+'}
                    </span>
                  </button>
                  <input
                    key={definition.name}
                    className={styles.definitionNameInput}
                    defaultValue={definition.name}
                    placeholder="Tên quy trình…"
                    title="Sửa tên quy trình"
                    aria-label="Tên quy trình"
                    disabled={busy}
                    onBlur={(event) => {
                      const value = event.target.value.trim();
                      if (!value) event.target.value = definition.name;
                      else if (value !== definition.name) onRenameDefinition(value);
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') event.currentTarget.blur();
                      if (event.key === 'Escape') {
                        event.currentTarget.value = definition.name;
                        event.currentTarget.blur();
                      }
                    }}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  className={styles.rowToggle}
                  onClick={onToggle}
                  aria-expanded={open}
                >
                  <span className={styles.expander} aria-hidden="true">
                    {open ? '−' : '+'}
                  </span>
                  {/* <span className={styles.codeChip}>{definition.code}</span> */}
                  <span className={styles.definitionName} title={definition.name}>
                    {definition.name}
                  </span>
                </button>
              )}

              <span className={`${styles.status} ${styles[definition.status]}`}>
                {definition.status === 'draft'
                  ? 'Nháp'
                  : definition.status === 'published'
                    ? 'Đã công bố'
                    : 'Lưu trữ'}
              </span>
            </div>

            {/* HÀNG 2: Số bước & phiên bản [trái] ------- Nhóm + Thao tác [phải] */}
            <div className={styles.definitionRowBottom}>
              <span className={styles.definitionSubtitle}>
                {definition.steps.length} bước
                {definition.gateways?.length ? ` · ${definition.gateways.length} rẽ nhánh` : ''} · v
                {definition.versionNumber}
              </span>

              <div className={styles.rowTools}>
                {/* QT-U8: Nhóm & "Thuộc tính QT" chỉ hiện khi quy trình đã sổ bước để chỉnh sửa,
                    thu nhỏ thì ẩn khỏi dòng tên quy trình. */}
                {open && onEditAttributes && (editable || definition.attributes?.length) ? (
                  <button
                    type="button"
                    className={styles.flowToolBtn}
                    disabled={busy || !editable}
                    onClick={() => onEditAttributes(null)}
                  >
                    Thuộc tính QT{definition.attributes?.length ? ` (${definition.attributes.length})` : ''}
                  </button>
                ) : null}
                {open && onEditBulkActions ? (
                  <button
                    type="button"
                    className={styles.flowToolBtn}
                    disabled={busy}
                    onClick={onEditBulkActions}
                  >
                    Hàng loạt
                    {definition.bulkActions?.approve || definition.bulkActions?.reject ? ': bật' : ''}
                  </button>
                ) : null}
                {open && onChangeGroup && groups && groups.length > 0 ? (
                  <select
                    className={styles.groupPicker}
                    value={definition.category ?? ''}
                    disabled={busy}
                    title="Nhóm quy trình"
                    aria-label={`Nhóm của quy trình ${definition.name}`}
                    onChange={(event) => onChangeGroup(event.target.value || undefined)}
                  >
                    <option value="">— Nhóm —</option>
                    {groups.map((group) => (
                      <option key={group.code} value={group.code}>
                        {group.label}
                      </option>
                    ))}
                  </select>
                ) : null}

                {/* KHI QUY TRÌNH LÀ BẢN NHÁP: Nút Công bố */}
                {definition.status === 'draft' && onPublish ? (
                  <button
                    type="button"
                    className={styles.publishBtn}
                    onClick={onPublish}
                    disabled={busy}
                  >
                    Công bố
                  </button>
                ) : null}

                {/* KHI QUY TRÌNH LÀ ĐÃ CÔNG BỐ: Nút Sửa dạng icon SquarePen */}
                {definition.status === 'published' && onRevise ? (
                  <button
                    type="button"
                    className={styles.squarePenBtn}
                    onClick={onRevise}
                    disabled={busy}
                    title="Sửa quy trình"
                    aria-label={`Sửa quy trình ${definition.name}`}
                  >
                    <SquarePen size={14} aria-hidden="true" />
                  </button>
                ) : null}

                {/* KHI QUY TRÌNH LÀ LƯU TRỮ (ARCHIVED): Nút Tái kích hoạt */}
                {definition.status === 'archived' && onRevise ? (
                  <button
                    type="button"
                    className={styles.reactivateBtn}
                    onClick={onRevise}
                    disabled={busy}
                  >
                    Tái kích hoạt
                  </button>
                ) : null}

                {/* NÚT LƯU TRỮ DẠNG ICON ARCHIVE (CHỈ HIỂN THỊ KHI QUY TRÌNH LÀ BẢN NHÁP) */}
                {onDelete && definition.status === 'draft' ? (
                  <div className={styles.popconfirmWrapper}>
                    <button
                      type="button"
                      className={styles.archiveIconBtn}
                      disabled={busy}
                      title="Lưu trữ bản nháp"
                      aria-label={`Lưu trữ bản nháp ${definition.name}`}
                      onClick={handleDeleteClick}
                    >
                      <Archive size={14} aria-hidden="true" />
                    </button>

                    {deleteConfirmAnchor && typeof document !== 'undefined'
                      ? createPortal(
                        <div className={styles.popconfirmPortalLayer}>
                          <div
                            className={styles.popconfirmBackdrop}
                            onClick={() => setDeleteConfirmAnchor(null)}
                          />
                          <div
                            className={`${styles.popconfirmBox} ${deleteConfirmAnchor.placement === 'bottom'
                              ? styles.popconfirmBoxBottom
                              : styles.popconfirmBoxTop
                              }`}
                            style={{
                              position: 'fixed',
                              top: `${deleteConfirmAnchor.top}px`,
                              left: `${deleteConfirmAnchor.left}px`,
                              zIndex: 99999,
                            }}
                          >
                            <div
                              className={
                                deleteConfirmAnchor.placement === 'bottom'
                                  ? styles.popconfirmArrowTop
                                  : styles.popconfirmArrowBottom
                              }
                              style={{ left: `${deleteConfirmAnchor.arrowLeft}px` }}
                            />
                            <div className={styles.popconfirmTitle}>
                              {`Lưu trữ bản nháp “${definition.name}”?`}
                            </div>
                            <div className={styles.popconfirmDesc}>
                              Có thể tái kích hoạt lại bất cứ lúc nào.
                            </div>
                            <div className={styles.popconfirmActions}>
                              <button
                                type="button"
                                className={styles.popconfirmCancelBtn}
                                onClick={() => setDeleteConfirmAnchor(null)}
                              >
                                Huỷ
                              </button>
                              <button
                                type="button"
                                className={styles.popconfirmDangerBtn}
                                onClick={() => {
                                  setDeleteConfirmAnchor(null);
                                  onDelete();
                                }}
                              >
                                Xác nhận lưu trữ
                              </button>
                            </div>
                          </div>
                        </div>,
                        document.body,
                      )
                      : null}
                  </div>
                ) : null}
              </div>
            </div>
          </div>
        </td>

        {columns.length === 0 ? (
          <td className={styles.emptyColumnsCell}>
            <span className={styles.emptyColumnsText}>–</span>
          </td>
        ) : (
          /* QT-U7: giao diện tổng quan để trống phần preview vai trò cho đỡ rối;
             vai trò chi tiết chỉ hiện khi sổ các bước. */
          columns.map((column) => (
            <td
              key={column.key}
              className={`${styles.summaryCell} ${column.isTreeBoundary ? styles.treeBoundaryCell : ''
                }`}
            />
          ))
        )}
      </tr>

      {open
        ? orderedSteps.map((step) => {
          const info = flow.get(step.id);
          const gatewayAfter = info?.gatewayAfter;
          const dynamic = step.assignments.find((item) => item.subjectType === 'initiator_manager');
          return (
          <Fragment key={step.id}>
          <tr
            className={`${styles.stepRow} ${info?.branch ? styles.branchStepRow : ''} ${
              dropBefore === step.id ? styles.dropBeforeRow : ''
            }`}
            data-branch={info?.branch ? info.branch.branchIndex % 6 : undefined}
            onDragEnter={
              canDragSteps && drag && !info?.branch
                ? (event) => {
                    // Chấp nhận thả ngay khi vào hàng, không đợi sự kiện dragover đầu tiên.
                    event.preventDefault();
                    if (dropBefore !== step.id) setDropBefore(step.id);
                  }
                : undefined
            }
            onDragOver={
              canDragSteps && drag && !info?.branch
                ? (event) => {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = drag.kind === 'move' ? 'move' : 'copy';
                    if (dropBefore !== step.id) setDropBefore(step.id);
                  }
                : undefined
            }
            onDrop={
              canDragSteps && drag && !info?.branch
                ? (event) => {
                    event.preventDefault();
                    finishDrop(step.id);
                  }
                : undefined
            }
          >
            <td className={styles.masterCell}>
              {/* QT-U11: cây luồng bên trái mô phỏng cây commit (nhánh tách ra, sáng lên, gộp về trục chính). */}
              <FlowGutter
                variant={info?.branch ? 'branch' : 'trunk'}
                isJoin={!info?.branch && Boolean(info?.joinOf.length)}
                color={info?.branch ? BRANCH_COLORS[info.branch.branchIndex % 6] : undefined}
                joinColor={
                  info?.joinOf.length
                    ? BRANCH_COLORS[(info.joinOf[0].branches.length - 1) % 6]
                    : undefined
                }
              />
             <div
               className={styles.stepLane}
               title="Chuột phải để mở menu thao tác của bước"
               onContextMenu={(event) => {
                 event.preventDefault();
                 setStepMenu({ x: event.clientX, y: event.clientY, stepId: step.id });
               }}
             >
              <div className={styles.stickyInner}>
                {/* QT-U12: chỉ còn nhãn nhánh tối giản (A, B); cây luồng đã thể hiện tách/gộp. */}
                {info?.branch ? (
                  <span className={styles.branchChip} title={`Nhánh ${info.branch.letter}: “${info.branch.branch.label}”`}>
                    {info.branch.letter}
                  </span>
                ) : null}
                {canDragSteps && !info?.branch ? (
                  <span
                    className={styles.dragHandle}
                    draggable
                    title="Kéo để đổi vị trí bước"
                    aria-label={`Kéo bước ${step.name} để đổi vị trí`}
                    onDragStart={(event) => {
                      setDrag({ kind: 'move', stepId: step.id });
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', step.id);
                      const row = event.currentTarget.closest('tr');
                      if (row) event.dataTransfer.setDragImage(row, 16, 16);
                    }}
                    onDragEnd={endDrag}
                  >
                    <GripVertical size={14} aria-hidden="true" />
                  </span>
                ) : null}
                <span className={styles.stepOrderBadge}>{info?.label ?? step.order}</span>
                {editable ? (
                  <input
                    className={styles.stepNameInput}
                    defaultValue={step.name}
                    placeholder="Tên bước…"
                    onBlur={(event) => {
                      const val = event.target.value.trim();
                      if (val && val !== step.name) {
                        onRenameStep?.(step.id, val);
                      }
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        event.currentTarget.blur();
                      }
                    }}
                  />
                ) : (
                  <span className={styles.stepName} title={step.name}>
                    {step.name}
                  </span>
                )}

                {/* QT-U13: các nút thao tác (Cấu hình, Gán nhiều, QL trực tiếp, Rẽ nhánh, Xoá bước)
                    chuyển vào menu chuột phải; ở đây chỉ còn tóm tắt chỉ đọc. */}
                <div className={styles.stepControls}>
                  {step.slaHours ? <span className={styles.slaTag}>SLA {step.slaHours}h</span> : null}
                  {step.approvalMode === 'all' && multiApproverSummary(step.assignments) ? (
                    <span className={styles.attrTag} title={PROCEDURE_APPROVAL_MODE_LABELS.all}>
                      Tất cả phải duyệt
                    </span>
                  ) : null}
                  {step.attributes?.length ? (
                    <span className={styles.attrTag}>{step.attributes.length} thuộc tính</span>
                  ) : null}
                  {step.materials?.length ? (
                    <span className={styles.materialTag}>{step.materials.length} vật tư</span>
                  ) : null}
                  {dynamic ? (
                    <span className={styles.attrTag}>{dynamic.role}: QL trực tiếp</span>
                  ) : null}
                  {step.integration?.module === 'finance' ? (
                    <span className={styles.attrTag}>
                      Tài chính: {PROCEDURE_FINANCE_VOUCHER_KIND_LABELS[step.integration.voucherKind]}
                    </span>
                  ) : null}
                </div>
              </div>
             </div>
              {step.linkedDefinitionId ? (
                <span
                  className={styles.linkCorner}
                  title={`Nối tiếp quy trình “${
                    linkTargets.find((candidate) => candidate.id === step.linkedDefinitionId)?.name ?? 'khác'
                  }”`}
                >
                  <Link2 size={12} aria-hidden="true" />
                </span>
              ) : null}
            </td>

            {columns.length === 0 ? (
              <td className={styles.emptyColumnsCell}>
                <span className={styles.emptyColumnsText}>–</span>
              </td>
            ) : (
              columns.map((column) => {
                const list = ownedBy(column, step.assignments);
                const direct = list[0];
                const rollbackKey = direct?.fixedRollbackStepId
                  ? stepKeyById.get(direct.fixedRollbackStepId)
                  : undefined;
                const openCell = (event: { currentTarget: HTMLElement }) => {
                  const box = event.currentTarget.getBoundingClientRect();
                  onPickCell(step.id, column, { top: box.bottom + 4, left: box.left });
                };

                return (
                  <td
                    key={column.key}
                    className={`${styles.cell} ${column.isTreeBoundary ? styles.treeBoundaryCell : ''
                      }`}
                  >
                    <button
                      type="button"
                      className={`${styles.cellButton} ${direct ? styles[`role${direct.role}`] : styles.cellEmpty
                        }`}
                      disabled={!editable || busy}
                      title={
                        editable
                          ? `${column.label} · ${step.name}`
                          : definition.status === 'archived'
                            ? 'Quy trình đang lưu trữ: bấm “Tái kích hoạt” để sửa.'
                            : definition.status === 'published'
                              ? 'Quy trình đã công bố: bấm “Sửa” ở đầu dòng để đưa về nháp.'
                              : `${column.label} · ${step.name}`
                      }
                      onClick={openCell}
                    >
                      {direct ? direct.role : '–'}
                      {rollbackKey ? <em className={styles.rollback}>{rollbackKey}</em> : null}
                    </button>
                  </td>
                );
              })
            )}
          </tr>
          {info?.branch?.isLast && editable ? branchRow(info.branch.gateway, info.branch.branchIndex) : null}
          {info?.branch?.isLast ? emptyBranchRows(info.branch.gateway, info.branch.branchIndex + 1) : null}
          {gatewayAfter ? (
            <>
              <GatewayRow
                gateway={gatewayAfter}
                definition={definition}
                columnSpan={Math.max(1, columns.length)}
                editable={editable}
                busy={busy}
                onEdit={onEditGateway ? () => onEditGateway(gatewayAfter.id) : undefined}
              />
              {/* Nhánh rỗng không có hàng bước: hiện đúng vị trí theo thứ tự nhánh. */}
              {emptyBranchRows(gatewayAfter, 0)}
            </>
          ) : null}
          </Fragment>
          );
        })
        : null}

      {/* DIRECT INLINE ADD STEP ROW (QT-U15: ô nhập tên chỉ hiện sau khi bấm dấu cộng) */}
      {open && editable ? (
        <tr
          key="direct-add-step"
          className={`${styles.addStepRow} ${dropBefore === 'end' ? styles.dropBeforeRow : ''}`}
          onDragEnter={
            canDragSteps && drag
              ? (event) => {
                  event.preventDefault();
                  if (dropBefore !== 'end') setDropBefore('end');
                }
              : undefined
          }
          onDragOver={
            canDragSteps && drag
              ? (event) => {
                  event.preventDefault();
                  event.dataTransfer.dropEffect = drag.kind === 'move' ? 'move' : 'copy';
                  if (dropBefore !== 'end') setDropBefore('end');
                }
              : undefined
          }
          onDrop={
            canDragSteps && drag
              ? (event) => {
                  event.preventDefault();
                  finishDrop(null);
                }
              : undefined
          }
        >
          <td className={styles.masterCell}>
            <div className={styles.addStepInner}>
              {trunkAddOpen ? (
                <form
                  className={styles.addStepForm}
                  onSubmit={(event) => {
                    event.preventDefault();
                    const form = event.currentTarget;
                    const input = form.elements.namedItem('directStepName') as HTMLInputElement;
                    const val = input?.value?.trim();
                    onAddStep(val || undefined);
                    if (input) input.value = '';
                    setTrunkAddOpen(false);
                  }}
                >
                  <span className={styles.addStepNumberBadge}>
                    +{trunkCount + 1}
                  </span>
                  <input
                    name="directStepName"
                    className={styles.addStepInput}
                    placeholder={
                      definition.gateways?.length
                        ? `Nhập tên bước ${trunkCount + 1} trên trục chính, sau các nhánh (Enter để thêm)…`
                        : `Nhập tên bước ${trunkCount + 1} (Enter để thêm vào bảng)…`
                    }
                    autoComplete="off"
                    autoFocus
                    disabled={busy}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setTrunkAddOpen(false);
                    }}
                  />
                  <button
                    type="submit"
                    className={styles.addStepButton}
                    disabled={busy}
                    draggable={canDragSteps}
                    title="Nhấp để thêm vào cuối, hoặc kéo thả vào giữa các bước để chèn"
                    onDragStart={(event) => {
                      const input = event.currentTarget.form?.elements.namedItem('directStepName') as HTMLInputElement | null;
                      setDrag({ kind: 'new', name: input?.value?.trim() ?? '' });
                      event.dataTransfer.effectAllowed = 'copy';
                      event.dataTransfer.setData('text/plain', 'new-step');
                    }}
                    onDragEnd={endDrag}
                  >
                    <span aria-hidden="true">+</span> Thêm bước
                  </button>
                  <button
                    type="button"
                    className={styles.addStepCancel}
                    onClick={() => setTrunkAddOpen(false)}
                    aria-label="Huỷ thêm bước"
                    title="Huỷ"
                  >
                    ×
                  </button>
                </form>
              ) : (
                <button
                  type="button"
                  className={styles.addStepReveal}
                  disabled={busy}
                  onClick={() => setTrunkAddOpen(true)}
                  draggable={canDragSteps}
                  title="Nhấp để thêm bước, hoặc kéo thả vào giữa các bước để chèn"
                  onDragStart={(event) => {
                    setDrag({ kind: 'new', name: '' });
                    event.dataTransfer.effectAllowed = 'copy';
                    event.dataTransfer.setData('text/plain', 'new-step');
                  }}
                  onDragEnd={endDrag}
                >
                  <span className={styles.addStepNumberBadge}>+{trunkCount + 1}</span>
                  Thêm bước
                </button>
              )}
            </div>
          </td>
          {columns.length === 0 ? (
            <td className={styles.emptyColumnsCell}></td>
          ) : (
            columns.map((column) => (
              <td
                key={column.key}
                className={`${styles.addStepEmptyCell} ${column.isTreeBoundary ? styles.treeBoundaryCell : ''
                  }`}
              ></td>
            ))
          )}
        </tr>
      ) : null}

      {/* QT-U13: menu chuột phải cho các thao tác của bước. */}
      {stepMenu
        ? (() => {
            const step = definition.steps.find((item) => item.id === stepMenu.stepId);
            if (!step) return null;
            const info = flow.get(step.id);
            const dynamic = step.assignments.find((item) => item.subjectType === 'initiator_manager');
            const isTrunk = !info?.branch;
            const gatewayAfter = info?.gatewayAfter;
            const actions: StepMenuAction[] = [];
            if (onConfigureStep) {
              actions.push({ id: 'configure', label: editable ? 'Cấu hình bước' : 'Xem cấu hình' });
            }
            if (editable && onBulkAssign) {
              actions.push({ id: 'bulk', label: 'Gán nhiều chức danh' });
            }
            if (onEditDynamicApprover && (editable || dynamic)) {
              actions.push({
                id: 'dynamic',
                label: dynamic ? `Quản lý trực tiếp (${dynamic.role})` : 'Quản lý trực tiếp',
                disabled: !editable,
              });
            }
            if (editable && isTrunk && !gatewayAfter && onAddGateway) {
              actions.push({ id: 'gateway', label: 'Thêm rẽ nhánh' });
            }
            if (editable) {
              actions.push({ id: 'remove', label: 'Xoá bước', danger: true, separatorBefore: true });
            }
            return (
              <StepContextMenu
                x={stepMenu.x}
                y={stepMenu.y}
                actions={actions}
                onClose={() => setStepMenu(null)}
                onPick={(actionId) => {
                  setStepMenu(null);
                  if (actionId === 'configure') onConfigureStep?.(step.id);
                  else if (actionId === 'bulk') onBulkAssign?.(step.id);
                  else if (actionId === 'dynamic') onEditDynamicApprover?.(step.id);
                  else if (actionId === 'gateway') onAddGateway?.(step.id);
                  else if (actionId === 'remove') onRemoveStep(step.id);
                }}
              />
            );
          })()
        : null}
    </>
  );
}

/**
 * Khai vật tư cho một bước.
 *
 * Chọn từ danh mục Kho chứ không gõ mã tự do: mã sai chỉ lộ ra lúc công bố, và
 * lúc đó người thiết kế đã quên mình gõ gì.
 */

/** Dùng position: fixed vì container bảng có overflow sẽ cắt popover absolute. */
function RolePopover({
  target,
  definition,
  busy,
  onClose,
  onApply,
}: {
  target: CellTarget;
  definition?: ProcedureDefinition;
  busy: boolean;
  onClose: () => void;
  onApply: (change: ProcedureRaciAssignment | undefined) => void;
}) {
  const step = definition?.steps.find((item) => item.id === target.stepId);
  const current = step?.assignments.find(
    (item) => isAssignedToColumn(item, target.column),
  );
  // Bước quay về phải CHẮC CHẮN đã đi qua trên mọi đường tới bước này (cùng luật
  // server kiểm lúc công bố). Khi có nhánh, "đứng trước theo thứ tự" không còn
  // đủ: bước ở điểm hợp không được quay về một bước nằm trong một nhánh.
  const priorSteps = useMemo(() => {
    if (!definition || !step) return [];
    const allowed = dominatorStepIds(buildFlowIndex(definition.steps, definition.gateways), step.id);
    return definition.steps
      .filter((item) => allowed.has(item.id))
      .sort((left, right) => left.order - right.order);
  }, [definition, step]);
  const [rollback, setRollback] = useState(
    current?.fixedRollbackStepId ?? priorSteps.at(-1)?.id ?? '',
  );
  const [pendingRole, setPendingRole] = useState<ProcedureRaciRole>();
  const [eTaskSource, setETaskSource] = useState<ETaskSource>(
    current?.eTaskSource ?? 'manual',
  );

  const cTakenElsewhere = Boolean(
    step?.assignments.some(
      (item) => item.role === 'C' && item.subjectId !== target.column.subjectId,
    ),
  );
  // E phải là chức danh Quản lý (hoặc node gốc). Node position không phải
  // là "Quản lý" thì không được gắn quyền E. Chặn ngay tại nút thay vì để người dùng
  // gán rồi mới báo lỗi lúc công bố.
  const eDisabled = target.column.subjectType === 'position' && !target.column.isHead;
  // "Toàn bộ nhân viên" chỉ dùng cho vai S: các vai còn lại cần người chịu trách nhiệm cụ thể.
  const everyoneOnlyS = target.column.subjectType === 'everyone';

  const apply = (role: ProcedureRaciRole) => {
    if (role === 'C' && priorSteps.length > 0 && !rollback) {
      setPendingRole('C');
      return;
    }
    onApply({
      id: current?.id ?? '',
      role,
      subjectType: target.column.subjectType,
      subjectId: target.column.subjectId,
      subjectLabel: target.column.label,
      fixedRollbackStepId: role === 'C' && rollback ? rollback : undefined,
      eTaskSource: role === 'E' ? eTaskSource : undefined,
      eTaskConfig: undefined,
    });
  };

  const [pos, setPos] = useState<{ top: number; left: number }>(() => ({
    top: target.anchor.top,
    left: target.anchor.left,
  }));

  useEffect(() => {
    const popoverWidth = 280;
    const popoverHeight = 320;
    const margin = 12;

    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;

    let left = target.anchor.left;
    let top = target.anchor.top;

    if (left + popoverWidth > viewportWidth - margin) {
      left = Math.max(margin, viewportWidth - popoverWidth - margin);
    }
    if (left < margin) {
      left = margin;
    }

    if (top + popoverHeight > viewportHeight - margin) {
      const aboveTop = target.anchor.top - popoverHeight - 8;
      if (aboveTop >= margin) {
        top = aboveTop;
      } else {
        top = Math.max(margin, viewportHeight - popoverHeight - margin);
      }
    }

    setPos({ top, left });
  }, [target.anchor.top, target.anchor.left]);

  return (
    <>
      <div className={styles.overlay} onClick={onClose} role="presentation" />
      <div
        className={styles.popover}
        style={{
          top: pos.top,
          left: pos.left,
          maxHeight: 'calc(100vh - 24px)',
          overflowY: 'auto',
        }}
      >
        <header>
          <strong>{target.column.label}</strong>
          <small>
            {target.column.caption ? `${target.column.caption} · ` : ''}
            {step?.name}
          </small>
        </header>

        <div className={styles.roleGrid}>
          {ROLE_ORDER.map((role) => (
            <button
              key={role}
              type="button"
              className={`${styles.roleChoice} ${styles[`role${role}`]} ${current?.role === role ? styles.roleChoiceActive : ''
                }`}
              disabled={busy || (everyoneOnlyS && role !== 'S') || (role === 'C' && cTakenElsewhere) || (role === 'E' && eDisabled)}
              title={
                everyoneOnlyS && role !== 'S'
                  ? '“Toàn bộ nhân viên” chỉ được gán vai S (khởi tạo).'
                  : role === 'C' && cTakenElsewhere
                  ? 'Bước này đã có vai trò C ở cột khác.'
                  : role === 'E' && eDisabled
                    ? 'Vai trò E (Thực thi) chỉ được gán cho chức danh Quản lý.'
                    : ROLE_LABEL[role]
              }
              onClick={() => {
                if (role === 'E') {
                  setPendingRole('E');
                  return;
                }
                apply(role);
              }}
            >
              {role}
            </button>
          ))}
        </div>

        {pendingRole === 'C' || current?.role === 'C' ? (
          <div className={styles.field}>
            <span>Bước quay về khi C trả lại</span>
            <SearchableSelect
              options={priorSteps.map((item) => ({ value: item.id, label: `${item.key} · ${item.name}` }))}
              value={rollback}
              placeholder="Không quay về cố định"
              disabled={busy}
              onChange={setRollback}
            />
            <button
              type="button"
              className={styles.confirm}
              disabled={busy}
              onClick={() => apply('C')}
            >
              {pendingRole === 'C' ? 'Lưu vai trò C' : 'Cập nhật bước quay về'}
            </button>
          </div>
        ) : null}

        {pendingRole === 'E' || current?.role === 'E' ? (
          <div className={styles.field}>
            <span>Nguồn đầu việc</span>
            <SearchableSelect
              options={E_TASK_SOURCE_OPTIONS}
              value={eTaskSource}
              placeholder="Chọn nguồn đầu việc…"
              clearable={false}
              disabled={busy}
              onChange={(value) => setETaskSource(value as ETaskSource)}
            />
            <button
              type="button"
              className={styles.confirm}
              disabled={busy}
              onClick={() => apply('E')}
            >
              {pendingRole === 'E' ? 'Lưu vai trò E' : 'Cập nhật nguồn đầu việc'}
            </button>
          </div>
        ) : null}

        <button
          type="button"
          className={styles.clear}
          disabled={busy || !current}
          onClick={() => onApply(undefined)}
        >
          Xoá vai trò khỏi ô này
        </button>
      </div>
    </>
  );
}
