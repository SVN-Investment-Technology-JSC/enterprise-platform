import { assistantReadProblems } from '@enterprise-platform/contracts-assistant';
import { SHARED_ASSISTANT_READS } from './assistant-reads.js';
import type { SharedDocumentSummary, SharedFolder } from './contracts-shared.js';

describe('SHARED_ASSISTANT_READS', () => {
  it('đúng chuẩn khai báo nguồn số liệu', () => {
    expect(assistantReadProblems(SHARED_ASSISTANT_READS)).toEqual([]);
  });

  it('cột là trường có thật của phản hồi', () => {
    const document: readonly (keyof SharedDocumentSummary)[] = [
      'name', 'folderPath', 'docNumber', 'partner', 'issuedOn', 'effectiveTo', 'confidentiality', 'updatedAt', 'launchUrl',
    ];
    const folder: readonly (keyof SharedFolder)[] = ['folderPath', 'documentCount', 'updatedAt', 'launchUrl'];
    expect(Object.keys(SHARED_ASSISTANT_READS.documents.columns)).toEqual(document);
    expect(Object.keys(SHARED_ASSISTANT_READS.folders.columns)).toEqual(folder);
  });

  it('không lọc theo ngày hết hiệu lực: tài liệu chuyển từ 1Office không có ngày này nên sẽ trả lời là không có', () => {
    expect(Object.keys(SHARED_ASSISTANT_READS.documents.params)).toEqual(['search']);
  });
});
