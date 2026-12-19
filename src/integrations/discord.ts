import { statusError, type RequestJson } from "./http.js";

const MAX_TEXT = 1_900;
/** Discord refuses longer messages. */
const MAX_MESSAGE = 2_000;

/** Cuts the text, never the link. */
export function buildMessage(text: string, link?: string): string {
  const tail = link === undefined ? "" : `\n${link}`;
  const limit = Math.min(MAX_TEXT, MAX_MESSAGE - tail.length);
  if (text.length <= limit) return `${text}${tail}`;
  // Do not leave half of an emoji behind.
  const cut = text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "");
  return `${cut}…${tail}`;
}

export type PostMessage = (text: string, link?: string) => Promise<void>;

export function createDiscord(webhookUrl: string, request: RequestJson): PostMessage {
  return async (text, link) => {
    const body = { content: buildMessage(text, link), allowed_mentions: { parse: [] } };
    const response = await request({ service: "discord", operation: "post_message", url: webhookUrl, body });
    if (response.status < 200 || response.status > 299) {
      throw statusError("discord", response.status, response.headers);
    }
  };
}
