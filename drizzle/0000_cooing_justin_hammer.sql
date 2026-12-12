CREATE TABLE `account` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`provider_id` text NOT NULL,
	`user_id` text NOT NULL,
	`access_token` text,
	`refresh_token` text,
	`id_token` text,
	`access_token_expires_at` integer,
	`refresh_token_expires_at` integer,
	`scope` text,
	`password` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `account_user_id_idx` ON `account` (`user_id`);--> statement-breakpoint
CREATE TABLE `ai_settings` (
	`id` text PRIMARY KEY DEFAULT 'default' NOT NULL,
	`provider_name` text DEFAULT 'Custom OpenAI-Compatible' NOT NULL,
	`base_url` text DEFAULT 'https://api.openai.com/v1' NOT NULL,
	`api_key_encrypted` text,
	`model` text DEFAULT 'gpt-4.1-mini' NOT NULL,
	`system_prompt` text DEFAULT 'You are an expert technical social media editor. Score source material (0-100) for signal density and craft platform-native variants without clickbait.' NOT NULL,
	`min_auto_approve_score` integer DEFAULT 82 NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `platform_adapters` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`handle` text NOT NULL,
	`display_name` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`credentials_encrypted` text,
	`daily_quota_limit` integer DEFAULT 50 NOT NULL,
	`daily_quota_used` integer DEFAULT 0 NOT NULL,
	`last_error` text,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `platform_adapters_platform_unique` ON `platform_adapters` (`platform`);--> statement-breakpoint
CREATE TABLE `platform_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`post_id` text NOT NULL,
	`platform` text NOT NULL,
	`variant_content` text NOT NULL,
	`char_limit` integer DEFAULT 280 NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`lock_token` text,
	`locked_at` integer,
	`attempts` integer DEFAULT 0 NOT NULL,
	`external_post_id` text,
	`external_post_url` text,
	`last_error` text,
	`published_at` integer,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`post_id`) REFERENCES `posts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `platform_tasks_post_id_idx` ON `platform_tasks` (`post_id`);--> statement-breakpoint
CREATE INDEX `platform_tasks_status_idx` ON `platform_tasks` (`status`);--> statement-breakpoint
CREATE TABLE `posts` (
	`id` text PRIMARY KEY NOT NULL,
	`source_title` text NOT NULL,
	`source_url` text,
	`raw_content` text NOT NULL,
	`canonical_draft` text NOT NULL,
	`media_keys_json` text DEFAULT '[]' NOT NULL,
	`ai_score` integer,
	`ai_summary` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`scheduled_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `posts_status_scheduled_idx` ON `posts` (`status`,`scheduled_at`);--> statement-breakpoint
CREATE TABLE `session` (
	`id` text PRIMARY KEY NOT NULL,
	`expires_at` integer NOT NULL,
	`token` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`ip_address` text,
	`user_agent` text,
	`user_id` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `session_token_unique` ON `session` (`token`);--> statement-breakpoint
CREATE INDEX `session_user_id_idx` ON `session` (`user_id`);--> statement-breakpoint
CREATE TABLE `user` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`email_verified` integer DEFAULT false NOT NULL,
	`image` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_email_unique` ON `user` (`email`);--> statement-breakpoint
CREATE TABLE `verification` (
	`id` text PRIMARY KEY NOT NULL,
	`identifier` text NOT NULL,
	`value` text NOT NULL,
	`expires_at` integer NOT NULL,
	`created_at` integer,
	`updated_at` integer
);
