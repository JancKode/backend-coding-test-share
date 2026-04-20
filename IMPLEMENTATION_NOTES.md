# Implementation Notes — GoWithGuide Message Validation

## Critical Issue: Stub Test Contradiction

### What was found

The checked-in test file `src/messageValidator.test.ts` contains four test cases — one per sender/booking combination — that all assert:

```ts
expect(res).toEqual({
  sender: ...,
  message: TEST_MESSAGE,   // unchanged
  hasConfirmedBooking: ...,
  blocked: [],             // nothing blocked
});
```

This is **factually incorrect** under the stated business rules. Even the most permissive scenario — **Customer with a confirmed booking** — must still block non-whitelisted email addresses at all times (e.g. `customer@gmail.com`, `customer@hotmail.com`). The stub assertions would only pass if `validateMessage` were a no-op that returns its input verbatim, which is exactly what the scaffold implementation did.

### Root cause

The test file was written as a scaffold/placeholder. The assertions were never updated to reflect the actual expected output after masking.

### Decision

Per project direction, the four stub tests were **left untouched**. They now fail once real validation logic is in place — that failure is intentional and documented. Meaningful test coverage was added in a separate file: `src/messageValidator.unit.test.ts`.

A header comment at the top of `src/messageValidator.ts` documents this contradiction and points readers to the unit test file.

---

## What Was Implemented

### File: `src/messageValidator.ts`

A composable, pure-function validation pipeline with no classes and no mutable state.

#### Pipeline

```
validateMessage(input)
  ├── findProtectiveRanges(message)
  ├── detectEmails(message, protective)
  ├── detectLinks(message, protective)
  ├── detectPhones(message, protective)
  ├── detectKeywords(message, protective)
  ├── applyPolicy(matches, input)
  ├── resolveMasking(keptMatches)
  ├── maskMessage(message, ranges)
  └── buildResponse(...)
```

#### Protective Ranges

Before running detectors that produce block-matches, the pipeline first identifies **whitelisted email and link ranges** — regions of the message that must never be touched. Sub-detectors skip any candidate match that falls inside one of these protected regions.

Example: `contact@travelience.co.jp` is a whitelisted email. Without protective ranges, the bare-domain link detector would independently flag `travelience.co.jp` inside it, and the keyword `email` would be flagged when the `[email]` section header appears in context. Protective ranges prevent both.

#### Detection Patterns

| Detector | Pattern / Strategy |
|---|---|
| `detectEmails` | RFC-subset email regex; domain extracted and checked against `EMAIL_WHITELIST` |
| `detectLinks` | Two passes: protocol (`https?://...`) + bare domain (`word.tld/...`); host checked against `LINK_WHITELIST` |
| `detectPhones` | Strict alternation: `+NN XXX-XXX-XXXX+`, `XXX[-\s]XXX[-\s]XXXX+`, `XXXX[-\s]XXXX`; word-boundary lookbehind/lookahead prevents false positives inside `hello12-12-1234` or `2023-12-12` |
| `detectKeywords` | Single case-insensitive whole-word regex built from the keyword list; `\b` semantics correctly flag `[email]` and `FACEBOOK` while excluding `instagra`, `emailing`, `tweet` |

#### Processing Order

Detectors run in this fixed order to mirror README guidance and maintain predictable overlap resolution:

1. Emails
2. Links
3. Phones
4. Keywords

#### Policy Matrix

| Type | Customer booked | Customer not booked | Supplier booked | Supplier not booked |
|---|---|---|---|---|
| `email` | block | block | block | block |
| `link` | **allow** | block | block | block |
| `phone` | **allow** | block | **allow** | block |
| `keyword` | **allow** | block | **allow** | block |

#### Overlap Resolution

All four detectors run independently and may produce overlapping ranges (e.g. `john@gmail.com` is simultaneously an email, a link domain `gmail.com`, and a keyword `gmail`). Overlap resolution:

- **Masking**: sorted by start position (ties broken by detector priority `email < link < phone < keyword`), then walked greedily — the first match in a region wins and later overlapping matches are dropped from the mask list.
- **`blocked` tracking**: a match contributes its type to the `blocked` set regardless of whether its range was absorbed during masking. This preserves the README example behaviour where `john@gmail.com` in a customer/no-booking message produces `blocked: ['email', 'link', 'keyword']` even though only one `******` appears in the output.

#### Masking

A single left-to-right pass over the resolved ranges rebuilds the string by interleaving untouched slices with `******`. Spacing, punctuation, and sentence structure are fully preserved.

---

### File: `src/messageValidator.unit.test.ts`

56 focused tests organised by concern:

| Suite | What it covers |
|---|---|
| `detectEmails` | Whitelisted domains skipped; non-whitelisted flagged; case-insensitive domains; protective range exclusion |
| `detectLinks` | All 6 testData block cases; all 4 testData allow cases; bare keywords (no dot) not matched; protective range exclusion |
| `detectPhones` | All 6 testData block cases; all 13 testData allow cases (each as an individual `it.each` case) |
| `detectKeywords` | All 11 blocked keywords; all 4 allowed variants; `[email]` / `FACEBOOK` / `Gmail` positive; `emailing` negative |
| `protective ranges` | Whitelisted email preserved end-to-end; whitelisted link preserved end-to-end |
| `policy matrix` | Synthetic message across all 4 sender × booking combos |
| `overlap resolution` | `customer@gmail.com` → one mask, `blocked` includes email + link + keyword |
| `README example` | Exact documented input/output pair |
| `no-op cases` | Clean message → unchanged; single phone hit → correct mask |
| `pure helpers` | `applyPolicy` immutability; `resolveMasking` priority ordering; `maskMessage` slice correctness |

---

## Test Results

```
Test Suites: 1 failed, 1 passed, 2 total
Tests:       4 failed, 56 passed, 60 total
```

- **56 passing** — all unit tests in `messageValidator.unit.test.ts`
- **4 failing** — the pre-existing stub assertions in `messageValidator.test.ts` (intentional; see Critical Issue above)
- `npm run lint` — clean
- `npm run typecheck` — clean
