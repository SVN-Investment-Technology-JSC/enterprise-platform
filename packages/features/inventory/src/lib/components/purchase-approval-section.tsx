'use client';

import {
  INVENTORY_APPROVAL_SUBJECTS,
  INVENTORY_APPROVAL_SUBJECT_LABELS,
  INVENTORY_APPROVAL_SUBJECT_SETTINGS,
  PURCHASE_APPROVAL_DEFAULTS,
  PURCHASE_RULES_DEFAULTS,
  type ApprovalPositionOption,
  type ApprovalProcedureOption,
  type InventoryApprovalSubject,
  type InventorySettingsSnapshot,
  type PurchaseApprovalMode,
  type PurchaseApprovalRequirement,
  type PurchaseApprovalSettings,
  type PurchaseRulesSettings,
} from '@enterprise-platform/contracts-inventory';
import { Popconfirm, SearchableSelect } from '@enterprise-platform/shared-ui';
import { ClipboardCheck, RotateCcw, Save, ShoppingCart } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { loadApprovalPositions, loadApprovalProcedures, saveInventorySetting } from '../inventory-api';
import { loadDirectoryPeople, type DirectoryPerson } from '../user-names';
import { Button } from '../ui/button';

const MODE_OPTIONS = [
  { value: 'POSITION', label: 'Theo chức danh', description: 'Người giữ chức danh được chỉ định (kèm chức danh dự phòng) duyệt' },
  { value: 'USERS', label: 'Chỉ định người duyệt', description: 'Một hoặc hai người cụ thể duyệt' },
  { value: 'PROCEDURE', label: 'Theo quy trình', description: 'Mở hồ sơ ở Quy trình, người duyệt làm ở đó' },
  { value: 'NOT_APPLICABLE', label: 'Không áp dụng', description: 'Không cần duyệt, có hiệu lực ngay khi gửi' },
];

const REQUIREMENT_OPTIONS = [
  { value: 'ANY', label: 'Một trong số họ duyệt là đủ', description: 'Người đầu tiên duyệt thì có hiệu lực; người còn lại không cần duyệt nữa.' },
  { value: 'ALL', label: 'Tất cả phải duyệt', description: 'Có hiệu lực khi cả hai đã duyệt; một người từ chối là bị từ chối.' },
];

const SELF_OPTIONS = [
  { value: 'no', label: 'Chặn: người lập không tự duyệt' },
  { value: 'yes', label: 'Cho phép người lập tự duyệt' },
];

const SUBJECT_HINT: Readonly<Record<InventoryApprovalSubject, string>> = {
  'material-proposal': 'Áp dụng cho đề xuất vật tư do Bán hàng gửi sang. Chỉ đề xuất đã duyệt mới vào Nhu cầu cần mua.',
  'purchase-order': 'Áp dụng khi thủ kho gửi đơn mua đi duyệt. Người có quyền quản lý Kho luôn duyệt thay được.',
};

const PROCEDURE_DESIGNER_PATH = '/modules/procedure#raci';

function sameSettings(a: PurchaseApprovalSettings, b: PurchaseApprovalSettings): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Lập lại cấu hình sạch theo cách duyệt: bỏ phần người duyệt không dùng ở cách đang chọn. */
function cleaned(draft: PurchaseApprovalSettings): PurchaseApprovalSettings {
  const base = {
    mode: draft.mode,
    requirement:
      (draft.mode === 'POSITION' && draft.fallbackPositionId) || (draft.mode === 'USERS' && draft.userIds.filter(Boolean).length > 1) ? draft.requirement : 'ANY',
    allowSelfApproval: draft.mode === 'NOT_APPLICABLE' || draft.mode === 'PROCEDURE' ? false : draft.allowSelfApproval,
  } as const;
  if (draft.mode === 'POSITION') {
    return { ...base, ...(draft.positionId ? { positionId: draft.positionId } : {}), ...(draft.fallbackPositionId ? { fallbackPositionId: draft.fallbackPositionId } : {}), userIds: [] };
  }
  if (draft.mode === 'USERS') return { ...base, userIds: draft.userIds.filter(Boolean) };
  if (draft.mode === 'PROCEDURE') return { ...base, userIds: [], ...(draft.procedureDefinitionId ? { procedureDefinitionId: draft.procedureDefinitionId } : {}) };
  return { ...base, userIds: [] };
}

