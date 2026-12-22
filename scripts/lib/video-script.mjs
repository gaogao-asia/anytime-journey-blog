// 短い縦型動画の台本 (editorial/videos/<id>.json): 在庫の読み書き、ネタ選び、生成、検証
import fs from 'node:fs'
import path from 'node:path'
import YAML from 'yaml'
import { jstDate } from './dates.mjs'
import { MAX_ATTEMPTS, ValidationFailure } from './generate.mjs'
import { paths, postUrl } from './paths.mjs'
import { loadPosts, loadRules } from './posts.mjs'
import { buildRetryPrompt } from './prompt.mjs'
import { findBannedPhrases } from './validate.mjs'
import { normalizeHashtags, weightedLength } from './x.mjs'

export const LP_URL = 'https://anytimejourney.net/'
const videosDir = (root) => path.join(root, 'editorial/videos')

export const loadVideoConfig = (root) =>
	YAML.parse(fs.readFileSync(path.join(root, 'editorial/video.yaml'), 'utf8'))

/** 台本を id (作った日) の順に読む */
export function loadVideos(root) {
	const dir = videosDir(root)
	if (!fs.existsSync(dir)) return []
	return fs
		.readdirSync(dir)
		.filter((name) => name.endsWith('.json'))
		.sort()
		.map((name) => ({
			file: path.join(dir, name),
			data: JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))
		}))
}

/** まだ投稿していない台本。先頭から 1 本ずつ投稿する */
export const videoQueue = (videos) => videos.filter(({ data }) => !data.x.postedAt)

/** 投稿文: 本文 / ハッシュタグ / 計測パラメータ付き URL */
export function composeVideoTweet({ id, source, x }, env = process.env) {
	const url = new URL(source.kind === 'article' ? postUrl(source.ref, env) : LP_URL)
	url.search = new URLSearchParams({
		utm_source: 'x',
		utm_medium: 'video',
		utm_campaign: id
	}).toString()
	return [x.text.trim(), normalizeHashtags(x.hashtags).join(' '), url.href]
		.filter(Boolean)
		.join('\n')
}

/** 全角を 1、半角を 0.5 と数えた長さ */
export const displayWidth = (text) =>
	[...String(text)].reduce((sum, c) => sum + (c.codePointAt(0) <= 0xff ? 0.5 : 1), 0)

