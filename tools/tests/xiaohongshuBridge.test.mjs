import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import test from "node:test"
import { runInNewContext } from "node:vm"
import ts from "typescript"

function load(path, imports, globals) {
	const source = readFileSync(resolve(import.meta.dirname, "../..", path), "utf8")
	const { outputText } = ts.transpileModule(source, {
		compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
	})
	const exports = {}
	runInNewContext(outputText, {
		exports,
		require(name) {
			if (!(name in imports)) throw new Error(`Missing import: ${name}`)
			return imports[name]
		},
		...globals,
	})
	return exports
}

// The adapter patches Object.prototype of its own realm, so each test gets a fresh context
// and builds the page's objects inside it.
function setup() {
	const realm = runInNewContext(`({ run: (code) => (0, eval)(code) })`)
	const page = realm.run(`
		class MediaStream {}
		class Video {
			srcObject = new MediaStream()
			isConnected = true
			// Ignored by the browser for a MediaStream, like the affected player.
			playbackRate = 1
			currentTime = 3
		}
		class Engine {
			rate = 1
			writes = []
			get currentPlaybackRate() { return this.rate }
			set currentPlaybackRate(rate) { this.rate = rate; this.writes.push(rate) }
		}
		const media = []
		// Compiled like the site's bundle: plain assignments, not class fields.
		function Player() { this.cmse = null; this.video = new Video(); this.position = 10; this.duration = 100; this.seeks = []; this.paused = false; media.push(this.video) }
		Object.defineProperty(Player.prototype, "currentTime", {
			get() { return this.position },
			set(time) { this.position = time; this.seeks.push(time) },
		})
		Player.prototype.init = function () { this.cmse = new Engine(); return this }
		Player.prototype.pause = function () { this.paused = true }
		Player.prototype.destroy = function () { this.cmse = null; this.video.isConnected = false }
		globalThis.HTMLMediaElement = Video
		globalThis.MediaStream = MediaStream
		globalThis.document = { querySelectorAll: () => media }
		;({ MediaStream, Video, Engine, Player, media, document: globalThis.document })
	`)
	const source = readFileSync(resolve(import.meta.dirname, "../../src/contentScript/main/utils/XiaohongshuBridge.ts"), "utf8")
	const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
	const exports = {}
	realm.run(`(function (exports) {\n${outputText}\n})`)(exports)
	return { page, adapter: new exports.XiaohongshuBridge() }
}

test("speed reaches the engine, not the ignored video property", () => {
	const { page, adapter } = setup()
	const player = new page.Player().init()
	adapter.update(2.5)
	assert.equal(player.cmse.currentPlaybackRate, 2.5)
	assert.equal(player.video.playbackRate, 1)
	adapter.update(2.5)
	assert.deepEqual([...player.cmse.writes], [2.5], "matching rates must not be rewritten")
	adapter.update(0.5)
	assert.equal(player.cmse.currentPlaybackRate, 0.5)
})

test("engines created after the speed was set get it immediately", () => {
	const { page, adapter } = setup()
	adapter.update(3)
	const first = new page.Player().init()
	assert.equal(first.cmse.currentPlaybackRate, 3)
	const engine = first.cmse
	first.destroy()
	const second = new page.Player().init()
	assert.equal(second.cmse.currentPlaybackRate, 3)
	adapter.update(1.5)
	assert.equal(engine.currentPlaybackRate, 3, "destroyed players are dropped")
	assert.equal(second.cmse.currentPlaybackRate, 1.5)
})

test("site resets are corrected on the next sync, and disable stops forcing", () => {
	const { page, adapter } = setup()
	const player = new page.Player().init()
	adapter.update(2)
	player.cmse.currentPlaybackRate = 1
	adapter.update(2)
	assert.equal(player.cmse.currentPlaybackRate, 2)
	adapter.update(null)
	player.cmse.currentPlaybackRate = 1.25
	adapter.update(null)
	assert.equal(player.cmse.currentPlaybackRate, 1.25)
})

test("native players and invalid rates are left alone", () => {
	const { page, adapter } = setup()
	const player = new page.Player().init()
	player.video.srcObject = null
	adapter.update(2)
	assert.equal(player.cmse.currentPlaybackRate, 1)
	player.video.srcObject = new page.MediaStream()
	for (const rate of [undefined, "2", NaN, Infinity, 0, -1, 17]) adapter.update(rate)
	assert.deepEqual([...player.cmse.writes], [])
})

test("the hook keeps the site's own reads and writes of cmse working", () => {
	const { page } = setup()
	const player = new page.Player()
	assert.equal(player.cmse, null)
	assert.equal(Object.keys(player).includes("cmse"), true)
	const engine = new page.Engine()
	player.cmse = engine
	assert.equal(player.cmse, engine)
	assert.equal({}.cmse, undefined, "other objects are unaffected")
})

