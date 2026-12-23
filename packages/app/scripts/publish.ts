/**
 * Upload an app build (`packages/app/dist/`) to the app bucket of the site, then clear the CDN cache of the site.
 *
 * Usage: bun packages/app/scripts/publish.ts [--clear <path>] [--dry-run] [--dist <folder>]
 *
 * The static folder `static-<build id>/` goes first, each file only where its key is missing, then the other files,
 * then the pages, so a page never refers to a file that is not stored yet. Objects of earlier builds stay, so a page
 * that a browser or the CDN still holds keeps loading its own static folder. Every object carries the `Cache-Control`
 * of its class. After the upload the publish clears `--clear` (default `/*`, the whole site; `/<site>/*` for one
 * preview site) on the distribution and waits for the clear. `--dry-run` lists the writes and the clear on stdout and
 * sends no request.
 *
 * Environment:
 *   AWS_S3_BUCKET                    the app bucket
 *   AWS_S3_PREFIX                    the key prefix of the site, such as `pangenome.org/`; empty for the bucket root
 *   AWS_CLOUDFRONT_DISTRIBUTION_ID   the distribution that serves the site
 *   AWS_REGION                       the region of the bucket, and the credentials of the AWS SDK's default chain
 *                                    (not for --dry-run)
 */

import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { CloudFrontClient } from "@aws-sdk/client-cloudfront";
import { S3Client } from "@aws-sdk/client-s3";

import { JOBS, buildFiles, clearSite, siteObjects, uploadObjects, uploadSteps } from "./site-upload";

const USAGE = "usage: publish.ts [--clear <path>] [--dry-run] [--dist <folder>]";

const { values } = parseCommandLine();
const dist = resolve(values.dist ?? resolve(import.meta.dir, "../dist"));
const bucket = requireEnv("AWS_S3_BUCKET");
const distribution = requireEnv("AWS_CLOUDFRONT_DISTRIBUTION_ID");
const prefix = process.env["AWS_S3_PREFIX"] ?? "";
if (prefix !== "" && (prefix.startsWith("/") || !prefix.endsWith("/"))) {
  fail(`AWS_S3_PREFIX must be empty or end with "/" and not start with "/": ${JSON.stringify(prefix)}`);
}
const clearPath = values.clear;
if (!clearPath.startsWith("/")) {
  fail(`--clear must start with "/": ${JSON.stringify(clearPath)}`);
}

const files = await buildFiles(dist).catch((error: unknown) => fail(String(error)));
const objects = await siteObjects(dist, files, prefix);
const steps = uploadSteps(objects);

if (values["dry-run"]) {
  for (const object of steps.flat()) {
    const condition = object.cacheClass === "versioned" ? "if-absent" : "always";
    console.log(
      `PUT s3://${bucket}/${object.key}\t${object.body.length}\t${object.contentType}\t${object.cacheControl}\t${condition}`,
    );
  }
  console.log(`CLEAR ${distribution}\t${clearPath}\tthen wait for Completed`);
  console.error(`dry run: ${objects.length} writes for ${files.length} files of ${dist}; no request sent`);
} else {
  const client = new S3Client({ requestHandler: { httpsAgent: { keepAlive: true, maxSockets: JOBS } } });
  const count = await uploadObjects(client, bucket, steps).catch((error: unknown) => fail(String(error)));
  console.error(
    `published ${count.written} objects to s3://${bucket}/${prefix}; ${count.kept} versioned objects were already stored`,
  );
  const id = await clearSite(new CloudFrontClient(), distribution, clearPath).catch((error: unknown) =>
    fail(
      `the files are published, but the clear of ${clearPath} on ${distribution} failed, so the CDN can serve the ` +
        `old pages; run the publish again: ${String(error)}`,
    ),
  );
  console.error(`cleared ${clearPath} on ${distribution} (${id})`);
}

function parseCommandLine() {
  try {
    return parseArgs({
      args: Bun.argv.slice(2),
      options: {
        clear: { type: "string", default: "/*" },
        "dry-run": { type: "boolean", default: false },
        dist: { type: "string" },
      },
      strict: true,
    });
  } catch (error) {
    console.error(`publish: ${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return process.exit(2);
  }
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    fail(`${name} is not set`);
  }
  return value;
}

function fail(message: string): never {
  console.error(`publish: ${message}`);
  process.exit(1);
}
