/** @jest-environment jsdom */
import { render, waitFor } from '@testing-library/react';
import { loadRelatedProjects } from '../workspace-api';
import { StartInstanceForm } from './start-instance-form';

jest.mock('@enterprise-platform/shared-ui/date-picker', () => {
  const { createElement } = jest.requireActual<typeof import('react')>('react');
  return {
    DatePickerInput: ({ value, onChange }: { value?: string; onChange?: (value: string) => void }) =>
      createElement('input', {
        type: 'date',
        value: value ?? '',
        onChange: (event: { target: { value: string } }) => onChange?.(event.target.value),
      }),
  };
});

jest.mock('../workspace-api', () => ({
  ...jest.requireActual('../workspace-api'),
  loadRelatedProjects: jest.fn(async () => []),
  loadProjectPeople: jest.fn(async () => []),
  loadProjectWorkItems: jest.fn(async () => []),
}));

const definitions = [
  {
    id: 'def-1',
    code: 'MVT',
    name: 'Mua vật tư',
    status: 'published',
    kind: 'process',
    versionNumber: 1,
    steps: [],
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
  },
];

describe('form tạo đơn Quy trình: danh sách dự án', () => {
  it('nạp lại mỗi lần mở form, không chỉ một lần lúc vào trang', async () => {
    const load = loadRelatedProjects as jest.Mock;
    load.mockClear();
    const props = { onClose: jest.fn(), definitions: definitions as never, onStart: jest.fn() };
    const { rerender } = render(<StartInstanceForm open {...props} />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));

    rerender(<StartInstanceForm open={false} {...props} />);
    rerender(<StartInstanceForm open {...props} />);
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });
});
