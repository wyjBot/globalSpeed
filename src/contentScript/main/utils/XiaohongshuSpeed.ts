type XiaohongshuEngine = { currentPlaybackRate: number }
type XiaohongshuPlayer = { cmse?: unknown; video?: unknown }

// Xiaohongshu's player decodes with WebCodecs and feeds a MediaStream into video#video-track,
// so the video's native playbackRate is ignored. Its "cmse" engine owns the real rate: the
// currentPlaybackRate setter updates the audio player, video renderer and decoder worker.
// Neither the player nor the engine is reachable from the DOM, so catch the player's
// `this.cmse = ...` assignment. This must be installed before the page's scripts run.
export class XiaohongshuSpeed {
	private speed: number | null = null
	private engines = new Map<XiaohongshuEngine, HTMLMediaElement>()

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
		this.engines.set(engine, player.video)
		this.sync()
	}

	update = (speed: number | null) => {
		if (speed !== null && (!Number.isFinite(speed) || speed < 0.07 || speed > 16)) return
		this.speed = speed
		this.sync()
	}

	private sync = () => {
		for (const [engine, video] of this.engines) {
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
}

function isEngine(value: unknown): value is XiaohongshuEngine {
	return !!value && typeof value === "object" && "currentPlaybackRate" in value
}
