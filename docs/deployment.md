# Deployment

panX runs on two hosts, both CloudFront distributions of the lab's site module in the AWS account `org-pangenome`:

- **App host** `pangenome.org`: the static build of `packages/app`, in the app bucket under the key prefix `pangenome.org/`. The edge serves `index.html` for every path whose last segment has no `.`, and compresses the files itself with Brotli or gzip, by the `Accept-Encoding` of the request
- **Data host** `data.pangenome.org`: the releases of the data format ([data-format.md](data-format.md)), in the data bucket. The data repository `neherlab/pan-genome-analysis` builds and publishes them; [Publication of a release](data-format.md#publication-of-a-release) gives its steps

The app reads its data host from `VITE_DATA_URL` at build time and finds the releases and datasets in the index files, so new data needs no app rebuild.

## App publish

`just publish` (`packages/app/scripts/publish.ts`) uploads the build of `packages/app/dist/` to the app bucket, then clears the CDN cache of the site. Each file belongs to one class of the caching contract, by `cacheClass` in `packages/local-server/src/app-site.ts`, which the local app host also follows:

| Class     | Files                                                                                   | `Cache-Control`                                         |
| --------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| versioned | the static folder `static-<build id>/`, whose name and file names carry hashes          | `public, max-age=31536000, immutable`                   |
| stable    | every other file: the pages `index.html` and `404.html`, `images/`, `fonts/`, top files | `public, max-age=0, must-revalidate, s-maxage=31536000` |

Browsers keep a versioned file for a year and ask for a stable file on each use; the CDN keeps both until a clear, and removes `s-maxage` from its answers to viewers. The publish runs in this order, each step after the step before it has finished, so a page never refers to a file that is not stored yet:

1. the static folder, each file only where its key is missing (`If-None-Match: *`): an existing key holds the same bytes, because the folder name is a hash of the build inputs
2. the other stable files
3. the pages
4. the clear of `--clear` (default `/*`) on the distribution, and a wait until the clear has completed; a failed clear fails the publish

- **No compressed copies**: each file is stored once, uncompressed. CloudFront compresses files of 1,000 to 10,000,000 bytes of the text, script, style, SVG, and font types on its own ([Serve compressed files](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/ServingCompressedFiles.html)); the build has no larger file of these types
- **Earlier builds stay**: the script deletes no object, so a page that a browser still holds keeps loading its own static folder
- **Refusals**: the script stops when `dist/` has no `index.html`, when `AWS_S3_PREFIX` starts with `/` or does not end with `/`, or when `--clear` does not start with `/`

Environment:

| Variable                         | Value                                                                           |
| -------------------------------- | ------------------------------------------------------------------------------- |
| `AWS_S3_BUCKET`                  | the app bucket                                                                  |
| `AWS_S3_PREFIX`                  | the key prefix of the site, such as `pangenome.org/`; empty for the bucket root |
| `AWS_CLOUDFRONT_DISTRIBUTION_ID` | the distribution that serves the site                                           |
| `AWS_REGION`                     | the region of the bucket; with the credentials of the AWS SDK's default chain   |

`just publish --dry-run` prints each write to stdout (key, size, content type, `Cache-Control`, `if-absent` or `always`), in upload order, then the clear, and sends no request, so it needs no credentials:

```bash
VITE_DATA_URL=https://data.pangenome.org dev/docker/run just build
AWS_S3_BUCKET=<app bucket> AWS_S3_PREFIX=pangenome.org/ AWS_CLOUDFRONT_DISTRIBUTION_ID=<distribution> dev/docker/run just publish --dry-run
```

## Workflows

Each deploy job gets the credentials of its deploy role with its OIDC token (`id-token: write`) through `aws-actions/configure-aws-credentials`; the repository holds no AWS keys. Each job checks its repository secrets before the build, and before its first write that its commit is still the head of its branch or pull request, because a concurrency group starts waiting jobs in no fixed order; one deploy per group runs at a time and always finishes.

- **`ci.yml`**: `just check` on every push and pull request
- **`deploy.yml`**: each push to `master` runs `just check`, builds with `VITE_DATA_URL=https://data.pangenome.org` and `VITE_PLAUSIBLE_DOMAIN=pangenome.org`, publishes to `pangenome.org/`, and clears `/*`
- **`previews.yml`**: each push to another branch publishes the sites `commit-<first 7 digits of the SHA>` and `branch-<branch name in lowercase, with each run of other characters than a-z and 0-9 as one ->`, and each pull request from a branch of this repository the site `pr-<number>`, at `https://<site>.previews.pangenome.org`; each site goes to `previews.pangenome.org/<site>/` and clears only `/<site>/*`. The previews read the production data and carry no analytics

## Repository secrets

A repository administrator sets these secrets (Settings, Secrets and variables, Actions) from the infrastructure of the hosts; no workflow changes them:

| Secret                                              | Value                                          |
| --------------------------------------------------- | ---------------------------------------------- |
| `PANGENOME_SITE_AWS_ROLE_ARN`                       | the ARN of the deploy role of `pangenome.org`  |
| `PANGENOME_SITE_AWS_REGION`                         | the region of the app bucket                   |
| `PANGENOME_SITE_AWS_S3_BUCKET`                      | the app bucket                                 |
| `PANGENOME_SITE_AWS_CLOUDFRONT_DISTRIBUTION_ID`     | the distribution of `pangenome.org`            |
| `PANGENOME_PREVIEWS_AWS_ROLE_ARN`                   | the ARN of the deploy role of the previews     |
| `PANGENOME_PREVIEWS_AWS_REGION`                     | the region of the preview bucket               |
| `PANGENOME_PREVIEWS_AWS_S3_BUCKET`                  | the preview bucket                             |
| `PANGENOME_PREVIEWS_AWS_CLOUDFRONT_DISTRIBUTION_ID` | the distribution of `*.previews.pangenome.org` |

The deploy roles trust the immutable OIDC subject claims of the repository (Settings, Actions, OIDC), such as `repo:neherlab@<owner id>/pan-genome-visualization@<repository id>:ref:refs/heads/master`, so the jobs use no GitHub environment.
