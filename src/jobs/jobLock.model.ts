import { Schema, model } from 'mongoose';

/**
 * One document per scheduled job (the job's name is the _id). It is both the
 * lock that stops two workers running the same job at once and the job's
 * schedule and last result.
 */
const jobLockSchema = new Schema(
  {
    _id: { type: String, required: true },
    /** The job may be claimed once this time has passed */
    nextRunAt: { type: Date, required: true },
    /** Claimed until this time; a crashed worker's claim lapses on its own */
    lockedUntil: { type: Date, required: true },
    lockedBy: { type: String },
    lastStartedAt: { type: Date },
    lastFinishedAt: { type: Date },
    /** Last successful run */
    lastSucceededAt: { type: Date },
    lastDurationMs: { type: Number },
    lastResult: { type: Schema.Types.Mixed },
    lastError: { type: String },
  },
  { versionKey: false, minimize: false },
);

export const JobLockModel = model('JobLock', jobLockSchema, 'jobLocks');
