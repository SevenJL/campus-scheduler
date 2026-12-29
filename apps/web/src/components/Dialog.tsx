import { X } from 'lucide-react'
import { useLayoutEffect, useRef, type ReactNode } from 'react'

interface Props {
  id: string
  title: ReactNode
  children: ReactNode
  onClose: () => void
  toolbar?: ReactNode
  className?: string
}

export function Dialog({ id, title, children, onClose, toolbar, className }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog ref={ref} id={id} className={className} aria-labelledby={id + 'Title'}
      onCancel={event => { event.preventDefault(); event.stopPropagation(); onClose() }}>
      <div className="heading">
        <h2 id={id + 'Title'}>{title}</h2>
        {toolbar}
        <button type="button" className="close" aria-label="关闭" onClick={onClose}><X /></button>
      </div>
      {children}
    </dialog>
  )
}
