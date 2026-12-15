import { Readable } from 'node:stream';
import type {
  NasCredentials,
  NasDirectorySnapshot,
  NasFileStream,
  NasGateway,
  NasListedEntry,
} from '../application/nas-gateway.port.js';
import {
  SharedNasConflictError,
  SharedNasNotFoundError,
  SharedNasUnavailableError,
  SharedValidationError,
} from '../domain/shared.error.js';
import type { DevFakeNasEntry } from './dev-fake-nas-fixture.js';

/** Tệp gửi lên NAS giả lập nằm hết trong bộ nhớ: chặn tệp lớn để máy dev không bị đầy RAM. */
const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;

const MIME: Readonly<Record<string, string>> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  txt: 'text/plain; charset=utf-8',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

interface FakeNode {
  name: string;
  readonly isDir: boolean;
  mtime: Date;
  data: Buffer;
  readonly children: Map<string, FakeNode>;
}

/** Khoá so khớp tên: NAS Synology không phân biệt hoa thường, và tên tiếng Việt có thể ở dạng NFC hay NFD. */
function keyOf(name: string): string {
  return name.normalize('NFC').toLowerCase();
}

function invalidPath(): SharedValidationError {
  return new SharedValidationError('Tên tệp hoặc đường dẫn không hợp lệ trên NAS.');
}

function checkName(name: string): string {
  const clean = name.normalize('NFC');
  if (!clean || clean === '.' || clean === '..' || /[/\\\0]/.test(clean) || clean.length > 255) throw invalidPath();
  return clean;
}

function segments(fullPath: string): string[] {
  const parts = fullPath.split('/').filter((part) => part !== '');
  for (const part of parts) {
    if (part === '.' || part === '..' || part.includes('\\') || part.includes('\0')) throw invalidPath();
  }
  return parts;
}

function newDir(name: string, mtime: Date): FakeNode {
  return { name, isDir: true, mtime, data: Buffer.alloc(0), children: new Map() };
}

function matcher(pattern: string): (name: string) => boolean {
  const needle = pattern.normalize('NFC').toLowerCase();
  if (!/[*?]/.test(needle)) return (name) => keyOf(name).includes(needle);
  const source = needle.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  const regex = new RegExp(`^${source}$`, 'u');
  return (name) => regex.test(keyOf(name));
}

/**
 * Kho NAS giả lập, chỉ để phát triển cục bộ: cài đúng `NasGateway` trên một cây thư mục
 * trong bộ nhớ, bỏ qua địa chỉ và tài khoản đăng nhập. Thay đổi (tải lên, đổi tên, xoá…)
 * chỉ nằm trong bộ nhớ, khởi động lại là về dữ liệu mẫu. KHÔNG BAO GIỜ bật ở production
 * (xem `devFakeNasEnabled`).
 *
 * Giống DSM ở chỗ: không phân biệt hoa thường; liệt kê trả cả `@eaDir`; đường dẫn
 * `..` bị từ chối; lỗi là lỗi `SharedError` với câu tiếng Việt như `SynologyGateway`.
 */
export class DevFakeNasGateway implements NasGateway {
  private readonly root = newDir('', new Date());

  /** `entries`: đường dẫn "SHARE/a/b.pdf"; thư mục cha tự dựng nếu thiếu. */
  constructor(entries: readonly DevFakeNasEntry[] = []) {
    for (const entry of entries) this.put(segments(entry.path), entry.data, entry.mtime);
  }

  private put(parts: string[], data: Buffer | undefined, mtime: Date): void {
    let node = this.root;
    parts.forEach((part, index) => {
      const key = keyOf(part);
      const last = index === parts.length - 1;
      let child = node.children.get(key);
      if (!child) {
        child =
          last && data
            ? { name: part.normalize('NFC'), isDir: false, mtime, data, children: new Map() }
            : newDir(part.normalize('NFC'), mtime);
        node.children.set(key, child);
      }
      if (last && !data) child.mtime = mtime;
      node = child;
    });
  }

  /* --------------------------------------------------------------- tra cứu */

  private find(fullPath: string): FakeNode | undefined {
    let node = this.root;
    for (const part of segments(fullPath)) {
      const child = node.children.get(keyOf(part));
      if (!child || !node.isDir) return undefined;
      node = child;
    }
    return node;
  }

  private require(fullPath: string): FakeNode {
    const node = this.find(fullPath);
    if (!node) throw new SharedNasNotFoundError();
    return node;
  }

