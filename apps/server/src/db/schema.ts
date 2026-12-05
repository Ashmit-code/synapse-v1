import {
  customType,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { PdfAnnotationRect } from '@synapse/shared';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea';
  },
});

export const workspaceRoleEnum = pgEnum('workspace_role', ['owner', 'editor', 'viewer']);
export const versionCheckpointEnum = pgEnum('version_checkpoint_type', [
  'manual',
  'auto',
  'restore',
]);

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: text('email').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const sessions = pgTable('sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  csrfToken: text('csrf_token').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).defaultNow().notNull(),
});

export const workspaces = pgTable('workspaces', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: text('name').notNull(),
  description: text('description').default('').notNull(),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const workspaceMembers = pgTable(
  'workspace_members',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: workspaceRoleEnum('role').notNull().default('viewer'),
    joinedAt: timestamp('joined_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('workspace_members_workspace_user_idx').on(table.workspaceId, table.userId),
  ],
);

export const workspaceInvites = pgTable('workspace_invites', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  code: text('code').notNull().unique(),
  role: workspaceRoleEnum('role').notNull().default('viewer'),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  maxUses: integer('max_uses'),
  useCount: integer('use_count').notNull().default(0),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const documents = pgTable('documents', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  title: text('title').notNull().default('Untitled Document'),
  pageCount: integer('page_count').notNull().default(1),
  yjsSnapshot: bytea('yjs_snapshot'),
  lastCompactedSeq: integer('last_compacted_seq').notNull().default(0),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  updatedBy: uuid('updated_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * DEC-002: Append-only durable Yjs update log.
 * Updates are persisted in a PostgreSQL transaction before emitting `server_persisted`
 * acknowledgements, and periodically compacted into `documents.yjs_snapshot`.
 */
export const yjsUpdates = pgTable(
  'yjs_updates',
  {
    id: serial('id').primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    update: bytea('update').notNull(),
    updateHash: text('update_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('yjs_updates_doc_hash_idx').on(table.documentId, table.updateHash),
    index('yjs_updates_doc_id_idx').on(table.documentId, table.id),
  ],
);

export const whiteboards = pgTable('whiteboards', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: uuid('workspace_id')
    .notNull()
    .references(() => workspaces.id, { onDelete: 'cascade' }),
  title: text('title').notNull().default('Untitled Whiteboard'),
  objectCount: integer('object_count').notNull().default(0),
  yjsSnapshot: bytea('yjs_snapshot'),
  lastCompactedSeq: integer('last_compacted_seq').notNull().default(0),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  updatedBy: uuid('updated_by')
    .notNull()
    .references(() => users.id, { onDelete: 'restrict' }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

/**
 * DEC-002 & DEC-005: Append-only durable Yjs update log for collaborative whiteboards.
 * Updates are persisted in a PostgreSQL transaction before emitting `server_persisted`
 * acknowledgements, and periodically compacted into `whiteboards.yjs_snapshot`.
 */
export const whiteboardYjsUpdates = pgTable(
  'whiteboard_yjs_updates',
  {
    id: serial('id').primaryKey(),
    whiteboardId: uuid('whiteboard_id')
      .notNull()
      .references(() => whiteboards.id, { onDelete: 'cascade' }),
    update: bytea('update').notNull(),
    updateHash: text('update_hash').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('whiteboard_yjs_updates_wb_hash_idx').on(table.whiteboardId, table.updateHash),
    index('whiteboard_yjs_updates_wb_id_idx').on(table.whiteboardId, table.id),
  ],
);

/**
 * DEC-006: Immutable document version snapshots isolated from Phase 6 live-state
 * `yjs_updates` compaction.
 */
export const documentVersions = pgTable(
  'document_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    versionNumber: integer('version_number').notNull(),
    checkpointType: versionCheckpointEnum('checkpoint_type').notNull().default('manual'),
    label: text('label'),
    title: text('title').notNull(),
    pageCount: integer('page_count').notNull().default(1),
    yjsSnapshot: bytea('yjs_snapshot').notNull(),
    snapshotHash: text('snapshot_hash').notNull(),
    restoredFromVersionId: uuid('restored_from_version_id'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('document_versions_doc_num_idx').on(table.documentId, table.versionNumber),
    index('document_versions_doc_created_idx').on(table.documentId, table.createdAt),
  ],
);

/**
 * DEC-006: Immutable whiteboard version snapshots isolated from Phase 6/7 live-state
 * `whiteboard_yjs_updates` compaction.
 */
export const whiteboardVersions = pgTable(
  'whiteboard_versions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    whiteboardId: uuid('whiteboard_id')
      .notNull()
      .references(() => whiteboards.id, { onDelete: 'cascade' }),
    versionNumber: integer('version_number').notNull(),
    checkpointType: versionCheckpointEnum('checkpoint_type').notNull().default('manual'),
    label: text('label'),
    title: text('title').notNull(),
    objectCount: integer('object_count').notNull().default(0),
    yjsSnapshot: bytea('yjs_snapshot').notNull(),
    snapshotHash: text('snapshot_hash').notNull(),
    restoredFromVersionId: uuid('restored_from_version_id'),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('whiteboard_versions_wb_num_idx').on(table.whiteboardId, table.versionNumber),
    index('whiteboard_versions_wb_created_idx').on(table.whiteboardId, table.createdAt),
  ],
);

/**
 * DEC-009: Workspace binary file metadata (PDF, DOCX, MD, TXT, PPTX).
 * Binary payloads are stored via FileStorageAdapter (local disk or S3-compatible).
 */
export const workspaceFiles = pgTable(
  'workspace_files',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    filename: text('filename').notNull(),
    format: text('format').notNull(),
    mimeType: text('mime_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    storageBackend: text('storage_backend').notNull().default('local'),
    storageKey: text('storage_key').notNull(),
    sha256: text('sha256').notNull(),
    uploadedBy: uuid('uploaded_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('workspace_files_ws_created_idx').on(table.workspaceId, table.createdAt)],
);

/**
 * DEC-009: Non-destructive PDF overlay annotations (highlights & sticky-note comments)
 * stored as JSON metadata in PostgreSQL without rewriting the underlying PDF binary.
 */
export const pdfAnnotations = pgTable(
  'pdf_annotations',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    fileId: uuid('file_id')
      .notNull()
      .references(() => workspaceFiles.id, { onDelete: 'cascade' }),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspaces.id, { onDelete: 'cascade' }),
    pageNumber: integer('page_number').notNull(),
    type: text('type').notNull(),
    color: text('color').notNull().default('#890149'),
    rectJson: jsonb('rect_json').$type<PdfAnnotationRect>().notNull(),
    quoteText: text('quote_text'),
    comment: text('comment').notNull().default(''),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('pdf_annotations_file_page_idx').on(table.fileId, table.pageNumber, table.createdAt),
  ],
);
