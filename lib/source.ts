import { MAX_BYTES, sniff } from './format'
import { toBlob } from './mask'

async function decode(url: string) {
  const image = new Image()
  image.src = url
  await image.decode().catch(() => {
    throw new Error('이미지를 읽지 못했습니다.')
  })
  return image
}

/** PNG는 그대로 두고 다른 형식은 원본 해상도의 PNG로 바꾼다. EXIF 방향은 그릴 때 반영된다. */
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

/** 편집과 합성에 쓸 PNG를 연다. type은 입력 파일의 형식이다. */
export async function readSource(file: File) {
  const type = sniff(new Uint8Array(await file.slice(0, 16).arrayBuffer()))
  if (!type) throw new Error('PNG, JPEG, WebP, GIF, AVIF, BMP만 열 수 있습니다.')
  const isPng = type === 'image/png'
  const png = isPng ? file : await toPng(file)
  if (png.size > MAX_BYTES)
    throw new Error(
      isPng
        ? '파일은 100MB까지 열 수 있습니다.'
        : 'PNG로 변환한 크기가 100MB를 넘어 열 수 없습니다.'
    )
  const url = URL.createObjectURL(png)
  try {
    return { type, png, url, image: await decode(url) }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}
