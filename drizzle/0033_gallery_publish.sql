ALTER TABLE "image_generations" ADD COLUMN "published_at" timestamp;--> statement-breakpoint
ALTER TABLE "image_generations" ADD COLUMN "takedown_at" timestamp;--> statement-breakpoint
ALTER TABLE "image_generations" ADD COLUMN "takedown_by" uuid;--> statement-breakpoint
ALTER TABLE "image_generations" ADD COLUMN "takedown_reason" text;--> statement-breakpoint
ALTER TABLE "image_generations" ADD CONSTRAINT "image_generations_takedown_by_users_id_fk" FOREIGN KEY ("takedown_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "image_generations_published_idx" ON "image_generations" USING btree ("published_at","id") WHERE "image_generations"."published_at" is not null;