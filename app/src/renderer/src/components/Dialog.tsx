import type { JSX } from 'react'
import { useEffect, useRef, useState, type FormEvent } from 'react'

export interface NameDialogSpec {
  kind: 'name'
  title: string
  label: string
  initial?: string
  submitLabel?: string
  allowEmpty?: boolean
  onSubmit: (value: string) => void
}

export interface ConfirmDialogSpec {
  kind: 'confirm'
  title: string
  message: string
  confirmLabel?: string
  danger?: boolean
  onConfirm: () => void
}

/** Add link or Edit link, as Office's Insert Hyperlink: the text to show and the address. */
export interface LinkDialogSpec {
  kind: 'link'
  title: string
  /** The Text to show, or null when it cannot be changed (the highlight spans paragraphs or cells, or holds a picture). */
  text: string | null
  /** The highlighted text, shown read-only when `text` is null. */
  fixedText?: string
  address: string
  submitLabel: string
  /** Check and apply. A message keeps the dialog open and shows under the address; null closes it. */
  onSubmit: (text: string | null, address: string) => string | null
  /** Cancel, Escape, or a click outside. */
  onCancel: () => void
}

export type DialogSpec = NameDialogSpec | ConfirmDialogSpec | LinkDialogSpec

export function Dialog({ spec, onClose }: { spec: DialogSpec; onClose: () => void }): JSX.Element {
  if (spec.kind === 'link') return <LinkDialog spec={spec} onClose={onClose} />
  return <PlainDialog spec={spec} onClose={onClose} />
}

function PlainDialog({ spec, onClose }: { spec: NameDialogSpec | ConfirmDialogSpec; onClose: () => void }): JSX.Element {
  const [value, setValue] = useState(spec.kind === 'name' ? (spec.initial ?? '') : '')
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  function submit(e: FormEvent): void {
    e.preventDefault()
    if (spec.kind === 'name') {
      if (!value.trim() && !spec.allowEmpty) return
      spec.onSubmit(value.trim())
    } else {
      spec.onConfirm()
    }
    onClose()
  }

  return (
    <div className="dialog-backdrop" onMouseDown={onClose}>
      <form className="dialog" onMouseDown={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{spec.title}</h2>
        {spec.kind === 'name' ? (
          <label>
            <span>{spec.label}</span>
            <input ref={inputRef} value={value} onChange={(e) => setValue(e.target.value)} />
          </label>
        ) : (
          <p>{spec.message}</p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={spec.kind === 'confirm' && spec.danger ? 'danger' : 'primary'} ref={spec.kind === 'confirm' ? (el) => el?.focus() : undefined}>
            {spec.kind === 'name' ? (spec.submitLabel ?? 'OK') : (spec.confirmLabel ?? 'OK')}
          </button>
        </div>
      </form>
    </div>
  )
}

/**
 * Text to show and Address, Cancel and Add (or Save). Enter submits and Escape cancels. The keyboard
 * starts in Address when there is text already (highlighted text, or the link being edited), else in
 * Text to show. An address that is refused keeps the dialog open with the reason under it.
 */
function LinkDialog({ spec, onClose }: { spec: LinkDialogSpec; onClose: () => void }): JSX.Element {
  const [text, setText] = useState(spec.text ?? '')
  const [address, setAddress] = useState(spec.address)
  const [message, setMessage] = useState<string | null>(null)
  const textRef = useRef<HTMLInputElement>(null)
  const addressRef = useRef<HTMLInputElement>(null)
  const specRef = useRef(spec)
  specRef.current = spec

  const cancel = (): void => {
    onClose()
    specRef.current.onCancel()
  }
  const cancelRef = useRef(cancel)
  cancelRef.current = cancel

  useEffect(() => {
    const first = spec.text === '' ? textRef.current : addressRef.current
    first?.focus()
    first?.select()
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') cancelRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  function submit(e: FormEvent): void {
    e.preventDefault()
    const refused = spec.onSubmit(spec.text === null ? null : text, address)
    if (refused) {
      setMessage(refused)
      addressRef.current?.focus()
      addressRef.current?.select()
      return
    }
    onClose()
  }

  return (
    <div
      className="dialog-backdrop"
      onMouseDown={(e) => {
        // The browser would take the keyboard from the text box the cancel has just given it back to.
        e.preventDefault()
        cancel()
      }}
    >
      <form className="dialog link-dialog" onMouseDown={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{spec.title}</h2>
        <label>
          <span>Text to show</span>
          {spec.text === null ? (
            <input name="text" value={spec.fixedText ?? ''} readOnly disabled title="The highlighted text is linked as it is." />
          ) : (
            <input ref={textRef} name="text" value={text} placeholder="The address, if left empty" onChange={(e) => setText(e.target.value)} />
          )}
        </label>
        {spec.text === null && <p className="dialog-note">The highlighted text is linked as it is.</p>}
        <label>
          <span>Address</span>
          <input
            ref={addressRef}
            name="address"
            value={address}
            placeholder="www.example.com or name@example.com"
            spellCheck={false}
            aria-invalid={!!message}
            onChange={(e) => {
              setAddress(e.target.value)
              setMessage(null)
            }}
          />
        </label>
        {message && (
          <p className="dialog-message" role="alert">
            {message}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={cancel}>
            Cancel
          </button>
          <button type="submit" className="primary">
            {spec.submitLabel}
          </button>
        </div>
      </form>
    </div>
  )
}
