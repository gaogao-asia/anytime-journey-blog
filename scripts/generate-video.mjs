#!/usr/bin/env node
// 動画の台本の在庫が足りなければ 1 本作る。
//   node scripts/generate-video.mjs [--force]
// 環境変数: ANTHROPIC_API_KEY, ANTHROPIC_MODEL, POST_FIXTURE (実 API の代わりに使う JSON)
import fs from 'node:fs'
import { parseArgs } from 'node:util'
import { createModelCaller, describeApiError } from './lib/llm.mjs'
import { ROOT } from './lib/paths.mjs'
import { VIDEO_SCHEMA, generateVideo } from './lib/video-script.mjs'

const { values } = parseArgs({ options: { force: { type: 'boolean', default: false } } })
try {
	// モデルの呼び出しは、在庫が足りないときだけ用意する
	const callModel = (request) => createModelCaller(process.env, VIDEO_SCHEMA)(request)
	const created = await generateVideo({
		root: ROOT,
		callModel,
		force: values.force,
		log: console.log
	})
	if (created) console.log(`台本を作りました: ${created.data.id}「${created.data.title}」`)
	if (process.env.GITHUB_OUTPUT)
		fs.appendFileSync(process.env.GITHUB_OUTPUT, `created=${created?.data.id ?? ''}\n`)
} catch (error) {
	console.error(`台本を作れませんでした: ${describeApiError(error)}`)
	process.exit(1)
}
