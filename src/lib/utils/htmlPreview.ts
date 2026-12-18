/**
 * A self-contained document for previewing a cell's value as HTML inside a
 * sandboxed iframe (`sandbox=""`: no scripts, forms, popups or top navigation,
 * and a unique origin, so it can't reach the app).
 *
 * The CSP also stops it loading anything from the network (images, fonts,
 * stylesheets), so viewing a value can't call out to a tracking pixel; only
 * inline styles and data: URLs render. Meta refresh tags are removed so the
 * frame can't navigate itself away, and links are made inert.
 */

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";

const META_REFRESH = /<meta\b[^>]*http-equiv\s*=\s*["']?\s*refresh[^>]*>/gi;

export function htmlPreviewDocument(html: string): string {
  const body = html.replace(META_REFRESH, '');
  return (
    '<!doctype html><html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    '<style>html{color-scheme:light dark}body{margin:12px;font-family:system-ui,sans-serif}' +
    'a[href]{pointer-events:none}</style>' +
    `</head><body>${body}</body></html>`
  );
}
