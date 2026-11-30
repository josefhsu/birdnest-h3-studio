CREATE TABLE `songyin_gpu_schedule` (
	`id` integer PRIMARY KEY NOT NULL,
	`owner` text NOT NULL,
	`enabled` integer NOT NULL,
	`start_time` text NOT NULL,
	`stop_time` text NOT NULL,
	`settings` text NOT NULL,
	`next_start` integer NOT NULL,
	`next_stop` integer NOT NULL,
	`operation` text,
	`occurrence` integer,
	`target` text,
	`lease_until` integer DEFAULT 0 NOT NULL,
	`retry_at` integer DEFAULT 0 NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`last_action` text,
	`last_run_at` integer,
	`last_message` text DEFAULT '' NOT NULL
);
