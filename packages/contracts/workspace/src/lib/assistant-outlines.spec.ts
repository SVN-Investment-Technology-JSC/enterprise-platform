import { assistantOutlineProblems } from '@enterprise-platform/contracts-assistant';
import { WORKSPACE_ASSISTANT_OUTLINES } from './assistant-outlines.js';
import { PROJECT_PROPOSAL_LIMITS } from './project-proposal.js';

const { project } = WORKSPACE_ASSISTANT_OUTLINES;

describe('WORKSPACE_ASSISTANT_OUTLINES', () => {
  it('đúng chuẩn khai báo đọc tài liệu', () => {
    expect(assistantOutlineProblems(WORKSPACE_ASSISTANT_OUTLINES)).toEqual([]);
  });

  it('khớp cây dự án: ba phần, loại mục và trần số mục của bản nháp', () => {
    expect(Object.keys(project.sections)).toEqual(['signing', 'execution', 'payment']);
    expect(Object.keys(project.kinds)).toEqual(['phase', 'task', 'milestone']);
    expect(project.maxItems).toBe(PROJECT_PROPOSAL_LIMITS.maxItems);
    expect(project.permission).toBe('workspace.project.create');
  });
});
