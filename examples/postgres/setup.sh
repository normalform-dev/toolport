#!/usr/bin/env bash
# Starts a throwaway Postgres 17 container on port 55432 with 10,000 sample
# orders, for this example's tools.yaml. Remove it with: podman rm -f tp-pg
set -euo pipefail
engine=$(command -v podman || command -v docker)
"$engine" rm -f tp-pg >/dev/null 2>&1 || true
"$engine" run -d --name tp-pg -e POSTGRES_USER=tp -e POSTGRES_PASSWORD=tp_local_pw -e POSTGRES_DB=shop \
  -p 55432:5432 docker.io/library/postgres:17 >/dev/null
until "$engine" exec tp-pg pg_isready -U tp -d shop >/dev/null 2>&1; do sleep 1; done
"$engine" exec tp-pg psql -q -U tp -d shop -c "
  create table orders(id serial primary key, customer_id int, total numeric(10,2), created_at date);
  insert into orders(customer_id, total, created_at)
  select g % 100, (g % 50) + 0.99, date '2026-01-01' + (g % 300) from generate_series(1, 10000) g;"
echo "Postgres is ready. Run: export PGPASSWORD=tp_local_pw && tp search-orders --customer-id 5"
