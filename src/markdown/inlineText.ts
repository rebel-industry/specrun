const CODE_SPAN = /(`+)[^`][\s\S]*?\1(?!`)/g;
const STRONG_UNDERSCORE = /(^|[^\w_])__(?![\s_])([^\n]+?)(?<![\s_])__(?!\w)/g;
const EMPHASIS_STAR = /(^|[^\w*])\*(?![\s*])([^*\n]+?)(?<![\s*])\*(?![\w*])/g;

function normalizeEmphasis(text: string): string {
  return text.replace(STRONG_UNDERSCORE, '$1**$2**').replace(EMPHASIS_STAR, '$1_$2_');
}

/**
 * Free text copied into a generated document, on one line and in the form Prettier writes for it
 * (CTD-17): `*x*` → `_x_`, `__x__` → `**x**`. Code spans stay untouched.
 */
export function prettierInline(text: string): string {
  const joined = text.replace(/\s*\n\s*/g, ' ').trim();
  let result = '';
  let last = 0;
  for (const match of joined.matchAll(CODE_SPAN)) {
    result += normalizeEmphasis(joined.slice(last, match.index)) + match[0];
    last = match.index + match[0].length;
  }
  return result + normalizeEmphasis(joined.slice(last));
}
