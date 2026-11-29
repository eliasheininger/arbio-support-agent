/**
 * Live web search with Tavily.
 *
 *   POST https://api.tavily.com/search   JSON query in, LLM-ready results out
 *
 * The only file that knows Tavily. The agent's `search_web` tool calls this
 * when a case needs a real-world fact that does not live in Arbio's internal
 * data (appliance error codes, ISP outages, nearby garages or cafés).
 */

const ENDPOINT = "https://api.tavily.com/search";

/** Keeps a slow search from stalling an entire WhatsApp reply turn. */
const REQUEST_TIMEOUT_MS = 12_000;

/** Cap each snippet so one verbose page does not crowd out the conversation. */
const MAX_SNIPPET_CHARS = 500;

/** The generated summary gets a little more room than one page's snippet. */
const MAX_ANSWER_CHARS = 1_000;

export type SearchTopic = "general" | "news";

export interface WebSearchHit {
  title: string;
  url: string;
  content: string;
  score?: number;
}

export type WebSearchResult =
  | { ok: true; answer?: string; results: WebSearchHit[] }
  | { ok: false; error: string };

interface TavilyApiResult {
  title?: unknown;
  url?: unknown;
  content?: unknown;
  score?: unknown;
}

interface TavilyApiResponse {
  answer?: unknown;
  results?: unknown;
}

export function tavilyConfigured(): boolean {
  return Boolean(process.env.TAVILY_API_KEY?.trim());
}

function truncate(text: string, max: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Never throws: a failed search is returned to the model as an error object. */
export async function searchWeb(
  query: string,
  options: {
    topic?: SearchTopic;
    maxResults?: number;
    searchDepth?: "basic" | "advanced";
  } = {},
): Promise<WebSearchResult> {
  const apiKey = process.env.TAVILY_API_KEY?.trim();
  if (!apiKey) return { ok: false, error: "TAVILY_API_KEY is not set" };

  const maxResults = Math.min(Math.max(options.maxResults ?? 5, 1), 5);
  const topic: SearchTopic = options.topic === "news" ? "news" : "general";
  const searchDepth = options.searchDepth === "advanced" ? "advanced" : "basic";

  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        query,
        topic,
        search_depth: searchDepth,
        max_results: maxResults,
        include_answer: true,
        include_raw_content: false,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const body = await response.text();
    if (!response.ok) {
      return {
        ok: false,
        error: `Tavily ${response.status}: ${body.slice(0, 200)}`,
      };
    }

    let parsed: TavilyApiResponse;
    try {
      parsed = JSON.parse(body) as TavilyApiResponse;
    } catch {
      return {
        ok: false,
        error: `Tavily returned unreadable JSON: ${body.slice(0, 120)}`,
      };
    }

    const rawResults = Array.isArray(parsed.results)
      ? (parsed.results as TavilyApiResult[])
      : [];

    const results: WebSearchHit[] = [];
    for (const item of rawResults) {
      const title = typeof item.title === "string" ? item.title.trim() : "";
      const url = typeof item.url === "string" ? item.url.trim() : "";
      const content =
        typeof item.content === "string"
          ? truncate(item.content, MAX_SNIPPET_CHARS)
          : "";
      if (!title && !content) continue;
      results.push({
        title: title || url,
        url,
        content,
        score: typeof item.score === "number" ? item.score : undefined,
      });
    }

    const answer =
      typeof parsed.answer === "string" && parsed.answer.trim().length > 0
        ? truncate(parsed.answer, MAX_ANSWER_CHARS)
        : undefined;

    return { ok: true, answer, results };
  } catch (cause) {
    const reason = (cause as { cause?: { code?: string; message?: string } })
      .cause;
    const detail = [
      `could not reach Tavily: ${String(cause)}`,
      reason?.code ?? reason?.message,
    ]
      .filter(Boolean)
      .join(": ");
    return { ok: false, error: detail };
  }
}
