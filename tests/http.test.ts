import { delay, http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { requestJson } from "../src/integrations/http.js";

const url = "https://api.example.test/x";
const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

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
