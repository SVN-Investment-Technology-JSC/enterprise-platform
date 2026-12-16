import type { MailRule, MailRuleActions, MailRuleConditions } from '@enterprise-platform/contracts-mail';

/** Phần của một thư mà luật cần để so khớp (lấy từ envelope và cấu trúc, không cần tải nội dung). */
export interface RuleSubject {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly hasAttachment: boolean;
}

const has = (haystack: string, needle: string): boolean => haystack.toLowerCase().includes(needle.trim().toLowerCase());

/** Mọi điều kiện đã nêu phải đúng; luật không có điều kiện nào thì không khớp gì (tránh vô tình áp cho mọi thư). */
export function ruleMatches(conditions: MailRuleConditions, subject: RuleSubject): boolean {
  const keys = [conditions.from?.trim(), conditions.to?.trim(), conditions.subject?.trim()].filter(Boolean).length + (conditions.hasAttachment === undefined ? 0 : 1);
  if (keys === 0) return false;
  if (conditions.from?.trim() && !has(subject.from, conditions.from)) return false;
  if (conditions.to?.trim() && !has(subject.to, conditions.to)) return false;
  if (conditions.subject?.trim() && !has(subject.subject, conditions.subject)) return false;
  if (conditions.hasAttachment !== undefined && conditions.hasAttachment !== subject.hasAttachment) return false;
  return true;
}

/** Gộp hành động của các luật khớp theo thứ tự; luật có `stopProcessing` thì dừng sau nó. Hành động đến sau đè hành động đến trước. */
export function resolveRuleActions(rules: readonly MailRule[], subject: RuleSubject): MailRuleActions | null {
  let merged: { -readonly [K in keyof MailRuleActions]: MailRuleActions[K] } | null = null;
  for (const rule of [...rules].sort((a, b) => a.sortOrder - b.sortOrder)) {
    if (!rule.enabled || !ruleMatches(rule.conditions, subject)) continue;
    merged = { ...(merged ?? {}), ...rule.actions };
    if (rule.stopProcessing) break;
  }
  return merged;
}

/** Kiểm tra luật gửi lên: có điều kiện, có hành động, danh mục 1..6, độ dài hợp lý. Trả câu lỗi tiếng Việt. */
export function ruleProblem(conditions: MailRuleConditions, actions: MailRuleActions): string | undefined {
  const hasCondition = !!(conditions.from?.trim() || conditions.to?.trim() || conditions.subject?.trim() || conditions.hasAttachment !== undefined);
  if (!hasCondition) return 'Luật cần ít nhất một điều kiện (từ, đến, chủ đề hoặc có đính kèm).';
  for (const value of [conditions.from, conditions.to, conditions.subject]) if ((value ?? '').length > 200) return 'Điều kiện tối đa 200 ký tự.';
  const hasAction = !!(actions.moveTo || actions.category || actions.markRead || actions.flag || actions.delete);
  if (!hasAction) return 'Luật cần ít nhất một hành động.';
  if (actions.category !== undefined && (!Number.isInteger(actions.category) || actions.category < 1 || actions.category > 6)) return 'Danh mục không hợp lệ.';
  if (actions.moveTo !== undefined && (actions.moveTo.length === 0 || actions.moveTo.length > 500)) return 'Thư mục đích không hợp lệ.';
  if (actions.delete && actions.moveTo) return 'Chọn chuyển thư mục hoặc xoá, không chọn cả hai.';
  return undefined;
}
