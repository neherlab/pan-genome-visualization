/**
 * Routing and headers of the deployed app host, which the local app host copies and the app publish follows: the
 * viewer-request CloudFront Function of the infrastructure's site module serves `index.html` for every path whose last
 * segment has no `.`, and every object carries the `Cache-Control` of its class.
 */

/** Content-Security-Policy of the header profile `site` of the host table (tofu/org-pangenome/site/site.json). */
export const SITE_CSP =
  "default-src 'self' *.pangenome.org; " +
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' *.pangenome.org plausible.io maxcdn.bootstrapcdn.com; " +
  "style-src 'self' 'unsafe-inline' maxcdn.bootstrapcdn.com fonts.googleapis.com; " +
  "font-src 'self' maxcdn.bootstrapcdn.com fonts.googleapis.com fonts.gstatic.com; " +
  "img-src 'self' data:; " +
  "connect-src *; " +
  "frame-src 'self' player.vimeo.com";

/** The folder of one build, `static-<build id>/`: file names inside carry content hashes. */
export const STATIC_FOLDER_PATTERN = /^static-[0-9a-f]{12}$/;

/**
 * Class of a file in the caching contract of the site: a versioned file never gets other bytes under its path, a
 * stable file can.
 */
export type CacheClass = "versioned" | "stable";

/**
 * `Cache-Control` stored with each class: browsers and the CDN keep versioned files for a year; browsers ask for a
 * stable file on each use, and the CDN keeps it until the cache clear after the next publish.
 */
export const CACHE_CONTROL: Readonly<Record<CacheClass, string>> = {
  versioned: "public, max-age=31536000, immutable",
  stable: "public, max-age=0, must-revalidate, s-maxage=31536000",
};

/**
 * Return the class of a file of `dist/`, by its path relative to `dist/`: the static folder of a build is versioned,
 * because its name is a hash of the build inputs and its file names carry content hashes; every other file (pages,
 * images, fonts, the files at the top) is stable.
 */
export function cacheClass(path: string): CacheClass {
  const [top] = path.split("/");
  return path.includes("/") && top !== undefined && STATIC_FOLDER_PATTERN.test(top) ? "versioned" : "stable";
}

/** Return the `Cache-Control` that viewers get for a stored value: the CDN removes `s-maxage`. */
export function viewerCacheControl(stored: string): string {
  return stored
    .split(",")
    .map((directive) => directive.trim())
    .filter((directive) => !directive.toLowerCase().startsWith("s-maxage"))
    .join(", ");
}

/** Return whether the app host serves `index.html` for a path: the last segment of a page path has no `.`. */
export function isPagePath(path: string): boolean {
  const segments = path.split("/");
  const last = segments.at(-1) ?? "";
  return !last.includes(".");
}
