import type { Readable } from 'node:stream';
import { safeRequest, SafeHttpError } from '../media/safe-http.js';
import { isValidModel } from './settings.js';

export type ProviderErrorKind =
  | 'auth'
  | 'rate'
  | 'unsupported_tools'
  | 'bad_request'
  | 'unavailable'
  | 'timeout'
  | 'empty'
  | 'model';

export class ProviderError extends Error {
  constructor(readonly kind: ProviderErrorKind) {
    super(kind);
    this.name = 'ProviderError';
  }
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  args: string;
}

export interface Completion {
  text: string;
  toolCalls: ToolCall[];
  /** Provider-reported tokens for this call, or null when the provider sent no usage. */
  usage: { prompt: number; completion: number; total: number } | null;
  /** The provider stopped because it ran out of tokens, so the text may end mid sentence. */
  truncated: boolean;
}

/** Where to send a call. The key is decrypted by the caller and never logged here. */
export interface Target {
  baseUrl: string;
  model: string;
  apiKey: string;
}

const MAX_RESPONSE_BYTES = 256 * 1024;
/** 25 seconds to the first byte, 60 seconds in all. */
export const FIRST_BYTE_MS = 25_000;
export const TOTAL_MS = 60_000;

function endpoint(base: string, path: string): { host: string; port: number; path: string } {
  const url = new URL(base);
  return {
    host: url.hostname,
    port: url.port ? Number(url.port) : 443,
    path: `${url.pathname.replace(/\/+$/, '')}${path}`,
  };
}

async function drain(stream: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) {
      stream.destroy();
      break;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function classify(status: number, body: string): ProviderError {
  if (status === 401 || status === 403) return new ProviderError('auth');
  if (status === 429) return new ProviderError('rate');
  if (status >= 500) return new ProviderError('unavailable');
  if ([400, 404, 422].includes(status)) {
    if (/\b(tools?|function|tool_choice|functions)\b/i.test(body) && !/\bmodel\b/i.test(body)) {
      return new ProviderError('unsupported_tools');
    }
    if (
      /\bmodel\b/i.test(body) &&
      /(not found|does not exist|unknown|invalid|no such|not supported|unavailable)/i.test(body)
    ) {
      return new ProviderError('model');
    }
    if (/\b(tools?|tool_choice)\b/i.test(body)) return new ProviderError('unsupported_tools');
  }
  return new ProviderError('bad_request');
}

async function call(
  target: Target,
  method: 'GET' | 'POST',
  path: string,
  payload: unknown,
  accept: string,
  holder?: { stream?: Readable },
): Promise<{ status: number; stream: Readable; type: string }> {
  const to = endpoint(target.baseUrl, path);
  const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
  const headers: Record<string, string> = {
    Host: to.host,
    Authorization: `Bearer ${target.apiKey}`,
    Accept: accept,
    'User-Agent': 'site-assistant/2',
  };
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(body.length);
  }
  try {
    const response = await safeRequest({
      protocol: 'https:',
      host: to.host,
      port: to.port,
      method,
      path: to.path,
      headers,
      body,
      allowPrivate: false,
      stream: true,
      totalTimeoutMs: FIRST_BYTE_MS,
      streamTimeoutMs: TOTAL_MS - FIRST_BYTE_MS,
    });
    if (holder && response.stream) holder.stream = response.stream;
    return {
      status: response.status,
      stream: response.stream as Readable,
      type: String(response.headers['content-type'] ?? ''),
    };
  } catch (error) {
    if (error instanceof SafeHttpError && error.reason === 'timeout')
      throw new ProviderError('timeout');
    throw new ProviderError('unavailable');
  }
}

/** The model names the provider offers, for the picker. Any id the provider uses is kept. */
export async function listModels(target: Omit<Target, 'model'>): Promise<string[]> {
  const response = await call(
    { ...target, model: '' },
    'GET',
    '/models',
    undefined,
    'application/json',
  );
  const raw = (await drain(response.stream, MAX_RESPONSE_BYTES)).toString('utf8');
  if (response.status !== 200) throw classify(response.status, raw.slice(0, 500));
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProviderError('bad_request');
  }
  return extractModelIds(parsed);
}

