import assert from "node:assert/strict";
import { test } from "node:test";
import { publicSubmission } from "../src/features/forms/service.ts";

const base = {
  submissionId: "e1d2f8aa-5fb0-4cc1-8a17-c1b99ae48e0b",
  values: {},
};

test("public inquiry accepts analytics-declined submissions without a session ID", () => {
  const parsed = publicSubmission.parse({ ...base, analyticsConsent: false });
  assert.equal(parsed.analyticsConsent, false);
  assert.equal(parsed.analyticsSessionId, undefined);
});

test("public inquiry requires a session ID when analytics consent is given", () => {
  const parsed = publicSubmission.parse({
    ...base,
    analyticsConsent: true,
    analyticsSessionId: "b0a8e89a-c852-4d11-9ecb-444e6c44ed51",
  });
  assert.equal(parsed.analyticsConsent, true);
  assert.equal(parsed.analyticsSessionId, "b0a8e89a-c852-4d11-9ecb-444e6c44ed51");
});

test("public inquiry rejects a session ID without analytics consent", () => {
  assert.equal(
    publicSubmission.safeParse({
      ...base,
      analyticsConsent: false,
      analyticsSessionId: "b0a8e89a-c852-4d11-9ecb-444e6c44ed51",
    }).success,
    false,
  );
});

test("public inquiry rejects consent without a session ID", () => {
  assert.equal(
    publicSubmission.safeParse({ ...base, analyticsConsent: true }).success,
    false,
  );
});
