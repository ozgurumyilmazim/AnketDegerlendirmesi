# Upload Service

Small Express service for the media library used by `frontend/admin/settings-media.html` and the psychologist editor.

## Responsibilities

- Accept authenticated multipart uploads (`POST /upload`).
- Store files on disk under `UPLOAD_DIR/YYYY/MM/<uuid>.<ext>`.
- Store metadata in `public.files` (see `database/14_files.sql`).
- List (`GET /files`) and delete (`DELETE /files/:id`) uploaded files.

Only JWTs with `role_name` `admin` or `psychologist` (the claims produced by `api.login`) are accepted. The service validates the same `JWT_SECRET` used by PostgREST.

Allowed file types: `image/jpeg` (`image/jpg`), `image/png`, `image/webp`, `image/gif`, `application/pdf`.

nginx proxies the service as `/api/upload`, `/api/uploads`, and `/api/uploads/<id>`, and serves uploaded files statically from `/uploads/`.

## Environment

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | `3099` | HTTP port |
| `PGRST_DB_URI` | — | PostgreSQL connection string (uses the same DB user as the other services) |
| `JWT_SECRET` | — | Must match the PostgREST JWT secret |
| `UPLOAD_DIR` | `/uploads` | Root directory for uploaded files |
| `MAX_IMAGE_BYTES` | `10485760` | Maximum image size (10 MB) |
| `MAX_PDF_BYTES` | `20971520` | Maximum PDF size (20 MB) |

## Local build

```bash
docker compose build upload_service
docker compose up -d upload_service nginx
```

Uploaded files are stored in the `./uploads` directory on the host and served read-only by nginx. Database backups do not include this directory, so include `./uploads` in any server-level backup plan.
