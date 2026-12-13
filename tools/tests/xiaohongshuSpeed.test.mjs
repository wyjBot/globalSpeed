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
			playbackRate = 1 // Ignored by the browser for a MediaStream, like the affected player.
		}
		class Engine {
			rate = 1
			writes = []
			get currentPlaybackRate() { return this.rate }
			set currentPlaybackRate(rate) { this.rate = rate; this.writes.push(rate) }
		}
		// Compiled like the site's bundle: plain assignments, not class fields.
		function Player() { this.cmse = null; this.video = new Video() }
		Player.prototype.init = function () { this.cmse = new Engine(); return this }
		Player.prototype.destroy = function () { this.cmse = null; this.video.isConnected = false }
		globalThis.HTMLMediaElement = Video
		globalThis.MediaStream = MediaStream
		;({ MediaStream, Video, Engine, Player })
	`)
	const source = readFileSync(resolve(import.meta.dirname, "../../src/contentScript/main/utils/XiaohongshuSpeed.ts"), "utf8")
	const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
	const exports = {}
	realm.run(`(function (exports) {\n${outputText}\n})`)(exports)
	return { page, adapter: new exports.XiaohongshuSpeed() }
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
