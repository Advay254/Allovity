import http from 'node:http';
import https from 'node:https';
import type { Readable } from 'node:stream';
import {
  AddressNotAllowedError,
  guardedLookup,
  isBlockedAddress,
  type LookupFn,
} from './net-guard.js';

export interface SafeRequest {
  protocol: 'https:' | 'http:';
  /** Host name or address, without port. */
  host: string;
  port: number;
  method: 'GET' | 'PUT' | 'POST' | 'DELETE' | 'HEAD';
  /** Path and query, already encoded. */
  path: string;
  /** Includes Host. */
  headers: Record<string, string>;
  body?: Buffer;
  allowPrivate: boolean;
  connectTimeoutMs?: number;
  totalTimeoutMs?: number;
  /** Streams only: how long a response may keep running after its headers arrive. Default: the total limit. */
  streamTimeoutMs?: number;
  /** Largest response body to read when the body is collected. */
  maxBytes?: number;
  /** Stream the response body instead of collecting it. */
  stream?: boolean;
  lookup?: LookupFn;
}

export type SafeFailure =
  'not_allowed' | 'unreachable' | 'timeout' | 'redirect' | 'too_large' | 'failed';

export class SafeHttpError extends Error {
  constructor(readonly reason: SafeFailure) {
    super(reason);
    this.name = 'SafeHttpError';
  }
}

export interface SafeResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  /** Present when `stream` was requested. The caller must consume or destroy it. */
  stream?: Readable;
  /** Present when the body was collected. */
  body: Buffer;
}

/**
 * One outbound request with the protections the media library needs: only the checked
 * address is connected to, redirects are never followed, connect and total time are
 * limited and the response size is limited.
 */
export function safeRequest(options: SafeRequest): Promise<SafeResponse> {
  const connectMs = options.connectTimeoutMs ?? 5000;
  const totalMs = options.totalTimeoutMs ?? 15_000;
  const maxBytes = options.maxBytes ?? 1_048_576;

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(total);
      fn();
    };

    const client = options.protocol === 'https:' ? https : http;
    const req = client.request({
      host: options.host,
      port: options.port,
      method: options.method,
      path: options.path,
      headers: options.headers,
      lookup: guardedLookup(options.allowPrivate, options.lookup) as never,
      agent: false,
      servername: /^[\d.]+$|:/.test(options.host) ? undefined : options.host,
      timeout: connectMs,
    });

    const total = setTimeout(() => {
      req.destroy();
      done(() => reject(new SafeHttpError('timeout')));
    }, totalMs);

    const fail = (error: unknown): void => {
      const reason: SafeFailure =
        error instanceof SafeHttpError
          ? error.reason
          : hasAddressError(error)
            ? 'not_allowed'
            : (error as NodeJS.ErrnoException)?.code === 'ETIMEDOUT'
              ? 'timeout'
              : 'unreachable';
      req.destroy();
      done(() => reject(new SafeHttpError(reason)));
    };

    req.on('timeout', () => fail(new SafeHttpError('timeout')));
    req.on('error', fail);
    req.on('socket', (socket) => {
      socket.once('connect', () => {
        // Defence in depth: the lookup already limited the address.
        const remote = socket.remoteAddress;
        if (!options.allowPrivate && remote && isBlockedAddress(remote)) {
          fail(new AddressNotAllowedError());
        }
      });
    });
    req.on('response', (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.destroy();
        fail(new SafeHttpError('redirect'));
        return;
      }
      if (options.stream) {
        // The total time limit still covers a slow stream: it destroys the socket.
        // The time to first byte is limited by `total` above. `done` clears that timer, so a
        // stream needs its own limit, or a stalled provider would hold the socket open forever.
        const streamTimer = setTimeout(() => res.destroy(), options.streamTimeoutMs ?? totalMs);
        streamTimer.unref();
        res.on('end', () => clearTimeout(streamTimer));
        res.on('close', () => clearTimeout(streamTimer));
        res.on('error', () => undefined);
        done(() => resolve({ status, headers: res.headers, stream: res, body: Buffer.alloc(0) }));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          res.destroy();
          fail(new SafeHttpError('too_large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () =>
        done(() => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) })),
      );
      res.on('error', fail);
    });
    req.end(options.body);
  });
}

function hasAddressError(error: unknown): boolean {
  return (
    error instanceof AddressNotAllowedError ||
    (error as { name?: string } | null)?.name === 'AddressNotAllowedError'
  );
}
