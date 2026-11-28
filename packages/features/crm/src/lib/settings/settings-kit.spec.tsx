/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { ActiveSwitch, SettingsGuardProvider, useSettingsDirty, useSettingsGuard } from './settings-kit';

jest.mock('../components/crm-ui', () => ({
  CrmDialog: ({ title, cancelLabel, submitLabel, onClose, onSubmit }: { title: string; cancelLabel: string; submitLabel: string; onClose: () => void; onSubmit: () => void }) => (
    <div role="dialog" aria-label={title}>
      <button type="button" onClick={onClose}>
        {cancelLabel}
      </button>
      <button type="button" onClick={onSubmit}>
        {submitLabel}
      </button>
    </div>
  ),
}));

function Editor() {
  const [text, setText] = useState('');
  useSettingsDirty(text !== '');
  return <input aria-label="Ô sửa" value={text} onChange={(event) => setText(event.target.value)} />;
}

function Page({ onLeave }: { onLeave: () => void }) {
  const guard = useSettingsGuard();
  return (
    <>
      <Editor />
      <button type="button" onClick={() => guard(onLeave)}>
        Sang mục khác
      </button>
    </>
  );
}

describe('Chặn rời mục cấu hình khi còn thay đổi chưa lưu', () => {
  it('chưa sửa thì chuyển ngay; đã sửa thì hỏi, Ở lại không chuyển, Rời thì chuyển', () => {
    const onLeave = jest.fn();
    render(
      <SettingsGuardProvider>
        <Page onLeave={onLeave} />
      </SettingsGuardProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Sang mục khác' }));
    expect(onLeave).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText('Ô sửa'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sang mục khác' }));
    expect(screen.getByRole('dialog', { name: 'Rời mục này?' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ở lại' }));
    expect(onLeave).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Sang mục khác' }));
    fireEvent.click(screen.getByRole('button', { name: 'Rời và bỏ thay đổi' }));
    expect(onLeave).toHaveBeenCalledTimes(2);
  });
});

describe('Công tắc trong dòng', () => {
  it('có vai trò switch, chữ trạng thái, bấm thì báo giá trị mới', () => {
    const onChange = jest.fn();
    render(<ActiveSwitch checked label="Dùng mẫu A" onChange={onChange} />);
    const toggle = screen.getByRole('switch', { name: 'Dùng mẫu A' });
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('Đang dùng')).toBeTruthy();
    fireEvent.click(toggle);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('không có onChange (chỉ xem) thì khoá', () => {
    render(<ActiveSwitch checked={false} label="Dùng mẫu B" />);
    expect((screen.getByRole('switch', { name: 'Dùng mẫu B' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Đã tắt')).toBeTruthy();
  });
});
