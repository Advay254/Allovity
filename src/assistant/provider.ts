import type { Readable } from 'node:stream';
import { safeRequest, SafeHttpError } from '../media/safe-http.js';
import type { AssistantConfig } from './settings.js';

export type ProviderErrorKind =
  | 'auth'
  | 'rate'
  | 'unsupported_tools'
  | 'bad_request'
  | 'unavailable';

export class ProviderError extends Error {
  constructor(readonly kind: ProviderErrorKind) {
    super(kind);
    this.name = 'ProviderError';
  }
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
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
}

const MAX_RESPONSE_BYTES = 256 * 1024;
const CALL_TIMEOUT_MS = 30_000;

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

function classify(status: number, body: string): ProviderError {
  if (status === 401 || status === 403) return new ProviderError('auth');
  if (status === 429) return new ProviderError('rate');
  if (status >= 500) return new ProviderError('unavailable');
  if ([400, 404, 422].includes(status) && /\b(tools?|function|tool_choice)\b/i.test(body)) {
    return new ProviderError('unsupported_tools');
  }
  return new ProviderError('bad_request');
}

async function call(
  cfg: AssistantConfig,
  apiKey: string,
  method: 'GET' | 'POST',
  path: string,
  payload: unknown,
  accept: string,
  holder?: { stream?: Readable },
): Promise<{ status: number; stream: Readable; type: string }> {
  const target = endpoint(cfg.baseUrl, path);
  const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
  const headers: Record<string, string> = {
    Host: target.host,
    Authorization: `Bearer ${apiKey}`,
    Accept: accept,
    'User-Agent': 'site-assistant/1',
  };
  if (body) {
    headers['Content-Type'] = 'application/json';
    headers['Content-Length'] = String(body.length);
  }
  try {
    const response = await safeRequest({
      protocol: 'https:',
      host: target.host,
      port: target.port,
      method,
      path: target.path,
      headers,
      body,
      allowPrivate: false,
      stream: true,
      totalTimeoutMs: CALL_TIMEOUT_MS,
    });
    if (holder && response.stream) holder.stream = response.stream;
    return {
      status: response.status,
      stream: response.stream as Readable,
      type: String(response.headers['content-type'] ?? ''),
    };
  } catch (error) {
    if (error instanceof SafeHttpError) throw new ProviderError('unavailable');
    throw new ProviderError('unavailable');
  }
}

/** The model names the provider offers, for the settings drop-down. */
export async function listModels(cfg: AssistantConfig, apiKey: string): Promise<string[]> {
  const response = await call(cfg, apiKey, 'GET', '/models', undefined, 'application/json');
  const raw = (await drain(response.stream, MAX_RESPONSE_BYTES)).toString('utf8');
  if (response.status !== 200) throw classify(response.status, raw.slice(0, 500));
  try {
    const parsed = JSON.parse(raw) as { data?: Array<{ id?: unknown }> };
    const ids = (parsed.data ?? [])
      .map((m) => (typeof m.id === 'string' ? m.id : ''))
      .filter((id) => /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,119}$/.test(id));
    return [...new Set(ids)].sort().slice(0, 500);
  } catch {
    throw new ProviderError('bad_request');
  }
}

interface Delta {
  content?: unknown;
  tool_calls?: Array<{
    index?: number;
    id?: string;
    function?: { name?: string; arguments?: string };
  }>;
}

/**
 * One chat completion, streamed. Text arrives through `onDelta` as it is produced. Tool
 * calls are collected and returned. Nothing from the exchange is logged by this module.
 */
export async function complete(
  cfg: AssistantConfig,
  apiKey: string,
  messages: ChatMessage[],
  options: {
    tools: readonly unknown[] | null;
    onDelta: (text: string) => void;
    holder?: { stream?: Readable };
  },
): Promise<Completion> {
  const payload: Record<string, unknown> = {
    model: cfg.model,
    messages,
    stream: true,
    max_tokens: cfg.maxTokens,
    temperature: cfg.temperature,
  };
  if (options.tools) {
    payload.tools = options.tools;
    payload.tool_choice = 'auto';
  }
  const response = await call(cfg, apiKey, 'POST', '/chat/completions', payload, 'text/event-stream', options.holder);
  if (response.status !== 200) {
    const text = (await drain(response.stream, 4096)).toString('utf8');
    throw classify(response.status, text);
  }

  let text = '';
  const calls = new Map<number, ToolCall>();
  let total = 0;

  const take = (delta: Delta): void => {
    if (typeof delta.content === 'string' && delta.content) {
      text += delta.content;
      options.onDelta(delta.content);
    }
    for (const piece of delta.tool_calls ?? []) {
      const index = typeof piece.index === 'number' ? piece.index : 0;
      const existing = calls.get(index) ?? { id: '', name: '', args: '' };
      if (piece.id) existing.id = piece.id;
      if (piece.function?.name) existing.name += piece.function.name;
      if (piece.function?.arguments) existing.args += piece.function.arguments;
      calls.set(index, existing);
    }
  };

  if (!/text\/event-stream/i.test(response.type)) {
    // A provider that ignored "stream": read the whole answer.
    const raw = (await drain(response.stream, MAX_RESPONSE_BYTES)).toString('utf8');
    try {
      const parsed = JSON.parse(raw) as { choices?: Array<{ message?: Delta & { content?: unknown } }> };
      const message = parsed.choices?.[0]?.message;
      if (message) {
        take({ content: message.content, tool_calls: message.tool_calls?.map((c, i) => ({ ...c, index: i })) });
      }
    } catch {
      throw new ProviderError('bad_request');
    }
  } else {
    let buffer = '';
    for await (const chunk of response.stream as AsyncIterable<Buffer>) {
      total += chunk.length;
      if (total > MAX_RESPONSE_BYTES) {
        response.stream.destroy();
        break;
      }
      buffer += chunk.toString('utf8');
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        newline = buffer.indexOf('\n');
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          const parsed = JSON.parse(data) as { choices?: Array<{ delta?: Delta }> };
          const delta = parsed.choices?.[0]?.delta;
          if (delta) take(delta);
        } catch {
          // A partial or odd line is skipped.
        }
      }
    }
  }

  const toolCalls = [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, c], i) => ({ id: c.id || `call_${i}`, name: c.name, args: c.args }))
    .filter((c) => c.name);
  return { text, toolCalls };
}
