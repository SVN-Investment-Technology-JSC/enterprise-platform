import { ownCompaniesFromEnv, proposalModelFromEnv } from './proposal-model.js';

describe('proposalModelFromEnv, ownCompaniesFromEnv', () => {
  it('thiếu cấu hình thì tắt; có cấu hình thì giới hạn lượt theo LLM_MAX_CONCURRENCY', () => {
    expect(proposalModelFromEnv({})).toBeUndefined();
    const model = proposalModelFromEnv({ LLM_BASE_URL: 'https://llm.test/v1', LLM_MODEL: 'qwen', LLM_MAX_CONCURRENCY: '1' });
    expect(model?.tryAcquire()).toBe(true);
    expect(model?.tryAcquire()).toBe(false);
    model?.release();
    expect(model?.tryAcquire()).toBe(true);
  });

  it('tách tên doanh nghiệp theo dấu chấm phẩy', () => {
    expect(ownCompaniesFromEnv({ PROJECT_PROPOSAL_OWN_COMPANIES: ' Công ty A ; Công ty B, chi nhánh 1;; ' })).toEqual(['Công ty A', 'Công ty B, chi nhánh 1']);
    expect(ownCompaniesFromEnv({})).toEqual([]);
  });
});
