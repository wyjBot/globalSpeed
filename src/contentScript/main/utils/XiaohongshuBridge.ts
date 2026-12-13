import type { XiaohongshuTimeline } from "../../isolated/utils/siteAdapters/xiaohongshu"

type XiaohongshuEngine = { currentPlaybackRate: number }
type XiaohongshuPlayer = { cmse?: unknown; video?: unknown; currentTime?: number; duration?: number; pause?: () => void }
type Entry = { player: XiaohongshuPlayer; video: HTMLMediaElement }

// Xiaohongshu's player decodes with WebCodecs and feeds a MediaStream into video#video-track,
// so the video's native playbackRate and currentTime are ignored. The player object owns the
// real timeline, and its "cmse" engine owns the real rate: currentPlaybackRate updates the
// audio player, video renderer and decoder worker together. Neither object is reachable from
// the DOM, so catch the player's `this.cmse = ...` assignment. This must be installed before
// the page's scripts run.
export class XiaohongshuBridge {
	private speed: number | null = null
	private engines = new Map<XiaohongshuEngine, Entry>()

	constructor() {
		const self = this
		try {
			Object.defineProperty(Object.prototype, "cmse", {
				configurable: true,
				set(this: XiaohongshuPlayer, value: unknown) {
					let current = value
					Object.defineProperty(this, "cmse", {
						configurable: true,
						enumerable: true,
						get: () => current,
						set: (next: unknown) => {
							current = next
							self.track(this, next)
						},
					})
					self.track(this, value)
				},
			})
		} catch {}
	}

	private track = (player: XiaohongshuPlayer, engine: unknown) => {
		if (!isEngine(engine) || !(player.video instanceof HTMLMediaElement)) return
		this.engines.set(engine, { player, video: player.video })
		this.sync()
	}

	update = (speed: number | null) => {
		if (speed !== null && (!Number.isFinite(speed) || speed < 0.07 || speed > 16)) return
		this.speed = speed
		this.sync()
	}

	private sync = () => {
		for (const [engine, { video }] of this.engines) {
			try {
				if (!video.isConnected || !(video.srcObject instanceof MediaStream)) {
					// A destroyed player leaves a disconnected video behind; a reused one gets tracked again.
					if (!video.isConnected) this.engines.delete(engine)
					continue
				}
				if (this.speed !== null && engine.currentPlaybackRate !== this.speed) engine.currentPlaybackRate = this.speed
			} catch {
				this.engines.delete(engine)
			}
		}
	}

	private resolve(index: number): Entry | undefined {
		if (!Number.isInteger(index) || index < 0) return
		// Both worlds resolve the same media element during the synchronous dispatch.
		const media = document.querySelectorAll("video, audio")[index]
		if (!(media instanceof HTMLMediaElement) || !(media.srcObject instanceof MediaStream)) return
		for (const [engine, entry] of this.engines) {
			if (entry.video === media && entry.player.cmse === engine) return entry
		}
	}

	readTimeline = (index: number): XiaohongshuTimeline | undefined => {
		try {
			const player = this.resolve(index)?.player
			if (!player) return
			const { currentTime, duration } = player
			if (!Number.isFinite(currentTime)) return
			return { currentTime, duration: Number.isFinite(duration) && duration > 0 ? duration : null }
		} catch {}
	}

	seek = (index: number, value: number, relative = false, autoPause = false, wraparound = false) => {
		try {
			if (!Number.isFinite(value)) return
			const player = this.resolve(index)?.player
			if (!player) return
			let target = relative ? player.currentTime + value : value
			if (!Number.isFinite(target)) return
			const duration = player.duration
			if (Number.isFinite(duration) && duration > 0) {
				if (relative && wraparound && duration > 60 && (target < 0 || target > duration)) {
					target = ((target % duration) + duration) % duration
				}
				target = Math.min(target, duration)
			}
			if (autoPause) player.pause?.()
			// The player's currentTime setter is what its own progress bar uses to seek the engine.
			player.currentTime = Math.max(0, target)
		} catch {
			// Unsupported players must not break shortcut or bridge event handling.
		}
	}
}

function isEngine(value: unknown): value is XiaohongshuEngine {
	return !!value && typeof value === "object" && "currentPlaybackRate" in value
}
