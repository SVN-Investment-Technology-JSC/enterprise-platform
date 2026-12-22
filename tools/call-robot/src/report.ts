/** Báo cáo Markdown của một lần chạy robot (bảng kịch bản, kết quả, số đo, lỗi, bằng chứng). */
import type { Check, Metric, ScenarioResult } from './framework';

export interface RunInfo {
  readonly startedAt: string;
  finishedAt: string;
  readonly git: { readonly branch: string; readonly commit: string; readonly productCommit?: string; readonly dirty: boolean };
  readonly ringTimeoutMs: number;
  environment: Record<string, string>;
  peakDevices: number;
  readonly fast: boolean;
  readonly selected: readonly string[];
}

const STATUS: Record<ScenarioResult['status'], string> = {
  pass: 'ĐẠT',
  fail: 'KHÔNG ĐẠT',
  error: 'LỖI',
  skip: 'BỎ QUA',
};

const escape = (text: string) => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');

function metricText(metric: Metric): string {
  if (metric.ms === null) return 'không đo được';
  if (metric.unit === 'count') return String(metric.ms);
  return metric.ms >= 10_000 ? `${(metric.ms / 1000).toFixed(1)} s` : `${metric.ms} ms`;
}

function mainMetrics(result: ScenarioResult): string {
  return result.metrics
    .filter((metric) => metric.unit !== 'count')
    .slice(0, 3)
    .map((metric) => `${metric.name}: ${metricText(metric)}`)
    .join('; ');
}

function failures(result: ScenarioResult): Check[] {
  return result.checks.filter((check) => !check.ok);
}

export function renderReport(run: RunInfo, results: readonly ScenarioResult[], extra: { coreHits: Record<string, number> }): string {
  const lines: string[] = [];
  const passed = results.filter((r) => r.status === 'pass').length;
  const failed = results.filter((r) => r.status === 'fail').length;
  const errored = results.filter((r) => r.status === 'error').length;
  const skipped = results.filter((r) => r.status === 'skip').length;
  lines.push(`# Báo cáo robot kiểm thử cuộc gọi`);
  lines.push('');
  lines.push(`- Nhánh: \`${run.git.branch}\` @ \`${run.git.commit}\`${run.git.dirty ? ' (có thay đổi chưa commit ngoài robot)' : ''}`);
  if (run.git.productCommit) lines.push(`- Mã sản phẩm được kiểm: commit cuối ngoài \`tools/call-robot\`: \`${run.git.productCommit}\``);
  lines.push(`- Chạy: ${run.startedAt} → ${run.finishedAt}`);
  lines.push(`- Kết quả: **${passed} đạt**, **${failed} không đạt**, ${errored} lỗi, ${skipped} bỏ qua (tổng ${results.length} kịch bản)${run.fast ? ' — chế độ `--nhanh` (bỏ kịch bản chạy lâu)' : ''}`);
  lines.push(`- Môi trường: ${Object.entries(run.environment).map(([key, value]) => `${key} ${value}`).join(', ') || 'không dựng được'}`);
  lines.push(`- Chuông máy chủ robot: ${run.ringTimeoutMs / 1000} giây (VPS: 45 giây; rút ngắn để kịch bản "không ai nghe" chạy nhanh). Thiết bị mở cùng lúc nhiều nhất: ${run.peakDevices}.`);
  lines.push('');
  lines.push('## Tổng hợp');
  lines.push('');
  lines.push('| # | Kịch bản | Kết quả | Số đo chính | Điều kiện không đạt |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const result of results) {
    const bad = failures(result);
    const why =
      result.status === 'skip'
        ? `Không dựng được: ${result.skipReason ?? ''}`
        : result.status === 'error'
          ? `Lỗi: ${(result.error ?? '').split('\n')[0]}`
          : bad.map((check) => `${check.target ? '[mục tiêu] ' : ''}${check.name}${check.detail ? ` (${check.detail})` : ''}`).join('; ');
    lines.push(`| ${escape(result.id)} | ${escape(result.title)} | ${STATUS[result.status]} | ${escape(mainMetrics(result))} | ${escape(why)} |`);
  }
  lines.push('');
  lines.push('## Bảng số đo');
  lines.push('');
  lines.push('| Kịch bản | Số đo | Giá trị | Ngưỡng | Đạt |');
  lines.push('| --- | --- | --- | --- | --- |');
  for (const result of results) {
    for (const metric of result.metrics) {
      const ok = metric.limitMs === undefined ? '' : metric.ms !== null && metric.ms <= metric.limitMs ? 'đạt' : '**không**';
      lines.push(`| ${escape(result.id)} | ${escape(metric.name)} | ${metricText(metric)} | ${metric.limitMs !== undefined ? `≤ ${metric.limitMs} ms` : ''} | ${ok} |`);
    }
  }
  lines.push('');
  lines.push('## Chi tiết từng kịch bản');
  for (const result of results) {
    lines.push('');
    lines.push(`### ${result.id} — ${result.title}: ${STATUS[result.status]} (${(result.durationMs / 1000).toFixed(1)} s)`);
    lines.push('');
    if (result.skipReason) lines.push(`Không dựng được: ${result.skipReason}`, '');
    if (result.error) lines.push('Lỗi khi chạy:', '', '```text', result.error.slice(0, 3_000), '```', '');
    if (result.metrics.length > 0) {
      lines.push('| Số đo | Giá trị | Ngưỡng |');
      lines.push('| --- | --- | --- |');
      for (const metric of result.metrics) {
        lines.push(`| ${escape(metric.name)} | ${metricText(metric)} | ${metric.limitMs !== undefined ? `≤ ${metric.limitMs} ms` : ''} |`);
      }
      lines.push('');
    }
    if (result.checks.length > 0) {
      lines.push('Điều kiện:');
      lines.push('');
      for (const check of result.checks) {
        lines.push(`- [${check.ok ? 'x' : ' '}] ${check.target ? '**[mục tiêu nhánh sửa]** ' : ''}${check.name}${check.detail ? ` — ${check.detail}` : ''}`);
      }
      lines.push('');
    }
    if (result.notes.length > 0) {
      lines.push('Quan sát:');
      lines.push('');
      for (const note of result.notes) lines.push(`- ${note}`);
      lines.push('');
    }
    if (result.evidence.length > 0) {
      lines.push('<details><summary>Bằng chứng</summary>', '', '```text', ...result.evidence.map((item) => item.slice(0, 4_000)), '```', '', '</details>', '');
    }
  }
  lines.push('');
  lines.push('## Ghi chú môi trường');
  lines.push('');
  lines.push(`- Số lần realtime-api hỏi core giả: ${Object.entries(extra.coreHits).map(([key, value]) => `${key} ${value}`).join(', ') || '0'}.`);
  lines.push('- Thật: gateway socket.io + RedisStreamsIoAdapter, RealtimeCalls, REST controller, RedisCallStore trên Valkey, LiveKit (image erp-livekit), mã gọi web (CallController, callApi, phòng LiveKit, BrowserNotificationClient) trong Chrome.');
  lines.push('- Giả: core API (phiên đăng nhập, thành viên hội thoại, danh bạ, Connect), bộ phát RabbitMQ (push FCM và thẻ cuộc gọi chỉ được GHI LẠI), micro/camera (thiết bị giả của Chrome).');
  lines.push('- Log: `robot.log`, `server.log` (CallLifecycle của realtime-api), `browser-console.log`, `livekit.log` (khi có lỗi), `ket-qua.json` cùng thư mục.');
  lines.push('');
  return lines.join('\n');
}