/** Lỗi cấu hình (tiếng Việt) hoặc chuỗi rỗng nếu lưu được. */
export function purchaseApprovalError(draft: PurchaseApprovalSettings): string {
  if (draft.mode === 'POSITION') {
    if (!draft.positionId) return 'Chọn chức danh duyệt.';
    if (draft.requirement === 'ALL' && !draft.fallbackPositionId) return 'Duyệt song song cần thêm chức danh thứ hai.';
  }
  if (draft.mode === 'USERS') {
    if (draft.userIds.length === 0) return 'Chọn người duyệt.';
    if (draft.requirement === 'ALL' && draft.userIds.length < 2) return 'Duyệt song song cần chọn đủ hai người.';
  }
  if (draft.mode === 'PROCEDURE' && !draft.procedureDefinitionId) return 'Chọn quy trình duyệt.';
  return '';
}

interface RouteResources {
  readonly positions: readonly { value: string; label: string }[];
  readonly people: readonly { value: string; label: string }[];
  readonly procedures: readonly { value: string; label: string }[];
  /** Đã đọc xong danh sách quy trình (kể cả khi trống hoặc lỗi). */
  readonly proceduresLoaded: boolean;
  /** Lỗi khi đọc danh sách quy trình đã công bố (ví dụ Quy trình không trả lời). */
  readonly procedureError: string;
}

/** Lưới của một dòng: hẹp thì xếp dọc (thẻ), từ lg thành bốn cột (loại việc, cách duyệt, quy trình / chức danh, thao tác). Dòng tiêu đề dùng đúng lưới này để thẳng cột. */
const ROW_GRID = 'grid grid-cols-1 items-start gap-x-3 gap-y-2 md:grid-cols-2 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1.5fr)_minmax(0,0.7fr)]';

