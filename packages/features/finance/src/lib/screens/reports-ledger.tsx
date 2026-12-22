'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { Pagination } from 'antd';
import type { FinanceLedgerReport, FinanceLedgerReportRow } from '@enterprise-platform/contracts-finance';
import { financeErrorMessage, financeFetch, toQuery } from '../finance-api';
import { buildCsv, downloadCsv } from '../finance-csv';
import { FINANCE_KIND_CONFIG } from '../finance-kinds';
import { dateVn, money } from '../finance-format';
import { Button } from '../ui/button';
import { ErrorBanner } from '../ui/form-parts';

/** Số dòng mỗi trang mặc định. */
export const LEDGER_PAGE_SIZE = 20;
const PAGE_SIZES = [10, 20, 50, 100];
const ALL_LIMIT = 5000;

/** `true` khi màn hình từ 768px trở lên (hiện bảng); hẹp hơn thì hiện từng thẻ. Không đo được thì coi là màn rộng. */
function useWide(): boolean {
  const [wide, setWide] = useState(true);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const list = window.matchMedia('(min-width: 768px)');
    const update = () => setWide(list.matches);
    update();
    list.addEventListener('change', update);
    return () => list.removeEventListener('change', update);
  }, []);
  return wide;
}

const moneyOrBlank = (value: number) => (value ? money(value) : '');

/**
 * Báo cáo thu chi dạng sổ: dòng "Dư đầu kỳ", mỗi chứng từ một dòng với tồn quỹ chạy, thanh cộng phát sinh bên dưới, cắt trang
 * theo máy chủ và ô tìm chung (mã phiếu, nội dung). Phiếu đã huỷ không hiện. Màn từ 768px hiện bảng, hẹp hơn hiện từng thẻ.
 */
