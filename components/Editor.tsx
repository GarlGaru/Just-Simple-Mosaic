'use client'

import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type DragEvent,
  type MouseEvent,
  type PointerEvent,
} from 'react'
import MaskCanvas from '@/components/MaskCanvas'
import { pastedName } from '@/lib/format'
import { moveRect, rectFromPoints, resizeRect, type Point } from '@/lib/geometry'
import { createMask, MAX_COLORS, newSeed, toBlob } from '@/lib/mask'
import { detectColors } from '@/lib/palette'
import { createSaver, type Saver, type SaveStatus } from '@/lib/saver'
import { readSource } from '@/lib/source'
import type { Rect, Region } from '@/lib/types'

interface Doc {
  id: string
  name: string
  /** 입력 파일의 형식. 저장할 때의 형식을 정한다. */
  type: string
  url: string
  image: HTMLImageElement
  width: number
  height: number
  saver: Saver
}

interface Drag {
  mode: 'new' | 'move' | 'resize'
  handle: string
  region: Region
  start: Point
  client: Point
  active: boolean
  /** 마지막으로 계산한 범위 */
  rect?: Rect
}

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const DRAG_THRESHOLD = 4
const MIN_SIZE = 2
const MAX_SIZE = 50
const MIN_ZOOM = 0.25
const MAX_ZOOM = 10
/** 휠 한 칸(deltaY 100)에 1.15배 */
const ZOOM_SPEED = Math.log(1.15) / 100
const EXTENSION: Record<string, string> = { 'image/jpeg': 'jpg', 'image/webp': 'webp' }
const SAVE_TEXT: Record<SaveStatus, string> = {
  saving: '임시 저장 중',
  saved: '임시 저장됨',
  error: '임시 저장 실패',
}

const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
const noSubscribe = () => () => {}

