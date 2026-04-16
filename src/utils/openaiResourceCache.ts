import crypto from "crypto";
import fs from "fs";
import path from "path";

interface CachedResource {
  fileHash: string;
  fileName: string;
  vectorStoreId: string;
  fileIds: string[];
  createdAt: number;
  lastAccessed: number;
}

const CACHE_FILE = path.join(process.cwd(), ".openai-resource-cache.json");

function loadCache(): Record<string, CachedResource> {
  try {
    if (fs.existsSync(CACHE_FILE)) {
      const data = fs.readFileSync(CACHE_FILE, "utf8");
      return JSON.parse(data);
    }
  } catch {}
  return {};
}

function saveCache(cache: Record<string, CachedResource>): void {
  try {
    fs.writeFileSync(CACHE_FILE, JSON.stringify(cache, null, 2));
  } catch {}
}

export function calculateFileHash(buffer: Buffer, fileName: string): string {
  const hash = crypto.createHash("sha256");
  hash.update(buffer);
  hash.update(fileName);
  return hash.digest("hex");
}

export function getCachedResource(
  fileHash: string
): CachedResource | undefined {
  const cache = loadCache();
  const res = cache[fileHash];
  if (res) {
    res.lastAccessed = Date.now();
    cache[fileHash] = res;
    saveCache(cache);
  }
  return res;
}

export function cacheResource(
  fileHash: string,
  fileName: string,
  vectorStoreId: string,
  fileIds: string[]
): void {
  const cache = loadCache();
  cache[fileHash] = {
    fileHash,
    fileName,
    vectorStoreId,
    fileIds,
    createdAt: Date.now(),
    lastAccessed: Date.now(),
  };
  saveCache(cache);
}
