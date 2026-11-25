import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Guest messaging: templates (sent by hand or by automation), one
 * conversation per guest per property, and every message in it, out, in or
 * an internal note.
 *
 * Automations are made safe to replay by the database, not by the job: a
 * template goes to a stay at most once (uq_messages_automation), so two
 * workers, a retry or a restart can never send a guest the same pre-arrival
 * twice. The second insert waits on the first's transaction and then fails.
 *
 * Inbound messages arrive at a webhook with no tenant, so three SECURITY
 * DEFINER readers find where they belong: the due automations, a
 * conversation by its reply token, and the last conversation that wrote to a
 * phone number or address.
 */
export class Messaging1764100000000 implements MigrationInterface {
  name = 'Messaging1764100000000';

  private readonly ctx = `NULLIF(current_setting('app.current_vendor_id', true), '')::uuid`;
  private readonly tables = ['message_templates', 'conversations', 'messages'];

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "message_templates" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "name" varchar NOT NULL CHECK (btrim("name") <> '' AND length("name") <= 80),
        "trigger" text NOT NULL DEFAULT 'manual' CHECK ("trigger" IN ('manual','booking_confirmed','pre_arrival','post_stay')),
        "offset_days" int NOT NULL DEFAULT 0 CHECK ("offset_days" BETWEEN 0 AND 60),
        "send_hour" int NOT NULL DEFAULT 9 CHECK ("send_hour" BETWEEN 0 AND 23),
        "purpose" text NOT NULL DEFAULT 'service' CHECK ("purpose" IN ('service','marketing')),
        "subject" varchar NOT NULL DEFAULT '' CHECK (length("subject") <= 200),
        "body" text NOT NULL CHECK (btrim("body") <> '' AND length("body") <= 4000),
        "channels" text[] NOT NULL DEFAULT '{email}'
          CHECK (cardinality("channels") > 0 AND "channels" <@ ARRAY['email','whatsapp','sms']::text[]),
        "whatsapp_template" varchar,
        "active" boolean NOT NULL DEFAULT true,
        "created_by" uuid REFERENCES "users"("id"),
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_templates_offset_has_meaning" CHECK ("trigger" IN ('pre_arrival','post_stay') OR "offset_days" = 0),
        CONSTRAINT "fk_templates_property_same_vendor"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_templates_id_vendor" ON "message_templates" ("id", "vendor_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_templates_property_name" ON "message_templates" ("property_id", lower("name"));`);

    await q.query(`
      CREATE TABLE "conversations" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "property_id" uuid NOT NULL,
        "guest_id" uuid NOT NULL,
        "status" text NOT NULL DEFAULT 'open' CHECK ("status" IN ('open','closed')),
        -- Routes an emailed reply (reply+<token>@…) back here. Not a secret of
        -- any power: it can only add a guest message to this one thread.
        "reply_token" varchar(20) NOT NULL CHECK ("reply_token" ~ '^[a-z0-9]{20}$'),
        "last_message_at" timestamptz,
        "last_message_preview" text,
        "last_inbound_at" timestamptz,
        "staff_read_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        "updated_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "fk_conversations_property_same_vendor"
          FOREIGN KEY ("property_id", "vendor_id") REFERENCES "properties" ("id", "vendor_id"),
        CONSTRAINT "fk_conversations_guest_same_vendor"
          FOREIGN KEY ("guest_id", "vendor_id") REFERENCES "guests" ("id", "vendor_id")
      );`);
    await q.query(`CREATE UNIQUE INDEX "uq_conversations_id_vendor" ON "conversations" ("id", "vendor_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_conversations_guest" ON "conversations" ("property_id", "guest_id");`);
    await q.query(`CREATE UNIQUE INDEX "uq_conversations_reply_token" ON "conversations" ("reply_token");`);
    await q.query(`CREATE INDEX "ix_conversations_inbox" ON "conversations" ("property_id", "status", "last_message_at" DESC NULLS LAST);`);

    await q.query(`
      CREATE TABLE "messages" (
        "id" uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        "vendor_id" uuid NOT NULL REFERENCES "vendors"("id"),
        "conversation_id" uuid NOT NULL,
        "reservation_id" uuid,
        "direction" text NOT NULL CHECK ("direction" IN ('out','in','note')),
        "channel" text CHECK ("channel" IN ('email','whatsapp','sms','note')),
        "status" text NOT NULL CHECK ("status" IN ('sending','sent','failed','received','noted')),
        "template_id" uuid,
        "automation" boolean NOT NULL DEFAULT false,
        "recipient" varchar,
        "subject" varchar,
        "body" text NOT NULL CHECK (length("body") <= 20000),
        "attempts" jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof("attempts") = 'array'),
        "error" text,
        "provider_ref" varchar,
        "author_user_id" uuid REFERENCES "users"("id"),
        "sent_at" timestamptz,
        "created_at" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "ck_messages_note" CHECK (("direction" = 'note') = ("channel" = 'note') AND ("direction" = 'note') = ("status" = 'noted')),
        CONSTRAINT "ck_messages_inbound" CHECK (("direction" = 'in') = ("status" = 'received')),
        CONSTRAINT "ck_messages_out_status" CHECK ("direction" <> 'out' OR "status" IN ('sending','sent','failed')),
        CONSTRAINT "ck_messages_sent_at" CHECK (("status" = 'sent') = ("sent_at" IS NOT NULL)),
        CONSTRAINT "ck_messages_automation" CHECK (NOT "automation" OR ("direction" = 'out' AND "template_id" IS NOT NULL AND "reservation_id" IS NOT NULL)),
        CONSTRAINT "fk_messages_conversation_same_vendor"
          FOREIGN KEY ("conversation_id", "vendor_id") REFERENCES "conversations" ("id", "vendor_id"),
        CONSTRAINT "fk_messages_reservation_same_vendor"
          FOREIGN KEY ("reservation_id", "vendor_id") REFERENCES "reservations" ("id", "vendor_id"),
        CONSTRAINT "fk_messages_template_same_vendor"
          FOREIGN KEY ("template_id", "vendor_id") REFERENCES "message_templates" ("id", "vendor_id")
      );`);
    await q.query(`CREATE INDEX "ix_messages_conversation" ON "messages" ("conversation_id", "created_at");`);
    await q.query(`CREATE INDEX "ix_messages_reservation" ON "messages" ("reservation_id") WHERE "reservation_id" IS NOT NULL;`);
    await q.query(`CREATE INDEX "ix_messages_recipient" ON "messages" ("recipient", "created_at" DESC) WHERE "direction" = 'out';`);
    // An automation reaches a stay once, whatever happens to the job.
    await q.query(`
      CREATE UNIQUE INDEX "uq_messages_automation" ON "messages" ("reservation_id", "template_id") WHERE "automation";`);
    // A gateway that redelivers an inbound message adds nothing.
    await q.query(`
      CREATE UNIQUE INDEX "uq_messages_inbound_ref" ON "messages" ("channel", "provider_ref")
        WHERE "direction" = 'in' AND "provider_ref" IS NOT NULL;`);

