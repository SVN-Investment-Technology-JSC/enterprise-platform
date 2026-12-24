'use client';

import type {
  CreateMaintenanceIncidentRequest,
  CreateMaintenanceScheduleRequest,
  MaintenanceSchedule,
  UpdateMaintenanceScheduleRequest,
  MaintenanceFrequencyCatalog,
  MaintenanceHistoryFilter,
  MaintenanceHistoryPage,
  MaintenanceMatrix,
  MaintenanceOccurrence,
  MaintenanceSettingsSnapshot,
  MaintenanceWorkspace,
} from '@enterprise-platform/contracts-maintenance';
import { MAINTENANCE_ASSISTANT_ACTIONS } from '@enterprise-platform/contracts-maintenance';
import {
  ModuleSettingsView,
  ModuleShell,
  useAssistantSaved,
  useHashView,
  type ModuleNavItem,
} from '@enterprise-platform/feature-module-shell';
import { AppIcon, formatDate, toast } from '@enterprise-platform/shared-ui';
import { CalendarPlus, Plus, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from './ui/button';
import { IncidentForm } from './components/incident-form';
import { describeIncidentOutcome, incidentAssets } from './incident-outcome';
import { FrequencyCatalogEditor } from './components/frequency-catalog-editor';
import { IncidentSlaEditor } from './components/incident-sla-editor';
import { MaintenanceHistory } from './components/maintenance-history';
import { MaintenanceOccurrences, type OccurrencePreset } from './components/maintenance-occurrences';
import { MaintenanceSchedulesTable } from './components/maintenance-schedules';
import { ScheduleCreateDialog } from './components/schedule-dialogs';
import { DEFAULT_FREQUENCY_OPTIONS, makeFrequencyLookup, todayLocalISO, usageByFrequency } from './schedule-rules';
import {
  assignMaintenanceOccurrence,
  completeMaintenanceOccurrence,
  createMaintenanceIncident,
  createMaintenanceSchedule,
  deleteMaintenanceSchedule,
  httpStatusOf,
  loadMaintenanceHistory,
  loadTenantMembers,
  loadMaintenanceMatrix,
  loadMaintenanceWorkspace,
  loadMaintenanceOccurrence,
  loadOrganizationUnitNames,
  loadMaintenanceSettings,
  loadTenantHomePath,
  removeAssetFromMatrix,
  resubmitMaintenanceOccurrence,
  runMaintenanceNow,
  simulateDemoOccurrence,
  saveMaintenanceMatrix,
  loadPerformersByInstanceCode,
  saveMaintenanceSetting,
  retryMaintenanceDispatch,
  skipNextOccurrence,
  updateMaintenanceSchedule,
  uploadOccurrenceAttachment,
} from './maintenance-api';
import { MaintenanceOverview, type MaintenanceDashboardActions } from './maintenance-overview';
import {
  AlertTriangle,
  CalendarClock,
  Grid3X3,
  History as LucideHistory,
  LayoutDashboard,
  Settings,
} from 'lucide-react';
import { MaintenanceMatrixBoard } from './components/maintenance-matrix';
import { validateFrequencyDraft } from './frequency-validation';
import { describeCompletionError, describeDispatchFailure, describeError } from './maintenance-messages';

type View = 'dashboard' | 'matrix' | 'schedules' | 'occurrences' | 'history' | 'settings';

const NAV: readonly ModuleNavItem<View>[] = [
  { id: 'dashboard', label: 'Tổng quan', icon: <AppIcon slot="nav.dashboard" fallback={LayoutDashboard} size={16} /> },
  { id: 'matrix', label: 'Ma trận bảo trì', group: 'Vận hành', icon: <AppIcon slot="sidebar.maintenance.matrix" fallback={Grid3X3} size={16} /> },
  { id: 'schedules', label: 'Lịch bảo trì', group: 'Vận hành', icon: <AppIcon slot="sidebar.maintenance.schedules" fallback={CalendarClock} size={16} /> },
  { id: 'occurrences', label: 'Phiếu phát sinh', group: 'Vận hành', icon: <AppIcon slot="sidebar.maintenance.occurrences" fallback={AlertTriangle} size={16} /> },
  { id: 'history', label: 'Lịch sử', group: 'Vận hành', icon: <AppIcon slot="sidebar.maintenance.history" fallback={LucideHistory} size={16} /> },
  { id: 'settings', label: 'Cài đặt', group: 'Quản trị', icon: <AppIcon slot="nav.settings" fallback={Settings} size={16} /> },
];

const VIEW_IDS = NAV.map((item) => item.id);
const INCIDENT_ACTION_KEYS = [MAINTENANCE_ASSISTANT_ACTIONS.createIncident.key];

/** Nhãn dự phòng khi chưa đọc được danh mục tần suất từ cấu hình module. */
const FALLBACK_FREQUENCY_LABEL: Record<string, string> = {
  day: 'Ngày',
  week: 'Tuần',
  month: 'Tháng',
  quarter: 'Quý',
  year: 'Năm',
};

/** Số yêu cầu chạy cùng lúc khi xử lý hàng loạt: đủ nhanh mà không dồn dập lên máy chủ. */
const BATCH_CONCURRENCY = 4;

/** Một lúc chỉ giữ một thông báo lỗi: lỗi mới thay lỗi cũ thay vì chồng lên nhau. */
const ERROR_TOAST_ID = 'maintenance-error';
/** Lỗi khiến cả màn trống (không tải được dữ liệu) cần ở lại lâu hơn mặc định. */
const LOAD_ERROR_DURATION_MS = 12_000;

/** Số dòng mỗi lần tải của Lịch sử (máy chủ tối đa 100); bảng tự chia trang 10/20/50/100 trên các dòng đã tải. */
const DEFAULT_HISTORY_LIMIT = 100;

/** Báo lỗi bằng toast. `title` là việc không làm được, `description` là lý do hoặc việc nên làm tiếp. */
function showError(title: string, description?: string, duration?: number) {
  toast.error({ title, ...(description ? { description } : {}) }, { id: ERROR_TOAST_ID, ...(duration ? { duration } : {}) });
}

/** Báo lỗi của một thao tác; thông báo kỹ thuật (mã HTTP, lỗi mạng) được đổi thành lời dễ hiểu. */
function notifyError(cause: unknown, fallback: string, duration?: number) {
  showError(describeError(cause, fallback), undefined, duration);
}

export function MaintenanceScreen() {
  const { view, sub, navigate: navigateRaw } = useHashView<View>({ views: VIEW_IDS, fallback: 'dashboard' });
  // Ma trận còn thay đổi chưa lưu: hỏi trước khi rời màn, vì chuyển màn tháo luôn ma trận và mất bản nháp.
  const matrixDirtyRef = useRef(false);
  const onMatrixDirtyChange = useCallback((dirty: boolean) => {
    matrixDirtyRef.current = dirty;
  }, []);
  const navigate = useCallback(
    (next: View, nextSub?: string) => {
      if (
        matrixDirtyRef.current &&
        next !== 'matrix' &&
        !window.confirm('Ma trận còn thay đổi chưa lưu. Rời khỏi màn này sẽ mất các thay đổi đó. Tiếp tục?')
      ) {
        return;
      }
      navigateRaw(next, nextSub);
    },
    [navigateRaw],
  );
  const [matrix, setMatrix] = useState<MaintenanceMatrix>();
  const [unitNames, setUnitNames] = useState<ReadonlyMap<string, string>>(new Map());
  const [workspace, setWorkspace] = useState<MaintenanceWorkspace>();
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [homePath, setHomePath] = useState('/');
  const [history, setHistory] = useState<MaintenanceHistoryPage>();
  const [historyFilter, setHistoryFilter] = useState<MaintenanceHistoryFilter>({});
  const [selectedOccurrence, setSelectedOccurrence] = useState<MaintenanceOccurrence>();
  useEffect(() => {
    if (view !== 'history' || !sub) return;
    let active = true;
    void loadMaintenanceOccurrence(sub).then((occurrence) => {
      if (active) setSelectedOccurrence(occurrence);
    }).catch((cause) => { if (active) notifyError(cause, 'Không tải được phiếu bảo trì.'); });
    return () => { active = false; };
  }, [view, sub]);
  const [members, setMembers] = useState<readonly { userId: string; displayName: string }[]>([]);
  const [incidentOpen, setIncidentOpen] = useState(false);
  /** Lỗi khi ghi nhận sự cố, hiện ngay trong form đang mở để sửa rồi gửi lại. */
  const [incidentError, setIncidentError] = useState<string>();
  useEffect(() => {
    if (!incidentOpen) setIncidentError(undefined);
  }, [incidentOpen]);
  const [performers, setPerformers] = useState<ReadonlyMap<string, string[]>>(new Map());
  const [settings, setSettings] = useState<MaintenanceSettingsSnapshot>();
  /** Thẻ Tổng quan của riêng người dùng; null là chưa tuỳ chỉnh (dùng mặc định), undefined là đang tải. */
  const [freqDraft, setFreqDraft] = useState<MaintenanceFrequencyCatalog>();
  const [settingsSection, setSettingsSection] = useState('frequencies');
  const [savingSettings, setSavingSettings] = useState(false);

  /** Lỗi nạp dữ liệu lần đầu: màn chưa có gì để hiện nên báo ngay trên màn, kèm nút Thử lại. */
  const [loadError, setLoadError] = useState<string>();
  /** Chế độ dữ liệu mẫu (chỉ bản phát triển, `?demo=maintenance`): dữ liệu sinh sẵn, không ghi vào hệ thống. */
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    if (process.env.NODE_ENV === 'production') return;
    void import('./maintenance-demo').then((module) => setDemo(module.isDemoMode()));
  }, []);
  const [reloading, setReloading] = useState(false);
  const hasDataRef = useRef(false);
  const reload = useCallback(async () => {
    setReloading(true);
    try {
      const [nextWorkspace, nextMatrix] = await Promise.all([
        loadMaintenanceWorkspace(),
        loadMaintenanceMatrix(),
      ]);
      hasDataRef.current = true;
      setLoadError(undefined);
      setWorkspace(nextWorkspace);
      setMatrix(nextMatrix);
    } catch (cause) {
      // Đã có dữ liệu cũ trên màn thì chỉ nhắc bằng thông báo; chưa có gì thì banner trên màn lo.
      if (hasDataRef.current) notifyError(cause, 'Không tải được dữ liệu bảo trì.', LOAD_ERROR_DURATION_MS);
      else setLoadError(describeError(cause, 'Không tải được dữ liệu bảo trì.'));
    } finally {
      setReloading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    void loadTenantHomePath().then(setHomePath);
    void loadOrganizationUnitNames().then(setUnitNames);
    void loadTenantMembers().then(setMembers);
  }, [reload]);

  // Dữ liệu Tổng quan không tự cập nhật nên dễ cũ (người khác vừa đóng phiếu): nạp lại mỗi lần quay về Tổng quan và khi
  // quay lại tab trình duyệt (tối đa mỗi 60 giây).
  const lastRefreshRef = useRef(0);
  const firstDashboardRef = useRef(true);
  useEffect(() => {
    if (view !== 'dashboard') return;
    if (firstDashboardRef.current) {
      // Lần vào đầu tiên đã được effect nạp ban đầu lo.
      firstDashboardRef.current = false;
      lastRefreshRef.current = Date.now();
      return;
    }
    lastRefreshRef.current = Date.now();
    void reload();
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || Date.now() - lastRefreshRef.current < 60_000) return;
      lastRefreshRef.current = Date.now();
      void reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [view, reload]);

  /**
   * Cấu hình chỉ nạp khi thật sự cần: dashboard cần biết thẻ nào bật, màn cài
   * đặt cần cả bản gốc để so sánh thay đổi. Các view còn lại không dùng tới.
   */
  useEffect(() => {
    // Ma trận và form lịch cũng cần cấu hình: danh mục tần suất nằm trong đó.
    if (view === 'occurrences' || view === 'history') return;
    if (settings) return;
    void loadMaintenanceSettings()
      .then((loaded) => {
        setSettings(loaded);
        setFreqDraft(loaded['catalog.frequency'].value);
      })
      .catch(() => setSettings(undefined));
  }, [view, settings]);

  /**
   * Thiết bị chọn được khi tạo lịch: mọi thiết bị của Kho (cả thiết bị chưa có lịch nào, nằm ở `availableAssets`) cộng
   * các thiết bị đã có lịch. Mã phải là mã có thật bên Kho — gõ tay sinh ra lịch trỏ vào thiết bị không tồn tại, và lỗi
   * chỉ lộ ra lúc scheduler chạy.
   */
  const scheduleAssets = useMemo(() => {
    const byCode = new Map<string, { code: string; name: string }>();
    for (const asset of matrix?.availableAssets ?? []) byCode.set(asset.code, { code: asset.code, name: asset.name });
    for (const row of matrix?.rows ?? []) byCode.set(row.asset.code, { code: row.asset.code, name: row.asset.name });
    return [...byCode.values()].sort((left, right) => left.name.localeCompare(right.name, 'vi'));
  }, [matrix]);
  const assetNames = useMemo(() => new Map(scheduleAssets.map((asset) => [asset.code, asset.name])), [scheduleAssets]);

  /** Tạo lịch mới từ hộp thoại; `true` khi thành công để hộp thoại tự đóng, `false` giữ lại cho người dùng sửa. */
  const submitSchedule = async (request: CreateMaintenanceScheduleRequest): Promise<boolean> => {
    setBusy(true);
    try {
      await createMaintenanceSchedule(request);
      await reload();
      return true;
    } catch (cause) {
      notifyError(cause, 'Không tạo được lịch bảo trì.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  /**
   * Chạy một thao tác cho cả lô mục đã chọn. API chưa có đường gộp nên gọi từng mục, nhưng:
   *  - tối đa ${BATCH_CONCURRENCY} yêu cầu cùng lúc (các mục độc lập nhau, không cần chờ lần lượt);
   *  - nạp lại workspace + ma trận ĐÚNG MỘT lần sau cả lô, thay vì một lần cho mỗi mục;
   *  - gom lỗi thành một thông báo, mục lỗi không chặn các mục còn lại.
   */
  const runBatch = async <T,>(
    items: readonly string[],
    task: (item: string) => Promise<T>,
    failure: string,
  ): Promise<{ done: { item: string; value: T }[]; failed: string[] }> => {
    setBusy(true);
    const done: { item: string; value: T }[] = [];
    const failed: string[] = [];
    let firstMessage: string | undefined;
    try {
      let next = 0;
      const worker = async () => {
        while (next < items.length) {
          const item = items[next++];
          try {
            done.push({ item, value: await task(item) });
          } catch (cause) {
            failed.push(item);
            firstMessage ??= cause instanceof Error ? describeError(cause, '') || undefined : undefined;
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, items.length) }, worker));
      await reload();
      if (failed.length > 0) {
        showError(failure, `${failed.length}/${items.length} mục lỗi: ${failed.join(', ')}.${firstMessage ? ` ${firstMessage}` : ''}`);
      }
    } finally {
      setBusy(false);
    }
    return { done, failed };
  };

  /**
   * Chạy một thao tác cho nhiều lịch. Lỗi nêu tên thiết bị và tần suất (người dùng đọc được) thay vì mã nội bộ của lịch.
   * Trả về `true` khi mọi lịch đều xong.
   */
  const runOnSchedules = async (
    targets: readonly MaintenanceSchedule[],
    task: (schedule: MaintenanceSchedule) => Promise<unknown>,
    failure: string,
  ): Promise<boolean> => {
    const byLabel = new Map(
      targets.map((schedule) => [
        `${assetNames.get(schedule.assetCode) ?? schedule.assetCode} (${frequencyLabel(schedule.frequency)})`,
        schedule,
      ]),
    );
    const { failed } = await runBatch([...byLabel.keys()], (label) => task(byLabel.get(label) as MaintenanceSchedule), failure);
    return failed.length === 0;
  };

  const skipOnce = async (targets: readonly MaintenanceSchedule[]) => {
    // Hạn mới hiện ngay ở cột "Đến hạn" sau khi nạp lại, nên không cần thông báo thêm.
    await runOnSchedules(targets, (schedule) => skipNextOccurrence(schedule.id), 'Không bỏ qua được kỳ bảo trì');
  };

  /** Xoá một lịch chưa sinh phiếu nào. 409 là lịch đã có phiếu (danh sách trên màn chưa kịp cập nhật): nói rõ việc nên làm. */
  const deleteSchedule = async (schedule: MaintenanceSchedule) => {
    const name = assetNames.get(schedule.assetCode) ?? schedule.assetCode;
    setBusy(true);
    try {
      await deleteMaintenanceSchedule(schedule.id);
      toast.success({ title: `Đã xoá lịch của ${name} (${frequencyLabel(schedule.frequency)})` });
    } catch (cause) {
      if (httpStatusOf(cause) === 409) {
        showError('Không xoá được lịch', 'Lịch này đã sinh phiếu bảo trì nên không xoá được. Hãy tạm dừng lịch để giữ lại lịch sử.');
      } else {
        notifyError(cause, 'Không xoá được lịch.');
      }
    } finally {
      // Nạp lại cả khi lỗi: dữ liệu trên màn có thể đã cũ (lịch vừa được người khác xoá hoặc vừa sinh phiếu).
      await reload();
      setBusy(false);
    }
  };

  const toggleSchedule = async (targets: readonly MaintenanceSchedule[], status: 'active' | 'paused') => {
    await runOnSchedules(targets, (schedule) => updateMaintenanceSchedule(schedule.id, { status }), 'Không cập nhật được lịch');
  };

  /** Sửa quy trình, người phụ trách, ưu tiên (và chạy lại) cho một hay nhiều lịch; `true` khi tất cả thành công. */
  const updateSchedules = (targets: readonly MaintenanceSchedule[], patch: UpdateMaintenanceScheduleRequest) =>
    runOnSchedules(targets, (schedule) => updateMaintenanceSchedule(schedule.id, patch), 'Không cập nhật được lịch');

  /**
   * Thêm thiết bị vào ma trận = tạo ngay một lịch tạm dừng, chưa bật chu kỳ nào.
   *
   * Cần một bản ghi thật thì hàng mới sống sót qua lần tải lại; giữ ở trạng thái
   * tạm dừng để scheduler chưa sinh phiếu cho tới khi người dùng tick chu kỳ.
   */
  const addAssetToMatrix = async (assetCode: string) => {
    setBusy(true);
    try {
      await createMaintenanceSchedule({
        assetCode,
        frequency: frequencyOptions[0]?.id ?? 'month',
        priority: 'Normal',
        startDate: todayLocalISO(),
        activate: false,
      });
      await reload();
    } catch (cause) {
      notifyError(cause, 'Không thêm được thiết bị vào ma trận.');
    } finally {
      setBusy(false);
    }
  };

  const removeAsset = async (assetCodes: readonly string[]) => {
    await runBatch(assetCodes, (code) => removeAssetFromMatrix(code), 'Không gỡ được thiết bị khỏi ma trận');
  };

  const runNow = async (assetCodes: readonly string[]) => {
    const { done, failed } = await runBatch(
      assetCodes,
      (code) => runMaintenanceNow(code),
      'Không tạo được phiếu bảo trì',
    );
    const empty = done.filter((entry) => entry.value.generated === 0).map((entry) => entry.item);
    // Lỗi API đã được runBatch báo; ở đây chỉ bổ sung các thiết bị gọi được nhưng không sinh ra phiếu nào.
    if (empty.length > 0 && failed.length === 0) {
      showError(`Chưa sinh được phiếu cho ${empty.join(', ')}`, 'Hãy kiểm tra lại chu kỳ đang bật.');
    }
  };

  const saveMatrix = async (
    entries: Parameters<typeof saveMaintenanceMatrix>[0]['entries'],
  ) => {
    setBusy(true);
    try {
      const result = await saveMaintenanceMatrix({ entries });
      await reload();
      if (result.created + result.reactivated + result.paused + result.updated === 0) {
        toast.info('Không có thay đổi nào cần lưu.');
      }
    } catch (cause) {
      notifyError(cause, 'Không lưu được ma trận bảo trì.');
    } finally {
      setBusy(false);
    }
  };

  /**
   * Lịch sử tải riêng, KHÔNG gộp vào `reload()`: đổi một bộ lọc mà kéo theo
   * refetch cả workspace lẫn ma trận là lãng phí và làm giao diện giật.
   */
  const loadHistory = useCallback(
    async (filter: MaintenanceHistoryFilter, append = false) => {
      setBusy(true);
      try {
        const page = await loadMaintenanceHistory({ ...filter, limit: filter.limit ?? DEFAULT_HISTORY_LIMIT });
        setHistory((current) =>
          append && current ? { ...page, items: [...current.items, ...page.items] } : page,
        );
      } catch (cause) {
        notifyError(cause, 'Không tải được lịch sử bảo trì.');
      } finally {
        setBusy(false);
      }
    },
    [],
  );

  useEffect(() => {
    if (view !== 'history') return;
    void loadHistory(historyFilter);
    // Người thực hiện đọc từ Quy trình, chỉ khi thật sự mở màn Lịch sử — không
    // nạp sẵn ở mọi màn cho một cột phụ.
    void loadPerformersByInstanceCode().then(setPerformers);
  }, [view, historyFilter, loadHistory]);

  // Card Trợ lý vừa tạo phiếu sự cố: tải lại như khi tự tạo, kể cả Lịch sử nếu đang xem, giữ nguyên bộ lọc.
  useAssistantSaved(INCIDENT_ACTION_KEYS, () => {
    void reload();
    if (view === 'history') void loadHistory(historyFilter);
  });

  const submitIncident = async (
    input: CreateMaintenanceIncidentRequest,
    files?: File[],
  ) => {
    setBusy(true);
    setIncidentError(undefined);
    let created: MaintenanceOccurrence;
    try {
      created = await createMaintenanceIncident(input);
    } catch (cause) {
      // Chưa có sự cố nào được tạo: form giữ nguyên những gì đã nhập, lỗi hiện ngay trong form.
      setIncidentError(describeError(cause, 'Không tạo được sự cố.'));
      setBusy(false);
      return;
    }
    try {
      // Sự cố đã được tạo: từ đây không được để lỗi tải tệp làm form kẹt mở, vì bấm gửi lại sẽ tạo thêm một sự cố
      // trùng. Tải từng tệp độc lập, tệp nào lỗi thì báo riêng và để người dùng tải lại trong chi tiết phiếu.
      const failedFiles: string[] = [];
      if (files && files.length > 0) {
        const results = await Promise.allSettled(files.map((file) => uploadOccurrenceAttachment(created.id, file)));
        results.forEach((result, index) => {
          if (result.status === 'rejected') failedFiles.push(files[index].name);
        });
      }
      setIncidentOpen(false);
      await reload();
      navigate('history');
      setHistoryFilter({});
      setSelectedOccurrence(created);
      // Quy trình từ chối hoặc tệp chưa tải lên: sự cố vẫn đã lưu, nói rõ lý do và việc cần làm tiếp.
      const notice = describeIncidentOutcome(created, failedFiles);
      if (notice) showError(notice.title, notice.description, LOAD_ERROR_DURATION_MS);
    } catch (cause) {
      // Sự cố đã lưu rồi, chỉ bước làm mới màn hình lỗi: đừng để người dùng tưởng chưa tạo và bấm lại.
      setIncidentOpen(false);
      notifyError(cause, 'Đã ghi nhận sự cố nhưng chưa làm mới được màn hình. Tải lại trang để xem.');
    } finally {
      setBusy(false);
    }
  };

  const closeOut = async (id: string, note: string) => {
    setBusy(true);
    try {
      const saved = await completeMaintenanceOccurrence(id, note);
      setSelectedOccurrence(saved);
      await Promise.all([reload(), loadHistory(historyFilter)]);
    } catch (cause) {
      showError(describeCompletionError(cause, 'Không đánh dấu hoàn thành được.'));
      // Báo cho nơi gọi biết chưa đóng được để giữ nguyên nội dung người dùng đã nhập.
      throw cause;
    } finally {
      setBusy(false);
    }
  };

  /** Cập nhật phiếu vừa đổi (gửi lại quy trình, đóng tay, mô phỏng) ở chi tiết đang mở, danh sách và Lịch sử. */
  const applySaved = async (saved: MaintenanceOccurrence) => {
    setSelectedOccurrence((current) => (current?.id === saved.id ? saved : current));
    await Promise.all([reload(), loadHistory(historyFilter)]);
  };

  /** Gửi lại quy trình cho phiếu bị từ chối (lần duyệt kế tiếp). Lỗi ném lại để hộp gửi lại tự hiện. */
  const resubmitOccurrence = async (id: string, note: string) => {
    const saved = await resubmitMaintenanceOccurrence(id, { note });
    toast.success({ title: `Đã gửi lại quy trình${saved.procedure ? `, lần gửi thứ ${saved.procedure.attempt}` : ''}` });
    await applySaved(saved);
  };

  /** Quản trị đóng tay phiếu khi hồ sơ Quy trình chưa xong; lý do ghi vào lịch sử phiếu. */
  const overrideComplete = async (id: string, note: string) => {
    const saved = await completeMaintenanceOccurrence(id, note, { override: true });
    toast.success({ title: 'Đã đóng tay phiếu và ghi vào lịch sử' });
    await applySaved(saved);
  };

  /** Chỉ chế độ dữ liệu mẫu: mô phỏng Quy trình làm việc trên phiếu. */
  const simulateOccurrence = async (id: string, input: Parameters<typeof simulateDemoOccurrence>[1]) => {
    await applySaved(await simulateDemoOccurrence(id, input));
  };

  /** Thử lại phiếu báo lỗi gửi Quy trình; `onDone` cho từng nơi gọi tự cập nhật phần của mình. */
  const retryDispatch = async (id: string) => {
    setBusy(true);
    try {
      const saved = await retryMaintenanceDispatch(id);
      setSelectedOccurrence((current) => (current?.id === id ? saved : current));
      await Promise.all([reload(), loadHistory(historyFilter)]);
      // Gửi lại mà Quy trình vẫn từ chối thì nói rõ lý do, nếu không bấm xong trông như không có chuyện gì xảy ra.
      if (saved.status === 'failed') {
        showError('Vẫn chưa tạo được phiếu bên Quy trình', describeDispatchFailure(saved.failureReason));
      }
    } catch (cause) {
      notifyError(cause, 'Không gửi lại được phiếu.');
      throw cause;
    } finally {
      setBusy(false);
    }
  };

  /**
   * Giao hoặc đổi người phụ trách một phiếu chưa đóng (`assignee` rỗng là bỏ người). Cập nhật ngay phiếu trong danh sách,
   * Lịch sử và chi tiết đang mở bằng phiếu máy chủ trả về. Lỗi ném lại để ô chọn hiện ngay dưới ô.
   */
  const assignOccurrence = async (id: string, assignee: { userId: string; displayName: string } | null) => {
    const saved = await assignMaintenanceOccurrence(
      id,
      assignee ? { assigneeId: assignee.userId, assigneeName: assignee.displayName } : { assigneeId: null },
    );
    const replace = (item: MaintenanceOccurrence) => (item.id === id ? saved : item);
    setWorkspace((current) => (current ? { ...current, occurrences: current.occurrences.map(replace) } : current));
    setHistory((current) => (current ? { ...current, items: current.items.map(replace) } : current));
    setSelectedOccurrence((current) => (current?.id === id ? saved : current));
    toast.success({ title: assignee ? `Đã giao phiếu cho ${assignee.displayName}` : 'Đã bỏ người phụ trách của phiếu' });
  };

  const canManage = workspace?.permissions.canManageSchedules ?? false;

  /**
   * Tần suất đang bật, theo thứ tự admin đã sắp trong Cài đặt. Chưa nạp được
   * cấu hình thì dùng năm tần suất dựng sẵn để ma trận vẫn hiện đúng cột.
   */
  const frequencyOptions = useMemo(() => {
    const options = (settings?.['catalog.frequency'].value.options ?? []).filter(
      (option) => option.isActive,
    );
    if (options.length === 0) {
      return Object.entries(FALLBACK_FREQUENCY_LABEL).map(([id, label]) => ({ id, label }));
    }
    return options.map((option) => ({
      id: option.code,
      label: option.label,
      intervalUnit: option.intervalUnit,
      intervalCount: option.intervalCount,
    }));
  }, [settings]);

  /** Cả danh mục tần suất, kể cả tần suất đã tắt mà lịch cũ còn dùng; chưa đọc được cấu hình thì dùng năm tần suất dựng sẵn. */
  const frequencyCatalogOptions = useMemo(
    () => settings?.['catalog.frequency'].value.options ?? DEFAULT_FREQUENCY_OPTIONS,
    [settings],
  );
  const frequencyLabel = (code: string) => makeFrequencyLookup(frequencyCatalogOptions)(code).label;

  const saveFrequencies = async () => {
    if (!settings || !freqDraft) return;
    // Báo lỗi ngay nếu có dòng không hợp lệ: không gửi lên rồi để dòng bị bỏ lặng lẽ.
    const problems = validateFrequencyDraft(freqDraft);
    if (problems.length > 0) {
      showError('Danh mục tần suất chưa hợp lệ', problems.join(' '));
      return;
    }
    setSavingSettings(true);
    try {
      const saved = await saveMaintenanceSetting(
        'catalog.frequency',
        freqDraft,
        settings['catalog.frequency'].version,
      );
      setSettings({
        ...settings,
        'catalog.frequency': saved as MaintenanceSettingsSnapshot['catalog.frequency'],
      });
      setFreqDraft((saved as MaintenanceSettingsSnapshot['catalog.frequency']).value);
    } catch (cause) {
      notifyError(cause, 'Không lưu được danh mục tần suất.');
    } finally {
      setSavingSettings(false);
    }
  };

  const freqDirty =
    freqDraft !== undefined &&
    JSON.stringify(freqDraft) !== JSON.stringify(settings?.['catalog.frequency'].value);

  /** Số lịch đang dùng từng tần suất — tần suất có lịch dùng thì tắt được nhưng không xoá được. */
  const frequencyUsage = useMemo(() => usageByFrequency(workspace?.schedules ?? []), [workspace]);

  /** Bộ lọc thẻ Tổng quan đặt sẵn cho màn Phiếu phát sinh; màn đọc một lần rồi xoá. */
  const [occPreset, setOccPreset] = useState<OccurrencePreset>();
  const clearOccPreset = useCallback(() => setOccPreset(undefined), []);

  /** Việc thẻ Tổng quan làm được: mở phiếu, mở danh sách đã lọc sẵn, đóng phiếu tại chỗ. */
  const dashboardActions: MaintenanceDashboardActions = {
    openOccurrence: (id) => navigate('history', id),
    openOccurrences: (options) => {
      setOccPreset({ kind: options?.kind, quick: options?.quick });
      navigate('occurrences');
    },
    openHistoryByStatus: (status) => {
      setHistoryFilter({ status });
      navigate('history');
    },
    openHistoryByAsset: (assetCode) => {
      setHistoryFilter({ assetCode });
      navigate('history');
    },
    openSchedules: () => navigate('schedules'),
    retryDispatch,
    resubmitOccurrence,
    completeOccurrence: async (id, note) => {
      try {
        await completeMaintenanceOccurrence(id, note);
        await reload();
      } catch (cause) {
        showError(describeCompletionError(cause, 'Không đánh dấu hoàn thành được.'));
        // Có thể người khác vừa đóng phiếu này: nạp lại để danh sách không còn giữ phiếu đã cũ.
        void reload();
        throw cause;
      }
    },
  };

  return (
    <ModuleShell<View>
      moduleKey="maintenance"
      appearance="light"
      title="Bảo trì"
      nav={NAV}
      view={view}
      onViewChange={navigate}
      homeHref={homePath}
      // Ai đang đăng nhập: khung sáng hiện tên này ở khối người dùng trên thanh
      // bên, như các phân hệ khác.
      actor={workspace?.actor.name}
    >

      {incidentOpen && workspace && matrix ? (
        <IncidentForm
          assets={incidentAssets(matrix)}
          assetDirectoryAvailable={matrix.assetDirectoryAvailable}
          catalog={workspace.procedureCatalog}
          members={members}
          unitNames={unitNames}
          busy={busy}
          error={incidentError}
          onCancel={() => setIncidentOpen(false)}
          onSubmit={submitIncident}
        />
      ) : null}

      {demo ? (
        <div role="status" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-violet-200 bg-violet-50 px-3 py-2 text-sm text-violet-900">
          <span>
            <strong>Đang xem dữ liệu mẫu.</strong> Hàng trăm phiếu sinh sẵn theo đúng quy tắc của module để thử giao diện; thao tác chỉ diễn ra trên trình duyệt này và không ghi vào hệ thống.
          </span>
          <Button type="button" variant="outline" size="sm" className="rounded-md bg-white" onClick={() => void import('./maintenance-demo').then((module) => module.leaveDemoMode())}>
            Thoát chế độ mẫu
          </Button>
        </div>
      ) : null}

      {!workspace ? (
        loadError ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-900"
          >
            <div className="min-w-0">
              <p className="m-0 font-semibold">Chưa mở được phân hệ Bảo trì</p>
              <p className="m-0 mt-0.5 break-words">{loadError}</p>
            </div>
            <Button type="button" variant="outline" size="lg" className="rounded-md bg-white px-3" disabled={reloading} onClick={() => void reload()}>
              <RotateCcw />
              {reloading ? 'Đang tải…' : 'Thử lại'}
            </Button>
          </div>
        ) : (
          <p role="status" className="m-0 px-1 py-6 text-sm text-slate-500">
            Đang tải dữ liệu bảo trì…
          </p>
        )
      ) : (
        <>
          {view === 'dashboard' ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-col">
                  <h2 className="m-0 text-xl font-bold tracking-tight text-foreground">Tổng quan bảo trì</h2>
                  <span className="text-sm text-muted-foreground">Hôm nay, {formatDate(new Date())}</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button type="button" variant="ghost" size="lg" className="gap-1.5 rounded-md px-3" disabled={reloading} onClick={() => void reload()}>
                    <RotateCcw className={reloading ? 'animate-spin' : undefined} />
                    {reloading ? 'Đang làm mới…' : 'Làm mới'}
                  </Button>
                  {canManage ? (
                    <Button type="button" variant="outline" size="lg" className="gap-1.5 rounded-md px-3" onClick={() => setCreating(true)}>
                      <CalendarPlus />
                      Tạo lịch bảo trì
                    </Button>
                  ) : null}
                  {workspace.permissions.canManageOccurrences ? (
                    <Button type="button" size="lg" className="gap-1.5 rounded-md px-3" onClick={() => setIncidentOpen(true)}>
                      <Plus />
                      Ghi nhận sự cố
                    </Button>
                  ) : null}
                </div>
              </div>

              <MaintenanceOverview
                data={{
                  workspace,
                  canHandle: workspace.permissions.canManageOccurrences,
                  frequencies: frequencyCatalogOptions,
                  actions: dashboardActions,
                }}
              />
            </div>
          ) : null}

          {view === 'settings' ? (
            <ModuleSettingsView
              sections={[
                {
                  id: 'frequencies',
                  label: 'Tần suất bảo trì',
                  description:
                    'Tần suất quyết định lịch bảo trì lặp lại bao lâu một lần. Chọn tần suất khi tạo lịch; số kỳ và đơn vị quyết định ngày đến hạn.',
                  render: () =>
                    freqDraft ? (
                      <FrequencyCatalogEditor
                        value={freqDraft}
                        savedValue={settings?.['catalog.frequency'].value}
                        usage={frequencyUsage}
                        disabled={!canManage || savingSettings}
                        onChange={setFreqDraft}
                      />
                    ) : (
                      <p className="m-0 text-sm text-slate-500">
                        Đang tải danh mục tần suất… Nếu chờ lâu không thấy, hãy tải lại trang.
                      </p>
                    ),
                },
                {
                  id: 'incident-sla',
                  label: 'SLA sự cố',
                  description:
                    'Hạn phản hồi và hạn xử lý của sự cố theo mức ưu tiên (sự cố từ chat khách hàng hiện "SLA còn …" trên thẻ phiếu). Áp cho sự cố ghi nhận sau khi lưu.',
                  render: () => (
                    <IncidentSlaEditor
                      entry={settings?.['incident.sla']}
                      disabled={!canManage}
                      onSaved={(saved) => settings && setSettings({ ...settings, 'incident.sla': saved })}
                    />
                  ),
                },
              ]}
              activeSectionId={settingsSection}
              onSectionChange={setSettingsSection}
              readOnly={!canManage}
              dirty={freqDirty}
              saving={savingSettings}
              onSave={saveFrequencies}
              onReset={() => setFreqDraft(settings?.['catalog.frequency'].value)}
            />
          ) : null}

      <ScheduleCreateDialog
        open={creating}
        onClose={() => setCreating(false)}
        busy={busy}
        assets={scheduleAssets}
        assetDirectoryAvailable={matrix?.assetDirectoryAvailable ?? false}
        frequencies={frequencyCatalogOptions}
        schedules={workspace.schedules}
        procedureCatalog={workspace.procedureCatalog}
        members={members}
        onSubmit={submitSchedule}
      />

          {view === 'matrix' && matrix ? (
            <MaintenanceMatrixBoard
              matrix={matrix}
              frequencies={frequencyOptions}
              onAddAsset={addAssetToMatrix}
              members={members}
              onDirtyChange={onMatrixDirtyChange}
              onRemoveAsset={workspace.permissions.canDeleteSchedules ? removeAsset : undefined}
              onRunNow={runNow}
              onOpenHistory={(assetCode) => {
                // Đặt bộ lọc TRƯỚC khi đổi màn: effect nạp lịch sử chạy theo
                // `view`, đổi màn trước thì nó nạp một lượt không lọc rồi lượt
                // thứ hai mới đúng — người dùng thấy danh sách nhảy.
                setHistoryFilter({ assetCode });
                navigate('history');
              }}
              canManage={canManage}
              busy={busy}
              unitNames={unitNames}
              onSave={saveMatrix}
            />
          ) : null}

          {view === 'history' ? (
            <MaintenanceHistory
              performers={performers}
              page={history}
              filter={historyFilter}
              busy={busy}
              canManage={workspace.permissions.canManageOccurrences}
              selected={selectedOccurrence}
              onFilter={setHistoryFilter}
              onLoadMore={() => void loadHistory({ ...historyFilter, cursor: history?.nextCursor }, true)}
              onSelect={setSelectedOccurrence}
              onComplete={closeOut}
              onRetryDispatch={retryDispatch}
              members={members}
              onAssign={assignOccurrence}
              onResubmit={resubmitOccurrence}
              canOverride={workspace.permissions.canOverrideOccurrences}
              canDeleteAttachments={workspace.permissions.canDeleteAttachments}
              onOverrideComplete={overrideComplete}
              onSimulate={simulateOccurrence}
            />
          ) : null}

          {view === 'schedules' ? (
            <MaintenanceSchedulesTable
              schedules={workspace.schedules}
              canManage={canManage}
              busy={busy}
              assetNames={assetNames}
              frequencies={frequencyCatalogOptions}
              procedureCatalog={workspace.procedureCatalog}
              members={members}
              onToggle={toggleSchedule}
              onSkipOnce={skipOnce}
              onDelete={workspace.permissions.canDeleteSchedules ? deleteSchedule : undefined}
              onUpdate={updateSchedules}
              onCreateSchedule={() => setCreating(true)}
              occurrences={workspace.occurrences}
              onOpenOccurrence={dashboardActions.openOccurrence}
            />
          ) : null}

          {view === 'occurrences' ? (
            <MaintenanceOccurrences
              occurrences={workspace.occurrences}
              actorId={workspace.actor.id}
              canHandle={workspace.permissions.canManageOccurrences}
              busy={busy}
              preset={occPreset}
              onPresetApplied={clearOccPreset}
              onCreateIncident={() => setIncidentOpen(true)}
              onRefresh={() => void reload()}
              onComplete={dashboardActions.completeOccurrence}
              onRetryDispatch={retryDispatch}
              members={members}
              onAssign={assignOccurrence}
              onResubmit={resubmitOccurrence}
              canOverride={workspace.permissions.canOverrideOccurrences}
              canDeleteAttachments={workspace.permissions.canDeleteAttachments}
              onOverrideComplete={overrideComplete}
              onSimulate={simulateOccurrence}
            />
          ) : null}
        </>
      )}
    </ModuleShell>
  );
}
