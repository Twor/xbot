DROP INDEX `platform_adapters_platform_unique`;--> statement-breakpoint
ALTER TABLE `platform_adapters` ADD `user_id` text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `platform_adapters_user_platform_unique` ON `platform_adapters` (`user_id`,`platform`);--> statement-breakpoint
ALTER TABLE `ai_settings` ADD `user_id` text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_settings` ADD `ui_lang` text DEFAULT 'zh' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_settings` ADD `is_paused` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_settings` ADD `post_interval_min` integer DEFAULT 15 NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_settings` ADD `post_interval_max` integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_settings` ADD `cron_schedule` text DEFAULT '0 */2 * * *' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_settings` ADD `crosspost_rule` text DEFAULT '≥88分自动改写派生至 LinkedIn' NOT NULL;--> statement-breakpoint
ALTER TABLE `ai_settings` ADD `custom_rss_urls` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `ai_settings_user_id_unique` ON `ai_settings` (`user_id`);--> statement-breakpoint
ALTER TABLE `posts` ADD `user_id` text DEFAULT 'legacy' NOT NULL;--> statement-breakpoint
CREATE INDEX `posts_user_status_scheduled_idx` ON `posts` (`user_id`,`status`,`scheduled_at`);