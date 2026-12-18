import { describe, expect, it } from 'vitest';
import { FileSignaturesDto } from '@ocs/shared';
import { pickSignatureNames } from '../src/settings/file-signatures';

describe('names on downloaded files (Settings → Names on downloaded files)', () => {
  it('prints the saved names', () => {
    expect(pickSignatureNames({ preparedBy: 'Sample Preparer', approvedBy: 'Sample Approver' }, 'Account Name')).toEqual({ preparedBy: 'Sample Preparer', approvedBy: 'Sample Approver' });
  });

  it('with no Prepared by saved, prints the downloading account’s name; with neither, leaves both lines blank', () => {
    expect(pickSignatureNames({ preparedBy: null, approvedBy: 'Sample Approver' }, 'Account Name')).toEqual({ preparedBy: 'Account Name', approvedBy: 'Sample Approver' });
    expect(pickSignatureNames({ preparedBy: null, approvedBy: null }, null)).toEqual({ preparedBy: undefined, approvedBy: undefined });
  });

  it('trims the names, saves a blank one as none, and refuses a very long one', () => {
    expect(FileSignaturesDto.parse({ preparedBy: '  Sample Preparer ', approvedBy: '   ' })).toEqual({ preparedBy: 'Sample Preparer', approvedBy: null });
    expect(FileSignaturesDto.parse({})).toEqual({ preparedBy: null, approvedBy: null });
    expect(FileSignaturesDto.safeParse({ preparedBy: 'x'.repeat(121), approvedBy: null }).success).toBe(false);
  });
});
