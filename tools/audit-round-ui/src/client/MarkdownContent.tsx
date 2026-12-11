import { memo } from "react"
import Markdown, { type Components } from "react-markdown"
import remarkGfm from "remark-gfm"

const REMARK_PLUGINS = [remarkGfm]

const MARKDOWN_COMPONENTS: Components = {
  table({ children, ...props }) {
    return (
      <div className="my-2 overflow-x-auto">
        <table {...props}>{children}</table>
      </div>
    )
  },
  a({ children, ...props }) {
    return (
      <a {...props} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    )
  },
}

type MarkdownContentProps = {
  readonly content: string
  readonly className?: string
}

export const MarkdownContent = memo(function MarkdownContent({
  content,
  className,
}: MarkdownContentProps) {
  return (
    <div
      className={className ? `viewer-markdown ${className}` : "viewer-markdown"}
    >
      <Markdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS}>
        {content}
      </Markdown>
    </div>
  )
})
