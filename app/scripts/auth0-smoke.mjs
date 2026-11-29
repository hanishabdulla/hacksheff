import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { chromium } from "playwright";
const port = Number(process.env.AUTH_TEST_PORT || 5187);
const base = `http://localhost:${port}`;
const domain = "markr-test.uk.auth0.com";
const clientId = "TestPublicSpaClient123";
const server = spawn(
  process.execPath,
  [
    "node_modules/vite/bin/vite.js",
    "--host",
    "localhost",
    "--port",
    String(port),
    "--strictPort",
  ],
  {
    cwd: process.cwd(),
    env: {
      ...process.env,
      VITE_AUTH0_DOMAIN: domain,
      VITE_AUTH0_CLIENT_ID: clientId,
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);
let output = "";
server.stdout.on("data", (chunk) => {
  output += chunk;
});
server.stderr.on("data", (chunk) => {
  output += chunk;
});
let browser;
try {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    try {
      if ((await fetch(base)).ok) break;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  browser = await chromium.launch({
    executablePath:
      process.env.CHROME_PATH ||
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  const context = await browser.newContext({ serviceWorkers: "block" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
  let nonce,
    authorizations = 0,
    exchanges = 0,
    logouts = 0,
    requests = 0;
  await context.route(`https://${domain}/**`, async (route) => {
    requests++;
    const url = new URL(route.request().url());
    if (url.pathname === "/authorize") {
      authorizations++;
      assert.equal(url.searchParams.get("client_id"), clientId);
      assert.equal(url.searchParams.get("response_type"), "code");
      assert.equal(url.searchParams.get("code_challenge_method"), "S256");
      assert.ok(url.searchParams.get("code_challenge"));
      nonce = url.searchParams.get("nonce");
      const callback = new URL(url.searchParams.get("redirect_uri"));
      assert.equal(callback.origin, base);
      callback.searchParams.set("code", "test-authorization-code");
      callback.searchParams.set("state", url.searchParams.get("state"));
      return route.fulfill({
        status: 302,
        headers: { Location: callback.href },
      });
    }
    if (url.pathname === "/oauth/token") {
      exchanges++;
      const body = route.request().postDataJSON();
      assert.equal(body.grant_type, "authorization_code");
      assert.ok(body.code_verifier);
      assert.equal(body.client_secret, undefined);
      const encode = (value) =>
        Buffer.from(JSON.stringify(value)).toString("base64url");
      const now = Math.floor(Date.now() / 1000);
      const payload =
        encode({ alg: "RS256", typ: "JWT", kid: "test-key" }) +
        "." +
        encode({
          iss: `https://${domain}/`,
          aud: clientId,
          sub: "auth0|smoke-user",
          iat: now,
          exp: now + 3600,
          nonce,
          name: "Test Student",
          email: "student@example.test",
        });
      const idToken =
        payload +
        "." +
        sign("RSA-SHA256", Buffer.from(payload), keys.privateKey).toString(
          "base64url",
        );
      return route.fulfill({
        json: {
          access_token: "test-access-token",
          id_token: idToken,
          token_type: "Bearer",
          expires_in: 3600,
          scope: "openid profile email",
        },
      });
    }
    if (url.pathname === "/.well-known/jwks.json")
      return route.fulfill({
        json: {
          keys: [
            {
              ...keys.publicKey.export({ format: "jwk" }),
              kid: "test-key",
              alg: "RS256",
              use: "sig",
            },
          ],
        },
      });
    if (url.pathname === "/v2/logout" || url.pathname === "/oidc/logout") {
      logouts++;
      const target =
        url.searchParams.get("returnTo") ||
        url.searchParams.get("post_logout_redirect_uri");
      assert.equal(new URL(target).origin, base);
      return route.fulfill({ status: 302, headers: { Location: target } });
    }
    return route.fulfill({
      status: 400,
      json: { error: "Unexpected mock Auth0 endpoint" },
    });
  });
  await page.goto(base);
  await page
    .getByRole("button", { name: "Start with a blank page", exact: true })
    .click();
  const login = page.getByRole("button", {
    name: "Sign in to markr",
    exact: true,
  });
  await login.waitFor();
  await page.evaluate(() => history.replaceState({}, '', '/?pearce=1'));
  await login.click();
  await page
    .getByRole("button", { name: "Sign out Test Student", exact: true })
    .waitFor();
  await page.locator('.markr-workspace').waitFor();
  await page.waitForFunction(() => window.__pearceCopilot?.getState().partCount === 23);
  assert.equal(new URL(page.url()).searchParams.get('pearce'), '1');
  await page.getByRole('button', { name: 'Close viewer', exact: true }).click();
  await page.locator('.markr-workspace').waitFor({ state: 'detached' });
  assert.equal(authorizations, 1);
  assert.equal(exchanges, 1);
  assert.ok(!new URL(page.url()).searchParams.has("code"));
  const stored = await page.evaluate(() =>
    Object.values(localStorage).join(" "),
  );
  assert.ok(
    !stored.includes("test-access-token"),
    "Tokens stay out of localStorage",
  );
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByText("student@example.test", { exact: true }).waitFor();
  await page
    .getByRole("button", { name: "Close settings", exact: true })
    .click();
  const before = requests;
  const marker = await page.evaluate(() => {
    const el = document.querySelector(".notebook-app");
    el.dataset.authTestMarker = "same-notebook";
    return el.dataset.authTestMarker;
  });
  await page
    .getByRole("button", { name: "Enable Off-Grid mode", exact: true })
    .click();
  await page.waitForTimeout(400);
  assert.equal(
    await page.locator(".notebook-app").getAttribute("data-auth-test-marker"),
    marker,
    "Offline preserves the mounted notebook",
  );
  assert.equal(requests, before, "Off-Grid starts no Auth0 network work");
  assert.equal(
    await page
      .getByRole("button", { name: "Sign out Test Student", exact: true })
      .isDisabled(),
    true,
  );
  await page.evaluate(() => history.replaceState({}, '', '/'));
  await context.clearCookies();
  await page
    .getByRole("button", { name: "Disable Off-Grid mode", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Sign in to markr", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Sign out Test Student", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Sign in to markr", exact: true })
    .waitFor();
  assert.equal(logouts, 1);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: Auth0 authorization-code + PKCE, callback, profile, memory-only tokens, offline notebook preservation, logout",
  );
} catch (error) {
  console.error(output.slice(-1500));
  throw error;
} finally {
  if (browser) await browser.close();
  server.kill("SIGTERM");
}
