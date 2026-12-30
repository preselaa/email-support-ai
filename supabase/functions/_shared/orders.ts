// Finding the order number in an email.
// Old bug: any 4 to 6 digit number counted. "Dec 20 2026" became order 2026, and a zip code beat the real number.
// Now: "#1234" and "order 1234" win. Dates, zips, money, phones and times are ignored.
// A bare number is only a weak guess. Every guess is still checked against the sender's email before use.

const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MASKS: RegExp[] = [
  /https?:\/\/\S+/gi,                                                                 // links (tracking numbers live here)
  new RegExp(`\\b${MONTH}\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+(?:19|20)\\d{2})?\\b`, 'gi'),    // Dec 20 2026
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\.?(?:,?\\s+(?:19|20)\\d{2})?\\b`, 'gi'), // 20 Dec 2026
  new RegExp(`\\b${MONTH}\\.?,?\\s+(?:19|20)\\d{2}\\b`, 'gi'),                          // December 2026
  /\b\d{4}-\d{1,2}-\d{1,2}\b/g, /\b\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}\b/g,           // 2026-12-20, 12/20/2026
  /\b\d{1,2}:\d{2}(?::\d{2})?\s?(?:am|pm)?\b/gi,                                      // 3:14 PM
  /(?:[$€£]|usd\s?)\s?\d[\d,]*(?:\.\d{1,2})?/gi, /\b\d[\d,]*\.\d{2}\b/g, /\b\d[\d,]*\s?(?:dollars|usd|bucks)\b/gi,  // money
  /(?:\+?1[\s.\-]?)?\(?\b\d{3}\)?[\s.\-]\d{3}[\s.\-]\d{4}\b/g,                         // phone
  /\b(?:zip|zip code|postal code|postcode)\s*(?:is|:)?\s*\d{5}(?:-\d{4})?\b/gi,        // zip 90210
  /\b[A-Z]{2}\.?,?\s+\d{5}(?:-\d{4})?\b/g,                                             // CA 90210
  /\b(?:ending in|ends in|last (?:4|four)(?: digits)?(?: are| is|:)?)\s*\d{4}\b/gi,     // card ending in 4417
  /\b(?:apt|apartment|suite|ste|unit|po box|p\.o\. box|room)\.?\s*#?\s*\d+\b/gi,       // Apt #1234
  /\b\d{1,6}\s+(?:[NSEW]\.?\s+)?[A-Z][a-z]+\s+(?:st|street|ave|avenue|rd|road|blvd|dr|drive|ln|lane|way|ct|court|pl|place|hwy|highway)\b\.?/gi,   // 1234 Main St
];

export type OrderGuess = { strong: string[]; weak: string[] };

export function findOrderNumbers(input: string): OrderGuess {
  let t = ' ' + String(input ?? '') + ' ';
  const strong: string[] = [], weak: string[] = [];
  const add = (list: string[], n: string) => { n = n.replace(/^0+(?=\d{3})/, ''); if (!strong.includes(n) && !list.includes(n)) list.push(n); };

  // 1. the clear ways people write it. Taken before masking so "#1234" always wins.
  const clear = /\b(?:order|orden|pedido|confirmation|conf\.?)\s*(?:number|num\.?|no\.?|nr\.?|id|#)?\s*(?:is|was|:|-)?\s*#?\s*([A-Z]{0,3}\d{3,10})\b|(?<![\w&])#\s?([A-Z]{0,3}\d{3,10})\b/gi;
  const afterMask = (s: string) => { let x = s; for (const re of MASKS) x = x.replace(re, (m) => ' '.repeat(m.length)); return x; };
  const masked = afterMask(t);
  for (const m of t.matchAll(clear)) {
    const raw = (m[1] ?? m[2] ?? '').replace(/^[A-Z]+/i, '');
    if (!raw) continue;
    // the digits must survive the masks: "order placed Dec 20 2026" and "Apt #1234" are not order numbers
    const at = m.index! + m[0].lastIndexOf(raw);
    if (masked.slice(at, at + raw.length) !== raw) continue;
    add(strong, raw);
  }
  // 2. bare numbers are weak guesses: 4 to 6 digits, not a year, not part of anything masked above
  for (const m of masked.matchAll(/(?<![\w#.\-\/])(\d{4,6})(?![\w.\-\/]|\s?%)/g)) {
    const n = m[1];
    if (/^(19|20)\d{2}$/.test(n)) continue;                 // looks like a year
    add(weak, n);
  }
  return { strong, weak };
}
