import { memo, useLayoutEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'

function Markdown({ text }: { text: string }): React.JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const [visible, setVisible] = useState(text)
  // Reinterpretar o Markdown pode trocar os nós de texto que o Chromium
  // está copiando. Segurar só esta resposta, até a seleção sair dela.
  useLayoutEffect(() => {
    if (text === visible) return
    const update = (): void => {
      const selection = window.getSelection()
      if (root.current && selection && !selection.isCollapsed && selection.containsNode(root.current, true)) return
      setVisible(text)
    }
    update()
    document.addEventListener('selectionchange', update)
    return () => document.removeEventListener('selectionchange', update)
  }, [text, visible])
  return <div ref={root} className="md"><Content text={visible} /></div>
}

const Content = memo(function Content({ text }: { text: string }): React.JSX.Element {
  return (
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: true, ignoreMissing: true }]]}
        components={{
          a: ({ href, children }) => (
            <a
              href={href}
              onClick={(e) => {
                e.preventDefault()
                if (href) void window.api.openExternal(href)
              }}
            >
              {children}
            </a>
          )
        }}
      >
        {text}
      </ReactMarkdown>
  )
})

export default memo(Markdown)
