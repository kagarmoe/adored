import { expect, test } from "bun:test";
import { connectApp, createMockHost } from "@swamp-club/app-sdk";

// createMockHost stands in for the dashboard and refuses what app.yaml would
test("the app's reads answer through a mock host", async () => {
  const host = createMockHost({
    app: { capabilities: ["data:read", "runs:read"] },
    responses: {
      "data.query": { data: { results: [], total: 0 } },
      "workflow.run.summary": { data: { totals: { runs: 3 } } },
    },
  });
  const { client } = await connectApp({}, host.port);
  const dataReply = await client.request("data.query", {
    predicate: 'modelName == "adored-monitor"',
  });
  expect(dataReply).toEqual({ data: { results: [], total: 0 } });
  const runReply = await client.request("workflow.run.summary", { since: "14d" });
  expect(runReply).toEqual({ data: { totals: { runs: 3 } } });
});
