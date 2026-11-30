/**
 * The Prettier style every document specrun writes into a repo is rendered for (CTD-18).
 * Runtime code only carries the values; `prettier` itself is a dev dependency used by specs.
 */
export const SPECRUN_PRETTIER_STYLE = { singleQuote: true, printWidth: 100 } as const;
