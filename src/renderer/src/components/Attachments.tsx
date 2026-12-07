import { useRef, useState } from 'react'
import { Icon } from './ui'

export interface Attachment {
  id: number
  dataUrl: string
}

/** Lado maior acima disso é reduzido (o Claude reduz para ~1568 px de qualquer jeito). */
const MAX_SIDE = 2000
/** Data URL acima disso vira JPEG (prints enormes em PNG). */
const MAX_PNG = 4_000_000

/** Lê como data URL: a política de segurança da janela não deixa abrir imagens por blob:. */
function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error ?? new Error('Não deu para ler a imagem'))
    r.readAsDataURL(file)
  })
}

function load(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Imagem inválida'))
    img.src = src
  })
}

/** Print → data URL pronto para mandar (reduzido se for gigante). */
async function prepare(file: File): Promise<string> {
  const original = await readAsDataUrl(file)
  const img = await load(original)
  const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(img.naturalWidth * scale))
  canvas.height = Math.max(1, Math.round(img.naturalHeight * scale))
  canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
  // tamanho original e já leve: manda como veio
  if (scale === 1 && original.length <= MAX_PNG && /^data:image\/(png|jpeg|webp|gif);/.test(original)) return original
  const png = canvas.toDataURL('image/png')
  return png.length <= MAX_PNG ? png : canvas.toDataURL('image/jpeg', 0.85)
}

let nextId = 1

/** Prints anexados ao que está sendo escrito: colar (Ctrl+V), arrastar ou escolher pelo clipe. */
export function useAttachments(): {
  items: Attachment[]
  error: string | null
  add: (files: Iterable<File>) => void
  remove: (id: number) => void
  clear: () => void
  onPaste: (e: React.ClipboardEvent) => void
  onDrop: (e: React.DragEvent) => void
  onDragOver: (e: React.DragEvent) => void
  pickButton: React.JSX.Element
} {
  const [items, setItems] = useState<Attachment[]>([])
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)

  const add = (files: Iterable<File>): void => {
    for (const f of files) {
      if (!f.type.startsWith('image/')) continue
      setError(null)
      void prepare(f)
        .then((dataUrl) => setItems((list) => [...list, { id: nextId++, dataUrl }].slice(0, 10)))
        .catch((e) => setError(`Não deu para anexar a imagem: ${(e as Error).message}`))
    }
  }

  const images = (list: DataTransferItemList | FileList | null | undefined): File[] => {
    if (!list) return []
    if (list instanceof FileList) return [...list].filter((f) => f.type.startsWith('image/'))
    return [...list].flatMap((i) => (i.kind === 'file' && i.type.startsWith('image/') ? [i.getAsFile()!].filter(Boolean) : []))
  }

  return {
    items,
    error,
    add,
    remove: (id) => setItems((list) => list.filter((a) => a.id !== id)),
    clear: () => {
      setItems([])
      setError(null)
    },
    onPaste: (e) => {
      const files = images(e.clipboardData?.items)
      if (!files.length) return
      // print puro: não cola o nome do arquivo como texto
      if (!e.clipboardData.getData('text/plain')) e.preventDefault()
      add(files)
    },
    onDragOver: (e) => {
      if ([...e.dataTransfer.types].includes('Files')) e.preventDefault()
    },
    onDrop: (e) => {
      const files = images(e.dataTransfer.files)
      if (!files.length) return
      e.preventDefault()
      add(files)
    },
    pickButton: (
      <>
        <button
          type="button"
          className="rounded-md p-1.5 text-faint hover:bg-panel2 hover:text-fg"
          title="Anexar imagem (ou cole um print com Ctrl+V)"
          onClick={() => input.current?.click()}
        >
          {Icon.clip(15)}
        </button>
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/webp,image/gif"
          multiple
          hidden
          onChange={(e) => {
            add(images(e.target.files))
            e.target.value = ''
          }}
        />
      </>
    )
  }
}

/** Miniaturas acima da caixa de texto, com × para tirar. */
export function AttachmentStrip({
  items,
  error,
  remove
}: {
  items: Attachment[]
  error?: string | null
  remove: (id: number) => void
}): React.JSX.Element | null {
  if (!items.length && !error) return null
  return (
    <div className="flex flex-wrap items-center gap-2 px-3 pt-3">
      {error && <span className="text-[12px] text-danger">{error}</span>}
      {items.map((a) => (
        <div key={a.id} className="group relative">
          <img src={a.dataUrl} className="h-16 max-w-[120px] rounded-md border border-line object-cover" />
          <button
            className="absolute -right-1.5 -top-1.5 hidden h-5 w-5 items-center justify-center rounded-full border border-line bg-panel2 text-[11px] text-muted hover:text-fg group-hover:flex"
            title="Tirar imagem"
            onClick={() => remove(a.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
}
