// 台本を縦型動画 (1080x1920, H.264/AAC) にする。文字は satori + resvg で透過 PNG にし、ffmpeg で動きを付けてつなぐ
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { Resvg } from '@resvg/resvg-js'
import satori from 'satori'
import { ROOT } from './paths.mjs'
import { displayWidth } from './video-script.mjs'

const run = promisify(execFile)
const W = 1080
const H = 1920
const SIDE = 80
const FPS = 30
const ACCENT = '#fc5304'
const INK = '#181a20'
/** 音声が無いとき、または短いときの場面の長さ (秒) */
const MIN_SCENE = 2.8
const FADE = 0.35

const h = (style, children, type = 'div', props = {}) => ({
	type,
	props: { ...props, style: { display: 'flex', ...style }, children }
})
const column = (style, children) => h({ flexDirection: 'column', ...style }, children)
/** 1 行に収まる最大の文字サイズ */
const fitSize = (lines, max, width = W - SIDE * 2) =>
	Math.min(max, Math.floor(width / Math.max(...lines.map(displayWidth), 1)) - 1)

let assets
const loadAssets = () =>
	(assets ??= (async () => ({
		font: await fs.readFile(
			path.join(ROOT, 'src/assets/fonts/noto-sans-jp-japanese-700-normal.woff')
		),
		logo: `data:image/png;base64,${(
			await fs.readFile(path.join(ROOT, 'public/app/logo-square.png'))
		).toString('base64')}`
	}))())

async function png(children, background = 'transparent') {
	const { font } = await loadAssets()
	const tree = column(
		{ width: W, height: H, position: 'relative', fontFamily: 'JP', color: INK, background },
		children
	)
	const svg = await satori(tree, {
		width: W,
		height: H,
		fonts: [{ name: 'JP', data: font, weight: 700, style: 'normal' }]
	})
	return new Resvg(svg).render().asPng()
}

const at = (top, style, children) =>
	column({ position: 'absolute', left: SIDE, top, width: W - SIDE * 2, ...style }, children)
const bigLines = (lines, size, style = {}) =>
	lines.map((line) => h({ fontSize: size, lineHeight: 1.35, whiteSpace: 'nowrap', ...style }, line))
/** ロゴは透過 PNG なので、どの背景でも見えるように白い角丸の上に置く */
const logoTile = (logo, size) =>
	h(
		{
			width: size,
			height: size,
			borderRadius: size * 0.24,
			background: '#fff',
			alignItems: 'center',
			justifyContent: 'center'
		},
		[
			h({ width: size * 0.8, height: size * 0.8 }, undefined, 'img', {
				src: logo,
				width: size * 0.8,
				height: size * 0.8
			})
		]
	)
const brand = (logo, color) =>
	h({ position: 'absolute', left: SIDE, top: 150, alignItems: 'center' }, [
		logoTile(logo, 84),
		h({ fontSize: 40, marginLeft: 22, color }, 'Fitness Journey')
	])
/** 何場面目かを示す帯 */
const progress = (index, total, on, off) =>
	h(
		{
			position: 'absolute',
			left: SIDE,
			top: 90,
			width: W - SIDE * 2,
			justifyContent: 'space-between'
		},
		Array.from({ length: total }, (_, i) =>
			h({
				width: (W - SIDE * 2 - (total - 1) * 12) / total,
				height: 10,
				borderRadius: 5,
				background: i <= index ? on : off
			})
		)
	)

/** 場面ごとの { 背景, 順に現れる層 }。X の画面で隠れやすい上下の端には文字を置かない */
async function sceneLayers(video) {
	const { logo } = await loadAssets()
	const total = video.points.length + 2
	const scenes = []

	const hookSize = fitSize(video.hook.lines, 116)
	scenes.push({
		// 最初のコマが一覧のサムネイルになるので、文字は背景に含めて最初から見せる
		background: await png(
			[
				progress(0, total, '#fff', 'rgba(255,255,255,.35)'),
				brand(logo, '#fff'),
				at(
					960 - (video.hook.lines.length * hookSize * 1.35) / 2,
					{ color: '#fff' },
					bigLines(video.hook.lines, hookSize)
				),
				h({
					position: 'absolute',
					left: SIDE,
					top: 1480,
					width: 160,
					height: 12,
					borderRadius: 6,
					background: '#fff'
				})
			],
			`linear-gradient(160deg, #ff7a3c 0%, ${ACCENT} 55%, #c93c00 100%)`
		),
		layers: []
	})

	for (const [i, point] of video.points.entries()) {
		const size = fitSize(point.lines, 66, W - SIDE * 2 - 120)
		scenes.push({
			background: await png(
				[
					progress(i + 1, total, ACCENT, '#e4e4ea'),
					brand(logo, INK),
					h(
						{
							position: 'absolute',
							right: SIDE - 10,
							top: 400,
							fontSize: 420,
							lineHeight: 1,
							color: '#ffe3d6'
						},
						String(i + 1)
					)
				],
				'#fafafc'
			),
			layers: [
				await png([
					at(720, {}, [
						h({ width: 120, height: 14, borderRadius: 7, background: ACCENT, marginBottom: 28 }),
						...bigLines([point.heading], fitSize([point.heading], 92))
					])
				]),
				...(await Promise.all(
					point.lines.map((line, n) =>
						png([
							at(960 + n * 186, {}, [
								h(
									{
										height: 156,
										alignItems: 'center',
										background: '#fff',
										borderRadius: 32,
										border: '3px solid #ececf2',
										paddingLeft: 40
									},
									[
										h({
											width: 14,
											height: 70,
											borderRadius: 7,
											background: ACCENT,
											marginRight: 30
										}),
										h({ fontSize: size, whiteSpace: 'nowrap' }, line)
									]
								)
							])
						])
					)
				))
			]
		})
	}

	scenes.push({
		background: await png(
			[progress(total - 1, total, ACCENT, 'rgba(255,255,255,.25)')],
			`linear-gradient(200deg, #3a2015 0%, ${INK} 60%)`
		),
		layers: [
			await png([
				at(560, { alignItems: 'center' }, [
					logoTile(logo, 220),
					column(
						{ alignItems: 'center', marginTop: 60, color: '#fff' },
						bigLines(video.cta.lines, fitSize(video.cta.lines, 92))
					)
				])
			]),
			await png([
				at(1200, { alignItems: 'center' }, [
					h(
						{
							background: ACCENT,
							color: '#fff',
							fontSize: 50,
							borderRadius: 999,
							padding: '30px 70px'
						},
						'Fitness Journey で検索'
					),
					h(
						{ color: 'rgba(255,255,255,.75)', fontSize: 34, marginTop: 34 },
						'App Store / Google Play ・ 無料で始められます'
					)
				])
			])
		]
	})
	return scenes
}

