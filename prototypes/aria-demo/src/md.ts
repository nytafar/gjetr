import DOMPurify from 'dompurify'
import { marked } from 'marked'

// The same choice as the phone app's shim (apps/ui/src/native/obsidian-shim.ts): marked (GFM), then
// DOMPurify with a fixed set of tags. No Streamdown.
marked.setOptions({ gfm: true, breaks: false })
const PURIFY = {
  ALLOWED_TAGS: ['p', 'br', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'em', 'del', 's', 'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'input', 'span', 'sup', 'sub', 'kbd'],
  ALLOWED_ATTR: ['href', 'title', 'type', 'checked', 'disabled', 'align', 'start'],
}
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer') }
})
const cache = new Map<string, string>()
export function mdHtml(md: string): string {
  let h = cache.get(md)
  if (h === undefined) { h = DOMPurify.sanitize(marked.parse(md, { async: false }) as string, PURIFY) as string; cache.set(md, h) }
  return h
}