export function validateVideo(video, { limits, rules }) {
	const errors = []
	const { hook, points, cta } = video
	const fit = (label, text, max) => {
		if (!String(text ?? '').trim()) errors.push(`${label}: 空です`)
		else if (displayWidth(text) > max)
			errors.push(`${label}「${text}」: 全角 ${displayWidth(text)} 字 (上限 ${max} 字)`)
	}
	const count = (label, list, min, max) => {
		if (list.length < min || list.length > max)
			errors.push(`${label}: ${min}〜${max} 個にしてください (${list.length} 個)`)
	}
	count('hook.lines', hook.lines, 1, 3)
	count('points', points, 2, 4)
	count('cta.lines', cta.lines, 1, 2)
	hook.lines.forEach((line) => fit('hook.lines', line, limits.hook_line_max))
	cta.lines.forEach((line) => fit('cta.lines', line, limits.hook_line_max))
	points.forEach((point, i) => {
		fit(`points[${i}].heading`, point.heading, limits.heading_max)
		count(`points[${i}].lines`, point.lines, 1, 3)
		point.lines.forEach((line) => fit(`points[${i}].lines`, line, limits.line_max))
	})
	const scenes = [hook, ...points, cta]
	scenes.forEach((scene, i) =>
		fit(`${i + 1} 番目のナレーション`, scene.narration, limits.narration_max)
	)
	const total = scenes.reduce((sum, scene) => sum + displayWidth(scene.narration), 0)
	if (total > limits.narration_total_max) {
		errors.push(`ナレーションの合計: ${total} 字 (上限 ${limits.narration_total_max} 字)`)
	}

	if (!video.x.text.trim()) errors.push('X 投稿文: 空です')
	if (/https?:\/\/|[#＃]\S/.test(video.x.text))
		errors.push('X 投稿文: URL とハッシュタグは書かないでください')
	const weighted = weightedLength(composeVideoTweet(video, {}))
	if (weighted > rules.limits.x_weighted_max)
		errors.push(`X 投稿文: ${weighted} (上限 ${rules.limits.x_weighted_max})`)

	const text = [
		video.title,
		...scenes.flatMap((scene) => [
			`${scene.heading ?? ''}。${scene.lines.join('')}`,
			scene.narration
		]),
		video.x.text,
		normalizeHashtags(video.x.hashtags).join(' ')
	].join('\n')
	errors.push(
		...findBannedPhrases(text, rules.banned).map(
			(found) => `禁止表現「${found.phrase}」: ${found.reason}`
		)
	)
	return errors
}

const SCENE = (extra = {}, description) => ({
	type: 'object',
	description,
	properties: {
		...extra,
		lines: {
			type: 'array',
			items: { type: 'string' },
			description: '画面に出す文字。1 要素が 1 行'
		},
		narration: { type: 'string', description: '読み上げる文' }
	},
	required: [...Object.keys(extra), 'lines', 'narration'],
	additionalProperties: false
})

export const VIDEO_SCHEMA = {
	type: 'object',
	properties: {
		title: { type: 'string', description: '管理用の短いタイトル' },
		hook: SCENE({}, '最初の場面'),
		points: { type: 'array', items: SCENE({ heading: { type: 'string', description: '見出し' } }) },
		cta: SCENE({}, '最後の場面'),
		x_text: { type: 'string', description: 'X の投稿文。URL とハッシュタグは含めない' },
		x_hashtags: {
			type: 'array',
			items: { type: 'string' },
			description: 'ハッシュタグ 2 個まで。# は付けない'
		}
	},
	required: ['title', 'hook', 'points', 'cta', 'x_text', 'x_hashtags'],
	additionalProperties: false
}

export const videoSystemPrompt = (
	limits
) => `あなたは、ジム習慣アプリ「Fitness Journey」の公式 X アカウントで流す、30 秒前後の縦型動画の台本を書く構成作家です。見る人はジム初心者から中級者で、多くは音を出さずにタイムラインを眺めています。台本は人の確認を経ずに公開されることがあるので、正確で安全であることを面白さより優先します。

# 構成
- hook: 最初の 1 枚。見る人が自分のことだと感じる悩みや疑問を 1 つだけ出します。動画の一覧でもこの画面が見えるので、画面の文字だけで何の話かわかるようにします。
- points: 2〜4 場面。hook への答えを、すぐ試せる具体性で 1 場面に 1 つずつ伝えます。
- cta: 最後の 1 枚。内容に合った自然な一言で、アプリでの記録や確認につなげます。

# 画面の文字 (lines, heading)
- 音が無くても内容が伝わるように書きます。ナレーションの丸写しではなく、要点だけにします。
- 1 要素が 1 行です。意味の切れ目で行を分け、単語の途中で切りません。
- 上限 (全角換算、半角は 0.5 字): hook と cta の 1 行は ${limits.hook_line_max} 字で、hook は 3 行、cta は 2 行まで。heading は ${limits.heading_max} 字。points の 1 行は ${limits.line_max} 字で 3 行まで。
- 絵文字は使いません (画像にするときに表示できません)。

# ナレーション (narration)
- 話し言葉の「です・ます」で、1 場面 ${limits.narration_max} 字以内、全体で ${limits.narration_total_max} 字以内。
- 音声合成で読み上げます。読み間違えやすい漢字や記号は、ひらがなや言葉で書きます (例: 「2〜3回」は「2、3回」、「Fitness Journey」は「フィットネスジャーニー」)。

# 守ること
- 渡された素材に書かれていることだけを使います。数値、統計、機能、体験談を付け足しません。
- 体重の減少や体型の変化、健康への効果を約束しません。「必ず」「絶対」や最上級の表現も使いません。
- 特定のジムの運営会社と関係があるように見せません。

# X の投稿文 (x_text)
動画を再生したくなる一言と、要点を短く。90 字以内で、URL とハッシュタグは入れません (別の項目とスクリプトが付けます)。`

/** 次に作る台本の素材。まだ動画にしていない最新の記事か、使った回数の少ないアプリのネタ */
export function pickVideoSource(videos, posts, config) {
	const used = (kind) =>
		videos.filter(({ data }) => data.source.kind === kind).map(({ data }) => data.source.ref)
	const usedArticles = new Set(used('article'))
	const article = posts
		.filter((p) => p.data.generated === true && !p.data.draft && !usedArticles.has(p.slug))
		.at(-1)
	if (config.rotation[videos.length % config.rotation.length] === 'article' && article) {
		return {
			kind: 'article',
			ref: article.slug,
			material: `# ${article.data.title}\n\n${article.body}`
		}
	}
	const appUses = used('app')
	const times = (topic) => appUses.filter((ref) => ref === topic.id).length
	const topic = [...config.app_topics].sort((a, b) => times(a) - times(b))[0]
	return {
		kind: 'app',
		ref: topic.id,
		material: `# アプリの機能: ${topic.title}\n\n${topic.facts
			.map((fact) => `- ${fact}`)
			.join('\n')}`
	}
}

/** 在庫が足りなければ台本を 1 本作って保存する。戻り値は作った台本、足りていれば null */
export async function generateVideo({ root, callModel, date, force = false, log = () => {} }) {
	const config = loadVideoConfig(root)
	const videos = loadVideos(root)
	const stock = videoQueue(videos).length
	if (stock >= config.min_stock && !force) {
		log(`在庫が ${stock} 本あるため、台本は作りません`)
		return null
	}
	const today = jstDate(date ?? new Date()).compact
	const sameDay = videos.filter(({ data }) => data.id.startsWith(`v${today}`)).length
	const id = `v${today}${String(sameDay + 1).padStart(2, '0')}`
	const { kind, ref, material } = pickVideoSource(videos, loadPosts(root), config)
	log(`${id}: ${kind} / ${ref}`)

	const rules = loadRules(root)
	const system = [{ type: 'text', text: videoSystemPrompt(config.limits) }]
	const recent = videos.slice(-10).map(({ data }) => `- ${data.hook.lines.join('')}`)
	const messages = [
		{
			role: 'user',
			content: [
				'次の素材から、動画の台本を 1 本書いてください。',
				...(recent.length ? ['', '最近の動画の hook (似た言い回しは避ける):', ...recent] : []),
				'',
				'<素材>',
				material,
				'</素材>'
			].join('\n')
		}
	]
	let errors = []
	for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
		const { data: draft, assistantContent } = await callModel({ system, messages })
		const { x_text: text, x_hashtags: hashtags, title, hook, points, cta } = draft
		const video = {
			id,
			source: { kind, ref },
			title,
			hook,
			points,
			cta,
			x: { text, hashtags: hashtags.slice(0, 2) }
		}
		errors = validateVideo(video, { limits: config.limits, rules })
		if (errors.length === 0) {
			const file = path.join(videosDir(root), `${id}.json`)
			saveVideo({ file, data: video })
			return { file, data: video }
		}
		log(`検証エラー (${attempt} 回目):\n${errors.map((e) => `  - ${e}`).join('\n')}`)
		messages.push(
			{ role: 'assistant', content: assistantContent },
			{ role: 'user', content: buildRetryPrompt(errors) }
		)
	}
	throw new ValidationFailure(errors)
}

export function saveVideo({ file, data }) {
	fs.mkdirSync(path.dirname(file), { recursive: true })
	fs.writeFileSync(file, `${JSON.stringify(data, null, '\t')}\n`)
}
