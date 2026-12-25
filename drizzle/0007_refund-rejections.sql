CREATE TABLE `refund_rejections` (
	`refund_id` text NOT NULL,
	`transaction_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`refund_id`, `transaction_id`),
	FOREIGN KEY (`refund_id`) REFERENCES `expected_refunds`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`transaction_id`) REFERENCES `transactions`(`id`) ON UPDATE no action ON DELETE cascade
);
