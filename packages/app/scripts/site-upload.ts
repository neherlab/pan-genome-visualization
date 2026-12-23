/**
 * The objects of an app build (`dist/`) in the app bucket, their upload, and the clear of the CDN cache. Each file goes
 * to `<prefix><path>` with its content type and the `Cache-Control` of its class, uncompressed: the CDN compresses it
 * for each request.
 */

import { join } from "node:path";

import {
  CreateInvalidationCommand,
  type CloudFrontClient,
  waitUntilInvalidationCompleted,
} from "@aws-sdk/client-cloudfront";
import { PutObjectCommand, type S3Client, S3ServiceException } from "@aws-sdk/client-s3";
import { CACHE_CONTROL, type CacheClass, cacheClass } from "@panx/local-server/app-site";

import { mapLimited } from "./concurrency";

/** Requests at once of an upload. */
export const JOBS = 32;

/** The longest wait for a clear, in seconds. */
const CLEAR_WAIT_SECONDS = 600;

/** One object of the upload. */
export interface SiteObject {
  /** Path of the build file that the object holds, relative to `dist/`. */
  readonly file: string;
  readonly key: string;
  readonly body: Uint8Array;
  readonly contentType: string;
  readonly cacheClass: CacheClass;
  readonly cacheControl: string;
}

/** Count of the objects of an upload: written, and versioned objects that the bucket already held. */
export interface UploadCount {
  readonly written: number;
  readonly kept: number;
}

/** Return the files of a build, sorted; fail when the folder holds no build. */
export async function buildFiles(dist: string): Promise<string[]> {
  const files = (await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: dist, dot: true }))).toSorted();
  if (!files.includes("index.html")) {
    throw new Error(`${dist} holds no build (no index.html): run \`just build\` first`);
  }
  return files;
}

/** Return the objects of the build files, one per file. */
export async function siteObjects(dist: string, files: readonly string[], prefix: string): Promise<SiteObject[]> {
  return mapLimited(files, JOBS, async (file) => {
    const blob = Bun.file(join(dist, file));
    const kind = cacheClass(file);
    return {
      file,
      key: `${prefix}${file}`,
      body: await blob.bytes(),
      contentType: blob.type,
      cacheClass: kind,
      cacheControl: CACHE_CONTROL[kind],
    };
  });
}

/**
 * Split the objects into the steps of an upload: the versioned static folder of the build, then the other files, then
 * the pages, so that a page never refers to a file that is not stored yet.
 */
export function uploadSteps(objects: readonly SiteObject[]): SiteObject[][] {
  const isVersioned = (object: SiteObject) => object.cacheClass === "versioned";
  const isPage = (object: SiteObject) => object.file.endsWith(".html");
  return [
    objects.filter(isVersioned),
    objects.filter((object) => !isVersioned(object) && !isPage(object)),
    objects.filter((object) => !isVersioned(object) && isPage(object)),
  ];
}

/**
 * Upload the objects to a bucket, step by step. A versioned object is written only when its key is missing
 * (`If-None-Match: *`): an existing key holds the same bytes, because the folder name hashes the build inputs and the
 * file names hash their contents, and a rewrite would change the object under the caches that hold it.
 */
export async function uploadObjects(
  client: S3Client,
  bucket: string,
  steps: readonly SiteObject[][],
): Promise<UploadCount> {
  let written = 0;
  let kept = 0;
  for (const step of steps) {
    // Each step starts after the step before it has finished.
    // oxlint-disable-next-line no-await-in-loop
    await mapLimited(step, JOBS, async (object) => {
      const writeOnce = object.cacheClass === "versioned";
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: object.key,
            Body: object.body,
            ContentType: object.contentType,
            CacheControl: object.cacheControl,
            ...(writeOnce ? { IfNoneMatch: "*" } : {}),
          }),
        );
        written += 1;
      } catch (error) {
        if (writeOnce && error instanceof S3ServiceException && error.$metadata.httpStatusCode === 412) {
          kept += 1;
          return;
        }
        throw new Error(`upload of s3://${bucket}/${object.key} failed: ${String(error)}`, { cause: error });
      }
    });
  }
  return { written, kept };
}

/**
 * Clear a path pattern of a distribution from the CDN cache and wait until the clear has completed; return the id of
 * the clear. A clear that fails or does not complete in time throws, so the publish fails.
 */
export async function clearSite(client: CloudFrontClient, distribution: string, path: string): Promise<string> {
  const { Invalidation } = await client.send(
    new CreateInvalidationCommand({
      DistributionId: distribution,
      InvalidationBatch: {
        // A new reference per call, so that a rerun clears again instead of returning the earlier clear.
        CallerReference: crypto.randomUUID(),
        Paths: { Quantity: 1, Items: [path] },
      },
    }),
  );
  const id = Invalidation?.Id;
  if (id === undefined) {
    throw new Error(`the clear of ${path} on the distribution ${distribution} returned no id`);
  }
  await waitUntilInvalidationCompleted(
    { client, maxWaitTime: CLEAR_WAIT_SECONDS },
    { DistributionId: distribution, Id: id },
  );
  return id;
}
