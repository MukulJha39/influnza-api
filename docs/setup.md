# Sprint 1 Setup

## Dependencies

- MongoDB is used for application records.
- Background jobs run in a separate worker process (`npm run worker:dev`). Their schedule and locks are stored in MongoDB; no Redis or other queue server is needed.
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

The health endpoint reports `healthy` when MongoDB is connected and the worker has run its 5-minute orders sweep within the last 15 minutes. If the worker is not running it reports `degraded` (still 200, since the API works). If MongoDB is down it returns `503`.

## Background jobs

`src/jobs/scheduler.ts` is a small MongoDB-backed scheduler. Each job has a document in the `jobLocks` collection that holds its next run time, a lock and the last result or error.

| Job | Every | What it does |
| --- | --- | --- |
| `orders-sweep` | 5 min | Order deadlines and auto-approval, refund retries, reminders, notification retries, deleting unused uploads |
| `instagram-sync` | 1 hour | Marks expired Instagram tokens and syncs connections that are due |

- Each worker checks every 30 seconds and claims a due job with one atomic update, so several workers can run at once and each job still runs once per interval.
- A claim lasts 15 minutes (orders) or 60 minutes (Instagram). If a worker crashes mid-run, another takes the job over once the claim lapses. Jobs are safe to run twice.
- A failed run is recorded in `lastError` and retried sooner: after 1 minute (orders) or 10 minutes (Instagram).
- To see when jobs last ran: `db.jobLocks.find()`. To run a job right away, set its `nextRunAt` to a past date.
