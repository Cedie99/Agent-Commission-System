/** The names printed on the "Prepared by" and "Approved by" lines of a downloaded file; a missing one leaves its line blank to write on. */
export interface SignatureNames {
  preparedBy?: string;
  approvedBy?: string;
}
