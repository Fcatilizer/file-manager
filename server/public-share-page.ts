import { createHash } from 'node:crypto'
import { ICON_PATHS } from '../src/lib/iconPaths.ts'
import { ACCENTS, FONTS } from '../src/lib/preferences.ts'
import { publicShareStyle } from './public-share-style.ts'

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
export const publicIcon = (name: string, size = 18, color = 'currentColor') => `<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${(ICON_PATHS[name] || ICON_PATHS.file).map((path) => `<path d="${path}"/>`).join('')}</svg>`
export type SharedEntry = { key: string; folder: boolean; size?: number; modified?: Date }

const cardIcon = (kind: 'folder' | 'file') => (kind === 'folder' ? ICON_PATHS.folder : ICON_PATHS.file)

/** A small stable image for chat/link unfurlers. It intentionally contains no file data. */
export function renderShareCardSvg(kind: 'folder' | 'file' = 'folder') {
  const paths = cardIcon(kind).map((path) => `<path d="${path}"/>`).join('')
  const label = kind === 'folder' ? 'Shared folder' : 'Shared file'
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" role="img" aria-label="${label}"><rect width="1200" height="630" rx="36" fill="#f7f8fb"/><rect x="64" y="64" width="1072" height="502" rx="28" fill="#ffffff" stroke="#dfe5ee" stroke-width="3"/><circle cx="188" cy="190" r="72" fill="#e7f7f5"/><g transform="translate(148 150) scale(3.33)" fill="none" stroke="#087f78" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</g><text x="300" y="190" font-family="Inter,Arial,sans-serif" font-size="28" font-weight="600" fill="#68758a">VAULT</text><text x="300" y="250" font-family="Inter,Arial,sans-serif" font-size="50" font-weight="700" fill="#172033">${label}</text><text x="300" y="310" font-family="Inter,Arial,sans-serif" font-size="25" fill="#68758a">View and download securely</text><rect x="300" y="388" width="248" height="56" rx="28" fill="#087f78"/><text x="424" y="425" text-anchor="middle" font-family="Inter,Arial,sans-serif" font-size="22" font-weight="600" fill="#ffffff">Open in Vault</text></svg>`
}

// Only browsers follow this link automatically. Keep the script constant so its
// CSP hash authorizes exactly this behavior, independently of the shared name.
const openShareScript = 'location.replace(document.getElementById("open-share").href)'
export const previewScriptHash = createHash('sha256').update(openShareScript).digest('base64')

export function renderPublicSharePreview(options: { title: string; description: string; canonicalUrl: string; openUrl: string; kind: 'folder' | 'file'; imageUrl: string }) {
  const title = `${options.title} · Vault`
  return `<!doctype html>
<html lang="en"><head>
  <meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(options.description)}">
  <link rel="canonical" href="${escapeHtml(options.canonicalUrl)}">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="Vault">
  <meta property="og:title" content="${escapeHtml(options.title)}">
  <meta property="og:description" content="${escapeHtml(options.description)}">
  <meta property="og:url" content="${escapeHtml(options.canonicalUrl)}">
  <meta property="og:image" content="${escapeHtml(options.imageUrl)}">
  <meta property="og:image:type" content="image/png">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="Shared ${options.kind}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image" content="${escapeHtml(options.imageUrl)}">
</head><body><main>
  ${publicIcon(options.kind, 44)}
  <h1>${escapeHtml(options.title)}</h1>
  <p>${escapeHtml(options.description)}</p>
  <a id="open-share" href="${escapeHtml(options.openUrl)}">Open shared item</a>
</main><script>${openShareScript}</script></body></html>`
}

export function renderPublicShell(title: string, content: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} · Vault</title><style>:root{--accent:${ACCENTS.indigo.light};--font:${FONTS.inter.family}}${publicShareStyle}</style></head><body class="public-share"><header class="topbar"><a class="brand" href="/"><span>◆</span>Vault</a><span class="pill">Shared with you</span></header><main>${content}</main></body></html>`
}
export function renderPublicError(status: number, unavailable = false) {
  const title = status >= 500 ? 'Something went wrong' : unavailable ? 'Files unavailable' : 'Page not found'
  const message = status >= 500 ? 'We could not load this share. Please try again later.' : unavailable ? 'This link may have expired, been revoked, or the files may have been removed. Ask the sender for a new link.' : 'The page you are looking for does not exist. Check the link and try again.'
  return renderPublicShell(title, `<section class="public-error">${publicIcon(unavailable ? 'lock' : 'file',44)}<span class="label">${status >= 500 ? 'Unable to load' : '404 · Unavailable'}</span><h1>${title}</h1><p>${message}</p><a class="public-button" href="/">Go to Vault</a></section>`)
}
