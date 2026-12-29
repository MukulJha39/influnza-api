import { escapeRegex } from '../../utils/validation';

/**
 * Finds phone numbers, emails, links, messaging apps and Instagram usernames in
 * public text, so it is not used to take deals off the platform.
 * It is a deterrent, not a guarantee: reports and admin moderation catch the rest.
 */
const EMAIL = /[a-z0-9._%+-]+\s*(?:@|\(at\)|\[at\])\s*[a-z0-9-]+\s*(?:\.|\(dot\)|\[dot\])\s*[a-z]{2,}/i;
const LINK = /(?:https?:\/\/|www\.)\S+|\b[a-z0-9-]+\.(?:com|in|co|net|org|io|me|app|shop|store|link|ly|gg)(?=\/|\b)(?!\.\w)/i;
const APP = /\b(?:whats\s?app|telegram|snapchat|wechat)\b/i;
/** Ten or more digits, however they are spaced: longer than any price, count or date people write here. */
const DIGIT_RUN = /\+?\d(?:[\s().-]{0,2}\d){9,}/;
/** "@name"; needs a letter, so "@5000" as a price is fine */
const MENTION = /(?<![\w.])@(?=[\w.]*[a-z_])[\w.]{2,}/i;
/** "insta id: name", or "ig: some_name" where the value looks like a username */
const LABELLED = /\b(?:insta(?:gram)?|ig)\s*(?:(?:id|handle|username)\s*(?:is\b|[:=-])\s*[\w.]{3,}|[:=]\s*[a-z][\w.]*[._\d]\w)[\w.]*/i;

const MASK = '•••';

const plain = (text: string) => text.normalize('NFKC').replace(/[\u200b-\u200f\u2060\ufeff]/g, '');

export function hasContactDetails(text: string): boolean {
  const t = plain(text);
  return EMAIL.test(t) || LINK.test(t) || APP.test(t) || DIGIT_RUN.test(t);
}

export function hasInstagramHandle(text: string): boolean {
  const t = plain(text);
  return MENTION.test(t) || LABELLED.test(t);
}

/** Short all-letter usernames ("zoya", "travel") are also ordinary words, so only "@zoya" counts for those. */
function handlePattern(handle: string, flags: string): RegExp | null {
  if (handle.length < 3 || /^[a-z]{1,7}$/i.test(handle)) return null;
  return new RegExp(`(?<![\\w.])${escapeRegex(handle)}(?!\\w)`, flags);
}

export function containsHandle(text: string, handle: string): boolean {
  return handlePattern(handle, 'i')?.test(plain(text)) ?? false;
}

/** The text with contact details and usernames masked, for text saved before they were blocked and for Instagram captions. */
export function maskIdentity<T extends string | null | undefined>(text: T, handles: Array<string | null | undefined> = []): T | string {
  if (!text) return text;
  let out = plain(text);
  for (const p of [EMAIL, LINK, LABELLED, MENTION, DIGIT_RUN]) out = out.replace(new RegExp(p.source, 'gi'), MASK);
  for (const h of handles) {
    const p = h ? handlePattern(h, 'gi') : null;
    if (p) out = out.replace(p, MASK);
  }
  return out;
}
