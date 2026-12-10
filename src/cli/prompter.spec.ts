import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { askYes, createPrompter, createTerminalPrompter } from './prompter.js';

describe('createTerminalPrompter', () => {
  it('refs the input again, so a question after the Ink dashboard keeps node alive', async () => {
    const input = new PassThrough();
    let refs = 0;
    Object.assign(input, { ref: () => void refs++ });
    const prompter = createTerminalPrompter(input, new PassThrough());

    expect(refs).toBe(1);
    const answer = prompter.confirm('Go?', false);
    input.write('y\n');
    await expect(answer).resolves.toBe(true);
    prompter.close();
  });

  it('shows what Enter takes dimmed in a terminal and clears it on the first key', async () => {
    const input = new PassThrough();
    const output = Object.assign(new PassThrough(), { isTTY: true, columns: 80 });
    let written = '';
    output.on('data', (chunk: Buffer) => (written += chunk.toString()));
    const prompter = createTerminalPrompter(input, output);

    const answer = prompter.confirm('Go?', true);
    expect(written).toContain('Go? [Y/n] \x1b[11G\x1b[2mY\x1b[22m\x1b[1D');
    input.write('n');
    expect(written).toContain('n\x1b[K');
    input.write('\r');
    await expect(answer).resolves.toBe(false);
    prompter.close();
  });
});

describe('Prompter.choose', () => {
  const options = [
    { key: '1', label: 'Workspace' },
    { key: '2', label: 'Limits' },
  ];

  function scripted(answers: string[]): {
    prompts: string[];
    prompter: ReturnType<typeof createPrompter>;
  } {
    const prompts: string[] = [];
    const queue = [...answers];
    const prompter = createPrompter((prompt) => {
      prompts.push(prompt);
      return Promise.resolve(queue.shift() ?? '');
    });
    return { prompts, prompter };
  }

  it('takes the fallback on Enter and lists the options one per line', async () => {
    const { prompts, prompter } = scripted(['']);
    await expect(prompter.choose('Choice', options, '2')).resolves.toBe('2');
    expect(prompts).toEqual(['  1) Workspace\n  2) Limits\nChoice [2]: ']);
  });

  it('asks again on an unknown key', async () => {
    const { prompts, prompter } = scripted(['9', '1']);
    await expect(prompter.choose('Choice', options, '2')).resolves.toBe('1');
    expect(prompts).toHaveLength(2);
  });
});

describe('askYes', () => {
  it('stamps the question with the clock time, for whoever comes back to the terminal', async () => {
    const prompts: string[] = [];
    const prompter = createPrompter((prompt) => {
      prompts.push(prompt);
      return Promise.resolve('');
    });

    const yes = await askYes(
      { prompter: () => prompter, now: () => new Date(2026, 11, 10, 18, 42, 3) },
      'Run specrun close on the finished specs?',
    );

    expect(yes).toBe(true);
    expect(prompts).toEqual(['18:42:03 Run specrun close on the finished specs? [Y/n] ']);
  });
});
