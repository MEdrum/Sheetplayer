import { randomBytes } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { env } from "$env/dynamic/private";
import { json, type RequestHandler } from "@sveltejs/kit";
import { accessStore } from "$lib/server/access-instance";
import type { UploadRecord } from "$lib/server/access-store";
import { settingsStore } from "$lib/server/settings-instance";
import { safeUploadFilename, uploadFormatFor, validateUploadBytes } from "$lib/server/upload-validation";

const requestLimit = 64 * 1024 * 1024;
const fileLimit = 32 * 1024 * 1024;
const fileCountLimit = 8;

class UploadTooLarge extends Error {}

async function parseLimitedForm(request: Request): Promise<FormData> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!/^multipart\/form-data;\s*boundary=/i.test(contentType)) throw new Error("Use a multipart form to upload files.");
  if (!request.body) throw new Error("No upload data was received.");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > requestLimit) {
        await reader.cancel();
        throw new UploadTooLarge("The request exceeds the 64 MiB total upload limit.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new Response(Buffer.concat(chunks, length), { headers: { "content-type": contentType } }).formData();
}

export const POST: RequestHandler = async ({ request, locals, setHeaders }) => {
  setHeaders({ "cache-control": "private, no-store" });
  let form: FormData;
  try {
    form = await parseLimitedForm(request);
  } catch (error) {
    const status = error instanceof UploadTooLarge ? 413 : 400;
    return json({ message: error instanceof Error ? error.message : "The upload could not be read." }, { status });
  }

  const files = form.getAll("files");
  if (!files.length || files.length > fileCountLimit || files.some((file) => !(file instanceof File))) {
    return json({ message: `Choose between 1 and ${fileCountLimit} supported files.` }, { status: 400 });
  }
  let groupIds: unknown;
  try {
    groupIds = JSON.parse(String(form.get("groupIds") ?? "[]"));
  } catch {
    return json({ message: "Invalid group selection." }, { status: 400 });
  }
  if (!Array.isArray(groupIds) || !groupIds.every((group) => typeof group === "string") ||
      groupIds.length !== new Set(groupIds).size) {
    return json({ message: "Invalid group selection." }, { status: 400 });
  }
  const profile = settingsStore().profile(locals.sessionId);
  const memberGroupIds = new Set(accessStore().groupsForProfile(profile).map((group) => group.id));
  if (groupIds.some((group) => !memberGroupIds.has(group))) {
    return json({ message: "You can only share uploads with groups you belong to." }, { status: 403 });
  }

  const prepared: { record: UploadRecord; bytes: Buffer }[] = [];
  let totalBytes = 0;
  for (const value of files) {
    const file = value as File;
    const name = safeUploadFilename(file.name);
    const extension = uploadFormatFor(name);
    if (!name || name.length > 180 || !extension) {
      return json({ message: `${name || "A file"} has an unsupported filename or format.` }, { status: 400 });
    }
    if (!file.size || file.size > fileLimit) {
      return json({ message: `${name} must be between 1 byte and 32 MiB.` }, { status: 413 });
    }
    totalBytes += file.size;
    if (totalBytes > requestLimit) return json({ message: "The files exceed the 64 MiB total upload limit." }, { status: 413 });
    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.length !== file.size) return json({ message: `The upload for ${name} was incomplete.` }, { status: 400 });
    const validationError = validateUploadBytes(extension.format, bytes);
    if (validationError) return json({ message: `${name}: ${validationError}` }, { status: 400 });
    prepared.push({
      record: {
        id: randomBytes(16).toString("base64url"),
        profile,
        name,
        format: extension.format,
        extension: extension.extension,
        size: bytes.length,
        createdAt: Date.now(),
        groupIds
      },
      bytes
    });
  }

  const directory = join(env.DATA_DIR ?? "./data", "uploads");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const written: string[] = [];
  try {
    for (const { record, bytes } of prepared) {
      const destination = join(directory, `${record.id}${record.extension}`);
      const temporary = `${destination}.tmp`;
      try {
        await writeFile(temporary, bytes, { flag: "wx", mode: 0o600 });
        await rename(temporary, destination);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
      written.push(destination);
    }
    accessStore().createUploads(prepared.map(({ record }) => record));
  } catch (error) {
    await Promise.all(written.map((path) => rm(path, { force: true })));
    throw error;
  }
  return json({ uploaded: prepared.map(({ record }) => ({ id: record.id, name: record.name, format: record.format })) }, { status: 201 });
};
