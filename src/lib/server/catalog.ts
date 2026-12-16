import { createHash } from "node:crypto";
import { XMLParser } from "fast-xml-parser";
import type { Score, ScoreFormat } from "$lib/types";
import { sortScores } from "../sort-scores";

export { sortScores };

const formats: Record<string, ScoreFormat> = {
  ".musicxml": "musicxml",
  ".xml": "musicxml",
  ".mxml": "musicxml",
  ".mxl": "mxl",
  ".mscz": "mscz",
  ".mid": "midi",
  ".midi": "midi"
};

export const audioOptionId = (path: string) => createHash("sha256").update(path).digest("hex").slice(0, 24);

export const audioExtension = /\.(?:mp3|wav|ogg|m4a|flac)$/i;
const voiceNames: Record<string, string> = {
  sopran: "soprano", soprano: "soprano", mezzo: "mezzo",
  alt: "alto", alto: "alto", tenor: "tenor", bass: "bass"
};

export type AudioMap = Record<string, Record<string, string>>;
export interface CatalogSource {
  id: string;
  name: string;
  url: string;
  groups: { id: string; name: string }[];
  mapping: AudioMap;
}

export function catalogSources(
  legacyShareUrl: string | undefined,
  managedShares: { id: string; name: string; url: string; groups: { id: string; name: string }[] }[],
  mapping: AudioMap,
  groupAccessEnabled: boolean
): CatalogSource[] {
  if (groupAccessEnabled || managedShares.length) {
    return managedShares.filter((share) => share.groups.length > 0).map((share) => ({
      ...share,
      mapping: share.url === legacyShareUrl ? mapping : {}
    }));
  }
  return legacyShareUrl ? [{
    id: "legacy-public", name: "Public Nextcloud share", url: legacyShareUrl, groups: [], mapping
  }] : [];
}

interface DavPropertyStatus {
  status?: string;
  prop?: {
    resourcetype?: { collection?: unknown };
    getlastmodified?: string;
    creationdate?: string;
    getcontentlength?: string | number;
    getetag?: string;
  };
}

export function companionPdfKey(path: string) {
  const directoryEnd = path.lastIndexOf("/") + 1;
  return path.slice(0, directoryEnd) + path.slice(directoryEnd).replace(/\.[^.]+$/, "").toLowerCase();
}

export function scoreFromDavEntry(path: string, modifiedAt: string | null, size: number | null, sourceId?: string): Score | null {
  const name = path.split("/").at(-1) ?? "";
  const format = formats[name.slice(name.lastIndexOf(".")).toLowerCase()];
  if (!format) return null;
  return {
    id: createHash("sha256").update(sourceId ? `${sourceId}\0${path}` : path).digest("hex").slice(0, 20),
    name,
    path,
    format,
    modifiedAt,
    size,
    ready: format !== "mscz",
    ...(sourceId ? { sourceId } : {})
  };
}

function pathSegments(path: string): string[] {
  const segments = path.split("/").filter(Boolean);
  if (segments.some((part) => part === "." || part === ".." || /[\\\u0000-\u001f]/.test(part))) {
    throw new Error("Invalid Nextcloud folder or file path.");
  }
  return segments;
}

export function webDavUrl(shareUrl: string): URL {
  const url = new URL(shareUrl);
  if (!(url.protocol === "https:" || url.protocol === "http:")) throw new Error("The share URL must use HTTP or HTTPS.");
  const match = url.pathname.match(/^(.*)\/s\/([^/]+)\/?$/i);
  if (!match) throw new Error("The share URL must end in /s/<token>.");
  const folder = pathSegments(url.searchParams.get("dir") ?? "").map(encodeURIComponent);
  url.pathname = [match[1], "public.php", "dav", "files", match[2], ...folder].join("/");
  url.search = "";
  url.hash = "";
  return url;
}

/** Keeps the share token and installation prefix out of browser-facing paths. */
export function catalogRelativePath(root: URL | null, path: string): string {
  const prefix = root && decodeURIComponent(root.pathname) + "/";
  return prefix && path.startsWith(prefix) ? path.slice(prefix.length) : path.split("/").at(-1) ?? "";
}

/** Builds a fetch URL for a decoded path within the configured share. */
export function davFileUrl(share: string, path: string): URL {
  const url = webDavUrl(share);
  if (!path.startsWith(decodeURIComponent(url.pathname) + "/")) {
    throw new Error("The file is outside the configured Nextcloud folder.");
  }
  url.pathname = "/" + pathSegments(path).map(encodeURIComponent).join("/");
  return url;
}

function relativePath(href: unknown, root?: URL): string | null {
  if (typeof href !== "string") return null;
  try {
    const url = new URL(href, root ?? "https://example.invalid");
    if (root && url.origin !== root.origin) return null;
    const path = decodeURIComponent(url.pathname);
    pathSegments(path);
    if (root && !path.startsWith(decodeURIComponent(root.pathname) + "/")) return null;
    return path;
  } catch {
    return null;
  }
}

