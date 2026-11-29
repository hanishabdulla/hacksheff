import assert from "node:assert/strict";
import test from "node:test";
import { readAuth0Configuration, safeReturnPath } from "./config";

test("Auth0 config accepts public SPA identifiers and rejects malformed or incomplete settings", () => {
  assert.equal(readAuth0Configuration({}), null);
  const client = { VITE_AUTH0_CLIENT_ID: "PublicSpaClient123" };
  assert.deepEqual(
    readAuth0Configuration({
      ...client,
      VITE_AUTH0_DOMAIN: "tenant.uk.auth0.com",
    }),
    { domain: "tenant.uk.auth0.com", clientId: "PublicSpaClient123" },
  );
  assert.deepEqual(
    readAuth0Configuration({
      ...client,
      VITE_AUTH0_DOMAIN: "https://login.example.com/",
    }),
    { domain: "login.example.com", clientId: "PublicSpaClient123" },
  );
  for (const domain of [
    "http://tenant.auth0.com",
    "https://user:pass@tenant.auth0.com",
    "tenant.auth0.com/path",
    "tenant.auth0.com?query",
    "tenant.auth0.com#hash",
    "tenant.auth0.com:444",
    "localhost",
  ])
    assert.throws(() =>
      readAuth0Configuration({ ...client, VITE_AUTH0_DOMAIN: domain }),
    );
  assert.throws(() => readAuth0Configuration(client));
  assert.throws(() =>
    readAuth0Configuration({ VITE_AUTH0_DOMAIN: "tenant.auth0.com" }),
  );
});
test("OAuth return path stays same-origin and removes consumed OAuth parameters", () => {
  const origin = "https://markr.cydev.cfd";
  assert.equal(safeReturnPath("/?pearce=1#part", origin), "/?pearce=1#part");
  assert.equal(
    safeReturnPath("/?code=private&state=private&pearce=1", origin),
    "/?pearce=1",
  );
  for (const value of [
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "javascript:alert(1)",
    null,
    {},
  ])
    assert.equal(safeReturnPath(value, origin), "/");
});
