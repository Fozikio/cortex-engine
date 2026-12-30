/**
 * The default config names Ollama as its language model, and a fresh machine does not run it.
 * observe, query, context and predict have to work all the same: HyDE and salience scoring improve
 * a result, they are not needed to produce one.
 */

import { describe, expect, it, vi } from 'vitest';
import { contextTool } from './context.js';
import { observeTool } from './observe.js';
import { predictTool } from './predict.js';
import { queryTool } from './query.js';
import { SqliteCortexStore } from '../stores/sqlite.js';
import type { ToolContext } from '../mcp/tools.js';

const DOWN = 'Ollama not reachable at http://localhost:11434. Is Ollama running?';

function makeContext(llmUp = false): ToolContext {
  const store = new SqliteCortexStore(':memory:', 'test');
  const down = async (): Promise<never> => { throw new Error(DOWN); };
  return {
    namespaces: {
      getStore: vi.fn(() => store),
      getDefaultNamespace: vi.fn(() => 'default'),
      getConfig: vi.fn(() => ({})),
    },
    embed: {
      name: 'fake-embed',
      // The question sits at 0.25 from the fact, about what all-MiniLM-L6-v2 gives a real pair.
      embed: vi.fn(async (text: string) => (/token/i.test(text) ? [1, 0, 0] : /auth/i.test(text) ? [0.25, 0, 0.968] : [0, 1, 0])),
    },
    llm: {
      name: 'fake-llm',
      modelId: 'fake-model',
      generate: vi.fn(llmUp ? async () => 'A passage about auth tokens.' : down),
      generateJSON: vi.fn(llmUp ? async () => ({ composite: 0.4 }) : down),
    },
    session: { getProvenance: vi.fn(() => undefined) },
    triggers: { getTriggersForEventInNamespace: vi.fn(() => []) },
    bridges: { getRulesForEvent: vi.fn(() => []) },
    allTools: [],
    nli: undefined,
    llmTier: 'low',
  } as unknown as ToolContext;
}

const FACT = 'The API uses JWT tokens with 1h expiry';
const OTHER = 'The bakery opens at seven on Sundays';

describe('without a language model', () => {
  it('query finds what observe just stored', async () => {
    const ctx = makeContext();
    expect((await observeTool.handler({ text: FACT }, ctx))['action']).toBe('created');
    await observeTool.handler({ text: OTHER }, ctx);

    const result = await queryTool.handler({ text: 'how does auth work?' }, ctx);
    const results = result['results'] as { definition: string }[];
    expect(results.map((r) => r.definition)).toEqual([FACT]);
    expect(result['hyde_used']).toBe(false);
    expect(result['hyde_skipped']).toBe(DOWN);

    const strict = await queryTool.handler({ text: 'how does auth work?', min_score: 0.3 }, ctx);
    expect(strict['count']).toBe(0);
  });

  it('context and predict answer too', async () => {
    const ctx = makeContext();
    await observeTool.handler({ text: FACT }, ctx);
    for (const tier of ['L1', 'L2']) {
      const result = await contextTool.handler({ text: 'auth', tier }, ctx);
      expect(result['count']).toBe(1);
      expect(result['hyde_used']).toBe(false);
    }
    const predicted = await predictTool.handler({ context: 'auth' }, ctx);
    expect(predicted['hyde_skipped']).toBe(DOWN);
  });

  it('a low salience the caller gave still queues', async () => {
    const result = await observeTool.handler({ text: FACT, salience: 0.3 }, makeContext());
    expect(result['action']).toBe('queued');
  });
});

describe('with a language model', () => {
  it('keeps HyDE on, and still queues an observation it scored as minor', async () => {
    const ctx = makeContext(true);
    expect((await observeTool.handler({ text: FACT }, ctx))['action']).toBe('queued');
    const result = await queryTool.handler({ text: 'how does auth work?' }, ctx);
    expect(result['hyde_used']).toBe(true);
    expect(result['hyde_skipped']).toBeUndefined();
  });
});
