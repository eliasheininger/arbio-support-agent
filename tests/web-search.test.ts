import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import { TOOLS_BY_NAME } from "@/lib/agent/tools/registry";
import { reservations, units } from "@/lib/arbio/data";
import { getPropertyForUnit, getUnit } from "@/lib/arbio/queries";
import { searchWeb } from "@/lib/search/tavily";

describe("the agent knows where the flat is", () => {
  for (const unit of units()) {
    it(`${unit.profile?.name}: street, postal code and city`, () => {
      for (const view of [
        getUnit(unit.resourceId),
        getPropertyForUnit(unit.resourceId),
      ])
        assert.match(view?.address ?? "", /^\D+, \d{4,5} (Berlin|Wien)$/);
    });
  }
});

describe("web search", () => {
  const realFetch = globalThis.fetch;
  const realKey = process.env.TAVILY_API_KEY;
  afterEach(() => {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = realKey;
  });

  it("says it is off without a key, and calls nobody", async () => {
    delete process.env.TAVILY_API_KEY;
    globalThis.fetch = () => assert.fail("no request expected");
    const outcome = await TOOLS_BY_NAME.get("search_web")!.execute(
      { query: "Vaillant F.28" },
      { conversationId: "t", waId: reservations()[0].guest?.phone ?? "" },
    );
    assert.equal(outcome.kind, "result");
    assert.match(JSON.stringify(outcome), /"configured":false/);
  });

  it("caps what one answer can put in front of the model", async () => {
    process.env.TAVILY_API_KEY = "test";
    const long = "word ".repeat(5_000);
    globalThis.fetch = async () =>
      Response.json({
        answer: long,
        results: [{ title: "t", url: "https://example.com", content: long }],
      });
    const found = await searchWeb("anything");
    assert.ok(found.ok);
    if (!found.ok) return;
    assert.ok((found.answer?.length ?? 0) <= 1_000);
    assert.ok(found.results[0].content.length <= 500);
  });

  it("returns a failure rather than throwing", async () => {
    process.env.TAVILY_API_KEY = "test";
    globalThis.fetch = async () => new Response("no", { status: 500 });
    assert.equal((await searchWeb("anything")).ok, false);
    globalThis.fetch = async () => {
      throw new Error("offline");
    };
    assert.equal((await searchWeb("anything")).ok, false);
  });
});
