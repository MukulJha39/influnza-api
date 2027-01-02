# Draft uploads (Milestone 6B)

Creators can upload draft files instead of, or as well as, sharing a link. Files go straight from the browser to storage. They never pass through the API, so large videos don't tie up the API process.

## How an upload works

1. The creator picks a file on the order page. The website calls `POST /orders/{id}/uploads` with the file name, type and size.
2. The API checks the order (the creator's own, and in a state where a draft can be shared), the file type and the size. It stores a `pending` upload record and returns a signed `PUT` URL and the headers to send. The URL is valid for 1 hour.
3. The browser `PUT`s the file to that URL and shows progress.
4. The creator submits the draft with `uploadIds` (and an optional link and note): `POST /orders/{id}/drafts`. The API checks that each file exists in storage with the declared size, attaches the files to the draft and marks the uploads `attached`.
5. Viewing a file calls `GET /orders/{id}/drafts/{draftId}/files/{index}` (or `?download=true`). The API returns a signed `GET` link valid for 15 minutes. Admins use `GET /admin/orders/{id}/drafts/{draftId}/files/{index}`.

Only the brand and creator of the order, and admins, can get file links. Storage keys look like `drafts/{orderId}/{random uuid}.{ext}`; the original file name is only used in the download's `Content-Disposition`.

## Limits

| | |
| --- | --- |
| Videos | MP4, MOV, WebM, up to 500 MB |
| Images | JPG, PNG, WebP, up to 25 MB |
| Files per draft | 5 |
| Upload URL | valid 1 hour |
| Unused uploads | deleted after 24 hours by the worker |
| Download link | valid 15 minutes |
| Rate limit | 60 upload requests per 15 minutes per IP |

The signed `PUT` URL includes the content type and exact size, so S3 rejects a different file.

## Development: local disk

With no `S3_BUCKET` (or `STORAGE_PROVIDER=local`), files are saved under `LOCAL_UPLOAD_DIR` (default `api/uploads/`, ignored by git). The API serves HMAC-signed URLs at `/api/v1/uploads/local/...` for both upload and download, so the website code is the same as with S3. Local storage is refused in production.

## Production: AWS S3

1. **Create a bucket** in the same region as the API (for example `ap-south-1`). Keep **Block all public access** on: every access uses signed URLs.
2. **Create an IAM user (or role) for the API** with only this policy (replace the bucket name):

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["s3:PutObject", "s3:GetObject", "s3:DeleteObject"],
         "Resource": [
           "arn:aws:s3:::YOUR-BUCKET/drafts/*",
           "arn:aws:s3:::YOUR-BUCKET/images/*"
         ]
       }
     ]
   }
   ```

   `drafts/` holds draft files; `images/` holds brand logos, campaign covers and creator photos (`POST /uploads/images`). `HEAD` requests are covered by `s3:GetObject`.
3. **Add a CORS rule** to the bucket (Permissions → Cross-origin resource sharing) so browsers on the website can upload:

   ```json
   [
     {
       "AllowedOrigins": ["https://www.your-website.com"],
       "AllowedMethods": ["PUT", "GET"],
       "AllowedHeaders": ["Content-Type"],
       "ExposeHeaders": ["ETag"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

   Add `http://localhost:3000` too if you test against the real bucket locally.
4. **Set the environment variables** in `api/.env` (or AWS Secrets Manager):

   ```
   S3_BUCKET=your-bucket
   S3_REGION=ap-south-1
   S3_ACCESS_KEY_ID=...
   S3_SECRET_ACCESS_KEY=...
   ```

   `S3_ENDPOINT` is only for S3-compatible services (for example MinIO or Cloudflare R2); it switches to path-style URLs. `STORAGE_PROVIDER` can stay empty: setting `S3_BUCKET` switches to S3. The API refuses to start if S3 is on and any of the four values is missing. Restart the API and the worker after changing them.
5. **Optional lifecycle rule:** the worker already deletes unused uploads after 24 hours. If you want delivered drafts to expire, add a lifecycle rule on the `drafts/` prefix (for example 180 days). Expired files then show an error when someone opens them.

The API signs requests itself (AWS Signature Version 4, `src/integrations/storage/s3Presign.ts`), so there is no AWS SDK dependency. The signer is tested against AWS's published example.

## Worker

The worker's sweep (every 5 minutes) deletes `pending` uploads older than 24 hours from storage and marks them `deleted`. Without the worker running, abandoned uploads stay in the bucket.
