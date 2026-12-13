import { gvar } from "@/globalVar"
import { IS_XIAOHONGSHU, XiaohongshuSeekMessage, XiaohongshuTimeline, XiaohongshuTimeMessage } from "./xiaohongshu"

export function getXiaohongshuMediaIndex(media: HTMLMediaElement): number {
	if (!IS_XIAOHONGSHU || typeof MediaStream === "undefined" || !(media?.srcObject instanceof MediaStream)) return -1
	return [...document.querySelectorAll("video, audio")].indexOf(media)
}

export function requestXiaohongshuSeek(media: HTMLMediaElement, value: number, relative = false, autoPause = false, wraparound = false) {
	const index = getXiaohongshuMediaIndex(media)
	const server = gvar.os.stratumServer
	if (index < 0 || !server.initialized) return false
	server.send({ type: "XIAOHONGSHU_SEEK", index, value, relative, autoPause, wraparound } satisfies XiaohongshuSeekMessage)
	return true
}

export function getXiaohongshuTimeline(media: HTMLMediaElement): XiaohongshuTimeline | undefined {
	const index = getXiaohongshuMediaIndex(media)
	const server = gvar.os.stratumServer
	if (index < 0 || !server.initialized) return
	let timeline: XiaohongshuTimeline
	const receive = (message: XiaohongshuTimeMessage) => {
		if (message.type !== "XIAOHONGSHU_TIME" || message.index !== index) return
		const value = message.timeline
		if (!value || !Number.isFinite(value.currentTime)) return
		if (value.duration !== null && !(Number.isFinite(value.duration) && value.duration > 0)) return
		timeline = value
	}
	server.msgCbs.add(receive)
	try {
		// Stratum dispatches DOM events synchronously, so the reply arrives before send returns.
		server.send({ type: "XIAOHONGSHU_TIME", index } satisfies XiaohongshuTimeMessage)
		return timeline
	} finally {
		server.msgCbs.delete(receive)
	}
}
