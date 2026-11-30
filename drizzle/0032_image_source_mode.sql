ALTER TABLE "image_generations" ADD COLUMN "source_mode" text;--> statement-breakpoint
ALTER TABLE "image_generations" ADD CONSTRAINT "image_generations_source_mode_valid" CHECK ("source_mode" is null or "source_mode" in ('text', 'edit'));
