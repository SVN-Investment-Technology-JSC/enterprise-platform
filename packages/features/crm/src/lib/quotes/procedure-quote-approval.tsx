'use client';

/**
 * Khối duyệt báo giá đang chạy ở Quy trình: duyệt hoặc từ chối ngay tại đây khi Quy trình cho phép, liên kết sang Quy
 * trình vẫn giữ làm lối phụ. Chưa hỏi được hoặc không được phép thì chỉ có liên kết (kèm lý do).
 */
import type { ProcedureDecisionOptions, ProcedureInlineDecisionAction } from '@enterprise-platform/contracts-procedure-engine';
import { toast } from '@enterprise-platform/shared-ui';
import { ExternalLink } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { decideProcedure, getProcedureDecisionOptions } from '../crm-api';
import styles from '../sales.module.scss';
import { ApprovalPanel, type ApprovalPanelProps } from '../ui';

export type ProcedureQuoteApprovalProps = Omit<
  ApprovalPanelProps,
  'state' | 'canDecide' | 'procedureHref' | 'note' | 'onApprove' | 'onReject' | 'decisionKey'
> & {
  readonly instanceId: string;
  readonly procedureHref: string;
  /** Đã ghi quyết định; `finished` khi hồ sơ đã kết thúc (báo giá đổi trạng thái). */
  readonly onDecided: (finished: boolean) => void;
  /** Hồ sơ hoặc báo giá đã đổi trước khi bấm: tải lại dữ liệu bên ngoài. */
  readonly onStale?: () => void;
  /** Duyệt được tại đây thì bỏ liên kết phụ sang Quy trình; chưa duyệt được tại đây thì liên kết vẫn hiện. */
  readonly hideProcedureLink?: boolean;
};

export function ProcedureQuoteApproval({
  instanceId,
  procedureHref,
  onDecided,
  onStale,
  hideProcedureLink,
  extra,
  ...panel
}: ProcedureQuoteApprovalProps) {
  const [options, setOptions] = useState<ProcedureDecisionOptions>();
  /** Cùng một quyết định bấm lại (mất mạng) dùng lại khoá, để Quy trình không ghi hai lần. */
  const keys = useRef(new Map<string, string>());
  const latest = useRef(0);

  const load = useCallback(async () => {
    const run = ++latest.current;
    try {
      const next = await getProcedureDecisionOptions(instanceId);
      if (run === latest.current) setOptions(next);
    } catch {
      // Không hỏi được thì vẫn còn liên kết sang Quy trình.
      if (run === latest.current) setOptions(undefined);
    }
  }, [instanceId]);

  useEffect(() => {
    setOptions(undefined);
    void load();
    return () => {
      latest.current += 1;
    };
  }, [load]);

  const decide = (action: ProcedureInlineDecisionAction) => async (comment: string) => {
    if (!options?.stepId || !options.roleStage) return;
    const attempt = JSON.stringify([instanceId, options.stepId, options.roleStage, action, comment]);
    const idempotencyKey = keys.current.get(attempt) ?? newKey();
    keys.current.set(attempt, idempotencyKey);
    try {
      const result = await decideProcedure(instanceId, {
        action,
        comment: comment || undefined,
        expectedStepId: options.stepId,
        expectedRoleStage: options.roleStage,
        idempotencyKey,
      });
      keys.current.delete(attempt);
      const finished = result.status !== 'running';
      toast.success(
        action === 'reject' ? 'Đã từ chối duyệt báo giá.' : finished ? 'Đã duyệt báo giá.' : 'Đã duyệt; hồ sơ chờ bước duyệt tiếp theo.',
      );
      setOptions(undefined);
      if (!finished) void load();
      onDecided(finished);
    } catch (cause) {
      const status = (cause as { statusCode?: number } | null)?.statusCode;
      // 404: người duyệt ngoài phạm vi đã hết lượt (hồ sơ được xử lý nơi khác).
      if (status === 403 || status === 404 || status === 409) {
        void load();
        onStale?.();
      }
      throw cause;
    }
  };

  const inline = Boolean(options?.stepId && options.roleStage && (options.canApprove || options.canReject));
  return (
    <ApprovalPanel
      {...panel}
      state="pending"
      canDecide
      note={options?.blocker ?? undefined}
      // Bước hoặc vai đổi trong lúc hộp xác nhận đang mở thì bắt xác nhận lại, không duyệt nhầm bước khác.
      decisionKey={JSON.stringify([instanceId, options?.stepId, options?.roleStage])}
      procedureHref={inline ? undefined : procedureHref}
      onApprove={inline && options?.canApprove ? decide('approve') : undefined}
      onReject={inline && options?.canReject ? decide('reject') : undefined}
      extra={
        inline && !hideProcedureLink ? (
          <>
            {extra}
            <a className={styles.buttonGhost} href={procedureHref}>
              <ExternalLink size={14} aria-hidden /> Duyệt trên Quy trình
            </a>
          </>
        ) : (
          extra
        )
      }
    />
  );
}

function newKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `crm-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}
