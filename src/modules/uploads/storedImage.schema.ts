import { Schema } from 'mongoose';

/** A stored image: a brand logo, campaign cover or creator photo. The key is private; clients get signed links. */
export const storedImageSchema = new Schema(
  {
    key: { type: String, required: true },
    name: { type: String, required: true, maxlength: 200 },
    contentType: { type: String, required: true },
  },
  { _id: false },
);