export default function Editor() {
  const [doc, setDoc] = useState<Doc | null>(null)
  const [regions, setRegions] = useState<Region[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [saveState, setSaveState] = useState<{ id: string; status: SaveStatus } | null>(null)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [picking, setPicking] = useState(false)
  const [manual, setManual] = useState('#2f6f73')
  const [exported, setExported] = useState<Region[] | null>(null)
  /** 화면 너비에 맞춘 크기를 1로 둔 배율 */
  const [zoom, setZoom] = useState(1)
  const [viewWidth, setViewWidth] = useState(0)
  const [panning, setPanning] = useState(false)
  const hasEyeDropper = useSyncExternalStore(
    noSubscribe,
    () => 'EyeDropper' in window,
    () => true
  )

  const fileInput = useRef<HTMLInputElement>(null)
  const viewport = useRef<HTMLElement>(null)
  const stage = useRef<HTMLDivElement>(null)
  const zoomTarget = useRef(1)
  /** 확대·축소 뒤 커서 아래에 다시 둘 이미지 위치(0~1)와 커서 좌표 */
  const anchor = useRef<{ x: number; y: number; clientX: number; clientY: number } | null>(null)
  const drag = useRef<Drag | null>(null)
  /** 휠 버튼으로 끌기 시작한 커서 좌표와 스크롤 위치 */
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null)
  const lastStyle = useRef({ colors: [] as string[], size: 10 })
  /** 색을 자동으로 뽑는 범위의 ID. 사용자가 색을 바꾸면 빠진다. */
  const autoColor = useRef(new Set<string>())
  const frame = useRef(0)

  const selected = regions.find((region) => region.id === selectedId)
  const unsaved = regions.length > 0 && regions !== exported

  useEffect(() => {
    doc?.saver.update(regions)
  }, [doc, regions])

  useEffect(() => {
    if (!unsaved) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [unsaved])

  useEffect(() => () => cancelAnimationFrame(frame.current), [])

  useEffect(() => {
    const element = viewport.current!
    const observer = new ResizeObserver(() => {
      const { paddingLeft, paddingRight } = getComputedStyle(element)
      setViewWidth(element.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const onWheel = useEffectEvent((event: WheelEvent) => {
    if (!event.ctrlKey) return
    // 브라우저 페이지 확대는 어디서든 막고, 이미지 위에서만 이미지를 확대한다.
    event.preventDefault()
    const box = stage.current?.getBoundingClientRect()
    if (!box || !stage.current!.contains(event.target as Node)) return
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : 1)
    const next = Math.min(
      Math.max(zoomTarget.current * Math.exp(-delta * ZOOM_SPEED), MIN_ZOOM),
      MAX_ZOOM
    )
    if (next === zoomTarget.current) return
    zoomTarget.current = next
    anchor.current = {
      x: (event.clientX - box.left) / box.width,
      y: (event.clientY - box.top) / box.height,
      clientX: event.clientX,
      clientY: event.clientY,
    }
    setZoom(next)
  })

  useEffect(() => {
    const listener = (event: WheelEvent) => onWheel(event)
    window.addEventListener('wheel', listener, { passive: false })
    return () => window.removeEventListener('wheel', listener)
  }, [])

  // 커서 아래에 있던 이미지 위치가 그대로 커서 아래에 오도록 스크롤을 옮긴다.
  useLayoutEffect(() => {
    const point = anchor.current
    const element = viewport.current
    if (!point || !element || !stage.current) return
    anchor.current = null
    const box = stage.current.getBoundingClientRect()
    element.scrollLeft += box.left + point.x * box.width - point.clientX
    element.scrollTop += box.top + point.y * box.height - point.clientY
  }, [zoom])

  useEffect(() => {
    if (!selectedId) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Delete') return
      cancelAnimationFrame(frame.current)
      drag.current = null
      autoColor.current.delete(selectedId)
      setRegions((prev) => prev.filter((region) => region.id !== selectedId))
      setSelectedId(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [selectedId])

  async function openFile(file: File | undefined, name = file?.name ?? '') {
    if (!file || busy) return
    if (doc && !window.confirm('기존 작업이 사라집니다. 진행하시겠습니까?')) return
    setBusy(true)
    setMessage('')
    let openedUrl = ''
    try {
      const { type, png, url, image } = await readSource(file)
      openedUrl = url
      const { naturalWidth: width, naturalHeight: height } = image
      const query = new URLSearchParams({
        name,
        width: String(width),
        height: String(height),
      })
      const response = await fetch(`/api/jobs?${query}`, { method: 'POST', body: png })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)

      const id: string = result.id
      const saver = createSaver(id, (status) => setSaveState({ id, status }))
      if (doc) URL.revokeObjectURL(doc.url)
      const size = Math.round(Math.max(width, height) / 100)
      lastStyle.current = { ...lastStyle.current, size: Math.min(Math.max(size, 4), 40) }
      cancelAnimationFrame(frame.current)
      drag.current = null
      autoColor.current.clear()
      zoomTarget.current = 1
      anchor.current = null
      setZoom(1)
      setDoc({ id, name, type, url, image, width, height, saver })
      setRegions([])
      setSelectedId(null)
      setExported(null)
    } catch (error) {
      if (openedUrl) URL.revokeObjectURL(openedUrl)
      setMessage(error instanceof Error ? error.message : '이미지를 열지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  const onPaste = useEffectEvent((event: ClipboardEvent) => {
    const files = Array.from(event.clipboardData?.files ?? [])
    const file = files.find(({ type }) => type.startsWith('image/'))
    if (!file) return
    event.preventDefault()
    void openFile(file, pastedName(file.name, new Date()))
  })

  useEffect(() => {
    const listener = (event: ClipboardEvent) => onPaste(event)
    window.addEventListener('paste', listener)
    return () => window.removeEventListener('paste', listener)
  }, [])

  function onDrop(event: DragEvent) {
    event.preventDefault()
    void openFile(event.dataTransfer.files[0])
  }

  function restyle(patch: Partial<Pick<Region, 'colors' | 'size' | 'seed'>>) {
    if (!selected) return
    const { id, colors, size } = { ...selected, ...patch }
    if (patch.colors) autoColor.current.delete(id)
    lastStyle.current = { colors, size }
    setRegions((prev) =>
      prev.map((region) => (region.id === id ? { ...region, ...patch } : region))
    )
  }

  function addColor(value: string) {
    const hex = value.toLowerCase()
    if (!selected || selected.colors.includes(hex)) return
    restyle({ colors: [...selected.colors, hex].slice(-MAX_COLORS) })
  }

  async function pickColor() {
    if (!window.EyeDropper) return
    setMessage('')
    // 가려진 글자와 배경의 색을 뽑을 수 있게 마스크를 숨기고, 화면에 반영된 뒤 연다.
    setPicking(true)
    try {
      await nextFrame()
      await nextFrame()
      const { sRGBHex } = await new window.EyeDropper().open()
      addColor(sRGBHex)
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError'))
        setMessage('스포이드를 열지 못했습니다.')
    } finally {
      setPicking(false)
    }
  }

  function removeSelected() {
    if (selectedId) autoColor.current.delete(selectedId)
    setRegions((prev) => prev.filter((region) => region.id !== selectedId))
    setSelectedId(null)
  }

  async function exportImage() {
    if (!doc) return
    setBusy(true)
    setMessage('')
    try {
      const canvas = document.createElement('canvas')
      canvas.width = doc.width
      canvas.height = doc.height
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(doc.image, 0, 0, doc.width, doc.height)
      for (const region of regions) ctx.drawImage(createMask(region), region.x, region.y)
      const blob = await toBlob(canvas, doc.type in EXTENSION ? doc.type : 'image/png', 0.9)

      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = `${doc.name.replace(/\.[^.]*$/, '')}-masked.${EXTENSION[blob.type] ?? 'png'}`
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10000)
      setExported(regions)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '이미지를 저장하지 못했습니다.')
    } finally {
      setBusy(false)
    }
  }

  function toImagePoint(event: PointerEvent, { width, height }: Doc): Point {
    const box = stage.current!.getBoundingClientRect()
    const ratio = (value: number) => Math.min(Math.max(value, 0), 1)
    return {
      x: ratio((event.clientX - box.left) / box.width) * width,
      y: ratio((event.clientY - box.top) / box.height) * height,
    }
  }

  function startPan(event: PointerEvent<HTMLElement>) {
    if (event.button !== 1 || pan.current) return
    event.preventDefault()
    const element = event.currentTarget
    element.setPointerCapture(event.pointerId)
    pan.current = {
      x: event.clientX,
      y: event.clientY,
      left: element.scrollLeft,
      top: element.scrollTop,
    }
    setPanning(true)
  }

  function movePan(event: PointerEvent<HTMLElement>) {
    const start = pan.current
    if (!start) return
    event.currentTarget.scrollLeft = start.left - (event.clientX - start.x)
    event.currentTarget.scrollTop = start.top - (event.clientY - start.y)
  }

  function endPan() {
    pan.current = null
    setPanning(false)
  }

  // 휠 버튼의 자동 스크롤과 붙여넣기 같은 기본 동작을 막는다.
  function preventMiddle(event: MouseEvent) {
    if (event.button === 1) event.preventDefault()
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!doc || event.button !== 0 || drag.current) return
    const target = event.target as HTMLElement
    const id = target.closest<HTMLElement>('[data-region]')?.dataset.region
    const region = regions.find((item) => item.id === id)
    const handle = target.dataset.handle ?? ''
    event.currentTarget.setPointerCapture(event.pointerId)
    setSelectedId(region?.id ?? null)
    const dragged = region ?? {
      id: crypto.randomUUID(),
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      ...lastStyle.current,
      seed: newSeed(),
    }
    if (!region && !dragged.colors.length) autoColor.current.add(dragged.id)
    drag.current = {
      mode: !region ? 'new' : handle ? 'resize' : 'move',
      handle,
      region: dragged,
      start: toImagePoint(event, doc),
      client: { x: event.clientX, y: event.clientY },
      active: false,
    }
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current
    if (!doc || !current) return
    if (!current.active) {
      const { x, y } = current.client
      if (Math.hypot(event.clientX - x, event.clientY - y) < DRAG_THRESHOLD) return
      current.active = true
    }
    const { mode, handle, region, start } = current
    const { width, height } = doc
    const point = toImagePoint(event, doc)
    const dx = point.x - start.x
    const dy = point.y - start.y
    const rect: Rect =
      mode === 'new'
        ? rectFromPoints(start, point, width, height)
        : mode === 'move'
          ? moveRect(region, dx, dy, width, height)
          : resizeRect(region, handle, dx, dy, width, height)

    current.rect = rect
    setSelectedId(region.id)
    if (!isAuto(current)) {
      applyRect(region, rect)
      return
    }
    // 색 인식은 무거우므로 한 프레임에 한 번, 마지막 범위로만 한다.
    if (frame.current) return
    frame.current = requestAnimationFrame(() => {
      frame.current = 0
      if (drag.current === current) applyAuto(current, doc.image)
    })
  }

  function isAuto({ region }: Drag) {
    return autoColor.current.has(region.id)
  }

  function applyRect(region: Region, rect: Rect, colors?: string[]) {
    const patch = colors ? { ...rect, colors } : rect
    setRegions((prev) =>
      prev.some((item) => item.id === region.id)
        ? prev.map((item) => (item.id === region.id ? { ...item, ...patch } : item))
        : [...prev, { ...region, ...patch }]
    )
  }

  function applyAuto({ region, rect }: Drag, image: HTMLImageElement) {
    if (rect) applyRect(region, rect, detectColors(image, rect).slice(0, MAX_COLORS))
  }

  function endDrag() {
    const current = drag.current
    cancelAnimationFrame(frame.current)
    frame.current = 0
    drag.current = null
    if (!current) return
    if (!current.active) {
      if (current.mode === 'new') autoColor.current.delete(current.region.id)
      return
    }
    if (doc && isAuto(current)) applyAuto(current, doc.image)
  }

  function place({ x, y, w, h }: Rect): CSSProperties {
    if (!doc) return {}
    return {
      left: `${(x / doc.width) * 100}%`,
      top: `${(y / doc.height) * 100}%`,
      width: `${(w / doc.width) * 100}%`,
      height: `${(h / doc.height) * 100}%`,
    }
  }

  return (
    <div className="editor" onDragOver={(event) => event.preventDefault()} onDrop={onDrop}>
      <main
        ref={viewport}
        className={panning ? 'panning' : undefined}
        onPointerDown={startPan}
        onPointerMove={movePan}
        onPointerUp={endPan}
        onPointerCancel={endPan}
        onLostPointerCapture={endPan}
        onMouseDown={preventMiddle}
        onAuxClick={preventMiddle}
      >
        {doc ? (
          <div
            ref={stage}
            className="stage"
            style={{
              width: Math.min(doc.width, viewWidth || doc.width) * zoom,
              aspectRatio: `${doc.width} / ${doc.height}`,
            }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={endDrag}
            onPointerCancel={endDrag}
          >
            <img src={doc.url} alt={doc.name} draggable={false} />
            {regions.map((region) => (
              <MaskCanvas
                key={region.id}
                region={region}
                style={place(region)}
                hidden={picking && region.id === selectedId}
              />
            ))}
            {regions.map((region) => (
              <div
                key={region.id}
                data-region={region.id}
                className={region.id === selectedId ? 'frame selected' : 'frame'}
                style={place(region)}
              >
                {region.id === selectedId &&
                  HANDLES.map((handle) => (
                    <span key={handle} data-handle={handle} className={`handle ${handle}`} />
                  ))}
              </div>
            ))}
          </div>
        ) : (
          <button
            type="button"
            className="empty"
            disabled={busy}
            onClick={() => fileInput.current?.click()}
          >
            이미지 열기
          </button>
        )}
      </main>

      <aside>
        <h1>모자이크 에디터</h1>
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp"
          aria-label="이미지 파일"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            void openFile(file)
          }}
        />
        <fieldset>
          <legend>파일</legend>
          <div className="row">
            <button
              type="button"
              disabled={busy || !doc}
              onClick={() => fileInput.current?.click()}
            >
              다른 이미지
            </button>
            <button
              type="button"
              className="primary"
              disabled={busy || !regions.length}
              onClick={exportImage}
            >
              저장
            </button>
          </div>
        </fieldset>

        <fieldset disabled={!selected || picking}>
          <legend>선택한 범위</legend>
          {hasEyeDropper ? (
            <button type="button" onClick={pickColor}>
              색 뽑기
            </button>
          ) : (
            <div className="row">
              <input
                type="color"
                aria-label="색"
                value={manual}
                onChange={(event) => setManual(event.target.value)}
              />
              <button type="button" onClick={() => addColor(manual)}>
                색 추가
              </button>
            </div>
          )}
          <ul aria-label="뽑은 색">
            {selected?.colors.map((hex) => (
              <li key={hex}>
                <span className="swatch" style={{ background: hex }} />
                {hex.toUpperCase()}
                <button
                  type="button"
                  aria-label={`${hex.toUpperCase()} 삭제`}
                  onClick={() =>
                    restyle({ colors: selected.colors.filter((color) => color !== hex) })
                  }
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <label>
            <span>조각 크기</span>
            <output>{selected ? `${selected.size}px` : ''}</output>
            <input
              type="range"
              min={MIN_SIZE}
              max={MAX_SIZE}
              value={selected?.size ?? MIN_SIZE}
              onChange={(event) => restyle({ size: Number(event.target.value) })}
            />
          </label>
          <div className="row">
            <button type="button" onClick={() => restyle({ seed: newSeed() })}>
              다시 섞기
            </button>
            <button type="button" onClick={removeSelected}>
              삭제
            </button>
          </div>
        </fieldset>

        <p role="status">
          {message || (doc && saveState?.id === doc.id ? SAVE_TEXT[saveState.status] : '')}
        </p>
      </aside>
    </div>
  )
}
