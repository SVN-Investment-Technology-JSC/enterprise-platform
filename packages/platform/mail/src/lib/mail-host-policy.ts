import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/** Danh sách máy chủ mail được phép dù nằm trong mạng riêng (dev, mail nội bộ): tên máy, `*.đuôi`, IP hoặc CIDR, cách nhau dấu phẩy. */
export const MAIL_ALLOWED_HOSTS_ENV = 'MAIL_ALLOWED_HOSTS';

const PRIVATE_V4: readonly [string, number][] = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
const PRIVATE_V6: readonly [string, number][] = [
  ['::', 128],
  ['::1', 128],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
];

interface AllowEntry {
  readonly host?: string;
  readonly suffix?: string;
  readonly network?: BlockList;
}

function familyOf(address: string): 'ipv4' | 'ipv6' {
  return isIP(address) === 6 ? 'ipv6' : 'ipv4';
}

function parseAllowList(raw: string | undefined): AllowEntry[] {
  return (raw ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .map((item): AllowEntry => {
      const [address, prefix] = item.split('/');
      const family = address ? isIP(address) : 0;
      if (family) {
        const network = new BlockList();
        network.addSubnet(address!, prefix === undefined ? (family === 4 ? 32 : 128) : Number(prefix), family === 4 ? 'ipv4' : 'ipv6');
        return { network };
      }
      if (item.startsWith('*.')) return { suffix: item.slice(1) };
      return { host: item };
    });
}

export class MailHostBlocked extends Error {}

/**
 * Máy chủ ERP kết nối tới máy chủ mail do quản trị tenant nhập: không chặn thì có thể dò dịch vụ nội bộ của nền tảng (SSRF).
 * Chặn IP và tên máy trỏ vào mạng riêng, loopback, link-local, CGNAT. Quản trị nền tảng muốn cho phép một máy nội bộ thì
 * đặt `MAIL_ALLOWED_HOSTS`.
 *
 * `resolve` trả về địa chỉ IP đã kiểm để kết nối thẳng vào IP đó (chống DNS đổi đáp án giữa lúc kiểm và lúc nối);
 * chứng chỉ TLS vẫn kiểm theo tên máy chủ gốc (servername).
 */
export class MailHostPolicy {
  private readonly allow: AllowEntry[];
  private readonly blocked = new BlockList();

  constructor(
    allowList: string | undefined = process.env[MAIL_ALLOWED_HOSTS_ENV],
    private readonly lookupAll: (host: string) => Promise<string[]> = async (host) =>
      (await lookup(host, { all: true })).map((entry) => entry.address),
  ) {
    this.allow = parseAllowList(allowList);
    for (const [address, prefix] of PRIVATE_V4) this.blocked.addSubnet(address, prefix, 'ipv4');
    for (const [address, prefix] of PRIVATE_V6) this.blocked.addSubnet(address, prefix, 'ipv6');
  }

  private allowed(host: string): boolean {
    return this.allow.some((entry) =>
      entry.network ? isIP(host) !== 0 && entry.network.check(host, familyOf(host)) : entry.suffix ? host.endsWith(entry.suffix) : entry.host === host,
    );
  }

  /** Địa chỉ IP để kết nối tới `host`; ném `MailHostBlocked` (thông báo tiếng Việt) khi không được phép. */
  async resolve(host: string): Promise<string> {
    const name = host.trim().toLowerCase();
    if (isIP(name)) {
      if (!this.allowed(name) && this.blocked.check(name, familyOf(name))) {
        throw new MailHostBlocked(`Địa chỉ ${name} thuộc mạng nội bộ; cần quản trị nền tảng cho phép (${MAIL_ALLOWED_HOSTS_ENV}).`);
      }
      return name;
    }
    if (!this.allowed(name) && (!name.includes('.') || name === 'localhost' || /\.(local|internal|localhost)$/.test(name))) {
      throw new MailHostBlocked(`Tên máy ${name} là tên nội bộ; nhập tên miền đầy đủ của máy chủ mail.`);
    }
    let addresses: string[];
    try {
      addresses = await this.lookupAll(name);
    } catch {
      throw new MailHostBlocked(`Không phân giải được tên miền ${name}. Kiểm tra lại máy chủ mail.`);
    }
    if (addresses.length === 0) throw new MailHostBlocked(`Không phân giải được tên miền ${name}. Kiểm tra lại máy chủ mail.`);
    if (!this.allowed(name) && addresses.some((address) => this.blocked.check(address, familyOf(address)))) {
      throw new MailHostBlocked(`Tên miền ${name} trỏ vào mạng nội bộ; cần quản trị nền tảng cho phép (${MAIL_ALLOWED_HOSTS_ENV}).`);
    }
    return addresses[0]!;
  }
}

/** Tên cho SNI/kiểm chứng chỉ: không đặt khi là địa chỉ IP (RFC 6066 cấm). */
export function sniName(servername: string | undefined): string | undefined {
  return servername && isIP(servername) === 0 ? servername : undefined;
}
