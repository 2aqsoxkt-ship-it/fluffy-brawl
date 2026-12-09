/**
 * 全局常量：客户端与服务端共用，保证模拟与表现一致。
 * 所有时间相关数值最终都以 30Hz tick 为单位参与模拟。
 */
export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;

/** 天台擂台半径（米）—— 扩大至 8.2m（面积 2.3 倍），走位与拉扯更充裕 */
export const ARENA_R = 8.2;
/** 击退冲量超过该值且贴近边缘时，破栏击落对手 */
export const RINGOUT_KB = 13.5;
export const MATCH_TIME = 90;
export const LIVES = 2;
export const GRAVITY = -26;
export const RESPAWN_DELAY = 2.2;
export const RESPAWN_INVULN = 1.4;
export const COUNTDOWN = 3;
export const ULT_COST = 100;

/** 输入缓冲窗口：网络抖动时按下指令不会被吞掉 */
export const INPUT_BUFFER_TICKS = 8;

/** 完美闪避：闪避起始的无敌帧里躲开一次命中 */
export const PERFECT_DODGE_TICKS = 7;
/** 完美闪避后视觉子弹时间时长（秒，客户端表现层） */
export const BULLET_TIME = 0.55;

/** 闪避最大充能格数与单格恢复时间（秒） */
export const DODGE_MAX_CHARGES = 2;
export const DODGE_RECHARGE_SEC = 1.5;
/** 格挡护盾上限与破防眩晕时长（秒） */
export const SHIELD_MAX = 100;
export const GUARD_BREAK_STUN = 1.05;
/** 普攻命中后的连携取消窗口 & 完美闪避反击窗口（秒） */
export const LINK_WINDOW_SEC = 0.75;
export const COUNTER_WINDOW_SEC = 1.5;

export const MAX_PLAYERS = 3;

export const BOT_NAMES = ['阿团', '橘老板', '小岚', '奶茶怪', '周末战神', '打工人'];
