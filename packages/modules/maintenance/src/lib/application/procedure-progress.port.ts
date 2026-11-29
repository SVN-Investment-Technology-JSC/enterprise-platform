export const PROCEDURE_PROGRESS_READER = Symbol('PROCEDURE_PROGRESS_READER');

/**
 * Phần tiến độ hồ sơ mà Bảo trì cần từ API nội bộ của Quy trình. Khai kiểu nhận TỐI THIỂU ở đây (mọi trường đều tuỳ
 * chọn, đọc êm khi thiếu) để Bảo trì không import kiểu của module khác.
 */
export interface ProcedureProgressSnapshot {
  readonly instanceId?: string;
  readonly instanceCode?: string;
  readonly status?: string;
  readonly currentStepId?: string;
  readonly currentStepName?: string;
  readonly currentAssigneeName?: string;
  readonly completedAt?: string;
  readonly steps?: readonly {
    readonly id?: string;
    readonly name?: string;
    readonly status?: string;
    readonly order?: number;
    readonly roleTitle?: string;
    readonly assigneeLabel?: string;
    readonly completedAt?: string;
    readonly completedByName?: string;
    readonly slaDueAt?: string;
  }[];
  readonly subtasks?: readonly {
    readonly id?: string;
    readonly title?: string;
    readonly done?: boolean;
    readonly doneAt?: string;
    readonly doneByName?: string;
    /** 'open' | 'in_progress' | 'completed' | 'cancelled'; thiếu thì suy từ `done`. */
    readonly status?: string;
    readonly assigneeId?: string;
    readonly assigneeName?: string;
    /** % khối lượng. */
    readonly weight?: number;
    readonly dueAt?: string;
    readonly stepName?: string;
    readonly assignedByName?: string;
    readonly evidenceCount?: number;
  }[];
  /** Thiết bị có `count` đầu việc mẫu nhưng người phụ trách bước `stepName` chưa "Lưu phân rã". */
  readonly plannedTasks?: { readonly stepName?: string; readonly count?: number };
  readonly rejection?: {
    readonly reason?: string;
    readonly byName?: string;
    readonly at?: string;
    readonly stepName?: string;
  };
  readonly progress?: { readonly completed?: number; readonly total?: number; readonly isEstimate?: boolean };
}

/** Đọc tiến độ một hồ sơ từ Quy trình (server-với-server). Trả `null` khi không đọc được hoặc không có hồ sơ; không ném lỗi. */
export interface ProcedureProgressReader {
  read(tenantId: string, instanceId: string): Promise<ProcedureProgressSnapshot | null>;
}
