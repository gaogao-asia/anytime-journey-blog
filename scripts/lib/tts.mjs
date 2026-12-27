// ElevenLabs での読み上げ。キーが無ければ null を返し、動画は音声なし (文字だけ) で作る
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export const DEFAULT_VOICE_ID = 'YtLXDp1ffXOa1EhXx19q' // Koji - Friendly Japanese Narrator
// eleven_multilingual_v2 は、日本語の漢字を中国語の読みで読むことがあるので使わない
const MODEL_ID = 'eleven_v4'

export function createNarrator(env = process.env, fetchImpl = fetch) {
	if (!env.ELEVENLABS_API_KEY) return null
	const voice = env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID
	return async function narrate(text) {
		const response = await fetchImpl(
			`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`,
			{
				method: 'POST',
				headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
				body: JSON.stringify({ text, model_id: MODEL_ID, language_code: 'ja' })
			}
		)
		if (!response.ok) {
			throw new Error(
				`読み上げに失敗しました (HTTP ${response.status}): ${(await response.text()).slice(0, 300)}`
			)
		}
		return Buffer.from(await response.arrayBuffer())
	}
}

/**
 * 音声合成は同じ文でも毎回少し変わるので、確認した音声を保存しておき、投稿でもそれを使う。
 * ファイル名は読み上げる文から決める。台本の文を直すと名前が変わり、その文だけ作り直しになる。
 */
export function savedNarrator(dir, texts, narrate, { save = false } = {}) {
	const fileOf = (text) =>
		path.join(dir, `${crypto.createHash('sha256').update(text).digest('hex').slice(0, 16)}.mp3`)
	// 一部の場面だけ無音にならないよう、作れない文が 1 つでもあれば全体を音声なしにする
	if (!narrate && !texts.every((text) => fs.existsSync(fileOf(text)))) return null
	return async (text) => {
		const file = fileOf(text)
		if (fs.existsSync(file)) return fs.readFileSync(file)
		const audio = await narrate(text)
		if (save) {
			fs.mkdirSync(dir, { recursive: true })
			fs.writeFileSync(file, audio)
		}
		return audio
	}
}
