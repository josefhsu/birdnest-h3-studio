import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
export const jobs=sqliteTable('songyin_jobs',{id:text('id').primaryKey(),owner:text('owner').notNull(),kind:text('kind').notNull(),prompt:text('prompt').notNull(),manifest:text('manifest').notNull(),state:text('state').notNull().default('draft'),result:text('result'),createdAt:integer('created_at').notNull(),updatedAt:integer('updated_at').notNull()});
export const sessions=sqliteTable('songyin_sessions',{owner:text('owner').primaryKey(),requestId:text('request_id').notNull(),gpu:text('gpu').notNull(),endpoint:text('endpoint'),kernel:text('kernel'),phase:text('phase').notNull().default('idle'),settings:text('settings').notNull(),createdAt:integer('created_at').notNull(),lastActivity:integer('last_activity').notNull(),message:text('message')});

export const colabAuth=sqliteTable('songyin_colab_auth',{owner:text('owner').primaryKey(),credentials:text('credentials'),pending:text('pending'),email:text('email'),updatedAt:integer('updated_at').notNull()});
export const colabRuntime=sqliteTable('songyin_colab_runtime',{owner:text('owner').primaryKey(),nbh:text('nbh').notNull(),gpu:text('gpu').notNull(),phase:text('phase').notNull(),data:text('data').notNull(),settings:text('settings').notNull(),leaseUntil:integer('lease_until').notNull().default(0),updatedAt:integer('updated_at').notNull()});
export const creatorNetwork=sqliteTable('songyin_creator_network',{
  browser:text('browser').primaryKey().notNull(),
  primaryNetwork:text('primary_network').notNull(),
});

export const scriptLabEntries = sqliteTable('songyin_script_lab_entries', {
  id: text('id').primaryKey().notNull(),
  draft: text('draft').notNull(),
  published: text('published'),
  revision: integer('revision').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const gpuSchedule = sqliteTable('songyin_gpu_schedule', {
  id: integer('id').primaryKey(),
  owner: text('owner').notNull(),
  enabled: integer('enabled').notNull(),
  startTime: text('start_time').notNull(),
  stopTime: text('stop_time').notNull(),
  settings: text('settings').notNull(),
  nextStart: integer('next_start').notNull(),
  nextStop: integer('next_stop').notNull(),
  operation: text('operation'),
  occurrence: integer('occurrence'),
  target: text('target'),
  leaseUntil: integer('lease_until').notNull().default(0),
  retryAt: integer('retry_at').notNull().default(0),
  failures: integer('failures').notNull().default(0),
  lastAction: text('last_action'),
  lastRunAt: integer('last_run_at'),
  lastMessage: text('last_message').notNull().default(''),
});

export const gpuClock = sqliteTable('songyin_gpu_clock', {
  id: integer('id').primaryKey(),
  owner: text('owner'),
  pendingNonce: text('pending_nonce'),
  activeHash: text('active_hash'),
  googleLastSeenAt: integer('google_last_seen_at'),
  githubLastSeenAt: integer('github_last_seen_at'),
});
