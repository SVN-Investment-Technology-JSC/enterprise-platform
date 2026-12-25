import { countProposalItems, isValidDateOnly, PROJECT_PROPOSAL_ERRORS } from './project-proposal.js';

describe('project-proposal', () => {
  it('isValidDateOnly chỉ nhận ngày YYYY-MM-DD có thật', () => {
    expect(isValidDateOnly('2027-02-28')).toBe(true);
    expect(isValidDateOnly('2028-02-29')).toBe(true);
    expect(isValidDateOnly('2027-02-30')).toBe(false);
    expect(isValidDateOnly('05/02/2027')).toBe(false);
    expect(isValidDateOnly('2027-2-5')).toBe(false);
    expect(isValidDateOnly(undefined)).toBe(false);
  });

  it('countProposalItems đếm cả mục con', () => {
    expect(countProposalItems([{ children: [{ children: [{}] }, {}] }, {}])).toBe(5);
    expect(countProposalItems([])).toBe(0);
  });

  it('mọi mã lỗi có câu tiếng Việt', () => {
    for (const message of Object.values(PROJECT_PROPOSAL_ERRORS)) expect(message.length).toBeGreaterThan(10);
    expect(PROJECT_PROPOSAL_ERRORS.CONTRACT_SCANNED_UNSUPPORTED).toContain('chưa hỗ trợ bản scan');
  });
});