  private requireDir(fullPath: string): FakeNode {
    const node = this.require(fullPath);
    if (!node.isDir) throw new SharedNasNotFoundError();
    return node;
  }

  private static entry(node: FakeNode, path: string): NasListedEntry {
    return {
      name: node.name,
      path,
      isDir: node.isDir,
      sizeBytes: node.isDir ? undefined : node.data.length,
      modifiedAt: node.mtime.toISOString(),
    };
  }

  private static canonical(fullPath: string): string {
    return `/${segments(fullPath).join('/')}`;
  }

  /* ----------------------------------------------------------------- cổng */

  async shares(_credentials: NasCredentials) {
    return [...this.root.children.values()].map((share) => ({ name: share.name }));
  }

  async directory(): Promise<NasDirectorySnapshot> {
    // Người dùng, nhóm, quyền là của NAS thật; bản giả không có, và ERP dev không được ghi đè bản trong DB.
    throw new SharedNasUnavailableError(
      'NAS giả lập (dev) không có tài khoản và quyền để đồng bộ; ERP dùng nguyên dữ liệu quyền đã có trong DB.',
      501,
    );
  }

  async list(_credentials: NasCredentials, fullPath: string, page: { offset: number; limit: number }) {
    const folder = this.requireDir(fullPath);
    const base = DevFakeNasGateway.canonical(fullPath);
    const sorted = [...folder.children.values()].sort(
      (a, b) => Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name, 'vi', { numeric: true, sensitivity: 'base' }),
    );
    const entries = sorted
      .slice(page.offset, page.offset + page.limit)
      .map((node) => DevFakeNasGateway.entry(node, base === '/' ? `/${node.name}` : `${base}/${node.name}`));
    return { entries, total: sorted.length };
  }

  async info(_credentials: NasCredentials, fullPath: string): Promise<NasListedEntry | undefined> {
    const node = this.find(fullPath);
    return node ? DevFakeNasGateway.entry(node, DevFakeNasGateway.canonical(fullPath)) : undefined;
  }

  async search(
    _credentials: NasCredentials,
    folderFullPath: string,
    pattern: string,
    options: { readonly limit: number; readonly timeoutMs?: number },
  ) {
    const start = this.requireDir(folderFullPath);
    const matches = matcher(pattern);
    const found: NasListedEntry[] = [];
    let complete = true;
    const walk = (folder: FakeNode, path: string): void => {
      for (const node of folder.children.values()) {
        if (!complete) return;
        const childPath = `${path}/${node.name}`;
        if (matches(node.name)) {
          if (found.length >= options.limit) {
            complete = false;
            return;
          }
          found.push(DevFakeNasGateway.entry(node, childPath));
        }
        if (node.isDir) walk(node, childPath);
      }
    };
    walk(start, DevFakeNasGateway.canonical(folderFullPath).replace(/^\/$/, ''));
    return { entries: found, complete };
  }

  async createFolder(_credentials: NasCredentials, parentFullPath: string, name: string): Promise<void> {
    const cleanName = checkName(name);
    if (segments(parentFullPath).length === 0) throw invalidPath();
    const parent = this.requireDir(parentFullPath);
    if (parent.children.has(keyOf(cleanName))) throw new SharedNasConflictError(`Đã có "${cleanName}" trong thư mục này.`);
    parent.children.set(keyOf(cleanName), newDir(cleanName, new Date()));
    parent.mtime = new Date();
  }

  async rename(_credentials: NasCredentials, fullPath: string, name: string): Promise<void> {
    const cleanName = checkName(name);
    const parts = segments(fullPath);
    if (parts.length < 2) throw invalidPath();
    const node = this.require(fullPath);
    const parent = this.requireDir(`/${parts.slice(0, -1).join('/')}`);
    const taken = parent.children.get(keyOf(cleanName));
    if (taken && taken !== node) throw new SharedNasConflictError();
    parent.children.delete(keyOf(node.name));
    node.name = cleanName;
    node.mtime = new Date();
    parent.children.set(keyOf(cleanName), node);
  }

  async remove(_credentials: NasCredentials, fullPath: string): Promise<void> {
    const parts = segments(fullPath);
    if (parts.length < 2) throw invalidPath();
    const node = this.require(fullPath);
    this.requireDir(`/${parts.slice(0, -1).join('/')}`).children.delete(keyOf(node.name));
  }

  async move(_credentials: NasCredentials, fullPaths: readonly string[], destinationFullPath: string): Promise<void> {
    const destination = this.requireDir(destinationFullPath);
    const destinationParts = segments(destinationFullPath);
    if (destinationParts.length === 0) throw invalidPath();
    // Kiểm hết trước khi chuyển để lỗi không để dở dang.
    const plan = fullPaths.map((fullPath) => {
      const parts = segments(fullPath);
      if (parts.length < 2) throw invalidPath();
      const node = this.require(fullPath);
      const inside = destinationParts.length >= parts.length && parts.every((part, index) => keyOf(part) === keyOf(destinationParts[index]!));
      if (inside) throw new SharedValidationError('Không chuyển được thư mục vào chính nó hoặc thư mục con của nó.');
      if (destination.children.has(keyOf(node.name))) throw new SharedNasConflictError(`Thư mục đích đã có "${node.name}".`);
      return { node, parent: this.requireDir(`/${parts.slice(0, -1).join('/')}`) };
    });
    for (const { node, parent } of plan) {
      parent.children.delete(keyOf(node.name));
      destination.children.set(keyOf(node.name), node);
    }
  }

  async download(
    _credentials: NasCredentials,
    fullPath: string,
    options: { range?: string; signal?: AbortSignal } = {},
  ): Promise<NasFileStream> {
    const node = this.require(fullPath);
    if (node.isDir) throw new SharedNasNotFoundError();
    const total = node.data.length;
    const extension = node.name.includes('.') ? node.name.split('.').pop()!.toLowerCase() : '';
    const contentType = MIME[extension] ?? 'application/octet-stream';
    const lastModified = node.mtime.toUTCString();
    const range = options.range?.match(/^bytes=(\d*)-(\d*)$/);
    if (!range || (range[1] === '' && range[2] === '')) {
      return { body: Readable.from([node.data]), partial: false, contentType, contentLength: total, lastModified };
    }
    let start: number;
    let end: number;
    if (range[1] === '') {
      const suffix = Number(range[2]);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number(range[1]);
      end = range[2] === '' ? total - 1 : Math.min(Number(range[2]), total - 1);
    }
    if (start >= total || start > end) throw new SharedValidationError('Đoạn tệp yêu cầu nằm ngoài độ dài tệp.');
    return {
      body: Readable.from([node.data.subarray(start, end + 1)]),
      partial: true,
      contentType,
      contentLength: end - start + 1,
      contentRange: `bytes ${start}-${end}/${total}`,
      lastModified,
    };
  }

  async upload(
    _credentials: NasCredentials,
    folderFullPath: string,
    fileName: string,
    body: Readable,
    sizeBytes: number,
    options: { overwrite?: boolean; signal?: AbortSignal } = {},
  ): Promise<void> {
    const cleanName = checkName(fileName);
    const parts = segments(folderFullPath);
    // Như DSM với `create_parents`: tạo thư mục cha còn thiếu, trừ chính thư mục chia sẻ.
    const share = parts[0] ? this.root.children.get(keyOf(parts[0])) : undefined;
    if (!share) throw new SharedNasNotFoundError();
    if (sizeBytes > MAX_UPLOAD_BYTES) throw new SharedNasUnavailableError('NAS giả lập (dev) chỉ nhận tệp tới 256 MB.', 507);
    const chunks: Buffer[] = [];
    let received = 0;
    for await (const chunk of body) {
      const piece = Buffer.from(chunk as Uint8Array);
      received += piece.length;
      if (received > sizeBytes) throw new SharedValidationError('Tệp gửi lên lớn hơn dung lượng đã khai.');
      chunks.push(piece);
    }
    options.signal?.throwIfAborted();
    let folder = share;
    for (const part of parts.slice(1)) {
      let next = folder.children.get(keyOf(part));
      if (!next) {
        next = newDir(part.normalize('NFC'), new Date());
        folder.children.set(keyOf(part), next);
      }
      if (!next.isDir) throw invalidPath();
      folder = next;
    }
    const existing = folder.children.get(keyOf(cleanName));
    if (existing && (!options.overwrite || existing.isDir)) {
      throw new SharedNasConflictError(`Đã có tệp "${cleanName}" trong thư mục này.`);
    }
    const now = new Date();
    folder.children.set(keyOf(cleanName), { name: cleanName, isDir: false, mtime: now, data: Buffer.concat(chunks), children: new Map() });
    folder.mtime = now;
  }
}
