CREATE TABLE `track_tags` (
	`track_id` text NOT NULL,
	`tag` text NOT NULL,
	`added_at` integer NOT NULL,
	PRIMARY KEY(`track_id`, `tag`),
	FOREIGN KEY (`track_id`) REFERENCES `tracks`(`id`) ON UPDATE no action ON DELETE cascade
);
