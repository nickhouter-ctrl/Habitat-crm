CREATE TABLE "flex_cost_prices" (
	"ref" text NOT NULL,
	"length_mm" integer NOT NULL,
	"width_mm" integer NOT NULL,
	"fob_cost" numeric(14, 6),
	"valencia_cost" numeric(14, 6),
	"price_list_date" date NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "flex_cost_prices_ref_length_mm_width_mm_pk" PRIMARY KEY("ref","length_mm","width_mm")
);

--> statement-breakpoint
ALTER TABLE "flex_cost_prices" ENABLE ROW LEVEL SECURITY;
