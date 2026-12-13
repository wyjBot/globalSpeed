export const IS_XIAOHONGSHU = location.hostname === "xiaohongshu.com" || location.hostname.endsWith(".xiaohongshu.com")

export type XiaohongshuSpeedMessage = { type: "XIAOHONGSHU_SPEED"; speed: number | null }

export type XiaohongshuTimeline = { currentTime: number; duration: number | null }
export type XiaohongshuSeekMessage = {
	type: "XIAOHONGSHU_SEEK"
	index: number
	value: number
	relative?: boolean
	autoPause?: boolean
	wraparound?: boolean
}
export type XiaohongshuTimeMessage = { type: "XIAOHONGSHU_TIME"; index: number; timeline?: XiaohongshuTimeline }
