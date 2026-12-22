/**
 * Log a bug or idea to this account's App Hub feedback store — the Node twin of clients/python/apphub_feedback.py.
 * Vendor this file into an app (copy it). Needs @aws-sdk/client-dynamodb, @aws-sdk/lib-dynamodb, @aws-sdk/client-s3.
 *
 *   const id = await webSubmit({ app: "nyt100", body, email: caller.email });   // the footer form (FeedbackLink.tsx)
 *
 * Where things live (created in every app account by App Hub's StackSet; no setup per app):
 *   DynamoDB  apphub-feedback               pk = app id, sk = item id (FB-XXXXXX)
 *   S3        apphub-feedback-<account>     <app>/<id>/<n>-<file name>
 * The function's role needs dynamodb:PutItem on the table and s3:PutObject on the bucket, and the template sets
 * APPHUB_FEEDBACK_BUCKET to apphub-feedback-${AWS::AccountId}. Item shape: see the Python client's docstring.
 * Throws on failure (the person is waiting for "Logged FB-…"); a FeedbackInputError is the person's to fix (400).
 */
import { randomInt } from "node:crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, PutCommand } from "@aws-sdk/lib-dynamodb";
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

const TABLE = process.env.APPHUB_FEEDBACK_TABLE || "apphub-feedback";
const MAX_TEXT = 4000;
const MAX_SCREENSHOT = 4_000_000;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export class FeedbackInputError extends Error {}

let ddb: DynamoDBDocumentClient | undefined;
let s3: S3Client | undefined;

export function newId(): string {
  let s = "FB-";
  for (let i = 0; i < 6; i++) s += ALPHABET[randomInt(ALPHABET.length)];
  return s;
}

const safe = (name: string) => (name || "file").replace(/[^A-Za-z0-9._-]+/g, "-").slice(-80) || "file";

export async function log(opts: {
  app: string;
  text: string;
  source: "web" | "slack" | "hub";
  reporter?: Record<string, string>;
  context?: Record<string, unknown>;
  files?: { name: string; body: Uint8Array; type: string }[];
}): Promise<string> {
  const text = (opts.text || "").trim().slice(0, MAX_TEXT);
  if (!text) throw new FeedbackInputError("Say what the bug or idea is.");
  const id = newId();
  const stored: { key: string; name: string; type: string; size: number }[] = [];
  const files = opts.files ?? [];
  if (files.length) {
    const bucket = process.env.APPHUB_FEEDBACK_BUCKET;
    if (!bucket) throw new Error("APPHUB_FEEDBACK_BUCKET is not set");
    s3 ??= new S3Client({});
    for (const [i, f] of files.slice(0, 10).entries()) {
      const key = `${opts.app}/${id}/${i + 1}-${safe(f.name)}`;
      await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: f.body, ContentType: f.type }));
      stored.push({ key, name: f.name, type: f.type, size: f.body.byteLength });
    }
  }
  const now = new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00");
  ddb ??= DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });
  await ddb.send(new PutCommand({
    TableName: TABLE,
    Item: {
      pk: opts.app, sk: id, id, app: opts.app, text, status: "open", source: opts.source,
      reporter: opts.reporter ?? {}, context: opts.context ?? {}, files: stored, created_at: now, updated_at: now,
    },
    ConditionExpression: "attribute_not_exists(pk)",
  }));
  return id;
}

/** The footer form: {text, page?, agent?, screenshot?: "data:image/png;base64,…", name?}. The caller is the verified
 *  sign-in, never a request field. */
export async function webSubmit(opts: { app: string; body: unknown; email?: string }): Promise<string> {
  const b = (opts.body && typeof opts.body === "object" ? opts.body : {}) as Record<string, unknown>;
  const text = String(b.text ?? "").trim();
  if (!text) throw new FeedbackInputError("Say what the bug or idea is.");
  const files: { name: string; body: Uint8Array; type: string }[] = [];
  const shot = b.screenshot;
  if (typeof shot === "string" && shot.startsWith("data:image/")) {
    const comma = shot.indexOf(",");
    const type = shot.slice(5, comma).split(";")[0] ?? "";
    if (!IMAGE_TYPES.includes(type)) throw new FeedbackInputError("Screenshots can be PNG, JPEG, WebP or GIF.");
    const raw = Buffer.from(shot.slice(comma + 1), "base64");
    if (raw.byteLength > MAX_SCREENSHOT) throw new FeedbackInputError("That screenshot is too big (4 MB at most).");
    files.push({ name: safe(String(b.name ?? "screenshot")), body: raw, type });
  }
  const page = String(b.page ?? "").slice(0, 300);
  const agent = String(b.agent ?? "").slice(0, 200);
  return log({
    app: opts.app, text, source: "web", reporter: opts.email ? { email: opts.email } : {},
    context: { ...(page ? { page } : {}), ...(agent ? { browser: agent } : {}) }, files,
  });
}
