import type pg from 'pg';

type Db = Pick<pg.Pool, 'query'>;

export const STATUSES = ['new', 'replied', 'archived'] as const;
export type EnquiryStatus = (typeof STATUSES)[number];
export const STATUS_LABELS: Record<EnquiryStatus, string> = {
  new: 'New',
  replied: 'Replied',
  archived: 'Archived',
};

export const BUDGETS = [
  'Not sure yet',
  'Under 1,000 USD',
  '1,000 to 5,000 USD',
  '5,000 to 15,000 USD',
  'Over 15,000 USD',
] as const;

export const NEEDS = [
  'Web applications',
  'Automation and integrations',
  'APIs and gateways',
  'AI and chat systems',
  'Maintenance',
  'Something else',
] as const;

export interface Enquiry {
  id: string;
  name: string;
  email: string;
  need: string;
  budget: string;
  message: string;
  status: EnquiryStatus;
  readAt: Date | null;
  createdAt: Date;
}

function map(row: Record<string, unknown>): Enquiry {
  return {
    id: row.id as string,
    name: row.name as string,
    email: row.email as string,
    need: row.need as string,
    budget: row.budget as string,
    message: row.message as string,
    status: row.status as EnquiryStatus,
    readAt: (row.read_at as Date | null) ?? null,
    createdAt: row.created_at as Date,
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isEnquiryId = (value: string): boolean => UUID.test(value);

export interface NewEnquiry {
  name: string;
  email: string;
  need: string;
  budget: string;
  message: string;
}

export interface FormValues {
  name: string;
  email: string;
  need: string;
  budget: string;
  message: string;
}

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]{2,}$/;

/** Checks the public form. Returns clean values or a message per field. */
export function checkEnquiry(
  raw: Record<string, unknown>,
): { ok: true; value: NewEnquiry } | { ok: false; errors: Record<string, string> } {
  const text = (name: string, max: number): string => {
    const value = raw[name];
    // eslint-disable-next-line no-control-regex
    return typeof value === 'string' ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max) : '';
  };
  const name = text('name', 120);
  const email = text('email', 254).toLowerCase();
  const need = text('need', 120);
  const budget = text('budget', 80);
  const message = text('message', 5000);
  const errors: Record<string, string> = {};
  if (!name) errors.name = 'Tell us your name.';
  if (!EMAIL.test(email)) errors.email = 'Enter an email address we can reply to.';
  if (need && !(NEEDS as readonly string[]).includes(need)) errors.need = 'Choose one of the options.';
  if (budget && !(BUDGETS as readonly string[]).includes(budget)) {
    errors.budget = 'Choose one of the options.';
  }
  if (message.length < 10) errors.message = 'Tell us a little more, at least a sentence.';
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { name, email, need, budget, message } };
}

export async function createEnquiry(db: Db, input: NewEnquiry): Promise<string> {
  const result = await db.query(
    `INSERT INTO contact_enquiries (name, email, need, budget, message)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [input.name, input.email, input.need, input.budget, input.message],
  );
  return result.rows[0].id as string;
}

export const PAGE_SIZE = 25;

export interface ListQuery {
  status: '' | EnquiryStatus;
  search: string;
  page: number;
}

/** Escapes LIKE wildcards so a search term is always taken literally. */
const likeTerm = (term: string): string => `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export async function listEnquiries(
  db: Db,
  query: ListQuery,
): Promise<{ rows: Enquiry[]; hasMore: boolean }> {
  const params: unknown[] = [];
  const where: string[] = [];
  if (query.status) {
    params.push(query.status);
    where.push(`status = $${params.length}`);
  } else {
    where.push("status <> 'archived'");
  }
  if (query.search) {
    params.push(likeTerm(query.search.slice(0, 80)));
    where.push(
      `(name ILIKE $${params.length} OR email ILIKE $${params.length} OR message ILIKE $${params.length} OR need ILIKE $${params.length})`,
    );
  }
  params.push(PAGE_SIZE + 1, (query.page - 1) * PAGE_SIZE);
  const result = await db.query(
    `SELECT * FROM contact_enquiries WHERE ${where.join(' AND ')}
     ORDER BY created_at DESC, id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );
  const rows = result.rows.map(map);
  return { rows: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE };
}

export async function getEnquiry(db: Db, id: string): Promise<Enquiry | null> {
  if (!isEnquiryId(id)) return null;
  const result = await db.query('SELECT * FROM contact_enquiries WHERE id = $1', [id]);
  return result.rows[0] ? map(result.rows[0]) : null;
}

export async function markRead(db: Db, id: string): Promise<void> {
  await db.query('UPDATE contact_enquiries SET read_at = now() WHERE id = $1 AND read_at IS NULL', [
    id,
  ]);
}

export async function setStatus(db: Db, id: string, status: EnquiryStatus): Promise<boolean> {
  if (!isEnquiryId(id) || !STATUSES.includes(status)) return false;
  const result = await db.query(
    `UPDATE contact_enquiries
     SET status = $2, updated_at = now(), read_at = COALESCE(read_at, now())
     WHERE id = $1`,
    [id, status],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function deleteEnquiry(db: Db, id: string): Promise<boolean> {
  if (!isEnquiryId(id)) return false;
  const result = await db.query('DELETE FROM contact_enquiries WHERE id = $1', [id]);
  return (result.rowCount ?? 0) > 0;
}

export async function newCount(db: Db): Promise<number> {
  const result = await db.query("SELECT count(*)::int AS n FROM contact_enquiries WHERE status = 'new'");
  return result.rows[0].n as number;
}

export async function totalCount(db: Db): Promise<number> {
  const result = await db.query('SELECT count(*)::int AS n FROM contact_enquiries');
  return result.rows[0].n as number;
}

/** Enquiries received in the last N hours, to limit what an abuser can store. */
export async function recentCount(db: Db, hours: number): Promise<number> {
  const result = await db.query(
    "SELECT count(*)::int AS n FROM contact_enquiries WHERE created_at > now() - make_interval(hours => $1)",
    [hours],
  );
  return result.rows[0].n as number;
}

/** CSV with a guard against spreadsheet formula injection. */
export function toCsv(rows: readonly Enquiry[]): string {
  const cell = (value: string): string => {
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return `"${safe.replace(/"/g, '""')}"`;
  };
  const header = ['Received', 'Name', 'Email', 'Need', 'Budget', 'Status', 'Message'];
  const lines = rows.map((row) =>
    [
      row.createdAt.toISOString(),
      row.name,
      row.email,
      row.need,
      row.budget,
      STATUS_LABELS[row.status],
      row.message,
    ]
      .map(cell)
      .join(','),
  );
  return `\uFEFF${[header.map(cell).join(','), ...lines].join('\r\n')}\r\n`;
}

export async function allForExport(db: Db, limit = 5000): Promise<Enquiry[]> {
  const result = await db.query(
    'SELECT * FROM contact_enquiries ORDER BY created_at DESC, id DESC LIMIT $1',
    [limit],
  );
  return result.rows.map(map);
}
