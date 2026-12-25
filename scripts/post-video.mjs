#!/usr/bin/env node
// 在庫の先頭の台本を動画にして X に投稿する。
//   node scripts/post-video.mjs [--id <id>] [--render-only] [--save-audio] [--out <dir>]
// 環境変数: X_API_KEY ほか (無ければ動画を作るだけ), ELEVENLABS_API_KEY (無ければ音声なし), ELEVENLABS_VOICE_ID
// 投稿したら台本に postedAt / tweetId を書く。これが二重投稿防止の記録になる。
import fs from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { ROOT } from './lib/paths.mjs'
import { loadRules } from './lib/posts.mjs'
import { createNarrator, savedNarrator } from './lib/tts.mjs'
import { renderVideo } from './lib/video-render.mjs'
import {
	composeVideoTweet,
	loadVideoConfig,
	loadVideos,
	saveVideo,
	validateVideo,
	videoQueue
} from './lib/video-script.mjs'
import { postTweet, uploadVideo, xCredentials } from './lib/x.mjs'

const { values } = parseArgs({
	options: {
		id: { type: 'string' },
		'render-only': { type: 'boolean', default: false },
		'save-audio': { type: 'boolean', default: false },
		out: { type: 'string', default: 'dist-video' }
	}
})
const queue = videoQueue(loadVideos(ROOT))
const target = values.id ? queue.find(({ data }) => data.id === values.id) : queue[0]
if (!target) {
	console.log(values.id ? `${values.id} は未投稿の台本にありません` : '未投稿の台本がありません')
	process.exit(values.id ? 1 : 0)
}

try {
	const { data } = target
	const errors = validateVideo(data, {
		limits: loadVideoConfig(ROOT).limits,
		rules: loadRules(ROOT)
	})
	if (errors.length)
		throw new Error(`台本の検証に失敗しました:\n${errors.map((e) => `  - ${e}`).join('\n')}`)

	const texts = [data.hook, ...data.points, data.cta].map((scene) => scene.narration)
	const narrate = savedNarrator(path.join(ROOT, 'editorial/videos/audio'), texts, createNarrator(), {
		save: values['save-audio']
	})
	const { file, duration, narrated } = await renderVideo(data, {
		outDir: values.out,
		narrate
	})
	console.log(`${file} (${duration.toFixed(1)} 秒, 音声${narrated ? 'あり' : 'なし'})`)
	const tweet = composeVideoTweet(data)
	console.log(`---\n${tweet}\n---`)

	const credentials = xCredentials()
	if (values['render-only'] || !credentials) {
		console.log(
			credentials
				? '動画を作っただけで、投稿はしていません'
				: 'X のシークレットが未設定のため投稿しません'
		)
	} else {
		const mediaId = await uploadVideo(fs.readFileSync(file), credentials)
		const result = await postTweet(tweet, credentials, fetch, [mediaId])
		data.x.postedAt = new Date().toISOString()
		data.x.tweetId = result.id ?? null
		saveVideo(target)
		console.log(
			result.duplicate
				? '同じ文面が投稿済みでした (投稿済みとして記録)'
				: `投稿しました: ${result.id}`
		)
		if (process.env.GITHUB_OUTPUT)
			fs.appendFileSync(process.env.GITHUB_OUTPUT, `posted=${data.id}\n`)
	}
} catch (error) {
	console.error(error.message)
	process.exit(1)
}
