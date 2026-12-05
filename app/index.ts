/**
 * dibs: an Executor app that records who is using a compute resource and until when. It is
 * advisory and does not block access to anything.
 *
 * Skills in skills/ are discovered automatically because `skills` is not set here.
 */

import { defineApp, router } from "apps";
import {
  check_resource,
  force_release,
  register_resource,
  release_resource,
  renew_reservation,
  requirements,
  reserve_resource,
} from "./tools.js";

export default defineApp(requirements, {
  tools: router(
    {
      register_resource,
      reserve_resource,
      release_resource,
      check_resource,
      renew_reservation,
      force_release,
    },
    {
      title: "dibs",
      description:
        "Reserve and release shared compute resources. Advisory: it does not block access. Call reserve_resource before sending work to a resource, then release_resource when done.",
    },
  ),
});
