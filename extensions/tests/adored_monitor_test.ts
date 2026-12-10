import { assertEquals } from "jsr:@std/assert@1.0.19";
import { buildEndpointUrl, MONITORED_PATHS } from "../models/adored_monitor.ts";

Deno.test("buildEndpointUrl resolves monitored paths against baseUrl", () => {
  assertEquals(
    buildEndpointUrl("https://adored.kimberlygarmoe.com", "/login"),
    "https://adored.kimberlygarmoe.com/login",
  );
  assertEquals(
    buildEndpointUrl("https://adored.kimberlygarmoe.com/", "/tutorials/sort"),
    "https://adored.kimberlygarmoe.com/tutorials/sort",
  );
});

Deno.test("MONITORED_PATHS includes login, interactive demo, and session endpoint", () => {
  assertEquals([...MONITORED_PATHS], ["/login", "/tutorials/sort", "/api/auth/get-session"]);
});
