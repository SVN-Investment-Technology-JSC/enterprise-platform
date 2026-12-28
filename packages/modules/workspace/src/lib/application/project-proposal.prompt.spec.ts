import { projectProposalSchema, projectProposalSystemPrompt } from './project-proposal.prompt.js';

describe('projectProposalSystemPrompt', () => {
  it('thay tên doanh nghiệp ở mọi chỗ trong quy tắc', () => {
    const prompt = projectProposalSystemPrompt({ ownCompanies: ['CÔNG TY CỔ PHẦN SAVINA'] });
    expect(prompt).not.toContain('{{');
    expect(prompt.match(/CÔNG TY CỔ PHẦN SAVINA/g)).toHaveLength(3);
  });

  it('không cấu hình thì dùng cách nói chung và số mục mặc định', () => {
    const prompt = projectProposalSystemPrompt();
    expect(prompt).not.toContain('{{');
    expect(prompt).toContain('doanh nghiệp đang lập dự án');
    expect(prompt).toContain('không quá 25 mục');
    expect(prompt).not.toContain('project.projectGroup');
    expect(prompt).not.toContain('Hướng dẫn thêm');
  });

  it('đưa cài đặt vào prompt: số mục, danh mục nhóm dự án, hướng dẫn thêm', () => {
    const prompt = projectProposalSystemPrompt({
      maxItems: 40,
      projectGroups: ['Bán hàng ngoài EVN', 'Dịch vụ Thí nghiệm'],
      extraInstructions: 'Ghi rõ tên trạm.',
    });
    expect(prompt).toContain('không quá 40 mục');
    expect(prompt).toContain('trong danh sách: Bán hàng ngoài EVN; Dịch vụ Thí nghiệm.');
    expect(prompt.endsWith('Ghi rõ tên trạm.')).toBe(true);
  });

  it('chia 3 phần và giữ các quy tắc chỉnh sau MT-01 (P1–P4, N1)', () => {
    const prompt = projectProposalSystemPrompt();
    expect(prompt).toContain('"signing"');
    expect(prompt).toContain('"execution"');
    expect(prompt).toContain('"payment"');
    expect(prompt).toContain('gom thành một công việc');
    expect(prompt).toContain('"execution" không chứa việc về tiền');
    expect(prompt).toContain('thanh toán 70% trước khi giao hàng');
    expect(prompt).toContain('Không viết chung chung');
    expect(prompt).toContain('phải đứng TRƯỚC mốc đó');
    expect(prompt).toContain('khi đã ghi cụ thể thì PHẢI điền');
    expect(prompt).toContain('đăng ký cắt điện');
    expect(prompt).toContain('không viết "Giai đoạn 1:"');
    expect(prompt).toContain('"Giá trị: đã ẩn"');
  });
});

describe('projectProposalSchema', () => {
  it('3 phần bắt buộc; có danh mục thì nhóm dự án là enum', () => {
    const schema = projectProposalSchema(['Bán hàng']) as {
      required: string[];
      properties: { project: { properties: Record<string, { enum?: string[] }> } };
    };
    expect(schema.required).toEqual(['project', 'contract', 'signing', 'execution', 'payment', 'warnings']);
    expect(schema.properties.project.properties['projectGroup']?.enum).toEqual(['Bán hàng']);
    const plain = projectProposalSchema() as typeof schema;
    expect(plain.properties.project.properties['projectGroup']).toBeUndefined();
  });
});