function Pill({ tone, children }: { readonly tone: 'blue' | 'red'; readonly children: string }) {
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${tone === 'blue' ? 'bg-blue-50 text-blue-700' : 'bg-red-50 text-red-700'}`}>{children}</span>;
}

/** Một dòng cấu hình theo mẫu HRM: loại việc, cách duyệt, quy trình hoặc người duyệt, nút lưu; lưu riêng từng dòng. */
function ApprovalRouteRow({
  subject,
  settings,
  canManage,
  resources,
  onSaved,
}: {
  readonly subject: InventoryApprovalSubject;
  readonly settings: InventorySettingsSnapshot | undefined;
  readonly canManage: boolean;
  readonly resources: RouteResources;
  readonly onSaved: (message: string) => void;
}) {
  const key = INVENTORY_APPROVAL_SUBJECT_SETTINGS[subject];
  const label = INVENTORY_APPROVAL_SUBJECT_LABELS[subject];
  const entry = settings?.[key];
  const saved: PurchaseApprovalSettings = entry?.value ?? PURCHASE_APPROVAL_DEFAULTS;
  const [draft, setDraft] = useState<PurchaseApprovalSettings>(saved);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const next = cleaned(draft);
  const changed = !sameSettings(next, cleaned(saved));
  const problem = purchaseApprovalError(next);
  const blocked = !canManage || busy || !changed || Boolean(problem);
  const change = (patch: Partial<PurchaseApprovalSettings>) => setDraft((current) => ({ ...current, ...patch }));
  const hasSecondPosition = Boolean(draft.fallbackPositionId);
  const hasSecondUser = draft.userIds.filter(Boolean).length > 1;
  const noProcedures = resources.proceduresLoaded && !resources.procedureError && resources.procedures.length === 0;

  // Quy trình đã gắn nhưng không còn trong danh sách đã công bố: vẫn hiện để biết đang gắn gì.
  const procedureOptions = [...resources.procedures];
  if (draft.procedureDefinitionId && !procedureOptions.some((option) => option.value === draft.procedureDefinitionId)) {
    procedureOptions.unshift({ value: draft.procedureDefinitionId, label: 'Quy trình đã gắn (không còn trong danh sách đã công bố)' });
  }

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await saveInventorySetting(key, next, entry?.version ?? 0);
      onSaved(`Đã lưu cách duyệt ${label.toLowerCase()}.`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : `Không lưu được cách duyệt ${label.toLowerCase()}.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <li aria-label={`Cách duyệt ${label}`} data-testid={`approval-row-${subject}`} className={`${ROW_GRID} min-w-0 border-t border-slate-200 px-4 py-3 first:border-t-0`}>
      <div className="flex min-w-0 flex-col gap-1 md:col-span-2 lg:col-span-1">
        <span className="inline-flex items-center gap-2.5">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-blue-50 text-blue-600" aria-hidden>
            {subject === 'purchase-order' ? <ShoppingCart size={16} /> : <ClipboardCheck size={16} />}
          </span>
          <span className="min-w-0 text-sm font-bold text-slate-900">{label}</span>
        </span>
        <span className="text-xs leading-normal text-slate-500">{SUBJECT_HINT[subject]}</span>
        <span className="flex flex-wrap gap-1">{changed ? <Pill tone="blue">Chưa lưu</Pill> : null}</span>
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs font-medium text-slate-500 lg:sr-only">Cách duyệt</span>
        <div role="group" aria-label={`Cách duyệt của ${label}`}>
          <SearchableSelect options={MODE_OPTIONS} value={draft.mode} onChange={(value) => change({ mode: (value as PurchaseApprovalMode) || 'NOT_APPLICABLE' })} clearable={false} disabled={!canManage || busy} placeholder="Chọn cách duyệt" />
        </div>
      </div>

      <div className="flex min-w-0 flex-col gap-1">
        <span className="text-xs font-medium text-slate-500 lg:sr-only">{draft.mode === 'PROCEDURE' ? 'Quy trình' : draft.mode === 'NOT_APPLICABLE' ? 'Người duyệt' : 'Chức danh hoặc người duyệt'}</span>

        {draft.mode === 'POSITION' ? (
          <div className="flex flex-col gap-1.5">
            <div role="group" aria-label={`Chức danh duyệt của ${label}`}>
              <SearchableSelect options={[...resources.positions]} value={draft.positionId ?? ''} placeholder="Chọn chức danh duyệt" clearable={false} disabled={!canManage || busy} onChange={(value) => change({ positionId: value || undefined, fallbackPositionId: draft.fallbackPositionId === value ? undefined : draft.fallbackPositionId })} />
            </div>
            <div role="group" aria-label={`Chức danh dự phòng của ${label}`}>
              <SearchableSelect options={resources.positions.filter((option) => option.value !== draft.positionId)} value={draft.fallbackPositionId ?? ''} placeholder="Chọn chức danh dự phòng (tuỳ chọn)" clearable disabled={!canManage || busy || !draft.positionId} onChange={(value) => change({ fallbackPositionId: value || undefined })} />
            </div>
            {hasSecondPosition ? (
              <div role="group" aria-label={`Khi có nhiều người duyệt của ${label}`}>
                <span className="mb-1 block text-xs font-medium text-slate-600">Khi có nhiều người duyệt</span>
                <SearchableSelect options={REQUIREMENT_OPTIONS} value={draft.requirement} onChange={(value) => change({ requirement: (value as PurchaseApprovalRequirement) || 'ANY' })} clearable={false} disabled={!canManage || busy} />
              </div>
            ) : null}
            <p className="m-0 text-xs text-slate-500">
              {!draft.positionId
                ? 'Chọn chức danh duyệt để lưu.'
                : hasSecondPosition
                  ? draft.requirement === 'ALL'
                    ? 'Người giữ chức danh duyệt và người giữ chức danh dự phòng đều phải duyệt.'
                    : 'Người giữ chức danh duyệt hoặc người giữ chức danh dự phòng đều có thể duyệt.'
                  : 'Chỉ người giữ chức danh duyệt được duyệt (chưa chọn chức danh dự phòng).'}
            </p>
          </div>
        ) : null}

        {draft.mode === 'USERS' ? (
          <div className="flex flex-col gap-1.5">
            <div role="group" aria-label={`Người duyệt thứ nhất của ${label}`}>
              <SearchableSelect options={[...resources.people]} value={draft.userIds[0] ?? ''} placeholder="Chọn người duyệt" clearable={false} disabled={!canManage || busy} onChange={(value) => change({ userIds: [value, draft.userIds[1] === value ? '' : (draft.userIds[1] ?? '')].filter(Boolean) })} />
            </div>
            <div role="group" aria-label={`Người duyệt thứ hai của ${label}`}>
              <SearchableSelect options={resources.people.filter((option) => option.value !== draft.userIds[0])} value={draft.userIds[1] ?? ''} placeholder="Chọn người duyệt thứ hai (tuỳ chọn)" clearable disabled={!canManage || busy || !draft.userIds[0]} onChange={(value) => change({ userIds: [draft.userIds[0], value].filter(Boolean) })} />
            </div>
            {hasSecondUser ? (
              <div role="group" aria-label={`Khi có nhiều người duyệt của ${label}`}>
                <span className="mb-1 block text-xs font-medium text-slate-600">Khi có nhiều người duyệt</span>
                <SearchableSelect options={REQUIREMENT_OPTIONS} value={draft.requirement} onChange={(value) => change({ requirement: (value as PurchaseApprovalRequirement) || 'ANY' })} clearable={false} disabled={!canManage || busy} />
              </div>
            ) : null}
            <p className="m-0 text-xs text-slate-500">
              {!draft.userIds[0] ? 'Chọn người duyệt để lưu.' : hasSecondUser ? (draft.requirement === 'ALL' ? 'Cả hai người đều phải duyệt.' : 'Một trong hai người duyệt là đủ.') : 'Chỉ người này duyệt (chưa chọn người thứ hai).'}
            </p>
          </div>
        ) : null}

        {draft.mode === 'PROCEDURE' ? (
          <div className="flex flex-col gap-1.5">
            <div role="group" aria-label={`Quy trình của ${label}`}>
              <SearchableSelect
                options={procedureOptions}
                value={draft.procedureDefinitionId ?? ''}
                placeholder={noProcedures ? 'Chưa có quy trình đã xuất bản' : 'Chọn quy trình đã công bố'}
                clearable={false}
                disabled={!canManage || busy}
                onChange={(value) => change({ procedureDefinitionId: value || undefined })}
              />
            </div>
            {resources.procedureError ? (
              <p role="alert" className="m-0 text-xs font-medium text-amber-700">
                Không tải được danh sách quy trình nên chưa chọn được quy trình. {resources.procedureError}
              </p>
            ) : noProcedures ? (
              <p role="status" className="m-0 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-xs leading-normal text-amber-800">
                Chưa có quy trình đã xuất bản. Tạo và xuất bản quy trình duyệt ở{' '}
                <a className="font-medium text-blue-700 underline" href={PROCEDURE_DESIGNER_PATH}>
                  trình thiết kế quy trình
                </a>
                , rồi quay lại chọn ở đây.
              </p>
            ) : null}
            {!draft.procedureDefinitionId ? <p className="m-0 text-xs font-medium text-amber-700">Chọn quy trình để lưu.</p> : null}
            <p className="m-0 text-xs text-slate-500">
              Khi gửi duyệt, Kho mở một hồ sơ ở Quy trình; người duyệt xử lý ở đó và Kho đồng bộ kết quả. Cách duyệt khi một bước có nhiều người duyệt đặt ở từng bước của quy trình:{' '}
              <a className="font-medium text-blue-700 underline" href={PROCEDURE_DESIGNER_PATH}>
                mở trình thiết kế quy trình
              </a>{' '}
              → Cấu hình bước.
            </p>
          </div>
        ) : null}

        {draft.mode === 'NOT_APPLICABLE' ? <p className="m-0 flex min-h-9 items-center text-xs text-slate-600">Không cần duyệt: {label.toLowerCase()} có hiệu lực ngay khi gửi.</p> : null}

        {draft.mode === 'POSITION' || draft.mode === 'USERS' ? (
          <div role="group" aria-label={`Người lập của ${label}`}>
            <SearchableSelect options={SELF_OPTIONS} value={draft.allowSelfApproval ? 'yes' : 'no'} onChange={(value) => change({ allowSelfApproval: value === 'yes' })} clearable={false} disabled={!canManage || busy} />
          </div>
        ) : null}

        {error ? <p role="alert" className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1.5 md:col-span-2 lg:col-span-1 lg:justify-end">
        {changed ? (
          <>
            <Popconfirm
              title={`Lưu cách duyệt ${label.toLowerCase()}?`}
              description="Áp dụng từ lúc này; hồ sơ đang chờ duyệt giữ cách duyệt lúc gửi."
              okText="Xác nhận"
              cancelText="Quay lại"
              okType="primary"
              disabled={blocked}
              loading={busy}
              onConfirm={save}
            >
              <Button type="button" disabled={blocked} className="h-9 gap-1 bg-blue-600 px-3 text-xs text-white hover:bg-blue-700" aria-label={`Lưu cách duyệt ${label}`} title={problem || undefined}>
                <Save size={14} aria-hidden />
                {busy ? 'Đang lưu...' : 'Lưu'}
              </Button>
            </Popconfirm>
            <Button type="button" variant="outline" disabled={busy} className="h-9 gap-1 px-3 text-xs" aria-label={`Hoàn tác thay đổi của ${label}`} onClick={() => { setDraft(saved); setError(''); }}>
              <RotateCcw size={14} aria-hidden />
              Hoàn tác
            </Button>
          </>
        ) : null}
      </div>
    </li>
  );
}

