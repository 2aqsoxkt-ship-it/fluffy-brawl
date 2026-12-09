/**
 * 全局常量：客户端与服务端共用，保证模拟与表现一致。
 * 所有时间相关数值最终都以 30Hz tick 为单位参与模拟。
 */
export const TICK_RATE = 30;
export const DT = 1 / TICK_RATE;

/** 天台擂台半径（米）—— 25 米直径大天台，含掩体、跳板与补给点 */
export const ARENA_R = 12.5;
/** 击退冲量超过该值且贴近边缘时，破栏击落对手 */
export const RINGOUT_KB = 13.5;
export const MATCH_TIME = 90;

/** 场地实体掩体障碍物（圆形碰撞，可绕柱拉扯/撞墙反弹） */
export const ARENA_OBSTACLES = [
  { id: 'cat_tree', label: '猫爬架塔', x: 5.2, z: -4.4, r: 1.25 },
  { id: 'office_desk', label: '摸鱼工位岛', x: -5.4, z: -4.0, r: 1.35 },
  { id: 'vending', label: '霓虹贩卖机', x: 0.2, z: 5.6, r: 1.15 },
] as const;

/** 场地弹簧跳板（踩上腾空起跳 + 冲刺加速，可打空中连招或极限逃生） */
export const ARENA_PADS = [
  { id: 'pad_n', x: 0, z: -7.6, r: 1.25 },
  { id: 'pad_sw', x: -7.4, z: 4.2, r: 1.25 },
  { id: 'pad_se', x: 7.4, z: 4.2, r: 1.25 },
] as const;

/** 场地补给点（定期刷新能量咖啡球：+22 HP & +25 大招能量） */
export const ARENA_BOOSTS = [
  { id: 'boost_w', x: -7.6, z: -0.6, r: 1.0 },
  { id: 'boost_e', x: 7.6, z: -0.6, r: 1.0 },
] as const;
export const BOOST_RESPAWN_SEC = 14;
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
