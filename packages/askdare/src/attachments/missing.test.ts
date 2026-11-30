import { describe, expect, it } from 'vitest';
import { missingAttachmentText } from './missing';

describe('missingAttachmentText', () => {
  it('names the file when it has a name (ADR-0037, decision 6)', () => {
    expect(missingAttachmentText({ kind: 'pdf', name: 'invoice.pdf' })).toBe(
      '[Attachment "invoice.pdf" is no longer available.]',
    );
  });

  it('says what kind of file it was without one', () => {
    expect(missingAttachmentText({ kind: 'image' })).toBe(
      '[An attached image is no longer available.]',
    );
    expect(missingAttachmentText({ kind: 'pdf', name: '  ' })).toBe(
      '[An attached PDF is no longer available.]',
    );
  });

  it('keeps a name on one line, inside its quotes and short', () => {
    expect(missingAttachmentText({ kind: 'pdf', name: 'a"]\nb\u0000c.pdf' })).toBe(
      '[Attachment "a b c.pdf" is no longer available.]',
    );
    const long = missingAttachmentText({ kind: 'pdf', name: 'x'.repeat(500) });
    expect(long).toHaveLength('[Attachment "" is no longer available.]'.length + 100);
  });
});