test("seeks use the player's timeline, not the ignored video currentTime", () => {
	const { page, adapter } = setup()
	const player = new page.Player().init()
	adapter.seek(0, 10, true)
	assert.equal(player.currentTime, 20)
	assert.equal(player.video.currentTime, 3)
	adapter.seek(0, -5, true)
	assert.equal(player.currentTime, 15)
	adapter.seek(0, 42)
	assert.equal(player.currentTime, 42)
	assert.deepEqual({ ...adapter.readTimeline(0) }, { currentTime: 42, duration: 100 })
})

test("seeks clamp to the timeline, wrap around when asked, and can pause first", () => {
	const { page, adapter } = setup()
	const player = new page.Player().init()
	adapter.seek(0, -50, true)
	assert.equal(player.currentTime, 0)
	adapter.seek(0, 500)
	assert.equal(player.currentTime, 100)
	player.position = 95
	adapter.seek(0, 10, true, false, true)
	assert.equal(player.currentTime, 5)
	adapter.seek(0, 1, true, true)
	assert.equal(player.paused, true)
	player.duration = Infinity
	assert.equal(adapter.readTimeline(0).duration, null)
})

test("seeks ignore destroyed players, native media and invalid input", () => {
	const { page, adapter } = setup()
	const stale = new page.Player().init()
	stale.cmse = new page.Engine()
	stale.cmse = null
	const native = new page.Player().init()
	native.video.srcObject = null
	for (const [index, value] of [
		[0, 5],
		[1, 5],
		[2, 5],
		[-1, 5],
		[0.5, 5],
		[0, NaN],
		[0, Infinity],
	])
		adapter.seek(index, value, true)
	assert.deepEqual([...stale.seeks, ...native.seeks], [])
	assert.equal(adapter.readTimeline(0), undefined)
	assert.equal(adapter.readTimeline(1), undefined)
})

test("the isolated timeline bridge round-trips seeks and reads through Stratum", () => {
	const { page, adapter } = setup()
	const player = new page.Player().init()
	const server = {
		initialized: true,
		msgCbs: new Set(),
		send(message) {
			if (message.type === "XIAOHONGSHU_SEEK") adapter.seek(message.index, message.value, message.relative, message.autoPause, message.wraparound)
			if (message.type === "XIAOHONGSHU_TIME") {
				const reply = JSON.parse(JSON.stringify({ type: message.type, index: message.index, timeline: adapter.readTimeline(message.index) }))
				for (const cb of this.msgCbs) cb(reply)
			}
		},
	}
	const bridge = load(
		"src/contentScript/isolated/utils/siteAdapters/XiaohongshuTimeline.ts",
		{ "@/globalVar": { gvar: { os: { stratumServer: server } } }, "./xiaohongshu": { IS_XIAOHONGSHU: true } },
		{ document: page.document, MediaStream: page.MediaStream },
	)
	assert.equal(bridge.requestXiaohongshuSeek(player.video, 10, true), true)
	assert.equal(player.currentTime, 20)
	assert.deepEqual({ ...bridge.getXiaohongshuTimeline(player.video) }, { currentTime: 20, duration: 100 })
	assert.equal(server.msgCbs.size, 0)
	player.video.srcObject = null
	assert.equal(bridge.requestXiaohongshuSeek(player.video, 10, true), false, "native media keeps the normal seek path")
})

function syncEnv({ xiaohongshu = true } = {}) {
	const messages = []
	const server = { initialized: true, initCbs: new Set(), send: (msg) => messages.push(msg) }
	const tower = { forceSpeedCallbacks: new Set(), applySpeedToAll() {}, media: { isEmpty: () => true } }
	const events = { addEventListener() {}, removeEventListener() {} }
	const { SpeedSync } = load(
		"src/contentScript/isolated/SpeedSync.ts",
		{
			"@/globalVar": { gvar: { os: { stratumServer: server, mediaTower: tower } } },
			"@/utils/configUtils": { conformSpeed: (speed) => Math.max(0.07, Math.min(16, Math.round(speed * 100) / 100)) },
			"@/utils/helper": { between: (a, b, value) => value >= a && value <= b },
			"./utils/siteAdapters/douyin": { IS_DOUYIN: false },
			"./utils/siteAdapters/xiaohongshu": { IS_XIAOHONGSHU: xiaohongshu },
			"./utils/siteAdapters/youtube": { IS_YOUTUBE: false },
		},
		{ window: events, document: events, setInterval: () => 1, clearInterval() {}, setTimeout() {} },
	)
	const sync = new SpeedSync()
	sync.latest = { speed: 2, freePitch: false }
	return { sync, messages }
}

test("bridge sends the effective speed on Xiaohongshu and null on disable", () => {
	const { sync, messages } = syncEnv()
	sync.update()
	assert.deepEqual({ ...messages.at(-1) }, { type: "XIAOHONGSHU_SPEED", speed: 2 })
	sync.processTemporarySpeed(2)
	assert.equal(messages.at(-1).speed, 4)
	delete sync.latest
	sync.update()
	assert.deepEqual({ ...messages.at(-1) }, { type: "XIAOHONGSHU_SPEED", speed: null })
})

test("other hosts do not send Xiaohongshu bridge messages", () => {
	const { sync, messages } = syncEnv({ xiaohongshu: false })
	sync.update()
	sync.release()
	assert.equal(messages.length, 0)
})
