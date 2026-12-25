/**
 * Models that reason aloud before answering unless told not to (Ollama's "think" switch). Qwen3, the default model
 * since 2026-12-17, does: left on, its reasoning ("<think> Okay, let's tackle this query…") reached the screen and used
 * up the answer's length before the answer itself.
 */
export const thinks = (model: string) => /^(?:qwen3|deepseek-r1|magistral)/i.test(model.split('/').pop() ?? model);

/** Add to every Ollama /api/chat body: { ...thinkingOff(model) }. */
export const thinkingOff = (model: string) => (thinks(model) ? { think: false as const } : {});

/** The answer without any reasoning block a model still wrote (an unclosed one is cut to the end). */
export const withoutThinking = (text: string) => text.replace(/<think>[\s\S]*?(?:<\/think>|$)/gi, '').trim();
