import {
  validateMessage,
  detectEmails,
  detectLinks,
  detectPhones,
  detectKeywords,
  findProtectiveRanges,
  applyPolicy,
  resolveMasking,
  maskMessage,
  MessageInput,
} from './messageValidator';

describe('detectEmails', () => {
  it('flags non-whitelisted email domains', () => {
    const cases = ['customer@gmail.com', 'customer@hotmail.com', 'customer@hotmail.co.jp'];
    for (const c of cases) {
      const hits = detectEmails(c);
      expect(hits).toHaveLength(1);
      expect(hits[0]?.type).toBe('email');
    }
  });

  it('skips whitelisted domains', () => {
    expect(detectEmails('supplier@gowithguide.com')).toHaveLength(0);
    expect(detectEmails('contact@travelience.co.jp')).toHaveLength(0);
  });

  it('is case-insensitive on domains', () => {
    expect(detectEmails('Foo@GoWithGuide.COM')).toHaveLength(0);
    expect(detectEmails('Foo@GMAIL.com')).toHaveLength(1);
  });

  it('skips emails inside protective ranges', () => {
    const msg = 'contact@travelience.co.jp';
    const protective = findProtectiveRanges(msg);
    expect(detectEmails(msg, protective)).toHaveLength(0);
  });
});

describe('detectLinks', () => {
  it('flags non-whitelisted links with or without protocol', () => {
    const cases = [
      'https://en.wikipedia.org/wiki/Asakusa',
      'wikipedia.org/wiki/Asakusa',
      'https://www.bbc.com/news/world-asia-38088036',
      'https://www.navitime.co.jp/poi?spt=02022.1132039',
      'bbc.com/news/world-asia-38088036',
      'www.navitime.co.jp/poi?spt=02022.1132039',
    ];
    for (const c of cases) {
      const hits = detectLinks(c);
      expect(hits.length).toBeGreaterThanOrEqual(1);
      expect(hits[0]?.type).toBe('link');
    }
  });

  it('skips whitelisted hosts', () => {
    const allowed = [
      'https://gowithguide.com/japan/fukuoka/guides?calendar=2018-06-30',
      'gowithguide.com/japan/fukuoka/guides?calendar=2018-06-30',
      'https://us06web.zoom.us/j/85721293828',
      'zoom.us/j/85721293828',
    ];
    for (const c of allowed) expect(detectLinks(c)).toHaveLength(0);
  });

  it('does not treat bare keywords (no dot) as links', () => {
    expect(detectLinks('facebook twitter instagram')).toHaveLength(0);
  });

  it('skips links inside protective ranges', () => {
    const msg = 'https://gowithguide.com/path?x=1';
    const protective = findProtectiveRanges(msg);
    expect(detectLinks(msg, protective)).toHaveLength(0);
  });
});

describe('detectPhones', () => {
  const block = [
    '1234-1234',
    '123-123-12345',
    '12345 12345 1234',
    '+81 123-123-1234',
    '123 1234 1234',
    '123 123 1234',
  ];
  const allow = [
    '123-123',
    '12-12',
    '1234-123',
    '123-1234-12',
    '1-1-1',
    '1234~123~1234',
    '1234~1234~1234',
    '123~1234~1234',
    '1234 ~ 1234',
    'from 1234 til 1234 so',
    'hello12-12-1234',
    'Our children are 11, 13, 13, 14 and 16.',
    '2023-12-12',
  ];

  it.each(block)('flags %s', s => {
    expect(detectPhones(s).length).toBeGreaterThanOrEqual(1);
  });

  it.each(allow)('allows %s', s => {
    expect(detectPhones(s)).toHaveLength(0);
  });
});

