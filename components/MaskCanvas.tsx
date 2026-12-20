import { useLayoutEffect, useRef, type CSSProperties } from 'react'
import { paintMask } from '@/lib/mask'
import type { Region } from '@/lib/types'

interface Props {
  region: Region
  style: CSSProperties
  hidden: boolean
}

export default function MaskCanvas({ region, style, hidden }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const { w, h, colors, size, seed } = region

  useLayoutEffect(() => {
    paintMask(ref.current!, { w, h, colors, size, seed })
  }, [w, h, colors, size, seed])

  return <canvas ref={ref} className="mask" style={style} hidden={hidden} />
}
