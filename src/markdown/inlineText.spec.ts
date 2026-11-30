import { describe, expect, it } from 'vitest';
import { prettierInline } from './inlineText.js';

describe('prettierInline', () => {
  it('writes emphasis with underscores', () => {
    expect(prettierInline('see *above* now')).toBe('see _above_ now');
  });

  it('writes strong with stars', () => {
    expect(prettierInline('a __bold__ move')).toBe('a **bold** move');
  });

  it('keeps intraword stars, snake_case and strong stars', () => {
    expect(prettierInline('a*b*c snake_case **x**')).toBe('a*b*c snake_case **x**');
  });

  it('leaves code spans untouched', () => {
    expect(prettierInline('use `*x*` and *y*')).toBe('use `*x*` and _y_');
  });

  it('joins lines', () => {
    expect(prettierInline('one\n  two \n')).toBe('one two');
  });
});
