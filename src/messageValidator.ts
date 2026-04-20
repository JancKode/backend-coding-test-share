/**
 * Message validation and masking for customer/supplier messaging.
 *
 * NOTE on tests: the checked-in messageValidator.test.ts asserts that the output
 * message equals the input verbatim and `blocked` is empty for all four
 * sender/booking combos. Those assertions contradict the business rules below
 * (e.g. even "customer with booking" must mask non-whitelisted emails). They
 * are left unchanged by request; meaningful coverage lives in
 * messageValidator.unit.test.ts.
 *
 * Detection pipeline:
 *   1. findProtectiveRanges(message) — whitelisted emails + whitelisted links.
 *      Sub-detectors skip inside these so the allowed text stays intact.
 *   2. Run each detector independently over the full message.
 *   3. applyPolicy(matches, input) — drop types permitted for this sender/booking.
 *   4. `blocked` is the deduped set of kept-match types.
 *   5. resolveMasking(keptMatches) — sort by start, break ties by detector
 *      priority email<link<phone<keyword, drop any overlap. The overlap-
 *      resolved ranges are what get replaced with `MASK`; dropped ranges still
 *      contribute their type to `blocked` (see README worked example).
 */

export interface MessageInput {
  sender: 'customer' | 'supplier';
  message: string;
  hasConfirmedBooking: boolean;
}

export interface MessageOutput {
  sender: 'customer' | 'supplier';
  message: string;
  hasConfirmedBooking: boolean;
  blocked: string[];
}

export type BlockedType = 'email' | 'phone' | 'link' | 'keyword';

export interface Range {
  start: number;
  end: number;
}

export interface Match extends Range {
  type: BlockedType;
}

export const MASK = '******';

export const EMAIL_WHITELIST: readonly string[] = ['gowithguide.com', 'travelience.co.jp'];

export const LINK_WHITELIST: readonly string[] = ['gowithguide.com', 'zoom.us'];

export const BLOCKED_KEYWORDS: readonly string[] = [
  'tourhq',
  'toursbylocals',
  'withlocals',
  'facebook',
  'twitter',
  'instagram',
  'gmail',
  'email',
  'skype',
  'cash',
  'recruiter',
];

const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const LINK_PROTOCOL_REGEX = /\bhttps?:\/\/[^\s]+/gi;
const LINK_BARE_REGEX = /\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?/gi;
const PHONE_REGEX =
  /(?<![\w-])(?:\+\d{1,3}\s\d{3,}[-\s]\d{3,}[-\s]\d{4,}|\d{3,}[-\s]\d{3,}[-\s]\d{4,}|\d{4,}[-\s]\d{4,})(?![\w-])/g;
const KEYWORD_REGEX = new RegExp(`\\b(?:${BLOCKED_KEYWORDS.join('|')})\\b`, 'gi');

const MASK_PRIORITY: Record<BlockedType, number> = {
  email: 1,
  link: 2,
  phone: 3,
  keyword: 4,
};

function extractEmailDomain(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).toLowerCase();
}

