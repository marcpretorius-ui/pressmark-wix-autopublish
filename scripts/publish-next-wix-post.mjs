import fs from "node:fs";
import path from "node:path";

const apiKey = process.env.WIX_API_KEY;
const siteId = process.env.WIX_SITE_ID;
const memberId = process.env.WIX_MEMBER_ID;
const runDate = (process.env.RUN_DATE || new Date().toISOString().slice(0, 10)).slice(0, 10);
const publishMode = (process.env.PUBLISH_MODE || "draft").toLowerCase();

if (!apiKey || !siteId || !memberId) {
  throw new Error("Missing WIX_API_KEY, WIX_SITE_ID, or WIX_MEMBER_ID");
}

const queueDir = path.resolve("queue");
const publishedDir = path.resolve("published");
fs.mkdirSync(queueDir, { recursive: true });
fs.mkdirSync(publishedDir, { recursive: true });

const headers = {
  Authorization: apiKey,
  "wix-site-id": siteId,
  "Content-Type": "application/json",
};

function cleanNoEmDash(text = "") {
  return String(text).replace(/\u2014/g, ", ").replace(/\s{2,}/g, " ").trim();
}

async function uploadImageFileToWix(filePath, mimeType, fileName) {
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

  const putUrl = new URL(uploadUrl);
  putUrl.searchParams.set("filename", fileName);

  const putRes = await fetch(putUrl.toString(), {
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
  console.log(`Uploaded cover image ${fileName} to Wix Media (${fileId})`);
  return fileId;
}

function buildRicosDraft(title, paragraphs = []) {
  const nodes = [];
  let bulletBuffer = [];

  const flushBullets = () => {
    if (bulletBuffer.length === 0) return;
    nodes.push({
      type: "BULLETED_LIST",
      nodes: bulletBuffer.map((item) => ({
        type: "LIST_ITEM",
        nodes: [
          {
            type: "PARAGRAPH",
            nodes: [{ type: "TEXT", textData: { text: cleanNoEmDash(item), decorations: [] } }],
          },
        ],
      })),
      bulletedListData: { indentation: 0 },
    });
    nodes.push({ type: "PARAGRAPH" });
    bulletBuffer = [];
  };

  for (const rawLine of paragraphs) {
    const line = cleanNoEmDash(rawLine);
    if (!line) continue;

    if (line.startsWith("- ") || line.startsWith("* ")) {
      bulletBuffer.push(line.slice(2));
      continue;
    }

    flushBullets();

    if (line.startsWith("### ")) {
      nodes.push({
        type: "HEADING",
        nodes: [{ type: "TEXT", textData: { text: line.slice(4), decorations: [] } }],
        headingData: { level: 3, textStyle: { textAlignment: "AUTO" } },
      });
      nodes.push({ type: "PARAGRAPH" });
    } else if (line.startsWith("## ")) {
      nodes.push({
        type: "HEADING",
        nodes: [{ type: "TEXT", textData: { text: line.slice(3), decorations: [] } }],
        headingData: { level: 2, textStyle: { textAlignment: "AUTO" } },
      });
      nodes.push({ type: "PARAGRAPH" });
    } else {
      nodes.push({
        type: "PARAGRAPH",
        nodes: [{ type: "TEXT", textData: { text: line, decorations: [] } }],
        paragraphData: { textStyle: { textAlignment: "AUTO" } },
      });
      nodes.push({ type: "PARAGRAPH" });
    }
  }

  flushBullets();

  if (nodes.length > 0 && nodes[nodes.length - 1].type === "PARAGRAPH" && !nodes[nodes.length - 1].nodes) {
    nodes.pop();
  }

  return {
    title: cleanNoEmDash(title),
    memberId,
    richContent: { nodes },
  };
}

async function run() {
  const files = fs
    .readdirSync(queueDir)
    .filter((f) => f.endsWith(".json"))
    .sort();

  const candidates = files
    .map((file) => ({
      file,
      fullPath: path.join(queueDir, file),
      data: JSON.parse(fs.readFileSync(path.join(queueDir, file), "utf8")),
    }))
    .filter((item) => (item.data.status || "queued") === "queued")
    .filter((item) => !item.data.publishDate || item.data.publishDate <= runDate);

  if (candidates.length === 0) {
    console.log(`No queued posts eligible for ${runDate}.`);
    return;
  }

  const next = candidates[0];
  let mediaId;
  let queuedImgPath;
  if (next.data.imageFile) {
    const imgPath = path.join(queueDir, next.data.imageFile);
    if (fs.existsSync(imgPath)) {
      queuedImgPath = imgPath;
      const mimeType = next.data.imageMimeType || "image/jpeg";
      mediaId = await uploadImageFileToWix(imgPath, mimeType, path.basename(imgPath));
    } else {
      console.warn(`Cover image file not found in queue/: ${next.data.imageFile}`);
    }
  }

  const draftPayload = {
    draftPost: {
      ...buildRicosDraft(next.data.title, next.data.paragraphs || []),
      excerpt: cleanNoEmDash(next.data.excerpt || ""),
      ...(mediaId
        ? {
            media: {
              wixMedia: { image: { id: mediaId } },
              displayed: true,
              custom: true,
            },
          }
        : {}),
    },
  };

  const createRes = await fetch("https://www.wixapis.com/blog/v3/draft-posts", {
    method: "POST",
    headers,
    body: JSON.stringify(draftPayload),
  });
  if (!createRes.ok) {
    throw new Error(`create draft failed: ${createRes.status} ${await createRes.text()}`);
  }
  const created = await createRes.json();
  const draftId = created?.draftPost?.id;
  console.log(`Created Wix draft ${draftId} for "${next.data.title}"`);

  if (publishMode === "live" && draftId) {
    const pubRes = await fetch(`https://www.wixapis.com/blog/v3/draft-posts/${draftId}/publish`, {
      method: "POST",
      headers,
    });
    if (!pubRes.ok) {
      throw new Error(`publish draft failed: ${pubRes.status} ${await pubRes.text()}`);
    }
    console.log(`Published Wix draft ${draftId} live.`);
  }

  next.data.status = publishMode === "live" ? "published" : "drafted";
  next.data.wixDraftId = draftId;
  if (mediaId) {
    next.data.wixMediaId = mediaId;
  }
  next.data.processedAt = new Date().toISOString();

  const destPath = path.join(publishedDir, next.file);
  fs.writeFileSync(destPath, JSON.stringify(next.data, null, 2));
  fs.unlinkSync(next.fullPath);
  console.log(`Moved ${next.file} to published/`);

  if (queuedImgPath && fs.existsSync(queuedImgPath)) {
    const imgDestPath = path.join(publishedDir, path.basename(queuedImgPath));
    fs.renameSync(queuedImgPath, imgDestPath);
    console.log(`Moved ${path.basename(queuedImgPath)} to published/`);
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
