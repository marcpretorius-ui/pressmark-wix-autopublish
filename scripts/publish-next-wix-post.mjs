import fs from "node:fs";

const apiKey = process.env.WIX_API_KEY;
const siteId = process.env.WIX_SITE_ID;
const memberId = process.env.WIX_MEMBER_ID;
const runDate = process.env.RUN_DATE || new Date().toISOString().slice(0, 10);

if (!apiKey || !siteId || !memberId) {
  throw new Error("Missing WIX_API_KEY, WIX_SITE_ID, or WIX_MEMBER_ID");
}

const headers = {
  Authorization: apiKey,
  "wix-site-id": siteId,
  "Content-Type": "application/json",
};

async function uploadImageBytesToWix(filePath, mimeType, fileName) {
  const bytes = fs.readFileSync(filePath);
  const urlRes = await fetch("https://www.wixapis.com/site-media/v1/files/generate-upload-url", {
    method: "POST",
    headers,
    body: JSON.stringify({
      mimeType,
      fileName,
      sizeInBytes: String(bytes.length),
      private: false,
    }),
  });
  if (!urlRes.ok) {
    throw new Error(`generate-upload-url failed: ${urlRes.status} ${await urlRes.text()}`);
  }
  const { uploadUrl } = await urlRes.json();

  const putRes = await fetch(`${uploadUrl}?filename=${encodeURIComponent(fileName)}`, {
    method: "PUT",
    headers: { "Content-Type": mimeType },
    body: bytes,
  });
  if (!putRes.ok) {
    throw new Error(`PUT upload failed: ${putRes.status} ${await putRes.text()}`);
  }
  const putJson = await putRes.json();
  const fileId = putJson?.file?.id;
  if (!fileId) {
    throw new Error("Wix upload did not return file.id");
  }
  return fileId;
}

async function run() {
  console.log(`Checking Pressmark queue for date: ${runDate}`);
  console.log(`Target Wix site: ${siteId}, member: ${memberId}`);
  console.log("Starter script ready: wire your Pressmark queue/Firestore read here before live runs.");
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
