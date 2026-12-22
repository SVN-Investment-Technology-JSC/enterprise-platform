import {
  readStoredMobileAppVersionConfig,
  type MobileAppDetectStatus,
  type MobileAppPushRun,
  type MobileAppVersionConfig,
  type MobilePlatform,
} from '@enterprise-platform/contracts-identity';
import type { AppReleaseState, AppReleaseStore, NewPushRun, PendingPushRun, TenantPushOutcome } from './app-release.store.js';

/** Kho trong bộ nhớ cho test (cùng luật idempotent với kho Postgres). */
export class MemoryAppReleaseStore implements AppReleaseStore {
  config: MobileAppVersionConfig = readStoredMobileAppVersionConfig({});
  updatedAt: string | null = null;
  playCredentials: string | null = null;
  playClientEmail: string | null = null;
  detectStatus: Partial<Record<MobilePlatform, MobileAppDetectStatus>> = {};
  runs: PendingPushRun[] = [];
  /** Đồng hồ cho `createdAt` của lượt gửi. Ghi cứng một ngày làm test tự đỏ sau 24 giờ (job bỏ cuộc lượt quá 24 giờ). */
  clock: () => number = Date.now;
  tenantRows = new Map<string, TenantPushOutcome>();
  isReady = true;
  private sequence = 0;

  async ready(): Promise<boolean> {
    return this.isReady;
  }

  async load(): Promise<AppReleaseState> {
    return {
      config: this.config,
      updatedAt: this.updatedAt,
      playCredentials: this.playCredentials,
      playClientEmail: this.playClientEmail,
      detectStatus: this.detectStatus,
    };
  }

  async saveConfig(config: MobileAppVersionConfig): Promise<AppReleaseState> {
    this.config = config;
    this.updatedAt = '2026-12-16T00:00:00.000Z';
    return this.load();
  }

  async savePlayCredentials(cipher: string | null, clientEmail: string | null): Promise<void> {
    this.playCredentials = cipher;
    this.playClientEmail = clientEmail;
  }

  async saveDetectStatus(platform: MobilePlatform, status: MobileAppDetectStatus): Promise<void> {
    this.detectStatus = { ...this.detectStatus, [platform]: status };
  }

  async createPushRun(run: NewPushRun): Promise<{ readonly created: boolean; readonly run: MobileAppPushRun }> {
    const existing = this.runs.find(
      (item) => item.platform === run.platform && item.version === run.version && (item.build === run.build || item.build === null || run.build === null),
    );
    if (existing) return { created: false, run: existing };
    this.sequence += 1;
    const created: PendingPushRun = {
      id: `run-${this.sequence}`,
      platform: run.platform,
      version: run.version,
      build: run.build,
      source: run.source,
      status: 'pending',
      createdAt: new Date(this.clock()).toISOString(),
      completedAt: null,
      tenantsDone: 0,
      devicesSent: 0,
      devicesFailed: 0,
      devicesRemoved: 0,
      lastError: null,
      required: run.required,
      title: run.title,
      body: run.body,
      storeUrl: run.storeUrl,
    };
    this.runs.push(created);
    return { created: true, run: created };
  }

  async listPushRuns(): Promise<readonly MobileAppPushRun[]> {
    return [...this.runs].reverse();
  }

  async pendingPushRuns(): Promise<readonly PendingPushRun[]> {
    return this.runs.filter((run) => run.status === 'pending');
  }

  async tenantsDone(runId: string): Promise<ReadonlySet<string>> {
    return new Set([...this.tenantRows.keys()].filter((key) => key.startsWith(`${runId}|`)).map((key) => key.split('|')[1]!));
  }

  async recordTenant(runId: string, tenantId: string, outcome: TenantPushOutcome): Promise<void> {
    const key = `${runId}|${tenantId}`;
    if (this.tenantRows.has(key)) return;
    this.tenantRows.set(key, outcome);
    this.patch(runId, (run) => ({
      ...run,
      tenantsDone: run.tenantsDone + 1,
      devicesSent: run.devicesSent + outcome.sent,
      devicesFailed: run.devicesFailed + outcome.failed,
      devicesRemoved: run.devicesRemoved + outcome.removed,
    }));
  }

  async markStarted(): Promise<void> {
    // Không cần trong bộ nhớ.
  }

  async completeRun(runId: string, error: string | null): Promise<void> {
    this.patch(runId, (run) => ({ ...run, status: 'done', completedAt: '2026-12-16T00:01:00.000Z', lastError: error }));
  }

  async setRunError(runId: string, error: string): Promise<void> {
    this.patch(runId, (run) => ({ ...run, lastError: error }));
  }

  private patch(runId: string, change: (run: PendingPushRun) => PendingPushRun): void {
    this.runs = this.runs.map((run) => (run.id === runId ? change(run) : run));
  }
}
