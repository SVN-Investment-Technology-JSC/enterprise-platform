import { appLinksFromEnv, appStoreId } from '@enterprise-platform/contracts-connect';
import type { Metadata } from 'next';
import { headers } from 'next/headers';

/**
 * Trang mời (link cá nhân, QR công ty, link nhóm) trên iPhone: thanh "Mở trong app" của Safari (Smart App Banner) mở app SVN ERP ĐÚNG lời mời này
 * (`app-argument` là chính link mời); máy chưa cài app thì thanh dẫn tới App Store. Không đổi gì trên Android hay máy tính.
 */
export async function inviteMetadata(path: string): Promise<Metadata> {
  const appId = appStoreId(appLinksFromEnv().iosUrl);
  if (!appId) return {};
  const list = await headers();
  const host = (list.get('x-forwarded-host') ?? list.get('host') ?? '').split(',')[0].trim();
  if (!/^[a-z0-9.-]+(:\d+)?$/i.test(host)) return { itunes: { appId } };
  const proto = (list.get('x-forwarded-proto') ?? 'https').split(',')[0].trim() === 'http' ? 'http' : 'https';
  return { itunes: { appId, appArgument: `${proto}://${host}${path}` } };
}
