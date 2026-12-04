import { assistantReadProblems } from '@enterprise-platform/contracts-assistant';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WORKSPACE_ASSISTANT_READS } from './assistant-reads.js';
import type {
  CalendarOccurrence,
  DocumentSummary,
  EventType,
  MyWorkDoneRow,
  ProjectSummary,
  ProjectWorkItem,
  WorkItemSearchState,
} from './contracts-workspace.js';

const { projects, projectWork, documents, calendar, events, myDone } = WORKSPACE_ASSISTANT_READS;

describe('WORKSPACE_ASSISTANT_READS', () => {
  it('đúng chuẩn khai báo nguồn số liệu', () => {
    expect(assistantReadProblems(WORKSPACE_ASSISTANT_READS)).toEqual([]);
  });

  it('cột là trường có thật của phản hồi', () => {
    const project: readonly (keyof ProjectSummary)[] = [
      'code', 'name', 'status', 'projectType', 'startDate', 'endDate', 'progressPercent', 'overdueItems',
      'contractValue', 'createdAt', 'launchUrl',
    ];
    const work: readonly (keyof ProjectWorkItem)[] = [
      'projectCode', 'projectName', 'code', 'title', 'status', 'priority', 'assigneeName', 'plannedEnd',
      'progressPercent', 'blockedReason',
    ];
    const document: readonly (keyof DocumentSummary)[] = ['name', 'projectName', 'folderName', 'updatedAt', 'launchUrl'];
    const event: readonly (keyof CalendarOccurrence)[] = ['title', 'eventType', 'startAt', 'endAt', 'location'];
    const done: readonly (keyof MyWorkDoneRow)[] = ['code', 'title', 'projectName', 'dueDate', 'doneAt'];
    expect(Object.keys(projects.columns)).toEqual(project);
    expect(Object.keys(projectWork.columns)).toEqual(work);
    expect(Object.keys(documents.columns)).toEqual(document);
    expect(Object.keys(events.columns)).toEqual(event);
    expect(Object.keys(myDone.columns)).toEqual(done);
  });

  // Phân hệ không được phụ thuộc `contracts-calendar` (luật phạm vi của Nx) nên đọc thẳng khai báo kiểu của core.
  it('cột của Lịch biểu là trường có thật của CalendarItem', () => {
    const source = readFileSync(join(__dirname, '../../../calendar/src/lib/contracts-calendar.ts'), 'utf8');
    const item = source.split('export interface CalendarItem {')[1].split('}')[0];
    expect(Object.keys(calendar.columns).filter((column) => !item.includes(` ${column}: `))).toEqual([]);
  });

  it('không cộng tổng giá trị hợp đồng: API chỉ trả giá trị của dự án người hỏi được xem tiền', () => {
    expect(projects.columns.contractValue).not.toHaveProperty('type');
  });

  it('mọi điều kiện lọc việc và loại sự kiện đều có chữ', () => {
    const states: Record<WorkItemSearchState, string> = projectWork.params.state.values;
    const types: Record<EventType, string> = events.columns.eventType.values;
    expect([states.blocked, types.meeting]).toEqual(['Đang vướng', 'Họp']);
  });
});
