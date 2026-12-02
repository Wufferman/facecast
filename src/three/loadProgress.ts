/** Fine-grained progress text from loaders (e.g. STEP import), shown by the editor's loading indicator. */
export const loadProgress: { report: (text: string) => void } = { report: () => undefined };
