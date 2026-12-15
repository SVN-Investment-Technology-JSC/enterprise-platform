import type { ImapFlow } from 'imapflow';
import type { MailRule, MailRulesRunResult } from '@enterprise-platform/contracts-mail';
import { addressList, hasRealAttachment, type MimeNode } from './mail-parse.js';
import { inFolder, listFoldersLight } from './mail-imap.js';
import { resolveRuleActions, type RuleSubject } from './mail-rules-engine.js';

const ROLE_TARGETS = new Set(['junk', 'archive', 'trash', 'sent', 'drafts']);

/**
 * Áp luật của một hộp thư lên các thư trong một thư mục (tối đa 500 thư mới nhất, hoặc chỉ thư có UID ≥ `minUid`).
 * Chỉ đọc phần đầu thư (người gửi, người nhận, chủ đề, cấu trúc), không tải nội dung. Hành động đánh dấu làm trước, chuyển thư mục làm sau cùng.
 */
export async function applyRules(client: ImapFlow, rules: readonly MailRule[], input: { folder: string; minUid?: number; limit?: number }): Promise<MailRulesRunResult> {
  const active = rules.filter((rule) => rule.enabled);
  if (!active.length) return { checked: 0, matched: 0 };
  return inFolder(client, input.folder, async () => {
    const found = ((await client.search(input.minUid ? { uid: `${input.minUid}:*` } : { all: true }, { uid: true })) || []) as number[];
    const uids = found.filter((uid) => uid >= (input.minUid ?? 0)).sort((a, b) => b - a).slice(0, input.limit ?? 500);
    if (!uids.length) return { checked: 0, matched: 0 };
    const messages = await client.fetchAll(uids.join(','), { uid: true, flags: true, envelope: true, bodyStructure: true }, { uid: true });
    const folders = await listFoldersLight(client);
    const moves = new Map<string, number[]>();
    const categories = new Map<number, number[]>();
    const seen: number[] = [];
    const flagged: number[] = [];
    let matched = 0;
    for (const message of messages) {
      const subject: RuleSubject = {
        from: addressList(message.envelope?.from).map((a) => `${a.name} <${a.address}>`).join(', '),
        to: addressList([...(message.envelope?.to ?? []), ...(message.envelope?.cc ?? [])]).map((a) => `${a.name} <${a.address}>`).join(', '),
        subject: message.envelope?.subject ?? '',
        hasAttachment: hasRealAttachment(message.bodyStructure as MimeNode | undefined),
      };
      const actions = resolveRuleActions(active, subject);
      if (!actions) continue;
      matched += 1;
      const flags = message.flags ?? new Set<string>();
      if (actions.markRead && !flags.has('\\Seen')) seen.push(message.uid);
      if (actions.flag && !flags.has('\\Flagged')) flagged.push(message.uid);
      if (actions.category) categories.set(actions.category, [...(categories.get(actions.category) ?? []), message.uid]);
      const target = actions.delete ? 'trash' : actions.moveTo;
      if (target) {
        const path = ROLE_TARGETS.has(target) ? folders.find((folder) => folder.role === target)?.path : folders.find((folder) => folder.path === target)?.path;
        if (path && path !== input.folder) moves.set(path, [...(moves.get(path) ?? []), message.uid]);
      }
    }
    if (seen.length) await client.messageFlagsAdd(seen.join(','), ['\\Seen'], { uid: true });
    if (flagged.length) await client.messageFlagsAdd(flagged.join(','), ['\\Flagged'], { uid: true });
    for (const [category, list] of categories) await client.messageFlagsAdd(list.join(','), [`$label${category}`], { uid: true });
    for (const [path, list] of moves) await client.messageMove(list.join(','), path, { uid: true });
    return { checked: messages.length, matched };
  });
}
