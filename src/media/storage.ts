import { randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import { KEY_PREFIX, type MediaSettings } from './types.js';
import { amzDate, EMPTY_PAYLOAD_HASH, payloadHashOf, sign, uriEncode } from './sigv4.js';
import { parseEndpoint, type LookupFn } from './net-guard.js';
import { SafeHttpError, safeRequest, type SafeResponse } from './safe-http.js';

export type StorageFailure =
  | 'unreachable'
  | 'address_not_allowed'
  | 'bad_credentials'
  | 'bucket_missing'
  | 'region'
  | 'no_read'
  | 'no_write'
  | 'no_delete'
  | 'not_found'
  | 'too_large'
  | 'failed';

/** Plain, safe text for each failure. Never built from provider output. */
export const FAILURE_TEXT: Record<StorageFailure, string> = {
  unreachable: 'The endpoint address could not be reached. Check the address and try again.',
  address_not_allowed: 'That address is not allowed. It must be a public https address.',
  bad_credentials: 'The access key ID or secret access key was not accepted.',
  bucket_missing: 'The bucket was not found. Check the bucket name and the endpoint.',
  region:
    'The region does not match the bucket. Use "auto" for Cloudflare R2, or the region shown by your provider.',
  no_read: 'The key is missing read permission on this bucket.',
  no_write: 'The key is missing write permission on this bucket.',
  no_delete: 'The key is missing delete permission on this bucket.',
  not_found: 'The file was not found in the bucket.',
  too_large: 'The storage service sent a response that was too large.',
  failed: 'The storage service refused the request for a reason that could not be identified.',
};

export class StorageError extends Error {
  constructor(readonly kind: StorageFailure) {
    super(kind);
    this.name = 'StorageError';
  }
}

const IMAGE_KEY =
  /^allovity-media\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/(w480|w960|w1600|original)\.webp$/;
const TEST_KEY = /^allovity-media\/_test\/[0-9a-f]{32}\.txt$/;

/** The app never reads or deletes anything outside the library folder. */
export function assertLibraryKey(key: string): void {
  if (!(IMAGE_KEY.test(key) || TEST_KEY.test(key)) || !key.startsWith(`${KEY_PREFIX}/`)) {
    throw new StorageError('failed');
  }
}

export interface StoredObject {
  stream: Readable;
  contentType: string;
  length: number | null;
}

export interface ObjectStorage {
  put(key: string, body: Buffer, contentType: string, cacheControl: string): Promise<void>;
  get(key: string): Promise<StoredObject>;
  delete(key: string): Promise<void>;
  testConnection(): Promise<{ ok: true } | { ok: false; reason: StorageFailure }>;
}

export interface StorageOptions {
  allowPrivate: boolean;
  lookup?: LookupFn;
  now?: () => Date;
  /** Overrides the connect and total time limits. Used by tests. */
  timeoutMs?: number;
}

function errorCode(body: Buffer): string {
  const match = /<Code>([A-Za-z0-9_.-]{1,64})<\/Code>/.exec(
    body.subarray(0, 8192).toString('utf8'),
  );
  return match ? (match[1] as string) : '';
}

export class S3Storage implements ObjectStorage {
  constructor(
    private readonly settings: MediaSettings,
    private readonly options: StorageOptions,
  ) {}

  private target(key: string): {
    host: string;
    port: number;
    protocol: 'https:' | 'http:';
    hostHeader: string;
    path: string;
  } {
    const parsed = parseEndpoint(this.settings.endpoint, this.options.allowPrivate);
    if (typeof parsed === 'string') throw new StorageError('address_not_allowed');
    const isIp = /^[\d.]+$/.test(parsed.host) || parsed.host.includes(':');
    const pathStyle = this.settings.pathStyle || isIp;
    const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
    const portSuffix = parsed.port === defaultPort ? '' : `:${parsed.port}`;
    const bracketed = parsed.host.includes(':') ? `[${parsed.host}]` : parsed.host;
    const bucket = this.settings.bucket;
    const encodedKey = uriEncode(key, true);
    if (pathStyle) {
      return {
        host: parsed.host,
        port: parsed.port,
        protocol: parsed.protocol,
        hostHeader: `${bracketed}${portSuffix}`,
        path: `/${uriEncode(bucket)}/${encodedKey}`,
      };
    }
    const host = `${bucket}.${parsed.host}`;
    return {
      host,
      port: parsed.port,
      protocol: parsed.protocol,
      hostHeader: `${host}${portSuffix}`,
      path: `/${encodedKey}`,
    };
  }

  private async send(
    method: 'GET' | 'PUT' | 'DELETE',
    key: string,
    options: {
      body?: Buffer;
      contentType?: string;
      cacheControl?: string;
      stream?: boolean;
      maxBytes?: number;
    },
  ): Promise<SafeResponse> {
    assertLibraryKey(key);
    const secret = this.settings.secretKey;
    if (!secret) throw new StorageError('bad_credentials');
    const target = this.target(key);
    const date = (this.options.now ?? (() => new Date()))();
    const payload = options.body ? payloadHashOf(options.body) : EMPTY_PAYLOAD_HASH;
    const signedHeaders: Record<string, string> = {
      host: target.hostHeader,
      'x-amz-content-sha256': payload,
      'x-amz-date': amzDate(date),
    };
    // The path that was signed is the decoded path, so decode what we encoded for the wire.
    const signed = sign({
      method,
      path: decodeURIComponent(target.path),
      headers: signedHeaders,
      payloadHash: payload,
      accessKeyId: this.settings.accessKeyId,
      secretKey: secret,
      region: this.settings.region,
      date,
    });
    const headers: Record<string, string> = {
      ...signedHeaders,
      authorization: signed.authorization,
    };
    if (options.body) headers['content-length'] = String(options.body.length);
    if (options.contentType) headers['content-type'] = options.contentType;
    if (options.cacheControl) headers['cache-control'] = options.cacheControl;
    try {
      return await safeRequest({
        protocol: target.protocol,
        host: target.host,
        port: target.port,
        method,
        path: target.path,
        headers,
        ...(options.body ? { body: options.body } : {}),
        allowPrivate: this.options.allowPrivate,
        ...(options.stream ? { stream: true } : {}),
        ...(options.maxBytes ? { maxBytes: options.maxBytes } : {}),
        ...(this.options.timeoutMs
          ? { totalTimeoutMs: this.options.timeoutMs, connectTimeoutMs: this.options.timeoutMs }
          : options.stream
            ? { totalTimeoutMs: 60_000 }
            : {}),
        ...(this.options.lookup ? { lookup: this.options.lookup } : {}),
      });
    } catch (error) {
      if (error instanceof SafeHttpError) {
        if (error.reason === 'not_allowed') throw new StorageError('address_not_allowed');
        if (error.reason === 'too_large') throw new StorageError('too_large');
        throw new StorageError('unreachable');
      }
      throw new StorageError('unreachable');
    }
  }

  private failure(response: SafeResponse, operation: 'read' | 'write' | 'delete'): StorageError {
    const code = errorCode(response.body);
    if (
      code === 'InvalidAccessKeyId' ||
      code === 'SignatureDoesNotMatch' ||
      response.status === 401
    ) {
      return new StorageError('bad_credentials');
    }
    if (code === 'NoSuchBucket') return new StorageError('bucket_missing');
    if (code === 'AuthorizationHeaderMalformed' || /Region/i.test(code))
      return new StorageError('region');
    if (code === 'AccessDenied' || response.status === 403) {
      return new StorageError(
        operation === 'read' ? 'no_read' : operation === 'write' ? 'no_write' : 'no_delete',
      );
    }
    if (response.status === 404)
      return new StorageError(code === 'NoSuchKey' || code === '' ? 'not_found' : 'bucket_missing');
    return new StorageError('failed');
  }

  async put(key: string, body: Buffer, contentType: string, cacheControl: string): Promise<void> {
    const response = await this.send('PUT', key, { body, contentType, cacheControl });
    if (response.status < 200 || response.status > 299) throw this.failure(response, 'write');
  }

  async get(key: string): Promise<StoredObject> {
    const response = await this.send('GET', key, { stream: true });
    if (response.status !== 200 || !response.stream) {
      // Read the small error body (bounded by the stream cutoff) to classify it.
      const chunks: Buffer[] = [];
      if (response.stream) {
        let size = 0;
        for await (const chunk of response.stream as AsyncIterable<Buffer>) {
          size += chunk.length;
          if (size > 8192) {
            response.stream.destroy();
            break;
          }
          chunks.push(chunk);
        }
      }
      throw this.failure({ ...response, body: Buffer.concat(chunks) }, 'read');
    }
    const length = Number(response.headers['content-length']);
    return {
      stream: response.stream,
      contentType: String(response.headers['content-type'] ?? 'application/octet-stream'),
      length: Number.isFinite(length) ? length : null,
    };
  }

  async delete(key: string): Promise<void> {
    const response = await this.send('DELETE', key, {});
    if (response.status === 404 && errorCode(response.body) !== 'NoSuchBucket') return;
    if (response.status < 200 || response.status > 299) throw this.failure(response, 'delete');
  }

  /** Writes, reads back and deletes one tiny object under the library folder. */
  async testConnection(): Promise<{ ok: true } | { ok: false; reason: StorageFailure }> {
    const key = `${KEY_PREFIX}/_test/${randomBytes(16).toString('hex')}.txt`;
    const payload = Buffer.from(`allovity-test-${randomBytes(6).toString('hex')}`);
    let wrote = false;
    try {
      await this.put(key, payload, 'text/plain', 'no-store');
      wrote = true;
      const object = await this.get(key);
      const chunks: Buffer[] = [];
      for await (const chunk of object.stream as AsyncIterable<Buffer>)
        chunks.push(chunk as Buffer);
      if (!Buffer.concat(chunks).equals(payload)) return { ok: false, reason: 'no_read' };
      await this.delete(key);
      return { ok: true };
    } catch (error) {
      if (wrote) await this.delete(key).catch(() => undefined);
      return { ok: false, reason: error instanceof StorageError ? error.kind : 'failed' };
    }
  }
}