/** Quy tắc mua hàng của tenant: có bắt buộc đơn mua gắn đề xuất vật tư đã duyệt hay không. Tự lưu khi đổi. */
function PurchaseRulesCard({
  settings,
  canManage,
  onSaved,
}: {
  readonly settings: InventorySettingsSnapshot | undefined;
  readonly canManage: boolean;
  readonly onSaved: (message: string) => void;
}) {
  const entry = settings?.['purchase.rules'];
  const saved: PurchaseRulesSettings = entry?.value ?? PURCHASE_RULES_DEFAULTS;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const toggle = async (checked: boolean) => {
    setBusy(true);
    setError('');
    try {
      await saveInventorySetting('purchase.rules', { requireApprovedProposal: checked }, entry?.version ?? 0);
      onSaved(checked ? 'Đã bật: đơn mua phải gắn đề xuất vật tư đã duyệt.' : 'Đã tắt: cho phép mua trước, đề xuất sau.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Không lưu được quy tắc mua hàng.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-sm" aria-label="Quy tắc mua hàng">
      <h3 className="m-0 text-sm font-semibold text-slate-800">Quy tắc mua hàng</h3>
      <label className="flex cursor-pointer items-start gap-2 text-sm text-slate-800">
        <input
          type="checkbox"
          className="mt-1"
          checked={saved.requireApprovedProposal}
          disabled={!canManage || busy}
          onChange={(event) => void toggle(event.target.checked)}
        />
        <span className="flex flex-col">
          <span className="font-medium">Đơn mua bắt buộc gắn đề xuất đã duyệt</span>
          <span className="text-xs leading-normal text-slate-500">
            Bật: không gửi duyệt được đơn mua nếu đơn chưa gắn đề xuất vật tư, hoặc còn đề xuất chưa duyệt. Tắt (mặc định): thủ kho được mua trước, gắn đề xuất sau.
          </span>
        </span>
      </label>
      {error ? <p role="alert" className="m-0 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p> : null}
    </section>
  );
}

/**
 * Màn "Duyệt" cho đề xuất vật tư và đơn mua của Kho, theo mẫu cấu hình duyệt đơn từ của HRM nhưng là bản sao riêng:
 * mỗi loại việc một dòng chọn cách duyệt (không duyệt, chức danh, đích danh, quy trình), cộng quy tắc mua hàng.
 */
export function PurchaseApprovalSection({
  settings,
  canManage,
  onSaved,
}: {
  readonly settings: InventorySettingsSnapshot | undefined;
  readonly canManage: boolean;
  readonly onSaved: (message: string) => void;
}) {
  const [positions, setPositions] = useState<ApprovalPositionOption[]>([]);
  const [people, setPeople] = useState<readonly DirectoryPerson[]>([]);
  const [procedures, setProcedures] = useState<ApprovalProcedureOption[]>([]);
  const [procedureError, setProcedureError] = useState('');
  const [proceduresLoaded, setProceduresLoaded] = useState(false);

  useEffect(() => {
    if (!canManage) return;
    void loadApprovalPositions().then(setPositions).catch(() => undefined);
    void loadDirectoryPeople().then(setPeople).catch(() => undefined);
    void loadApprovalProcedures()
      .then((list) => {
        setProcedures(list);
        setProcedureError('');
      })
      .catch((cause: unknown) => setProcedureError(cause instanceof Error ? cause.message : 'Chưa đọc được danh sách quy trình.'))
      .finally(() => setProceduresLoaded(true));
  }, [canManage]);

  const resources = useMemo<RouteResources>(
    () => ({
      positions: positions.map((item) => ({ value: item.id, label: item.name })),
      people: people.map((item) => ({ value: item.userId, label: item.name })),
      procedures: procedures.map((item) => ({ value: item.id, label: `${item.name} (${item.code})` })),
      proceduresLoaded,
      procedureError,
    }),
    [positions, people, procedures, proceduresLoaded, procedureError],
  );

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <section className="flex min-w-0 flex-col rounded-xl border border-slate-200 bg-white shadow-sm" aria-label="Cách duyệt theo loại việc">
        <header className="flex flex-col gap-1 px-5 py-4">
          <h3 className="m-0 text-sm font-bold text-slate-900">Cách duyệt theo loại việc</h3>
          <p className="m-0 text-sm leading-normal text-slate-500">
            Mỗi loại việc chọn một cách duyệt rồi bấm Lưu ở dòng đó. Cấu hình mới chỉ áp dụng cho hồ sơ gửi sau. Chọn "Theo quy trình" để gắn một quy trình đã công bố ở Quy trình, giống cách duyệt đơn từ của Nhân sự.
          </p>
        </header>
        <div aria-hidden="true" className={`${ROW_GRID} hidden border-t border-slate-200 bg-slate-100 px-4 py-2 text-xs font-bold text-slate-600 lg:grid`}>
          <span>Loại việc</span>
          <span>Cách duyệt</span>
          <span>Quy trình / Chức danh, người duyệt</span>
          <span className="text-right">Thao tác</span>
        </div>
        <ul className="m-0 list-none border-t border-slate-200 p-0">
          {INVENTORY_APPROVAL_SUBJECTS.map((subject) => {
            const entry = settings?.[INVENTORY_APPROVAL_SUBJECT_SETTINGS[subject]];
            return (
              <ApprovalRouteRow
                key={`${subject}-${entry?.version ?? 0}`}
                subject={subject}
                settings={settings}
                canManage={canManage}
                resources={resources}
                onSaved={onSaved}
              />
            );
          })}
        </ul>
      </section>
      <PurchaseRulesCard key={`rules-${settings?.['purchase.rules']?.version ?? 0}`} settings={settings} canManage={canManage} onSaved={onSaved} />
    </div>
  );
}
