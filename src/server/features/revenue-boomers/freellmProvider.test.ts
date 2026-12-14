import { describe, expect, it } from "vitest";
import type { FetchLike } from "./freeDataProviders";
import { freeLlmChat } from "./freellmProvider";

type Call = {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

function fakeFetch(
  handler: (call: Call) => { status?: number; body: unknown },
): { fetchFn: FetchLike; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn: FetchLike = async (url, init) => {
    const call = {
      url,
      method: init?.method,
      headers: init?.headers,
      body: init?.body,
    };
    calls.push(call);
    const { status = 200, body } = handler(call);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body,
      text: async () => JSON.stringify(body),
    };
  };
  return { fetchFn, calls };
}

const env = { FREELLM_API_KEY: "test-key" };

function okBody() {
  return {
    model: "free",
    choices: [{ message: { content: "Summary text." } }],
    usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
  };
}

describe("freellm provider", () => {
  it("returns not-configured without a key and never fetches", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: okBody() }));
    const result = await freeLlmChat(
      { prompt: "Summarize this audit." },
      { env: {}, fetchFn },
    );
    expect(result.configured).toBe(false);
    if (!result.configured) {
      expect(result.provider).toBe("freellm");
      expect(result.guidance).toContain("FREELLM_API_KEY");
      expect(result.guidance).toContain("Coolify");
    }
    expect(calls).toEqual([]);
  });

  it("chats on the default base/model with default max_tokens and maps usage", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: okBody() }));
    const result = await freeLlmChat(
      { system: "Be terse.", prompt: "Summarize this audit." },
      { env, fetchFn },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      "https://freellm.allstarfeed.com/v1/chat/completions",
    );
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers).toEqual({
      Authorization: "Bearer test-key",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(calls[0].body ?? "{}")).toEqual({
      model: "free",
      messages: [
        { role: "system", content: "Be terse." },
        { role: "user", content: "Summarize this audit." },
      ],
      max_tokens: 512,
    });
    expect(result).toEqual({
      configured: true,
      provider: "freellm",
      ok: true,
      data: {
        model: "free",
        text: "Summary text.",
        usage: { promptTokens: 12, completionTokens: 34, totalTokens: 46 },
      },
    });
  });

  it("clamps maxTokens to the 2000 hard cap", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: okBody() }));
    const result = await freeLlmChat(
      { prompt: "Label these clusters.", maxTokens: 99_999 },
      { env, fetchFn },
    );
    expect(result).toMatchObject({ configured: true, ok: true });
    expect(JSON.parse(calls[0].body ?? "{}")).toMatchObject({
      max_tokens: 2000,
    });
  });

  it("honors custom base URL (trailing slash stripped) and model from env", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({
      body: {
        model: "custom-model",
        choices: [
          {
            message: {
              content: [
                { type: "text", text: "Draft " },
                { type: "text", text: "brief." },
              ],
            },
          },
        ],
      },
    }));
    const result = await freeLlmChat(
      { prompt: "Draft a brief." },
      {
        env: {
          ...env,
          FREELLM_BASE_URL: "https://freellm.internal.example/v1/",
          FREELLM_MODEL: "custom-model",
        },
        fetchFn,
      },
    );
    expect(calls[0].url).toBe(
      "https://freellm.internal.example/v1/chat/completions",
    );
    expect(JSON.parse(calls[0].body ?? "{}")).toMatchObject({
      model: "custom-model",
      messages: [{ role: "user", content: "Draft a brief." }],
    });
    expect(result).toMatchObject({
      configured: true,
      ok: true,
      data: { model: "custom-model", text: "Draft brief.", usage: null },
    });
  });

  it("fails on HTTP 401 without leaking the key", async () => {
    const { fetchFn } = fakeFetch(() => ({
      status: 401,
      body: { error: "invalid key test-key" },
    }));
    const result = await freeLlmChat(
      { prompt: "Summarize this audit." },
      { env, fetchFn },
    );
    expect(result).toEqual({
      configured: true,
      provider: "freellm",
      ok: false,
      error: "FreeLLM request failed with HTTP 401",
    });
    if (result.configured && !result.ok) {
      expect(result.error).not.toContain("test-key");
    }
  });

  it("rejects an oversized prompt without fetching", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: okBody() }));
    const result = await freeLlmChat(
      { prompt: "x".repeat(20_001) },
      { env, fetchFn },
    );
    expect(result).toMatchObject({ configured: true, ok: false });
    expect(calls).toEqual([]);
  });
});
