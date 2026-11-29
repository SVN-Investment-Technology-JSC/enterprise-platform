import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import type { WorkItem } from '@enterprise-platform/contracts-workspace';
import { MentionOption } from './mention-option';
import { WorkItemDialog } from './work-item-dialog';

jest.mock('../workspace-api', () => ({
  loadDirectory: jest.fn().mockResolvedValue({
    people: [
      {
        userId: 'u-cuong',
        displayName: 'Nguyễn Vũ Bảo Cường',
        unitNames: ['Phòng Kỹ thuật'],
        positionName: 'Chuyên viên',
      },
    ],
    degraded: false,
  }),
}));

/**
 * jsdom không tính bố cục, nên các ràng buộc "hộp vừa khung hình, ô nhập ghim đáy" được kiểm trên chính luật CSS:
 * mỗi luật phải có đủ chuỗi flex / min-height / overflow thì trình duyệt mới cho vùng tin co giãn và cuộn bên trong.
 */
const SCSS = readFileSync(join(__dirname, '..', 'workspace.module.scss'), 'utf8');

/** Thân của luật `.selector { ... }` ở cấp ngoài cùng, đứng riêng một selector. */
function rule(selector: string): string {
  const head = new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\{`, 'g');
  // Lấy luật đứng riêng (cuối cùng ở cấp ngoài cùng), không phải luật chung nhiều selector.
  const match = [...SCSS.matchAll(head)].pop();
  if (!match) throw new Error(`Không thấy luật ${selector}`);
  let depth = 1;
  let index = match.index + match[0].length;
  const start = index;
  while (depth > 0 && index < SCSS.length) {
    const char = SCSS[index++];
    if (char === '{') depth += 1;
    if (char === '}') depth -= 1;
  }
  return SCSS.slice(start, index - 1);
}

/** Phần khai báo trực tiếp của luật, bỏ các khối lồng. */
function own(selector: string): string {
  let body = rule(selector);
  let previous = '';
  while (previous !== body) {
    previous = body;
    body = body.replace(/\{[^{}]*\}/g, '');
  }
  return body;
}

const ITEM = { id: 'w1', code: 'CV005', title: 'Việc thử' } as WorkItem;

describe('hộp Chi tiết công việc vừa một khung hình', () => {
  afterEach(cleanup);

  it('lớp phủ cao đúng khung nhìn thật và hộp không vượt quá nó', () => {
    expect(own('.itemOverlay')).toMatch(/height:\s*100dvh/);
    expect(own('.itemDialog')).toMatch(/max-height:\s*100%/);
    expect(own('.itemDialog')).toMatch(/overflow:\s*hidden/);
  });

  it('thân hộp không cuộn ở màn rộng; cột chính cắt, cột phải tự cuộn', () => {
    expect(own('.itemDialogBody')).toMatch(/overflow:\s*hidden/);
    expect(own('.itemDialogBody')).toMatch(/min-height:\s*0/);
    expect(own('.itemDialogMain')).toMatch(/overflow:\s*hidden/);
    expect(own('.itemDialogAside')).toMatch(/overflow-y:\s*auto/);
  });

  it('khối đầu co lại và tự cuộn khi thiếu chỗ', () => {
    const top = own('.itemDialogTop');
    expect(top).toMatch(/flex:\s*0 1 auto/);
    expect(top).toMatch(/overflow-y:\s*auto/);
  });

  it('thẻ tab giữ phần còn lại; nội dung tab cuộn trong tab', () => {
    expect(own('.itemTabs')).toMatch(/flex:\s*1 0 45%/);
    expect(own('.itemTabs')).toMatch(/min-height:\s*16rem/);
    expect(own('.itemTabs')).toMatch(/overflow:\s*hidden/);
    const body = own('.itemTabBody');
    expect(body).toMatch(/flex:\s*1 1 0/);
    expect(body).toMatch(/min-height:\s*0/);
    expect(body).toMatch(/overflow-y:\s*auto/);
  });

  it('tab Trao đổi: khung lấp đầy tab, vùng tin cuộn bên trong, ô nhập không bị ép co', () => {
    expect(own('.itemTabBodyChat')).toMatch(/display:\s*flex/);
    expect(own('.itemTabBodyChat')).toMatch(/overflow:\s*hidden/);
    const chat = own('.chatInline');
    expect(chat).toMatch(/display:\s*flex/);
    expect(chat).toMatch(/flex-direction:\s*column/);
    expect(chat).toMatch(/flex:\s*1 1 0/);
    expect(chat).toMatch(/min-height:\s*0/);
    expect(chat).not.toMatch(/(^|[^-])height:\s*clamp/);
    const nested = rule('.chatInline');
    expect(nested).toMatch(/\.drawerBody\s*\{[^}]*flex:\s*1 1 0[^}]*\}/);
    expect(nested).toMatch(/\.drawerFoot\s*\{[^}]*flex:\s*none[^}]*\}/);
  });

  it('một cột (<=1000px): cột chính cao đúng khung nhìn thân hộp, lịch sử hoạt động xếp dưới', () => {
    const narrow = SCSS.slice(SCSS.indexOf('@media (width <=1000px) {\n  /*\n   * Một cột'));
    expect(narrow).toMatch(/grid-template-rows:\s*100% auto/);
    expect(narrow).toMatch(/overflow-y:\s*auto/);
  });

  it('dựng đúng cấu trúc: cột chính chứa nội dung, cột phụ chứa lịch sử', () => {
    render(
      <WorkItemDialog
        item={ITEM}
        heading="Chi tiết công việc · CV005"
        escapeBlocked={false}
        onClose={jest.fn()}
        aside={<p>lịch sử</p>}
      >
        <p>nội dung chính</p>
      </WorkItemDialog>,
    );
    const dialog = screen.getByRole('dialog');
    expect(dialog.querySelector('.itemDialogMain')?.textContent).toContain('nội dung chính');
    expect(dialog.querySelector('aside.itemDialogAside')?.textContent).toContain('lịch sử');
  });
});

describe('MentionOption (gợi ý @)', () => {
  afterEach(cleanup);

  it('hiện họ tên đầy đủ có dấu kèm chức danh và đơn vị', async () => {
    render(<MentionOption userId="u-cuong" handle="Nguyễn Vũ Bảo Cường" />);
    await waitFor(() => expect(screen.getByText('Nguyễn Vũ Bảo Cường')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Chuyên viên · Phòng Kỹ thuật')).toBeTruthy());
  });

  it('người trùng tên: hiện chữ sẽ được chèn (có đuôi phân biệt)', async () => {
    render(<MentionOption userId="u-cuong" handle="Nguyễn Vũ Bảo Cường (Phòng Kỹ thuật)" />);
    await waitFor(() =>
      expect(screen.getByText('@Nguyễn Vũ Bảo Cường (Phòng Kỹ thuật)')).toBeTruthy(),
    );
  });
});

