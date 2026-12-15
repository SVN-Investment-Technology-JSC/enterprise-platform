import type {
  ProcedureAttributeDefinition,
  ProcedureDefinition,
  ProcedureInstance,
} from '@enterprise-platform/contracts-procedure-engine';
import {
  buildLinkedAttributeValues,
  linkedStepsNeedManagerChain,
  liveLinkedChildren,
  normalizeLinkedOptions,
  validateLinkedOptionsDraft,
} from './procedure-linked.js';
import { evaluateFinanceUnpost } from './procedure-finance-step.js';

const attr = (
  code: string,
  type: ProcedureAttributeDefinition['type'],
  extra: Partial<ProcedureAttributeDefinition> = {},
): ProcedureAttributeDefinition => ({ id: code, code, name: code.toUpperCase(), type, required: false, ...extra });

const record = (value: NonNullable<ProcedureInstance['attributeValues']>[string]['value']) => ({
  value,
  enteredBy: 'nv',
  enteredAt: '2026-12-01T00:00:00.000Z',
});

describe('buildLinkedAttributeValues', () => {
  const parent: Pick<ProcedureInstance, 'attributeValues' | 'flow'> = {
    flow: {
      attributes: [attr('so_tien', 'money'), attr('noi_dung', 'text'), attr('ghi_chu', 'text'), attr('tep', 'file')],
      gateways: [],
    },
    attributeValues: {
      'process:so_tien': record({ type: 'money', value: 100 }),
      'process:noi_dung': record({ type: 'text', value: 'Đi công tác' }),
      'process:ghi_chu': record({ type: 'text', value: '   ' }),
      'process:tep': record({ type: 'file', value: ['att-1'] }),
      'step:s1:noi_dung': record({ type: 'text', value: 'của bước, không chép' }),
    },
  };
  const child = {
    attributes: [
      attr('so_tien', 'money'),
      attr('so_tien_tam_ung', 'money'),
      attr('noi_dung', 'text'),
      attr('ghi_chu', 'text'),
      attr('tep', 'file'),
    ],
  };

  it('tự khớp mã trùng cùng kiểu, giữ người nhập gốc; bỏ giá trị rỗng, tệp và thuộc tính của bước', () => {
    const result = buildLinkedAttributeValues(parent, child, { initiator: 'parent_initiator' });
    expect(Object.keys(result.values).sort()).toEqual(['process:noi_dung', 'process:so_tien']);
    expect(result.values['process:so_tien']).toEqual(record({ type: 'money', value: 100 }));
    expect(result.skipped.map((item) => item.reason)).toEqual(['file']);
  });

  it('"Không chép" (to = null) bỏ một mã tự khớp; ánh xạ thêm đè lên phần tự khớp', () => {
    const result = buildLinkedAttributeValues(parent, child, {
      initiator: 'parent_initiator',
      attributeMap: [
        { from: 'so_tien', to: null },
        { from: 'so_tien', to: 'so_tien_tam_ung' },
      ],
    });
    expect(result.values['process:so_tien']).toBeUndefined();
    expect(result.values['process:so_tien_tam_ung']?.value).toEqual({ type: 'money', value: 100 });
    expect(result.copied).toEqual(['SO_TIEN_TAM_UNG', 'NOI_DUNG']);
  });

  it('"Hệ thống" mặc định không chép; vẫn áp ánh xạ khi người cấu hình bật', () => {
    expect(buildLinkedAttributeValues(parent, child, undefined).values).toEqual({});
    const mapped = buildLinkedAttributeValues(parent, child, {
      initiator: 'system',
      attributeMap: [{ from: 'noi_dung', to: 'ghi_chu' }],
    });
    expect(Object.keys(mapped.values)).toEqual(['process:ghi_chu']);
  });

  it('khác kiểu thì bỏ qua và ghi lý do; hồ sơ cũ không có flow thì suy kiểu từ giá trị', () => {
    const legacy: Pick<ProcedureInstance, 'attributeValues' | 'flow'> = {
      attributeValues: { 'process:noi_dung': record({ type: 'text', value: 'x' }) },
    };
    const result = buildLinkedAttributeValues(legacy, { attributes: [attr('noi_dung', 'number')] }, {
      initiator: 'parent_initiator',
    });
    expect(result.values).toEqual({});
    expect(result.skipped).toEqual([expect.objectContaining({ from: 'noi_dung', reason: 'type_mismatch' })]);
  });
});

