// Bài đo tải chat qua đường đi THẬT: HTTP (api) → outbox → worker → RabbitMQ → realtime-api → WebSocket.
// Chạy: source tools/load-test/chat/env.sh && node tools/load-test/chat/load.mjs --scenario=all [--users=300] [--out=/tmp/chat-load/results.json]
//
// Kịch bản (--scenario=...):
//   storm     mọi người mở chat cùng lúc (tải danh sách hội thoại + số chưa đọc) rồi ngắt và nối lại WebSocket đồng loạt
//   company   gửi tin vào cuộc chung (--rate=5,10,20 tin/giây, mỗi mức --duration giây)
//   groups    nhóm 50 người: --groups=20 nhóm × --group-rate=1 tin/giây, kèm phản ứng thật của máy khách (làm mới + đã đọc)
//   pages     tải trang tin, tìm tin, mở một cuộc (đọc nặng)
//   mixed     company 5/s + groups + typing + đọc trang cùng lúc
//   all       lần lượt tất cả
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const { io } = require('socket.io-client');
const pg = require('pg');
const run = promisify(execFile);

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=').slice(1).join('=') ?? fallback;
const USERS = Number(arg('users', 300));
const SCENARIO = arg('scenario', 'all');
const DURATION = Number(arg('duration', 20));
const RATES = arg('rate', '5,10,20').split(',').map(Number);
const GROUPS = Number(arg('groups', 20));
const GROUP_RATE = Number(arg('group-rate', 1));
const OPEN_RATIO = Number(arg('open-ratio', 0.2)); // tỉ lệ người đang mở đúng cuộc trò chuyện (gọi "đã đọc")
const REACT = arg('react', '1') !== '0'; // 0: máy khách chỉ nhận tín hiệu, không gọi API (đo riêng đường giao tin)
const SETTLE_MAX_MS = Number(arg('settle-max', 300)) * 1000; // chờ outbox cạn tối đa (giây) giữa các kịch bản
const OUT = arg('out', '/tmp/chat-load/results.json');
const PID_DIR = arg('pid-dir', '/tmp/chat-load');
const API = `http://127.0.0.1:${process.env.LOAD_API_PORT ?? 3399}`;
const RT = `http://127.0.0.1:${process.env.LOAD_REALTIME_PORT ?? 3398}`;
const ORIGIN = process.env.LOAD_ORIGIN ?? 'http://localhost:8090';
const SLUG = process.env.LOAD_TENANT_SLUG ?? 'loadtest';
const PASSWORD = process.env.LOAD_USER_PASSWORD ?? 'LoadTest#2026';
const CHAT = `${API}/api/platform/v1/chat`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();
const pct = (arr, p) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] * 10) / 10;
};
const stats = (arr) => ({ n: arr.length, p50: pct(arr, 50), p95: pct(arr, 95), p99: pct(arr, 99), max: arr.length ? Math.round(arr.reduce((m, v) => (v > m ? v : m), -Infinity) * 10) / 10 : null });

// ------------------------------------------------------------------ đo tài nguyên tiến trình
const ticks = 100;
function procStat(pid) {
  try {
    const raw = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const f = raw.slice(raw.lastIndexOf(')') + 2).split(' ');
    const cpu = Number(f[11]) + Number(f[12]);
    const rss = Number(readFileSync(`/proc/${pid}/statm`, 'utf8').split(' ')[1]) * 4096;
    return { cpu, rss };
  } catch {
    return null;
  }
}
const pids = {};
for (const name of ['api', 'realtime', 'worker']) {
  try {
    pids[name] = Number(readFileSync(`${PID_DIR}/${name}.pid`, 'utf8').trim());
  } catch {
    /* không có pid file */
  }
}
const tenantPool = new pg.Pool({ connectionString: (process.env.TENANT_DATABASE_URL_TEMPLATE ?? '').replace('{databaseName}', process.env.LOAD_TENANT_DB ?? 'tenant_loadtest'), max: 3 });

