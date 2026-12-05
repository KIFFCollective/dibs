/** Loads the app with the real framework, as a host does when it lists the tools. */
import { createAppHandler, hostContext } from "apps/host";
import { expect, it } from "vite-plus/test";
import app from "../app/index.js";

it("loads in the real framework and lists the nine tools", async () => {
  const response = await createAppHandler(app)(
    new Request("http://app/", { method: "POST", body: JSON.stringify({ operation: "inspect" }) }),
    hostContext({ app: {}, user: {} } as never),
  );
  const body = (await response.json()) as {
    ok: boolean;
    value: { tools: { name: string; readOnly: boolean }[] };
  };

  expect(body.ok).toBe(true);
  expect(body.value.tools.map((t) => [t.name, t.readOnly])).toEqual([
    ["register_resource", false],
    ["reserve_resource", false],
    ["release_resource", false],
    ["check_resource", true],
    ["renew_reservation", false],
    ["force_release", false],
    ["archive_resource", false],
    ["list_reservations", true],
    ["list_events", true],
  ]);
});
