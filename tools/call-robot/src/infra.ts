/**
 * Hạ tầng THỬ riêng của robot (không đụng prod, không đụng container của người khác): Valkey và LiveKit chạy bằng image có sẵn trên máy, tên
 * `goi-robot-<lần chạy>-*`, nhãn `goi-robot=1`, mọi cổng chỉ mở ở 127.0.0.1, giới hạn RAM, và LUÔN được xoá khi robot dừng (kể cả lỗi).
 */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const VALKEY_IMAGE = 'valkey/valkey:9.1.2-alpine';
export const LIVEKIT_IMAGE = 'erp-livekit:latest';

export interface Infra {
  readonly runId: string;
  readonly redisUrl: string;
  readonly liveKit: { readonly url: string; readonly key: string; readonly secret: string; readonly ports: readonly number[] };
  readonly containers: readonly string[];
  stop(): Promise<void>;
}

async function docker(args: readonly string[], timeout = 60_000): Promise<string> {
  const { stdout } = await run('docker', [...args], { timeout, maxBuffer: 8 * 1024 * 1024 });
  return stdout.trim();
}

function tcpFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

function udpFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createSocket('udp4');
    socket.once('error', () => {
      socket.close();
      resolve(false);
    });
    socket.bind(port, '0.0.0.0', () => socket.close(() => resolve(true)));
  });
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** Ba cổng liền nhau cho LiveKit (tín hiệu TCP, WebRTC TCP, WebRTC UDP). Cổng thật trong container phải BẰNG cổng ngoài (LiveKit báo cổng này cho trình duyệt). */
async function liveKitPorts(): Promise<[number, number, number]> {
  for (let base = 17880; base < 18880; base += 10) {
    if ((await tcpFree(base)) && (await tcpFree(base + 1)) && (await udpFree(base + 2))) return [base, base + 1, base + 2];
  }
  throw new Error('Không tìm được cổng trống cho LiveKit thử.');
}

async function waitFor(check: () => Promise<boolean>, timeoutMs: number, what: string): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Hết giờ chờ ${what}.`);
}

/** Xoá mọi container của robot (kể cả lần chạy trước bị giết ngang). Chỉ đụng container có nhãn `goi-robot=1`. */
export async function removeAllRobotContainers(): Promise<string[]> {
  const ids = (await docker(['ps', '-aq', '--filter', 'label=goi-robot=1'])).split('\n').filter(Boolean);
  if (ids.length > 0) await docker(['rm', '-f', ...ids]);
  return ids;
}

/** Đường webhook LiveKit của realtime-api (gateway thật chặn từ internet; LiveKit gọi thẳng trong mạng Docker). */
export const LIVEKIT_WEBHOOK_PATH = '/api/realtime/v1/internal/livekit/webhook';

/**
 * Cầu chuyển webhook LiveKit (trong container) → máy chủ robot (chỉ nghe 127.0.0.1). Nghe ở địa chỉ cổng nối Docker (docker0, vd. 172.17.0.1) nên chỉ
 * container trên máy này gọi tới được; chỉ chuyển ĐÚNG `POST` đường webhook, giữ nguyên thân và chữ ký (`Authorization`).
 */
export interface WebhookRelay {
  /** Địa chỉ đặt vào `LIVEKIT_WEBHOOK_URL` của container LiveKit. */
  readonly url: string;
  /** Máy chủ robot đã nghe ở cổng này (trước đó webhook trả 503, LiveKit tự gửi lại). */
  setTarget(port: number): void;
  /** Số webhook nhận được theo mã trả lời của máy chủ robot. */
  stats(): Record<string, number>;
  stop(): Promise<void>;
}

export async function startWebhookRelay(): Promise<WebhookRelay> {
  const gateway = await docker(['network', 'inspect', 'bridge', '--format', '{{range .IPAM.Config}}{{.Gateway}}{{end}}']);
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(gateway)) throw new Error(`Không đọc được địa chỉ cổng nối Docker (bridge): "${gateway}".`);
  let target = 0;
  const counts: Record<string, number> = {};
  const count = (key: string) => {
    counts[key] = (counts[key] ?? 0) + 1;
  };
  const server = createHttpServer((request, response) => {
    if (request.method !== 'POST' || request.url !== LIVEKIT_WEBHOOK_PATH || !target) {
      count(target ? 'sai-duong' : 'chua-san-sang');
      response.statusCode = target ? 404 : 503;
      response.end();
      return;
    }
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const headers: Record<string, string> = {
        'content-type': String(request.headers['content-type'] ?? 'application/webhook+json'),
        'content-length': String(body.length),
      };
      if (typeof request.headers.authorization === 'string') headers['authorization'] = request.headers.authorization;
      const upstream = httpRequest({ host: '127.0.0.1', port: target, method: 'POST', path: LIVEKIT_WEBHOOK_PATH, headers }, (reply) => {
        count(String(reply.statusCode ?? 0));
        response.statusCode = reply.statusCode ?? 502;
        reply.pipe(response);
      });
      upstream.on('error', () => {
        count('loi-chuyen');
        response.statusCode = 502;
        response.end();
      });
      upstream.end(body);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, gateway, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://${gateway}:${port}${LIVEKIT_WEBHOOK_PATH}`,
    setTarget: (value) => {
      target = value;
    },
    stats: () => ({ ...counts }),
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export interface InfraOptions {
  /** Bật webhook sự kiện phòng của LiveKit (như đặt `LIVEKIT_WEBHOOK_URL` trên VPS). */
  readonly webhookUrl?: string;
}

