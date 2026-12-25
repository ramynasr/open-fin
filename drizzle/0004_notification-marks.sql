CREATE TABLE `notification_marks` (
	`kind` text NOT NULL,
	`subject` text NOT NULL,
	`period` text NOT NULL,
	`holds` integer DEFAULT true NOT NULL,
	`times` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`kind`, `subject`, `period`)
);
--> statement-breakpoint
ALTER TABLE `notification_rules` ADD `since` text;--> statement-breakpoint
CREATE UNIQUE INDEX `notification_rules_kind_unique` ON `notification_rules` (`kind`);