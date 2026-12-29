import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { ROOT } from '../scripts/lib/paths.mjs'
import { loadPosts, loadRules } from '../scripts/lib/posts.mjs'
import {
	composeVideoTweet,
	displayWidth,
	generateVideo,
	loadVideoConfig,
	loadVideos,
	pickVideoSource,
	validateVideo,
	videoQueue
} from '../scripts/lib/video-script.mjs'
import { createNarrator, savedNarrator } from '../scripts/lib/tts.mjs'
import { postTweet, uploadVideo } from '../scripts/lib/x.mjs'

const ctx = { limits: loadVideoConfig(ROOT).limits, rules: loadRules(ROOT) }
const sample = () => structuredClone(loadVideos(ROOT)[0].data)
const credentials = { apiKey: 'ck', apiSecret: 'cs', accessToken: 'at', accessTokenSecret: 'ts' }

/** 必要なファイルだけを持つ一時ディレクトリ */
function tempRoot() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'video-'))
	fs.mkdirSync(path.join(root, 'editorial'))
	fs.mkdirSync(path.join(root, 'src/content/blog'), { recursive: true })
	for (const file of ['editorial/video.yaml', 'editorial/rules.yaml']) {
		fs.copyFileSync(path.join(ROOT, file), path.join(root, file))
	}
	return root
}

test('リポジトリの台本はすべて検証を通る', () => {
	for (const { data } of loadVideos(ROOT)) assert.deepEqual(validateVideo(data, ctx), [], data.id)
})

test('長すぎる行、禁止表現、URL 入りの投稿文を見つける', () => {
	const video = sample()
	video.hook.lines = ['とても長くて画面に収まらない一行です']
	video.points[0].narration = '誰でも必ず痩せる方法です。'
	video.x.text = '見てね https://example.com'
	const errors = validateVideo(video, ctx).join('\n')
	assert.match(errors, /hook\.lines/)
	assert.match(errors, /禁止表現/)
	assert.match(errors, /URL とハッシュタグ/)
	assert.equal(displayWidth('2〜3回'), 3)
})

test('投稿文のリンク: 記事は記事へ、アプリ紹介は LP へ', () => {
	const video = { ...sample(), id: 'v1' }
	video.source = { kind: 'article', ref: '2026122201' }
	const env = { SITE_URL: 'https://blog.example' }
	assert.match(
		composeVideoTweet(video, env),
		/https:\/\/blog\.example\/post\/2026122201\/\?utm_source=x&utm_medium=video&utm_campaign=v1$/
	)
	video.source = { kind: 'app', ref: 'crowd' }
	assert.match(composeVideoTweet(video, env), /https:\/\/anytimejourney\.net\/\?utm_source=x/)
})

test('素材: 使っていない最新の記事と、使った回数の少ないネタを選ぶ', () => {
	const config = {
		rotation: ['article', 'app'],
		app_topics: ['a', 'b'].map((id) => ({ id, title: id, facts: ['x'] }))
	}
	const posts = ['1', '2'].map((slug) => ({
		slug,
		body: '',
		data: { title: slug, generated: true }
	}))
	const videos = []
	const picked = []
	for (let i = 0; i < 6; i += 1) {
		const source = pickVideoSource(videos, posts, config)
		picked.push(source.ref)
		videos.push({ data: { source } })
	}
	// 記事が尽きたらアプリ紹介で埋める
	assert.deepEqual(picked, ['2', 'a', '1', 'b', 'a', 'b'])
})

test('台本の生成: 検証に落ちたら作り直し、在庫が足りていれば作らない', async () => {
	const root = tempRoot()
	const { title, hook, points, cta, x } = sample()
	const good = { title, hook, points, cta, x_text: x.text, x_hashtags: x.hashtags }
	const drafts = [{ ...good, x_text: '' }, good, good]
	let calls = 0
	const callModel = async () => ({ data: drafts[calls++], assistantContent: '{}' })
	const options = { root, callModel, date: '2026-12-24' }
	assert.equal((await generateVideo(options)).data.id, 'v2026122401')
	assert.equal(calls, 2)
	assert.equal((await generateVideo(options)).data.id, 'v2026122402')
	assert.equal(await generateVideo(options), null)
	assert.equal(calls, 3)

	const [first] = loadVideos(root)
	first.data.x.postedAt = '2026-12-24T10:23:00Z'
	assert.deepEqual(
		videoQueue([first, ...loadVideos(root).slice(1)]).map(({ data }) => data.id),
		['v2026122402']
	)
})

