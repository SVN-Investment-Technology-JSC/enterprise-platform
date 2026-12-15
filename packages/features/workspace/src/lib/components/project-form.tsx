'use client';

import {
  PROJECT_STATUSES,
  type AutoProjectUnit,
  type CreateProjectRequest,
  type CrmCustomerOption,
  type CustomerSummary,
  DEFAULT_PROJECT_PROGRESS_METHOD,
  type Project,
  type ProjectProgressMethod,
  type ProjectReportGroup,
  type ProjectRole,
  type ProjectSummary,
  type ProjectTypeOption,
  type UpdateProjectRequest,
  type ProjectCodePreview,
} from '@enterprise-platform/contracts-workspace';
import { SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { DatePickerInput } from '@enterprise-platform/shared-ui/date-picker';
import { Plus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { formatVndWhileTyping, parseVndInput, toVndInput } from '../money';
import { orgUnitOptions } from '../org-units';
import { loadEntityRelatedRows, saveRelatedChanges } from '../related-objects-link';
import { completedRelated, type PendingRelatedObject } from '../related-objects.model';
import {
  createCustomer,
  linkCrmCustomer,
  listCustomers,
  listProjectGroups,
  listProjectReportGroups,
  listProjectTypes,
  loadProjectArchiveSettings,
  previewProjectCode,
  searchCrmCustomers,
  setProjectReportGroup,
} from '../workspace-api';
import { createProjectGroupNamed } from '../project-group-create';
import { PROGRESS_METHOD_INFO, PROGRESS_METHOD_ORDER } from '../project-progress-methods';
import { PROJECT_STATUS_LABELS } from '../workspace-labels';
import styles from '../workspace.module.scss';
import { ErrorToast } from './error-toast';
import { Choice } from './choice';
import { Dialog, Field } from './dialog';
import { PeoplePicker } from './people-picker';
import { RelatedObjectCreateDialog } from './related-object-create-dialog';
import { RelatedObjectsEditor } from './related-objects-editor';
import { TagPicker } from './tag-picker';
import { TaskTitleListEditor } from './task-title-list-editor';
import { Tooltip } from './tooltip';
import { useDirectory } from './use-directory';
import { roleOptions, useProjectRoles } from './use-project-roles';
import { useRelatedObjectKinds } from './use-related-object-kinds';

/** Loại "khách hàng" của Bán hàng trong giao thức đối tượng liên kết: tạo nhanh khách đi qua đúng loại này. */
const CRM_CUSTOMER_KIND = 'crm.customer';

export interface ProjectFormProps {
  readonly open: boolean;
  /** Rỗng nghĩa là tạo mới; có nghĩa là sửa dự án đó. */
  readonly project?: ProjectSummary;
  readonly onClose: () => void;
  /**
   * `contractValue` ghi qua endpoint tài chính riêng, không đi chung payload
   * dự án: số tiền có hàng rào quyền riêng ở server. `undefined` nghĩa là
   * không đụng tới, `null` là xoá giá trị đang có.
   */
  /**
   * `members` là những người được thêm ngay lúc tạo (ngoài người tạo — người
   * tạo tự thành chủ nhiệm). Nơi gọi gán họ qua endpoint thành viên riêng,
   * cùng kiểu "đi đường riêng" như `contractValue`.
   */
  /**
   * `relatedObjects`: hồ sơ ở module khác chọn lúc tạo (đã đủ loại và hồ sơ, không trùng). Nơi gọi gắn chúng sau khi
   * dự án đã có; lỗi gắn không được làm hỏng lượt tạo (xem `finishProjectCreate`).
   */
  readonly onCreate: (
    input: CreateProjectRequest,
    contractValue?: number | null,
    members?: ReadonlyArray<{ readonly userId: string; readonly role: ProjectRole }>,
    relatedObjects?: readonly PendingRelatedObject[],
    /** Nhóm báo cáo chọn lúc tạo; nơi gọi gán sau khi dự án đã có (xem `finishProjectCreate`), lỗi chỉ cảnh báo. */
    reportGroupId?: string,
  ) => Promise<void>;
  readonly onUpdate: (
    input: UpdateProjectRequest,
    contractValue?: number | null,
  ) => Promise<void>;
  /** Người dùng được xem và sửa tài chính dự án; tắt thì ẩn ô giá trị hợp đồng. */
  readonly financeEnabled?: boolean;
  /** Form sửa vừa gắn hay gỡ đối tượng liên quan: nơi gọi tải lại những chỗ đang hiện danh sách đó. */
  readonly onRelatedChanged?: () => void;
}

interface FormState {
  name: string;
  /** Phòng ban phụ trách: id đơn vị trên cây tổ chức; rỗng là chưa chọn. */
  orgUnitId: string;
  description: string;
  status: string;
  /** Khách hàng chủ quản (thực thể Workspace); rỗng nghĩa là chưa gắn. */
  customerId: string;
  projectType: string;
  tagIds: string[];
  /** Cách tính tiến độ dự án (xem `ProjectProgressMethod`). */
  progressMethod: ProjectProgressMethod;
  startDate: string;
  endDate: string;
  /** Chuỗi người dùng gõ, có dấu chấm ngăn nghìn; đọc bằng `parseVndInput`. */
  contractValue: string;
  /** Nhóm báo cáo (id trong danh mục Cài đặt > Nhóm báo cáo); rỗng là chưa phân nhóm. */
  reportGroupId: string;
}

/** Hôm nay theo múi giờ máy người dùng, dạng `YYYY-MM-DD` cho ô `type="date"`. */
function today(): string {
  const now = new Date();
  return [
    String(now.getFullYear()).padStart(4, '0'),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
  ].join('-');
}

/**
 * Dự án mới mặc định bắt đầu và kết thúc trong hôm nay.
 *
 * Hai ô trống buộc người tạo phải mở lịch chọn tay hai lần cho một việc mà
 * phần lớn trường hợp chỉ cần sửa lại ngày kết thúc.
 */
const emptyForm = (): FormState => ({
  name: '',
  orgUnitId: '',
  description: '',
  status: 'planning',
  customerId: '',
  projectType: '',
  tagIds: [],
  progressMethod: DEFAULT_PROJECT_PROGRESS_METHOD,
  startDate: today(),
  endDate: today(),
  contractValue: '',
  reportGroupId: '',
});

export function ProjectForm({
  open,
  project,
  onClose,
  onCreate,
  onUpdate,
  financeEnabled = false,
  onRelatedChanged,
}: ProjectFormProps) {
  const directory = useDirectory();
  const projectRoles = useProjectRoles();
  const [form, setForm] = useState<FormState>(emptyForm());
  const [error, setError] = useState<string>();
  const [submitting, setSubmitting] = useState(false);
  /** Nhóm dự án trong danh mục (quản trị sửa ở Cài đặt). */
  const [types, setTypes] = useState<readonly ProjectTypeOption[]>([]);
  /** Chỉ quản trị tenant được thêm nhóm; người khác không thấy ô thêm nhóm trong danh sách. */
  const [canCreateGroup, setCanCreateGroup] = useState(false);
  /** Danh mục nhóm báo cáo; rỗng (tenant chưa lập) thì không hiện ô "Nhóm báo cáo". */
  const [reportGroups, setReportGroups] = useState<readonly ProjectReportGroup[]>([]);
  /** Khách hàng để chọn làm chủ quản của dự án. */
  const [customers, setCustomers] = useState<readonly CustomerSummary[]>([]);
  /** Mở phần tạo nhanh khách hàng mới ngay trong hộp dự án. */
  const [addCustomer, setAddCustomer] = useState(false);
  const [newCustomer, setNewCustomer] = useState({ code: '', name: '' });
  const [customerError, setCustomerError] = useState<string>();
  const [savingCustomer, setSavingCustomer] = useState(false);
  /**
   * Tenant bật Bán hàng (D1): chọn khách từ Bán hàng thay cho danh mục Workspace.
   * Chọn một khách thì Workspace tạo (hoặc gắn) bản sao rồi dự án trỏ tới bản sao.
   */
  const [crmMode, setCrmMode] = useState(false);
  const [crmOptions, setCrmOptions] = useState<readonly CrmCustomerOption[]>([]);
  const [crmSearch, setCrmSearch] = useState('');
  const [linkingCustomer, setLinkingCustomer] = useState(false);
  /** Đang mở hộp thoại tạo khách ngay tại đây; khách được tạo ở Bán hàng (form và quyền của Bán hàng) rồi gắn như chọn. */
  const [creatingCrmCustomer, setCreatingCrmCustomer] = useState(false);
  /** "Thêm người" lúc tạo: bật mục rồi chọn người, mỗi người đặt vai trò riêng. */
  const [addPeople, setAddPeople] = useState(false);
  /** Mã dự kiến theo quy tắc ở Cài đặt (chỉ khi tạo); đổi nhóm dự án thì tính lại. */
  const [codePreview, setCodePreview] = useState<ProjectCodePreview>();
  const [newMembers, setNewMembers] = useState<Array<{ userId: string; role: ProjectRole }>>([]);
  /** Công việc tạo sẵn cùng dự án (chỉ khi tạo): lấy mẫu của tenant nếu bật, người tạo thêm hoặc bớt được. */
  const [initialTasks, setInitialTasks] = useState<string[]>([]);
  /** Phòng ban tenant cấu hình tự thêm vào dự án mới; chỉ để báo trước cho người tạo. */
  const [autoUnits, setAutoUnits] = useState<readonly AutoProjectUnit[]>([]);
  /** Số nhân viên cụ thể sẽ tự thêm (cấu hình chung), chỉ để báo. */
  const [autoUserCount, setAutoUserCount] = useState(0);
  /** Đã biết cấu hình của tenant; chưa biết thì để server tự quyết khi gửi. */
  const [templateLoaded, setTemplateLoaded] = useState(false);
  /** Người dùng đã tự sửa danh sách: mẫu tải về chậm không được ghi đè. */
  const tasksTouched = useRef(false);
  const methodTouched = useRef(false);
  /** Loại hồ sơ gắn được; rỗng thì không có khối "Đối tượng liên quan" (form sửa vẫn hiện liên kết đã lưu). */
  const { kinds: relatedKinds, loaded: relatedKindsLoaded } = useRelatedObjectKinds(open);
  /** Bán hàng cho người này tạo khách ngay trong form (bản Bán hàng có tạo nhanh và họ có quyền tạo khách). */
  const crmCustomerCreatable = relatedKinds.some((kind) => kind.key === CRM_CUSTOMER_KIND && kind.create);
  /** Danh sách đang sửa của khối "Đối tượng liên quan" (dòng mới và liên kết đã lưu). */
  const [related, setRelated] = useState<PendingRelatedObject[]>([]);
  /**
   * Liên kết đã lưu lúc mở form và quyền thêm. Form tạo: rỗng ngay. Form sửa: `undefined` tới khi đọc xong; đọc lỗi thì
   * giữ `undefined`, khối bị ẩn và lúc lưu không gắn hay gỡ gì.
   */
  const [relatedBase, setRelatedBase] = useState<{ rows: PendingRelatedObject[]; canAdd: boolean }>();

  useEffect(() => {
    if (!open) return;
    listProjectTypes()
      .then((result) => setTypes(result.items))
      .catch(() => setTypes([]));
    listProjectGroups()
      .then((result) => setCanCreateGroup(result.canEdit))
      .catch(() => setCanCreateGroup(false));
    listProjectReportGroups()
      .then((result) => setReportGroups(result.items))
      .catch(() => setReportGroups([]));
    listCustomers()
      .then((items) => setCustomers(items))
      .catch(() => setCustomers([]));
  }, [open]);

  // Mỗi lần mở form tạo: nạp mẫu công việc tạo sẵn của tenant. Tắt thì danh sách rỗng, người tạo vẫn thêm tay được.
  useEffect(() => {
    if (!open || project) return;
    let alive = true;
    tasksTouched.current = false;
    methodTouched.current = false;
    setInitialTasks([]);
    setAutoUnits([]);
    setAutoUserCount(0);
    setTemplateLoaded(false);
    loadProjectArchiveSettings()
      .then((settings) => {
        if (!alive) return;
        if (!tasksTouched.current) setInitialTasks(settings.defaultTasksEnabled ? [...settings.defaultTaskTitles] : []);
        // Dự án mới theo cách tính mặc định của tenant, trừ khi người tạo đã tự chọn trong lúc chờ tải.
        if (!methodTouched.current) setForm((current) => ({ ...current, progressMethod: settings.defaultProgressMethod }));
        setAutoUnits(settings.autoProjectUnits ?? []);
        setAutoUserCount(settings.autoProjectUserCount ?? settings.autoProjectUsers?.length ?? 0);
        setTemplateLoaded(true);
      })
      // Không đọc được cấu hình: coi như không có mẫu để danh sách thấy trên màn và danh sách gửi đi là một.
      .catch(() => alive && setTemplateLoaded(true));
    return () => {
      alive = false;
    };
  }, [open, project]);

  // Hỏi Bán hàng mỗi lần mở và khi gõ tìm (chờ một nhịp để không gọi mỗi phím). Tenant không bật Bán hàng thì
  // server trả `enabled = false`, form giữ danh mục Workspace như cũ.
  useEffect(() => {
    if (!open) return;
    let alive = true;
    const timer = setTimeout(
      () =>
        void searchCrmCustomers(crmSearch.trim() || undefined)
          .then((result) => {
            if (!alive) return;
            setCrmMode(result.enabled);
            setCrmOptions(result.items);
          })
          .catch((cause) => {
            if (!alive) return;
            // Bán hàng tạm không trả lời: vẫn ở chế độ Bán hàng, báo lỗi để người dùng thử lại.
            const unavailable = (cause as { code?: string })?.code === 'CRM_UNAVAILABLE';
            setCrmMode(unavailable);
            setCrmOptions([]);
            if (unavailable) setCustomerError((cause as { message?: string })?.message);
          }),
      crmSearch ? 300 : 0,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, crmSearch]);

  useEffect(() => {
    if (!open || project) return;
    let alive = true;
    setCodePreview(undefined);
    previewProjectCode(form.projectType || undefined)
      .then((preview) => alive && setCodePreview(preview))
      .catch(() => alive && setCodePreview({ error: 'Không xem trước được mã dự án; mã vẫn được cấp khi lưu.' }));
    return () => {
      alive = false;
    };
  }, [open, project, form.projectType]);

  /** Phòng ban chọn được: các đơn vị trên cây tổ chức, kèm đường dẫn đơn vị cha. */
  const unitOptions = useMemo(() => orgUnitOptions(directory.orgNodes), [directory.orgNodes]);
  /** Tên các phòng ban sẽ tự thêm vào dự án mới; phòng ban không còn trên cây thì bỏ khỏi dòng báo. */
  const autoUnitNames = useMemo(() => {
    const names = new Map(directory.orgNodes.map((node) => [node.id, node.name]));
    return autoUnits.map((unit) => names.get(unit.unitId)).filter((name): name is string => Boolean(name));
  }, [autoUnits, directory.orgNodes]);

  // Nạp lại mỗi lần mở, nếu không hộp thoại sẽ còn giữ giá trị của lần trước.
  useEffect(() => {
    if (!open) return;
    setForm(
      project
        ? {
            name: project.name,
            orgUnitId: project.orgUnitId ?? '',
            description: project.description ?? '',
            status: project.status,
            customerId: project.customerId ?? '',
            projectType: project.projectType ?? '',
            tagIds: [...(project.tagIds ?? [])],
            progressMethod: project.progressMethod,
            startDate: project.startDate ?? '',
            endDate: project.endDate ?? '',
            contractValue: toVndInput(project.finance?.contractValue),
            reportGroupId: project.reportGroupId ?? '',
          }
        : emptyForm(),
    );
    setError(undefined);
    setSubmitting(false);
    setAddPeople(false);
    setNewMembers([]);
    setAddCustomer(false);
    setNewCustomer({ code: '', name: '' });
    setCustomerError(undefined);
    setSavingCustomer(false);
    setCrmSearch('');
    setLinkingCustomer(false);
    setCreatingCrmCustomer(false);
    setRelated([]);
    setRelatedBase(project ? undefined : { rows: [], canAdd: true });
  }, [open, project]);

  // Form sửa: đọc liên kết đã lưu của chính dự án (danh sách của dự án có cả liên kết gắn ở công việc).
  useEffect(() => {
    if (!open || !project) return;
    let alive = true;
    loadEntityRelatedRows({ type: 'project', id: project.id })
      .then((result) => {
        if (!alive) return;
        setRelated(result.rows);
        setRelatedBase(result);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [open, project]);

  const set = (patch: Partial<FormState>) => setForm((current) => ({ ...current, ...patch }));

  /** Tạo nhanh một khách hàng rồi chọn luôn làm chủ quản của dự án. */
  const saveNewCustomer = async () => {
    const code = newCustomer.code.trim().toUpperCase();
    const name = newCustomer.name.trim();
    if (!code || !name) {
      setCustomerError('Nhập cả mã và tên khách hàng.');
      return;
    }
    setCustomerError(undefined);
    setSavingCustomer(true);
    try {
      const created = await createCustomer({ code, name });
      // Đưa vào danh sách ngay để SearchableSelect có nhãn hiển thị.
      setCustomers((current) => [
        { ...created, contractCount: 0, projectCount: 0 },
        ...current,
      ]);
      set({ customerId: created.id });
      setAddCustomer(false);
      setNewCustomer({ code: '', name: '' });
    } catch (cause) {
      setCustomerError((cause as { message?: string })?.message ?? 'Không tạo được khách hàng.');
    } finally {
      setSavingCustomer(false);
    }
  };

  /** Khách đang chọn (bản sao Workspace), để giữ nhãn khi nó không nằm trong kết quả tìm ở Bán hàng. */
  const selectedCustomer = customers.find((customer) => customer.id === form.customerId);
  const crmSelectValue = selectedCustomer?.crmCustomerId
    ? `crm:${selectedCustomer.crmCustomerId}`
    : form.customerId;
  const crmSelectOptions = useMemo(() => {
    const options = crmOptions.map((option) => ({
      value: `crm:${option.crmCustomerId}`,
      label: option.taxCode
        ? `${option.code} · ${option.name} · MST ${option.taxCode}`
        : `${option.code} · ${option.name}`,
    }));
    if (selectedCustomer && !options.some((option) => option.value === crmSelectValue)) {
      options.unshift({ value: crmSelectValue, label: `${selectedCustomer.code} · ${selectedCustomer.name}` });
    }
    return options;
  }, [crmOptions, selectedCustomer, crmSelectValue]);

  /** Chọn khách Bán hàng: đã có bản sao thì dùng luôn, chưa có thì nhờ Workspace tạo bản sao. */
  const chooseCrmCustomer = async (value: string) => {
    setCustomerError(undefined);
    if (!value.startsWith('crm:')) {
      set({ customerId: value });
      return;
    }
    const crmCustomerId = value.slice('crm:'.length);
    const known = customers.find((customer) => customer.crmCustomerId === crmCustomerId);
    if (known) {
      set({ customerId: known.id });
      return;
    }
    setLinkingCustomer(true);
    try {
      const copy = await linkCrmCustomer(crmCustomerId);
      setCustomers((current) => [
        { ...copy, contractCount: 0, projectCount: 0 },
        ...current.filter((customer) => customer.id !== copy.id),
      ]);
      set({ customerId: copy.id });
    } catch (cause) {
      setCustomerError((cause as { message?: string })?.message ?? 'Không chọn được khách hàng từ CRM.');
    } finally {
      setLinkingCustomer(false);
    }
  };

  const submit = async () => {
    setError(undefined);
    // Khách hàng bắt buộc cả lúc tạo lẫn lúc sửa (dự án cũ chưa có khách phải chọn khi sửa).
    if (!form.customerId) {
      setError('Chọn khách hàng cho dự án.');
      return;
    }

    /*
     * Đọc ô giá trị hợp đồng.
     *
     * Chuỗi rỗng nghĩa là "không đặt": lúc tạo thì bỏ qua, lúc sửa thì xoá giá
     * trị cũ. Chuỗi không đọc được phải báo lỗi chứ không âm thầm lưu số sai.
     */
    let contractValue: number | null | undefined;
    if (financeEnabled) {
      const parsed = parseVndInput(form.contractValue);
      if (parsed === undefined) {
        setError('Giá trị hợp đồng: không đọc được số.');
        return;
      }
      if ((parsed ?? 0) < 0) {
        setError('Giá trị hợp đồng không được là số âm.');
        return;
      }
      contractValue = project ? parsed : (parsed ?? undefined);
    }

    setSubmitting(true);
    try {
      if (project) {
        // Nhóm báo cáo đi endpoint riêng, chỉ khi đổi, và TRƯỚC khi lưu dự án: nơi gọi tải lại chi tiết sau `onUpdate`,
        // nên chip "Nhóm báo cáo" hiện ngay nhóm mới. Lỗi chỉ cảnh báo, không chặn lưu các trường khác.
        const nextReportGroup = form.reportGroupId || null;
        if (nextReportGroup !== (project.reportGroupId ?? null)) {
          try {
            await setProjectReportGroup(project.id, { reportGroupId: nextReportGroup });
          } catch (cause) {
            const reason = ((cause as { message?: string })?.message ?? '').replace(/[.\s]+$/, '');
            toast.warning(`Chưa đổi được nhóm báo cáo${reason ? ` (${reason})` : ''}.`);
          }
        }
        await onUpdate({
          name: form.name,
          description: form.description || undefined,
          status: form.status as Project['status'],
          // `null` gỡ khách hàng khỏi dự án khi người dùng xoá lựa chọn.
          customerId: form.customerId || null,
          projectType: form.projectType || null,
          orgUnitId: form.orgUnitId || null,
          tagIds: form.tagIds,
          // Chỉ gửi khi đổi: dự án cũ giữ cách tính cũ nếu người dùng không đụng tới.
          progressMethod: form.progressMethod !== project.progressMethod ? form.progressMethod : undefined,
          // `null` xoá ngày đã đặt; `undefined` sẽ bị hiểu là "không đụng tới".
          startDate: form.startDate || null,
          endDate: form.endDate || null,
        }, contractValue);
        // Dự án đã lưu như trước; liên kết gắn hay gỡ sau đó, lỗi chỉ cảnh báo.
        if (relatedBase) {
          const saved = await saveRelatedChanges(
            { type: 'project', id: project.id },
            relatedBase.rows,
            related,
            `dự án ${project.code}`,
          );
          for (const text of saved.warnings) toast.warning(text);
          if (saved.changed) onRelatedChanged?.();
        }
      } else {
        const members = addPeople && newMembers.length > 0 ? newMembers : undefined;
        await onCreate({
          name: form.name,
          orgUnitId: form.orgUnitId || undefined,
          description: form.description || undefined,
          customerId: form.customerId || undefined,
          projectType: form.projectType || undefined,
          tagIds: form.tagIds,
          progressMethod: form.progressMethod,
          startDate: form.startDate || undefined,
          endDate: form.endDate || undefined,
          // Biết mẫu của tenant hoặc người dùng đã sửa thì gửi danh sách rõ ràng (rỗng là không tạo); chưa biết thì để
          // server theo cấu hình chung.
          initialTasks:
            templateLoaded || tasksTouched.current
              ? initialTasks.map((title) => title.trim()).filter(Boolean)
              : undefined,
        }, contractValue, members, completedRelated(related), form.reportGroupId || undefined);
      }
      onClose();
    } catch (cause) {
      setError((cause as { message?: string })?.message ?? 'Không lưu được dự án.');
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={project ? 'Sửa dự án' : 'Dự án mới'}
      subtitle={project ? `Mã dự án ${project.code}` : undefined}
      size="large"
      submitLabel={project ? 'Lưu thay đổi' : 'Tạo dự án'}
      submitting={submitting}
      error={error}
      onClose={onClose}
      onSubmit={() => void submit()}
    >
      {/* Ô ngắn xếp hai cột, ô dài (tên, nhãn, mô tả) chiếm cả hàng. */}
      <div className={styles.formGrid}>
        <Field label="Nhóm dự án">
          <Choice
            label="Nhóm dự án"
            value={form.projectType}
            emptyOption="Chưa phân loại"
            options={[
              ...types.map((type) => ({ value: type.name, label: type.name })),
              // Nhóm đang gắn mà danh mục chưa tải xong vẫn hiện đúng tên.
              ...(form.projectType && !types.some((type) => type.name === form.projectType)
                ? [{ value: form.projectType, label: form.projectType }]
                : []),
            ]}
            create={
              canCreateGroup
                ? {
                    namePlaceholder: 'Tên nhóm mới',
                    codePlaceholder: 'Mã',
                    codeLabel: 'Mã viết tắt (tuỳ chọn)',
                    addLabel: 'Thêm',
                    addTitle: 'Thêm nhóm',
                    onCreate: async (name, code) => {
                      const created = await createProjectGroupNamed(name, code);
                      setTypes((current) =>
                        current.some((type) => type.name === created) ? current : [...current, { name: created, count: 0 }],
                      );
                      return created;
                    },
                  }
                : undefined
            }
            onChange={(value) => set({ projectType: value })}
          />
        </Field>
        {project ? null : (
          <Field
            label="Mã dự án"
          >
            <input
              value={codePreview?.code ?? (codePreview ? '' : 'Đang tính…')}
              readOnly
              disabled
              aria-label="Mã dự án dự kiến"
            />
            {codePreview?.error ? (
              <p role="alert" className={styles.alert}>
                {codePreview.error}
              </p>
            ) : null}
          </Field>
        )}
        {project ? (
          <Field label="Trạng thái">
            <Choice
              label="Trạng thái"
              value={form.status}
              options={PROJECT_STATUSES.map((status) => ({
                value: status,
                label: PROJECT_STATUS_LABELS[status],
              }))}
              onChange={(value) => set({ status: value })}
            />
          </Field>
        ) : null}
        <Field label="Tên dự án" className={styles.formSpanAll}>
          <input
            value={form.name}
            required
            maxLength={180}
            onChange={(event) => set({ name: event.target.value })}
          />
        </Field>
        <Field
          label="Phòng ban phụ trách"
        >
          <SearchableSelect
            options={[
              ...unitOptions,
              // Phòng ban đang gắn mà cây tổ chức chưa tải xong (hoặc đã bị xoá) vẫn hiện, không mất lựa chọn.
              ...(form.orgUnitId && !unitOptions.some((option) => option.value === form.orgUnitId)
                ? [{ value: form.orgUnitId, label: directory.loaded ? 'Đơn vị không còn trên cây tổ chức' : 'Đang tải…' }]
                : []),
            ]}
            value={form.orgUnitId}
            placeholder="Chọn phòng ban (gõ tên để lọc)…"
            emptyText={directory.degraded ? 'Không đọc được cây tổ chức lúc này.' : 'Không có đơn vị nào khớp.'}
            clearable
            onChange={(value) => set({ orgUnitId: value })}
          />
        </Field>
        {crmMode ? (
          <Field label="Khách hàng" required>
            <div className={styles.selectWithAction}>
              <SearchableSelect
                options={crmSelectOptions}
                value={crmSelectValue}
                placeholder="Chọn khách hàng từ CRM (gõ mã, tên hoặc mã số thuế để tìm)…"
                emptyText="Không có khách hàng nào khớp ở CRM."
                disabled={linkingCustomer}
                clearable
                onSearchChange={setCrmSearch}
                onChange={(value) => void chooseCrmCustomer(value)}
              />
              {/* Nút luôn có; người không được tạo khách ở CRM thấy nút mờ kèm lý do, thay vì một lối đi khác dễ nhầm. */}
              <Tooltip
                content={
                  crmCustomerCreatable
                    ? 'Thêm khách hàng mới'
                    : relatedKindsLoaded
                      ? 'Bạn chưa có quyền tạo khách hàng ở CRM (cần quyền ghi cơ hội / khách hàng).'
                      : 'Đang kiểm tra quyền tạo khách hàng…'
                }
              >
                <span>
                  <button
                    type="button"
                    className={styles.draftIconButton}
                    aria-label="Thêm khách hàng mới"
                    disabled={linkingCustomer || !crmCustomerCreatable}
                    onClick={() => setCreatingCrmCustomer(true)}
                  >
                    <Plus size={15} />
                  </button>
                </span>
              </Tooltip>
            </div>
            <ErrorToast message={customerError} />
            <RelatedObjectCreateDialog
              kind={creatingCrmCustomer ? CRM_CUSTOMER_KIND : undefined}
              kindLabel="Khách hàng"
              onClose={() => setCreatingCrmCustomer(false)}
              onCreated={(created) => {
                setCreatingCrmCustomer(false);
                // Khách đã có ở Bán hàng: gắn bản sao vào Workspace và chọn luôn, đúng như chọn từ danh sách.
                void chooseCrmCustomer(`crm:${created.id}`);
              }}
            />
          </Field>
        ) : (
        <Field label="Khách hàng" required>
          <div className={styles.selectWithAction}>
            <SearchableSelect
              options={customers.map((customer) => ({
                value: customer.id,
                label: `${customer.code} · ${customer.name}`,
              }))}
              value={form.customerId}
              placeholder="Chọn khách hàng (gõ mã hoặc tên để lọc)…"
              emptyText="Chưa có khách hàng nào khớp."
              clearable
              onChange={(value) => set({ customerId: value })}
            />
            {/* Dấu + mở khung tạo nhanh ngay dưới ô (mã và tên), tạo xong tự chọn khách mới. */}
            <Tooltip content="Thêm khách hàng nhanh">
              <span>
                <button
                  type="button"
                  className={styles.draftIconButton}
                  aria-label="Thêm khách hàng nhanh"
                  aria-expanded={addCustomer}
                  onClick={() => setAddCustomer(true)}
                >
                  <Plus size={15} />
                </button>
              </span>
            </Tooltip>
          </div>
          {addCustomer ? (
            // Tạo nhanh khách hàng ngay trong hộp dự án, khỏi rời form rồi quay lại.
            <div className={styles.inlineCreate}>
              <div className={styles.fieldRow}>
                <input
                  value={newCustomer.code}
                  placeholder="Mã khách hàng"
                  maxLength={32}
                  aria-label="Mã khách hàng mới"
                  onChange={(event) =>
                    setNewCustomer((current) => ({ ...current, code: event.target.value }))
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void saveNewCustomer();
                    }
                  }}
                />
                <input
                  value={newCustomer.name}
                  placeholder="Tên khách hàng"
                  maxLength={180}
                  aria-label="Tên khách hàng mới"
                  onChange={(event) =>
                    setNewCustomer((current) => ({ ...current, name: event.target.value }))
                  }
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      void saveNewCustomer();
                    }
                  }}
                />
              </div>
              <ErrorToast message={customerError} />
              <div className={styles.rowActions}>
                <button
                  type="button"
                  className={styles.buttonSmall}
                  disabled={savingCustomer}
                  onClick={() => void saveNewCustomer()}
                >
                  {savingCustomer ? 'Đang lưu…' : 'Lưu khách hàng'}
                </button>
                <button
                  type="button"
                  className={styles.buttonGhost}
                  onClick={() => {
                    setAddCustomer(false);
                    setCustomerError(undefined);
                  }}
                >
                  <X size={14} /> Huỷ
                </button>
              </div>
            </div>
          ) : null}
        </Field>
        )}
        <Field label="Ngày bắt đầu">
          <DatePickerInput
            height={38}
            value={form.startDate}
            onChange={(value) => set({ startDate: value })}
          />
        </Field>
        <Field label="Ngày kết thúc">
          <DatePickerInput
            height={38}
            value={form.endDate}
            onChange={(value) => set({ endDate: value })}
          />
        </Field>
        <Field
          label="Cách tính tiến độ"
        >
          <Choice
            label="Cách tính tiến độ"
            value={form.progressMethod}
            selectOnly
            options={[
              ...PROGRESS_METHOD_ORDER,
              // Dự án có từ trước vẫn đang dùng cách cũ: hiện đúng để không bị đổi ngầm khi lưu.
              ...(form.progressMethod === 'weighted_hours' ? (['weighted_hours'] as const) : []),
            ].map((method) => ({ value: method, label: PROGRESS_METHOD_INFO[method].label }))}
            renderOption={(option) => (
              <span>
                <b>{option.label}</b>
                <br />
                <small>{PROGRESS_METHOD_INFO[option.value as ProjectProgressMethod].description}</small>
              </span>
            )}
            onChange={(value) => {
              methodTouched.current = true;
              set({ progressMethod: value as ProjectProgressMethod });
            }}
          />
        </Field>
        {/*
          Giá trị hợp đồng nhập ngay lúc lập dự án: đó là con số mọi báo cáo
          lợi nhuận dựa vào, và bắt người dùng tạo xong rồi mới mở tab Tài
          chính để điền là thừa một bước. Ô chỉ hiện với người được xem tài
          chính — server cũng chỉ nhận lệnh ghi từ chủ nhiệm và quản lý.
        */}
        {financeEnabled ? (
          <Field label="Giá trị hợp đồng (VND, trước VAT)">
            <input
              inputMode="decimal"
              value={form.contractValue}
              placeholder="Ví dụ 2.500.000.000"
              onChange={(event) =>
                set({ contractValue: formatVndWhileTyping(event.target.value) })
              }
            />
          </Field>
        ) : null}
        {/* Nhóm báo cáo chỉ hiện khi tenant đã lập danh mục (Cài đặt > Nhóm báo cáo). */}
        {reportGroups.length > 0 ? (
          <Field label="Nhóm báo cáo">
            <Choice
              label="Nhóm báo cáo"
              value={reportGroups.some((group) => group.id === form.reportGroupId) ? form.reportGroupId : ''}
              emptyOption="Chưa có nhóm báo cáo"
              options={reportGroups.map((group) => ({ value: group.id, label: group.name }))}
              onChange={(value) => set({ reportGroupId: value })}
            />
          </Field>
        ) : null}
        <Field label="Nhãn" className={styles.formSpanAll}>
          <TagPicker selected={form.tagIds} onChange={(tagIds) => set({ tagIds })} />
        </Field>
        <Field label="Mô tả" className={styles.formSpanAll}>
          <textarea
            rows={3}
            value={form.description}
            onChange={(event) => set({ description: event.target.value })}
          />
        </Field>
      </div>

      {/* Hồ sơ ở nơi khác gắn với dự án; form sửa hiện cả liên kết đã lưu. Không có loại nào thì không hiện. */}
      {relatedBase && ((relatedBase.canAdd && relatedKinds.length > 0) || related.length > 0) ? (
        <div className={styles.draftOptions}>
          <RelatedObjectsEditor
            kinds={relatedKinds}
            value={related}
            onChange={setRelated}
            ariaPrefix="Đối tượng liên quan"
            canAdd={relatedBase.canAdd}
            defaultOpen={Boolean(project) && related.length > 0}
            disabled={submitting}
          />
        </div>
      ) : null}

      {project ? null : (
        <Field
          label="Công việc tạo sẵn"
        >
          <TaskTitleListEditor
            idPrefix="Công việc tạo sẵn"
            titles={initialTasks}
            emptyText="Chưa tạo sẵn công việc nào."
            onChange={(next) => {
              tasksTouched.current = true;
              setInitialTasks(next);
            }}
          />
        </Field>
      )}

      {project || (autoUnitNames.length === 0 && autoUserCount === 0) ? null : (
        <p className={styles.fieldHint}>
          Sẽ tự thêm: {[...autoUnitNames, ...(autoUserCount > 0 ? [`${autoUserCount} nhân viên cụ thể`] : [])].join(', ')}.
        </p>
      )}

      {/*
        Thêm người ngay lúc lập dự án: người tạo luôn là chủ nhiệm. Mỗi người
        thêm vào đặt vai trò riêng (có thể khác nhau). Nếu đặt một người làm chủ
        nhiệm thì người tạo tự lùi về Quản lý để dự án vẫn có đúng một chủ nhiệm.
      */}
      {project ? null : (
        <>
          <label className={styles.checkbox}>
            <input
              type="checkbox"
              checked={addPeople}
              onChange={(event) => setAddPeople(event.target.checked)}
            />
            Thêm người vào dự án ngay khi tạo
          </label>

          {addPeople ? (
            <>
              <Field label="Người tham gia">
                <PeoplePicker
                  people={directory.people}
                  selected={newMembers.map((member) => member.userId)}
                  onChange={(ids) =>
                    setNewMembers((prev) => {
                      const byId = new Map(prev.map((member) => [member.userId, member]));
                      return ids.map(
                        (userId) =>
                          byId.get(userId) ?? { userId, role: 'member' as ProjectRole },
                      );
                    })
                  }
                  nameOf={directory.nameOf}
                  placeholder="Tìm theo tên, chức danh hoặc đơn vị"
                  degraded={directory.degraded}
                  loaded={directory.loaded}
                />
              </Field>
              {newMembers.length > 0 ? (
                <ul className={styles.memberList}>
                  {newMembers.map((member) => (
                    <li key={member.userId}>
                      <span className={styles.memberName}>{directory.nameOf(member.userId)}</span>
                      <span className={styles.memberRole}>
                        <Choice
                          label={`Vai trò của ${directory.nameOf(member.userId)}`}
                          value={member.role}
                          options={roleOptions(projectRoles, true)}
                          onChange={(value) =>
                            setNewMembers((prev) =>
                              prev.map((entry) =>
                                entry.userId === member.userId
                                  ? { ...entry, role: value as ProjectRole }
                                  : entry,
                              ),
                            )
                          }
                        />
                        <button
                          type="button"
                          className={styles.iconButton}
                          aria-label={`Bỏ ${directory.nameOf(member.userId)}`}
                          onClick={() =>
                            setNewMembers((prev) =>
                              prev.filter((entry) => entry.userId !== member.userId),
                            )
                          }
                        >
                          ×
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </Dialog>
  );
}
