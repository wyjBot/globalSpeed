export const IS_XIAOHONGSHU = location.hostname === "xiaohongshu.com" || location.hostname.endsWith(".xiaohongshu.com")

export type XiaohongshuSpeedMessage = { type: "XIAOHONGSHU_SPEED"; speed: number | null }
