/**
 * query — search memories by meaning with HyDE expansion and spread activation.
 */

import type { ToolDefinition } from '../mcp/tools.js';
import type { CortexStore } from '../core/store.js';
import {
  hydeExpand,
  spreadActivation,
  cosineSimilarity,
} from '../engines/memory.js';
import { retrievability, elapsedDaysSince } from '../engines/fsrs.js';
import { str, optStr, optNum, optBool, fireTriggers, fireBridges } from './_helpers.js';
import { normalizeSalience } from '../engines/salience.js';

/**
 * Default `min_score`. A bare question sits further from the fact that answers it than a HyDE passage does,
 * so a search whose expansion was skipped needs a lower floor. Measured with all-MiniLM-L6-v2 on 16
 * question/fact pairs: 0.3 keeps 7 of the right answers, 0.2 keeps 13 and lets 5% of unrelated facts through.
 */
const MIN_SCORE = 0.3;
const MIN_SCORE_UNEXPANDED = 0.2;

export const queryTool: ToolDefinition = {
  name: 'query',
  category: 'memory',
  description: 'Returns memories ranked by semantic similarity to a question, with HyDE expansion, graph spread activation, and FSRS retrievability weighting.',
  whenToUse: 'You have a topic or question and want the most relevant stored memories, including via graph hops.',
  doNotUse: 'You know the exact id (use retrieve) or want recent observations chronologically (use recall).',
  inputSchema: {
    type: 'object',
    properties: {
      text: { type: 'string', description: 'What to search for — a topic, question, or concept' },
      namespace: { type: 'string', description: 'Memory namespace to search (defaults to default)' },
      limit: { type: 'number', description: 'Max results (default: 5)' },
      hyde: { type: 'boolean', description: 'Expand query for better conceptual matches (default: true)' },
      min_score: { type: 'number', description: 'Minimum similarity score threshold (default: 0.3, or 0.2 when no language model could expand the query). Results below this are dropped.' },
      category: { type: 'string', description: 'Filter results to a specific category (belief, pattern, entity, topic, value, project, insight, observation)' },
      lexical: { type: 'boolean', description: 'Merge full-text keyword matches into the candidate set for exact-term recall (default: true)' },
    },
    required: ['text'],
  },
  async handler(args, ctx) {
    const text = str(args, 'text');
    const namespace = optStr(args, 'namespace');
    const limit = optNum(args, 'limit', 5);
    const useHyde = optBool(args, 'hyde', true);
    const categoryFilter = optStr(args, 'category');
    const useLexical = optBool(args, 'lexical', true);

    const store: CortexStore = ctx.namespaces.getStore(namespace);

    // Embed query — with HyDE expansion if enabled
    let queryEmbedding: number[];
    let hydeSkipped: string | undefined;
    if (useHyde) {
      queryEmbedding = await hydeExpand(text, ctx.llm, ctx.embed, (reason) => { hydeSkipped = reason; });
    } else {
      queryEmbedding = await ctx.embed.embed(text);
    }

    const minScore = optNum(args, 'min_score', hydeSkipped === undefined ? MIN_SCORE : MIN_SCORE_UNEXPANDED);

    // Find nearest memories (fetch extra to allow for filtering)
    const fetchLimit = Math.max(limit * 3, 15);
    const nearest = await store.findNearest(queryEmbedding, fetchLimit);

    // Hybrid recall: merge lexical (FTS/BM25) hits the vector search missed —
    // exact IDs, proper nouns, rare terms. Lexical-only candidates are
    // re-scored by cosine so downstream ranking stays uniform; memories
    // without a usable embedding keep their lexical score.
    let lexicalAdded = 0;
    if (useLexical) {
      try {
        const lexicalHits = await store.searchText(text, fetchLimit);
        const seen = new Set(nearest.map((r) => r.memory.id));
        for (const hit of lexicalHits) {
          if (seen.has(hit.memory.id)) continue;
          const memory = await store.getMemory(hit.memory.id);
          if (!memory) continue;
          const score = memory.embedding.length === queryEmbedding.length
            ? cosineSimilarity(queryEmbedding, memory.embedding)
            : hit.score;
          nearest.push({ memory: hit.memory, score, distance: 1 - score });
          lexicalAdded++;
        }
      } catch {
        // Lexical recall is best-effort — semantic results still stand.
      }
    }

    // Spread activation for richer results — pass query embedding for query-conditioned BFS
    const activated = await spreadActivation(store, nearest, queryEmbedding);

    // Score retrievability, apply composite ranking, filter, and touch accessed memories
    const now = new Date();
    const scored = await Promise.all(
      activated.map(async (r) => {
        const memory = await store.getMemory(r.memory.id);
        const daysSince = memory?.fsrs.last_review
          ? elapsedDaysSince(memory.fsrs.last_review)
          : 0;
        const ret = memory
          ? retrievability(memory.fsrs.stability, daysSince)
          : r.score;

        // Composite score: similarity * retrievability * salience factor
        // Salience is 0-1, boost it so mid-salience memories aren't penalized too hard
        const salienceFactor = 0.5 + normalizeSalience(r.memory.salience) * 0.5; // maps 0-1 → 0.5-1.0
        const compositeScore = r.score * ret * salienceFactor;

        return {
          id: r.memory.id,
          name: r.memory.name,
          definition: r.memory.definition,
          category: r.memory.category,
          salience: r.memory.salience,
          confidence: r.memory.confidence,
          score: r.score,
          composite_score: compositeScore,
          hop_count: r.hop_count,
          retrievability: ret,
          last_accessed: now.toISOString(),
          provenance: r.memory.provenance,
        };
      })
    );

    // Filter by min_score, category, then sort by composite score
    const filtered = scored
      .filter(r => r.score >= minScore)
      .filter(r => !categoryFilter || r.category === categoryFilter)
      .sort((a, b) => b.composite_score - a.composite_score)
      .slice(0, limit);

    // Touch accessed memories and store retrieval metadata
    await Promise.all(filtered.map(async (r) => {
      await store.touchMemory(r.id, {});
      await store.updateMemory(r.id, {
        last_retrieval_score: r.score,
        last_hop_count: r.hop_count,
      });
    }));

    // Fire triggers and bridges after query
    const resolvedNs = namespace ?? ctx.namespaces.getDefaultNamespace();
    await fireTriggers(ctx, resolvedNs, 'query', text, { query: text, result_count: filtered.length }, ctx.allTools);
    await fireBridges(ctx, resolvedNs, 'query', { query: text, result_count: filtered.length }, ctx.allTools);

    return {
      query: text,
      hyde_used: useHyde && hydeSkipped === undefined,
      hyde_skipped: hydeSkipped,
      lexical_used: useLexical,
      lexical_added: lexicalAdded,
      namespace: resolvedNs,
      count: filtered.length,
      results: filtered,
    };
  },
};