    for (const t of this.tables) {
      await q.query(`ALTER TABLE "${t}" ENABLE ROW LEVEL SECURITY;`);
      await q.query(`ALTER TABLE "${t}" FORCE ROW LEVEL SECURITY;`);
      await q.query(`
        CREATE POLICY "${t}_tenant_isolation" ON "${t}"
        USING ("vendor_id" = ${this.ctx}) WITH CHECK ("vendor_id" = ${this.ctx});`);
    }

    // Same migration as the tables. Templates are switched off, never deleted
    // (sent messages point at them). A message's words are fixed once written:
    // the app may only record how its delivery went.
    await q.query(`GRANT SELECT, INSERT, UPDATE ON "message_templates", "conversations" TO suave_app;`);
    await q.query(`GRANT SELECT, INSERT ON "messages" TO suave_app;`);
    await q.query(`GRANT UPDATE ("status", "channel", "recipient", "attempts", "error", "provider_ref", "sent_at") ON "messages" TO suave_app;`);

    // Candidates only: the processor applies automationProblem() to each
    // with the property's own hour. The date arithmetic here keeps the
    // candidate list short so LIMIT never starves a due stay.
    await q.query(`
      CREATE FUNCTION messaging_due(p_limit int DEFAULT 500)
      RETURNS TABLE ("vendorId" uuid, "reservationId" uuid, "templateId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT r.vendor_id, r.id, t.id
          FROM message_templates t
          JOIN properties p ON p.id = t.property_id AND p.deleted_at IS NULL
          JOIN reservations r ON r.property_id = t.property_id
         WHERE t.active AND t.trigger <> 'manual' AND r.guest_id IS NOT NULL
           AND (
             (t.trigger = 'booking_confirmed' AND r.status IN ('confirmed','checked_in')
               AND r.confirmed_at > now() - interval '48 hours')
             OR (t.trigger = 'pre_arrival' AND r.status = 'confirmed'
               AND r.check_in - t.offset_days <= (now() AT TIME ZONE p.timezone)::date
               AND r.check_in >= (now() AT TIME ZONE p.timezone)::date)
             OR (t.trigger = 'post_stay' AND r.status = 'checked_out'
               AND r.check_out + t.offset_days <= (now() AT TIME ZONE p.timezone)::date
               AND r.check_out + t.offset_days >= (now() AT TIME ZONE p.timezone)::date - 2)
           )
           AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.automation AND m.reservation_id = r.id AND m.template_id = t.id)
         ORDER BY r.check_in, r.id
         LIMIT p_limit
      $$;`);

    await q.query(`
      CREATE FUNCTION conversation_by_token(p_token text)
      RETURNS TABLE ("vendorId" uuid, "conversationId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT vendor_id, id FROM conversations WHERE reply_token = p_token
      $$;`);

    // The thread that last wrote to this number or address. A reply over
    // WhatsApp or SMS carries no token, and one platform number may serve
    // many properties, so "who last wrote to them" is the honest answer.
    await q.query(`
      CREATE FUNCTION conversation_for_recipient(p_recipient text)
      RETURNS TABLE ("vendorId" uuid, "conversationId" uuid)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
        SELECT vendor_id, conversation_id FROM messages
         WHERE direction = 'out' AND recipient = p_recipient
         ORDER BY created_at DESC LIMIT 1
      $$;`);

    for (const f of ['messaging_due(int)', 'conversation_by_token(text)', 'conversation_for_recipient(text)']) {
      await q.query(`REVOKE ALL ON FUNCTION ${f} FROM PUBLIC;`);
      await q.query(`GRANT EXECUTE ON FUNCTION ${f} TO suave_app;`);
    }
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP FUNCTION IF EXISTS conversation_for_recipient(text);`);
    await q.query(`DROP FUNCTION IF EXISTS conversation_by_token(text);`);
    await q.query(`DROP FUNCTION IF EXISTS messaging_due(int);`);
    await q.query(`DROP TABLE "messages";`);
    await q.query(`DROP TABLE "conversations";`);
    await q.query(`DROP TABLE "message_templates";`);
  }
}
