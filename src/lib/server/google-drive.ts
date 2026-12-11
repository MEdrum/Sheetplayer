import { createHash } from "node:crypto";
import type { Score } from "$lib/types";
import { scoreFromDavEntry, sortScores } from "./catalog";

const driveId = /^[a-zA-Z0-9_-]+$/;
const folderMimeType = "application/vnd.google-apps.folder";
const fields = "id,name,mimeType,modifiedTime,size,resourceKey,trashed,capabilities(canDownload)";

export type DriveFile = { id: string; resourceKey?: string };
type DriveLink = DriveFile & { folder: boolean };
type DriveEntry = DriveFile & {
  name: string;
  mimeType: string;
  modifiedTime?: string;
  trashed?: boolean;
  size?: string;
  capabilities?: { canDownload?: boolean };
};

export function googleDriveLink(url: URL): DriveLink | null {
  if (url.hostname !== "drive.google.com") return null;
  const folder = /^\/drive\/(?:u\/\d+\/)?folders\/([\w-]+)\/?$/.exec(url.pathname);
  const file = /^\/file\/d\/([\w-]+)(?:\/(?:view|edit|preview))?\/?$/.exec(url.pathname);
  const id = folder?.[1] ?? file?.[1];
  const resourceKey = url.searchParams.get("resourcekey") ?? undefined;
  if (url.origin !== "https://drive.google.com" || url.username || url.password || !id ||
      (resourceKey !== undefined && !driveId.test(resourceKey))) {
    throw new Error("Enter a valid Google Drive folder or file share URL.");
  }
  return { id, folder: Boolean(folder), resourceKey };
}

async function driveRequest(
  path: string, query: Record<string, string>, apiKey: string, signal: AbortSignal, resource?: DriveFile
): Promise<Response> {
  const url = new URL("https://www.googleapis.com/drive/v3/files" + path);
  url.search = new URLSearchParams(query).toString();
  const headers = new Headers({ "x-goog-api-key": apiKey });
  if (resource?.resourceKey) headers.set("X-Goog-Drive-Resource-Keys", `${resource.id}/${resource.resourceKey}`);
  const response = await fetch(url, { headers, signal, redirect: "error" });
  if (!response.ok) throw new Error(`Google Drive returned HTTP ${response.status}.`);
  return response;
}

export function fetchDriveFile(file: DriveFile, apiKey: string, signal: AbortSignal): Promise<Response> {
  return driveRequest(`/${encodeURIComponent(file.id)}`, { alt: "media", supportsAllDrives: "true" }, apiKey, signal, file);
}

export async function fetchDriveCatalog(link: DriveLink, apiKey: string, timeoutMs: number, sourceId: string): Promise<Score[]> {
  const signal = AbortSignal.timeout(timeoutMs);
  const root: DriveEntry = await (await driveRequest(`/${link.id}`, {
    fields, supportsAllDrives: "true"
  }, apiKey, signal, link)).json();
  if (root.trashed || (root.mimeType === folderMimeType) !== link.folder) {
    throw new Error("The Google Drive share does not match the linked file or folder.");
  }

  const scores = new Map<string, Score>();
  function addScore(entry: DriveEntry, parent: string, resourceKey = entry.resourceKey) {
    if (!driveId.test(entry.id) || !entry.name || entry.capabilities?.canDownload === false ||
        entry.mimeType.startsWith("application/vnd.google-apps.") ||
        (resourceKey && !driveId.test(resourceKey))) return;
    const name = entry.name.replace(/[\/\\\u0000-\u001f\u007f]/g, "_");
    const path = parent + name;
    const size = Number(entry.size);
    const score = scoreFromDavEntry(path, entry.modifiedTime ?? null, Number.isSafeInteger(size) && size >= 0 ? size : null, sourceId);
    if (!score) return;
    score.id = createHash("sha256").update(`${sourceId}\0${entry.id}`).digest("hex").slice(0, 20);
    score.driveFile = { id: entry.id, resourceKey };
    scores.set(entry.id, score);
  }

  if (!link.folder) {
    addScore(root, "", root.resourceKey ?? link.resourceKey);
    return [...scores.values()];
  }

  const folders = [{ id: link.id, resourceKey: root.resourceKey ?? link.resourceKey, path: "" }];
  for (const folder of folders) {
    let pageToken: string | undefined;
    do {
      const result: { files?: DriveEntry[]; nextPageToken?: string; incompleteSearch?: boolean } =
        await (await driveRequest("", {
          q: `'${folder.id}' in parents and trashed = false`,
          fields: `nextPageToken,incompleteSearch,files(${fields})`,
          pageSize: "1000",
          supportsAllDrives: "true",
          includeItemsFromAllDrives: "true",
          ...(pageToken ? { pageToken } : {})
        }, apiKey, signal, folder)).json();
      if (result.incompleteSearch) throw new Error("Google Drive returned an incomplete folder listing.");
      for (const entry of result.files ?? []) {
        if (entry.mimeType === folderMimeType) {
          if (driveId.test(entry.id) && (!entry.resourceKey || driveId.test(entry.resourceKey))) {
            const name = entry.name.replace(/[\/\\\u0000-\u001f\u007f]/g, "_");
            folders.push({ id: entry.id, resourceKey: entry.resourceKey, path: folder.path + name + "/" });
          }
        } else {
          addScore(entry, folder.path);
        }
      }
      pageToken = result.nextPageToken;
    } while (pageToken);
  }
  return sortScores([...scores.values()]);
}
