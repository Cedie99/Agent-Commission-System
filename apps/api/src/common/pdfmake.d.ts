/** The part of pdfmake 0.3's Node API the API uses (the package ships no types). */
declare module 'pdfmake' {
  interface FontFiles {
    normal: string;
    bold: string;
    italics: string;
    bolditalics: string;
  }
  interface OutputDocument {
    getBuffer(): Promise<Buffer>;
  }
  interface PdfMake {
    setFonts(fonts: Record<string, FontFiles>): void;
    /** Return false to refuse loading a URL (images, fonts) named in a document. */
    setUrlAccessPolicy(allow: (url: string) => boolean): void;
    /** Return false to refuse reading a local file named in a document. */
    setLocalAccessPolicy(allow: (path: string) => boolean): void;
    createPdf(docDefinition: object): OutputDocument;
  }
  const pdfmake: PdfMake;
  export = pdfmake;
}