describe('detectKeywords', () => {
  const block = [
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
  const allow = ['tours by locals', 'instagra', 'tweet', 'gowithguide'];

  it.each(block)('flags %s', s => {
    expect(detectKeywords(s)).toHaveLength(1);
  });

  it.each(allow)('allows %s', s => {
    expect(detectKeywords(s)).toHaveLength(0);
  });

  it('is case-insensitive and respects whole-word boundaries', () => {
    expect(detectKeywords('FACEBOOK Gmail [email]')).toHaveLength(3);
    expect(detectKeywords('emailing someone')).toHaveLength(0);
  });
});

describe('protective ranges', () => {
  it('preserves whitelisted emails end-to-end', () => {
    const msg = 'Reach us at contact@travelience.co.jp anytime.';
    const out = validateMessage({
      sender: 'customer',
      message: msg,
      hasConfirmedBooking: false,
    });
    expect(out.message).toBe(msg);
    expect(out.blocked).toEqual([]);
  });

  it('preserves whitelisted links end-to-end', () => {
    const msg = 'See https://gowithguide.com/japan/fukuoka/guides for details.';
    const out = validateMessage({
      sender: 'supplier',
      message: msg,
      hasConfirmedBooking: false,
    });
    expect(out.message).toBe(msg);
    expect(out.blocked).toEqual([]);
  });
});

describe('policy matrix', () => {
  const message = 'mail me at bad@gmail.com or call 123 123 1234 see bbc.com/a cash soon';

  const cases: ReadonlyArray<{
    label: string;
    input: MessageInput;
    expected: ReadonlyArray<'email' | 'phone' | 'link' | 'keyword'>;
  }> = [
    {
      label: 'customer + booked → only email blocked',
      input: {
        sender: 'customer',
        message,
        hasConfirmedBooking: true,
      },
      expected: ['email'],
    },
    {
      label: 'customer + not booked → all four',
      input: {
        sender: 'customer',
        message,
        hasConfirmedBooking: false,
      },
      expected: ['email', 'phone', 'link', 'keyword'],
    },
    {
      label: 'supplier + booked → email + link',
      input: {
        sender: 'supplier',
        message,
        hasConfirmedBooking: true,
      },
      expected: ['email', 'link'],
    },
    {
      label: 'supplier + not booked → all four',
      input: {
        sender: 'supplier',
        message,
        hasConfirmedBooking: false,
      },
      expected: ['email', 'phone', 'link', 'keyword'],
    },
  ];

  it.each(cases)('$label', ({ input, expected }) => {
    const out = validateMessage(input);
    expect(new Set(out.blocked)).toEqual(new Set(expected));
  });
});

describe('overlap resolution', () => {
  it('collapses nested detections into a single mask but tracks each type', () => {
    const out = validateMessage({
      sender: 'customer',
      message: 'ping customer@gmail.com now',
      hasConfirmedBooking: false,
    });
    expect(out.message).toBe('ping ****** now');
    expect(new Set(out.blocked)).toEqual(new Set(['email', 'link', 'keyword']));
  });
});

describe('README example', () => {
  it('reproduces the documented output', () => {
    const out = validateMessage({
      sender: 'customer',
      message: 'Hello! Contact me at john@gmail.com or 123-456-7890. Check out facebook.com/mypage',
      hasConfirmedBooking: false,
    });
    expect(out.message).toBe('Hello! Contact me at ****** or ******. Check out ******');
    expect(new Set(out.blocked)).toEqual(new Set(['email', 'phone', 'keyword', 'link']));
  });
});

describe('no-op cases', () => {
  it('returns message unchanged when no violations', () => {
    const msg = 'See you at the meeting tomorrow.';
    const out = validateMessage({
      sender: 'customer',
      message: msg,
      hasConfirmedBooking: false,
    });
    expect(out.message).toBe(msg);
    expect(out.blocked).toEqual([]);
  });

  it('preserves original structure on partial hits', () => {
    const out = validateMessage({
      sender: 'customer',
      message: 'Call 1234-1234 please.',
      hasConfirmedBooking: false,
    });
    expect(out.message).toBe('Call ****** please.');
    expect(out.blocked).toEqual(['phone']);
  });
});

describe('pure helpers', () => {
  it('applyPolicy does not mutate input', () => {
    const matches = [{ start: 0, end: 5, type: 'phone' as const }];
    const copy = [...matches];
    applyPolicy(matches, {
      sender: 'customer',
      message: 'xxxxx',
      hasConfirmedBooking: true,
    });
    expect(matches).toEqual(copy);
  });

  it('resolveMasking sorts and deduplicates overlaps', () => {
    const kept = resolveMasking([
      { start: 10, end: 20, type: 'keyword' },
      { start: 5, end: 15, type: 'email' },
      { start: 30, end: 40, type: 'link' },
    ]);
    expect(kept).toEqual([
      { start: 5, end: 15, type: 'email' },
      { start: 30, end: 40, type: 'link' },
    ]);
  });

  it('maskMessage preserves non-matched content', () => {
    const msg = 'hello world foo bar';
    const out = maskMessage(msg, [{ start: 6, end: 11 }]);
    expect(out).toBe('hello ****** foo bar');
  });
});
