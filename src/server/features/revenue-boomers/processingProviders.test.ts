import { describe, expect, it } from "vitest";
import type { FetchLike } from "./freeDataProviders";
import { groqChat, jevDecide, openRouterLaneChat } from "./processingProviders";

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

const jevInput = {
  state: { keyword: "seo agency las vegas", volume: 880 },
  questions: {
    commercial: {
      type: "noul",
      instructions: "Is this keyword commercial intent?",
    },
    difficulty: {
      type: "score",
      instructions: "How hard is this keyword to rank for?",
      criteria: ["easy", "medium", "hard"],
    },
  },
};

function groqOkBody() {
  return {
    model: "llama-3.3-70b-versatile",
    choices: [{ message: { content: "Cluster label." } }],
    usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
  };
}

describe("jev provider", () => {
  it("returns not-configured without a key and never fetches", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: {} }));
    const result = await jevDecide(jevInput, { env: {}, fetchFn });
    expect(result.configured).toBe(false);
    if (!result.configured) {
      expect(result.provider).toBe("jev");
      expect(result.guidance).toContain("JEV_API_KEY");
      expect(result.guidance).toContain("api.typesafe.ai");
    }
    expect(calls).toEqual([]);
  });

  it("posts model/state/questions and passes answers through raw", async () => {
    const answers = {
      commercial: { value: true, confidence: 0.92 },
      difficulty: { level: 1 },
    };
    const { fetchFn, calls } = fakeFetch(() => ({
      body: { model: "jev-1.14.0", answers },
    }));
    const result = await jevDecide(jevInput, {
      env: { JEV_API_KEY: "ts_test-key" },
      fetchFn,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.typesafe.ai/v1/systemone");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers).toEqual({
      Authorization: "Bearer ts_test-key",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(calls[0].body ?? "{}")).toEqual({
      model: "jev-1.14.0",
      state: jevInput.state,
      questions: jevInput.questions,
    });
    expect(result).toEqual({
      configured: true,
      provider: "jev",
      ok: true,
      data: { model: "jev-1.14.0", answers },
    });
  });

  it("returns the whole body when the response has no answers field", async () => {
    const body = { commercial: true, difficulty: "medium" };
    const { fetchFn } = fakeFetch(() => ({ body }));
    const result = await jevDecide(jevInput, {
      env: { JEV_API_KEY: "ts_test-key", JEV_MODEL: "jev-latest" },
      fetchFn,
    });
    expect(result).toEqual({
      configured: true,
      provider: "jev",
      ok: true,
      data: { model: "jev-latest", answers: body },
    });
  });

  it("rejects 21 questions without fetching", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: {} }));
    const questions = Object.fromEntries(
      Array.from({ length: 21 }, (_, i) => [
        `q${i}`,
        { type: "noul", instructions: "Yes or no?" },
      ]),
    );
    const result = await jevDecide(
      { state: {}, questions },
      { env: { JEV_API_KEY: "ts_test-key" }, fetchFn },
    );
    expect(result).toMatchObject({ configured: true, ok: false });
    expect(calls).toEqual([]);
  });
});

describe("groq provider", () => {
  it("returns not-configured without a key and never fetches", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: groqOkBody() }));
    const result = await groqChat(
      { prompt: "Label this cluster." },
      { env: {}, fetchFn },
    );
    expect(result.configured).toBe(false);
    if (!result.configured) {
      expect(result.provider).toBe("groq");
      expect(result.guidance).toContain("GROQ_API_KEY");
    }
    expect(calls).toEqual([]);
  });

  it("chats on the default base/model with default max_tokens and maps usage", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: groqOkBody() }));
    const result = await groqChat(
      { system: "Be terse.", prompt: "Label this cluster." },
      { env: { GROQ_API_KEY: "test-key" }, fetchFn },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      "https://api.groq.com/openai/v1/chat/completions",
    );
    expect(calls[0].method).toBe("POST");
    expect(calls[0].headers).toEqual({
      Authorization: "Bearer test-key",
      "Content-Type": "application/json",
    });
    expect(JSON.parse(calls[0].body ?? "{}")).toEqual({
      model: "llama-3.3-70b-versatile",
      messages: [
        { role: "system", content: "Be terse." },
        { role: "user", content: "Label this cluster." },
      ],
      max_tokens: 512,
    });
    expect(result).toEqual({
      configured: true,
      provider: "groq",
      ok: true,
      data: {
        model: "llama-3.3-70b-versatile",
        text: "Cluster label.",
        usage: { promptTokens: 12, completionTokens: 34, totalTokens: 46 },
      },
    });
  });

  it("clamps maxTokens to the 2000 hard cap", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: groqOkBody() }));
    const result = await groqChat(
      { prompt: "Label this cluster.", maxTokens: 99_999 },
      { env: { GROQ_API_KEY: "test-key" }, fetchFn },
    );
    expect(result).toMatchObject({ configured: true, ok: true });
    expect(calls[0].body).toContain('"max_tokens":2000');
  });

  it("fails on HTTP 401 without leaking the key", async () => {
    const { fetchFn } = fakeFetch(() => ({
      status: 401,
      body: { error: "invalid key test-key" },
    }));
    const result = await groqChat(
      { prompt: "Label this cluster." },
      { env: { GROQ_API_KEY: "test-key" }, fetchFn },
    );
    expect(result).toEqual({
      configured: true,
      provider: "groq",
      ok: false,
      error: "Groq request failed with HTTP 401",
    });
    if (result.configured && !result.ok) {
      expect(result.error).not.toContain("test-key");
    }
  });
});

describe("openrouter lanes", () => {
  it("ergo and shared use separate keys and default models", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: groqOkBody() }));
    const env = {
      OPENROUTER_API_KEY: "ergo-key",
      OPENROUTER_SHARED_API_KEY: "shared-key",
    };
    const ergo = await openRouterLaneChat(
      "ergo",
      { prompt: "Summarize.", maxTokens: 99_999 },
      { env, fetchFn },
    );
    const claude = await openRouterLaneChat(
      "shared",
      { prompt: "Draft.", maxTokens: 99_999 },
      { env, fetchFn },
    );
    expect(ergo).toMatchObject({ configured: true, ok: true });
    expect(claude).toMatchObject({ configured: true, ok: true });
    expect(calls[0].headers?.Authorization).toBe("Bearer ergo-key");
    expect(calls[0].body).toContain('"model":"amazon/ergo-1.0"');
    expect(calls[0].body).toContain('"max_tokens":4000');
    expect(calls[1].headers?.Authorization).toBe("Bearer shared-key");
    expect(calls[1].body).toContain(
      '"model":"~anthropic/claude-sonnet-latest"',
    );
    expect(calls[1].body).toContain('"max_tokens":2000');
  });

  it("shared lane is not-configured without its own key", async () => {
    const { fetchFn, calls } = fakeFetch(() => ({ body: groqOkBody() }));
    const result = await openRouterLaneChat(
      "shared",
      { prompt: "Draft." },
      { env: { OPENROUTER_API_KEY: "ergo-key" }, fetchFn },
    );
    expect(result.configured).toBe(false);
    expect(calls).toHaveLength(0);
  });
});
