CREATE TABLE `account_balance_anchors` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`date` text NOT NULL,
	`balance` integer NOT NULL,
	`source` text NOT NULL,
	`includes_pending` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_balance_anchors_day` ON `account_balance_anchors` (`account_id`,`date`);--> statement-breakpoint
CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`type` text NOT NULL,
	`kind` text GENERATED ALWAYS AS (case when type in ('credit_card', 'line_of_credit') then 'credit' when type in ('mortgage', 'loan') then 'loan' else 'cash' end) VIRTUAL NOT NULL,
	`institution` text,
	`currency` text DEFAULT 'CAD' NOT NULL,
	`credit_limit` integer,
	`interest_rate_bps` integer,
	`statement_close_day` integer,
	`payment_due_day` integer,
	`exclude_from_plan` integer DEFAULT false NOT NULL,
	`exclude_from_reports` integer DEFAULT false NOT NULL,
	`exclude_from_net_worth` integer DEFAULT false NOT NULL,
	`closed_at` text,
	`hidden` integer DEFAULT false NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`import_keys` text DEFAULT '[]' NOT NULL,
	`imported_through` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `accounts_sort` ON `accounts` (`sort_order`);--> statement-breakpoint
CREATE TABLE `categories` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`kind` text NOT NULL,
	`colour` text,
	`icon` text,
	`hidden` integer DEFAULT false NOT NULL,
	`system_key` text,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `categories_systemKey_unique` ON `categories` (`system_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `categories_name` ON `categories` (`parent_id`,`name_key`);--> statement-breakpoint
