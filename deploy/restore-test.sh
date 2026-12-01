#!/usr/bin/env bash
# Prove a backup restores. Run monthly, and after any change to backup.sh.
# Adapted from PMS0.3's deploy/restore-test.sh.
#
# Restores the newest (or a given) dump into a THROWAWAY database beside
# production, checks the data, RLS, grants and the ledger came back, and drops
# the copy. Production is only read, never written.
#
#   ./restore-test.sh                       # newest dump in ./backups
#   ./restore-test.sh path/to/suave-….dump  # a specific one (.gpg is decrypted first)
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
COMPOSE="docker compose -f $DIR/compose.prod.yml --env-file $DIR/.env.prod"
BACKUP_DIR="${BACKUP_DIR:-$DIR/backups}"
TEST_DB="suave_restore_test_$(date +%s)"

DUMP="${1:-}"
[ -n "$DUMP" ] || DUMP=$(ls -1t "$BACKUP_DIR"/suave-*.dump* 2>/dev/null | grep -v '\.part$' | head -1 || true)
[ -n "$DUMP" ] && [ -f "$DUMP" ] || { echo "FAIL: no backup found in $BACKUP_DIR"; exit 1; }

AGE_H=$(( ( $(date +%s) - $(date -r "$DUMP" +%s) ) / 3600 ))
echo "Restoring: $DUMP  ($(du -h "$DUMP" | cut -f1), ${AGE_H}h old)"
[ "$AGE_H" -gt 48 ] && echo "  WARNING: newest backup is over 48h old; is cron running?"

cleanup() {
  $COMPOSE exec -T postgres psql -U suave -d postgres -c "DROP DATABASE IF EXISTS \"$TEST_DB\";" >/dev/null 2>&1 || true
}
trap cleanup EXIT

$COMPOSE exec -T postgres psql -U suave -d postgres -c "CREATE DATABASE \"$TEST_DB\";" >/dev/null
reader() { case "$DUMP" in *.gpg) gpg --batch --decrypt "$DUMP" ;; *) cat "$DUMP" ;; esac; }
# --exit-on-error: a restore that half-worked is a failed restore.
reader | $COMPOSE exec -T postgres pg_restore -U suave -d "$TEST_DB" --exit-on-error --no-owner --role=suave >/dev/null

q() { $COMPOSE exec -T postgres psql -U suave -d "$TEST_DB" -tAc "$1" | tr -d '\r'; }
qlive() { $COMPOSE exec -T postgres psql -U suave -d suave -tAc "$1" | tr -d '\r'; }

FAIL=0
check() { # name, actual, gt|eq, wanted
  local ok=1
  case "$3" in gt) [ "${2:-0}" -gt "$4" ] || ok=0 ;; eq) [ "$2" = "$4" ] || ok=0 ;; esac
  if [ "$ok" = 1 ]; then printf "  ok   %-40s %s\n" "$1" "$2"; else printf "  FAIL %-40s %s (expected %s %s)\n" "$1" "$2" "$3" "$4"; FAIL=1; fi
}

echo "-- Verification --"
check "tables restored" "$(q "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")" gt 30
check "migrations recorded (live has $(qlive 'SELECT count(*) FROM migrations'))" "$(q 'SELECT count(*) FROM migrations')" eq "$(qlive 'SELECT count(*) FROM migrations')"
check "vendors" "$(q 'SELECT count(*) FROM vendors')" gt 0
check "users" "$(q 'SELECT count(*) FROM users')" gt 0
# RLS and the app role's grants are what keep one property's guests from
# another's; a restore that lost them would be worse than no restore.
check "tables with RLS forced" "$(q "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relforcerowsecurity")" \
  eq "$(qlive "SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relforcerowsecurity")"
check "suave_app table grants" "$(q "SELECT count(*) FROM information_schema.role_table_grants WHERE grantee='suave_app'")" \
  eq "$(qlive "SELECT count(*) FROM information_schema.role_table_grants WHERE grantee='suave_app'")"
SECDEF="SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef"
check "SECURITY DEFINER functions" "$(q "$SECDEF")" eq "$(qlive "$SECDEF")"
check "reservation overlap guard (EXCLUDE)" "$(q "SELECT count(*) FROM pg_constraint WHERE contype='x' AND conrelid='reservations'::regclass")" gt 0
check "unbalanced ledger transactions" "$(q "SELECT count(*) FROM (SELECT transaction_id FROM ledger_entries GROUP BY 1 HAVING sum(debit_cents) <> sum(credit_cents)) x")" eq 0

if [ "$FAIL" = 0 ]; then
  echo "PASS: this backup restores cleanly. Record the date."
else
  echo "FAIL: this backup did not restore correctly. (A migration run after the dump was taken also lowers the counts; check its age.)"
  exit 1
fi
