import { describe, expect, it } from "vitest";
import { buildMessage, createDiscord } from "../src/integrations/discord.js";
import type { JsonRequest } from "../src/integrations/http.js";

const LINK = "https://example.test/report";

describe("buildMessage", () => {
  it("cuts long text to 1900 characters and keeps the whole link", () => {
    expect(buildMessage("hi", LINK)).toBe(`hi\n${LINK}`);
    expect(buildMessage("x".repeat(1900))).toHaveLength(1900);
    const long = buildMessage("x".repeat(5000), LINK);
    expect(long.split("\n")[0]).toHaveLength(1900);
    expect(long.endsWith(`…\n${LINK}`)).toBe(true);
  });

  it("never passes Discord's limit and never splits an emoji", () => {
    expect(buildMessage("x".repeat(5000), `https://example.test/${"y".repeat(300)}`).length).toBeLessThanOrEqual(2000);
    expect(buildMessage(`${"x".repeat(1898)}😀😀`)).toBe(`${"x".repeat(1898)}…`);
  });
});

describe("createDiscord", () => {
  const post = (status: number) => {
    const sent: JsonRequest[] = [];
    const send = createDiscord("https://discord.test/hook-secret", (request) => {
      sent.push(request);
      return Promise.resolve({ status, body: undefined, headers: new Headers() });
    });
    return { send, sent };
  };

  it("posts without pinging anyone", async () => {
    const { send, sent } = post(204);
    await send("hello @everyone", LINK);
    expect(sent[0]?.body).toEqual({ content: `hello @everyone\n${LINK}`, allowed_mentions: { parse: [] } });
  });

  it("fails on a refusal without naming the webhook", async () => {
    const error: unknown = await post(404)
      .send("x")
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "EXTERNAL_SERVICE", reason: "discord: HTTP 404" });
  });
});
