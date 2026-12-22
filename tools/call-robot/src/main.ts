/**
 * Robot kiểm thử cuộc gọi end-to-end: dựng hạ tầng thử (Valkey + LiveKit), máy chủ gọi thật (realtime-api), core giả, Chrome headless với mã
 * gọi thật của web; chạy các kịch bản; ghi báo cáo Markdown + JSON; LUÔN dọn container và trình duyệt (kể cả khi lỗi / Ctrl+C).
 */
import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RoomServiceClient } from 'livekit-server-sdk';
import { CLIENT_DIR, DeviceFactory, launchChrome } from './browser';
import { FakeCore } from './core-fake';
import { runScenario, type RobotEnv, type ScenarioResult } from './framework';
import { containerLogs, startInfra, startWebhookRelay, type Infra, type WebhookRelay } from './infra';
import { renderReport, type RunInfo } from './report';
import { SCENARIOS } from './scenarios/index';
import { startRobotServer, type RobotServer } from './server';

export { removeAllRobotContainers } from './infra';

export interface MainOptions {
  readonly worktree: string;
  readonly outRoot: string;
  readonly buildDir: string;
  readonly only: readonly string[];
  readonly fast: boolean;
  readonly ringTimeoutMs: number;
  /** Bật webhook sự kiện phòng LiveKit → realtime-api (cấu hình khuyến nghị trên VPS: `LIVEKIT_WEBHOOK_URL`). */
  readonly webhook?: boolean;
  readonly git: { readonly branch: string; readonly commit: string; readonly productCommit?: string; readonly dirty: boolean };
}

