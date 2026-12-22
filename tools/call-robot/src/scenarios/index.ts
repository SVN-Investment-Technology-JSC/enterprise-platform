/** Danh sách kịch bản theo thứ tự chạy. Mã (id) dùng cho `--chi`. */
import type { Scenario } from '../framework';
import { BASIC } from './basic';
import { CONNECT } from './connect';
import { CONNECTING } from './connecting';
import { DEVICES } from './devices';
import { MEDIA } from './media';
import { NETWORK } from './network';

export const SCENARIOS: readonly Scenario[] = [...BASIC, ...DEVICES, ...NETWORK, ...MEDIA, ...CONNECT, ...CONNECTING];