export async function startInfra(outDir: string, worktree: string, log: (message: string) => void, options: InfraOptions = {}): Promise<Infra> {
  const runId = `${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(4, 14)}${randomBytes(2).toString('hex')}`;
  const containers: string[] = [];
  const stop = async () => {
    for (const name of containers.splice(0).reverse()) {
      await docker(['rm', '-f', name], 30_000).catch((error) => log(`không xoá được ${name}: ${String(error)}`));
    }
  };
  try {
    // Valkey (như VPS): không lưu đĩa.
    const redisPort = await freePort();
    const valkey = `goi-robot-${runId}-valkey`;
    containers.push(valkey);
    await docker([
      'run', '-d', '--name', valkey, '--label', 'goi-robot=1', '--memory', '256m',
      '-p', `127.0.0.1:${redisPort}:6379`, VALKEY_IMAGE, 'valkey-server', '--save', '', '--appendonly', 'no',
    ]);

    // LiveKit: đúng image + mẫu cấu hình của worktree (codec, RED, phòng...), chỉ đổi số cổng để không đụng LiveKit khác trên máy.
    const [signal, tcp, udp] = await liveKitPorts();
    const template = readFileSync(join(worktree, 'infrastructure/livekit/livekit.yaml.tmpl'), 'utf8');
    const patched = template
      .replace(/^port: 7880$/m, `port: ${signal}`)
      .replace(/^(\s+)tcp_port: 7881$/m, `$1tcp_port: ${tcp}`)
      .replace(/^(rtc:[\s\S]*?\n\s+)udp_port: 7882$/m, `$1udp_port: ${udp}`);
    if (!patched.includes(`port: ${signal}`) || !patched.includes(`tcp_port: ${tcp}`) || !patched.includes(`udp_port: ${udp}`)) {
      throw new Error('Mẫu livekit.yaml.tmpl đổi dạng: robot không thay được số cổng.');
    }
    const templateFile = join(outDir, 'livekit.yaml.tmpl');
    writeFileSync(templateFile, patched);
    chmodSync(templateFile, 0o644);
    const key = `robot${randomBytes(6).toString('hex')}`;
    const secret = randomBytes(32).toString('hex');
    const liveKit = `goi-robot-${runId}-livekit`;
    containers.push(liveKit);
    // Entrypoint của worktree (không phải bản đóng trong image cũ): sinh cấu hình đúng như image sẽ build từ nhánh này (kể cả khối webhook).
    const entrypoint = join(worktree, 'infrastructure/livekit/entrypoint.sh');
    await docker([
      'run', '-d', '--name', liveKit, '--label', 'goi-robot=1', '--memory', '768m',
      '-e', `LIVEKIT_API_KEY=${key}`, '-e', `LIVEKIT_API_SECRET=${secret}`, '-e', 'LIVEKIT_NODE_IP=127.0.0.1', '-e', 'LIVEKIT_TURN_ENABLED=false',
      '-e', 'LIVEKIT_LOG_LEVEL=info',
      ...(options.webhookUrl ? ['-e', `LIVEKIT_WEBHOOK_URL=${options.webhookUrl}`] : []),
      '-v', `${entrypoint}:/usr/local/bin/livekit-entrypoint:ro`,
      '-v', `${templateFile}:/etc/livekit/livekit.yaml.tmpl:ro`,
      '-p', `127.0.0.1:${signal}:${signal}`, '-p', `127.0.0.1:${tcp}:${tcp}`, '-p', `127.0.0.1:${udp}:${udp}/udp`,
      LIVEKIT_IMAGE,
    ]);

    const redisUrl = `redis://127.0.0.1:${redisPort}`;
    await waitFor(async () => {
      const { createClient } = await import('redis');
      const client = createClient({ url: redisUrl, socket: { connectTimeout: 1_000, reconnectStrategy: false } });
      client.on('error', () => undefined);
      try {
        await client.connect();
        return (await client.ping()) === 'PONG';
      } finally {
        if (client.isOpen) await client.quit().catch(() => undefined);
      }
    }, 30_000, 'Valkey');
    await waitFor(async () => (await fetch(`http://127.0.0.1:${signal}/`, { signal: AbortSignal.timeout(1_000) })).ok, 45_000, 'LiveKit');
    log(`hạ tầng thử: Valkey 127.0.0.1:${redisPort}, LiveKit 127.0.0.1:${signal}/${tcp}/${udp}udp (container ${valkey}, ${liveKit})`);
    if (options.webhookUrl) {
      const logs = await containerLogs(liveKit);
      if (!logs.includes('webhook sự kiện phòng bật')) throw new Error('LiveKit không bật webhook (entrypoint không nhận LIVEKIT_WEBHOOK_URL).');
      log(`LiveKit gửi webhook sự kiện phòng tới ${options.webhookUrl}`);
    }
    return {
      runId,
      redisUrl,
      liveKit: { url: `ws://127.0.0.1:${signal}`, key, secret, ports: [signal, tcp, udp] },
      containers: [...containers],
      stop,
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

/** Log của container LiveKit (để đính kèm báo cáo khi có lỗi). */
export async function containerLogs(name: string): Promise<string> {
  try {
    const { stdout, stderr } = await run('docker', ['logs', '--tail', '4000', name], { maxBuffer: 32 * 1024 * 1024 });
    return `${stdout}${stderr}`;
  } catch (error) {
    return String(error);
  }
}