CREATE UNIQUE INDEX `categories_root_name` ON `categories` (`name_key`) WHERE parent_id is null;--> statement-breakpoint
CREATE TABLE `attachments` (
	`id` text PRIMARY KEY NOT NULL,
	`transaction_id` text NOT NULL,
	`file_name` text NOT NULL,
	`mime_type` text NOT NULL,
	`size` integer NOT NULL,
	`storage_key` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `attachments_storageKey_unique` ON `attachments` (`storage_key`);--> statement-breakpoint
CREATE INDEX `attachments_transaction` ON `attachments` (`transaction_id`);--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `goal_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`goal_id` text NOT NULL,
	`account_id` text NOT NULL,
	`date` text NOT NULL,
	`amount` integer NOT NULL,
	`kind` text NOT NULL,
	`transaction_id` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`goal_id`) REFERENCES `goals`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `goal_entries_goal` ON `goal_entries` (`goal_id`,`date`);--> statement-breakpoint
CREATE INDEX `goal_entries_account` ON `goal_entries` (`account_id`);--> statement-breakpoint
CREATE TABLE `goals` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`icon` text,
	`colour` text,
	`currency` text DEFAULT 'CAD' NOT NULL,
	`target_amount` integer NOT NULL,
	`start_date` text NOT NULL,
	`target_date` text,
	`account_id` text,
	`contribution_mode` text DEFAULT 'auto' NOT NULL,
	`monthly_amount` integer,
	`include_in_plan` integer DEFAULT true NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`completed_at` text,
	`position` integer DEFAULT 0 NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE TABLE `import_batches` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`status` text NOT NULL,
	`account_id` text,
	`profile` text,
	`file_name` text,
	`file_hash` text,
	`first_date` text,
	`last_date` text,
	`counts` text,
	`preview` text,
	`changes` text,
	`error` text,
	`committed_at` text,
	`undone_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `import_batches_status` ON `import_batches` (`status`,`created_at`);--> statement-breakpoint
CREATE INDEX `import_batches_file` ON `import_batches` (`file_hash`);--> statement-breakpoint
CREATE TABLE `import_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`built_in_id` text,
	`account_id` text,
	`header_hash` text,
	`mapping` text,
	`confirmed` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `import_profiles_builtInId_unique` ON `import_profiles` (`built_in_id`);--> statement-breakpoint
CREATE INDEX `import_profiles_header` ON `import_profiles` (`header_hash`);--> statement-breakpoint
CREATE TABLE `import_tombstones` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`source` text,
	`external_id` text,
	`fingerprint` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `import_tombstones_external_id` ON `import_tombstones` (`account_id`,`source`,`external_id`);--> statement-breakpoint
CREATE INDEX `import_tombstones_fingerprint` ON `import_tombstones` (`account_id`,`fingerprint`);--> statement-breakpoint
CREATE TABLE `notification_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`settings` text DEFAULT '{}' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`rule_id` text,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`body` text,
	`link` text,
	`dedupe_key` text NOT NULL,
	`read_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`rule_id`) REFERENCES `notification_rules`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `notifications_dedupeKey_unique` ON `notifications` (`dedupe_key`);--> statement-breakpoint
CREATE INDEX `notifications_created` ON `notifications` (`created_at`);--> statement-breakpoint
CREATE TABLE `overview_layout` (
	`card_id` text PRIMARY KEY NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`visible` integer DEFAULT true NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `payee_aliases` (
	`id` text PRIMARY KEY NOT NULL,
	`payee_id` text NOT NULL,
	`match` text NOT NULL,
	`pattern` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`payee_id`) REFERENCES `payees`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payee_aliases_pattern` ON `payee_aliases` (`match`,`pattern`);--> statement-breakpoint
CREATE INDEX `payee_aliases_payee` ON `payee_aliases` (`payee_id`);--> statement-breakpoint
CREATE TABLE `payees` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`default_category_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`default_category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payees_name` ON `payees` (`name_key`);--> statement-breakpoint
CREATE TABLE `plan_months` (
	`month` text NOT NULL,
	`currency` text DEFAULT 'CAD' NOT NULL,
	`custom_income` integer,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`month`, `currency`)
);
--> statement-breakpoint
CREATE TABLE `plan_settings` (
	`currency` text PRIMARY KEY DEFAULT 'CAD' NOT NULL,
	`other_spending_mode` text DEFAULT 'none' NOT NULL,
	`other_spending_amount` integer,
	`average_months` integer DEFAULT 12 NOT NULL,
	`buffer_percent` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `planned_item_months` (
	`planned_item_id` text NOT NULL,
	`month` text NOT NULL,
	`target` integer,
	`rollover_in` integer,
	`released` integer DEFAULT false NOT NULL,
	`skipped` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`planned_item_id`, `month`),
	FOREIGN KEY (`planned_item_id`) REFERENCES `planned_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `planned_items` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text,
	`category_id` text NOT NULL,
	`currency` text DEFAULT 'CAD' NOT NULL,
	`target` integer NOT NULL,
	`start_month` text NOT NULL,
	`end_month` text,
	`rollover` integer DEFAULT false NOT NULL,
	`opening_rollover` integer DEFAULT 0 NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `planned_items_category` ON `planned_items` (`category_id`);--> statement-breakpoint
CREATE TABLE `recurring_dismissals` (
	`id` text PRIMARY KEY NOT NULL,
	`signature` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `recurring_dismissals_signature_unique` ON `recurring_dismissals` (`signature`);--> statement-breakpoint
CREATE TABLE `recurring_match_rejections` (
	`transaction_id` text NOT NULL,
	`occurrence_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`transaction_id`, `occurrence_id`),
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`occurrence_id`) REFERENCES `recurring_occurrences`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `recurring_occurrences` (
	`id` text PRIMARY KEY NOT NULL,
	`series_id` text NOT NULL,
	`scheduled_date` text NOT NULL,
	`due_date` text NOT NULL,
	`amount` integer,
	`status` text DEFAULT 'open' NOT NULL,
	`exclude_from_plan` integer,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`series_id`) REFERENCES `recurring_series`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `recurring_occurrences_scheduled` ON `recurring_occurrences` (`series_id`,`scheduled_date`);--> statement-breakpoint
CREATE INDEX `recurring_occurrences_due` ON `recurring_occurrences` (`due_date`,`status`);--> statement-breakpoint
CREATE TABLE `recurring_series` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`payee_id` text,
	`amount` integer NOT NULL,
	`account_id` text NOT NULL,
	`to_account_id` text,
	`category_id` text,
	`schedule` text NOT NULL,
	`start_date` text NOT NULL,
	`end_date` text,
	`match_mode` text DEFAULT 'auto' NOT NULL,
	`match_window_days` integer DEFAULT 10 NOT NULL,
	`exclude_from_plan` integer DEFAULT false NOT NULL,
	`exclude_from_reports` integer DEFAULT false NOT NULL,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`payee_id`) REFERENCES `payees`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `expected_refunds` (
	`id` text PRIMARY KEY NOT NULL,
	`payee_id` text,
	`account_id` text NOT NULL,
	`category_id` text,
	`amount` integer NOT NULL,
	`expected_date` text NOT NULL,
	`status` text DEFAULT 'expected' NOT NULL,
	`transaction_id` text,
	`notes` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`payee_id`) REFERENCES `payees`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `expected_refunds_date` ON `expected_refunds` (`status`,`expected_date`);--> statement-breakpoint
CREATE TABLE `saved_filters` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`filter` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `saved_reports` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`pinned` integer DEFAULT false NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`config` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `rules` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`stop_processing` integer DEFAULT false NOT NULL,
	`apply_to_manual` integer DEFAULT false NOT NULL,
	`conditions` text NOT NULL,
	`actions` text NOT NULL,
	`match_count` integer DEFAULT 0 NOT NULL,
	`last_matched_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `rules_position` ON `rules` (`position`);--> statement-breakpoint
CREATE TABLE `sync_account_links` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`remote_id` text NOT NULL,
	`remote_name` text NOT NULL,
	`institution` text,
	`currency` text,
	`account_id` text,
	`invert_balance` integer DEFAULT false NOT NULL,
	`last_synced_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `sync_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `sync_account_links_remote` ON `sync_account_links` (`connection_id`,`remote_id`);--> statement-breakpoint
CREATE TABLE `sync_connections` (
	`id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`name` text NOT NULL,
	`secret` text,
	`state` text,
	`status` text DEFAULT 'active' NOT NULL,
	`last_error` text,
	`last_synced_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sync_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`connection_id` text NOT NULL,
	`trigger` text NOT NULL,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`requests` integer DEFAULT 0 NOT NULL,
	`import_batch_id` text,
	`errors` text DEFAULT '[]' NOT NULL,
	FOREIGN KEY (`connection_id`) REFERENCES `sync_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`import_batch_id`) REFERENCES `import_batches`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `sync_runs_started` ON `sync_runs` (`connection_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `tags` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`name_key` text NOT NULL,
	`colour` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tags_name` ON `tags` (`name_key`);--> statement-breakpoint
CREATE TABLE `trackers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`item_ids` text NOT NULL,
	`account_ids` text,
	`currency` text DEFAULT 'CAD' NOT NULL,
	`monthly_target` integer,
	`near_target_percent` integer DEFAULT 80 NOT NULL,
	`colour` text,
	`icon` text,
	`position` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `transaction_external_ids` (
	`account_id` text NOT NULL,
	`source` text NOT NULL,
	`external_id` text NOT NULL,
	`transaction_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`account_id`, `source`, `external_id`),
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `transaction_external_ids_transaction` ON `transaction_external_ids` (`transaction_id`);--> statement-breakpoint
CREATE TABLE `transaction_tags` (
	`transaction_id` text NOT NULL,
	`tag_id` text NOT NULL,
	PRIMARY KEY(`transaction_id`, `tag_id`),
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`tag_id`) REFERENCES `tags`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `transaction_tags_tag` ON `transaction_tags` (`tag_id`);--> statement-breakpoint
CREATE TABLE `transactions` (
	`id` text PRIMARY KEY NOT NULL,
	`parent_id` text,
	`account_id` text NOT NULL,
	`date` text NOT NULL,
	`amount` integer NOT NULL,
	`payee_id` text,
	`original_description` text,
	`check_number` text,
	`category_id` text,
	`category_source` text,
	`manual_fields` text DEFAULT '[]' NOT NULL,
	`notes` text,
	`status` text DEFAULT 'cleared' NOT NULL,
	`cleared_at` text,
	`reviewed` integer DEFAULT false NOT NULL,
	`flag` text,
	`exclude_from_plan` integer DEFAULT false NOT NULL,
	`exclude_from_reports` integer DEFAULT false NOT NULL,
	`derived_exclusions` text DEFAULT '[]' NOT NULL,
	`plan_section` text,
	`recurring_occurrence_id` text,
	`fingerprint` text,
	`import_batch_id` text,
	`deleted_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`parent_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`account_id`) REFERENCES `accounts`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`payee_id`) REFERENCES `payees`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `categories`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recurring_occurrence_id`) REFERENCES `recurring_occurrences`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`import_batch_id`) REFERENCES `import_batches`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `transactions_account_date` ON `transactions` (`account_id`,`date`);--> statement-breakpoint
CREATE INDEX `transactions_date` ON `transactions` (`date`);--> statement-breakpoint
CREATE INDEX `transactions_category` ON `transactions` (`category_id`,`date`);--> statement-breakpoint
CREATE INDEX `transactions_payee` ON `transactions` (`payee_id`,`date`);--> statement-breakpoint
CREATE INDEX `transactions_parent` ON `transactions` (`parent_id`);--> statement-breakpoint
CREATE INDEX `transactions_fingerprint` ON `transactions` (`account_id`,`fingerprint`);--> statement-breakpoint
CREATE INDEX `transactions_import_batch` ON `transactions` (`import_batch_id`);--> statement-breakpoint
CREATE INDEX `transactions_occurrence` ON `transactions` (`recurring_occurrence_id`);--> statement-breakpoint
CREATE TABLE `transfer_rejections` (
	`out_transaction_id` text NOT NULL,
	`in_transaction_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`out_transaction_id`, `in_transaction_id`),
	FOREIGN KEY (`out_transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`in_transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `transfers` (
	`id` text PRIMARY KEY NOT NULL,
	`out_transaction_id` text NOT NULL,
	`in_transaction_id` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`out_transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`in_transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `transfers_outTransactionId_unique` ON `transfers` (`out_transaction_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `transfers_inTransactionId_unique` ON `transfers` (`in_transaction_id`);--> statement-breakpoint
-- Written by hand, because the schema files cannot describe triggers. A migration that rebuilds
-- `transactions` drops them and must create them again.
CREATE TRIGGER `transaction_parts_follow` AFTER UPDATE OF `account_id`, `date` ON `transactions`
WHEN NEW.`parent_id` IS NULL
BEGIN
	UPDATE `transactions` SET `account_id` = NEW.`account_id`, `date` = NEW.`date` WHERE `parent_id` = NEW.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `transaction_parts_join` AFTER INSERT ON `transactions`
WHEN NEW.`parent_id` IS NOT NULL
BEGIN
	UPDATE `transactions` SET (`account_id`, `date`) = (SELECT `account_id`, `date` FROM `transactions` WHERE `id` = NEW.`parent_id`) WHERE `id` = NEW.`id`;
END;
