/**
 * @jest-environment jsdom
 */
import { CRM_NO_CAPABILITIES, DEFAULT_CONTRACT_PROCESS_SETTINGS } from '@enterprise-platform/contracts-crm';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CrmDataProvider } from '../crm-context';
import * as api from '../crm-api';
import { ContractProcessCard } from './contract-process-settings';

jest.mock('../crm-api', () => ({
  loadContractProcessSettings: jest.fn(),
  saveContractProcessSettings: jest.fn(),
  listDocumentTypes: jest.fn().mockResolvedValue([]),
  loadApprovalFlowOptions: jest.fn().mockRejectedValue({ statusCode: 403 }),
  errorMessage: (cause: { message?: string }, fallback: string) => cause?.message || fallback,
  listGroups: jest.fn().mockResolvedValue([]),
  listKinds: jest.fn().mockResolvedValue([]),
  listPeople: jest.fn().mockResolvedValue([]),
}));
jest.mock('@enterprise-platform/shared-ui', () => ({
  ...jest.requireActual('@enterprise-platform/shared-ui'),
  toast: { success: jest.fn(), error: jest.fn() },
}));

const mocked = api as jest.Mocked<typeof api>;

describe('Cấu hình bước chuẩn bị hợp đồng', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = jest.fn();
  });

  it('chưa có bước: gợi ý chỉ điền sẵn form; Lưu phải qua hộp xác nhận mới gọi API', async () => {
    mocked.loadContractProcessSettings.mockResolvedValue(DEFAULT_CONTRACT_PROCESS_SETTINGS);
    mocked.saveContractProcessSettings.mockImplementation(async (value) => value);
    render(
      <CrmDataProvider capabilities={{ ...CRM_NO_CAPABILITIES, canManage: true }}>
        <ContractProcessCard />
      </CrmDataProvider>,
    );
    expect(await screen.findByText('Chưa có bước chuẩn bị nào')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Gợi ý: Thống nhất hợp đồng mẫu' }));
    const dialog = await screen.findByRole('dialog', { name: 'Thêm bước chuẩn bị' });
    expect(within(dialog).getByDisplayValue('Thống nhất hợp đồng mẫu')).toBeTruthy();
    expect(await within(dialog).findByText('Chỉ chọn được người theo danh bạ')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm vào danh sách' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu quy trình hợp đồng' }));
    const confirm = await screen.findByRole('dialog', { name: 'Lưu quy trình hợp đồng?' });
    expect(mocked.saveContractProcessSettings).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Lưu' }));
    await waitFor(() => expect(mocked.saveContractProcessSettings).toHaveBeenCalledTimes(1));
    expect(mocked.saveContractProcessSettings.mock.calls[0][0]).toMatchObject({ signerMode: 'OFF', steps: [{ name: 'Thống nhất hợp đồng mẫu', gate: 'SUBMIT' }] });
  });
});
