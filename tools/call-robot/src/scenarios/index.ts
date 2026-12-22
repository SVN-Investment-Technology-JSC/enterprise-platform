/** Danh sách kịch bản theo thứ tự chạy. Mã (id) dùng cho `--chi`. */
import type { Scenario } from '../framework';
import { BASIC } from './basic';

export const SCENARIOS: readonly Scenario[] = [...BASIC];