class Sampler {
  constructor() {
    this.samples = [];
    this.prev = {};
    this.lags = [];
  }
  start() {
    this.timer = setInterval(() => void this.tick(), 2000);
    // Độ trễ vòng lặp sự kiện của CHÍNH máy đo tải: lớn (> ~100 ms) nghĩa là số đo bị méo do máy đo quá tải.
    let last = now();
    this.lagTimer = setInterval(() => {
      const t = now();
      this.lags.push(Math.max(0, t - last - 50));
      last = t;
    }, 50);
    this.t0 = now();
  }
  async tick() {
    const row = { t: Math.round((now() - this.t0) / 1000) };
    for (const [name, pid] of Object.entries(pids)) {
      const s = procStat(pid);
      if (!s) continue;
      const prev = this.prev[name];
      if (prev) row[`${name}Cpu`] = Math.round(((s.cpu - prev.cpu) / ticks / ((now() - prev.at) / 1000)) * 100);
      row[`${name}RssMb`] = Math.round(s.rss / 1048576);
      this.prev[name] = { cpu: s.cpu, at: now() };
    }
    try {
      row.outboxBacklog = Number((await tenantPool.query(`SELECT count(*) FROM integration_schema.outbox_events WHERE published_at IS NULL`)).rows[0].count);
    } catch {
      /* bỏ qua */
    }
    try {
      const { stdout } = await run('docker', ['exec', 'chatload-rabbitmq-1', 'rabbitmqctl', 'list_queues', 'name', 'messages', '--quiet', '--no-table-headers']);
      row.queued = stdout.split('\n').reduce((sum, line) => sum + (Number(line.trim().split(/\s+/)[1]) || 0), 0);
    } catch {
      /* bỏ qua */
    }
    this.samples.push(row);
  }
  stop() {
    clearInterval(this.timer);
    clearInterval(this.lagTimer);
    const max = (key) => Math.max(0, ...this.samples.map((s) => s[key] ?? 0));
    const avg = (key) => {
      const v = this.samples.map((s) => s[key]).filter((x) => x !== undefined);
      return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
    };
    const summary = {};
    for (const name of Object.keys(pids)) summary[name] = { cpuAvgPct: avg(`${name}Cpu`), cpuMaxPct: max(`${name}Cpu`), rssMaxMb: max(`${name}RssMb`) };
    summary.loadGeneratorLagMs = { p50: pct(this.lags, 50), p99: pct(this.lags, 99), max: Math.round(this.lags.reduce((m, v) => (v > m ? v : m), 0)) };
    summary.outboxBacklogMax = max('outboxBacklog');
    summary.queuedMax = max('queued');
    return summary;
  }
}

// ------------------------------------------------------------------ máy khách giả
const users = [];
let conversations = { company: null, groups: [], directs: [] };
const sent = new Map(); // messageId -> { t0, kind, recipients:Set<idx>, got:Set<idx> }
const early = new Map(); // tín hiệu đến trước khi biết messageId
const counters = { signals: {}, signalBytes: 0, signalCount: 0, httpErrors: 0, httpTotal: 0 };
const httpLat = {}; // route -> [ms]
let sink = null; // nơi ghi độ trễ giao tin của kịch bản đang chạy

