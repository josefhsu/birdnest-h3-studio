CREATE TABLE `songyin_gpu_clock` (
	`id` integer PRIMARY KEY NOT NULL,
	`owner` text,
	`pending_nonce` text,
	`active_hash` text,
	`google_last_seen_at` integer,
	`github_last_seen_at` integer
);
