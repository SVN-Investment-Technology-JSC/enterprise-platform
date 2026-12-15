import type { MailRule } from '@enterprise-platform/contracts-mail';
import { resolveRuleActions, ruleMatches, ruleProblem } from './mail-rules-engine.js';

const subject = { from: 'Trần Bình <binh@kh.vn>', to: 'an@congty.vn', subject: 'Báo giá tháng 12', hasAttachment: true };
const rule = (over: Partial<MailRule>): MailRule => ({ id: 'r', accountId: 'a', name: 'r', enabled: true, conditions: {}, actions: {}, stopProcessing: false, sortOrder: 0, ...over });

describe('luật thư', () => {
  it('khớp theo từ/đến/chủ đề/đính kèm, không phân biệt hoa thường, mọi điều kiện cùng đúng', () => {
    expect(ruleMatches({ from: 'BINH@kh.vn' }, subject)).toBe(true);
    expect(ruleMatches({ subject: 'báo giá', hasAttachment: true }, subject)).toBe(true);
    expect(ruleMatches({ subject: 'báo giá', hasAttachment: false }, subject)).toBe(false);
    expect(ruleMatches({ from: 'khac@x.vn' }, subject)).toBe(false);
    expect(ruleMatches({ to: 'an@' }, subject)).toBe(true);
  });

  it('luật không điều kiện không khớp gì', () => {
    expect(ruleMatches({}, subject)).toBe(false);
    expect(ruleMatches({ from: '  ' }, subject)).toBe(false);
  });

  it('gộp hành động theo thứ tự, bỏ luật tắt, dừng khi stopProcessing', () => {
    const rules = [
      rule({ id: '1', sortOrder: 2, conditions: { from: 'kh.vn' }, actions: { category: 2, markRead: true } }),
      rule({ id: '2', sortOrder: 1, conditions: { subject: 'báo giá' }, actions: { moveTo: 'Khach' }, stopProcessing: true }),
      rule({ id: '3', sortOrder: 0, enabled: false, conditions: { from: 'kh.vn' }, actions: { delete: true } }),
    ];
    expect(resolveRuleActions(rules, subject)).toEqual({ moveTo: 'Khach' });
    expect(resolveRuleActions([rules[0]!], subject)).toEqual({ category: 2, markRead: true });
    expect(resolveRuleActions([rule({ conditions: { from: 'zzz' }, actions: { flag: true } })], subject)).toBeNull();
  });

  it('kiểm luật gửi lên', () => {
    expect(ruleProblem({}, { flag: true })).toContain('điều kiện');
    expect(ruleProblem({ from: 'a' }, {})).toContain('hành động');
    expect(ruleProblem({ from: 'a' }, { category: 9 })).toContain('Danh mục');
    expect(ruleProblem({ from: 'a' }, { delete: true, moveTo: 'X' })).toContain('hoặc');
    expect(ruleProblem({ from: 'a' }, { moveTo: 'junk' })).toBeUndefined();
  });
});
