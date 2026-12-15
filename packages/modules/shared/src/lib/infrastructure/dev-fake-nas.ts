import { Logger } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readdir, readFile, stat, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { NasGateway } from '../application/nas-gateway.port.js';
import type { SharedStore } from '../application/shared-store.port.js';
import type { ExternalStorageAdmin } from '../application/storage-router.port.js';
import { SharedStorageUnavailableError } from '../domain/shared.error.js';
import { devFakeNasFixture, type DevFakeNasEntry } from './dev-fake-nas-fixture.js';
import { DevFakeNasGateway } from './dev-fake-nas-gateway.js';
import { StorageSecrets, STORAGE_SECRET_ENV } from './storage-secrets.js';

/**
 * Kho NAS giả lập, CHỈ ĐỂ PHÁT TRIỂN CỤC BỘ (dev-only).
 *
 * Bật bằng `SHARED_NAS_DEV_FAKE=1` khi `NODE_ENV` không phải `production`; bật cùng
 * `NODE_ENV=production` thì máy chủ từ chối khởi động. Khi bật: nói chuyện với NAS là
 * `DevFakeNasGateway` (cây thư mục trong bộ nhớ), mật khẩu NAS không cần giải mã, còn
 * quyền người dùng vẫn đọc từ DB như thật. Không ghi gì vào DB về NAS: cấu hình, đồng
 * bộ tài khoản, ghép tài khoản, nhật ký truy cập đều bị chặn hoặc bỏ qua.
 */
export const DEV_FAKE_NAS_ENV = 'SHARED_NAS_DEV_FAKE';
/** Thư mục chứa dữ liệu mẫu (mỗi thư mục con là một thư mục chia sẻ); mặc định `~/ERP-local/nas-fake`. */
export const DEV_FAKE_NAS_DIR_ENV = 'SHARED_NAS_DEV_FAKE_DIR';
/** Mật khẩu NAS trả về thay cho bản giải mã; gateway giả bỏ qua nó. */
export const DEV_FAKE_NAS_PASSWORD = 'dev-fake-nas-password';

const logger = new Logger('DevFakeNas');

/**
 * `true` khi công tắc dev bật. Ném lỗi (máy chủ không khởi động) nếu công tắc bật mà
 * `NODE_ENV=production`: tuyệt đối không để NAS giả chạy ở production.
 */
export function devFakeNasEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const flag = env[DEV_FAKE_NAS_ENV]?.trim().toLowerCase();
  if (!flag || flag === '0' || flag === 'false') return false;
  if (env.NODE_ENV === 'production') {
    throw new Error(
      `${DEV_FAKE_NAS_ENV} chỉ dùng để phát triển cục bộ và bị cấm khi NODE_ENV=production. Gỡ biến này khỏi môi trường production.`,
    );
  }
  return true;
}

export function devFakeNasDirectory(env: NodeJS.ProcessEnv = process.env): string {
  return env[DEV_FAKE_NAS_DIR_ENV]?.trim() || join(homedir(), 'ERP-local', 'nas-fake');
}

/** Lần đầu (thư mục chưa có): ghi dữ liệu mẫu ra đĩa. Có rồi thì giữ nguyên để người dùng tự thêm tệp. */
export async function ensureDevFakeNasDirectory(dir: string): Promise<boolean> {
  if (existsSync(dir)) return false;
  const entries = devFakeNasFixture();
  await mkdir(dir, { recursive: true });
  for (const entry of entries) {
    const target = join(dir, ...entry.path.split('/'));
    if (entry.data) {
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, entry.data);
    } else {
      await mkdir(target, { recursive: true });
    }
  }
  // Đặt ngày sửa đổi sau khi ghi xong: ghi tệp con làm đổi ngày của thư mục cha.
  for (const entry of [...entries].reverse()) await utimes(join(dir, ...entry.path.split('/')), entry.mtime, entry.mtime);
  return true;
}

/** Đọc cây thư mục trên đĩa thành các mục cho gateway; thư mục con cấp 1 là thư mục chia sẻ. */
export async function loadDevFakeNasDirectory(dir: string): Promise<DevFakeNasEntry[]> {
  const entries: DevFakeNasEntry[] = [];
  const walk = async (absolute: string, relative: string): Promise<void> => {
    for (const item of await readdir(absolute, { withFileTypes: true })) {
      const path = relative ? `${relative}/${item.name}` : item.name;
      const target = join(absolute, item.name);
      if (item.isDirectory()) {
        entries.push({ path, mtime: (await stat(target)).mtime });
        await walk(target, path);
      } else if (item.isFile() && relative) {
        // Tệp nằm ngay ở gốc không thuộc thư mục chia sẻ nào: bỏ qua.
        entries.push({ path, data: await readFile(target), mtime: (await stat(target)).mtime });
      }
    }
  };
  await walk(dir, '');
  return entries;
}

