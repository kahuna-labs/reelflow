import assert from "node:assert/strict";
import test from "node:test";

import { OwnerAuthorizationProducer } from "../backend/src/security/owner-authorization-producer.ts";
import type { ProtectedOperation } from "../backend/src/security/accessControl.ts";

test("unknown protected operations are denied", async () => {
  const producer = new OwnerAuthorizationProducer(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );

  assert.equal(
    await producer.authorizeOwnerOperation(
      { accountId: "confirmed-owner" },
      "unsupported-operation" as ProtectedOperation,
      "private-resource",
    ),
    "deny",
  );
});
