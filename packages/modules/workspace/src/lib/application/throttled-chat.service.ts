import type {
  ReplyChatMessageRequest,
  SendChatMessageRequest,
  SendChatMessageResponse,
} from '@enterprise-platform/contracts-workspace';
import { WorkspaceError } from '../domain/workspace.error.js';
import { ChatService } from './chat.service.js';
import type { WorkspaceActor } from './workspace.application.js';
import type { ProjectService } from './project.service.js';
import type { WorkspaceStore } from './workspace-store.port.js';

/** Cùng ngưỡng với chat nội bộ: tối đa 60 tin trong 10 giây mỗi người (6 tin/giây kéo dài, thừa sức cho người thật). */
export const CHAT_SEND_WINDOW_MS = 10_000;
export const CHAT_SEND_LIMIT_PER_WINDOW = 60;
const MAX_ENTRIES = 5_000;

/**
 * Giới hạn tần suất gửi tin theo người: tối đa `limit` tin mỗi `windowMs`. Đếm trong bộ nhớ từng tiến trình API nên khi chạy
 * nhiều bản sao là giới hạn gần đúng, đủ để một vòng lặp lỗi hay kịch bản không làm nghẽn khoá của cả cuộc trao đổi.
 */
export class SendThrottle {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly windowMs: number = CHAT_SEND_WINDOW_MS,
    private readonly limit: number = CHAT_SEND_LIMIT_PER_WINDOW,
  ) {}

  /** Ghi nhận một lần gửi; quá ngưỡng thì ném 429 tiếng Việt. */
  hit(tenantId: string, userId: string): void {
    const now = this.now();
    const key = `${tenantId}:${userId.toLowerCase()}`;
    const current = this.windows.get(key);
    if (!current || now - current.start >= this.windowMs) {
      if (this.windows.size >= MAX_ENTRIES) {
        for (const [entryKey, entry] of this.windows) if (now - entry.start >= this.windowMs) this.windows.delete(entryKey);
      }
      this.windows.set(key, { start: now, count: 1 });
      return;
    }
    current.count += 1;
    if (current.count > this.limit) {
      throw new WorkspaceError('CHAT_RATE_LIMIT', 'Bạn gửi tin quá nhanh. Vui lòng chờ vài giây rồi gửi tiếp.', 429);
    }
  }
}

/**
 * `ChatService` có giới hạn tần suất gửi tin (gửi mới và trả lời từ dòng thời gian), giống chat nội bộ. Là lớp con để không đụng
 * `ChatService`; `WorkspaceModule` đăng ký lớp này dưới token `ChatService`.
 */
export class ThrottledChatService extends ChatService {
  constructor(
    store: WorkspaceStore,
    projects: ProjectService,
    private readonly throttle: SendThrottle = new SendThrottle(),
  ) {
    super(store, projects);
  }

  override async send(actor: WorkspaceActor, input: SendChatMessageRequest): Promise<SendChatMessageResponse> {
    this.throttle.hit(actor.tenantId, actor.userId);
    return super.send(actor, input);
  }

  override async reply(actor: WorkspaceActor, messageId: string, input: ReplyChatMessageRequest): Promise<SendChatMessageResponse> {
    this.throttle.hit(actor.tenantId, actor.userId);
    return super.reply(actor, messageId, input);
  }
}