function teachMeTracks(score: Score, paths: Set<string>): Record<string, string> {
  const directory = score.path.slice(0, score.path.lastIndexOf("/") + 1);
  const title = score.name.replace(/\.[^.]+$/, "").toLowerCase();
  const matches = new Map<string, string[]>();
  for (const path of paths) {
    if (!path.startsWith(directory) || !audioExtension.test(path)) continue;
    const [folder, filename, nested] = path.slice(directory.length).split("/");
    if (nested !== undefined || !/^teach\s*mes?$/i.test(folder) || !filename) continue;
    const stem = filename.toLowerCase().replace(/(?:\.(?:mp3|wav|ogg|m4a|flac))+$/i, "");
    if (!stem.startsWith(title)) continue;
    const voice = voiceNames[stem.slice(title.length).trim().replace(/^[-–—_]\s*/, "")];
    if (voice) matches.set(voice, [...(matches.get(voice) ?? []), path]);
  }
  return Object.fromEntries([...matches].filter(([, files]) => files.length === 1).map(([voice, [file]]) => [voice, file]));
}

export function parseDavResponse(xml: string, root?: URL, mapping: AudioMap = {}, sourceId?: string): Score[] {
  const parsed = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    processEntities: false
  }).parse(xml);
  const multistatus = parsed.multistatus;
  if (multistatus === undefined) throw new Error("Nextcloud did not return WebDAV metadata.");
  const responses = multistatus?.response ?? [];
  const entries = Array.isArray(responses) ? responses : [responses];
  const files = new Set<string>();
  const metadata = new Map<string, NonNullable<Score["shareFiles"]>[string]>();
  const scores = new Map<string, Score>();
  for (const entry of entries) {
    const path = relativePath(entry.href, root);
    if (!path || path.endsWith("/")) continue;
    const propstats: (DavPropertyStatus | undefined)[] = Array.isArray(entry.propstat) ? entry.propstat : [entry.propstat];
    const prop = propstats.find((item) => item?.prop && (!item.status || /\s200\s/.test(item.status)))?.prop;
    if (prop?.resourcetype?.collection !== undefined || (entry.propstat && !prop)) continue;
    files.add(path);
    const modified = prop?.getlastmodified;
    const created = prop?.creationdate;
    const date = (value: unknown) => typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;
    const timestamp = date(modified) ?? date(created);
    const length = Number(prop?.getcontentlength);
    const size = Number.isSafeInteger(length) && length >= 0 ? length : null;
    metadata.set(path, { modified: date(modified), created: date(created), size,
      etag: typeof prop?.getetag === "string" ? prop.getetag : undefined });
    const score = scoreFromDavEntry(path, timestamp, size, sourceId);
    if (score) scores.set(path, score);
  }
  const pdfs = new Map([...files].filter((path) => /\.pdf$/i.test(path)).map((path) => [companionPdfKey(path), path]));
  const audioFiles = [...files].filter((path) => audioExtension.test(path)).sort();
  return sortScores([...scores.values()].map((score) => {
    const audioTracks = teachMeTracks(score, files);
    if (root) {
      const prefix = decodeURIComponent(root.pathname) + "/";
      const overrides = mapping[score.path.slice(prefix.length)];
      for (const [voice, relative] of Object.entries(overrides ?? {})) {
        const path = prefix + relative;
        if (/^[a-z0-9-]+$/.test(voice) && typeof relative === "string" && audioExtension.test(path) && files.has(path)) {
          audioTracks[voice] = path;
        }
      }
    }
    const directory = score.path.slice(0, score.path.lastIndexOf("/") + 1);
    const paths = new Set([...audioFiles.filter((path) => path.startsWith(directory)), ...Object.values(audioTracks)]);
    const audioOptions = [...paths].map((path) => ({
      name: path.startsWith(directory) ? path.slice(directory.length) : path.split("/").at(-1) ?? "", url: path
    }));
    const pdf = pdfs.get(companionPdfKey(score.path));
    const shareFiles = Object.fromEntries([score.path, ...paths, ...(pdf ? [pdf] : [])]
      .map((path) => [path, metadata.get(path)!]));
    return { ...score, shareFiles, audioTracks, audioOptions, ...(pdf ? { pdfSource: { path: pdf } } : {}) };
  }));
}

export async function fetchCatalog(shareUrl: string, timeoutMs: number, mapping?: AudioMap, sourceId?: string): Promise<Score[]> {
  const url = webDavUrl(shareUrl);
  const response = await fetch(url, {
    method: "PROPFIND",
    headers: { depth: "infinity", "content-type": "application/xml" },
    body: '<?xml version="1.0"?><propfind xmlns="DAV:"><prop><resourcetype/><getlastmodified/><creationdate/><getcontentlength/><getetag/></prop></propfind>',
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`Nextcloud returned HTTP ${response.status}.`);
  return parseDavResponse(await response.text(), url, mapping, sourceId)
    .map((score) => ({ ...score, sourceId: sourceId ?? "legacy-public", shareUrl }));
}