describe('normalizeLinkedOptions / validateLinkedOptionsDraft', () => {
  it('bỏ cấu hình khi không có quy trình nối tiếp hoặc trùng mặc định', () => {
    expect(normalizeLinkedOptions({ initiator: 'parent_initiator' }, undefined)).toBeUndefined();
    expect(normalizeLinkedOptions({ initiator: 'system' }, 'def-b')).toBeUndefined();
    expect(
      normalizeLinkedOptions(
        { initiator: 'parent_initiator', attributeMap: [{ from: ' so_tien ', to: ' ' }, { from: 'so_tien', to: null }] },
        'def-b',
      ),
    ).toEqual({ initiator: 'parent_initiator', attributeMap: [{ from: 'so_tien', to: null }] });
  });

  it('từ chối người khởi tạo lạ, dòng thiếu nguồn và mã đích trùng', () => {
    const check = (linkedOptions: unknown) => () =>
      validateLinkedOptionsDraft({ name: 'Chi', linkedOptions: linkedOptions as never });
    expect(check({ initiator: 'x' })).toThrow('người khởi tạo không hợp lệ');
    expect(check({ initiator: 'system', attributeMap: [{ from: '', to: 'a' }] })).toThrow('thiếu thuộc tính nguồn');
    expect(
      check({
        initiator: 'system',
        attributeMap: [
          { from: 'a', to: 'c' },
          { from: 'b', to: 'c' },
        ],
      }),
    ).toThrow('được ánh xạ hai lần');
    expect(
      check({
        initiator: 'parent_initiator',
        attributeMap: [
          { from: 'a', to: null },
          { from: 'a', to: 'c' },
        ],
      }),
    ).not.toThrow();
  });
});

describe('linkedStepsNeedManagerChain', () => {
  const linked = {
    id: 'def-b',
    steps: [{ assignments: [{ subjectType: 'initiator_manager' }] }],
  } as unknown as ProcedureDefinition;
  it('chỉ cần khi kế thừa người khởi tạo và quy trình nối tiếp có quản lý trực tiếp', () => {
    expect(linkedStepsNeedManagerChain([{ linkedDefinitionId: 'def-b' }], [linked])).toBe(false);
    expect(
      linkedStepsNeedManagerChain(
        [{ linkedDefinitionId: 'def-b', linkedOptions: { initiator: 'parent_initiator' } }],
        [linked],
      ),
    ).toBe(true);
    expect(
      linkedStepsNeedManagerChain(
        [{ linkedDefinitionId: 'def-b', linkedOptions: { initiator: 'parent_initiator' } }],
        [{ ...linked, steps: [] } as unknown as ProcedureDefinition],
      ),
    ).toBe(false);
  });
});

describe('hồ sơ nối tiếp chặn thao tác trên hồ sơ cha', () => {
  const child = (status: ProcedureInstance['status'], sourceType: ProcedureInstance['sourceType']) =>
    ({ id: `c-${status}-${sourceType}`, code: `HS-${status}`, status, sourceType, sourceId: 'parent' }) as ProcedureInstance;

  it('liveLinkedChildren chỉ tính hồ sơ linked_procedure đang chạy hoặc đã hoàn thành', () => {
    const list = [
      child('running', 'linked_procedure'),
      child('completed', 'linked_procedure'),
      child('cancelled', 'linked_procedure'),
      child('running', 'auto_from_parent'),
    ];
    expect(liveLinkedChildren(list, 'parent').map((item) => item.code)).toEqual(['HS-running', 'HS-completed']);
  });

  it('huỷ ghi sổ bước Tài chính của hồ sơ cha bị chặn, thông báo nói "hồ sơ nối tiếp"', () => {
    const parent = {
      id: 'parent',
      code: 'HS-CHA',
      status: 'running',
      steps: [
        {
          id: 'st-chi',
          name: 'Chi tạm ứng',
          status: 'completed',
          integration: { module: 'finance', action: 'voucher', voucherKind: 'PAYMENT' },
          financeVoucher: { state: 'posted', activation: 1 },
        },
      ],
    } as unknown as ProcedureInstance;
    const result = evaluateFinanceUnpost([parent, child('running', 'linked_procedure')], parent, 'st-chi', 1);
    expect(result).toEqual({ allowed: false, reason: expect.stringContaining('còn hồ sơ nối tiếp HS-running') });
  });
});