export async function main(options: MainOptions): Promise<number> {
  const stamp = new Date().toISOString().replace(/[:]/g, '').replace(/\..+$/, '');
  const outDir = join(options.outRoot, stamp);
  mkdirSync(outDir, { recursive: true });
  const logFile = join(outDir, 'robot.log');
  const log = (message: string) => {
    const line = `${new Date().toISOString().slice(11, 23)} ${message}`;
    console.log(line);
    appendFileSync(logFile, `${line}\n`);
  };

  let infra: Infra | null = null;
  let relay: WebhookRelay | null = null;
  let core: FakeCore | null = null;
  let server: RobotServer | null = null;
  let browser: Awaited<ReturnType<typeof launchChrome>> | null = null;
  let devices: DeviceFactory | null = null;
  let cleaned = false;
  const cleanup = async () => {
    if (cleaned) return;
    cleaned = true;
    log('dọn dẹp: đóng trình duyệt, máy chủ, xoá container thử...');
    await devices?.closeAll().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    await server?.stop().catch((error) => log(`lỗi tắt máy chủ: ${String(error)}`));
    await core?.stop().catch(() => undefined);
    await infra?.stop().catch((error) => log(`lỗi xoá container: ${String(error)}`));
    await relay?.stop().catch(() => undefined);
  };
  const onSignal = (signal: string) => {
    log(`nhận ${signal}: dừng robot`);
    void cleanup().finally(() => process.exit(130));
  };
  process.once('SIGINT', () => onSignal('SIGINT'));
  process.once('SIGTERM', () => onSignal('SIGTERM'));

  const selected = SCENARIOS.filter((scenario) => (options.only.length === 0 || options.only.some((id) => scenario.id.startsWith(id))) && !(options.fast && scenario.slow));
  const results: ScenarioResult[] = [];
  const startedAt = new Date();
  const run: RunInfo = {
    startedAt: startedAt.toISOString(),
    finishedAt: '',
    git: options.git,
    ringTimeoutMs: options.ringTimeoutMs,
    environment: {},
    peakDevices: 0,
    fast: options.fast,
    selected: selected.map((scenario) => scenario.id),
  };
  try {
    if (options.webhook) relay = await startWebhookRelay();
    infra = await startInfra(outDir, options.worktree, log, relay ? { webhookUrl: relay.url } : {});
    const serviceToken = randomBytes(32).toString('hex');
    core = new FakeCore(serviceToken);
    const coreUrl = await core.start();
    server = await startRobotServer({
      redisUrl: infra.redisUrl,
      coreUrl,
      serviceToken,
      liveKit: infra.liveKit,
      ringTimeoutMs: options.ringTimeoutMs,
      logFile: join(outDir, 'server.log'),
      buildDir: options.buildDir,
      clientDir: CLIENT_DIR,
    });
    relay?.setTarget(server.port);
    log(`máy chủ gọi thật (realtime-api) ở ${server.origin}, core giả ở ${coreUrl}; webhook LiveKit: ${relay ? 'BẬT' : 'tắt'}`);
    browser = await launchChrome();
    log(`Chrome ${browser.version()} (headless, micro/camera giả)`);
    devices = new DeviceFactory(browser, core, server.origin, join(outDir, 'browser-console.log'));
    const liveKitAdmin = new RoomServiceClient(infra.liveKit.url.replace(/^ws/, 'http'), infra.liveKit.key, infra.liveKit.secret);
    run.environment = {
      chrome: browser.version(),
      liveKitImage: 'erp-livekit:latest (entrypoint + mẫu cấu hình của worktree, đổi số cổng)',
      liveKitWebhook: relay ? `bật (${relay.url} → realtime-api)` : 'tắt (như VPS chưa đặt LIVEKIT_WEBHOOK_URL)',
      valkey: 'valkey/valkey:9.1.2-alpine',
      node: process.version,
    };
    const env: RobotEnv = { core, server, devices, liveKitAdmin, ringTimeoutMs: options.ringTimeoutMs, webhook: relay !== null, log };
    for (const scenario of selected) {
      const result = await runScenario(scenario, env);
      results.push(result);
      writeFileSync(join(outDir, 'ket-qua.json'), JSON.stringify({ run, results }, null, 2));
    }
    run.peakDevices = devices.peak;
    if (relay) {
      const stats = relay.stats();
      run.environment = { ...run.environment, liveKitWebhookStats: JSON.stringify(stats) };
      log(`webhook LiveKit đã nhận (theo mã trả lời của realtime-api): ${JSON.stringify(stats)}`);
    }
  } catch (error) {
    log(`LỖI DỰNG MÔI TRƯỜNG: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    results.push({
      id: '00-moi-truong',
      title: 'Dựng môi trường thử',
      status: 'error',
      durationMs: 0,
      checks: [],
      metrics: [],
      notes: [],
      evidence: [],
      error: error instanceof Error ? (error.stack ?? error.message) : String(error),
    });
  } finally {
    if (infra && results.some((result) => result.status === 'error' || result.status === 'fail')) {
      const liveKit = infra.containers.find((name) => name.endsWith('-livekit'));
      if (liveKit) writeFileSync(join(outDir, 'livekit.log'), await containerLogs(liveKit));
    }
    await cleanup();
  }
  run.finishedAt = new Date().toISOString();
  const hits = core ? Object.fromEntries(core.hits) : {};
  const report = renderReport(run, results, { coreHits: hits });
  const reportFile = join(outDir, `bao-cao-${stamp}.md`);
  writeFileSync(reportFile, report);
  writeFileSync(join(outDir, 'ket-qua.json'), JSON.stringify({ run, results }, null, 2));
  writeFileSync(join(options.outRoot, 'moi-nhat.txt'), `${reportFile}\n`);
  log(`báo cáo: ${reportFile}`);
  const failed = results.filter((result) => result.status === 'fail' || result.status === 'error').length;
  log(`tổng: ${results.length} kịch bản, ${results.filter((r) => r.status === 'pass').length} đạt, ${failed} không đạt/lỗi, ${results.filter((r) => r.status === 'skip').length} bỏ qua`);
  return failed > 0 ? 1 : 0;
}
