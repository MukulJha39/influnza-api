# Sprint 1 Setup

## Dependencies

- MongoDB is used for application records.
- Redis is used by BullMQ.
- The API exposes versioned routes under `/api/v1`.
- Opening the API root (`/`) shows a simple home page.
- Every endpoint is described in `docs/api-reference.md`. The API does not serve its docs.
- The Next.js and React clients consume `/api/v1/health`.

## Ports

| Application | Default port |
| --- | --- |
| Express API | 4000 |
| Next.js website | 3000 |
| Vite admin portal | 5173 |

## Health behavior

The health endpoint reports `healthy` only when MongoDB and Redis are reachable. Before local dependencies are started, it reports `degraded` or `503`.