function extractLinkHost(url: string): string {
  let host = url.replace(/^https?:\/\//i, '');
  const end = host.search(/[/?#]/);
  if (end !== -1) host = host.slice(0, end);
  if (host.toLowerCase().startsWith('www.')) host = host.slice(4);
  return host.toLowerCase();
}

function isWhitelistedDomain(domain: string, whitelist: readonly string[]): boolean {
  const d = domain.toLowerCase();
  return whitelist.some(w => d === w || d.endsWith('.' + w));
}

function isInsideAny(range: Range, ranges: readonly Range[]): boolean {
  return ranges.some(r => range.start >= r.start && range.end <= r.end);
}

function collect(regex: RegExp, message: string): RegExpExecArray[] {
  const hits: RegExpExecArray[] = [];
  const re = new RegExp(regex.source, regex.flags);
  let m: RegExpExecArray | null;
  while ((m = re.exec(message)) !== null) {
    if (m[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    hits.push(m);
  }
  return hits;
}

export function findProtectiveRanges(message: string): Range[] {
  const protective: Range[] = [];

  for (const m of collect(EMAIL_REGEX, message)) {
    if (isWhitelistedDomain(extractEmailDomain(m[0]), EMAIL_WHITELIST)) {
      protective.push({ start: m.index, end: m.index + m[0].length });
    }
  }

  const linkHits = [...collect(LINK_PROTOCOL_REGEX, message), ...collect(LINK_BARE_REGEX, message)];
  for (const m of linkHits) {
    if (isWhitelistedDomain(extractLinkHost(m[0]), LINK_WHITELIST)) {
      protective.push({ start: m.index, end: m.index + m[0].length });
    }
  }

  return protective;
}

export function detectEmails(message: string, protective: readonly Range[] = []): Match[] {
  const matches: Match[] = [];
  for (const m of collect(EMAIL_REGEX, message)) {
    const range = { start: m.index, end: m.index + m[0].length };
    if (isInsideAny(range, protective)) continue;
    if (isWhitelistedDomain(extractEmailDomain(m[0]), EMAIL_WHITELIST)) continue;
    matches.push({ ...range, type: 'email' });
  }
  return matches;
}

export function detectLinks(message: string, protective: readonly Range[] = []): Match[] {
  const matches: Match[] = [];
  const seen = new Set<string>();
  const hits = [...collect(LINK_PROTOCOL_REGEX, message), ...collect(LINK_BARE_REGEX, message)];
  for (const m of hits) {
    const range = { start: m.index, end: m.index + m[0].length };
    const key = `${range.start}-${range.end}`;
    if (seen.has(key)) continue;
    if (isInsideAny(range, protective)) continue;
    if (isWhitelistedDomain(extractLinkHost(m[0]), LINK_WHITELIST)) continue;
    seen.add(key);
    matches.push({ ...range, type: 'link' });
  }
  return matches;
}

export function detectPhones(message: string, protective: readonly Range[] = []): Match[] {
  const matches: Match[] = [];
  for (const m of collect(PHONE_REGEX, message)) {
    const range = { start: m.index, end: m.index + m[0].length };
    if (isInsideAny(range, protective)) continue;
    matches.push({ ...range, type: 'phone' });
  }
  return matches;
}

export function detectKeywords(message: string, protective: readonly Range[] = []): Match[] {
  const matches: Match[] = [];
  for (const m of collect(KEYWORD_REGEX, message)) {
    const range = { start: m.index, end: m.index + m[0].length };
    if (isInsideAny(range, protective)) continue;
    matches.push({ ...range, type: 'keyword' });
  }
  return matches;
}

export function applyPolicy(matches: Match[], input: MessageInput): Match[] {
  const { sender, hasConfirmedBooking } = input;
  return matches.filter(m => {
    switch (m.type) {
      case 'email':
        return true;
      case 'link':
        if (sender === 'supplier') return true;
        return !hasConfirmedBooking;
      case 'phone':
      case 'keyword':
        return !hasConfirmedBooking;
    }
  });
}

export function resolveMasking(matches: Match[]): Match[] {
  const sorted = [...matches].sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    const pa = MASK_PRIORITY[a.type];
    const pb = MASK_PRIORITY[b.type];
    if (pa !== pb) return pa - pb;
    return b.end - a.end;
  });
  const kept: Match[] = [];
  let cursor = 0;
  for (const m of sorted) {
    if (m.start < cursor) continue;
    kept.push(m);
    cursor = m.end;
  }
  return kept;
}

export function maskMessage(message: string, ranges: Range[]): string {
  let out = '';
  let cursor = 0;
  for (const r of ranges) {
    out += message.slice(cursor, r.start) + MASK;
    cursor = r.end;
  }
  out += message.slice(cursor);
  return out;
}

export function validateMessage(input: MessageInput): MessageOutput {
  const { sender, message, hasConfirmedBooking } = input;

  const protective = findProtectiveRanges(message);
  const detected: Match[] = [
    ...detectEmails(message, protective),
    ...detectLinks(message, protective),
    ...detectPhones(message, protective),
    ...detectKeywords(message, protective),
  ];

  const kept = applyPolicy(detected, input);
  const blocked = Array.from(new Set(kept.map(m => m.type)));
  const maskRanges = resolveMasking(kept);
  const masked = maskMessage(message, maskRanges);

  return {
    sender,
    message: masked,
    hasConfirmedBooking,
    blocked,
  };
}
