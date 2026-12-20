'use client'

import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

/** 올리거나 포커스하면 잠깐, 클릭하면 닫을 때까지 내용을 보여 주는 도움말 버튼 */
export default function Help({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const [pinned, setPinned] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const id = useId()

  function close() {
    setOpen(false)
    setPinned(false)
  }

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const options = { capture: true, signal: controller.signal }
    window.addEventListener(
      'pointerdown',
      (event) => {
        if (!root.current?.contains(event.target as Node)) close()
      },
      options
    )
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') close()
      },
      options
    )
    return () => controller.abort()
  }, [open])

  return (
    <div
      ref={root}
      className="help"
      onPointerEnter={(event) => {
        if (event.pointerType !== 'touch') setOpen(true)
      }}
      onPointerLeave={() => {
        if (!pinned) setOpen(false)
      }}
    >
      <button
        type="button"
        aria-label="도움말"
        aria-describedby={id}
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) setOpen(true)
        }}
        onBlur={() => {
          if (!pinned) setOpen(false)
        }}
        onClick={() => {
          if (pinned) {
            close()
            return
          }
          setOpen(true)
          setPinned(true)
        }}
      >
        ?
      </button>
      <div id={id} role="tooltip" hidden={!open}>
        {children}
      </div>
    </div>
  )
}
