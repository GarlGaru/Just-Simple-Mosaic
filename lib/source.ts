import { isAnimated } from './animation'
import { MAX_BYTES, sniff } from './format'
import { toBlob } from './mask'

export async function decode(url: string) {
  const image = new Image()
  image.src = url
  await image.decode().catch(() => {
    throw new Error('이미지를 읽지 못했습니다.')
  })
  return image
}

/** 첫 장면을 원본 해상도의 PNG로 바꾼다. */
async function toPng(file: File) {
  const url = URL.createObjectURL(file)
  try {
    const image = await decode(url)
    const canvas = document.createElement('canvas')
    canvas.width = image.naturalWidth
    canvas.height = image.naturalHeight
    canvas.getContext('2d')!.drawImage(image, 0, 0)
    return await toBlob(canvas)
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * 편집과 합성에 쓸 이미지를 연다. 움직이는 이미지만 첫 장면의 PNG로 바꾸고 나머지는 원본을 그대로 쓴다.
 * type은 입력 파일의 형식이며 바꾼 뒤의 형식과 다를 수 있다.
 */
export async function readSource(input: File) {
  if (input.size > MAX_BYTES) throw new Error('파일은 100MB까지 열 수 있습니다.')
  const bytes = new Uint8Array(await input.arrayBuffer())
  const type = sniff(bytes)
  if (!type) throw new Error('PNG, JPEG, WebP, GIF, AVIF, BMP만 열 수 있습니다.')
  const animated = isAnimated(bytes)
  const file = animated ? await toPng(input) : input
  if (file.size > MAX_BYTES) throw new Error('첫 장면의 크기가 100MB를 넘어 열 수 없습니다.')
  const url = URL.createObjectURL(file)
  try {
    return { type, animated, file, url, image: await decode(url) }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}