test('uploadVideo: 分割して送り、変換が終わるまで待つ', async () => {
	const calls = []
	const replies = [
		{ data: { id: '99' } },
		null,
		null,
		{ data: { id: '99', processing_info: { state: 'pending', check_after_secs: 1 } } },
		{ data: { processing_info: { state: 'in_progress', check_after_secs: 2 } } },
		{ data: { processing_info: { state: 'succeeded' } } }
	]
	const fetchImpl = async (url, init) => {
		calls.push({ url, ...init })
		const reply = replies.shift()
		return { ok: true, status: 200, text: async () => (reply ? JSON.stringify(reply) : '') }
	}
	const waits = []
	const size = 5 * 1024 * 1024
	const id = await uploadVideo(Buffer.alloc(size), credentials, {
		fetchImpl,
		sleep: async (ms) => waits.push(ms)
	})
	assert.equal(id, '99')
	assert.deepEqual(waits, [1000, 2000])
	assert.deepEqual(JSON.parse(calls[0].body), {
		media_type: 'video/mp4',
		media_category: 'tweet_video',
		total_bytes: size
	})
	assert.deepEqual(
		calls.map((c) => `${c.method} ${c.url.replace('https://api.x.com/2/media/upload', '')}`),
		[
			'POST /initialize',
			'POST /99/append',
			'POST /99/append',
			'POST /99/finalize',
			'GET ?command=STATUS&media_id=99',
			'GET ?command=STATUS&media_id=99'
		]
	)
	assert.equal(calls[2].body.get('segment_index'), '1')
	assert.equal(calls[1].body.get('media').size + calls[2].body.get('media').size, size)
})

test('uploadVideo: X 側の変換の失敗と HTTP エラーは例外にする', async () => {
	const failed = async (url) => ({
		ok: true,
		status: 200,
		text: async () =>
			JSON.stringify({
				data: {
					id: '1',
					processing_info: url.endsWith('finalize') ? { state: 'failed' } : undefined
				}
			})
	})
	await assert.rejects(
		uploadVideo(Buffer.alloc(1), credentials, { fetchImpl: failed }),
		/変換に失敗/
	)
	const forbidden = async () => ({ ok: false, status: 403, text: async () => 'Forbidden' })
	await assert.rejects(
		uploadVideo(Buffer.alloc(1), credentials, { fetchImpl: forbidden }),
		/HTTP 403/
	)
})

test('postTweet: 動画を付けて投稿する', async () => {
	let body
	const fetchImpl = async (_url, init) => {
		body = JSON.parse(init.body)
		return { ok: true, status: 201, text: async () => '{"data":{"id":"5"}}' }
	}
	assert.deepEqual(await postTweet('x', credentials, fetchImpl, ['99']), { id: '5' })
	assert.deepEqual(body, { text: 'x', media: { media_ids: ['99'] } })
})

test('読み上げ: 日本語を指定し、キーが無ければ使わない', async () => {
	assert.equal(createNarrator({}), null)
	let body
	const fetchImpl = async (_url, init) => {
		body = JSON.parse(init.body)
		return { ok: true, arrayBuffer: async () => new ArrayBuffer(2) }
	}
	const audio = await createNarrator({ ELEVENLABS_API_KEY: 'k' }, fetchImpl)('脚トレ')
	assert.equal(audio.length, 2)
	assert.equal(body.language_code, 'ja')
	assert.notEqual(body.model_id, 'eleven_multilingual_v2')
})

test('読み上げの保存: 同じ文は保存した音声を使い、キーも要らない', async () => {
	const dir = path.join(tempRoot(), 'audio')
	let calls = 0
	const narrate = async (text) => Buffer.from(`${text}${(calls += 1)}`)
	assert.equal(savedNarrator(dir, ['あ'], null), null)
	await savedNarrator(dir, ['あ'], narrate, { save: true })('あ')
	assert.equal(String(await savedNarrator(dir, ['あ'], null)('あ')), 'あ1')
	assert.equal(savedNarrator(dir, ['あ', 'い'], null), null)
	assert.equal(calls, 1)
})

test('記事に載せる動画: 実体と表紙があり、元の記事が存在する', () => {
	const slugs = new Set(loadPosts(ROOT).map(({ slug }) => slug))
	const scripts = loadVideos(ROOT).filter(({ data }) => data.web)
	assert.ok(scripts.length > 0)
	for (const { data } of scripts) {
		assert.equal(data.source.kind, 'article', data.id)
		assert.ok(slugs.has(data.source.ref), data.id)
		assert.ok(data.web.duration > 0, data.id)
		for (const ext of ['mp4', 'jpg'])
			assert.ok(fs.existsSync(path.join(ROOT, 'public/videos', `${data.id}.${ext}`)), data.id)
	}
})
