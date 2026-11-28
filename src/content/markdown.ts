import MarkdownIt, { type MarkdownIt as MarkdownItInstance, type Token } from 'markdown-it';

/** Longest input the renderer will accept. Longer text is cut, never rendered whole. */
export const MARKDOWN_MAX_CHARS = 100_000;

const SAFE_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/**
 * Allows http, https, mailto and relative addresses only. Everything else, including
 * javascript:, data:, vbscript:, file: and protocol-relative or backslash tricks, is refused.
 */
export function isSafeLink(raw: string): boolean {
  const url = raw.trim();
  if (url === '' || url.length > 2048) return false;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F\\]/.test(url)) return false;
  if (url.startsWith('//')) return false;
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
  if (scheme) return SAFE_SCHEMES.has(`${(scheme[1] as string).toLowerCase()}:`);
  // No scheme: it must start like a relative address, not hide a scheme behind odd characters.
  const colon = url.indexOf(':');
  if (colon !== -1) {
    const firstDelimiter = url.search(/[/?#]/);
    if (firstDelimiter === -1 || colon < firstDelimiter) return false;
  }
  return true;
}

function build(): MarkdownItInstance {
  const md = new MarkdownIt('default', {
    html: false,
    linkify: false,
    typographer: false,
    breaks: false,
    maxNesting: 30,
  });
  md.disable(['image', 'html_block', 'html_inline']);
  md.validateLink = isSafeLink;

  const defaultOpen =
    md.renderer.rules.link_open ??
    ((tokens: Token[], idx: number, options, _env, self) => self.renderToken(tokens, idx, options));
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const token = tokens[idx] as Token;
    const href = String(token.attrGet('href') ?? '');
    if (/^https?:/i.test(href)) token.attrSet('rel', 'noopener noreferrer nofollow');
    return defaultOpen(tokens, idx, options, env, self);
  };
  return md;
}

const renderer = build();

/**
 * Renders markdown to safe HTML. Raw HTML in the input is never allowed, images are not
 * supported and link addresses are restricted. The result can be printed into a page
 * without further escaping. This is the only function that may produce HTML from
 * markdown.
 */
export function renderMarkdown(source: string): string {
  const text = source.length > MARKDOWN_MAX_CHARS ? source.slice(0, MARKDOWN_MAX_CHARS) : source;
  return renderer.render(text.replace(/\r\n?/g, '\n'));
}