/** Reads the common shapes: {data:[{id}]}, {models:[{id|name}]}, a bare array, strings. */
export function extractModelIds(parsed: unknown): string[] {
  const list: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as { data?: unknown })?.data)
      ? (parsed as { data: unknown[] }).data
      : Array.isArray((parsed as { models?: unknown })?.models)
        ? (parsed as { models: unknown[] }).models
        : Array.isArray((parsed as { result?: unknown })?.result)
          ? (parsed as { result: unknown[] }).result
          : [];
  const ids: string[] = [];
  for (const entry of list) {
    let id = '';
    if (typeof entry === 'string') id = entry;
    else if (entry && typeof entry === 'object') {
      const e = entry as { id?: unknown; name?: unknown; model?: unknown };
      id = [e.id, e.name, e.model].find((v): v is string => typeof v === 'string') ?? '';
    }
    id = id.trim();
    if (id && isValidModel(id)) ids.push(id);
  }
  return [...new Set(ids)].sort((a, b) => a.localeCompare(b)).slice(0, 1000);
}

/* Reasoning text ----------------------------------------------------------------------------- */

const OPEN_TAGS = ['<think>', '<thinking>'];
const CLOSE_TAGS = ['</think>', '</thinking>'];

/** Length of the longest end of `text` that is the start of one of `tags`. */
function partialTagLength(text: string, tags: string[]): number {
  let best = 0;
  for (const tag of tags) {
    for (let n = Math.min(tag.length - 1, text.length); n > best; n -= 1) {
      if (tag.startsWith(text.slice(text.length - n))) {
        best = n;
        break;
      }
    }
  }
  return best;
}

/**
 * Removes <think>...</think> reasoning from streamed text, even when a tag is split across
 * chunks. What is inside the tags is dropped and never shown.
 */
export class ThinkFilter {
  private open = false;
  private pending = '';
  /** True once any reasoning was seen. */
  sawThinking = false;

  feed(chunk: string): string {
    let buf = this.pending + chunk;
    this.pending = '';
    let out = '';
    for (;;) {
      if (!this.open) {
        const found = OPEN_TAGS.map((t) => ({ t, i: buf.indexOf(t) }))
          .filter((x) => x.i !== -1)
          .sort((a, b) => a.i - b.i)[0];
        if (found) {
          out += buf.slice(0, found.i);
          buf = buf.slice(found.i + found.t.length);
          this.open = true;
          this.sawThinking = true;
          continue;
        }
        const hold = partialTagLength(buf, OPEN_TAGS);
        out += buf.slice(0, buf.length - hold);
        this.pending = buf.slice(buf.length - hold);
        return out;
      }
      const close = CLOSE_TAGS.map((t) => ({ t, i: buf.indexOf(t) }))
        .filter((x) => x.i !== -1)
        .sort((a, b) => a.i - b.i)[0];
      if (close) {
        buf = buf.slice(close.i + close.t.length);
        this.open = false;
        continue;
      }
      const hold = partialTagLength(buf, CLOSE_TAGS);
      this.pending = buf.slice(buf.length - hold);
      return out;
    }
  }

  /** Whatever was held back at the end of the stream, when it is ordinary text. */
  flush(): string {
    const rest = this.open ? '' : this.pending;
    this.pending = '';
    return rest;
  }

  get thinking(): boolean {
    return this.open;
  }
}

/* One call ----------------------------------------------------------------------------------- */

interface Delta {
  content?: unknown;
  reasoning_content?: unknown;
  reasoning?: unknown;
  tool_calls?: Array<{
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const p = part as { type?: unknown; text?: unknown };
          if (
            (p.type === undefined || p.type === 'text' || p.type === 'output_text') &&
            typeof p.text === 'string'
          ) {
            return p.text;
          }
        }
        return '';
      })
      .join('');
  }
  return '';
}

export interface CompleteOptions {
  tools: readonly unknown[] | null;
  maxTokens: number;
  temperature: number;
  /** Answer text only. Reasoning never reaches this. */
  onDelta: (text: string) => void;
  /** Called once when the model starts reasoning. */
  onThinking?: () => void;
  /** Called the first time a tool call is seen in the stream. */
  onToolStart?: () => void;
  holder?: { stream?: Readable };
}

/**
 * One chat completion, streamed. Handles providers that send comment lines, usage chunks,
 * [DONE], tool calls split over chunks, reasoning fields and <think> tags, text in a few odd
 * shapes, and providers that ignore "stream". Nothing from the exchange is logged here.
 */
