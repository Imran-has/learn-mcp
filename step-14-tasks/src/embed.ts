/**
 * embed.ts — thin wrapper around Workers AI bge-m3 embeddings.
 *
 * In production, this calls the real model and validates the result.
 * In tests, set env.TEST_EMBEDDER = "deterministic" to get a fast, stable
 * fake vector that varies by text without touching the AI binding.
 */

import type { Env } from "./index.js";

const EXPECTED_DIMS = 1024;

/**
 * Return a simple deterministic hash value in [0, 1) for a string.
 * Different characters in the input produce different values, giving each
 * fake vector a unique shape without being random on every call.
 */
function deterministicHash(text: string, seed: number): number {
  let h = seed ^ 0x9e3779b9;
  for (let i = 0; i < text.length; i++) {
    // Why djb2-style mixing: fast, no imports, good bit spread for a fake.
    h = Math.imul(h ^ text.charCodeAt(i), 0x9e3779b9);
    h ^= h >>> 16;
  }
  // Bring into [0, 1) using unsigned right-shift to remove the sign bit.
  return ((h >>> 0) / 0x1_0000_0000);
}

/**
 * Produce a 1 024-dimensional fake embedding for `text`.
 * Values are deterministic: the same text always yields the same vector.
 */
function fakeEmbedding(text: string): number[] {
  return Array.from({ length: EXPECTED_DIMS }, (_, i) =>
    deterministicHash(text, i)
  );
}

/**
 * Embed `text` using Workers AI bge-m3 and return the 1 024-dim float vector.
 *
 * @throws if the model returns a vector with the wrong number of dimensions.
 */
export async function embed(text: string, env: Env): Promise<number[]> {
  if (env.TEST_EMBEDDER === "deterministic") {
    return fakeEmbedding(text);
  }

  // Run the model. The response type from Workers AI wraps embeddings in a
  // `data` array; each entry is a float array for one input text.
  const result = await env.AI.run("@cf/baai/bge-m3", { text: [text] }) as {
    data: number[][];
    shape: number[];
  };

  const vector = result.data[0];
  if (!vector || vector.length !== EXPECTED_DIMS) {
    throw new Error(
      `bge-m3 returned ${vector?.length ?? 0} dimensions; expected ${EXPECTED_DIMS}.`
    );
  }

  return vector;
}
