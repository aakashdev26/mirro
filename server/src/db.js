import mongoose from 'mongoose';
import { config } from './config.js';

const { Schema, Types } = mongoose;
const id = Schema.Types.ObjectId;

const UserSchema = new Schema({
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  name: { type: String, required: true, trim: true },
  passwordHash: String,
  color: String,
  isBot: { type: Boolean, default: false },
}, { timestamps: true });

const WorkspaceSchema = new Schema({
  name: { type: String, required: true },
  ownerId: { type: id, ref: 'User', required: true },
  members: [{ _id: false, userId: { type: id, ref: 'User' }, role: { type: String, enum: ['owner', 'member'], default: 'member' } }],
}, { timestamps: true });
WorkspaceSchema.index({ 'members.userId': 1 });

const BoardSchema = new Schema({
  workspaceId: { type: id, ref: 'Workspace', required: true, index: true },
  title: { type: String, default: 'Untitled board' },
  createdBy: { type: id, ref: 'User' },
  // Explicit board roles. Workspace members without an entry get `defaultRole`.
  members: [{ _id: false, userId: { type: id, ref: 'User' }, role: { type: String, enum: ['owner', 'editor', 'commenter', 'viewer'] } }],
  defaultRole: { type: String, enum: ['editor', 'commenter', 'viewer', 'none'], default: 'editor' },
}, { timestamps: true });
BoardSchema.index({ 'members.userId': 1 });

const ShareLinkSchema = new Schema({
  token: { type: String, unique: true },
  boardId: { type: id, ref: 'Board', index: true },
  role: { type: String, enum: ['editor', 'commenter', 'viewer'] },
  createdBy: { type: id, ref: 'User' },
  revoked: { type: Boolean, default: false },
}, { timestamps: true });

// --- CRDT persistence -------------------------------------------------------
// Incremental updates: append-only log of (batched) Yjs updates.
const DocUpdateSchema = new Schema({
  boardId: { type: String, required: true },
  update: { type: Buffer, required: true },
  by: String, // instance that wrote it
}, { timestamps: { createdAt: true, updatedAt: false }, versionKey: false });
DocUpdateSchema.index({ boardId: 1, _id: 1 });

// Snapshot: the merged state of everything compacted so far.
const DocSnapshotSchema = new Schema({
  boardId: { type: String, required: true, unique: true },
  state: { type: Buffer, required: true },
  version: { type: Number, default: 0 }, // optimistic concurrency for compaction
  objectCount: Number,
}, { timestamps: true });

// Named / automatic versions for history + restore.
const VersionSchema = new Schema({
  boardId: { type: String, required: true, index: true },
  name: String,
  auto: { type: Boolean, default: false },
  state: Buffer,
  objectCount: Number,
  createdBy: { type: id, ref: 'User' },
  createdByName: String,
}, { timestamps: true });

const CommentSchema = new Schema({
  boardId: { type: id, ref: 'Board', required: true, index: true },
  objectId: { type: String, default: null },
  parentId: { type: id, ref: 'Comment', default: null },
  authorId: { type: id, ref: 'User' },
  authorName: String,
  text: { type: String, required: true, maxlength: 5000 },
  mentions: [{ type: id, ref: 'User' }],
  resolved: { type: Boolean, default: false },
  ai: { type: Boolean, default: false },
}, { timestamps: true });

const NotificationSchema = new Schema({
  userId: { type: id, ref: 'User', required: true, index: true },
  boardId: { type: id, ref: 'Board' },
  boardTitle: String,
  commentId: { type: id, ref: 'Comment' },
  objectId: String,
  type: { type: String, enum: ['mention', 'reply', 'ai'] },
  actorName: String,
  text: String,
  read: { type: Boolean, default: false },
}, { timestamps: true });
NotificationSchema.index({ userId: 1, createdAt: -1 });

export const User = mongoose.model('User', UserSchema);
export const Workspace = mongoose.model('Workspace', WorkspaceSchema);
export const Board = mongoose.model('Board', BoardSchema);
export const ShareLink = mongoose.model('ShareLink', ShareLinkSchema);
export const DocUpdate = mongoose.model('DocUpdate', DocUpdateSchema);
export const DocSnapshot = mongoose.model('DocSnapshot', DocSnapshotSchema);
export const Version = mongoose.model('Version', VersionSchema);
export const Comment = mongoose.model('Comment', CommentSchema);
export const Notification = mongoose.model('Notification', NotificationSchema);

export const isObjectId = (v) => Types.ObjectId.isValid(v) && String(new Types.ObjectId(v)) === String(v);

let connected;
export function connectMongo(url = config.mongoUrl) {
  if (!connected) {
    mongoose.set('strictQuery', true);
    connected = mongoose.connect(url, { maxPoolSize: 50, serverSelectionTimeoutMS: 10000 }).then(async () => {
      await Promise.all([User, Workspace, Board, ShareLink, DocUpdate, DocSnapshot, Version, Comment, Notification].map((m) => m.init()));
      return mongoose;
    });
  }
  return connected;
}