/** Dựng gateway giả từ thư mục dữ liệu mẫu, tạo thư mục (và dữ liệu mẫu) ở lần chạy đầu. */
export async function createDevFakeNasGateway(env: NodeJS.ProcessEnv = process.env): Promise<DevFakeNasGateway> {
  const dir = devFakeNasDirectory(env);
  if (await ensureDevFakeNasDirectory(dir)) logger.warn(`Đã tạo dữ liệu mẫu cho NAS giả lập ở ${dir}.`);
  const gateway = new DevFakeNasGateway(await loadDevFakeNasDirectory(dir));
  logger.warn(`NAS GIẢ LẬP (dev-only) đang bật: đọc dữ liệu từ ${dir}; mọi thay đổi chỉ nằm trong bộ nhớ.`);
  return gateway;
}

/** `NasGateway` dựng chậm: nạp thư mục dữ liệu mẫu là bất đồng bộ nên để tới lần gọi đầu. */
export function lazyDevFakeNasGateway(env: NodeJS.ProcessEnv = process.env): NasGateway {
  let ready: Promise<DevFakeNasGateway> | undefined;
  const gateway = () => (ready ??= createDevFakeNasGateway(env));
  return {
    shares: async (...args) => (await gateway()).shares(...args),
    directory: async () => (await gateway()).directory(),
    list: async (...args) => (await gateway()).list(...args),
    info: async (...args) => (await gateway()).info(...args),
    search: async (...args) => (await gateway()).search(...args),
    createFolder: async (...args) => (await gateway()).createFolder(...args),
    rename: async (...args) => (await gateway()).rename(...args),
    remove: async (...args) => (await gateway()).remove(...args),
    move: async (...args) => (await gateway()).move(...args),
    download: async (...args) => (await gateway()).download(...args),
    upload: async (...args) => (await gateway()).upload(...args),
  };
}

/**
 * Khoá cho `TenantStorageRouter` khi NAS giả bật: phiếu tải tệp cần khoá ký. Có khoá thật
 * trong môi trường thì dùng; không thì sinh khoá tạm cho riêng tiến trình này (mất khi
 * khởi động lại, phiếu cũ hết hiệu lực — đúng ý với môi trường dev).
 */
export function devFakeNasSecrets(env: NodeJS.ProcessEnv = process.env): StorageSecrets {
  const configured = StorageSecrets.fromEnv(env);
  if (configured) return configured;
  logger.warn(`Chưa có ${STORAGE_SECRET_ENV}: dùng khoá tạm sinh ngẫu nhiên cho phiếu tải tệp (chỉ sống trong tiến trình này).`);
  return StorageSecrets.fromSecret(randomBytes(32).toString('hex'));
}

/** Bước giải mã mật khẩu NAS khi dùng NAS giả: trả chuỗi giả, không cần khoá thật; không mã hoá được gì. */
export function devFakeNasSecretsAdmin(
  real: Pick<ExternalStorageAdmin, 'checkEndpoint'>,
): Pick<ExternalStorageAdmin, 'available' | 'encryptSecret' | 'decryptSecret' | 'checkEndpoint'> {
  return {
    available: true,
    encryptSecret: () => {
      throw blocked();
    },
    decryptSecret: () => DEV_FAKE_NAS_PASSWORD,
    checkEndpoint: (endpoint) => real.checkEndpoint(endpoint),
  };
}

function blocked(): SharedStorageUnavailableError {
  return new SharedStorageUnavailableError('Đang dùng NAS giả lập (dev): không ghi cấu hình NAS hay kho lưu trữ vào DB.');
}

/**
 * Bọc kho dữ liệu để NAS giả không để lại dấu vết trong DB: đọc như thường (cấu hình kết
 * nối, tài khoản đã ghép, quyền), còn ghi cấu hình, đồng bộ, ghép tài khoản thì bị chặn;
 * nhật ký truy cập chỉ ghi ra log; trạng thái đồng bộ bỏ qua. Cấu hình đọc ra luôn báo
 * "vừa đồng bộ" để lượt đồng bộ định kỳ không tự chạy (nó sẽ ghi đè quyền thật).
 */
export function devFakeGuardedStore(store: SharedStore, now: () => number = Date.now): SharedStore {
  const nas: SharedStore['nas'] = {
    connection: async (tenantId) => {
      const row = await store.nas.connection(tenantId);
      return row ? { ...row, lastSyncAt: new Date(now()).toISOString() } : row;
    },
    saveConnection: async () => {
      throw blocked();
    },
    recordSync: async () => undefined,
    accounts: (tenantId) => store.nas.accounts(tenantId),
    accountForUser: (tenantId, userId) => store.nas.accountForUser(tenantId, userId),
    replaceDirectory: async () => {
      throw blocked();
    },
    linkAccount: async () => {
      throw blocked();
    },
    rules: (tenantId) => store.nas.rules(tenantId),
    groups: (tenantId) => store.nas.groups(tenantId),
    log: async (tenantId, userId, entry) => {
      logger.log(`NAS giả ${entry.action} ${entry.share}/${entry.path} (tenant ${tenantId}, user ${userId}); không ghi DB.`);
    },
  };
  const storageSettings: SharedStore['storageSettings'] = {
    get: (tenantId) => store.storageSettings.get(tenantId),
    save: async () => {
      throw blocked();
    },
  };
  return new Proxy(store, {
    get(target, property) {
      if (property === 'nas') return nas;
      if (property === 'storageSettings') return storageSettings;
      return Reflect.get(target, property);
    },
  });
}
