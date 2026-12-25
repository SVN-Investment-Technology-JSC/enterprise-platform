import { projectProposalSystemPrompt } from './project-proposal.prompt.js';

describe('projectProposalSystemPrompt', () => {
  it('thay tên doanh nghiệp ở mọi chỗ trong quy tắc', () => {
    const prompt = projectProposalSystemPrompt(['CÔNG TY CỔ PHẦN SAVINA']);
    expect(prompt).not.toContain('{{OWN_COMPANY}}');
    expect(prompt.match(/CÔNG TY CỔ PHẦN SAVINA/g)).toHaveLength(2);
  });

  it('không cấu hình thì dùng cách nói chung', () => {
    const prompt = projectProposalSystemPrompt();
    expect(prompt).not.toContain('{{OWN_COMPANY}}');
    expect(prompt).toContain('doanh nghiệp đang lập dự án');
  });

  it('có các quy tắc chỉnh sau MT-01 (P1–P4, N1)', () => {
    const prompt = projectProposalSystemPrompt();
    expect(prompt).toContain('phải đứng TRƯỚC mốc đó');
    expect(prompt).toContain('khi đã ghi cụ thể thì PHẢI điền');
    expect(prompt).toContain('đăng ký cắt điện');
    expect(prompt).toContain('không viết "Giai đoạn 1:"');
    expect(prompt).toContain('"Giá trị: đã ẩn"');
    expect(prompt).toContain('cấp 1 CHỈ gồm giai đoạn');
  });
});
