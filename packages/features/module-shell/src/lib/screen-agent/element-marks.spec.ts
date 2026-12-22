import { readFileSync } from 'node:fs';
import { hideElementMarks } from './element-marks';

const marks = () => document.querySelectorAll<HTMLElement>('[id="playwright-highlight-container"]');

describe('hideElementMarks', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('đặt sẵn đúng một lớp ẩn, gọi lại không thêm lớp mới', () => {
    hideElementMarks();
    hideElementMarks();
    expect(marks()).toHaveLength(1);
    expect(marks()[0]?.style.display).toBe('none');
  });

  it('lớp thư viện đã tạo thì giấu chính nó', () => {
    document.body.innerHTML = '<div id="playwright-highlight-container"><div>3</div></div>';
    hideElementMarks();
    expect(marks()).toHaveLength(1);
    expect(marks()[0]?.style.display).toBe('none');
    expect(marks()[0]?.childElementCount).toBe(1);
  });

  it('page-agent còn dùng lại lớp theo mã này; nâng cấp thư viện mà đổi thì số và khung sẽ hiện lại', () => {
    const source = readFileSync(require.resolve('@page-agent/page-controller'), 'utf8');
    expect(source).toContain('HIGHLIGHT_CONTAINER_ID = "playwright-highlight-container"');
    expect(source).toContain('document.getElementById(HIGHLIGHT_CONTAINER_ID)');
  });
});