function cookieHeader(res) {
  const set = res.headers.getSetCookie();
  const jar = {};
  for (const c of set) {
    const [kv] = c.split(';');
    const i = kv.indexOf('=');
    jar[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return { cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; '), csrf: jar.ep_csrf };
}

async function http(user, method, path, body, label) {
  const t = now();
  counters.httpTotal += 1;
  try {
    const res = await fetch(`${CHAT}${path}`, {
      method,
      headers: { cookie: user.cookie, 'x-csrf-token': user.csrf, 'content-type': 'application/json', origin: ORIGIN },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    (httpLat[label ?? `${method} ${path.replace(/[0-9a-f-]{36}/g, ':id').replace(/\?.*/, '')}`] ??= []).push(now() - t);
    if (!res.ok) {
      counters.httpErrors += 1;
      (counters.errorSamples ??= []).length < 5 && counters.errorSamples.push(`${res.status} ${method} ${path} ${text.slice(0, 120)}`);
      return null;
    }
    return text ? JSON.parse(text) : {};
  } catch (error) {
    counters.httpErrors += 1;
    (counters.errorSamples ??= []).length < 5 && counters.errorSamples.push(`ERR ${method} ${path} ${error.message} ${error.cause?.code ?? error.cause?.message ?? ''}`);
    return null;
  }
}

async function login(i) {
  const email = `u${String(i + 1).padStart(4, '0')}@${SLUG}.local`;
  const t = now();
  const res = await fetch(`${API}/api/auth/v1/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ email, password: PASSWORD, portal: 'tenant' }),
  });
  if (!res.ok) throw new Error(`Đăng nhập ${email} lỗi ${res.status}: ${await res.text()}`);
  const body = await res.json();
  const { cookie, csrf } = cookieHeader(res);
  httpLat['POST login'] ??= [];
  httpLat['POST login'].push(now() - t);
  return { idx: i, email, id: body.principal.userId, cookie, csrf, socket: null, ready: false };
}

function onSignal(user, event, raw) {
  counters.signalCount += 1;
  counters.signalBytes += JSON.stringify(raw ?? event).length;
  const data = event?.data ?? {};
  counters.signals[data.change] = (counters.signals[data.change] ?? 0) + 1;
  const at = now();
  if (data.change === 'message.created' && data.messageId) {
    const rec = sent.get(data.messageId);
    if (rec) {
      if (!rec.got.has(user.idx)) {
        rec.got.add(user.idx);
        sink?.deliver?.push(at - rec.t0);
        (rec.kind === 'company' ? sink?.deliverCompany : sink?.deliverGroup)?.push(at - rec.t0);
      }
    } else {
      (early.get(data.messageId) ?? early.set(data.messageId, []).get(data.messageId)).push([user.idx, at]);
    }
    behave(user, data);
  }
}

// Phản ứng của trình duyệt khi có tin mới, theo chat-context.tsx / chat-refresh-plan.ts: gộp (debounce cuối, 300 ms) các cuộc
// cần làm mới; tối đa 6 cuộc thì làm mới riêng từng cuộc (ghi "đã nhận"), nhiều hơn thì tải cả danh sách. Người đang mở đúng cuộc
// đó (OPEN_RATIO) gọi thêm "đã đọc". `--debounce-ms=0` là trường hợp xấu nhất (mỗi tín hiệu một lần gọi API).
const DEBOUNCE_MS = Number(arg('debounce-ms', 300));
function behave(user, data) {
  if (!sink?.react || data.actorUserId === user.id) return;
  const st = (user.pending ??= { ids: new Set(), read: null, timer: null });
  st.ids.add(data.conversationId);
  if ((user.idx * 2654435761) % 1000 < OPEN_RATIO * 1000) st.read = { conversationId: data.conversationId, messageId: data.messageId };
  const flush = () => {
    const ids = [...st.ids];
    const read = st.read;
    st.ids = new Set();
    st.read = null;
    st.timer = null;
    if (ids.length > 6) void http(user, 'GET', '/conversations', undefined, 'GET conversations (tải cả danh sách)');
    else for (const id of ids) void http(user, 'GET', `/conversations/${id}`, undefined, 'GET conversations/:id (làm mới 1 cuộc)');
    if (read) void http(user, 'POST', `/conversations/${read.conversationId}/read`, { messageId: read.messageId }, 'POST read');
  };
  if (DEBOUNCE_MS <= 0) return flush();
  clearTimeout(st.timer);
  st.timer = setTimeout(flush, DEBOUNCE_MS);
}

async function connect(user) {
  const socket = io(RT, {
    path: '/realtime/socket.io',
    transports: ['websocket'],
    extraHeaders: { cookie: user.cookie, origin: ORIGIN },
    reconnection: false,
    forceNew: true,
  });
  user.socket = socket;
  socket.onAny((name, event, offset) => {
    if (name === 'core.chat.changed') onSignal(user, event, event);
  });
  return new Promise((resolve, reject) => {
    const t = now();
    const timer = setTimeout(() => reject(new Error(`Socket ${user.idx} quá hạn`)), 30000);
    socket.on('session.ready', () => {
      clearTimeout(timer);
      user.ready = true;
      resolve(now() - t);
    });
    socket.on('connect_error', (e) => {
      clearTimeout(timer);
      reject(new Error(`Socket ${user.idx}: ${e.message}`));
    });
  });
}

async function pool(items, limit, work) {
  let next = 0;
  const results = [];
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        results[i] = await work(items[i], i);
      }
    }),
  );
  return results;
}

// ------------------------------------------------------------------ chuẩn bị
async function prepare() {
  console.log(`Đăng nhập ${USERS} người...`);
  const logged = await pool([...Array(USERS).keys()], 16, login);
  users.push(...logged);
  const byId = new Map(users.map((u) => [u.id, u]));
  console.log('Mở WebSocket...');
  const connectMs = await pool(users, 50, (u) => connect(u).catch((e) => (console.error(e.message), null)));
  console.log(`WebSocket sẵn sàng: ${users.filter((u) => u.ready).length}/${USERS}; kết nối p50 ${pct(connectMs.filter(Boolean), 50)} ms`);
  // Danh sách nhóm/1-1 lấy thẳng từ DB để chọn kịch bản; tải danh sách qua API nằm ở kịch bản storm.
  const rows = (await tenantPool.query(
    `SELECT c.id, c.kind, array_agg(m.user_id) AS members FROM chat_schema.conversations c
       LEFT JOIN chat_schema.members m ON m.conversation_id = c.id AND m.left_at IS NULL GROUP BY c.id, c.kind`,
  )).rows;
  conversations.company = rows.find((r) => r.kind === 'company')?.id;
  conversations.groups = rows.filter((r) => r.kind === 'group').map((r) => ({ id: r.id, members: r.members.map((id) => byId.get(id)).filter(Boolean) })).sort((a, b) => b.members.length - a.members.length);
  conversations.directs = rows.filter((r) => r.kind === 'direct').map((r) => ({ id: r.id, members: r.members.map((id) => byId.get(id)).filter(Boolean) }));
  console.log(`Cuộc chung ${conversations.company ? 'có' : 'THIẾU'}, ${conversations.groups.length} nhóm (lớn nhất ${conversations.groups[0]?.members.length} người), ${conversations.directs.length} chat 1-1.`);
}

async function sendMessage(user, conversationId, kind, extra = {}) {
  const t0 = now();
  const members = kind === 'company' ? users.filter((u) => u.ready && u !== user) : (extra.members ?? []).filter((u) => u.ready && u !== user);
  const res = await http(user, 'POST', `/conversations/${conversationId}/messages`, { body: `Tin thử tải ${Math.random().toString(36).slice(2, 10)}`, clientId: `lt-${user.idx}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}` }, `POST messages (${kind})`);
  if (!res) return;
  const id = res.message?.id ?? res.id;
  if (!id) return;
  const rec = { t0, kind, recipients: new Set(members.map((m) => m.idx)), got: new Set() };
  sent.set(id, rec);
  // Tín hiệu đến trước khi có messageId (hiếm): tính lại.
  for (const [idx, at] of early.get(id) ?? []) {
    if (!rec.got.has(idx)) {
      rec.got.add(idx);
      sink?.deliver?.push(at - t0);
      (kind === 'company' ? sink?.deliverCompany : sink?.deliverGroup)?.push(at - t0);
    }
  }
  early.delete(id);
  return rec;
}

function newSink(react) {
  return { deliver: [], deliverCompany: [], deliverGroup: [], react };
}

function lossOf() {
  let expected = 0;
  let got = 0;
  for (const rec of sent.values()) {
    expected += rec.recipients.size;
    got += rec.got.size;
  }
  return { expected, got, missingPct: expected ? Math.round((1 - got / expected) * 1000) / 10 : 0 };
}

// Gửi theo nhịp mở (open-loop) với `rate` tin/giây trong `seconds` giây.
async function openLoop(rate, seconds, fire) {
  const interval = 1000 / rate;
  const start = now();
  const jobs = [];
  for (let i = 0; now() - start < seconds * 1000; i++) {
    jobs.push(fire(i));
    const target = start + (i + 1) * interval;
    const wait = target - now();
    if (wait > 0) await sleep(wait);
  }
  await Promise.all(jobs);
}

const results = { startedAt: new Date().toISOString(), users: USERS, scenarios: {} };

async function measure(name, body) {
  console.log(`\n=== ${name} ===`);
  const sampler = new Sampler();
  for (const k of Object.keys(httpLat)) delete httpLat[k];
  counters.signals = {};
  counters.signalBytes = 0;
  counters.signalCount = 0;
  counters.httpErrors = 0;
  counters.httpTotal = 0;
  counters.errorSamples = [];
  sent.clear();
  early.clear();
  const s = sink;
  sampler.start();
  const t0 = now();
  const extra = await body();
  // chờ tín hiệu muộn
  await sleep(4000);
  const seconds = (now() - t0) / 1000;
  const lines = {};
  for (const [k, v] of Object.entries(httpLat)) lines[k] = stats(v);
  const res = {
    seconds: Math.round(seconds),
    http: lines,
    httpErrors: counters.httpErrors,
    httpTotal: counters.httpTotal,
    errorSamples: counters.errorSamples,
    signalsReceived: counters.signalCount,
    signalsPerSec: Math.round(counters.signalCount / seconds),
    signalsByChange: counters.signals,
    avgSignalBytes: counters.signalCount ? Math.round(counters.signalBytes / counters.signalCount) : 0,
    deliveryMs: s ? { all: stats(s.deliver), company: stats(s.deliverCompany), group: stats(s.deliverGroup) } : undefined,
    loss: lossOf(),
    resources: sampler.stop(),
    ...extra,
  };
  results.scenarios[name] = res;
  console.log(JSON.stringify(res, null, 1));
}

// ------------------------------------------------------------------ kịch bản
// Gửi MỘT tin vào cuộc chung ngay lúc hệ thống đang dồn việc và đo bao lâu nó tới 95% người (tối đa `timeoutMs`).
async function probe(timeoutMs = 150000) {
  sink = newSink(false);
  const rec = await sendMessage(users[0], conversations.company, 'company');
  if (!rec) return { probeDeliveryMs: null };
  const t = now();
  while (rec.got.size < rec.recipients.size * 0.95 && now() - t < timeoutMs) await sleep(100);
  return { probeDeliveryMs: Math.round(sink.deliver.length ? pct(sink.deliver, 95) : -1), probeReached: rec.got.size, probeExpected: rec.recipients.size };
}

// Đưa mốc đã nhận/đã đọc về "sáng hôm sau": mỗi người còn tin chưa nhận ở nhiều cuộc, nên mở chat là phát nhiều tín hiệu "đã nhận".
async function resetCursors() {
  await tenantPool.query(`UPDATE chat_schema.members SET last_delivered_at = now() - random()*interval '2 days', last_read_at = now() - random()*interval '5 days'`);
}

async function storm() {
  sink = null;
  if (process.argv.includes('--reset-cursors')) await resetCursors();
  await measure('storm: mở chat đồng loạt', async () => {
    const t = now();
    await Promise.all(users.map((u) => http(u, 'GET', '/conversations', undefined, 'GET conversations (danh sách)')));
    const list = now() - t;
    const t2 = now();
    await Promise.all(users.map((u) => http(u, 'GET', '/unread', undefined, 'GET unread')));
    const unread = now() - t2;
    return { allListsMs: Math.round(list), allUnreadMs: Math.round(unread), ...(await probe()) };
  });
  await measure('storm: ngắt và nối lại WebSocket đồng loạt', async () => {
    for (const u of users) u.socket?.disconnect();
    await sleep(500);
    const t = now();
    const out = await Promise.allSettled(users.map((u) => connect(u)));
    const ok = out.filter((o) => o.status === 'fulfilled');
    return { reconnected: ok.length, failed: out.length - ok.length, reconnectAllMs: Math.round(now() - t), reconnectEach: stats(ok.map((o) => o.value)) };
  });
}

async function company(rate) {
  sink = newSink(REACT);
  await measure(`company ${rate} tin/giây`, async () => {
    await openLoop(rate, DURATION, async () => {
      const u = users[Math.floor(Math.random() * users.length)];
      await sendMessage(u, conversations.company, 'company');
    });
    return { sentMessages: sent.size };
  });
}

async function groups() {
  sink = newSink(REACT);
  const picked = conversations.groups.slice(0, GROUPS);
  await measure(`nhóm 50 người: ${picked.length} nhóm × ${GROUP_RATE} tin/giây`, async () => {
    await Promise.all(picked.map((g) => openLoop(GROUP_RATE, DURATION, async () => {
      const u = g.members[Math.floor(Math.random() * g.members.length)];
      await sendMessage(u, g.id, 'group', { members: g.members });
    })));
    return { sentMessages: sent.size, groupSizes: picked.map((g) => g.members.length).slice(0, 3) };
  });
}

async function pages() {
  sink = null;
  await measure('đọc: trang tin, tìm tin', async () => {
    await pool(users, 60, async (u) => {
      const all = [conversations.company, ...conversations.groups.filter((g) => g.members.includes(u)).map((g) => g.id)];
      for (let i = 0; i < 5; i++) {
        const conv = all[Math.floor(Math.random() * all.length)];
        await http(u, 'GET', `/conversations/${conv}/messages?limit=50`, undefined, 'GET messages (trang)');
      }
      await http(u, 'GET', `/conversations/${conversations.company}/messages/search?q=${encodeURIComponent('Tin cuộc chung số 99999')}`, undefined, 'GET search (cuộc chung ~100k tin, có kết quả)');
      await http(u, 'GET', `/conversations/${conversations.company}/messages/search?q=${encodeURIComponent('khongcokqnao')}`, undefined, 'GET search (cuộc chung, không khớp)');
    });
  });
}

async function mixed() {
  sink = newSink(REACT);
  const picked = conversations.groups.slice(0, GROUPS);
  await measure('hỗn hợp: cuộc chung 5/s + nhóm + typing + đọc trang', async () => {
    const stop = { v: false };
    const typing = (async () => {
      while (!stop.v) {
        const g = picked[Math.floor(Math.random() * picked.length)];
        const u = g.members[Math.floor(Math.random() * g.members.length)];
        u.socket?.emit('core-chat.typing', { conversationId: g.id });
        await sleep(50);
      }
    })();
    const readers = (async () => {
      while (!stop.v) {
        const u = users[Math.floor(Math.random() * users.length)];
        await http(u, 'GET', `/conversations/${conversations.company}/messages?limit=50`, undefined, 'GET messages (trang)');
        await sleep(20);
      }
    })();
    await Promise.all([
      openLoop(5, DURATION, async () => sendMessage(users[Math.floor(Math.random() * users.length)], conversations.company, 'company')),
      ...picked.map((g) => openLoop(GROUP_RATE, DURATION, async () => sendMessage(g.members[Math.floor(Math.random() * g.members.length)], g.id, 'group', { members: g.members }))),
    ]);
    stop.v = true;
    await Promise.all([typing, readers]);
    return { sentMessages: sent.size };
  });
}

// Chờ outbox và hàng đợi RabbitMQ cạn trước kịch bản kế tiếp (để số đo không dính đuôi kịch bản trước) và báo thời gian cạn.
async function settle(label) {
  const t = now();
  for (;;) {
    let backlog = 0;
    try {
      backlog = Number((await tenantPool.query(`SELECT count(*) FROM integration_schema.outbox_events WHERE published_at IS NULL`)).rows[0].count);
    } catch {
      /* bỏ qua */
    }
    let queued = 0;
    try {
      const { stdout } = await run('docker', ['exec', 'chatload-rabbitmq-1', 'rabbitmqctl', 'list_queues', 'name', 'messages', '--quiet', '--no-table-headers']);
      queued = stdout.split('\n').reduce((sum, line) => sum + (Number(line.trim().split(/\s+/)[1]) || 0), 0);
    } catch {
      /* bỏ qua */
    }
    if ((backlog === 0 && queued === 0) || now() - t > SETTLE_MAX_MS) {
      const sec = Math.round((now() - t) / 100) / 10;
      console.log(`[settle ${label}] outbox+hàng đợi cạn sau ${sec}s (còn ${backlog}/${queued})`);
      (results.settle ??= {})[label] = { seconds: sec, leftOutbox: backlog, leftQueued: queued };
      await sleep(1500);
      return;
    }
    await sleep(500);
  }
}

// ------------------------------------------------------------------ chạy
await prepare();
await settle('trước khi đo');
const todo = SCENARIO === 'all' ? ['storm', 'company', 'groups', 'pages', 'mixed'] : SCENARIO.split(',');
for (const name of todo) {
  if (name === 'storm') await storm();
  else if (name === 'company') for (const r of RATES) await company(r);
  else if (name === 'groups') await groups();
  else if (name === 'pages') await pages();
  else if (name === 'mixed') await mixed();
  await settle(name);
}
writeFileSync(OUT, JSON.stringify(results, null, 1));
console.log(`\nĐã ghi kết quả: ${OUT}`);
for (const u of users) u.socket?.disconnect();
await tenantPool.end();
process.exit(0);
