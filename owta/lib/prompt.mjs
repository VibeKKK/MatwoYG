// owta/lib/prompt.mjs —— 提示词里那些会变的东西集中放这儿，别散在代码里。
// 别写死：加通道时只改 slots.mjs 一处（2026-11-20 加 qoder 时这里就漏了，喂给模型的容量还是旧数）。
import { TOTAL_SLOTS } from './slots.mjs';
export const LANES_FOR_PROMPT = TOTAL_SLOTS;
export const MAX_VISIBLE_FILES = 30;
