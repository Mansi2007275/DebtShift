import { delay, http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createRequestJson, requestJson, serverWaitMs } from "../src/integrations/http.js";
import { fastRetry } from "./helpers.js";

const url = "https://api.example.test/x";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

describe("createRequestJson", () => {
  /** Answers with each response in turn and then keeps repeating the last one. */
  function answers(...responses: (() => Response)[]) {
    let calls = 0;
    const next = () => (responses[Math.min(calls++, responses.length - 1)] ?? HttpResponse.error)();
    server.use(http.get(url, next), http.post(url, next));
    return () => calls;
  }
  const status =
    (code: number, headers: Record<string, string> = {}) =>
    () =>
      HttpResponse.json({}, { status: code, headers });

  it("retries 429 and 5xx and honours Retry-After", async () => {
    const retry = fastRetry();
    const calls = answers(status(429, { "retry-after": "9" }), status(502), status(200));
    await expect(createRequestJson(retry.deps)({ service: "github", url })).resolves.toMatchObject({ status: 200 });
    expect(calls()).toBe(3);
    expect(retry.waits).toEqual([9_000, 1_000]);
  });

  it("returns 404 and a plain 403 at once, but waits for a rate limited 403", async () => {
    const request = createRequestJson(fastRetry().deps);
    for (const code of [403, 404, 422]) {
      const calls = answers(status(code));
      await expect(request({ service: "github", url })).resolves.toMatchObject({ status: code });
      expect(calls()).toBe(1);
    }
    const calls = answers(status(403, { "retry-after": "1" }), status(200));
    await expect(request({ service: "github", url })).resolves.toMatchObject({ status: 200 });
    expect(calls()).toBe(2);
  });

  it("repeats a POST after a lost answer only when that is harmless", async () => {
    const request = createRequestJson(fastRetry().deps);
    const once = answers(() => HttpResponse.error());
    await expect(request({ service: "discord", url, body: {} })).rejects.toThrow(/could not be reached/);
    expect(once()).toBe(1);
    const again = answers(() => HttpResponse.error());
    await expect(request({ service: "github", url, body: {}, repeatable: true })).rejects.toThrow();
    expect(again()).toBe(4);
  });
});

describe("serverWaitMs", () => {
  const now = Date.parse("2026-12-20T10:00:00Z");
  it.each([
    [{ "retry-after": "3" }, 3_000],
    [{ "retry-after": "Sun, 20 Dec 2026 10:00:05 GMT" }, 5_000],
    [{ "retry-after": "Sun, 20 Dec 2026 09:00:00 GMT" }, 0],
    [{ "retry-after": "soon" }, undefined],
    [{ "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(now / 1000 + 60) }, 60_000],
    [{ "x-ratelimit-remaining": "5", "x-ratelimit-reset": String(now / 1000 + 60) }, undefined],
    [{}, undefined],
  ])("reads %o", (headers, expected) => {
    expect(serverWaitMs(new Headers(headers), now)).toBe(expected);
  });
});

describe("requestJson", () => {
  it("sends the token and returns status, body and headers", async () => {
    server.use(
      http.get(url, ({ request }) =>
        HttpResponse.json({ auth: request.headers.get("authorization") }, { status: 403, headers: { "x-a": "1" } }),
      ),
    );
    const response = await requestJson({ service: "github", url, token: "t" });
    expect(response).toMatchObject({ status: 403, body: { auth: "Bearer t" } });
    expect(response.headers.get("x-a")).toBe("1");
  });

  it("posts JSON and accepts an empty answer", async () => {
    let received: unknown;
    server.use(
      http.post(url, async ({ request }) => {
        received = await request.json();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const response = await requestJson({ service: "discord", url, body: { a: 1 } });
    expect(response).toMatchObject({ status: 204, body: undefined });
    expect(received).toEqual({ a: 1 });
  });

  it("turns network errors and timeouts into typed errors without the URL", async () => {
    server.use(http.get(url, () => HttpResponse.error()));
    await expect(requestJson({ service: "discord", url })).rejects.toMatchObject({
      reason: "discord: could not be reached",
    });
    server.use(
      http.get(url, async () => {
        await delay(500);
        return HttpResponse.json({});
      }),
    );
    await expect(requestJson({ service: "sonarqube", url, timeoutMs: 50 })).rejects.toThrow(/timed out/);
  });
});
