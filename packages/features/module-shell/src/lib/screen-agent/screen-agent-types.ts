import type { ScreenConfirmMode, ScreenRunStatus } from '@enterprise-platform/contracts-assistant';

export interface ScreenAgentServerConfig {
  readonly enabled: boolean;
  readonly max_steps: number;
  readonly confirm_mode: ScreenConfirmMode;
  readonly disable_named_tool_choice: boolean;
  readonly jev_risk?: boolean;
  readonly model?: string;
}

export interface PendingScreenRun {
  readonly runId: string;
  readonly task: string;
  readonly remainingSteps: number;
  readonly maxSteps: number;
  readonly confirmMode: ScreenConfirmMode;
  readonly originPath: string;
  readonly historySummary: string[];
  readonly startedAt: number;
  readonly expiresAt: number;
}

export interface ScreenConfirmRect {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
}

export interface ScreenConfirmRequest {
  readonly id: string;
  readonly runId: string;
  readonly action: 'click' | 'select' | 'input';
  readonly label: string;
  readonly risk: 'commit' | 'destructive';
  readonly rect: ScreenConfirmRect;
}

export interface ScreenHudState {
  readonly runId: string;
  readonly task: string;
  readonly status: ScreenRunStatus;
  readonly step: number;
  readonly maxSteps: number;
  readonly actionLabel: string;
  readonly confirm?: ScreenConfirmRequest;
}

export type ScreenRiskDecision = 'allow' | 'confirm' | 'block';
export type ScreenRiskLevel = 'safe' | 'commit' | 'destructive';

export interface ScreenRiskClassification {
  readonly decision: ScreenRiskDecision;
  readonly risk: ScreenRiskLevel;
  readonly label: string;
  readonly reason?: string;
  /** Loại phần tử tự nói lên tác dụng (liên kết, thẻ, nút mở menu): khỏi dò chữ, khỏi hỏi Jev. */
  readonly settled?: true;
}

export const DEFAULT_SCREEN_AGENT_CONFIG: ScreenAgentServerConfig = {
  enabled: false,
  max_steps: 12,
  confirm_mode: 'all-mutations',
  disable_named_tool_choice: false,
};
