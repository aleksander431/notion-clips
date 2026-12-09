import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const { EDGE_PRODUCT_ID, EDGE_CLIENT_ID, EDGE_API_KEY } = process.env;
const guid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const archive = process.argv[2];

if (!archive || !guid.test(EDGE_PRODUCT_ID ?? "") || !EDGE_CLIENT_ID || !EDGE_API_KEY) {
  console.error("Provide a ZIP, EDGE_PRODUCT_ID (the Partner Center GUID), EDGE_CLIENT_ID and EDGE_API_KEY.");
  process.exit(1);
}

const submissions = `https://api.addons.microsoftedge.microsoft.com/v1/products/${EDGE_PRODUCT_ID}/submissions`;
const credentials = { Authorization: `ApiKey ${EDGE_API_KEY}`, "X-ClientID": EDGE_CLIENT_ID };

async function startOperation(url, label, options = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: { ...credentials, ...options.headers },
    body: options.body,
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
  });
  if (response.status !== 202) {
    throw new Error(`${label}: HTTP ${response.status}`);
  }

  const operation = response.headers.get("location");
  if (!operation || !guid.test(operation)) {
    throw new Error(`${label}: Microsoft did not return a valid operation ID`);
  }
  return operation;
}

async function waitForOperation(url, operation, label) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (attempt > 0) await delay(10_000);
    const response = await fetch(`${url}/operations/${operation}`, {
      headers: credentials,
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`${label}: HTTP ${response.status} (operation ${operation})`);
    }

    const { status, errorCode } = await response.json();
    if (status === "Succeeded") return;
    if (status === "InProgress") continue;

    const code = /^[a-z0-9]+$/i.test(errorCode ?? "") ? `: ${errorCode}` : "";
    throw new Error(`${label} failed${code} (operation ${operation})`);
  }
  throw new Error(`${label} timed out (operation ${operation}). Check Partner Center before retrying.`);
}

try {
  const draft = `${submissions}/draft/package`;
  const upload = await startOperation(draft, "ZIP upload", {
    headers: { "Content-Type": "application/zip" },
    body: await readFile(archive),
  });
  await waitForOperation(draft, upload, "ZIP upload");

  const submission = await startOperation(submissions, "Submission");
  await waitForOperation(submissions, submission, "Submission");
  console.log("Update submitted to Microsoft Edge Add-ons for certification.");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
