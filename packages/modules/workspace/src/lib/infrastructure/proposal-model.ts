import { ConcurrencyGate, LlmClient, llmConfigFromEnv } from '@enterprise-platform/adapter-ai';
import type { ProposalModel } from '../application/project-proposal.port.js';

/**
 * Mô hình cho "Tạo dự án từ hợp đồng" từ biến `LLM_*` (adapter `adapter-ai`). Thiếu cấu hình thì `undefined`: tính năng
 * tắt, nút ẩn. Số lượt cùng lúc tính trong một tiến trình workspace-api (bằng số slot của máy chủ mô hình).
 */
export function proposalModelFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): ProposalModel | undefined {
  const config = llmConfigFromEnv(env);
  if (!config) return undefined;
  const client = new LlmClient(config);
  const gate = new ConcurrencyGate(config.maxConcurrency);
  return {
    tryAcquire: () => gate.tryAcquire(),
    release: () => gate.release(),
    chat: (messages, options) => client.chat(messages, options),
  };
}

/** `PROJECT_PROPOSAL_OWN_COMPANIES`: tên pháp lý của doanh nghiệp dùng hệ thống, ngăn bằng dấu `;`. */
export function ownCompaniesFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  return (env['PROJECT_PROPOSAL_OWN_COMPANIES'] ?? '')
    .split(';')
    .map((name) => name.trim())
    .filter(Boolean);
}