/** `accountIds`: các mã tài khoản cách nhau dấu phẩy, trống là mọi tài khoản. */
export function LedgerReport({ from, to, accountIds }: { from: string; to: string; accountIds: string }) {
  const [report, setReport] = useState<FinanceLedgerReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [keyword, setKeyword] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(LEDGER_PAGE_SIZE);
  const wide = useWide();
  // Mỗi lần đổi bộ lọc/trang là một "phiên" mới: kết quả của phiên cũ về muộn thì bỏ.
  const session = useRef(0);

  // Gõ xong mới tìm (300ms), và về trang 1.
  useEffect(() => {
    const timer = setTimeout(() => {
      setKeyword((current) => {
        const next = search.trim();
        if (next !== current) setPage(1);
        return next;
      });
    }, 300);
    return () => clearTimeout(timer);
  }, [search]);

  // Đổi kỳ hoặc tài khoản thì về trang 1.
  useEffect(() => {
    setPage(1);
  }, [from, to, accountIds]);

  const fetchPage = useCallback(
    (offset: number, limit: number) => financeFetch<FinanceLedgerReport>(`/reports/ledger${toQuery({ from, to, accountIds, search: keyword, offset, limit })}`),
    [from, to, accountIds, keyword],
  );

  useEffect(() => {
    if (!from || !to) return;
    const mine = ++session.current;
    setLoading(true);
    fetchPage((page - 1) * pageSize, pageSize)
      .then((data) => {
        if (mine !== session.current) return;
        setReport(data);
        setError(null);
      })
      .catch((e) => {
        if (mine !== session.current) return;
        setError(financeErrorMessage(e, 'Không tải được báo cáo.'));
      })
      .finally(() => {
        if (mine === session.current) setLoading(false);
      });
  }, [from, to, fetchPage, page, pageSize]);

  const rows = report?.items ?? [];
  const total = report?.total ?? 0;
  const firstIndex = (report?.offset ?? 0) + 1;
  const searching = keyword !== '';
  // Đang ở trang không còn dòng (ví dụ phiếu vừa bị huỷ) thì lùi về trang cuối có dòng.
  useEffect(() => {
    if (report && !loading && rows.length === 0 && total > 0 && page > 1) setPage(Math.max(1, Math.ceil(total / pageSize)));
  }, [report, loading, rows.length, total, page, pageSize]);

  async function exportCsv() {
    if (!report) return;
    try {
      const all = report.total <= rows.length && report.offset === 0 ? rows : (await fetchPage(0, ALL_LIMIT)).items;
      downloadCsv(
        `bao-cao-thu-chi-${report.from}-${report.to}`,
        buildCsv([
          [`Báo cáo thu chi từ ${dateVn(report.from)} đến ${dateVn(report.to)}`],
          ['STT', 'Nội dung', 'Mã chứng từ', 'Người tạo', 'Ngày tạo', 'Ngày hạch toán', 'Tài khoản', 'Phát sinh thu', 'Phát sinh chi', 'Tồn quỹ'],
          ...(keyword ? [] : [['', 'Dư đầu kỳ', '', '', '', '', '', '', '', report.openingBalance]]),
          ...all.map((r, index) => [index + 1, `${r.isReversal ? 'Huỷ: ' : ''}${r.content}`, r.voucherCode, r.createdByName ?? '', dateVn(r.createdAt), dateVn(r.postedDate), r.accountName, r.receipt, r.payment, r.balanceAfter]),
          ['', keyword ? 'Cộng kết quả tìm kiếm' : 'Cộng phát sinh', '', '', '', '', '', report.totalReceipts, report.totalPayments, report.closingBalance],
        ]),
      );
    } catch (e) {
      setError(financeErrorMessage(e, 'Không xuất được báo cáo.'));
    }
  }

  const label = (row: FinanceLedgerReportRow) => `${row.isReversal ? 'Huỷ: ' : ''}${row.content}`;
  const showOpening = page === 1 && !searching;

  return (
    <section aria-label="Báo cáo thu chi dạng sổ" className="flex min-h-0 flex-1 flex-col rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-3 sm:px-4">
        <h2 className="min-w-0 text-base font-semibold text-slate-900">
          Báo cáo thu chi từ {dateVn(from)} đến {dateVn(to)}
        </h2>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <div className="relative min-w-0 flex-1 sm:w-72 sm:flex-none">
            <Search className="pointer-events-none absolute top-2 left-2.5 size-4 text-slate-400" aria-hidden />
            <input
              type="search"
              aria-label="Tìm trong báo cáo"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Tìm mã phiếu, nội dung, số tiền"
              className="h-8 w-full rounded-lg border border-slate-200 bg-white pr-2 pl-8 text-sm outline-none focus-visible:border-accent-strong focus-visible:ring-2 focus-visible:ring-accent-soft"
            />
          </div>
          <Button type="button" variant="outline" disabled={!report} onClick={() => void exportCsv()}>
            <Download aria-hidden /> Export
          </Button>
        </div>
      </div>

      <div className="px-3 pt-3 sm:px-4">
        <ErrorBanner message={error} />
      </div>
      {loading && !report ? <div role="status" className="p-6 text-sm text-slate-500">Đang tải báo cáo…</div> : null}

      {report ? (
        <>
          <div className={`min-h-0 flex-1 overflow-auto px-3 pb-2 sm:px-4 ${loading ? 'opacity-60' : ''}`} aria-busy={loading}>
            {wide ? (
              <table className="w-full min-w-[900px] table-fixed text-sm">
                <thead className="sticky top-0 z-10 bg-slate-50 text-left text-xs text-slate-600">
                  <tr className="border-b border-slate-200">
                    <th className="w-[4%] px-2 py-2 text-center font-medium">STT</th>
                    <th className="w-[19%] px-2 font-medium">Nội dung</th>
                    <th className="w-[11%] px-2 font-medium">Mã chứng từ</th>
                    <th className="w-[9%] px-2 font-medium">Người tạo</th>
                    <th className="w-[8%] px-2 font-medium">Ngày tạo</th>
                    <th className="w-[9%] px-2 font-medium">Ngày hạch toán</th>
                    <th className="w-[12%] px-2 font-medium">Tài khoản</th>
                    <th className="w-[9%] px-2 text-right font-medium">Phát sinh thu</th>
                    <th className="w-[9%] px-2 text-right font-medium">Phát sinh chi</th>
                    <th className="w-[10%] px-2 text-right font-medium">Tồn quỹ</th>
                  </tr>
                </thead>
                <tbody>
                  {showOpening ? (
                    <tr className="border-b border-slate-100 bg-slate-50/60 font-medium">
                      <td className="px-2 py-1.5" />
                      <td className="px-2">Dư đầu kỳ</td>
                      <td colSpan={6} />
                      <td className="px-2" />
                      <td className="px-2 text-right tabular-nums">{money(report.openingBalance)}</td>
                    </tr>
                  ) : null}
                  {rows.map((row, index) => (
                    <tr key={row.id} className="border-b border-slate-50 hover:bg-slate-50/60">
                      <td className="px-2 py-1.5 text-center text-slate-500">{firstIndex + index}</td>
                      <td className="truncate px-2" title={label(row)}>
                        {label(row)}
                      </td>
                      <td className="truncate px-2">
                        <a href={`${FINANCE_KIND_CONFIG[row.voucherKind].path}/${row.voucherId}`} className="font-medium text-link hover:underline">
                          {row.voucherCode}
                        </a>
                      </td>
                      <td className="truncate px-2" title={row.createdByName ?? ''}>{row.createdByName}</td>
                      <td className="px-2">{dateVn(row.createdAt)}</td>
                      <td className="px-2">{dateVn(row.postedDate)}</td>
                      <td className="truncate px-2" title={row.accountName}>{row.accountName}</td>
                      <td className="px-2 text-right tabular-nums text-emerald-700">{moneyOrBlank(row.receipt)}</td>
                      <td className="px-2 text-right tabular-nums text-red-600">{moneyOrBlank(row.payment)}</td>
                      <td className="px-2 text-right tabular-nums">{money(row.balanceAfter)}</td>
                    </tr>
                  ))}
                  {!rows.length ? (
                    <tr>
                      <td colSpan={10} className="px-2 py-6 text-center text-slate-500">
                        {searching ? 'Không có dòng nào khớp từ khoá tìm kiếm.' : 'Không có phát sinh trong kỳ.'}
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            ) : (
              <ul className="flex flex-col gap-2" aria-label="Các dòng báo cáo">
                {showOpening ? (
                  <li className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 text-sm font-medium">
                    <span>Dư đầu kỳ</span>
                    <span className="tabular-nums">{money(report.openingBalance)}</span>
                  </li>
                ) : null}
                {rows.map((row, index) => (
                  <li key={row.id} className="rounded-lg border border-slate-100 p-3 text-sm">
                    <div className="flex items-start justify-between gap-2">
                      <a href={`${FINANCE_KIND_CONFIG[row.voucherKind].path}/${row.voucherId}`} className="min-w-0 truncate font-medium text-link hover:underline">
                        {row.voucherCode}
                      </a>
                      <span className="shrink-0 text-xs text-slate-500">
                        #{firstIndex + index} · {dateVn(row.postedDate)}
                      </span>
                    </div>
                    <p className="mt-1 break-words text-slate-800">{label(row)}</p>
                    <p className="mt-0.5 break-words text-xs text-slate-500">
                      {row.accountName}
                      {row.createdByName ? ` · ${row.createdByName}` : ''}
                    </p>
                    <dl className="mt-2 grid grid-cols-3 gap-2 text-xs">
                      <div>
                        <dt className="text-slate-500">Thu</dt>
                        <dd className="tabular-nums text-emerald-700">{moneyOrBlank(row.receipt) || '-'}</dd>
                      </div>
                      <div>
                        <dt className="text-slate-500">Chi</dt>
                        <dd className="tabular-nums text-red-600">{moneyOrBlank(row.payment) || '-'}</dd>
                      </div>
                      <div className="text-right">
                        <dt className="text-slate-500">Tồn quỹ</dt>
                        <dd className="tabular-nums font-medium">{money(row.balanceAfter)}</dd>
                      </div>
                    </dl>
                  </li>
                ))}
                {!rows.length ? (
                  <li className="px-2 py-6 text-center text-sm text-slate-500">
                    {searching ? 'Không có dòng nào khớp từ khoá tìm kiếm.' : 'Không có phát sinh trong kỳ.'}
                  </li>
                ) : null}
              </ul>
            )}
          </div>

          <div
            role="group"
            aria-label={searching ? 'Cộng phát sinh (kết quả tìm kiếm)' : 'Cộng phát sinh'}
            className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-slate-200 bg-slate-50/60 px-3 py-2 text-sm font-semibold sm:px-4"
          >
            <span>{searching ? 'Cộng kết quả tìm kiếm' : 'Cộng phát sinh'}</span>
            <span className="flex flex-wrap gap-x-4 gap-y-0.5">
              <span className="tabular-nums text-emerald-700">Thu {money(report.totalReceipts)}</span>
              <span className="tabular-nums text-red-600">Chi {money(report.totalPayments)}</span>
              <span className="tabular-nums">Tồn cuối kỳ {money(report.closingBalance)}</span>
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-3 py-2 sm:px-4">
            <span role="status" className="text-xs text-slate-500">
              {total ? `Hiển thị ${firstIndex}-${firstIndex + rows.length - 1} / ${total} dòng` : 'Không có dòng nào'}
            </span>
            <Pagination
              size="small"
              simple={!wide}
              current={page}
              pageSize={pageSize}
              total={total}
              showSizeChanger={wide}
              pageSizeOptions={PAGE_SIZES}
              onChange={(nextPage, nextSize) => {
                setPage(nextPage);
                setPageSize(nextSize);
              }}
            />
          </div>
        </>
      ) : null}
    </section>
  );
}
