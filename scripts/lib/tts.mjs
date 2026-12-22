// ElevenLabs での読み上げ。キーが無ければ null を返し、動画は音声なし (文字だけ) で作る
export const DEFAULT_VOICE_ID = 'YtLXDp1ffXOa1EhXx19q' // Koji - Friendly Japanese Narrator
const MODEL_ID = 'eleven_multilingual_v2'

export function createNarrator(env = process.env, fetchImpl = fetch) {
	if (!env.ELEVENLABS_API_KEY) return null
	const voice = env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID
	return async function narrate(text) {
		const response = await fetchImpl(
			`https://api.elevenlabs.io/v1/text-to-speech/${voice}?output_format=mp3_44100_128`,
			{
				method: 'POST',
				headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
				body: JSON.stringify({ text, model_id: MODEL_ID })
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