const ffmpeg = (args) => run('ffmpeg', ['-v', 'error', '-y', ...args], { maxBuffer: 1 << 24 })
async function mediaDuration(file) {
	const { stdout } = await run('ffprobe', [
		'-v',
		'error',
		'-show_entries',
		'format=duration',
		'-of',
		'csv=p=0',
		file
	])
	return Number(stdout)
}

/** ブログに置く軽い動画 (720x1280) と表紙の画像を作る。表紙は最初のコマ */
export async function exportForWeb(file, { id, dir }) {
	await fs.mkdir(dir, { recursive: true })
	const out = (ext) => path.join(dir, `${id}.${ext}`)
	const scale = ['-vf', 'scale=720:-2']
	await Promise.all([
		ffmpeg([
			...['-i', file, ...scale, '-c:v', 'libx264', '-preset', 'slow', '-crf', '28'],
			...['-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', out('mp4')]
		]),
		ffmpeg(['-i', file, ...scale, '-frames:v', '1', '-q:v', '5', out('jpg')])
	])
}

/** narrate が null なら無音の音声トラックを付ける。戻り値: { file, duration, narrated } */
export async function renderVideo(video, { outDir, narrate = null }) {
	await fs.mkdir(outDir, { recursive: true })
	const texts = [video.hook, ...video.points, video.cta].map((scene) => scene.narration)
	const scenes = await sceneLayers(video)
	const speech = []
	// 読み上げは同時接続数の上限があるので 1 つずつ
	if (narrate) for (const text of texts) speech.push(await narrate(text))

	const encodeScene = async ({ background, layers }, i) => {
		const name = (suffix) => path.join(outDir, `${video.id}-${i}${suffix}`)
		const images = [background, ...layers]
		await Promise.all(images.map((data, n) => fs.writeFile(name(`-${n}.png`), data)))
		let audio = null
		let duration = MIN_SCENE + (i > 0 ? layers.length * 0.4 : 0)
		if (narrate) {
			audio = name('.mp3')
			await fs.writeFile(audio, speech[i])
			duration = Math.max(MIN_SCENE, (await mediaDuration(audio)) + 0.6)
		}

		const filters = ['[0:v]format=yuv420p[v0]']
		layers.forEach((_, n) => {
			const start = (0.1 + n * Math.min(0.7, (duration - 1.2) / layers.length)).toFixed(2)
			filters.push(
				`[${n + 1}:v]format=rgba,fade=t=in:st=${start}:d=${FADE}:alpha=1[l${n + 1}]`,
				`[v${n}][l${
					n + 1
				}]overlay=x=0:y='if(lt(t,${start}+${FADE}),60*(1-max(0,t-${start})/${FADE}),0)'[v${n + 1}]`
			)
		})
		const inputs = images.flatMap((_, n) => [
			'-loop',
			'1',
			'-framerate',
			String(FPS),
			'-i',
			name(`-${n}.png`)
		])
		const sound = audio ? ['-i', audio] : ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo']
		filters.push(`[${images.length}:a]aresample=44100,aformat=channel_layouts=stereo,apad[a]`)
		const clip = name('.mp4')
		await ffmpeg([
			...inputs,
			...sound,
			'-filter_complex',
			filters.join(';'),
			...[
				'-map',
				`[v${layers.length}]`,
				'-map',
				'[a]',
				'-t',
				duration.toFixed(2),
				'-r',
				String(FPS)
			],
			...['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p'],
			...['-c:a', 'aac', '-b:a', '128k', clip]
		])
		return clip
	}
	const clips = await Promise.all(scenes.map(encodeScene))

	const list = path.join(outDir, `${video.id}.txt`)
	await fs.writeFile(list, clips.map((clip) => `file '${path.resolve(clip)}'`).join('\n'))
	const file = path.join(outDir, `${video.id}.mp4`)
	const loudness = narrate ? ['-af', 'loudnorm=I=-16:TP=-1.5', '-ar', '44100'] : []
	await ffmpeg([
		...['-f', 'concat', '-safe', '0', '-i', list, '-c:v', 'copy', ...loudness],
		...['-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', file]
	])
	return { file, duration: await mediaDuration(file), narrated: Boolean(narrate) }
}
