import { describe, it, expect } from 'vitest';
import { htmlPreviewDocument } from './htmlPreview';

describe('htmlPreviewDocument', () => {
  it('wraps the value in a document with a CSP that blocks the network', () => {
    const doc = htmlPreviewDocument('<b>Hi</b>');
    expect(doc).toContain('<body><b>Hi</b></body>');
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain('img-src data:');
  });

  it('puts the CSP before the value so the value cannot come first', () => {
    const doc = htmlPreviewDocument('<img src="https://example.com/x.png">');
    expect(doc.indexOf('Content-Security-Policy')).toBeLessThan(doc.indexOf('<img'));
  });

  it('removes meta refresh tags', () => {
    const doc = htmlPreviewDocument(
      '<META HTTP-EQUIV="refresh" content="0;url=https://example.com">text',
    );
    expect(doc).not.toMatch(/refresh/i);
    expect(doc).toContain('text');
  });
});
