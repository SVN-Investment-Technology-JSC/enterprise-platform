'use client';

import {
  REPORT_BLOCK_KIND_LABELS,
  REPORT_CATEGORIES,
  REPORT_PERIOD_LABELS,
  resolveReportPeriod,
  vietnamToday,
  type ReportBlock,
  type ReportCapabilities,
  type ReportDetail,
  type ReportPeriodPreset,
  type ReportResult,
  type ReportShare,
  type ReportSourceDescriptor,
  type ReportSummary,
} from '@enterprise-platform/contracts-report';
import { AppIcon, Popconfirm, SearchableSelect, toast } from '@enterprise-platform/shared-ui';
import { ArrowLeft, BarChart3, Copy, Download, Pencil, Plus, Search, Share2, Star, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { reportApi, type ReportOptions } from './report-api';
import { ReportBlockView } from './report-block-view';
import { ReportBuilder, type ReportDraft } from './report-builder';
import { expandUnits, exportRows, filterReports, type PageFilters, type ReportNav } from './report-model';
import { ReportShareDialog } from './report-share-dialog';

type View = { kind: 'list' } | { kind: 'view'; id: string } | { kind: 'edit'; id?: string; cloneOf?: string };

function viewFromUrl(): View {
  if (typeof window === 'undefined') return { kind: 'list' };
  const params = new URLSearchParams(window.location.search);
  const edit = params.get('edit');
  if (edit) return edit === 'new' ? { kind: 'edit', cloneOf: params.get('clone') ?? undefined } : { kind: 'edit', id: edit };
  const id = params.get('r');
  return id ? { kind: 'view', id } : { kind: 'list' };
}

function urlOf(view: View): string {
  const base = window.location.pathname;
  if (view.kind === 'view') return `${base}?r=${encodeURIComponent(view.id)}`;
  if (view.kind === 'edit') return view.id ? `${base}?edit=${encodeURIComponent(view.id)}` : `${base}?edit=new${view.cloneOf ? `&clone=${encodeURIComponent(view.cloneOf)}` : ''}`;
  return base;
}

const btn = 'flex h-8 cursor-pointer items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 text-[13px] text-slate-700 hover:bg-slate-50 disabled:opacity-50';

function NavItem({ active, label, count, onClick }: { active: boolean; label: string; count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex w-full cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 text-left text-[13px] ${active ? 'bg-amber-100 font-semibold text-slate-900' : 'text-slate-700 hover:bg-slate-100'}`}
    >
      <span>{label}</span>
      <span className="text-xs text-slate-500">{count}</span>
    </button>
  );
}

/** Ghép các khối liền nhau cùng loại bố cục: thẻ số thành một hàng, biểu đồ hai cột, bảng full chiều ngang. */
function segments(blocks: readonly ReportBlock[]): { layout: 'kpi' | 'chart' | 'table'; blocks: ReportBlock[] }[] {
  const out: { layout: 'kpi' | 'chart' | 'table'; blocks: ReportBlock[] }[] = [];
  for (const block of blocks) {
    const layout = block.kind === 'kpi' ? 'kpi' : block.kind === 'table' ? 'table' : 'chart';
    const last = out[out.length - 1];
    if (last && last.layout === layout && layout !== 'table') last.blocks.push(block);
    else out.push({ layout, blocks: [block] });
  }
  return out;
}

async function downloadReport(name: string, blocks: readonly ReportBlock[], results: Record<string, ReportResult | undefined>) {
  const XLSX = await import('xlsx-js-style');
  const wb = XLSX.utils.book_new();
  const used = new Set<string>();
  const sheetName = (title: string) => {
    const base = title.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 28) || 'Khoi';
    let n = 1;
    let candidate = base;
    while (used.has(candidate)) candidate = `${base.slice(0, 26)} ${++n}`;
    used.add(candidate);
    return candidate;
  };
  const kpis = blocks.filter((b) => b.kind === 'kpi' && results[b.id]);
  if (kpis.length) {
    const rows = kpis.map((b) => {
      const r = results[b.id] as ReportResult;
      return [b.title, r.rows[0]?.[r.columns.length - 1] ?? 0];
    });
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Chỉ số', 'Giá trị'], ...rows]), sheetName('Tổng quan'));
  }
  for (const block of blocks) {
    const result = results[block.id];
    if (block.kind === 'kpi' || !result) continue;
    const sheet = XLSX.utils.aoa_to_sheet(exportRows(result) as unknown[][]);
    sheet['!cols'] = result.columns.map((c) => ({ wch: Math.min(45, Math.max(10, c.label.length + 2)) }));
    XLSX.utils.book_append_sheet(wb, sheet, sheetName(block.title));
  }
  if (!wb.SheetNames.length) throw new Error('Chưa có dữ liệu để xuất.');
  XLSX.writeFile(wb, `${name.replace(/[\\/:*?"<>|]/g, ' ').trim() || 'Bao cao'}.xlsx`);
}

function ReportViewer({
  report,
  caps,
  options,
  sources,
  onBack,
  onEdit,
  onClone,
  onChanged,
}: {
  report: ReportDetail;
  caps: ReportCapabilities;
  options: ReportOptions;
  sources: readonly ReportSourceDescriptor[];
  onBack: () => void;
  onEdit: () => void;
  onClone: () => void;
  onChanged: (deleted?: boolean) => void;
}) {
  const [preset, setPreset] = useState<ReportPeriodPreset>(report.body.period);
  const [custom, setCustom] = useState<{ from?: string; to?: string }>({ from: report.body.from, to: report.body.to });
  const [unitId, setUnitId] = useState('');
  const [personId, setPersonId] = useState('');
  const [results, setResults] = useState<Record<string, ReportResult | undefined>>({});
  const [sharing, setSharing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);

  const today = vietnamToday();
  const period = useMemo(() => resolveReportPeriod(preset, today, custom), [preset, today, custom]);
  const unitIds = useMemo(() => (unitId ? expandUnits([unitId], options.units) : []), [unitId, options.units]);
  const person = options.people.find((p) => p.userId === personId);
  const page = useMemo<PageFilters>(
    () => ({ period, unitIds, person: person ? { userId: person.userId, employeeId: person.employeeId } : undefined }),
    [period, unitIds, person],
  );
  const onResult = useCallback((id: string, result: ReportResult | undefined) => setResults((r) => ({ ...r, [id]: result })), []);
  const scope = Object.values(results).find(Boolean)?.scope;
  const bySource = useMemo(() => new Map(sources.map((s) => [s.key, s])), [sources]);

  const shareSave = async (shares: ReportShare[]) => {
    setBusy(true);
    try {
      await reportApi.setShares(report.id, shares);
      toast.success('Đã lưu chia sẻ.');
      setSharing(false);
      onChanged();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Không lưu được chia sẻ.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-start gap-2">
        <button type="button" onClick={onBack} className={btn} aria-label="Về danh sách báo cáo">
          <ArrowLeft className="size-3.5" />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="m-0 text-[20px] font-bold text-slate-900">{report.name}</h1>
          <p className="m-0 text-[13px] text-slate-500">
            {report.isTemplate ? 'Mẫu hệ thống' : `Người tạo: ${report.ownerName}`}
            {report.description ? ` · ${report.description}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            className={btn}
            title={report.pinned ? 'Bỏ ghim' : 'Ghim lên đầu'}
            onClick={async () => {
              await reportApi.pin(report.id, !report.pinned).catch(() => undefined);
              onChanged();
            }}
          >
            <Star className={`size-3.5 ${report.pinned ? 'fill-amber-400 text-amber-500' : ''}`} />
          </button>
          {report.canEdit && (
            <button type="button" className={btn} onClick={onEdit}>
              <Pencil className="size-3.5" /> Sửa
            </button>
          )}
          {caps.canCreate && (
            <button type="button" className={btn} onClick={onClone}>
              <Copy className="size-3.5" /> Nhân bản
            </button>
          )}
          {report.canShare && (
            <button type="button" className={btn} onClick={() => setSharing(true)}>
              <Share2 className="size-3.5" /> Chia sẻ{report.shares.length ? ` (${report.shares.length})` : ''}
            </button>
          )}
          {caps.canExport && (
            <button
              type="button"
              className={btn}
              onClick={() => downloadReport(report.name, report.body.blocks, results).catch((e: unknown) => toast.error(e instanceof Error ? e.message : 'Không xuất được.'))}
            >
              <Download className="size-3.5" /> Xuất Excel
            </button>
          )}
          {report.canDelete && (
            <Popconfirm
              title="Xoá báo cáo này?"
              description="Người được chia sẻ cũng không còn thấy báo cáo."
              okText="Xoá"
              cancelText="Huỷ"
              okType="danger"
              onConfirm={async () => {
                try {
                  await reportApi.remove(report.id);
                  toast.success('Đã xoá báo cáo.');
                  onChanged(true);
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : 'Không xoá được.');
                }
              }}
            >
              <button type="button" className={`${btn} text-red-700`}>
                <Trash2 className="size-3.5" />
              </button>
            </Popconfirm>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2">
        <SearchableSelect
          className="w-[150px]"
          hideDropdownSearch
          options={(Object.keys(REPORT_PERIOD_LABELS) as ReportPeriodPreset[]).map((p) => ({ value: p, label: REPORT_PERIOD_LABELS[p] }))}
          value={preset}
          onChange={(v) => setPreset((v || 'none') as ReportPeriodPreset)}
        />
        {preset === 'custom' && (
          <>
            <input type="date" aria-label="Từ ngày" className="h-9 rounded border border-slate-300 px-2 text-sm" value={custom.from ?? ''} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <span className="text-slate-400">→</span>
            <input type="date" aria-label="Đến ngày" className="h-9 rounded border border-slate-300 px-2 text-sm" value={custom.to ?? ''} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </>
        )}
        <SearchableSelect
          className="min-w-[220px] flex-1"
          clearable
          options={options.units.map((u) => ({ value: u.id, label: u.name, description: u.path }))}
          value={unitId}
          placeholder="Mọi đơn vị (gồm đơn vị con)"
          onChange={setUnitId}
        />
        <SearchableSelect
          className="min-w-[200px] flex-1"
          clearable
          options={options.people.map((p) => ({ value: p.userId, label: p.name }))}
          value={personId}
          placeholder="Mọi nhân viên"
          onChange={setPersonId}
        />
        <button type="button" className={btn} onClick={() => setRefresh((n) => n + 1)}>
          Làm mới
        </button>
        {scope && <span className="rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700">Phạm vi: {scope}</span>}
      </div>

      {segments(report.body.blocks).map((segment, i) => (
        <div
          key={i}
          className={
            segment.layout === 'kpi'
              ? 'grid grid-cols-[repeat(auto-fit,minmax(170px,1fr))] gap-3'
              : segment.layout === 'chart'
                ? 'grid gap-3 lg:grid-cols-2'
                : 'flex flex-col gap-3'
          }
        >
          {segment.blocks.map((block) => (
            <ReportBlockView key={block.id} block={block} source={bySource.get(block.source)} page={page} onResult={onResult} refreshKey={refresh} />
          ))}
        </div>
      ))}

      {sharing && <ReportShareDialog initial={report.shares} options={options} saving={busy} onSave={shareSave} onClose={() => setSharing(false)} />}
    </div>
  );
}

function ReportCard({ report, onOpen }: { report: ReportSummary; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-w-0 cursor-pointer flex-col gap-1 rounded-lg border border-slate-200 bg-white p-3 text-left hover:border-blue-400 hover:shadow-sm"
    >
      <span className="flex items-start gap-1.5">
        <span className="min-w-0 flex-1 text-[14px] font-semibold text-slate-900">{report.name}</span>
        {report.pinned && <Star className="size-3.5 shrink-0 fill-amber-400 text-amber-500" />}
      </span>
      {report.description && <span className="line-clamp-2 text-[12.5px] text-slate-600">{report.description}</span>}
      <span className="text-xs text-slate-500">{report.blockKinds.map((k) => REPORT_BLOCK_KIND_LABELS[k]).join(' · ')}</span>
      <span className="text-xs text-slate-400">
        {report.isTemplate ? 'Mẫu hệ thống' : report.mine ? 'Tôi tạo' : `${report.ownerName} chia sẻ`} ·{' '}
        {REPORT_CATEGORIES.find((c) => c.key === report.category)?.label}
      </span>
    </button>
  );
}

/** Ứng dụng Báo cáo: danh sách theo phân hệ, xem báo cáo với bộ lọc chung, tạo/sửa, chia sẻ, xuất Excel. */
export function ReportScreen() {
  const [view, setView] = useState<View>({ kind: 'list' });
  const [caps, setCaps] = useState<ReportCapabilities>();
  const [options, setOptions] = useState<ReportOptions>({ units: [], people: [], roles: [] });
  const [sources, setSources] = useState<ReportSourceDescriptor[]>([]);
  // Khối chỉ chạy khi đã biết nguồn nhận bộ lọc nào, để không hỏi một lần thiếu kỳ rồi hỏi lại.
  const [sourcesReady, setSourcesReady] = useState(false);
  const [reports, setReports] = useState<ReportSummary[]>([]);
  const [detail, setDetail] = useState<ReportDetail>();
  const [cloneFrom, setCloneFrom] = useState<ReportDetail>();
  const [nav, setNav] = useState<ReportNav>('all');
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const go = useCallback((next: View) => {
    window.history.pushState(null, '', urlOf(next));
    setView(next);
  }, []);

  const loadList = useCallback(() => reportApi.list().then(setReports).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Không tải được báo cáo.')), []);

  useEffect(() => {
    setView(viewFromUrl());
    const onPop = () => setView(viewFromUrl());
    window.addEventListener('popstate', onPop);
    reportApi
      .capabilities()
      .then(async (c) => {
        setCaps(c);
        const [opts, srcs] = await Promise.all([reportApi.options(), reportApi.sources(c.sourceModules)]);
        setOptions(opts);
        setSources(srcs);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : 'Không mở được Báo cáo.'))
      .finally(() => setSourcesReady(true));
    void loadList();
    return () => window.removeEventListener('popstate', onPop);
  }, [loadList]);

  const openId = view.kind === 'view' ? view.id : view.kind === 'edit' ? view.id : undefined;
  const cloneId = view.kind === 'edit' ? view.cloneOf : undefined;
  useEffect(() => {
    setDetail(undefined);
    if (!openId) return;
    reportApi.detail(openId).then(setDetail).catch((e: unknown) => setError(e instanceof Error ? e.message : 'Không mở được báo cáo.'));
  }, [openId]);
  useEffect(() => {
    setCloneFrom(undefined);
    if (cloneId) reportApi.detail(cloneId).then(setCloneFrom).catch(() => undefined);
  }, [cloneId]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: reports.length, pinned: 0, mine: 0, shared: 0, templates: 0 };
    for (const r of reports) {
      if (r.pinned) c.pinned += 1;
      if (r.mine) c.mine += 1;
      if (!r.mine && !r.isTemplate) c.shared += 1;
      if (r.isTemplate) c.templates += 1;
      c[r.category] = (c[r.category] ?? 0) + 1;
    }
    return c;
  }, [reports]);
  const visible = useMemo(() => filterReports(reports, nav, search), [reports, nav, search]);

  const save = async (draft: ReportDraft) => {
    setSaving(true);
    try {
      const saved = view.kind === 'edit' && view.id ? await reportApi.update(view.id, draft) : await reportApi.create(draft);
      toast.success('Đã lưu báo cáo.');
      await loadList();
      go({ kind: 'view', id: saved.id });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Không lưu được báo cáo.');
    } finally {
      setSaving(false);
    }
  };

  let content: ReactNode;
  if (error && !caps) content = <p className="m-0 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700">{error}</p>;
  else if (!caps || (view.kind !== 'list' && !sourcesReady)) content = <p className="m-0 p-6 text-sm text-slate-500">Đang tải…</p>;
  else if (view.kind === 'view') {
    content = detail ? (
      <ReportViewer
        key={detail.id + detail.updatedAt}
        report={detail}
        caps={caps}
        options={options}
        sources={sources}
        onBack={() => go({ kind: 'list' })}
        onEdit={() => go({ kind: 'edit', id: detail.id })}
        onClone={() => go({ kind: 'edit', cloneOf: detail.id })}
        onChanged={(deleted) => {
          void loadList();
          if (deleted) go({ kind: 'list' });
          else reportApi.detail(detail.id).then(setDetail).catch(() => undefined);
        }}
      />
    ) : (
      <p className="m-0 p-6 text-sm text-slate-500">{error || 'Đang mở báo cáo…'}</p>
    );
  } else if (view.kind === 'edit') {
    const base = view.id ? detail : cloneId ? cloneFrom : undefined;
    const ready = !view.id || detail;
    content = !ready || (cloneId && !cloneFrom) ? (
      <p className="m-0 p-6 text-sm text-slate-500">Đang mở…</p>
    ) : (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => (view.id ? go({ kind: 'view', id: view.id }) : go({ kind: 'list' }))} className={btn} aria-label="Quay lại">
            <ArrowLeft className="size-3.5" />
          </button>
          <h1 className="m-0 text-[20px] font-bold text-slate-900">{view.id ? 'Sửa báo cáo' : 'Tạo báo cáo'}</h1>
        </div>
        <ReportBuilder
          key={view.id ?? cloneId ?? 'new'}
          initial={{
            name: base ? (view.id ? base.name : `${base.name} (bản sao)`) : '',
            description: base?.description ?? '',
            category: base?.category ?? (nav !== 'all' && REPORT_CATEGORIES.some((c) => c.key === nav) ? (nav as ReportDraft['category']) : 'requests'),
            body: base?.body ?? { period: 'this_month', blocks: [] },
          }}
          sources={sources}
          page={{ period: resolveReportPeriod(base?.body.period ?? 'this_month', vietnamToday()), unitIds: [] }}
          saving={saving}
          onSave={save}
          onCancel={() => (view.id ? go({ kind: 'view', id: view.id }) : go({ kind: 'list' }))}
        />
      </div>
    );
  } else {
    content = (
      <div className="grid gap-4 md:grid-cols-[210px_1fr]">
        <nav className="flex flex-col gap-0.5" aria-label="Nhóm báo cáo">
          <NavItem active={nav === 'all'} label="Tất cả" count={counts.all} onClick={() => setNav('all')} />
          <NavItem active={nav === 'pinned'} label="Đã ghim" count={counts.pinned} onClick={() => setNav('pinned')} />
          <NavItem active={nav === 'mine'} label="Tôi tạo" count={counts.mine} onClick={() => setNav('mine')} />
          <NavItem active={nav === 'shared'} label="Được chia sẻ" count={counts.shared} onClick={() => setNav('shared')} />
          <NavItem active={nav === 'templates'} label="Mẫu hệ thống" count={counts.templates} onClick={() => setNav('templates')} />
          <span className="px-2.5 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Theo phân hệ</span>
          {REPORT_CATEGORIES.filter((c) => counts[c.key]).map((c) => (
            <NavItem key={c.key} active={nav === c.key} label={c.label} count={counts[c.key] ?? 0} onClick={() => setNav(c.key)} />
          ))}
        </nav>
        <div className="flex min-w-0 flex-col gap-3">
          <div className="flex items-center gap-2">
            <label className="flex h-9 flex-1 items-center gap-2 rounded-md border border-slate-300 bg-white px-2.5 text-slate-500 focus-within:border-blue-600">
              <Search className="size-3.5" aria-hidden />
              <input type="search" className="min-w-0 flex-1 bg-transparent text-sm text-slate-800 outline-none" placeholder="Tìm báo cáo (gõ không dấu được)…" value={search} onChange={(e) => setSearch(e.target.value)} />
            </label>
            {caps.canCreate && (
              <button type="button" onClick={() => go({ kind: 'edit' })} className="flex h-9 cursor-pointer items-center gap-1 rounded bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700">
                <Plus className="size-4" /> Tạo báo cáo
              </button>
            )}
          </div>
          {visible.length === 0 ? (
            <p className="m-0 rounded-lg border border-dashed border-slate-300 p-6 text-center text-sm text-slate-500">Không có báo cáo nào ở mục này.</p>
          ) : (
            <div className="grid grid-cols-[repeat(auto-fill,minmax(230px,1fr))] gap-3">
              {visible.map((r) => (
                <ReportCard key={r.id} report={r} onOpen={() => go({ kind: 'view', id: r.id })} />
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-full flex-col gap-3 p-4">
      {view.kind === 'list' && (
        <div className="flex items-center gap-2">
          <AppIcon slot="module.report" fallback={BarChart3} className="size-5 text-blue-700" />
          <h1 className="m-0 text-[20px] font-bold text-slate-900">Báo cáo</h1>
        </div>
      )}
      {content}
    </div>
  );
}
