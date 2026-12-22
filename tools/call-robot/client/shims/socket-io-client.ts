/**
 * Bọc `socket.io-client` THẬT: giữ lại socket mà trung tâm thông báo (BrowserNotificationClient) tạo, để robot cắt/nối lại đúng socket
 * realtime đó (giả lập rớt mạng của riêng tín hiệu). Mọi thứ khác giữ nguyên.
 */
import { io as realIo } from 'socket.io-client';

export * from 'socket.io-client';

type RobotWindow = { __robotSockets?: unknown[] };

export function io(...args: Parameters<typeof realIo>): ReturnType<typeof realIo> {
  const socket = (realIo as (...rest: unknown[]) => ReturnType<typeof realIo>)(...args);
  const target = globalThis as unknown as RobotWindow;
  (target.__robotSockets ??= []).push(socket);
  return socket;
}

export default io;
