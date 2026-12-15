/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react';
import type {
  ProcedureAttributeDefinition,
  ProcedureDefinition,
  ProcedureStepDefinition,
} from '@enterprise-platform/contracts-procedure-engine';
import { StepConfigDialog } from './step-config-dialog';
import { buildLinkedOptions, initialLinkedOptionsDraft, linkedOptionsDraftError, linkedPreview } from './linked-options-model';

const attr = (code: string, name: string, type: ProcedureAttributeDefinition['type']): ProcedureAttributeDefinition => ({
  id: code,
  code,
  name,
  type,
  required: false,
});

const advanceAttributes = [
  attr('so_tien', 'Số tiền', 'money'),
  attr('noi_dung', 'Nội dung', 'text'),
  attr('ngay_di', 'Ngày đi', 'date'),
];
const settlement = {
  id: 'def-5b',
  code: 'QT-5B',
  name: 'Quyết toán tạm ứng',
  kind: 'process',
  status: 'published',
  versionNumber: 1,
  attributes: [
    attr('so_tien', 'Số tiền chênh lệch', 'money'),
    attr('so_tien_tam_ung', 'Số tiền tạm ứng', 'money'),
    attr('noi_dung', 'Nội dung', 'text'),
    attr('ngay_di', 'Ngày đi', 'text'),
  ],
  steps: [{ id: 'b1', key: 'LAP', order: 1, name: 'Lập', assignments: [{ id: 's', role: 'S', subjectType: 'everyone', subjectId: 'everyone' }] }],
  createdAt: '',
  updatedAt: '',
} as unknown as ProcedureDefinition;

function renderDialog(target: ProcedureStepDefinition) {
  const onSave = jest.fn();
  const definition = {
    id: 'def-5a',
    code: 'QT-5A',
    name: 'Tạm ứng',
    kind: 'process',
    status: 'draft',
    versionNumber: 0,
    attributes: advanceAttributes,
    steps: [target],
    createdAt: '',
    updatedAt: '',
  } as unknown as ProcedureDefinition;
  render(
    <StepConfigDialog
      definition={definition}
      step={target}
      linkTargets={[settlement]}
      readOnly={false}
      onClose={jest.fn()}
      onSave={onSave}
      onOpenAttributes={jest.fn()}
    />,
  );
  return onSave;
}

const step = (extra: Partial<ProcedureStepDefinition> = {}): ProcedureStepDefinition => ({
  id: 'st-chi',
  key: 'CHI',
  order: 2,
  name: 'Chi tạm ứng',
  assignments: [{ id: 'r', role: 'R', subjectType: 'user', subjectId: 'ke-toan' }],
  ...extra,
});

describe('linked-options-model', () => {
  it('cấu hình mới chọn sẵn "Người khởi tạo hồ sơ hiện tại"; bước nối tiếp cũ giữ "Hệ thống"', () => {
    expect(initialLinkedOptionsDraft({})).toMatchObject({ initiator: 'parent_initiator', copyMatching: true });
    expect(initialLinkedOptionsDraft({ linkedDefinitionId: 'def-5b' })).toMatchObject({
      initiator: 'system',
      copyMatching: false,
    });
    expect(buildLinkedOptions(initialLinkedOptionsDraft({ linkedDefinitionId: 'def-5b' }))).toBeUndefined();
  });

  it('dựng ánh xạ: "Không chép" thành to = null, bỏ dòng thiếu và mã đã xoá', () => {
    expect(
      buildLinkedOptions(
        {
          initiator: 'parent_initiator',
          copyMatching: true,
          excluded: ['so_tien', 'da_xoa'],
          rows: [
            { from: 'so_tien', to: 'so_tien_tam_ung' },
            { from: '', to: '' },
          ],
        },
        new Set(['so_tien', 'noi_dung']),
      ),
    ).toEqual({
      initiator: 'parent_initiator',
      copyMatchingAttributes: true,
      attributeMap: [
        { from: 'so_tien', to: null },
        { from: 'so_tien', to: 'so_tien_tam_ung' },
      ],
    });
    expect(
      linkedOptionsDraftError({ initiator: 'system', copyMatching: false, excluded: [], rows: [{ from: 'a', to: '' }] }),
    ).toContain('chọn đủ');
  });

  it('xem trước: sẽ chép và bỏ qua (khác kiểu)', () => {
    const preview = linkedPreview(advanceAttributes, settlement.attributes, {
      initiator: 'parent_initiator',
      copyMatching: true,
      excluded: ['so_tien'],
      rows: [{ from: 'so_tien', to: 'so_tien_tam_ung' }],
    });
    expect(preview.copied).toEqual(['Số tiền tạm ứng (từ Số tiền)', 'Nội dung']);
    expect(preview.skipped).toEqual(['Ngày đi: khác kiểu']);
    expect(preview.matches.find((row) => row.code === 'so_tien')?.excluded).toBe(true);
    expect(preview.matches.find((row) => row.code === 'ngay_di')?.blockedReason).toContain('khác kiểu');
  });
});

describe('Cấu hình bước: hồ sơ nối tiếp', () => {
  it('chưa chọn quy trình nối tiếp thì không hiện phần cấu hình', () => {
    renderDialog(step());
    expect(screen.queryByTestId('linked-options')).toBeNull();
  });

  it('bước nối tiếp cũ: hiện "Hệ thống" kèm cảnh báo kẹt; lưu không đổi gì thì không ghi cấu hình', () => {
    const onSave = renderDialog(step({ linkedDefinitionId: 'def-5b' }));
    const section = screen.getByTestId('linked-options');
    expect((within(section).getAllByRole('textbox')[0] as HTMLInputElement).value).toBe('Hệ thống (mặc định)');
    expect(section.textContent).toContain('sẽ kẹt');
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    expect(onSave.mock.calls[0][0].linkedOptions).toBeUndefined();
  });

  it('đổi sang người khởi tạo hồ sơ hiện tại, bỏ chép "Số tiền", xem trước và lưu', () => {
    const onSave = renderDialog(step({ linkedDefinitionId: 'def-5b' }));
    const section = screen.getByTestId('linked-options');
    fireEvent.click(within(section).getAllByRole('textbox')[0] as HTMLInputElement);
    fireEvent.click(screen.getByRole('option', { name: /Người khởi tạo hồ sơ hiện tại/ }));
    expect(section.textContent).not.toContain('sẽ kẹt');
    fireEvent.click(within(section).getByRole('checkbox', { name: /Số tiền chênh lệch/ }));
    expect(screen.getByTestId('linked-preview').textContent).toBe(
      'Sẽ chép: Nội dung; bỏ qua: Ngày đi: khác kiểu.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình' }));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({
        linkedDefinitionId: 'def-5b',
        linkedOptions: {
          initiator: 'parent_initiator',
          copyMatchingAttributes: true,
          attributeMap: [{ from: 'so_tien', to: null }],
        },
      }),
    );
  });
});