export async function complete(
  target: Target,
  messages: ChatMessage[],
  options: CompleteOptions,
): Promise<Completion> {
  const payload: Record<string, unknown> = {
    model: target.model,
    messages,
    stream: true,
    stream_options: { include_usage: true },
    max_tokens: options.maxTokens,
    temperature: options.temperature,
  };
  if (options.tools) {
    payload.tools = options.tools;
    payload.tool_choice = 'auto';
  }
  const response = await call(
    target,
    'POST',
    '/chat/completions',
    payload,
    'text/event-stream',
    options.holder,
  );
  if (response.status !== 200) {
    const text = (await drain(response.stream, 4096)).toString('utf8');
    throw classify(response.status, text);
  }

  const filter = new ThinkFilter();
  let text = '';
  let thinkingSignalled = false;
  let toolSignalled = false;
  let truncated = false;
  let usage: Completion['usage'] = null;
  const calls = new Map<number, ToolCall>();

  const signalThinking = (): void => {
    if (thinkingSignalled) return;
    thinkingSignalled = true;
    options.onThinking?.();
  };

  const takeText = (raw: string): void => {
    if (!raw) return;
    const visible = filter.feed(raw);
    if (filter.sawThinking) signalThinking();
    if (visible) {
      text += visible;
      options.onDelta(visible);
    }
  };

  const take = (delta: Delta): void => {
    if (
      (typeof delta.reasoning_content === 'string' && delta.reasoning_content) ||
      (typeof delta.reasoning === 'string' && delta.reasoning)
    ) {
      signalThinking();
    }
    takeText(textOf(delta.content));
    for (const piece of delta.tool_calls ?? []) {
      if (!toolSignalled) {
        toolSignalled = true;
        options.onToolStart?.();
      }
      const index = typeof piece.index === 'number' ? piece.index : 0;
      const existing = calls.get(index) ?? { id: '', name: '', args: '' };
      if (piece.id) existing.id = piece.id;
      if (piece.function?.name) existing.name += piece.function.name;
      if (piece.function?.arguments) existing.args += piece.function.arguments;
      calls.set(index, existing);
    }
  };

  const readUsage = (u: unknown): void => {
    if (!u || typeof u !== 'object') return;
    const x = u as { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
    const prompt = Number(x.prompt_tokens ?? 0) || 0;
    const completion = Number(x.completion_tokens ?? 0) || 0;
    const total = Number(x.total_tokens ?? prompt + completion) || prompt + completion;
    if (total > 0) usage = { prompt, completion, total };
  };

  const readChunk = (parsed: Record<string, unknown>): void => {
    readUsage(parsed.usage);
    const choice = (parsed.choices as Array<Record<string, unknown>> | undefined)?.[0];
    if (choice) {
      const delta = (choice.delta ?? choice.message) as Delta | undefined;
      if (delta) take(delta);
      else if (typeof choice.text === 'string') takeText(choice.text);
      if (choice.finish_reason === 'length') truncated = true;
    } else if (typeof parsed.response === 'string') {
      takeText(parsed.response);
    }
  };

  if (!/text\/event-stream/i.test(response.type)) {
    // A provider that ignored "stream": read the whole answer and treat it as one block.
    const raw = (await drain(response.stream, MAX_RESPONSE_BYTES)).toString('utf8');
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const choice = (parsed.choices as Array<Record<string, unknown>> | undefined)?.[0];
      const message = choice?.message as (Delta & { tool_calls?: Delta['tool_calls'] }) | undefined;
      readUsage(parsed.usage);
      if (message) {
        take({
          content: message.content,
          reasoning_content: message.reasoning_content,
          reasoning: message.reasoning,
          tool_calls: message.tool_calls?.map((c, i) => ({ ...c, index: i })),
        });
      } else if (typeof (parsed as { response?: unknown }).response === 'string') {
        takeText((parsed as { response: string }).response);
      } else if (parsed.error) {
        throw new ProviderError('bad_request');
      }
      if (choice?.finish_reason === 'length') truncated = true;
    } catch (error) {
      if (error instanceof ProviderError) throw error;
      throw new ProviderError('bad_request');
    }
  } else {
    let buffer = '';
    let total = 0;
    for await (const chunk of response.stream as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > MAX_RESPONSE_BYTES) {
        response.stream.destroy();
        break;
      }
      buffer += chunk.toString('utf8');
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        // Comment lines (": keep-alive"), event names and ids are ignored.
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const parsed = JSON.parse(data) as Record<string, unknown>;
          if (parsed.error && !parsed.choices) throw new ProviderError('unavailable');
          readChunk(parsed);
        } catch (error) {
          if (error instanceof ProviderError) throw error;
          // A partial or odd line is skipped.
        }
      }
    }
  }

  const rest = filter.flush();
  if (rest) {
    text += rest;
    options.onDelta(rest);
  }

  const toolCalls = [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, c], i) => ({ id: c.id || `call_${i}`, name: c.name, args: c.args }))
    .filter((c) => c.name);
  return { text, toolCalls, usage, truncated };
}
