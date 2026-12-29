// 記事から作った X の動画。台本 (editorial/videos) に web があるものは public/videos に実体がある
type VideoScript = {
	id: string
	title: string
	source: { kind: 'article' | 'app'; ref: string }
	x: { text: string; postedAt?: string }
	web?: { duration: number }
}

const scripts = Object.values(
	import.meta.glob<VideoScript>('/editorial/videos/*.json', { eager: true, import: 'default' })
)

/** 記事に載せる動画。無ければ undefined。同じ記事に複数あれば新しいもの */
export const getPostVideo = (slug: string) => {
	const script = scripts
		.filter(({ source, web }) => web && source.kind === 'article' && source.ref === slug)
		.sort((a, b) => b.id.localeCompare(a.id))[0]
	return (
		script && {
			title: script.title,
			description: script.x.text,
			postedAt: script.x.postedAt,
			duration: script.web!.duration,
			src: `/videos/${script.id}.mp4`,
			poster: `/videos/${script.id}.jpg`
		}
	)
}

export type PostVideoData = NonNullable<ReturnType<typeof getPostVideo>>
