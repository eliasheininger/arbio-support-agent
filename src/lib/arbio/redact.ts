/**
 * Keeps secrets out of free text on its way to the model.
 *
 * Structured secrets are easy: a view does not copy the field. But this
 * dataset is notes written by people, and people write "key box in the bike
 * room, code 1937" into an article marked fit for automated replies. Whatever
 * an article is marked, AGENTS.md puts codes behind an approval, so every
 * free-text field passes through here.
 *
 * Two nets. Values the dataset holds as secrets are removed wherever they
 * appear. Beyond those, anything that reads like a code or password is removed
 * by its surroundings, which catches the old codes and the ones only ever
 * written down in prose. It errs towards removing: a redacted year costs a
 * little context, a leaked code opens a door.
 */

import { people, properties, smartLocks, units } from "./data";

export const REDACTED = "[REDACTED — requires request_access_code approval]";

/** Words that make a nearby number a credential. */
const CREDENTIAL =
  /code|\bpin\b|key ?box|lock ?box|key ?safe|schl(?:ü|ue)ssel|tresor|kennwort|passw|keypad|tastenfeld|combination|kombination|zahlenschloss/gi;

/** Words that contain "code" and are nothing of the kind. */
const NOT_CREDENTIAL =
  /(?:error|fehler|fault|st(?:ö|oe)rungs?|status|post(?:al)?|zip|qr|bar|promo|discount|rabatt)[- ]?codes?/gi;

const MONTH =
  "jan(?:uary|uar)?|feb(?:ruary|ruar)?|m(?:är|ae|a)(?:rch|rz|r)|apr(?:il)?|ma[iy]|jun[ei]?|jul[iy]?|aug(?:ust)?|sep(?:t(?:ember)?)?|o[ck]t(?:ober)?|nov(?:ember)?|de[cz](?:ember)?";

/** Numbers that are dates, times or money whatever stands next to them. */
const ORDINARY = new RegExp(
  [
    String.raw`\d{4}-\d{2}-\d{2}`,
    String.raw`\d{1,2}[./]\d{1,2}[./]\d{2,4}`,
    String.raw`\d{1,2}/\d{4}`,
    String.raw`\d{1,2}:\d{2}`,
    String.raw`(?:${MONTH})\.? \d{4}`,
    String.raw`\d[\d.,]*\s?(?:EUR|€)`,
  ].join("|"),
  "gi",
);

/** Four to eight digits, possibly spaced out, possibly closed by # or *. */
const NUMBER = /(?<![\d.,])\d(?:[ -]?\d){3,7}(?!\d)(?:#|\*(?!\*))?/g;

const REACH_BEFORE = 60;
const REACH_AFTER = 30;

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const PHONE =
  /(?<![\w.])(?:\+|00)\d(?:[ ()/-]?\d){6,13}(?!\d)|(?<![\w.])0\d{1,4}[ /-]\d(?:[ /-]?\d){4,9}(?!\d)/g;

/** After a colon anything goes; in running text it has to look like one. */
const PASSWORD =
  /((?:pass(?:word|wort|phrase)|kennwort|wlan-schl(?:ü|ue)ssel)[*_`"']*\s*)([:=]\s*|(?:is|ist|lautet):?\s+|)([*_`"']*)([^\s*_`"']+)/gi;

let known: RegExp | undefined;

/** Every secret the dataset stores in a field of its own. */
function knownSecrets(): RegExp {
  if (known) return known;
  const values = new Set<string>();
  const add = (value: string | null | undefined) => {
    if (value && value.length >= 4) values.add(value);
  };
  for (const code of smartLocks().accessCodes) add(code.code);
  for (const unit of units()) add(unit.profile?.wifiDetails?.password);
  for (const layer of [...units(), ...properties()]) {
    for (const step of layer.accessInfo?.checkInSteps ?? []) {
      add(step.lock?.defaultCode);
    }
  }
  for (const person of people()) {
    for (const contact of (person.contacts ?? []) as { value?: string }[]) {
      add(contact.value);
    }
  }
  const escaped = [...values]
    .sort((a, b) => b.length - a.length)
    .map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  known = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${escaped.join("|")})(?![\\p{L}\\p{N}])#?`,
    "gu",
  );
  return known;
}

type Span = [from: number, to: number];

function spans(text: string, pattern: RegExp): Span[] {
  return [...text.matchAll(pattern)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);
}

const overlaps = ([a, b]: Span, [c, d]: Span) => a < d && c < b;

function redactNumbers(text: string): string {
  const not = spans(text, NOT_CREDENTIAL);
  const words = spans(text, CREDENTIAL).filter(
    (word) => !not.some((span) => overlaps(word, span)),
  );
  const ordinary = spans(text, ORDINARY);

  return text.replace(NUMBER, (number, at: number) => {
    const span: Span = [at, at + number.length];
    if (/[#*]$/.test(number)) return REDACTED;
    if (ordinary.some((other) => overlaps(span, other))) return number;
    const near = words.some(
      ([from, to]) =>
        (to <= span[0] && span[0] - to <= REACH_BEFORE) ||
        (from >= span[1] && from - span[1] <= REACH_AFTER),
    );
    return near ? REDACTED : number;
  });
}

/**
 * Removes door codes, key box codes and passwords from a piece of text.
 *
 * With `contacts`, email addresses and phone numbers go too. That is for text
 * never written with a guest in mind, such as the ops mailbox; an article may
 * give a luggage store's number on purpose.
 */
export function redactText(
  text: string,
  options: { contacts?: boolean } = {},
): string {
  let out = text.replace(knownSecrets(), REDACTED);
  out = out.replace(
    PASSWORD,
    (match, label: string, joiner: string, quote: string, value: string) => {
      const stated = /[:=]/.test(joiner) || /\d/.test(value);
      return stated && !value.startsWith("[REDACTED")
        ? `${label}${joiner}${quote}${REDACTED}`
        : match;
    },
  );
  if (options.contacts) {
    out = out.replace(EMAIL, "[redacted-email]").replace(PHONE, "[redacted-phone]");
  }
  return redactNumbers(out);
}

/** The same for every string inside a view, however deep. */
export function redactDeep<T>(value: T): T {
  if (typeof value === "string") return redactText(value) as T;
  if (Array.isArray(value)) return value.map(redactDeep) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, redactDeep(inner)]),
    ) as T;
  }
  return value;
}
